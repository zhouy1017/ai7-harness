//! 只测从外面够不着的地方：崩溃和超时的隔离。其余在 `tests/fast/extract`。

use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

use super::{
    Limits, PageFail, Reason, isolate,
    pdf::{self, Open, Opened, Read},
};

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
                    thread::sleep(Duration::from_millis(600));
                }
                assert!(!panics.contains(&page), "这一页崩了");
                Ok(Read::default())
            }),
        })
    })
}

fn limits() -> Limits {
    Limits {
        page_time: Duration::from_millis(200),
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
    thread::sleep(Duration::from_millis(800));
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
