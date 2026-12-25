//! 逐步强杀（恢复和合并的每一步），和大一些的书库要多久。书稿都是自拟的。

#[path = "../../fast/restore/kill.rs"]
mod kill;
// 快测试用的那一套，这里只用到一部分。
#[allow(dead_code)]
#[path = "../../fast/restore/support.rs"]
mod support;

use std::{ops::ControlFlow, path::Path, time::Instant};

use ai7_protocol::ops::{
    backup::BackupScope,
    library::{BookOrder, ReadBooks},
    restore::MergeSide,
};
use ai7_store::{backup::Scope, restore::Step};
pub use support::*;

/// 走一遍，记下经过的每一步。
fn steps(dir: &Path, package: &Path, merge: bool) -> Vec<String> {
    let shelf = shelf(dir, Some(0));
    let opened = ai7_store::restore::Package::open(
        &shelf,
        package,
        ai7_protocol::ids::PackageId::random(),
        &mut go,
    )
    .unwrap();
    let mut seen = Vec::new();
    let mut note = |step: Step| {
        seen.push(format!("{step:?}"));
        ControlFlow::Continue(())
    };
    if merge {
        let preview = opened.preview_merge(&shelf, &mut go).unwrap();
        let theirs = Some(MergeSide::Theirs);
        opened
            .apply_merge(&shelf, &preview, &[], theirs, &mut note)
            .unwrap();
    } else {
        opened
            .restore(&shelf, BackupScope::Library, &mut note)
            .unwrap();
    }
    seen.dedup();
    seen
}

/// 整库恢复的每一步被杀：标记写稳以前是旧的，以后是新的。
#[test]
fn restore_killed_at_every_step_is_all_old_or_all_new() {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let scratch = machine.copy();
    scratch.add_book(2, "后来的书", &["后来的。"]);
    let dir = scratch.dir.clone();
    drop(scratch);
    let all = steps(&dir, &package, false);
    let switch = all
        .iter()
        .position(|step| step == "Switching(Marked)")
        .unwrap();
    for (at, step) in all.iter().enumerate() {
        kill::killed(step, at >= switch);
        println!("{step}：好");
    }
}

#[test]
fn merge_killed_at_every_step_is_all_old_or_all_new() {
    // 第二台的做法：从第一台起步，之后第一台改了一段、添了一本。
    let scene = || {
        let first = Machine::with_two_books();
        let second = first.copy();
        first.edit(
            0,
            "UPDATE paragraphs SET text = '那边改的。' WHERE id = '段0-0'",
        );
        first.add_book(2, "后来的书", &["后来的。"]);
        let package = first.backup(Scope::Library);
        let dir = second.dir.clone();
        drop(second);
        (dir, package)
    };
    let (dir, package) = scene();
    let all = steps(&dir, &package, true);
    let switch = all
        .iter()
        .position(|step| step == "Switching(Marked)")
        .unwrap();
    for (at, step) in all.iter().enumerate() {
        let (dir, package) = scene();
        kill::kill_at(&dir, &package, step, true);
        let shelf = shelf(&dir, Some(0));
        ai7_store::restore::tidy(shelf.dir()).unwrap();
        let books: i64 = shelf
            .library()
            .read()
            .unwrap()
            .query_row("SELECT count(*) FROM books", [], |row| row.get(0))
            .unwrap();
        let text: String = shelf
            .book(book(0))
            .read()
            .unwrap()
            .query_row(
                "SELECT text FROM paragraphs WHERE id = '段0-0'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let expected = if at >= switch {
            (3, "那边改的。")
        } else {
            (2, "第一段。")
        };
        assert_eq!((books, text.as_str()), expected, "{step}");
        println!("{step}：好");
    }
}

/// 五千本书的书目首屏和搜索，预算 1 秒（verification.md 的初值）；
/// 二十本、每本两千段的整库备份、恢复、合并各用多久，只报不卡。
#[test]
fn a_large_library_stays_quick() {
    let machine = Machine::empty();
    let rows: Vec<String> = (0..5000)
        .map(|n| {
            format!(
                "INSERT INTO books (id, manuscript, title, touched_at)
                 VALUES ('00000000-0000-4000-9000-{n:012}', '00000000-0000-4000-a000-{n:012}',
                     '样书{n}', {n});"
            )
        })
        .collect();
    machine.catalog(&rows.join(""));
    for (name, request) in [
        ("首屏", ReadBooks::default()),
        (
            "按书名",
            ReadBooks {
                order: BookOrder::Title,
                ..ReadBooks::default()
            },
        ),
        (
            "搜索",
            ReadBooks {
                search: Some("样书4999".into()),
                ..ReadBooks::default()
            },
        ),
        (
            "搜不到",
            ReadBooks {
                search: Some("没有这本".into()),
                ..ReadBooks::default()
            },
        ),
    ] {
        let mut library = machine.shelf().library().read().unwrap();
        let start = Instant::now();
        ai7_manuscript::books::page(&mut library, &request).unwrap();
        let took = start.elapsed();
        println!("{name}：{took:?}");
        assert!(took.as_secs_f64() < 1.0, "{name} {took:?}");
    }

    let large = Machine::empty();
    for at in 0..20 {
        let texts = vec!["院子里的桂花开了一半，风一过就落在石阶上。"; 2000];
        let id = format!("00000000-0000-4000-8000-{:012}", at + 1);
        fill(&large, &id, at, &texts);
    }
    let start = Instant::now();
    let package = large.backup(Scope::Library);
    println!("备份 20 本×2000 段：{:?}", start.elapsed());
    let mut second = Machine::empty();
    let start = Instant::now();
    second.restore(&package, BackupScope::Library).unwrap();
    println!("恢复到空库：{:?}", start.elapsed());
    let start = Instant::now();
    second.restore(&package, BackupScope::Library).unwrap();
    println!("恢复盖掉同样大的库：{:?}", start.elapsed());
    let start = Instant::now();
    second.merge(&package, None);
    println!("合并同一个包（无变化）：{:?}", start.elapsed());
}

fn fill(machine: &Machine, id: &str, at: usize, texts: &[&str]) {
    use ai7_store::not_written;
    let book: ai7_protocol::ids::BookId = id.parse().unwrap();
    let rows: Vec<String> = texts
        .iter()
        .enumerate()
        .map(|(place, text)| {
            format!(
                "INSERT INTO paragraphs (id, manuscript, place, text)
                 VALUES ('段{at}-{place}', '稿{at}', {}, '{text}');",
                (place as i64 + 1) << 32
            )
        })
        .collect();
    let sql = format!(
        "INSERT INTO manuscripts (id, book) VALUES ('稿{at}', '{id}'); {}",
        rows.join("")
    );
    let id = id.to_owned();
    machine
        .shelf()
        .create_book(
            book,
            None,
            move |write| {
                write
                    .execute(
                        "INSERT INTO books (id, manuscript, title) VALUES (?1, ?2, ?3)",
                        [&id, &format!("稿{at}"), &format!("大书{at}")],
                    )
                    .map(drop)
                    .map_err(not_written)
            },
            |write| write.execute_batch(&sql).map_err(not_written),
            &mut |_| {},
        )
        .unwrap();
}
