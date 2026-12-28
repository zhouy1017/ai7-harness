//! 强杀：真的起一个子进程，让它走到指定的地方停住，再杀掉，然后重新打开来核。
//!
//! 子进程就是这个测试程序自己，只跑 [`child`]。`tests/extended/store/` 也用这个文件。

use std::{
    env, fs,
    io::{BufRead, BufReader},
    ops::ControlFlow,
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
};

use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, PackageId, WriteId},
    ops::backup::BackupScope,
};
use ai7_store::{
    house,
    migrate::{self, Format, LIBRARY, Stage, Target},
    not_written,
    queue::{self, DataDir, Request, Store, Write},
    relay,
    restore::Package,
    shelf::Shelf,
};
use rusqlite::Connection;

const DIR: &str = "AI7_KILL_DIR";
const AT: &str = "AI7_KILL_AT";

/// 子进程入口。平时什么也不做。
#[test]
fn child() {
    let (Ok(at), Some(dir)) = (env::var(AT), env::var_os(DIR)) else {
        return;
    };
    let dir = Path::new(&dir);
    let (what, at) = at.split_once(':').unwrap();
    match what {
        "migrate" => upgrade(dir, at),
        "stage three" => {
            open(dir, &migrate::BOOK, &mut |stage| {
                stop_if(&format!("{stage:?}"), at)
            });
        }
        "make" => make(dir, at),
        "house" => {
            let mut on = |step| stop_if(&format!("{step:?}"), at);
            house::open_watched(&shelf(dir), &mut on).unwrap();
        }
        "relay" => send_events(dir, at),
        "queue" => write_two(dir, at),
        "replace all" => shelf(dir)
            .replace_all(&mut |step| stop_if(&format!("{step:?}"), at))
            .unwrap(),
        "replace book" => {
            let at = at.to_owned();
            let on = move |step| stop_if(&format!("{step:?}"), &at);
            let book = shelf(dir).replace_book(BOOK.parse().unwrap(), on);
            book.opened().unwrap();
        }
        "put back" => put_back(dir, at),
        other => panic!("不认得 {other}"),
    }
    panic!("没有停在 {at}");
}

/// 到了指定的地方就报告一声，然后一直等着被杀。
fn stop_if(here: &str, at: &str) {
    if here == at {
        println!("\n停住了");
        loop {
            std::thread::park();
        }
    }
}

/// 子进程在 `dir` 上做 `at` 冒号前面的那件事，走到后面的地方时被杀。
pub fn kill_at(dir: &Path, at: &str) {
    let (_, module) = module_path!().split_once("::").unwrap();
    let mut child = Command::new(env::current_exe().unwrap())
        .args([&format!("{module}::child"), "--exact", "--nocapture"])
        .env(DIR, dir)
        .env(AT, at)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let stopped = lines.any(|line| line.unwrap() == "停住了");
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(stopped, "子进程没有走到 {at}");
}

const OLD: Format = Format {
    kind: LIBRARY.kind,
    application_id: LIBRARY.application_id,
    migrations: &[LIBRARY.migrations[0]],
};
const NEW: Format = Format {
    kind: LIBRARY.kind,
    application_id: LIBRARY.application_id,
    migrations: &[
        LIBRARY.migrations[0],
        (
            9001,
            "ALTER TABLE outbox ADD COLUMN note TEXT NOT NULL DEFAULT '新';",
        ),
        (9002, "UPDATE outbox SET note = kind;"),
    ],
};

fn open(dir: &Path, format: &Format, on: &mut dyn FnMut(Stage)) -> Connection {
    let target = Target {
        path: &dir.join("old.sqlite"),
        copies: &dir.join("copies"),
        low_water: 0,
    };
    migrate::open(&target, format, Some("库"), on).unwrap()
}

fn upgrade(dir: &Path, at: &str) {
    open(dir, &NEW, &mut |stage| {
        let name = format!("{stage:?}");
        stop_if(name.split([' ', '(']).next().unwrap(), at);
    });
}

