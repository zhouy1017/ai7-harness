//! 不开窗口，用真的服务进程，核对壳的转发、重启、停下和收尾。
//!
//! 要先跑过 `bash desktop/prepare.sh`。毛病由 `examples/faulty_service.rs` 出。

use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use ai7_desktop::{
    limits::Limits,
    shell::{Launch, Shell},
};
use ai7_protocol::{
    PROTOCOL_VERSION,
    error::*,
    frame::{FrameDecoder, encode},
    handshake::{Heartbeat, Hello},
    ids::*,
    message::*,
    ops::{ReadData, ReadOp, WriteOp, manuscript::*},
};
use tokio::sync::mpsc;

#[tokio::test]
async fn a_page_opens_edits_and_reopens_a_book() {
    let bench = Bench::new();
    let shell = bench.shell(Limits::default());
    let mut page = Page::open(&shell).await;
    let (manuscript, before, version) = page.first_page().await;
    let op = insert(manuscript, version, &before, "改过");
    let receipt = page.write(WriteId::random(), &op).await.unwrap();
    shell.close().await;
    assert!(bench.data_is_free(), "收尾以后服务应当已经退出");
    page.wait_for_loss().await;

    let shell = bench.shell(Limits::default());
    let mut page = Page::open(&shell).await;
    let (_, after, now) = page.first_page().await;
    assert_eq!(now, receipt.changed[0].version);
    assert_eq!(after[0].text, format!("改过{}", before[0].text));
    shell.close().await;
    bench.finish();
}

#[tokio::test]
async fn a_dead_service_is_restarted_once_then_left_stopped() {
    let bench = Bench::new();
    let shell = bench.shell(Limits::default());
    let mut page = Page::open(&shell).await;
    let (manuscript, before, version) = page.first_page().await;
    let op = insert(manuscript, version, &before, "确认过");
    page.write(WriteId::random(), &op).await.unwrap();

    bench.order("die");
    page.wait_for_loss().await;
    let mut again = Page::open(&shell).await;
    assert_ne!(again.epoch, page.epoch, "是新的进程");
    let (_, after, _) = again.first_page().await;
    assert_eq!(after[0].text, format!("确认过{}", before[0].text));

    bench.order("die");
    again.wait_for_loss().await;
    let stopped = ErrorKind::ServiceStopped(ServiceStopped::KeepsFailing);
    for _ in 0..2 {
        let error = Page::try_open(&shell).await.err().unwrap();
        assert_eq!(error.kind, stopped);
        assert_eq!(error.next, NextStep::SaveCopy);
    }
    // 停下以后，页面再发什么都马上有回话。
    let error = shell.send(&again.read_frame()).unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten)
    );
    shell.close().await;
    bench.finish();
}

#[tokio::test]
async fn a_service_that_never_comes_up_is_tried_twice() {
    let bench = Bench::new();
    bench.order("always_die");
    let shell = bench.shell(Limits::default());
    let error = Page::try_open(&shell).await.err().unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::ServiceStopped(ServiceStopped::KeepsFailing)
    );
    assert_eq!(bench.log().matches("服务没了").count(), 2);
    bench.finish();
}

#[tokio::test]
async fn a_later_failure_gets_its_own_restart() {
    let bench = Bench::new();
    let shell = bench.shell(Limits {
        restart_window: Duration::ZERO,
        ..Limits::default()
    });
    for _ in 0..3 {
        let mut page = Page::open(&shell).await;
        bench.order("die");
        page.wait_for_loss().await;
    }
    Page::open(&shell).await;
    shell.close().await;
    bench.finish();
}

/// 写稳了，应答没到页面，服务就没了：先说说不准，重连后用原写号拿回原结果，只写了一次。
#[tokio::test]
async fn a_lost_answer_is_recovered_with_the_same_write_id() {
    let bench = Bench::new();
    let shell = bench.shell(Limits::default());
    let mut page = Page::open(&shell).await;
    let (manuscript, before, version) = page.first_page().await;
    let op = insert(manuscript, version, &before, "只此一次");
    let write_id = WriteId::random();

    bench.order("swallow");
    let error = page.write(write_id, &op).await.unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt)
    );
    assert_eq!(error.next, NextStep::CheckResult);
    page.wait_for_loss().await;

    let mut page = Page::open(&shell).await;
    let receipt = page.write(write_id, &op).await.unwrap();
    assert_eq!(receipt.write_id, write_id);
    assert_eq!(receipt.changed[0].version, DataVersion(version.0 + 1));
    let (_, after, now) = page.first_page().await;
    assert_eq!(now, DataVersion(version.0 + 1));
    assert_eq!(after[0].text, format!("只此一次{}", before[0].text));
    shell.close().await;
    bench.finish();
}

