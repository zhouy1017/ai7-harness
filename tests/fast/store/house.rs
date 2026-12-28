//! 本社那一本：第一次用到才建，任务、外发、防重、备份、恢复、合并照别的书一样走，哪张清单里都不出现。

use std::{fs, ops::ControlFlow, thread};

use ai7_protocol::{
    error::{ErrorKind, NotFound},
    ids::BookId,
    ops::{
        backup::{BackupDamage, BackupScope, BackupWhy},
        library::{BookShelf, ReadBooks},
        restore::{MergeSide, MergeWhat},
    },
};
use ai7_store::{
    backup::{self, Damage, IfDamaged, Outcome, Scope, Titled, Why},
    house, not_written,
    queue::{Store, Target},
    relay,
};

use super::{Fixture, kill, one, rows};
use crate::restore::{BOOKS, Machine};

const HOUSE: BookId = BookId::HOUSE;

fn run(store: &Store, sql: &str) {
    let sql = sql.to_owned();
    store
        .run(move |write| write.execute_batch(&sql).map_err(not_written))
        .unwrap();
}

/// 写得进去没有。
fn accepts(store: &Store, sql: &str) -> bool {
    let sql = sql.to_owned();
    store
        .run(move |write| write.execute_batch(&sql).map_err(not_written))
        .is_ok()
}

fn list(store: &Store, sql: &str) -> Vec<String> {
    let reader = store.read().unwrap();
    reader
        .prepare(sql)
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// 本社那一本里有几个任务正在做，任务页上也列着。
fn at_work(machine: &Machine, n: usize) {
    let book = house::open(machine.shelf()).unwrap();
    run(&book, &rows::book(n, "本社的活"));
    machine.catalog(&format!(
        "INSERT INTO task_list (task, book, kind, title, state, page, started_at, changed_at)
             VALUES ('任务{n}', '{HOUSE}', 'review', '自拟', 'running', 'running', 1, 2)"
    ));
}

const TASKS: &str = "SELECT id || ' ' || state FROM tasks ORDER BY id";
const ATTEMPTS: &str = "SELECT id || ' ' || coalesce(outcome, stage) FROM attempts ORDER BY id";
const LISTED: &str =
    "SELECT task || ' ' || state || ' ' || (book = '0a170000-0000-4000-8000-000000000001')
     FROM task_list ORDER BY task";

/// 各处同时头一次用到，也只建一次。里面有一份空稿、一个版本、一个稿次；书目里没有它，书目也没有变过。
#[test]
fn it_is_made_once_and_never_listed() {
    let fixture = Fixture::new(&["秋夜"]);
    let library = fixture.shelf.library();
    let catalog = "SELECT version FROM partition_versions WHERE area = 'catalog'";
    let before: i64 = one(library, catalog);
    assert!(!fixture.shelf.dir().book(HOUSE).exists());
    thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| house::open(&fixture.shelf).unwrap());
        }
    });
    let house = house::open(&fixture.shelf).unwrap();
    let inside: String = one(
        &house,
        "SELECT m.id || ' ' || v.id || ' ' || r.id || ' ' || r.number || (SELECT count(*) FROM paragraphs)
         FROM manuscripts AS m JOIN versions AS v ON v.manuscript = m.id
              JOIN rounds AS r ON r.manuscript = m.id AND r.content = v.id AND v.round = r.id",
    );
    let [manuscript, version, round] =
        [2, 4, 3].map(|last| format!("0a170000-0000-4000-8000-00000000000{last}"));
    assert_eq!(inside, format!("{manuscript} {version} {round} 10"));

    assert_eq!(one::<i64>(library, catalog), before);
    let listed = |shelf: BookShelf| -> Vec<BookId> {
        let ask = ReadBooks {
            shelf,
            ..ReadBooks::default()
        };
        let (page, _) = ai7_manuscript::books::page(&mut library.read().unwrap(), &ask).unwrap();
        page.items.iter().map(|book| book.id).collect()
    };
    assert_eq!(listed(BookShelf::InUse), [fixture.id]);
    assert!(listed(BookShelf::Removed).is_empty());
}

