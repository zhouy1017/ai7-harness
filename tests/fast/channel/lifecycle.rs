//! 慢的读、开库升级、异常退出后的核对、久不用的书和关闭。

use std::{
    path::Path,
    time::{Duration, Instant},
};

use ai7_protocol::{
    error::*,
    ids::*,
    message::*,
    operation::{Operation, OperationEnd, OperationKind, OperationStatus},
    ops::{
        ReadData, ReadOp,
        library::ReadBooks,
        manuscript::{Part, ReadParagraphs},
        system::DataState,
    },
};
use ai7_service::Options;
use ai7_store::migrate::{self, BOOK, Format, LIBRARY, Target};
use rusqlite::{Connection, config::DbConfig};

use super::{
    Opened, changed_version,
    client::{self, Client, library, options},
};

/// 慢的读只拖累它自己：心跳、别的读、保存都照常。到时限或者被取消，停的也只是它，数据库里真的停下。
#[tokio::test]
async fn a_slow_read_is_stopped_alone() {
    let mut book = Opened::new(&["秋夜"]).await;
    let dir = book.dir.clone();
    book.client.close().await;
    let mut slow = options(&dir, None);
    slow.trial.slow_list = Some(Duration::from_secs(600));
    book.client = Client::open_with(slow).await;
    let client = &mut book.client;

    let late = client
        .send_read(ReadOp::Books(ReadBooks::default()), 1500)
        .await;
    let cancelled = client
        .send_read(ReadOp::Books(ReadBooks::default()), 600_000)
        .await;
    client.ping(7).await;
    assert_eq!(client.next_pong().await, 7);
    assert_eq!(book.texts().await, ["秋夜"]);
    let op = book.edit(0, 0, 0, "甲");
    let client = &mut book.client;
    client.write(WriteId::random(), op).await.unwrap();

    client.cancel(cancelled).await;
    let failed = |kind: ErrorKind| Outcome::Failed { error: kind.into() };
    assert_eq!(
        client.response(cancelled).await,
        failed(ErrorKind::Cancelled(Cancelled::NothingWritten))
    );
    assert_eq!(
        client.response(late).await,
        failed(ErrorKind::TimedOut(TimedOut::NothingWritten {
            limit_ms: 1500
        }))
    );
    assert_eq!(book.texts().await, ["甲秋夜"]);

    // 没有真停下的话，关闭会一直等到宽限用完（两秒）。
    let began = Instant::now();
    book.client.close().await;
    assert!(began.elapsed() < Duration::from_millis(1500));
}

