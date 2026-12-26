//! 服务一端的通道：握手、心跳、判重、过期、取消和超时。开库、核对和关闭在 `lifecycle`。
//!
//! 服务就在测试进程里跑，隔着一条内存管道。强杀进程的在 `crates/ai7-service/tests/`，
//! 壳的重启、重连和放行在 `desktop/tests/`。

mod client;
mod lifecycle;

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::*,
    ids::*,
    message::*,
    ops::{ReadOp, WriteOp, library::ReadBooks, manuscript::*},
};
use client::{Client, edit, library, nahan};

#[tokio::test]
async fn a_public_book_opens_edits_and_reopens() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(&dir, Some(nahan())).await;
    let book = client.first_book().await;
    assert_eq!(book.info.title, "luxun-nahan");
    let (before, version) = client.paragraphs(book.manuscript).await;
    assert_eq!(before.len(), 1006);
    assert_eq!(before[0].text, "呐喊");

    let op = edit(book.manuscript, version, &[(before[0].id, 1, 2, "喊𠮷")]);
    let receipt = client.write(WriteId::random(), op).await.unwrap();
    let changed = PartitionVersion {
        book: Some(book.id),
        area: Area::Text,
        version: DataVersion(version.0 + 1),
    };
    assert_eq!(receipt.changed, [changed]);
    client.close().await;

    let mut client = Client::open(&dir, Some(nahan())).await;
    let (after, now) = client.paragraphs(book.manuscript).await;
    assert_eq!(now, changed_version(&receipt));
    assert_eq!(after[0].text, "呐喊𠮷");
    assert_eq!(after[0].id, before[0].id);
    assert_eq!(after[1..], before[1..]);
    // 手里的就是最新的，不重传。
    let page = ReadOp::Paragraphs(ReadParagraphs {
        manuscript: book.manuscript,
        part: Part::Body,
        skip: 0,
    });
    assert_eq!(
        client.read(page, Some(now)).await,
        Outcome::Unchanged { version: now }
    );
}

#[tokio::test]
async fn a_different_protocol_is_refused_before_anything_else() {
    let dir = ai7_tests::new_data_dir();
    let (mut client, ended) = Client::connect(&dir, None);
    client.hello(PROTOCOL_VERSION + 1).await;
    let Some(ServerMessage::Refused(refused)) = client.next().await else {
        panic!("应当拒绝");
    };
    assert!(matches!(refused.error.kind, ErrorKind::ProtocolMismatch(_)));
    assert_eq!(client.next().await, None);
    assert!(matches!(
        ended.await.unwrap(),
        Err(ai7_service::Stopped::Refused)
    ));
    assert!(!library(&dir).exists(), "版本不符就不该碰库");
}

#[tokio::test]
async fn one_data_dir_has_one_service() {
    let dir = ai7_tests::new_data_dir();
    let _first = Client::open(&dir, None).await;
    let (_second, ended) = Client::connect(&dir, None);
    assert!(matches!(
        ended.await.unwrap(),
        Err(ai7_service::Stopped::DataDir(
            ai7_service::DataDirError::InUse
        ))
    ));
}

#[tokio::test]
async fn the_same_write_twice_returns_the_first_receipt_even_when_stale() {
    let mut book = Opened::new(&["秋夜"]).await;
    let first = (WriteId::random(), book.edit(0, 0, 0, "甲"));
    let receipt = book.client.write(first.0, first.1.clone()).await.unwrap();
    book.version = changed_version(&receipt);
    let second = book.edit(0, 0, 0, "乙");
    book.client.write(WriteId::random(), second).await.unwrap();

    // 依据版本早就过期了，但它写过，拿回的是当时的回执，不是 EDIT_STALE。
    let again = book.client.write(first.0, first.1).await.unwrap();
    assert_eq!(again, receipt);
    assert_eq!(book.texts().await, ["乙甲秋夜"]);
    assert_eq!(book.client.events, 2, "重发的没有新变化，不通知");
}

#[tokio::test]
async fn one_write_id_with_different_params_is_refused() {
    let mut book = Opened::new(&["秋夜"]).await;
    let id = WriteId::random();
    let op = book.edit(0, 0, 0, "甲");
    book.client.write(id, op).await.unwrap();
    let other = book.edit(0, 0, 0, "乙");
    let error = book.client.write(id, other).await.unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::WriteIdReused(WriteIdReused::DifferentParams)
    );
    assert_eq!(book.texts().await, ["甲秋夜"]);
}

#[tokio::test]
async fn a_stale_edit_changes_nothing() {
    let mut book = Opened::new(&["秋夜"]).await;
    let base = book.version;
    let (one, two) = (book.edit(0, 0, 0, "甲"), book.edit(0, 0, 2, "没了"));
    book.client.write(WriteId::random(), one).await.unwrap();
    let error = book.client.write(WriteId::random(), two).await.unwrap_err();
    let current = DataVersion(base.0 + 1);
    assert_eq!(
        error.kind,
        ErrorKind::EditStale(EditStale::TextChanged { base, current })
    );
    assert_eq!(book.texts().await, ["甲秋夜"]);
}