#[tokio::test]
async fn a_hung_service_is_ended_and_restarted() {
    let bench = Bench::new();
    // 从启动就开始数心跳。Mac 第一次运行新编的程序要多花约 0.35 秒，这里连着启动两个，要留够。
    let shell = bench.shell(Limits {
        heartbeat_every: Duration::from_millis(300),
        ..Limits::default()
    });
    let mut page = Page::open(&shell).await;
    page.first_page().await;
    bench.order("hang");
    // 等它真的不出声了再问，这个请求只能由壳来答。
    while bench.fault.exists() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let id = page.ask(Call::Read {
        op: ReadOp::ManuscriptList,
        known: None,
    });
    assert_eq!(
        page.outcome(id).await,
        Outcome::Failed {
            error: ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten).into()
        }
    );
    page.wait_for_loss().await;
    assert!(bench.log().is_empty(), "壳到重连时才记");
    Page::open(&shell).await;
    assert!(bench.log().contains("unresponsive: true"));
    shell.close().await;
    bench.finish();
}

#[tokio::test]
async fn a_missing_service_gives_an_answer_not_a_wait() {
    let bench = Bench::new();
    let launch = Launch {
        program: bench.dir.join("没有这个程序"),
        args: vec![],
        log: bench.dir.join("log.txt"),
    };
    let shell = Shell::new(launch, Limits::default());
    let begun = Instant::now();
    let error = Page::try_open(&shell).await.err().unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::ServiceStopped(ServiceStopped::CannotStart)
    );
    assert!(begun.elapsed() < Duration::from_secs(5));
    bench.finish();
}

#[tokio::test]
async fn a_service_of_another_version_is_refused() {
    let bench = Bench::new();
    bench.order("old_protocol");
    let shell = bench.shell(Limits::default());
    for _ in 0..2 {
        let error = Page::try_open(&shell).await.err().unwrap();
        assert_eq!(
            error.kind,
            ErrorKind::ProtocolMismatch(ProtocolMismatch::ClientNewer {
                client: PROTOCOL_VERSION,
                service: 1
            })
        );
    }
    assert_eq!(bench.log().matches("版本不同").count(), 1, "不反复启动");
    bench.finish();
}

#[tokio::test]
async fn only_listed_operations_get_through() {
    let bench = Bench::new();
    let shell = bench.shell(Limits::default());
    let mut page = Page::open(&shell).await;

    let framed = |body: &str| [&(body.len() as u32).to_be_bytes(), body.as_bytes()].concat();
    let request = |call: &str| {
        framed(&format!(
            r#"{{"type":"request","id":"{}","timeout_ms":1000,"call":{call}}}"#,
            RequestId::random()
        ))
    };
    let hello = ClientMessage::Hello(Hello {
        protocol: PROTOCOL_VERSION,
        client_version: "0".into(),
        last_exit: None,
    });
    let ping = ClientMessage::Ping(Heartbeat { number: 1 });
    let refused = [
        request(r#"{"mode":"read","op":{"name":"files.read","params":{"path":"C:/"}}}"#),
        request(r#"{"mode":"write","op":{"name":"system.run"},"write_id":"x"}"#),
        // 握手和心跳是壳自己的事。
        encode(&hello).unwrap(),
        encode(&ping).unwrap(),
        // 夹带第二条。
        [page.read_frame(), page.read_frame()].concat(),
        b"".to_vec(),
        b"GET / HTTP/1.1".to_vec(),
    ];
    let count = refused.len();
    for frame in refused {
        assert!(shell.send(&frame).is_err());
    }
    assert_eq!(bench.log().matches("拒绝了页面").count(), count);
    // 拒绝的没有转出去，连接还好好的。
    page.first_page().await;
    shell.close().await;
    bench.finish();
}

#[tokio::test]
async fn a_reloaded_page_joins_the_running_service() {
    let bench = Bench::new();
    let shell = bench.shell(Limits::default());
    let first = Page::open(&shell).await;
    let mut second = Page::open(&shell).await;
    assert_eq!(first.epoch, second.epoch);
    second.first_page().await;
    shell.close().await;
    bench.finish();
}

struct Bench {
    dir: PathBuf,
    fault: PathBuf,
}

impl Bench {
    fn new() -> Self {
        let dir = ai7_tests::new_data_dir();
        let fault = dir.join("fault");
        Self { dir, fault }
    }

    fn shell(&self, limits: Limits) -> Shell {
        let built = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .parent()
            .unwrap()
            .join(if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            });
        let program = |name: &str| built.join(format!("{name}{}", env::consts::EXE_SUFFIX));
        let sample =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../SampleBooks/luxun-zhaohua-xishi.docx");
        let launch = Launch {
            program: program("examples/faulty_service"),
            args: vec![
                program("ai7-backend").into(),
                self.fault.clone().into(),
                "--data-dir".into(),
                self.dir.clone().into(),
                "--sample-book".into(),
                sample.into(),
            ],
            log: self.dir.join("log.txt"),
        };
        Shell::new(launch, limits)
    }

    fn order(&self, what: &str) {
        fs::write(&self.fault, what).unwrap();
    }

    fn log(&self) -> String {
        fs::read_to_string(self.dir.join("log.txt")).unwrap()
    }

    fn data_is_free(&self) -> bool {
        let lock = fs::File::open(self.dir.join("service.lock")).unwrap();
        lock.try_lock().is_ok()
    }

    fn finish(self) {
        fs::remove_dir_all(self.dir).unwrap();
    }
}

/// 页面那一端。
struct Page<'s> {
    shell: &'s Shell,
    frames: mpsc::UnboundedReceiver<Vec<u8>>,
    epoch: ServiceEpoch,
}