/// 关闭时还在读：停下它，先发的写入写完，记成正常关闭。
#[tokio::test]
async fn closing_stops_reads_and_finishes_writes() {
    let mut book = Opened::new(&["秋夜"]).await;
    let dir = book.dir.clone();
    book.client.close().await;
    let mut slow = options(&dir, None);
    slow.trial.slow_list = Some(Duration::from_secs(600));
    book.client = Client::open_with(slow).await;
    book.texts().await;
    let list = ReadOp::Books(ReadBooks::default());
    book.client.send_read(list, 600_000).await;
    let op = book.edit(0, 0, 0, "甲");
    book.client.send_write(WriteId::random(), op, 60_000).await;
    let epoch = book.client.epoch;
    let began = Instant::now();
    book.client.close().await;
    assert!(began.elapsed() < Duration::from_secs(20));

    let database = Connection::open(library(&dir)).unwrap();
    let ending: String = database
        .query_row(
            "SELECT ending FROM service_runs WHERE epoch = ?1",
            [epoch.to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(ending, "normal");
    drop(database);
    book.client = Client::open(&dir, None).await;
    assert_eq!(book.texts().await, ["甲秋夜"]);
}

/// 旧格式的库在用以前换成新的，一路报进度；这期间心跳照常，等着的读写不算超时。
#[tokio::test]
async fn upgrades_report_progress_and_nobody_times_out() {
    /// 时限比被占着的时间短：等开库的时间要是算进去，就会超时。
    const LIMIT: u32 = 800;
    const HELD: Duration = Duration::from_millis(1200);
    const OLD: Format = Format {
        migrations: &[LIBRARY.migrations[0], LIBRARY.migrations[1]],
        ..LIBRARY
    };
    let dir = ai7_tests::new_data_dir();
    let target = Target {
        path: &library(&dir),
        copies: &dir.join("copies"),
        low_water: 0,
    };
    drop(migrate::open(&target, &OLD, Some("本社库"), &mut |_| {}).unwrap());

    let sample = client::small_book(&dir, &["秋夜"]);
    let busy = hold(&library(&dir));
    let mut client = Client::open(&dir, Some(sample.clone())).await;
    let list = client
        .send_read(ReadOp::Books(ReadBooks::default()), LIMIT)
        .await;
    tokio::time::sleep(HELD).await;
    client.ping(1).await;
    assert_eq!(client.next_pong().await, 1);
    assert_eq!(data_state(&mut client).await, DataState::Preparing);
    drop(busy);
    let Outcome::Read {
        data: ReadData::Books(all),
        ..
    } = client.response(list).await
    else {
        panic!("开好以后应当读到");
    };
    assert_eq!(data_state(&mut client).await, DataState::Ready);
    let whole = client
        .whole_operation(OperationKind::UpgradeStore { book: None })
        .await;
    assert_whole(&whole);
    let (book, manuscript) = (all.items[0].id, all.items[0].manuscript);
    let (before, version) = client.paragraphs(manuscript).await;
    client.close().await;

    // 书库退回上一个格式。
    let path = client::book(&dir, book);
    make_older(&path);
    let busy = hold(&path);
    let mut client = Client::open(&dir, Some(sample)).await;
    let op = super::edit(manuscript, version, &[(before[0].id, 0, 0, "甲")]);
    let write = client.send_write(WriteId::random(), op, LIMIT).await;
    let read = ReadOp::Paragraphs(ReadParagraphs {
        manuscript,
        part: Part::Body,
        skip: 0,
    });
    let read = client.send_read(read, LIMIT).await;
    tokio::time::sleep(HELD).await;
    // 一本书在升级，别的照常。
    assert_eq!(client.first_book().await.manuscript, manuscript);
    drop(busy);
    let written = client.response(write).await;
    assert!(matches!(written, Outcome::Written { .. }), "{written:?}");
    let read = client.response(read).await;
    assert!(matches!(read, Outcome::Read { .. }), "{read:?}");
    let kind = OperationKind::UpgradeStore { book: Some(book) };
    assert_whole(&client.whole_operation(kind).await);
    assert_eq!(client.paragraphs(manuscript).await.0[0].text, "甲秋夜");
    client.close().await;
}

/// 把一本书换成上一个格式的：按旧格式新建一个库，把两边都有的列一行一行搬过去。
///
/// 不从现在的库里往回删：以后的迁移改了什么，这里都不用跟着改。
fn make_older(path: &Path) {
    const OLDER: Format = Format {
        migrations: BOOK.migrations.split_at(BOOK.migrations.len() - 1).0,
        ..BOOK
    };
    let names = |connection: &Connection, sql: &str| -> Vec<String> {
        let mut statement = connection.prepare(sql).unwrap();
        let rows = statement.query_map([], |row| row.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    };
    let current = path.with_extension("current");
    let now = Connection::open(path).unwrap();
    // 日志并回去，搬走的才是全部。
    now.query_row("PRAGMA journal_mode = DELETE", [], |_| Ok(()))
        .unwrap();
    drop(now);
    std::fs::rename(path, &current).unwrap();
    let target = Target {
        path,
        copies: &path.with_extension("copies"),
        low_water: 0,
    };
    let older = migrate::open(&target, &OLDER, Some("搬来以前"), &mut |_| {}).unwrap();
    older
        .set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false)
        .unwrap();
    older.execute_batch("PRAGMA foreign_keys = OFF").unwrap();
    older
        .execute("ATTACH ?1 AS current", [current.to_str().unwrap()])
        .unwrap();
    let tables = names(
        &older,
        "SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    for table in tables {
        // `table_info` 不列算出来的列，它们也不能写。
        let columns = names(
            &older,
            &format!(
                "SELECT name FROM pragma_table_info('{table}', 'main')
                 INTERSECT SELECT name FROM pragma_table_info('{table}', 'current')"
            ),
        );
        let columns = columns.join(", ");
        older
            .execute_batch(&format!(
                "DELETE FROM main.{table};
                 INSERT INTO main.{table} ({columns}) SELECT {columns} FROM current.{table};"
            ))
            .unwrap_or_else(|error| panic!("{table}: {error}"));
    }
    older.execute_batch("DETACH current").unwrap();
    drop(older);
    std::fs::remove_file(current).unwrap();
}

/// 占着写锁，升级就得等着。
fn hold(path: &Path) -> Connection {
    let busy = Connection::open(path).unwrap();
    busy.execute_batch("BEGIN IMMEDIATE").unwrap();
    busy
}

/// 同一个操作，进度只增不减，最后做完。
fn assert_whole(all: &[Operation]) {
    assert!(all.len() > 3, "{all:?}");
    assert!(all.iter().all(|one| one.id() == all[0].id()));
    let done: Vec<_> = all.iter().map(|one| one.progress().done).collect();
    assert!(done.is_sorted(), "{done:?}");
    let last = all.last().unwrap();
    assert_eq!(Some(last.progress().done), last.progress().total);
    assert_eq!(end(last), &OperationEnd::Succeeded);
}

fn end(operation: &Operation) -> &OperationEnd {
    match operation.status() {
        OperationStatus::Ended { end } => end,
        other => panic!("还没有结束：{other:?}"),
    }
}

async fn data_state(client: &mut Client) -> DataState {
    match client.read(ReadOp::SystemStatus, None).await {
        Outcome::Read {
            data: ReadData::SystemStatus(status),
            ..
        } => status.data,
        other => panic!("状态什么时候都读得到：{other:?}"),
    }
}

const LIBRARY_CHECK: OperationKind = OperationKind::CheckStore { book: None };

/// 上次没有正常关闭才核对，核对的是本社库和没有关好的书；坏了如实说，库照常能用。
#[tokio::test]
async fn an_unclean_exit_is_followed_by_a_check() {
    let mut book = Opened::new(&["秋夜"]).await;
    let dir = book.dir.clone();
    let kind = OperationKind::CheckStore {
        book: Some(book.book),
    };
    book.client.close().await;

    // 正常关闭过，就不核对。
    book.client = Client::open(&dir, None).await;
    book.texts().await;
    book.client.close().await;

    left_unclean(&dir, book.book);
    book.client = Client::open(&dir, None).await;
    for kind in [LIBRARY_CHECK, kind] {
        let whole = book.client.whole_operation(kind).await;
        assert_eq!(end(whole.last().unwrap()), &OperationEnd::Succeeded);
    }
    assert_eq!(book.client.events, 4, "上一次正常关闭的不该有通知");
    book.client.close().await;

    damage(&client::book(&dir, book.book));
    left_unclean(&dir, book.book);
    book.client = Client::open(&dir, None).await;
    let whole = book.client.whole_operation(kind).await;
    let OperationEnd::Failed { error } = end(whole.last().unwrap()) else {
        panic!("坏了应当说：{whole:?}");
    };
    assert_eq!(error.kind, ErrorKind::StorageFailed(StorageFailed::Damaged));
    assert_eq!(book.texts().await, ["秋夜"]);
    book.client.close().await;
}

/// 核对可以取消；没取消就关闭，也不用等它核对完。
#[tokio::test]
async fn a_check_can_be_stopped() {
    let book = Opened::new(&["秋夜"]).await;
    let dir = book.dir.clone();
    book.client.close().await;
    // 核对时要逐行看非空的列有没有值，这里每行都要现算很久。
    Connection::open(library(&dir))
        .unwrap()
        .execute_batch(
            "CREATE TABLE slow (
                 n INTEGER,
                 long INTEGER NOT NULL AS (length(hex(zeroblob(1000000 + n)))) VIRTUAL
             );
             WITH RECURSIVE n (x) AS (VALUES (1) UNION ALL SELECT x + 1 FROM n LIMIT 1000)
             INSERT INTO slow (n) SELECT x FROM n;",
        )
        .unwrap();

    left_unclean(&dir, book.book);
    let mut client = Client::open(&dir, None).await;
    let started = client.operation(LIBRARY_CHECK).await;
    client
        .cancel_target(CancelTarget::Operation(started.id()))
        .await;
    let ended = client.operation(LIBRARY_CHECK).await;
    assert_eq!(end(&ended), &OperationEnd::Cancelled);
    client.close().await;

    left_unclean(&dir, book.book);
    let mut client = Client::open(&dir, None).await;
    client.operation(LIBRARY_CHECK).await;
    let began = Instant::now();
    client.close().await;
    assert!(began.elapsed() < Duration::from_secs(20));
}

/// 做成上次没有正常关闭的样子：退出记录没有写完，这本书的日志还在。
fn left_unclean(dir: &Path, book: BookId) {
    Connection::open(library(dir))
        .unwrap()
        .execute_batch(
            "INSERT INTO service_runs (epoch, started_at) VALUES (lower(hex(randomblob(16))), 1)",
        )
        .unwrap();
    let log = client::book(dir, book).with_extension("sqlite-wal");
    std::fs::write(log, "没写完的一截").unwrap();
}

/// 弄坏一张现在用不到的表。
fn damage(path: &Path) {
    use std::io::{Seek, SeekFrom, Write};
    let (page, size): (u32, u32) = Connection::open(path)
        .unwrap()
        .query_row(
            "SELECT rootpage, (SELECT page_size FROM pragma_page_size)
             FROM sqlite_schema WHERE name = 'exports'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let mut file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    file.seek(SeekFrom::Start(u64::from(page - 1) * u64::from(size)))
        .unwrap();
    file.write_all(&[0xab; 512]).unwrap();
}

/// 没有别人开着这个库：独占得了，才改得了日志方式。下次打开时会改回来。
fn nobody_has(path: &Path) -> bool {
    let library = Connection::open(path).unwrap();
    library.busy_timeout(Duration::ZERO).unwrap();
    library
        .query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))
        .is_ok_and(|mode: String| mode == "delete")
}

/// 久不用的书关掉它的库，再用到时照常；一边关一边用，一次写入也不丢。
#[tokio::test]
async fn an_idle_book_is_closed_and_comes_back() {
    let mut book = Opened::new(&["秋夜"]).await;
    let dir = book.dir.clone();
    let path = client::book(&dir, book.book);
    assert!(!nobody_has(&path), "还开着");
    book.client.close().await;
    let idle = |idle_book| Options {
        idle_book,
        ..options(&dir, None)
    };
    book.client = Client::open_with(idle(Duration::from_millis(200))).await;
    book.texts().await;
    let began = Instant::now();
    while !nobody_has(&path) {
        assert!(began.elapsed() < Duration::from_secs(20), "一直没有关掉");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(book.texts().await, ["秋夜"]);
    book.client.close().await;

    book.client = Client::open_with(idle(Duration::from_millis(1))).await;
    for _ in 0..40 {
        let op = book.edit(0, 0, 0, "甲");
        let receipt = book.client.write(WriteId::random(), op).await.unwrap();
        book.version = changed_version(&receipt);
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    assert_eq!(book.texts().await, ["甲".repeat(40) + "秋夜"]);
    book.client.close().await;
}
