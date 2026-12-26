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
    ops::{
        ActOp, ReadData, ReadOp, WriteOp,
        backup::{BackupScope, WriteBackup},
        credential::CredentialAccount,
        import::OpenImport,
        legacy::LegacyFolder,
        library::ReadBooks,
        manuscript::*,
    },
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
    assert!(bench.log().contains("被系统结束"));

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
        op: ReadOp::Books(ReadBooks::default()),
        known: None,
    });
    assert_eq!(
        page.outcome(id).await,
        Outcome::Failed {
            error: ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten).into()
        }
    );
    page.wait_for_loss().await;
    assert!(!bench.log().contains("服务没了"), "壳到重连时才记");
    Page::open(&shell).await;
    assert!(bench.log().contains("没有回应，被壳结束"));
    shell.close().await;
    // 壳说的原因，新的服务记进了库里。
    let recorded = r#"{"last_op":"library.books","in_flight":["library.books"],"silent_ms":"#;
    assert!(bench.library_has(recorded));
    bench.finish();
}

/// 办事类请求交出去以后服务没了：回“不知道办到哪一步”，不说什么都没有改动。
#[tokio::test]
async fn a_lost_act_is_never_reported_as_nothing_changed() {
    let bench = Bench::new();
    let shell = bench.shell(Limits {
        heartbeat_every: Duration::from_millis(300),
        ..Limits::default()
    });
    let mut page = Page::open(&shell).await;
    page.first_page().await;
    // 真的服务先没掉，下面这几件到不了它那里，不会真的去碰保险箱和磁盘。
    bench.order("hang");
    while bench.fault.exists() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let account = AccountId::random();
    let asked = [
        (
            ActOp::CredentialDelete(CredentialAccount { account }),
            ErrorKind::CredentialFailed(CredentialFailed::Unconfirmed),
            NextStep::CheckStatus,
        ),
        (
            ActOp::BackupWrite(WriteBackup {
                to: bench.dir.join("backup").to_string_lossy().into_owned(),
                back_up_damaged: false,
                scope: BackupScope::Library,
            }),
            ErrorKind::OutcomeUnknown(OutcomeUnknown::Unanswered),
            NextStep::CheckStatus,
        ),
        (
            ActOp::LegacyImport(LegacyFolder {
                folder: bench.dir.join("old").to_string_lossy().into_owned(),
            }),
            ErrorKind::OutcomeUnknown(OutcomeUnknown::ImportUnfinished),
            NextStep::Retry,
        ),
    ];
    let ids: Vec<_> = asked
        .iter()
        .map(|(op, ..)| {
            page.ask(Call::Act {
                op: op.clone(),
                known: None,
            })
        })
        .collect();
    for (id, (op, kind, next)) in ids.into_iter().zip(asked) {
        let Outcome::Failed { error } = page.outcome(id).await else {
            panic!("{}: 应当是失败", op.name());
        };
        assert_eq!((error.kind, error.next), (kind, next), "{}", op.name());
    }
    page.wait_for_loss().await;
    shell.close().await;
    bench.finish();
}

/// 一个读比心跳的时限还慢：服务还答心跳，就不能当它挂死。
///
/// 平时用短的。设 `AI7_SLOW_READ_SECONDS=60` 就照正式的心跳时限试一个 60 秒的读。
#[tokio::test]
async fn a_slow_read_is_not_taken_for_a_hang() {
    let bench = Bench::new();
    let (seconds, limits) = match env::var("AI7_SLOW_READ_SECONDS") {
        Ok(seconds) => (seconds.parse().unwrap(), Limits::default()),
        Err(_) => {
            let heartbeat_every = Duration::from_millis(300);
            let quick = Limits {
                heartbeat_every,
                ..Limits::default()
            };
            (3, quick)
        }
    };
    let slow = Duration::from_secs(seconds);
    assert!(slow > limits.heartbeat_every * limits.heartbeats_lost);
    let millis = slow.as_millis().to_string();
    let shell = bench.shell_with(limits, &["--slow-list", &millis]);
    let mut page = Page::open(&shell).await;
    let id = page.ask_within(
        Call::Read {
            op: ReadOp::Books(ReadBooks::default()),
            known: None,
        },
        u32::MAX,
    );
    let begun = Instant::now();
    let outcome = page.outcome_after(id, slow * 3).await;
    assert!(matches!(outcome, Outcome::Read { .. }), "{outcome:?}");
    assert!(begun.elapsed() >= slow);
    assert!(!bench.log().contains("服务没了"));
    shell.close().await;
    bench.finish();
}

