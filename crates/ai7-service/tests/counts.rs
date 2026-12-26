//! 书目上的字数和最近处理时间：离开这本书、停手一阵、关闭和开机时才更新，不跟着每次保存。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use ai7_manuscript::{
    books,
    versions::{
        Content,
        rounds::{self, NewRound, RoundInfo},
    },
};
use ai7_protocol::{
    PROTOCOL_VERSION,
    frame::{FrameDecoder, encode},
    handshake::Hello,
    ids::*,
    message::*,
    ops::{ReadData, ReadOp, WriteOp, library::ReadBooks, manuscript::*},
};
use ai7_service::{Options, Stopped, serve};
use ai7_store::{
    not_written,
    queue::{DataDir, Target, version},
    shelf::Shelf,
};
use rusqlite::Connection;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf, duplex, split},
    task::JoinHandle,
};

/// 几本自拟的书，每本一段字。
fn made(texts: &[&str]) -> (PathBuf, Vec<Book>) {
    let path = ai7_tests::new_data_dir();
    let shelf = open(&path);
    let made = texts.iter().map(|text| {
        let manuscript = books::create(&shelf, text, &[text.to_string()]).unwrap();
        let library = shelf.library().read().unwrap();
        let id = books::find(&library, manuscript).unwrap();
        Book { id, manuscript }
    });
    let made = made.collect();
    // 建的时候都是同一秒，改早一些才分得出先后。
    let old = "UPDATE books SET touched_at = 1000";
    let library = shelf.library();
    library
        .run(|write| write.execute(old, []).map(drop).map_err(not_written))
        .unwrap();
    shelf.close(|_| Ok(())).unwrap();
    (path, made)
}

fn open(path: &Path) -> Shelf {
    Shelf::open(Arc::new(DataDir::lock(path).unwrap()), |_| Ok(()))
}

#[derive(Clone, Copy)]
struct Book {
    id: BookId,
    manuscript: ManuscriptId,
}