/// 建到哪一步断电，再打开都接得上：要么已经有了，要么一点不剩、用到时重新建。
#[test]
fn made_halfway_it_is_taken_up_again() {
    for at in [
        "Registered",
        "BookWritten",
        "OriginalPlaced",
        "BookPlaced",
        "Published",
    ] {
        let dir = ai7_tests::new_data_dir();
        kill::kill_at(&dir, &format!("house:{at}"));
        let shelf = crate::restore::shelf(&dir, None);
        let made = ["BookPlaced", "Published"].contains(&at);
        let states = list(shelf.library(), "SELECT state FROM books");
        assert_eq!(states, if made { vec!["house"] } else { vec![] }, "{at}");
        assert_eq!(shelf.dir().book(HOUSE).exists(), made, "{at}");
        let left = fs::read_dir(dir.join("books")).map_or(0, |found| found.count());
        assert_eq!(left, usize::from(made), "{at}");
        let house = house::open(&shelf).unwrap();
        assert_eq!(one::<i64>(&house, "SELECT count(*) FROM rounds"), 1, "{at}");
    }
}

/// 文件在、本社库却没有登记的，接着用，不盖掉：里面记着发过什么。
#[test]
fn an_unlisted_one_is_taken_in() {
    let machine = Machine::with_two_books();
    at_work(&machine, 7);
    machine.catalog(&format!("DELETE FROM books WHERE id = '{HOUSE}'"));
    let house = house::open(machine.shelf()).unwrap();
    assert_eq!(one::<i64>(&house, "SELECT count(*) FROM attempts"), 5);
    let state = format!("SELECT state FROM books WHERE id = '{HOUSE}'");
    assert_eq!(machine.in_library(&state), ["house"]);
}

/// 同样的内容不发两次、跨库的事送到本社库、重启以后还在：和别的书一样。
#[test]
fn work_goes_on_in_it_as_in_any_other_book() {
    let mut machine = Machine::with_two_books();
    at_work(&machine, 7);
    let house = house::open(machine.shelf()).unwrap();
    let again = |id: &str, resends: &str| {
        format!(
            "INSERT INTO attempts (id, send_key, number, resends, step, process, stage, route, sent)
                 VALUES ('{id}', '键收到7', 2, {resends}, '任务7/check-1/read/1', '新进程', 'registered', '{{}}', '[]')"
        )
    };
    assert!(!accepts(&house, &again("又发", "NULL")));
    assert!(accepts(&house, &again("替着发", "'收到7'")));

    house
        .run(|write| {
            write
                .post(Target::Library, "task.listed", &"任务7")
                .map(drop)
        })
        .unwrap();
    for _ in 0..2 {
        let library = machine.shelf().library();
        relay::deliver(&house, (library, Target::Library), |write, event| {
            write
                .execute(
                    "UPDATE task_list SET done_steps = done_steps + 1 WHERE task = json_extract(?1, '$')",
                    [&event.body],
                )
                .map(drop)
                .map_err(not_written)
        })
        .unwrap();
    }
    let steps = "SELECT done_steps || '' FROM task_list WHERE task = '任务7'";
    assert_eq!(machine.in_library(steps), ["1"]);
    drop(house);
    machine.restart();
    let house = house::open(machine.shelf()).unwrap();
    assert_eq!(
        list(&house, TASKS),
        ["任务7 running", "做完7 done", "等额度7 waiting"]
    );
    assert!(!accepts(&house, &again("再发", "NULL")));
}