/// 一次编辑每次都让服务出错：重启一次，照原样重发又出错，就停下，不会没完没了。
#[tokio::test]
async fn an_edit_that_always_breaks_the_service_is_not_retried_forever() {
    let bench = Bench::new();
    let shell = bench.shell_with(Limits::default(), &["--panic-on-edit"]);
    let mut page = Page::open(&shell).await;
    let (manuscript, before, version) = page.first_page().await;
    let op = insert(manuscript, version, &before, "哨兵");
    let write_id = WriteId::random();
    let unknown = ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt);
    let error = page.write(write_id, &op).await.unwrap_err();
    assert_eq!(error.kind, unknown);
    page.wait_for_loss().await;

    let mut page = Page::open(&shell).await;
    let (_, after, _) = page.first_page().await;
    assert_eq!(after[0].text, before[0].text);
    let error = page.write(write_id, &op).await.unwrap_err();
    assert_eq!(error.kind, unknown);
    page.wait_for_loss().await;
    let error = Page::try_open(&shell).await.err().unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::ServiceStopped(ServiceStopped::KeepsFailing)
    );
    shell.close().await;

    let log = bench.log();
    assert_eq!(log.matches("未处理的错误").count(), 2);
    assert_eq!(log.matches("自己退出").count(), 2);
    // 出错的说明里有编辑的内容，一个字也不能进日志。
    assert!(!log.contains("哨兵"));
    let recorded = r#"{"last_op":"manuscript.commit_edit","in_flight":["manuscript.commit_edit"]}"#;
    assert!(bench.library_has(recorded));
    bench.finish();
}

/// 重启的时限两头都试：过了时限再出错，还给一次；没过就停下。
#[tokio::test]
async fn the_restart_window_decides_whether_to_try_again() {
    let bench = Bench::new();
    let window = Duration::from_secs(3);
    let shell = bench.shell(Limits {
        restart_window: window,
        ..Limits::default()
    });
    let mut page = Page::open(&shell).await;
    bench.order("die");
    page.wait_for_loss().await;
    let mut page = Page::open(&shell).await;
    tokio::time::sleep(window).await;
    bench.order("die");
    page.wait_for_loss().await;
    let mut page = Page::open(&shell).await;
    bench.order("die");
    page.wait_for_loss().await;
    let error = Page::try_open(&shell).await.err().unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::ServiceStopped(ServiceStopped::KeepsFailing)
    );
    bench.finish();
}

