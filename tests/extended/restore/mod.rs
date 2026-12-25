//! 逐步强杀（恢复和合并的每一步），随机改动的合并，和大一些的书库要多久。书稿都是自拟的。

#[path = "../../fast/restore/kill.rs"]
mod kill;
#[path = "../../fast/restore/random.rs"]
mod random;
// 快测试用的那一套，这里只用到一部分。
#[allow(dead_code)]
#[path = "../../fast/restore/support.rs"]
mod support;

use std::{
    ops::ControlFlow,
    path::Path,
    sync::{Condvar, Mutex},
    time::Instant,
};

use ai7_protocol::ops::{
    backup::BackupScope,
    library::{BookOrder, ReadBooks},
};
use ai7_store::backup::Scope;
use kill::Job;
pub use support::*;

/// 各自独立的几局分开同时跑。这一组的几条测试合起来最多同时跑 4 局。
fn apart<T: Sync>(games: &[T], play: impl Fn(&T) + Sync) {
    static FREE: Mutex<usize> = Mutex::new(4);
    static FREED: Condvar = Condvar::new();
    struct Turn;
    impl Drop for Turn {
        fn drop(&mut self) {
            *FREE.lock().unwrap() += 1;
            FREED.notify_one();
        }
    }
    std::thread::scope(|scope| {
        for game in games {
            let play = &play;
            scope.spawn(move || {
                let mut free = FREED
                    .wait_while(FREE.lock().unwrap(), |free| *free == 0)
                    .unwrap();
                *free -= 1;
                drop(free);
                let _turn = Turn;
                play(game);
            });
        }
    });
}

/// 走一遍，记下经过的每一步，和从第几步起算换上去了。
fn steps(dir: &Path, package: &Path, job: Job) -> (Vec<String>, usize) {
    let shelf = shelf(dir, Some(0));
    let mut seen = Vec::new();
    job.run(&shelf, package, &mut |step| {
        seen.push(format!("{step:?}"));
        ControlFlow::Continue(())
    });
    seen.dedup();
    let marked = seen.iter().position(|step| step == "Switching(Marked)");
    (seen, marked.unwrap())
}

fn restore_killed_at_every_step(job: Job) {
    let machine = Machine::with_two_books();
    let package = machine.backup(Scope::Library);
    let scratch = machine.copy();
    scratch.add_book(2, "后来的书", &["后来的。"]);
    let dir = scratch.dir.clone();
    drop(scratch);
    let (all, switch) = steps(&dir, &package, job);
    let all: Vec<_> = all.iter().enumerate().collect();
    apart(&all, |(at, step)| {
        kill::killed(job, step, *at >= switch);
        println!("{step}：好");
    });
}

/// 整库恢复的每一步被杀：标记写稳以前是旧的，以后是新的。
#[test]
fn restore_killed_at_every_step_is_all_old_or_all_new() {
    restore_killed_at_every_step(Job::Restore);
}

#[test]
fn restoring_one_book_killed_at_every_step_is_all_old_or_all_new() {
    restore_killed_at_every_step(Job::RestoreBook);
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
    let (all, switch) = steps(&dir, &package, Job::Merge);
    let all: Vec<_> = all.iter().enumerate().collect();
    apart(&all, |(at, step)| {
        let (dir, package) = scene();
        kill::kill_at(&dir, &package, step, Job::Merge);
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
                &real("SELECT text FROM paragraphs WHERE id = '段0-0'"),
                [],
                |row| row.get(0),
            )
            .unwrap();
        let expected = if *at >= switch {
            (3, "那边改的。")
        } else {
            (2, "第一段。")
        };
        assert_eq!((books, text.as_str()), expected, "{step}");
        println!("{step}：好");
    });
}

/// 比快测试多玩一些：本数多，每本接连几轮，换几组种子。
#[test]
fn many_random_edits_merge_by_the_rule() {
    apart(&[1, 1000, 77_777], |seed| random::play(48, 3, *seed));
}

#[test]
fn many_random_rounds_on_three_machines_lose_no_words() {
    apart(&[1, 1000, 77_777], |seed| random::play_three(16, 6, *seed));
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
