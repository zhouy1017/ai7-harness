//! 服务当成真的进程来跑：强杀以后，确认过的都在，没确认的重发也只写一次。
//!
//! 只杀自己启动的子进程，按进程句柄杀。

use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    time::{Duration, Instant},
};

use ai7_protocol::{
    PROTOCOL_VERSION,
    frame::{FrameDecoder, encode},
    handshake::{Hello, LastExit},
    ids::{ManuscriptId, RequestId, ServiceEpoch, WriteId},
    message::*,
    ops::{ReadData, ReadOp, WriteOp, manuscript::*},
};
use ai7_store::queue::DataDir;

struct Service {
    child: Child,
    input: Option<ChildStdin>,
    output: ChildStdout,
    decoder: FrameDecoder,
    epoch: ServiceEpoch,
}

impl Service {
    fn start(dir: &Path, last_exit: Option<LastExit>) -> Self {
        let sample = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../SampleBooks/luxun-zhaohua-xishi.docx");
        let mut child = Command::new(env!("CARGO_BIN_EXE_ai7-service"))
            .arg("--data-dir")
            .arg(dir)
            .arg("--sample-book")
            .arg(sample)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut service = Self {
            input: child.stdin.take(),
            output: child.stdout.take().unwrap(),
            child,
            decoder: FrameDecoder::default(),
            epoch: ServiceEpoch::random(),
        };
        service.send(ClientMessage::Hello(Hello {
            protocol: PROTOCOL_VERSION,
            client_version: "0.9.0".into(),
            last_exit,
        }));
        let Some(ServerMessage::Welcome(welcome)) = service.next() else {
            panic!("应当握手成功");
        };
        service.epoch = welcome.epoch;
        service
    }

    fn kill(mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }

    /// 断开，等它自己退出，返回退出码。
    fn close(mut self) -> Option<i32> {
        drop(self.input.take());
        while self.next().is_some() {}
        self.child.wait().unwrap().code()
    }

    fn send(&mut self, message: ClientMessage) {
        let frame = encode(&message).unwrap();
        self.input.as_mut().unwrap().write_all(&frame).unwrap();
    }

    fn call(&mut self, call: Call) -> RequestId {
        let id = RequestId::random();
        self.send(ClientMessage::Request(ServiceRequest {
            id,
            timeout_ms: 60_000,
            call,
        }));
        id
    }

    fn outcome(&mut self, id: RequestId) -> Outcome {
        loop {
            match self.next() {
                Some(ServerMessage::Response(response)) if response.id == id => {
                    return response.outcome;
                }
                Some(_) => {}
                None => panic!("服务不该退出"),
            }
        }
    }

    fn write(&mut self, write_id: WriteId, op: &WriteOp) -> WriteReceipt {
        let op = op.clone();
        let id = self.call(Call::Write { op, write_id });
        match self.outcome(id) {
            Outcome::Written { receipt } => receipt,
            other => panic!("应当写成：{other:?}"),
        }
    }

    fn first_page(&mut self) -> (ManuscriptId, ParagraphPage, DataVersion) {
        let op = ReadOp::ManuscriptList;
        let id = self.call(Call::Read { op, known: None });
        let Outcome::Read {
            data: ReadData::ManuscriptList(list),
            ..
        } = self.outcome(id)
        else {
            panic!("应当读到稿件");
        };
        let manuscript = list[0].id;
        let op = ReadOp::Paragraphs(ReadParagraphs {
            manuscript,
            skip: 0,
        });
        let id = self.call(Call::Read { op, known: None });
        let Outcome::Read {
            data: ReadData::Paragraphs(page),
            version,
        } = self.outcome(id)
        else {
            panic!("应当读到段落");
        };
        (manuscript, page, version)
    }

