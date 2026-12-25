//! 5,000 和 50,000 条标记：读在预算里，一边读一边写也不被挡住。预算是 `verification.md`
//! 里先试的单页 200 毫秒。
//!
//! 标记经 `ai7-marks` 直接读写：R1 的协议里还没有标记操作。

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use ai7_manuscript::edit;
use ai7_marks::{AddMarks, Anchor, Filter, Kind, NewMark, Source};
use ai7_protocol::{
    ids::{BookId, IntentId, ManuscriptId, MarkId, ParagraphId},
    message::Area,
    ops::manuscript::{CommitEdit, EditChange, Part, TextChange},
    position::Position,
};
use ai7_store::{
    queue::{DataDir, version},
    shelf::Shelf,
};

const BUDGET: Duration = Duration::from_millis(200);
const PARAGRAPHS: usize = 1000;

fn mark(paragraph: ParagraphId) -> NewMark {
    NewMark {
        id: MarkId::random(),
        kind: Kind::Comment,
        anchor: Anchor::At(Position {
            paragraph,
            start: 0,
            end: 2,
        }),
        replacement: None,
        body: Some("这里再想想".into()),
        finding: None,
        round: None,
        source: Source::Editor,
        created_at: None,
    }
}

#[test]
fn marks_are_read_within_budget_and_reading_does_not_hold_writing() {
    let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir, |_| Ok(()));
    shelf.library().opened().unwrap();
    let texts: Vec<_> = (0..PARAGRAPHS)
        .map(|nth| format!("第{nth}段，秋夜里写下的几句自拟的话。"))
        .collect();
    let manuscript: ManuscriptId =
        ai7_manuscript::books::create(&shelf, "自拟的长书", &texts).unwrap();
    let book: BookId =
        ai7_manuscript::books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
    let store = shelf.book(book);
    let ids: Vec<ParagraphId> = {
        let mut reader = store.read().unwrap();
        let mut ids = Vec::new();
        while ids.len() < PARAGRAPHS {
            let request = ai7_protocol::ops::manuscript::ReadParagraphs {
                manuscript,
                part: Part::Body,
                skip: ids.len() as u32,
            };
            let (page, _) = ai7_manuscript::books::paragraphs(&mut reader, &request).unwrap();
            ids.extend(page.paragraphs.iter().map(|one| one.id));
        }
        ids
    };

    let mut have = 0;
    for total in [5_000, 50_000] {
        while have < total {
            let marks: Vec<_> = (have..have + 2_500)
                .map(|nth| mark(ids[nth % PARAGRAPHS]))
                .collect();
            have += marks.len();
            store
                .run(move |write| {
                    let add = AddMarks {
                        manuscript,
                        text: version(write, None, Area::Text)?,
                        marks: marks.clone(),
                    };
                    ai7_marks::add(write, &add)
                })
                .unwrap();
        }

        // 读的是编辑眼前那一屏和各项计数。
        let window = &ids[500..532];
        let read = || {
            let began = Instant::now();
            let mut reader = store.read().unwrap();
            let (page, _) =
                ai7_marks::page(&mut reader, manuscript, Filter::On(window), None).unwrap();
            assert!(!page.items.is_empty());
            let paged = began.elapsed();
            let began = Instant::now();
            ai7_marks::counts(&mut reader, manuscript).unwrap();
            (paged, began.elapsed())
        };
        let (paged, counted) = read();

        let reading = AtomicBool::new(true);
        let slowest_write = thread::scope(|scope| {
            scope.spawn(|| {
                while reading.load(Ordering::Acquire) {
                    read();
                }
            });
            let slowest = (0..20)
                .map(|_| {
                    let target = ids[0];
                    let began = Instant::now();
                    store
                        .run(move |write| {
                            let change = CommitEdit {
                                manuscript,
                                base: version(write, None, Area::Text)?,
                                intent: IntentId::random(),
                                changes: vec![EditChange::Text(TextChange {
                                    paragraph: target,
                                    start: 0,
                                    end: 0,
                                    text: "甲".into(),
                                    before_anchors: false,
                                })],
                            };
                            // 和服务一样：标记跟着改，记进这一步，都在一次写入里。
                            let edited = edit::commit_edit(write, &change)?;
                            let marks = ai7_marks::follow(write, &edited)?;
                            edit::log(write, &edited, &marks)
                        })
                        .unwrap();
                    began.elapsed()
                })
                .max()
                .unwrap();
            reading.store(false, Ordering::Release);
            slowest
        });
        println!("{total} 条标记：一屏 {paged:?}，计数 {counted:?}，写最慢 {slowest_write:?}");
        assert!(paged < BUDGET, "{total}: 一屏 {paged:?}");
        // 5 万条计数的预算按优化构建量（2026-12-25 裁决）。调试构建慢好几倍，只量 5,000 条的。
        if total == 5_000 || !cfg!(debug_assertions) {
            assert!(counted < BUDGET, "{total}: 计数 {counted:?}");
        }
        assert!(slowest_write < BUDGET, "{total}: 写 {slowest_write:?}");
    }
    shelf.close(|_| Ok(())).unwrap();
}