/// 整库备份带着它，清单和恢复预览里都不列；恢复到别处，在做的停稳了，发过的还是发过的。单独备份它是没有的。
#[test]
fn a_whole_backup_carries_it_without_listing_it() {
    let machine = Machine::with_two_books();
    at_work(&machine, 7);
    let package = machine.backup(Scope::Library);
    let manifest = backup::read_manifest(&package).unwrap();
    let ids: Vec<String> = manifest
        .books
        .iter()
        .map(|book| book.id.to_string())
        .collect();
    assert_eq!(ids, BOOKS[..2]);
    assert!(manifest.missing.is_empty());
    let file = format!("books/{HOUSE}.sqlite");
    assert!(manifest.entries.iter().any(|entry| entry.path == file));

    let to = ai7_tests::new_data_dir().join("包");
    let scope = Scope::Book { book: HOUSE };
    let error = backup::write(
        machine.shelf(),
        scope,
        &to,
        IfDamaged::BackUpTheRest,
        &mut |_| ControlFlow::Continue(()),
    );
    assert_eq!(error.unwrap_err().kind, ErrorKind::NotFound(NotFound::Book));

    // 这边另有一本，包里那一本换上来。
    let mut other = Machine::empty();
    at_work(&other, 8);
    let opened = other.open(&package).unwrap();
    let preview = opened.preview(other.shelf()).unwrap();
    assert_eq!(preview.books.len(), 2);
    assert!(preview.only_here.is_empty() && preview.missing.is_empty());
    let scope = BackupScope::Book { book: HOUSE };
    let alone = opened.restore(other.shelf(), scope, &mut |_| ControlFlow::Continue(()));
    assert_eq!(alone.unwrap_err().kind, ErrorKind::NotFound(NotFound::Book));
    let done = opened.restore(other.shelf(), BackupScope::Library, &mut |_| {
        ControlFlow::Continue(())
    });
    assert_eq!(done.unwrap().books, 2);
    drop(opened);
    other.restart();
    let house = house::open(other.shelf()).unwrap();
    assert_eq!(
        list(&house, TASKS),
        ["任务7 interrupted", "做完7 done", "等额度7 interrupted"]
    );
    assert_eq!(
        list(&house, ATTEMPTS),
        [
            "不明7 unknown",
            "在途7 unknown",
            "拒单7 window_exhausted",
            "收到7 completed",
            "登记7 unknown"
        ]
    );
    assert_eq!(other.in_library(LISTED), ["任务7 interrupted 1"]);
    assert_eq!(other.titles().len(), 2);
}

/// 恢复到一份没有它的旧备份：和别的书一样换掉，换库前自动留的那一份里有，拿回来还在。
#[test]
fn restoring_an_older_backup_puts_it_away() {
    let mut machine = Machine::with_two_books();
    let old = machine.backup(Scope::Library);
    at_work(&machine, 7);
    let opened = machine.open(&old).unwrap();
    assert!(
        opened
            .preview(machine.shelf())
            .unwrap()
            .only_here
            .is_empty()
    );
    let done = opened.restore(machine.shelf(), BackupScope::Library, &mut |_| {
        ControlFlow::Continue(())
    });
    let kept = done.unwrap().replaced;
    drop(opened);
    machine.restart();
    assert!(!machine.shelf().dir().book(HOUSE).exists());
    assert_eq!(
        machine.in_library("SELECT DISTINCT state FROM books"),
        ["ready"]
    );
    assert!(machine.in_library(LISTED).is_empty());
    let new = house::open(machine.shelf()).unwrap();
    assert!(list(&new, TASKS).is_empty());
    drop(new);

    machine
        .restore(kept.as_ref(), BackupScope::Library)
        .unwrap();
    let back = house::open(machine.shelf()).unwrap();
    assert_eq!(list(&back, TASKS).len(), 3);
}

/// 它坏了，备份时照别的书一样说出来。恢复这样的包：这边有好的就留着，没有就连登记一起去掉，用到时重新建。
#[test]
fn a_damaged_one_is_reported_and_not_left_broken() {
    let mut machine = Machine::with_two_books();
    at_work(&machine, 7);
    let mut good = machine.copy();
    let mut empty = Machine::empty();
    let path = machine.shelf().dir().book(HOUSE);
    machine.close();
    fs::write(&path, "根本不是数据库".repeat(100)).unwrap();
    machine.start();
    let to = ai7_tests::new_data_dir().join("包");
    let stopped = backup::write(
        machine.shelf(),
        Scope::Library,
        &to,
        IfDamaged::Stop,
        &mut |_| ControlFlow::Continue(()),
    );
    let lost = Damage::Book {
        book: Titled {
            id: HOUSE,
            title: "本社".into(),
        },
        why: Why::Unreadable,
    };
    assert_eq!(stopped.unwrap(), Outcome::Damaged(vec![lost.clone()]));
    let package = machine.backup(Scope::Library);
    assert_eq!(backup::read_manifest(&package).unwrap().missing, [lost]);

    let seen = good.open(&package).unwrap().preview(good.shelf()).unwrap();
    assert!(matches!(
        &seen.missing[..],
        [BackupDamage::Book {
            why: BackupWhy::Unreadable,
            ..
        }]
    ));
    good.restore(&package, BackupScope::Library).unwrap();
    let house = house::open(good.shelf()).unwrap();
    assert_eq!(list(&house, TASKS).len(), 3);
    assert_eq!(good.in_library(LISTED), ["任务7 interrupted 1"]);
    empty.restore(&package, BackupScope::Library).unwrap();
    assert!(empty.in_library(LISTED).is_empty());
    let house = house::open(empty.shelf()).unwrap();
    assert!(list(&house, TASKS).is_empty());
}