/// 从本社库直接看：字数、数的是正文哪一版、最近处理时间。
fn counted(path: &Path, book: Book) -> (i64, i64, i64) {
    Connection::open(path.join("library.sqlite"))
        .unwrap()
        .query_row(
            "SELECT characters, counted_at, touched_at FROM books WHERE id = ?1",
            [book.id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap()
}

/// 书目上写的是第几稿。没有数过的、没有稿次的都是空的。
fn listed_round(path: &Path, book: Book) -> Option<u32> {
    let shelf = open(path);
    let library = shelf.library().read().unwrap();
    books::get(&library, book.id).unwrap().summary.round
}

/// 收下一稿：只记稿次，正文一个字不动。
fn receive(path: &Path, book: Book) {
    let shelf = open(path);
    let store = shelf.book(book.id);
    store
        .run(move |write| {
            let info = RoundInfo {
                id: RoundId::random(),
                name: None,
                source: None,
                version: VersionId::random(),
                report: Default::default(),
            };
            let new = NewRound {
                manuscript: book.manuscript,
                base: version(write, None, Area::Versions)?,
                info,
                number: None,
                content: Content::Current {
                    text: version(write, None, Area::Text)?,
                },
                received_at: None,
                origins: Vec::new(),
            };
            rounds::add(write, &new)
        })
        .unwrap();
    drop(store);
    shelf.close(|_| Ok(())).unwrap();
}

async fn until(done: impl Fn() -> bool) {
    let began = Instant::now();
    while !done() {
        assert!(began.elapsed() < Duration::from_secs(20), "一直没有等到");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

struct Client {
    input: ReadHalf<DuplexStream>,
    output: WriteHalf<DuplexStream>,
    decoder: FrameDecoder,
    serving: JoinHandle<Result<(), Stopped>>,
    /// 收到过几次“书目变了”。
    catalog_changed: usize,
}

impl Client {
    async fn open(path: &Path, idle_book: Duration) -> Self {
        let (ours, theirs) = duplex(64 * 1024);
        let (input, output) = split(theirs);
        let options = Options {
            idle_book,
            ..Options::new(path.into())
        };
        let serving = tokio::spawn(serve(input, output, options));
        let (input, output) = split(ours);
        let mut client = Self {
            input,
            output,
            decoder: FrameDecoder::default(),
            serving,
            catalog_changed: 0,
        };
        let hello = ClientMessage::Hello(Hello {
            protocol: PROTOCOL_VERSION,
            client_version: "0.9.0".into(),
            last_exit: None,
            last_work: None,
        });
        client.send(hello).await;
        client
    }

    async fn close(mut self) {
        self.output.shutdown().await.unwrap();
        while self.next().await.is_some() {}
        self.serving.await.unwrap().unwrap();
    }

    async fn paragraphs(&mut self, book: Book) -> (Vec<Paragraph>, DataVersion) {
        let op = ReadOp::Paragraphs(ReadParagraphs {
            manuscript: book.manuscript,
            part: Part::Body,
            skip: 0,
        });
        match self.ask(Call::Read { op, known: None }).await {
            Outcome::Read {
                data: ReadData::Paragraphs(page),
                version,
            } => (page.paragraphs, version),
            other => panic!("应当读到段落：{other:?}"),
        }
    }

    /// 在这本书的开头加几个字。
    async fn insert(&mut self, book: Book, text: &str) {
        let (paragraphs, base) = self.paragraphs(book).await;
        let op = WriteOp::CommitEdit(CommitEdit {
            manuscript: book.manuscript,
            base,
            intent: IntentId::random(),
            changes: vec![EditChange::Text(TextChange {
                paragraph: paragraphs[0].id,
                start: 0,
                end: 0,
                text: text.into(),
                before_anchors: false,
            })],
        });
        let write_id = WriteId::random();
        let outcome = self.ask(Call::Write { op, write_id }).await;
        assert!(matches!(outcome, Outcome::Written { .. }), "{outcome:?}");
    }

    async fn ask(&mut self, call: Call) -> Outcome {
        let id = RequestId::random();
        let request = ServiceRequest {
            id,
            timeout_ms: 60_000,
            call,
        };
        self.send(ClientMessage::Request(request)).await;
        loop {
            match self.next().await.expect("服务不该断开") {
                ServerMessage::Response(response) if response.id == id => return response.outcome,
                _ => {}
            }
        }
    }

    async fn send(&mut self, message: ClientMessage) {
        let frame = encode(&message).unwrap();
        self.output.write_all(&frame).await.unwrap();
    }

    async fn next(&mut self) -> Option<ServerMessage> {
        let mut chunk = [0; 4096];
        loop {
            if let Some(message) = self.decoder.next_message().unwrap() {
                if let ServerMessage::Event(ServiceEvent {
                    body: EventBody::DataChanged(changed),
                    ..
                }) = &message
                {
                    self.catalog_changed += usize::from(changed.area == Area::Catalog);
                }
                return Some(message);
            }
            let wait = Duration::from_secs(30);
            let read = tokio::time::timeout(wait, self.input.read(&mut chunk)).await;
            match read.expect("服务一直没有回话").unwrap() {
                0 => return None,
                read => self.decoder.push(&chunk[..read]),
            }
        }
    }
}

const NEVER: Duration = Duration::from_secs(3600);

#[tokio::test]
async fn saving_leaves_the_catalog_alone_until_the_book_is_left() {
    let (path, all) = made(&["秋夜", "雪"]);
    let (autumn, snow) = (all[0], all[1]);
    let mut client = Client::open(&path, NEVER).await;
    for _ in 0..5 {
        client.insert(autumn, "𠮷").await;
    }
    // 打开时只记时间，字数还是旧的。
    until(|| counted(&path, autumn).2 > 1000).await;
    let (characters, version, _) = counted(&path, autumn);
    assert_eq!((characters, version), (2, 1));
    assert_eq!(client.catalog_changed, 0);

    client.paragraphs(snow).await;
    until(|| counted(&path, autumn).0 == 7).await;
    assert_eq!(counted(&path, autumn).1, 6);
    until(|| counted(&path, snow).2 > 1000).await;
    // 离开的那一本数好了，会说书目变了。
    while client.catalog_changed == 0 {
        client.next().await.unwrap();
    }
    // 没有改过的，离开时不用再写。
    client.paragraphs(autumn).await;
    client.paragraphs(snow).await;
    client.close().await;
    let events: i64 = Connection::open(path.join("library.sqlite"))
        .unwrap()
        .query_row("SELECT count(*) FROM applied_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(events, 1);
}

#[tokio::test]
async fn a_pause_and_a_close_both_bring_the_count_up_to_date() {
    let (path, all) = made(&["秋夜"]);
    let mut client = Client::open(&path, Duration::from_millis(200)).await;
    client.insert(all[0], "一二三").await;
    until(|| counted(&path, all[0]).0 == 5).await;
    // 关掉以后又回来，照常。
    client.insert(all[0], "四").await;
    client.close().await;
    assert_eq!(counted(&path, all[0]).0, 6);
}

/// 停在半路的事，开机时送完；有一本送不成，书目和别的书照常。
#[tokio::test]
async fn what_was_left_undelivered_is_sent_at_the_next_start() {
    let (path, all) = made(&["秋夜", "雪"]);
    let (autumn, snow) = (all[0], all[1]);
    let shelf = open(&path);
    let book = shelf.book(autumn.id);
    book.run(move |write| {
        write
            .execute("UPDATE paragraphs SET text = '秋夜改过'", [])
            .map_err(not_written)?;
        write.touch(autumn.id, Area::Text)?;
        ai7_manuscript::tally::post(write, autumn.id, autumn.manuscript)
    })
    .unwrap();
    let strange = shelf.book(snow.id);
    strange
        .run(|write| write.post(Target::Library, "没见过的事", &1).map(drop))
        .unwrap();
    drop((book, strange));
    shelf.close(|_| Ok(())).unwrap();
    drop(shelf);
    assert_eq!(counted(&path, autumn).0, 2);

    let mut client = Client::open(&path, NEVER).await;
    let list = Call::Read {
        op: ReadOp::Books(ReadBooks::default()),
        known: None,
    };
    let Outcome::Read {
        data: ReadData::Books(list),
        ..
    } = client.ask(list).await
    else {
        panic!("书目应当照常打开");
    };
    assert_eq!(list.items.len(), 2);
    assert_eq!(counted(&path, autumn).0, 4);
    client.insert(snow, "大").await;
    assert_eq!(client.paragraphs(snow).await.0[0].text, "大雪");
    client.close().await;
}

/// 书目上的稿次：建书、升级上来的都是空的，不编数；正文没有动、只多了一稿，离开时也送过去。
#[tokio::test]
async fn the_catalog_learns_which_round_a_book_is_at() {
    let (path, all) = made(&["秋夜", "雪"]);
    let (autumn, snow) = (all[0], all[1]);
    assert_eq!(listed_round(&path, autumn), None);
    for round in [1, 2] {
        receive(&path, autumn);
        let mut client = Client::open(&path, NEVER).await;
        client.paragraphs(autumn).await;
        client.close().await;
        assert_eq!(listed_round(&path, autumn), Some(round));
    }
    // 字数还是那一版的，没有乱写。
    let (characters, text, _) = counted(&path, autumn);
    assert_eq!((characters, text), (2, 1));

    // 没有稿次的，数过也是空的；数过了就不再数。
    for _ in 0..2 {
        let mut client = Client::open(&path, NEVER).await;
        client.paragraphs(snow).await;
        client.close().await;
    }
    assert_eq!(listed_round(&path, snow), None);
    let events: i64 = Connection::open(path.join("library.sqlite"))
        .unwrap()
        .query_row("SELECT count(*) FROM applied_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(events, 2);
}

/// 换版本以前记下、还没送的那一件，没有稿次这一项：照样送得成，别的几项都在。
#[tokio::test]
async fn an_undelivered_count_from_before_rounds_still_arrives() {
    let (path, all) = made(&["秋夜"]);
    let book = all[0];
    let shelf = open(&path);
    let store = shelf.book(book.id);
    store
        .run(move |write| {
            let old = serde_json::json!({
                "book": book.id, "characters": 9, "paragraphs": 3, "text": 1, "at": 5000,
            });
            write
                .post(Target::Library, ai7_manuscript::tally::COUNTED, &old)
                .map(drop)
        })
        .unwrap();
    drop(store);
    shelf.close(|_| Ok(())).unwrap();
    drop(shelf);
    let mut client = Client::open(&path, NEVER).await;
    client.paragraphs(book).await;
    client.close().await;
    assert_eq!(counted(&path, book).0, 9);
    assert_eq!(listed_round(&path, book), None);
}

/// 按最近处理排：刚打开的在前，离开时的更新不会把刚离开的那一本顶到前面。
#[tokio::test]
async fn the_book_in_hand_comes_first() {
    let (path, all) = made(&["秋夜", "雪", "风筝"]);
    let mut client = Client::open(&path, NEVER).await;
    client.insert(all[0], "甲").await;
    tokio::time::sleep(Duration::from_millis(1100)).await;
    client.paragraphs(all[1]).await;
    client.close().await;
    let shelf = open(&path);
    let mut library = shelf.library().read().unwrap();
    let (page, _) = books::page(&mut library, &ReadBooks::default()).unwrap();
    let order: Vec<_> = page.items.iter().map(|one| one.id).collect();
    assert_eq!(order, [all[1].id, all[0].id, all[2].id]);
    assert_eq!(page.items[1].characters, Some(3));
}
