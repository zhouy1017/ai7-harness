//! 单写队列：谁先谁后、谁失败退谁、丢了看得见、说不准的不说没写。

use std::{
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

use ai7_protocol::{
    error::*,
    ids::{BookId, WriteId},
    message::Area,
};
use ai7_store::{
    not_written,
    queue::{Committed, DataDir, DataDirError, LOW_LIMIT, RECEIPT_DAYS, Request, Store, Write},
    shelf::Shelf,
};
use rusqlite::params;

use super::{Fixture, failure, kill, make_book, one};

type Told = mpsc::Receiver<Result<Committed, ServiceError>>;

/// 排一次带写号的写入。
fn send(
    store: &Store,
    change: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
) -> Told {
    let (tell, told) = mpsc::channel();
    store.write(Request {
        write_id: WriteId::random(),
        op: &"改",
        claim: Box::new(|| true),
        change: Box::new(change),
        done: Box::new(move |done| {
            let _ = tell.send(done);
        }),
    });
    told
}

/// 让写线程停在手里的这一个上，后面的就都排着。放开返回的那一头，它才往下走。
fn hold(store: &Store) -> (mpsc::Sender<()>, Told) {
    let (release, released) = mpsc::channel::<()>();
    let (arrive, arrived) = mpsc::channel();
    let released = Mutex::new(released);
    let told = send(store, move |_| {
        let _ = arrive.send(());
        let _ = released.lock().unwrap().recv();
        Ok(())
    });
    arrived.recv().unwrap();
    (release, told)
}

fn note(write: &Write<'_>, what: &str) -> Result<(), ServiceError> {
    write
        .execute(
            "INSERT INTO paragraphs (id, manuscript, place, text) VALUES (?1, '稿', 0, '')",
            [what],
        )
        .map(drop)
        .map_err(not_written)
}

fn noted(fixture: &Fixture) -> String {
    fixture.one(
        "SELECT coalesce(group_concat(id), '') FROM (SELECT id FROM paragraphs ORDER BY rowid)",
    )
}

#[test]
fn one_failure_in_a_batch_takes_only_itself_back() {
    let fixture = Fixture::new(&[]);
    let (release, _) = hold(&fixture.book);
    let id = fixture.id;
    let first = send(&fixture.book, move |write| {
        write.touch(id, Area::Text)?;
        note(write, "甲")
    });
    let bad = send(&fixture.book, move |write| {
        write.touch(id, Area::Marks)?;
        note(write, "写了一半")?;
        Err(failure())
    });
    let last = send(&fixture.book, |write| note(write, "乙"));
    release.send(()).unwrap();

    assert_eq!(
        first
            .recv()
            .unwrap()
            .unwrap()
            .receipt
            .unwrap()
            .changed
            .len(),
        1
    );
    assert_eq!(bad.recv().unwrap(), Err(failure()));
    last.recv().unwrap().unwrap();
    assert_eq!(noted(&fixture), "甲,乙");
    // 退掉的那一个，版本号和回执也没有留下。
    let areas: String = fixture.one("SELECT group_concat(area || version) FROM partition_versions");
    assert_eq!(areas, "text1");
    assert_eq!(fixture.one::<i64>("SELECT count(*) FROM writes"), 3);
}

/// 磁盘写满时数据库会把整个事务退掉。同一批里别的写入没有错，要重做，不能跟着没了。
#[test]
fn a_full_disk_in_one_write_does_not_lose_its_neighbours() {
    let fixture = Fixture::new(&[]);
    let (release, _) = hold(&fixture.book);
    let runs = Arc::new(Mutex::new(0));
    let counted = runs.clone();
    let first = send(&fixture.book, move |write| {
        *counted.lock().unwrap() += 1;
        note(write, "甲")
    });
    let huge = send(&fixture.book, |write| {
        let pages: i64 = write
            .query_row("PRAGMA page_count", [], |row| row.get(0))
            .map_err(not_written)?;
        write
            .query_row(
                &format!("PRAGMA max_page_count = {}", pages + 8),
                [],
                |_| Ok(()),
            )
            .map_err(not_written)?;
        write
            .execute(
                "INSERT INTO applied_events (source, event) VALUES (hex(randomblob(500000)), '')",
                [],
            )
            .map(drop)
            .map_err(not_written)
    });
    let last = send(&fixture.book, |write| note(write, "乙"));
    release.send(()).unwrap();

    first.recv().unwrap().unwrap();
    let error = huge.recv().unwrap().unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::NothingWritten)
    );
    assert_eq!(error.detail.as_deref(), Some("sqlite 13"));
    last.recv().unwrap().unwrap();
    assert_eq!(noted(&fixture), "甲,乙");
    assert_eq!(*runs.lock().unwrap(), 2, "整个事务真的被退掉过");
}