#[tokio::test]
async fn an_edit_is_all_or_nothing() {
    let mut book = Opened::new(&["秋夜𠮷", "第二段"]).await;
    let ids = book.ids.clone();
    let bad = |problem| ErrorKind::EditInvalid(EditInvalid::BadPosition { problem });
    for (changes, expected) in [
        (
            vec![(ids[0], 0, 1, "春"), (ids[1], 0, 4, "")],
            bad(PositionProblem::OutOfBounds),
        ),
        (
            vec![(ids[0], 0, 1, "春"), (ids[0], 3, 4, "")],
            bad(PositionProblem::SplitsSurrogate),
        ),
        (vec![(ids[0], 2, 1, "")], bad(PositionProblem::Reversed)),
        (
            vec![(ids[0], 0, 1, "春"), (ParagraphId::random(), 0, 0, "")],
            ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph),
        ),
        (vec![], ErrorKind::EditInvalid(EditInvalid::NoChanges)),
    ] {
        let id = WriteId::random();
        let op = edit(book.manuscript, book.version, &changes);
        let error = book.client.write(id, op).await.unwrap_err();
        assert_eq!(error.kind, expected);
        assert_eq!(book.texts().await, ["秋夜𠮷", "第二段"]);
        // 没写成的不占写入标识，也不动版本。
        let fixed = book.edit(0, 0, 0, "");
        let receipt = book.client.write(id, fixed).await.unwrap();
        assert_eq!(changed_version(&receipt).0, book.version.0 + 1);
        book.version = changed_version(&receipt);
    }
}

#[tokio::test]
async fn later_changes_count_from_the_text_before_them() {
    let mut book = Opened::new(&["一二三"]).await;
    let id = book.ids[0];
    let op = edit(
        book.manuscript,
        book.version,
        &[(id, 0, 1, "𠮷𠮷"), (id, 4, 6, "尾"), (id, 0, 2, "")],
    );
    book.client.write(WriteId::random(), op).await.unwrap();
    assert_eq!(book.texts().await, ["𠮷尾"]);
}

#[tokio::test]
async fn a_change_is_announced_after_its_receipt_in_order() {
    let mut book = Opened::new(&["秋夜"]).await;
    for number in 1..=3 {
        let op = book.edit(0, 0, 0, "甲");
        let request = book.client.send_write(WriteId::random(), op, 5000).await;
        let Some(ServerMessage::Response(response)) = book.client.next().await else {
            panic!("先有回执");
        };
        assert_eq!(response.id, request);
        let Outcome::Written { receipt } = response.outcome else {
            panic!("应当写成");
        };
        let Some(ServerMessage::Event(event)) = book.client.next().await else {
            panic!("后有通知");
        };
        assert_eq!(event.epoch, book.client.epoch);
        assert_eq!(event.seq, number);
        assert_eq!(
            event.body,
            EventBody::DataChanged(receipt.changed[0].clone())
        );
        book.version = changed_version(&receipt);
    }
}

/// 库被占着、写线程卡住时，心跳和读照常，排着队的写入可以取消和超时，已经动手的照实回话。
#[tokio::test]
async fn a_slow_write_blocks_neither_heartbeats_nor_reads() {
    let mut book = Opened::new(&["秋夜"]).await;
    let busy = rusqlite::Connection::open(client::book(&book.dir, book.book)).unwrap();
    busy.execute_batch("BEGIN IMMEDIATE").unwrap();

    let started = book.edit(0, 0, 0, "甲");
    let started = book.client.send_write(WriteId::random(), started, 1).await;
    let cancelled = book.edit(0, 0, 0, "乙");
    let cancelled = book
        .client
        .send_write(WriteId::random(), cancelled, 60_000)
        .await;
    let late = book.edit(0, 0, 0, "丙");
    let late = book.client.send_write(WriteId::random(), late, 50).await;

    book.client.ping(7).await;
    assert_eq!(book.client.next_pong().await, 7);
    assert_eq!(book.texts().await, ["秋夜"]);

    let nothing_written = |outcome, kind: ErrorKind| {
        assert_eq!(outcome, Outcome::Failed { error: kind.into() });
    };
    book.client.cancel(cancelled).await;
    nothing_written(
        book.client.response(cancelled).await,
        ErrorKind::Cancelled(Cancelled::NothingWritten),
    );
    nothing_written(
        book.client.response(late).await,
        ErrorKind::TimedOut(TimedOut::NothingWritten { limit_ms: 50 }),
    );

    busy.execute_batch("ROLLBACK").unwrap();
    // 第一条早就过了时限，但它已经动手，写成了就不能说没写。
    let outcome = book.client.response(started).await;
    if let Outcome::Written { .. } = outcome {
        assert_eq!(book.texts().await, ["甲秋夜"]);
    } else {
        // 机器太忙，还没轮到它就到了时限，那就真的没有写。
        nothing_written(
            outcome,
            ErrorKind::TimedOut(TimedOut::NothingWritten { limit_ms: 1 }),
        );
        assert_eq!(book.texts().await, ["秋夜"]);
    }
}