    fn next(&mut self) -> Option<ServerMessage> {
        let mut chunk = [0; 4096];
        loop {
            if let Some(message) = self.decoder.next_message().unwrap() {
                return Some(message);
            }
            match self.output.read(&mut chunk).unwrap() {
                0 => return None,
                read => self.decoder.push(&chunk[..read]),
            }
        }
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        // 测试半途失败也不留进程。已经退出的，这里什么也不做。
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn insert(
    page: &ParagraphPage,
    manuscript: ManuscriptId,
    base: DataVersion,
    text: &str,
) -> WriteOp {
    WriteOp::CommitEdit(CommitEdit {
        manuscript,
        base,
        changes: vec![TextChange {
            paragraph: page.paragraphs[0].id,
            start: 0,
            end: 0,
            text: text.into(),
        }],
    })
}

/// 唯一那本书的库文件。
fn only_book(dir: &Path) -> PathBuf {
    let mut books = fs::read_dir(dir.join("books"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|kind| kind == "sqlite"));
    let book = books.next().expect("应当有一本书");
    assert_eq!(books.next(), None);
    book
}

fn finish(dir: PathBuf) {
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_confirmed_edit_survives_a_kill() {
    let dir = ai7_tests::new_data_dir();
    let mut service = Service::start(&dir, None);
    let (manuscript, page, version) = service.first_page();
    let op = insert(&page, manuscript, version, "改过的𠮷");
    let receipt = service.write(WriteId::random(), &op);
    service.kill();

    let mut service = Service::start(&dir, None);
    let (_, after, now) = service.first_page();
    assert_eq!(now, receipt.changed[0].version);
    assert_eq!(
        after.paragraphs[0].text,
        format!("改过的𠮷{}", page.paragraphs[0].text)
    );
    assert_eq!(after.paragraphs[1..], page.paragraphs[1..]);
    assert_eq!(service.close(), Some(0));
    finish(dir);
}

/// 已经写稳、应答还没到手时服务没了。重连后用原写号再问，拿回原结果，只写了一次。
#[test]
fn a_kill_between_commit_and_answer_writes_once() {
    let dir = ai7_tests::new_data_dir();
    let mut service = Service::start(&dir, None);
    let (manuscript, page, version) = service.first_page();
    let op = insert(&page, manuscript, version, "只此一次");
    let write_id = WriteId::random();
    let _unread = service.call(Call::Write {
        op: op.clone(),
        write_id,
    });
    // 不去读应答，从库里看它写稳了没有。
    wait_until(|| {
        let database = rusqlite::Connection::open(only_book(&dir)).unwrap();
        let written: i64 = database
            .query_row("SELECT count(*) FROM writes", [], |row| row.get(0))
            .unwrap();
        written == 1
    });
    service.kill();

    let mut service = Service::start(&dir, None);
    let receipt = service.write(write_id, &op);
    assert_eq!(receipt.write_id, write_id);
    assert_eq!(receipt.changed[0].version, DataVersion(version.0 + 1));
    let (_, after, now) = service.first_page();
    assert_eq!(now, DataVersion(version.0 + 1));
    assert_eq!(
        after.paragraphs[0].text,
        format!("只此一次{}", page.paragraphs[0].text)
    );
    service.close();
    finish(dir);
}

/// 在随便什么时候杀：每一次写入要么全有要么全无，重发以后恰好各有一份。
#[test]
fn a_kill_at_any_moment_leaves_each_write_whole() {
    let dir = ai7_tests::new_data_dir();
    let mut service = Service::start(&dir, None);
    let (manuscript, page, mut version) = service.first_page();
    let rounds = 12;
    for round in 0..rounds {
        let op = insert(&page, manuscript, version, "甲");
        let write_id = WriteId::random();
        service.call(Call::Write {
            op: op.clone(),
            write_id,
        });
        std::thread::sleep(Duration::from_micros(300 * round));
        service.kill();
        service = Service::start(&dir, None);
        version = service.write(write_id, &op).changed[0].version;
    }
    let (_, after, _) = service.first_page();
    let expected = "甲".repeat(rounds as usize) + &page.paragraphs[0].text;
    assert_eq!(after.paragraphs[0].text, expected);
    service.close();
    finish(dir);
}

#[test]
fn how_each_run_ended_is_on_record() {
    let dir = ai7_tests::new_data_dir();
    let first = Service::start(&dir, None);
    let epoch = first.epoch;
    assert_eq!(first.close(), Some(0));

    let hung = Service::start(&dir, None);
    let last_exit = LastExit {
        epoch: hung.epoch,
        unresponsive: true,
        code: Some(1),
    };
    hung.kill();
    let mut killed = Service::start(&dir, Some(last_exit.clone()));
    let unexplained = killed.epoch;
    killed.first_page();
    killed.kill();
    let mut last = Service::start(&dir, None);
    last.first_page();
    last.close();

    let database = rusqlite::Connection::open(dir.join("library.sqlite")).unwrap();
    let ending = |epoch: ServiceEpoch| -> String {
        database
            .query_row(
                "SELECT ending FROM service_runs WHERE epoch = ?1",
                [epoch.to_string()],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(ending(epoch), "normal");
    assert_eq!(ending(last_exit.epoch), "unresponsive");
    assert_eq!(ending(unexplained), "unknown");
    drop(database);
    finish(dir);
}

#[test]
fn the_data_dir_is_free_again_after_a_kill() {
    let dir = ai7_tests::new_data_dir();
    let service = Service::start(&dir, None);
    assert!(DataDir::lock(&dir).is_err());
    service.kill();
    assert!(DataDir::lock(&dir).is_ok());
    finish(dir);
}

fn wait_until(mut ready: impl FnMut() -> bool) {
    let begun = Instant::now();
    while !ready() {
        assert!(begun.elapsed() < Duration::from_secs(30), "等得太久");
        std::thread::sleep(Duration::from_millis(5));
    }
}