#[test]
fn when_the_commit_fails_nobody_is_told_it_was_or_was_not_written() {
    let fixture = Fixture::new(&[]);
    let (release, held) = hold(&fixture.book);
    // 推迟到提交时才查的外键，这里让提交失败。
    let broken = send(&fixture.book, |write| {
        write
            .execute_batch(
                "PRAGMA defer_foreign_keys = ON;
                 INSERT INTO paragraphs (id, manuscript, place, text) VALUES ('丙', '没有', 0, '');",
            )
            .map_err(not_written)
    });
    let neighbour = send(&fixture.book, |write| note(write, "甲"));
    let refused = send(&fixture.book, |_| Err(failure()));
    release.send(()).unwrap();

    held.recv().unwrap().unwrap();
    for told in [broken, neighbour] {
        let error = told.recv().unwrap().unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt)
        );
        assert_eq!(error.next, NextStep::CheckResult);
    }
    assert_eq!(
        refused.recv().unwrap(),
        Err(failure()),
        "自己没做成的照实说没写"
    );
    // 队列还能用。
    send(&fixture.book, |write| note(write, "乙"))
        .recv()
        .unwrap()
        .unwrap();
    assert_eq!(noted(&fixture), "乙");
}

#[test]
fn a_high_write_cuts_in_front_of_waiting_low_ones() {
    let fixture = Fixture::new(&[]);
    let (release, _) = hold(&fixture.book);
    let (arrive, arrived) = mpsc::channel();
    let (go, gone) = mpsc::channel::<()>();
    let gone = Mutex::new(gone);
    // 第一个低优先的做到一半，等着高优先的来。
    fixture.book.low("log", None, move |write| {
        let _ = arrive.send(());
        let _ = gone.lock().unwrap().recv();
        note(write, "低一")
    });
    fixture.book.low("log", None, |write| note(write, "低二"));
    fixture.book.low("log", None, |write| note(write, "低三"));
    release.send(()).unwrap();
    arrived.recv().unwrap();
    let high = send(&fixture.book, |write| note(write, "高"));
    go.send(()).unwrap();
    high.recv().unwrap().unwrap();
    // 低优先的一个没少，只是让了路。
    fixture.book.close();
    let reader = rusqlite_open(&fixture);
    let order: String = reader
        .query_row(
            "SELECT group_concat(id) FROM (SELECT id FROM paragraphs ORDER BY rowid)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(order, "低一,高,低二,低三");
}

fn rusqlite_open(fixture: &Fixture) -> rusqlite::Connection {
    let path = fixture.shelf.dir().book(fixture.id);
    rusqlite::Connection::open(path).unwrap()
}

#[test]
fn low_writes_merge_and_what_is_dropped_can_be_seen() {
    let fixture = Fixture::new(&[]);
    let (release, _) = hold(&fixture.book);
    for number in 0..3 {
        let name = format!("额度{number}");
        let change = move |write: &mut Write<'_>| note(write, &name);
        fixture.book.low("quota", Some("账号".into()), change);
    }
    // 坏的那一个不拖累别人，自己算丢了。
    fixture.book.low("broken", None, |write| {
        note(write, "写了一半")?;
        Err(failure())
    });
    for _ in 0..LOW_LIMIT {
        fixture.book.low("log", None, |_| Ok(()));
    }
    // 排不下，丢的是最早的两个：额度和坏的。
    assert_eq!(
        fixture.book.lost().unwrap(),
        [("broken".into(), 1), ("quota".into(), 1)].into()
    );
    fixture.book.low("quota", Some("账号".into()), |write| {
        note(write, "额度新")
    });
    fixture.book.low("quota", Some("账号".into()), |write| {
        note(write, "额度最新")
    });
    fixture.book.low("broken", None, |write| {
        note(write, "写了一半")?;
        Err(failure())
    });
    release.send(()).unwrap();
    fixture.book.close();

    // 关掉重开还看得见。
    let (_shelf, book) = reopen(fixture.shelf, fixture.id);
    let lost = book.lost().unwrap();
    assert_eq!(
        lost,
        [("broken".into(), 2), ("log".into(), 2), ("quota".into(), 1)].into()
    );
    let kept: String = one(&book, "SELECT group_concat(id) FROM paragraphs");
    assert_eq!(kept, "额度最新");
}

fn reopen(shelf: Shelf, book: BookId) -> (Shelf, Arc<Store>) {
    let dir = shelf.dir().clone();
    shelf.close(|_| Ok(())).unwrap();
    let shelf = Shelf::open(dir, |_| Ok(()));
    let book = shelf.book(book);
    (shelf, book)
}

#[test]
fn a_nearly_full_disk_stops_new_writes_but_not_the_finishing_ones() {
    let path = ai7_tests::new_data_dir();
    let book = BookId::random();
    {
        let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
        make_book(&shelf, book, None, |write| {
            super::fill(write, book, &[], &[])
        })
        .unwrap();
        shelf.close(|_| Ok(())).unwrap();
    }
    let dir = DataDir::lock(&path).unwrap().with_low_water(u64::MAX);
    let shelf = Shelf::open(Arc::new(dir), |_| Ok(()));
    let store = shelf.book(book);
    let error = send(&store, |write| note(write, "甲"))
        .recv()
        .unwrap()
        .unwrap_err();
    assert!(matches!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::DiskLow { .. })
    ));
    assert!(error.retryable);
    store.low("log", None, |write| note(write, "低"));
    store.finish(|write| note(write, "收尾")).unwrap();
    let kept: String = one(&store, "SELECT group_concat(id) FROM paragraphs");
    assert_eq!(kept, "收尾");
    assert_eq!(store.lost().unwrap(), [("log".into(), 1)].into());

    // 新书也不收，不留下半本。
    let error = make_book(&shelf, BookId::random(), None, |_| Ok(())).unwrap_err();
    assert!(matches!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::DiskLow { .. })
    ));
    assert_eq!(one::<i64>(shelf.library(), "SELECT count(*) FROM books"), 1);
}