#[tokio::test]
async fn a_database_from_another_version_is_left_alone() {
    let supported = ai7_store::migrate::LIBRARY.latest();
    let ours = ai7_store::migrate::LIBRARY.application_id;
    // 认不出是谁存的，算总库坏了，请编辑从备份恢复；更新的软件存的不算，照原因说。两种都不动它。
    for (mark, expected) in [
        (0, StorageFailed::Unreadable),
        (
            ours,
            StorageFailed::NewerFormat {
                found: 99,
                supported,
            },
        ),
    ] {
        let dir = ai7_tests::new_data_dir();
        let other = rusqlite::Connection::open(library(&dir)).unwrap();
        other
            .execute_batch(&format!(
                "CREATE TABLE theirs (x); PRAGMA user_version = 99; PRAGMA application_id = {mark};"
            ))
            .unwrap();
        drop(other);
        let before = std::fs::read(library(&dir)).unwrap();
        let mut client = Client::open(&dir, Some(nahan())).await;
        let Outcome::Failed { error } =
            client.read(ReadOp::Books(ReadBooks::default()), None).await
        else {
            panic!("不该打开");
        };
        assert_eq!(error.kind, ErrorKind::StorageFailed(expected));
        client.ping(1).await;
        assert_eq!(client.next_pong().await, 1);
        client.close().await;
        assert!(std::fs::read(library(&dir)).unwrap() == before);
    }
}

#[tokio::test]
async fn a_book_whose_file_is_gone_does_not_take_the_others_with_it() {
    let book = Opened::new(&["秋夜"]).await;
    let op = book.edit(0, 0, 0, "甲");
    book.client.close().await;
    std::fs::remove_file(client::book(&book.dir, book.book)).unwrap();

    let mut client = Client::open(&book.dir, None).await;
    assert_eq!(client.first_book().await.manuscript, book.manuscript);
    let missing = ErrorKind::StorageFailed(StorageFailed::BookMissing);
    let page = ReadOp::Paragraphs(ReadParagraphs {
        manuscript: book.manuscript,
        part: Part::Body,
        skip: 0,
    });
    let Outcome::Failed { error } = client.read(page, None).await else {
        panic!("文件不在，读不出来");
    };
    assert_eq!(error.kind, missing);
    let error = client.write(WriteId::random(), op).await.unwrap_err();
    assert_eq!(error.kind, missing);
    client.close().await;
}

/// 一本自拟的小书，已经打开。
struct Opened {
    dir: std::path::PathBuf,
    client: Client,
    book: BookId,
    manuscript: ManuscriptId,
    ids: Vec<ParagraphId>,
    version: DataVersion,
}

impl Opened {
    async fn new(paragraphs: &[&str]) -> Self {
        let dir = ai7_tests::new_data_dir();
        let sample = client::small_book(&dir, paragraphs);
        let mut client = Client::open(&dir, Some(sample)).await;
        let first = client.first_book().await;
        let (manuscript, book) = (first.manuscript, first.id);
        let (all, version) = client.paragraphs(manuscript).await;
        Self {
            dir,
            client,
            book,
            manuscript,
            ids: all.into_iter().map(|one| one.id).collect(),
            version,
        }
    }

    fn edit(&self, paragraph: usize, start: u32, end: u32, text: &str) -> WriteOp {
        edit(
            self.manuscript,
            self.version,
            &[(self.ids[paragraph], start, end, text)],
        )
    }

    async fn texts(&mut self) -> Vec<String> {
        let (all, _) = self.client.paragraphs(self.manuscript).await;
        all.into_iter().map(|one| one.text).collect()
    }
}

fn changed_version(receipt: &WriteReceipt) -> DataVersion {
    receipt.changed[0].version
}

#[test]
fn reads_come_with_a_name_the_shell_knows() {
    // 壳按类型认操作：不在表里的名字读不出来，也就转不出去。
    let unknown = r#"{"name":"files.read","params":{"path":"C:/"}}"#;
    assert!(serde_json::from_str::<ReadOp>(unknown).is_err());
    let known = serde_json::to_string(&ReadOp::Books(ReadBooks::default())).unwrap();
    assert!(known.starts_with(r#"{"name":"library.books","#), "{known}");
}

#[test]
fn position_errors_have_the_same_code_on_both_sides() {
    use ai7_text::PositionError;
    for (ours, theirs) in [
        (PositionProblem::Reversed, PositionError::Reversed),
        (PositionProblem::OutOfBounds, PositionError::OutOfBounds),
        (
            PositionProblem::SplitsSurrogate,
            PositionError::SplitsSurrogate,
        ),
    ] {
        let code = serde_json::to_string(&ours).unwrap();
        assert_eq!(code, format!("\"{}\"", theirs.code()));
    }
}