/// 升级走到 `at` 时被杀：原库的内容一个不少，再打开就升完，旧程序也还能用副本。
pub fn migration_killed(at: &str) {
    let dir = ai7_tests::new_data_dir();
    let old = open(&dir, &OLD, &mut |_| {});
    old.execute_batch(
        "INSERT INTO outbox (id, target, kind, body) VALUES ('甲', 'library', '一', ''), ('乙', 'library', '二', '');",
    )
    .unwrap();
    drop(old);
    kill_at(&dir, &format!("migrate:{at}"));

    if at != "Committed" {
        // 还没提交，旧程序照样打得开。
        let old = open(&dir, &OLD, &mut |_| {});
        assert_eq!(kinds(&old, "kind"), "一二");
    }
    let new = open(&dir, &NEW, &mut |_| {});
    assert_eq!(kinds(&new, "note"), "一二");
    migrate::check(&new).unwrap();
    let copies: Vec<_> = fs::read_dir(dir.join("copies"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(copies, ["old.v1.sqlite"], "半截的副本不留");
    let copy = Connection::open(dir.join("copies/old.v1.sqlite")).unwrap();
    migrate::check(&copy).unwrap();
    assert_eq!(kinds(&copy, "kind"), "一二");
}

/// 真的脚本，书库升到第三、第四阶段的一半被杀：原来的格式和内容都在，再打开就升完。
#[test]
fn a_book_killed_halfway_through_stage_three_is_finished_next_time() {
    let all = migrate::BOOK.migrations;
    let before = Format {
        migrations: &all[..all.partition_point(|one| one.0 <= 20)],
        ..migrate::BOOK
    };
    let dir = ai7_tests::new_data_dir();
    let old = open(&dir, &before, &mut |_| {});
    old.execute_batch(
        "INSERT INTO manuscripts (id, book) VALUES ('稿', '库');
         INSERT INTO paragraphs (id, manuscript, place, text) VALUES ('段', '稿', 0, '秋夜');",
    )
    .unwrap();
    drop(old);
    let text = |connection: &Connection| -> String {
        connection
            .query_row("SELECT hex(rev) || text FROM paragraphs", [], |row| {
                row.get(0)
            })
            .unwrap()
    };
    let version = |connection: &Connection| -> u32 {
        connection
            .query_row("SELECT user_version FROM pragma_user_version", [], |row| {
                row.get(0)
            })
            .unwrap()
    };
    let was = text(&open(&dir, &before, &mut |_| {}));
    for at in ["Applied(24)", "Applied(27)", "Applied(37)", "Checked"] {
        kill_at(&dir, &format!("stage three:{at}"));
        let old = open(&dir, &before, &mut |_| {});
        assert_eq!(
            (version(&old), text(&old)),
            (before.latest(), was.clone()),
            "{at}"
        );
    }
    let new = open(&dir, &migrate::BOOK, &mut |_| {});
    assert_eq!((version(&new), text(&new)), (migrate::BOOK.latest(), was));
    migrate::check(&new).unwrap();
    new.execute_batch(
        "INSERT INTO tasks (id, kind, title, frozen) VALUES ('任', 'ask', '问', '{}')",
    )
    .unwrap();
}

fn kinds(connection: &Connection, column: &str) -> String {
    connection
        .query_row(
            &format!("SELECT group_concat({column}, '') FROM outbox"),
            [],
            |row| row.get(0),
        )
        .unwrap()
}

const BOOK: &str = "00000000-0000-4000-8000-000000000001";

fn shelf(dir: &Path) -> Shelf {
    Shelf::open(Arc::new(DataDir::lock(dir).unwrap()), |_| Ok(()))
}

fn sql(write: &Write<'_>, sql: &str) -> Result<(), ServiceError> {
    write.execute_batch(sql).map_err(not_written)
}

fn one<T: rusqlite::types::FromSql>(store: &Store, sql: &str) -> T {
    let reader = store.read().unwrap();
    reader.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn make_book(shelf: &Shelf, original: &Path, at: &str) {
    shelf
        .create_book(
            BOOK.parse().unwrap(),
            Some(original),
            |write| {
                sql(
                    write,
                    &format!("INSERT INTO books (id, manuscript, title) VALUES ('{BOOK}', '稿', '自拟')"),
                )
            },
            |write| {
                sql(
                    write,
                    &format!("INSERT INTO manuscripts (id, book) VALUES ('稿', '{BOOK}')"),
                )?;
                stop_if("filling", at);
                sql(
                    write,
                    "INSERT INTO paragraphs (id, manuscript, place, text) VALUES ('段', '稿', 0, '秋夜')",
                )
            },
            &mut |step| stop_if(&format!("{step:?}"), at),
        )
        .unwrap();
}

fn make(dir: &Path, at: &str) {
    make_book(&shelf(dir), &dir.join("原件"), at);
}

/// 建书走到 `at` 时被杀：要么整本在，要么一点不剩，剩一点的也能重建。
pub fn making_killed(at: &str) {
    let dir = ai7_tests::new_data_dir();
    let original = dir.join("原件");
    fs::write(&original, "自拟的原件").unwrap();
    kill_at(&dir, &format!("make:{at}"));

    let shelf = shelf(&dir);
    let ready: i64 = one(
        shelf.library(),
        "SELECT count(*) FROM books WHERE state = 'ready'",
    );
    let all: i64 = one(shelf.library(), "SELECT count(*) FROM books");
    assert_eq!(ready, all, "不留准备中的");
    assert_eq!(ready == 1, ["BookPlaced", "Published"].contains(&at));
    let count = |folder: &str| fs::read_dir(dir.join(folder)).map_or(0, |found| found.count());
    if ready == 0 {
        assert_eq!(
            (count("books"), count("originals")),
            (0, 0),
            "没建成就不留文件"
        );
        make_book(&shelf, &original, "");
    }
    let book: BookId = BOOK.parse().unwrap();
    assert_eq!(
        one::<String>(&shelf.book(book), "SELECT text FROM paragraphs"),
        "秋夜"
    );
    let kept = fs::read_dir(dir.join("originals")).unwrap().next().unwrap();
    assert_eq!(
        fs::read(kept.unwrap().path()).unwrap(),
        "自拟的原件".as_bytes()
    );
    let version: i64 = one(
        shelf.library(),
        "SELECT version FROM partition_versions WHERE area = 'catalog'",
    );
    assert_eq!(version, 1, "书目只变了一次");
}

/// 换库换到 `at` 时被杀：标记写下以后，重开就是整套新的，旧的一套也还在。
pub fn replacing_killed(what: &str, at: &str) {
    let (dir, other) = (ai7_tests::new_data_dir(), ai7_tests::new_data_dir());
    for (dir, text) in [(&dir, "秋夜"), (&other, "冬夜")] {
        fs::write(dir.join("原件"), "自拟的原件").unwrap();
        let shelf = shelf(dir);
        make_book(&shelf, &dir.join("原件"), "");
        let rename = format!("UPDATE books SET title = '{text}'");
        let write = format!("UPDATE paragraphs SET text = '{text}'");
        let book = shelf.book(BOOK.parse().unwrap());
        shelf.library().run(move |one| sql(one, &rename)).unwrap();
        book.run(move |one| sql(one, &write)).unwrap();
    }
    let file = format!("books/{BOOK}.sqlite");
    fs::create_dir_all(dir.join("incoming/books")).unwrap();
    fs::copy(other.join(&file), dir.join("incoming").join(&file)).unwrap();
    if what == "all" {
        fs::copy(
            other.join("library.sqlite"),
            dir.join("incoming/library.sqlite"),
        )
        .unwrap();
    }
    kill_at(&dir, &format!("replace {what}:{at}"));

    let shelf = shelf(&dir);
    let text: String = one(
        &shelf.book(BOOK.parse().unwrap()),
        "SELECT text FROM paragraphs",
    );
    assert_eq!(text, "冬夜");
    let title: String = one(shelf.library(), "SELECT title FROM books");
    assert_eq!(title, if what == "all" { "冬夜" } else { "秋夜" });
    assert!(!dir.join("switching").exists());
    assert!(!dir.join("incoming").join(&file).exists());
    let old = Connection::open(dir.join("replaced").join(&file)).unwrap();
    let old: String = old
        .query_row("SELECT text FROM paragraphs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(old, "秋夜", "换下来的还在");
}

/// 把一本书退回数据目录里放着的那个备份包。
fn put_back(dir: &Path, at: &str) {
    let shelf = shelf(dir);
    let go = &mut |_| ControlFlow::Continue(());
    let package = Package::open(&shelf, &dir.join("包.zip"), PackageId::random(), go).unwrap();
    let scope = BackupScope::Book {
        book: BOOK.parse().unwrap(),
    };
    let on = &mut |step| {
        stop_if(&format!("{step:?}"), at);
        ControlFlow::Continue(())
    };
    package.restore(&shelf, scope, on).unwrap();
}

fn send_events(dir: &Path, at: &str) {
    let shelf = shelf(dir);
    let book = shelf.book(BOOK.parse().unwrap());
    deliver(&shelf, &book, at);
    stop_if("delivered", at);
}

/// 每件事给对方的数加上几，投重了、投漏了都看得出来。
fn deliver(shelf: &Shelf, book: &Store, at: &str) {
    let at = at.to_owned();
    relay::deliver(
        book,
        (shelf.library(), queue::Target::Library),
        move |write, event| {
            sql(
                write,
                &format!(
                    "UPDATE books SET characters = characters * 10 + {}",
                    event.body
                ),
            )?;
            stop_if(&format!("applying {}", event.body), &at);
            Ok(())
        },
    )
    .unwrap();
}

/// 补投走到 `at` 时被杀：重新送一遍，每件恰好生效一次，先后不变。
pub fn relay_killed(at: &str) {
    let dir = ai7_tests::new_data_dir();
    let original = dir.join("原件");
    fs::write(&original, "自拟的原件").unwrap();
    {
        let shelf = shelf(&dir);
        make_book(&shelf, &original, "");
        shelf
            .library()
            .run(|write| sql(write, "UPDATE books SET characters = 0"))
            .unwrap();
        shelf
            .book(BOOK.parse().unwrap())
            .run(|write| {
                for number in 1..=3 {
                    write.post(queue::Target::Library, "加", &number)?;
                }
                Ok(())
            })
            .unwrap();
    }
    kill_at(&dir, &format!("relay:{at}"));

    let shelf = shelf(&dir);
    let book = shelf.book(BOOK.parse().unwrap());
    deliver(&shelf, &book, "");
    let sum: i64 = one(shelf.library(), "SELECT characters FROM books");
    assert_eq!(sum, 123);
    let waiting: i64 = one(
        &book,
        "SELECT count(*) FROM outbox WHERE delivered_at IS NULL",
    );
    assert_eq!(waiting, 0);
}

const WRITES: [&str; 2] = [
    "00000000-0000-4000-8000-00000000000a",
    "00000000-0000-4000-8000-00000000000b",
];

fn add(number: usize, at: &str) -> impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + use<> {
    let at = at.to_owned();
    move |write| {
        sql(
            write,
            &format!(
                "INSERT INTO dropped_writes (kind, lost) VALUES ('{number}', 1) ON CONFLICT DO UPDATE SET lost = lost + 1"
            ),
        )?;
        if number == 1 {
            stop_if("second", &at);
        }
        Ok(())
    }
}

fn send_both(store: &Store, at: &str) {
    for (number, id) in WRITES.iter().enumerate() {
        let at_answer = at.to_owned();
        let write_id: WriteId = id.parse().unwrap();
        store.write(Request {
            write_id,
            op: &number,
            claim: Box::new(|| true),
            change: Box::new(add(number, at)),
            done: Box::new(move |done| {
                done.unwrap();
                stop_if("answering", &at_answer);
            }),
        });
    }
}

fn write_two(dir: &Path, at: &str) {
    let shelf = shelf(dir);
    // 占住写线程，让两个写入排进同一批。
    let (release, released) = std::sync::mpsc::channel::<()>();
    let released = std::sync::Mutex::new(released);
    shelf.library().write(Request {
        write_id: WriteId::random(),
        op: &"占住",
        claim: Box::new(|| true),
        change: Box::new(move |_| {
            let _ = released.lock().unwrap().recv();
            Ok(())
        }),
        done: Box::new(|_| {}),
    });
    send_both(shelf.library(), at);
    release.send(()).unwrap();
    shelf.library().close();
}

/// 写到 `at` 时被杀：用原写号重发，恰好各写一次。
pub fn queue_killed(at: &str) {
    let dir = ai7_tests::new_data_dir();
    kill_at(&dir, &format!("queue:{at}"));
    let shelf = shelf(&dir);
    let written = "SELECT count(*) FROM dropped_writes";
    let before: i64 = one(shelf.library(), written);
    assert_eq!(
        before,
        if at == "second" { 0 } else { 2 },
        "一批要么都在要么都不在"
    );
    send_both(shelf.library(), "");
    shelf.library().run(|_| Ok(())).unwrap();
    let counts: String = one(
        shelf.library(),
        "SELECT group_concat(kind || lost) FROM dropped_writes",
    );
    assert_eq!(counts, "01,11");
}