/// 点几次关闭都只关一次，关了以后也不会再启动。
#[tokio::test]
async fn closing_again_and_again_changes_nothing() {
    let bench = Bench::new();
    let shell = bench.shell(Limits::default());
    let mut page = Page::open(&shell).await;
    page.first_page().await;
    tokio::join!(shell.close(), shell.close(), shell.close());
    assert!(bench.data_is_free());
    let log = bench.log();
    shell.close().await;
    assert!(Page::try_open(&shell).await.is_err());
    shell.close().await;
    assert_eq!(bench.log(), log, "没有再启动，也没有再结束");
    assert!(bench.data_is_free());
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
        last_work: None,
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

/// 编辑选了哪个文件，只有壳说得出来。页面拿自己编的令牌、冒充壳说话，服务都不认。
///
/// 只看令牌认不认得：不认得的答“找不到这个文件”。认得的打不打得开，是导入自己的事。
#[tokio::test]
async fn only_the_shell_can_say_which_file_was_chosen() {
    let bench = Bench::new();
    let shell = bench.shell(Limits::default());
    let chosen = bench.dir.join("选好的 稿件.docx");
    fs::copy(ai7_tests::fixture("word/chapters.docx"), &chosen).unwrap();
    let interrupted = ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten);
    // 服务还没接上就选好了：说没有接上，不给一个用不了的令牌。
    let early = shell.grant(&chosen, FileAccess::Read).unwrap_err();
    assert_eq!(early.kind, interrupted);

    let mut page = Page::open(&shell).await;
    let unknown = Some(ErrorKind::NotFound(NotFound::File));

    let grant = shell.grant(&chosen, FileAccess::Read).unwrap();
    assert_eq!(grant.path, chosen.to_str().unwrap());
    assert_ne!(page.open_import(grant.token).await, unknown);
    assert_eq!(page.open_import(FileToken::random()).await, unknown);
    // 选来写的不能拿去读。
    let to_write = shell.grant(&chosen, FileAccess::Write).unwrap();
    assert_eq!(page.open_import(to_write.token).await, unknown);

    // 页面照着壳的样子自己说一条。
    let forged = OwnMessage::File(FileGrant {
        token: FileToken::random(),
        ..grant.clone()
    });
    assert!(shell.send(&encode(&forged).unwrap()).is_err());
    let OwnMessage::File(forged) = forged;
    assert_eq!(page.open_import(forged.token).await, unknown);

    // 换了一个服务进程，以前的令牌作废，新选的照常能用。
    bench.order("die");
    page.wait_for_loss().await;
    let gone = shell.grant(&chosen, FileAccess::Read).unwrap_err();
    assert_eq!(gone.kind, interrupted);
    let mut page = Page::open(&shell).await;
    assert_eq!(page.open_import(grant.token).await, unknown);
    let grant = shell.grant(&chosen, FileAccess::Read).unwrap();
    assert_ne!(page.open_import(grant.token).await, unknown);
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
        self.shell_with(limits, &[])
    }

    /// `more` 是另外给服务的参数。
    fn shell_with(&self, limits: Limits, more: &[&str]) -> Shell {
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
        let mut args = vec![
            program("ai7-backend").into(),
            self.fault.clone().into(),
            "--data-dir".into(),
            self.dir.clone().into(),
            "--sample-book".into(),
            sample.into(),
        ];
        args.extend(more.iter().map(Into::into));
        let launch = Launch {
            program: program("examples/faulty_service"),
            args,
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

    /// 本社库里有没有这段文字，还没有并回去的日志也算。
    fn library_has(&self, text: &str) -> bool {
        ["library.sqlite", "library.sqlite-wal"]
            .iter()
            .filter_map(|name| fs::read(self.dir.join(name)).ok())
            .any(|bytes| {
                bytes
                    .windows(text.len())
                    .any(|part| part == text.as_bytes())
            })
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
        self.next_within(Duration::from_secs(30)).await
    }

    async fn next_within(&mut self, limit: Duration) -> Option<ServerMessage> {
        let frame = tokio::time::timeout(limit, self.frames.recv())
            .await
            .expect("一直没有回话")
            .expect("断开之前先收到空的一帧");
        decode(&frame)
    }

    async fn wait_for_loss(&mut self) {
        while self.next().await.is_some() {}
    }

    fn ask(&self, call: Call) -> RequestId {
        self.ask_within(call, 60_000)
    }

    fn ask_within(&self, call: Call, timeout_ms: u32) -> RequestId {
        let id = RequestId::random();
        let request = ClientMessage::Request(ServiceRequest {
            id,
            timeout_ms,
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
        self.outcome_after(id, Duration::from_secs(30)).await
    }

    /// 最多等 `limit` 才有下一条消息。
    async fn outcome_after(&mut self, id: RequestId, limit: Duration) -> Outcome {
        loop {
            let message = self.next_within(limit).await;
            if let ServerMessage::Response(response) = message.expect("回话在断开之前")
                && response.id == id
            {
                return response.outcome;
            }
        }
    }

    /// 用这个令牌去打开稿件，服务为什么没有打开。打开了就是空的。
    async fn open_import(&mut self, file: FileToken) -> Option<ErrorKind> {
        let op = ActOp::ImportOpen(OpenImport {
            import: ImportId::random(),
            file,
        });
        let id = self.ask(Call::Act { op, known: None });
        match self.outcome(id).await {
            Outcome::Failed { error } => Some(error.kind),
            Outcome::Done { .. } => None,
            other => panic!("办事不该得到 {other:?}"),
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
        let (ReadData::Books(list), _) = self.read(ReadOp::Books(ReadBooks::default())).await
        else {
            panic!("应当是稿件");
        };
        let manuscript = list.items[0].manuscript;
        let op = ReadOp::Paragraphs(ReadParagraphs {
            manuscript,
            part: Part::Body,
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
        intent: IntentId::random(),
        changes: vec![EditChange::Text(TextChange {
            paragraph: into[0].id,
            start: 0,
            end: 0,
            text: text.into(),
            before_anchors: false,
        })],
    })
}