impl<'s> Page<'s> {
    async fn open(shell: &'s Shell) -> Self {
        Self::try_open(shell).await.unwrap()
    }

    async fn try_open(shell: &'s Shell) -> Result<Self, ServiceError> {
        let (to_page, mut frames) = mpsc::unbounded_channel();
        let sink = move |frame| {
            let _ = to_page.send(frame);
        };
        shell.connect(Arc::new(sink)).await?;
        let Some(ServerMessage::Welcome(welcome)) = decode(&frames.recv().await.unwrap()) else {
            panic!("连上以后先收到握手");
        };
        Ok(Self {
            shell,
            frames,
            epoch: welcome.epoch,
        })
    }

    /// 下一条消息。连接断了是 `None`。
    async fn next(&mut self) -> Option<ServerMessage> {
        let frame = tokio::time::timeout(Duration::from_secs(30), self.frames.recv())
            .await
            .expect("一直没有回话")
            .expect("断开之前先收到空的一帧");
        decode(&frame)
    }

    async fn wait_for_loss(&mut self) {
        while self.next().await.is_some() {}
    }

    fn ask(&self, call: Call) -> RequestId {
        let id = RequestId::random();
        let request = ClientMessage::Request(ServiceRequest {
            id,
            timeout_ms: 60_000,
            call,
        });
        self.shell.send(&encode(&request).unwrap()).unwrap();
        id
    }

    fn read_frame(&self) -> Vec<u8> {
        encode(&ClientMessage::Request(ServiceRequest {
            id: RequestId::random(),
            timeout_ms: 60_000,
            call: Call::Read {
                op: ReadOp::SystemStatus,
                known: None,
            },
        }))
        .unwrap()
    }

    async fn outcome(&mut self, id: RequestId) -> Outcome {
        loop {
            if let ServerMessage::Response(response) = self.next().await.expect("回话在断开之前")
                && response.id == id
            {
                return response.outcome;
            }
        }
    }

    async fn write(
        &mut self,
        write_id: WriteId,
        op: &WriteOp,
    ) -> Result<WriteReceipt, ServiceError> {
        let op = op.clone();
        let id = self.ask(Call::Write { op, write_id });
        match self.outcome(id).await {
            Outcome::Written { receipt } => Ok(receipt),
            Outcome::Failed { error } => Err(error),
            other => panic!("写入不该得到 {other:?}"),
        }
    }

    async fn read(&mut self, op: ReadOp) -> (ReadData, DataVersion) {
        let id = self.ask(Call::Read { op, known: None });
        match self.outcome(id).await {
            Outcome::Read { data, version } => (data, version),
            other => panic!("应当读到：{other:?}"),
        }
    }

    async fn first_page(&mut self) -> (ManuscriptId, Vec<Paragraph>, DataVersion) {
        let (ReadData::ManuscriptList(list), _) = self.read(ReadOp::ManuscriptList).await else {
            panic!("应当是稿件");
        };
        let manuscript = list[0].id;
        let op = ReadOp::Paragraphs(ReadParagraphs {
            manuscript,
            skip: 0,
        });
        let (ReadData::Paragraphs(page), version) = self.read(op).await else {
            panic!("应当是段落");
        };
        (manuscript, page.paragraphs, version)
    }
}

fn decode(frame: &[u8]) -> Option<ServerMessage> {
    let mut decoder = FrameDecoder::default();
    decoder.push(frame);
    let message = decoder.next_message().unwrap();
    decoder.finish().unwrap();
    message
}

fn insert(manuscript: ManuscriptId, base: DataVersion, into: &[Paragraph], text: &str) -> WriteOp {
    WriteOp::CommitEdit(CommitEdit {
        manuscript,
        base,
        changes: vec![TextChange {
            paragraph: into[0].id,
            start: 0,
            end: 0,
            text: text.into(),
        }],
    })
}