/// 两台各自建的是同一本：两边的任务都在，发过的都认得，哪张清单、哪个数里都没有它。再并一次什么也不变。
#[test]
fn two_machines_have_the_same_one() {
    let start = Machine::with_two_books().copy();
    let (mut here, mut there, mut without) = (start.copy(), start.copy(), start.copy());
    at_work(&here, 7);
    at_work(&there, 8);
    // 有一本书正好也叫“本社”，不当成它。
    without.catalog(&format!(
        "UPDATE books SET title = '本社' WHERE id = '{}'",
        BOOKS[0]
    ));
    let package = there.backup(Scope::Library);
    let expected = ["任务8 interrupted", "做完8 done", "等额度8 interrupted"];
    for (machine, own) in [
        (
            &mut here,
            vec!["任务7 running", "做完7 done", "等额度7 waiting"],
        ),
        (&mut without, vec![]),
    ] {
        let seen = machine.preview(&package);
        assert!(seen.changes);
        assert_eq!(seen.preview.conflicts, 0);
        assert_eq!(seen.books(None).items.len(), 2);
        let books = seen
            .preview
            .lines
            .iter()
            .find(|line| line.what == MergeWhat::Books);
        let books = books.unwrap();
        assert_eq!(books.added + books.same + books.updated + books.kept, 2);
        machine.merge(&package, None);
        let house = house::open(machine.shelf()).unwrap();
        let mut tasks: Vec<String> = own.iter().map(|task| (*task).to_owned()).collect();
        tasks.extend(expected.map(String::from));
        tasks.sort();
        assert_eq!(list(&house, TASKS), tasks);
        assert_eq!(
            one::<i64>(&house, "SELECT count(*) FROM rounds WHERE number = 1"),
            1
        );
        assert!(
            machine
                .in_library(LISTED)
                .contains(&"任务8 interrupted 1".to_owned())
        );
        drop(house);
        assert!(!machine.preview(&package).changes);
        assert_eq!(machine.titles().len(), 2);
    }
    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(list(&house::open(there.shelf()).unwrap(), TASKS).len(), 6);

    // 里面两边都改过的照样问，只是不说是哪本书。
    let both = |machine: &Machine, text: &str| {
        let sql = format!("UPDATE work_files SET content = '{text}' WHERE id = '对话7/草稿.md'");
        run(&house::open(machine.shelf()).unwrap(), &sql);
    };
    both(&here, "这边改的");
    both(&there, "那边改的");
    let package = there.backup(Scope::Library);
    let conflicts = here.preview(&package).conflicts(None).items;
    assert_eq!(conflicts.len(), 1);
    assert!(conflicts[0].book.is_none() && conflicts[0].ours.is_some());
    here.merge(&package, Some(MergeSide::Theirs));
    let content = "SELECT content FROM work_files WHERE id = '对话7/草稿.md'";
    assert_eq!(
        one::<String>(&house::open(here.shelf()).unwrap(), content),
        "那边改的"
    );
}

/// 这边那一本读不出来：别的照样并，它不动，要说出来。
#[test]
fn a_broken_one_here_is_left_alone_and_said() {
    let mut here = Machine::with_two_books();
    at_work(&here, 7);
    let there = here.copy();
    at_work(&there, 8);
    there.catalog(
        "INSERT INTO rules (id, layer, kind, text) VALUES ('规', 'house', 'term', '自拟');
         INSERT INTO learning_switches (id, is_on) VALUES ('总开关', 0)",
    );
    let path = here.shelf().dir().book(HOUSE);
    here.close();
    let garbage = "根本不是数据库".repeat(100);
    fs::write(&path, &garbage).unwrap();
    here.start();
    let package = there.backup(Scope::Library);
    let seen = here.preview(&package).books(None).items;
    let said: Vec<&str> = seen.iter().map(|one| &*one.book.title).collect();
    assert_eq!(said, ["秋夜集", "渡口", "本社"]);
    here.merge(&package, None);
    assert_eq!(fs::read(&path).unwrap(), garbage.as_bytes());
    assert_eq!(here.in_library("SELECT id FROM rules"), ["规"]);
    assert_eq!(
        here.in_library("SELECT id FROM learning_switches"),
        ["总开关"]
    );
    assert_eq!(here.in_library(LISTED), ["任务7 running 1"]);
}