#[test]
fn reads_go_on_while_a_write_is_stuck() {
    let fixture = Fixture::new(&["秋夜"]);
    let (release, told) = hold(&fixture.book);
    let (tell, done) = mpsc::channel();
    std::thread::scope(|scope| {
        for _ in 0..8 {
            let (tell, book) = (tell.clone(), &fixture.book);
            scope.spawn(move || tell.send(one::<String>(book, "SELECT text FROM paragraphs")));
        }
        for _ in 0..8 {
            assert_eq!(done.recv_timeout(Duration::from_secs(10)).unwrap(), "秋夜");
        }
    });
    release.send(()).unwrap();
    told.recv().unwrap().unwrap();
    // 借来的连接写不了东西。
    let reader = fixture.book.read().unwrap();
    assert!(reader.execute("DELETE FROM paragraphs", []).is_err());
}

#[test]
fn a_receipt_is_kept_for_as_long_as_promised() {
    let fixture = Fixture::new(&[]);
    let id = fixture.id;
    fixture
        .book
        .run(|write| {
            for (name, days) in [("还留着", RECEIPT_DAYS - 1), ("过期了", RECEIPT_DAYS + 1)] {
                write
                    .execute(
                        "INSERT INTO writes (id, op, receipt, at)
                         VALUES (?1, x'00', '', unixepoch() - ?2 * 86400)",
                        params![name, days],
                    )
                    .map_err(not_written)?;
            }
            Ok(())
        })
        .unwrap();
    let Fixture { shelf, book, .. } = fixture;
    drop(book);
    let (_shelf, book) = reopen(shelf, id);
    assert_eq!(
        one::<String>(&book, "SELECT group_concat(id) FROM writes"),
        "还留着"
    );
}

/// 从写入用的同一条连接读回。没有做断电实测，这里只证明设置生效；真的按它落盘见 `lossy`。
#[test]
fn the_writer_asks_for_a_full_flush() {
    let fixture = Fixture::new(&[]);
    // 第二次是关掉以后重新打开：这几项不存在库里，每条连接都要重设。
    let (shelf, book) = reopen(fixture.shelf, fixture.id);
    let (shelf, again) = reopen(shelf, fixture.id);
    drop(book);
    for store in [shelf.library(), &again] {
        for (setting, expected) in [
            ("synchronous", 2),
            ("fullfsync", 1),
            ("checkpoint_fullfsync", 1),
            ("foreign_keys", 1),
        ] {
            let found: i64 = store
                .run(move |write| {
                    write
                        .query_row(&format!("PRAGMA {setting}"), [], |row| row.get(0))
                        .map_err(not_written)
                })
                .unwrap();
            assert_eq!(found, expected, "{setting}");
        }
    }
}

#[test]
fn a_kill_after_the_commit_but_before_the_answer_writes_once() {
    kill::queue_killed("answering");
}

/// 编译开关在 `.cargo/config.toml` 里，丢了不会报错，只会在读写同时进行时互相等得久。
#[test]
fn sqlite_does_not_count_memory_under_one_lock() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let set: bool = connection
        .query_row(
            "SELECT sqlite_compileoption_used('DEFAULT_MEMSTATUS=0')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(set);
}

/// 上一个服务刚被结束，系统过一会儿才放开它占着的数据目录：等一等就接上。真有另一份开着的，等过了照旧
/// 说正被占用。
#[test]
fn a_data_dir_let_go_a_moment_later_is_taken() {
    let path = ai7_tests::new_data_dir();
    let held = DataDir::lock(&path).unwrap();
    let begun = Instant::now();
    assert!(matches!(DataDir::lock(&path), Err(DataDirError::InUse)));
    let waited = begun.elapsed();
    // 壳数着心跳，等得太久会被当成挂死。
    assert!(
        waited > Duration::from_secs(1) && waited < Duration::from_secs(5),
        "{waited:?}"
    );
    thread::scope(|scope| {
        scope.spawn(|| {
            thread::sleep(Duration::from_millis(500));
            drop(held);
        });
        assert!(DataDir::lock(&path).is_ok());
    });
}
