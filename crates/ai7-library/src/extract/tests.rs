//! 只测从外面够不着的地方：逐字接口、日志、崩溃和超时的隔离。其余在 `tests/fast/extract`。

use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

use super::{
    Limits, PageFail, Reason, Unread, extract, isolate,
    layout::Stage,
    pdf::{self, Open, Opened, Read},
};

#[path = "../../../../tests/fast/extract/files.rs"]
#[expect(dead_code, reason = "只复用集成测试里的页边界样本")]
mod files;

/// 一页的时限。托管机会卡上零点几秒，正常的一步要留足余量。
const PAGE: Duration = Duration::from_millis(1500);
/// 假装卡住多久，要明显超过一页的时限。
const STUCK: Duration = Duration::from_secs(4);

#[test]
fn pdf_character_api_distinguishes_off_page_from_clipped() {
    let text = files::para(2, 80);
    let prefix: String = text.chars().take(32).collect();
    let [normal, overflow, cropped] = files::page_boundary_samples(&text);
    for (bytes, expected, visible) in [
        (normal, &text, 81),
        (overflow, &prefix, 32),
        (cropped, &text, 32),
    ] {
        let doc = pdf_oxide::PdfDocument::from_bytes(Arc::new(bytes)).unwrap();
        let chars = doc.extract_chars(0).unwrap();
        assert_eq!(chars.iter().map(|c| c.char).collect::<String>(), *expected);
        for (i, c) in chars.iter().enumerate() {
            assert_eq!(c.clipped, i >= visible, "第 {} 字", i + 1);
        }
    }
}

#[test]
fn pdf_dependency_logging_is_compiled_out_and_errors_hide_original_bytes() {
    assert_eq!(log::STATIC_MAX_LEVEL, log::LevelFilter::Off);
    let marker = "synthetic confidential text";
    let broken =
        format!("%PDF-1.5\n1 0 {marker}\ntrailer<</Root 1 0 R/Size 2>>\nstartxref\n9\n%%EOF");
    let error = extract(broken.as_bytes(), &Limits::default()).unwrap_err();
    assert_eq!(error.reason, Reason::Damaged);
    assert!(!format!("{error} {error:?}").contains(marker));
}

#[test]
fn a_panic_or_a_hang_is_answered_and_the_caller_goes_on() {
    let crashed: Result<(), _> = isolate::run(None, || panic!("坏文件"));
    assert_eq!(crashed.unwrap_err().reason, Reason::Damaged);
    let slow = isolate::run(Some(Duration::from_millis(20)), || {
        thread::sleep(Duration::from_secs(2));
    });
    assert_eq!(slow.unwrap_err().reason, Reason::TooLarge);
    assert_eq!(isolate::run(None, || 7).unwrap(), 7);
}

#[test]
fn a_layout_phase_spends_only_the_time_left_on_its_page() {
    let read = Stage {
        page: 3,
        remaining: PAGE,
        value: 1,
    };
    let measured = read
        .run(|value| {
            thread::sleep(Duration::from_millis(30));
            value + 1
        })
        .unwrap();
    assert_eq!(measured.value, 2);
    assert!(measured.remaining <= PAGE - Duration::from_millis(30));
    let stalled = measured.run(|_| thread::sleep(STUCK));
    assert_eq!(
        stalled.err(),
        Some(Unread {
            page: 3,
            why: PageFail::Timeout
        })
    );
    let another = Stage {
        page: 4,
        remaining: PAGE,
        value: 7,
    };
    assert_eq!(another.run(|v| v).unwrap().value, 7);
}

/// 一份假的资料：`hangs` 里的页卡住，`panics` 里的页崩掉。
fn book(
    pages: u32,
    hangs: &'static [u32],
    panics: &'static [u32],
    read_after_hang: Arc<AtomicUsize>,
) -> Open {
    Arc::new(move || {
        let count = read_after_hang.clone();
        let mut hung = false;
        Ok(Opened {
            pages,
            title: None,
            read: Box::new(move |page| {
                if hung {
                    count.fetch_add(1, Ordering::Relaxed);
                }
                if hangs.contains(&page) {
                    hung = true;
                    thread::sleep(STUCK);
                }
                assert!(!panics.contains(&page), "这一页崩了");
                Ok(Read::default())
            }),
        })
    })
}

fn limits() -> Limits {
    Limits {
        page_time: PAGE,
        stuck_pages: 2,
        ..Limits::default()
    }
}

#[test]
fn a_stuck_or_crashing_page_is_left_out_and_the_rest_are_read() {
    let after = Arc::default();
    let driven = pdf::drive(book(6, &[3], &[5], Arc::clone(&after)), &limits()).unwrap();
    let got: Vec<u32> = driven.read.iter().map(|r| r.0).collect();
    assert_eq!(got, [1, 2, 4, 6]);
    let unread: Vec<_> = driven.unread.iter().map(|u| (u.page, u.why)).collect();
    assert_eq!(unread, [(3, PageFail::Timeout), (5, PageFail::Broken)]);
    // 被放弃的线程卡完那一页就收工，不接着读后面的。
    thread::sleep(STUCK);
    assert_eq!(after.load(Ordering::Relaxed), 0);
}

#[test]
fn after_too_many_stuck_pages_the_rest_of_the_book_is_given_up() {
    let driven = pdf::drive(book(9, &[2, 4], &[], Arc::default()), &limits()).unwrap();
    let got: Vec<u32> = driven.read.iter().map(|r| r.0).collect();
    assert_eq!(got, [1, 3]);
    assert_eq!(driven.unread.len(), 7);
    assert!(driven.unread.iter().all(|u| u.why == PageFail::Timeout));
}
