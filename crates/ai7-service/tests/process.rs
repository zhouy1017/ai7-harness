//! 服务当成真的进程来跑：强杀以后，确认过的都在，没确认的重发也只写一次。
//!
//! 只杀自己启动的子进程，按进程句柄杀。

use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use ai7_manuscript::books;
use ai7_protocol::{
    PROTOCOL_VERSION,
    error::ErrorKind,
    exit,
    frame::{FrameDecoder, encode},
    handshake::{Hello, LastExit, LastWork},
    ids::{
        FileToken, IntentId, ManuscriptId, PackageId, ParagraphId, RequestId, ServiceEpoch, WriteId,
    },
    message::*,
    operation::OperationKind,
    ops::{
        ActData, ActOp, ReadData, ReadOp, WriteOp,
        backup::*,
        library::ReadBooks,
        manuscript::*,
        restore::{OpenBackup, RestoreBackup},
        system::DataState,
    },
};
use ai7_store::{
    migrate::{self, Format, LIBRARY, Target},
    queue::DataDir,
    shelf::Shelf,
};
use rusqlite::Connection;

struct Service {
    child: Child,
    input: Option<ChildStdin>,
    output: ChildStdout,
    decoder: FrameDecoder,
    epoch: ServiceEpoch,
}

impl Service {
    fn start(dir: &Path, last: Option<(LastExit, LastWork)>) -> Self {
        Self::start_with(dir, last, &[])
    }

    /// 标准错误接进数据目录里的 `log.txt`，和壳做的一样。
    fn start_with(dir: &Path, last: Option<(LastExit, LastWork)>, args: &[&str]) -> Self {
        fs::create_dir_all(dir).unwrap();
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("log.txt"))
            .unwrap();
        Self::spawn(
            Command::new(env!("CARGO_BIN_EXE_ai7-service")),
            dir,
            last,
            args,
            log,
        )
    }

    /// Mac 上从系统默认的 256 个文件起步，不管跑测试的终端调过没有。
    fn start_limited(dir: &Path) -> Self {
        let service = env!("CARGO_BIN_EXE_ai7-service");
        let command = if cfg!(target_os = "macos") {
            let mut shell = Command::new("sh");
            shell.args(["-c", "ulimit -Sn 256; exec \"$0\" \"$@\"", service]);
            shell
        } else {
            Command::new(service)
        };
        let log = fs::File::create(dir.join("log.txt")).unwrap();
        Self::spawn(command, dir, None, &[], log)
    }

    fn spawn(
        mut command: Command,
        dir: &Path,
        last: Option<(LastExit, LastWork)>,
        args: &[&str],
        log: fs::File,
    ) -> Self {
        let mut child = command
            .arg("--data-dir")
            .arg(dir)
            .arg("--sample-book")
            .arg(sample_book())
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(log)
            .spawn()
            .unwrap();
        let (last_exit, last_work) = last.unzip();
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
            last_work,
        }));
        let Some(ServerMessage::Welcome(welcome)) = service.next() else {
            panic!("应当握手成功");
        };
        service.epoch = welcome.epoch;
        service
    }

    fn kill(mut self) -> Option<i32> {
        self.child.kill().unwrap();
        self.child.wait().unwrap().code()
    }

    /// 等它自己退出，返回退出码。该退出却不退出的，两分钟后算失败，不一直挂着。
    fn wait(mut self) -> Option<i32> {
        let Self { child, output, .. } = &mut self;
        let begun = Instant::now();
        std::thread::scope(|scope| {
            scope.spawn(|| std::io::copy(output, &mut std::io::sink()));
            loop {
                if let Some(status) = child.try_wait().unwrap() {
                    return status.code();
                }
                if begun.elapsed() > Duration::from_secs(120) {
                    child.kill().unwrap();
                    panic!("服务该退出却没有退出");
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        })
    }

    /// 刚发的读已经开始了：后发的状态有了回音，再给它一点时间。
    fn wait_until_reading(&mut self) {
        while self.state() != DataState::Ready {}
        std::thread::sleep(Duration::from_millis(300));
    }

    /// 断开，等它自己退出，返回退出码。
    fn close(mut self) -> Option<i32> {
        drop(self.input.take());
        self.wait()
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

    fn act(&mut self, op: ActOp) -> Outcome {
        let id = self.call(Call::Act { op, known: None });
        self.outcome(id)
    }

    /// 写一份整库备份。
    fn back_up(&mut self, to: &Path) {
        let done = self.act(ActOp::BackupWrite(WriteBackup {
            scope: BackupScope::Library,
            to: to.to_str().unwrap().into(),
            back_up_damaged: false,
        }));
        assert!(matches!(done, Outcome::Done { .. }), "{done:?}");
    }

    /// 扮成壳选好备份包，打开它，再从里面恢复。不等恢复做完。
    fn restore(&mut self, from: &Path, scope: BackupScope) -> RequestId {
        let grant = FileGrant {
            token: FileToken::random(),
            path: from.to_str().unwrap().into(),
            access: FileAccess::Read,
        };
        let (package, file) = (PackageId::random(), grant.token);
        let frame = encode(&OwnMessage::File(grant)).unwrap();
        self.input.as_mut().unwrap().write_all(&frame).unwrap();
        let done = self.act(ActOp::BackupOpen(OpenBackup { package, file }));
        assert!(matches!(done, Outcome::Done { .. }), "{done:?}");
        let op = ActOp::BackupRestore(RestoreBackup { package, scope });
        self.call(Call::Act { op, known: None })
    }

    fn state(&mut self) -> DataState {
        let op = ReadOp::SystemStatus;
        let id = self.call(Call::Read { op, known: None });
        match self.outcome(id) {
            Outcome::Read {
                data: ReadData::SystemStatus(status),
                ..
            } => status.data,
            other => panic!("状态什么时候都读得到：{other:?}"),
        }
    }

    /// 正在做的恢复，进度到了 `done`。
    fn wait_for_restore_to_reach(&mut self, done: u32) {
        loop {
            if let Some(ServerMessage::Event(ServiceEvent {
                body: EventBody::Operation(operation),
                ..
            })) = self.next()
                && operation.kind() == OperationKind::BackupRestore
                && operation.progress().done >= done
            {
                return;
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
        let op = ReadOp::Books(ReadBooks::default());
        let id = self.call(Call::Read { op, known: None });
        let Outcome::Read {
            data: ReadData::Books(list),
            ..
        } = self.outcome(id)
        else {
            panic!("应当读到稿件");
        };
        let manuscript = list.items[0].manuscript;
        let op = ReadOp::Paragraphs(ReadParagraphs {
            manuscript,
            part: Part::Body,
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

fn sample_book() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../SampleBooks/luxun-zhaohua-xishi.docx")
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
        intent: IntentId::random(),
        changes: vec![EditChange::Text(TextChange {
            paragraph: page.paragraphs[0].id,
            start: 0,
            end: 0,
            text: text.into(),
            before_anchors: false,
        })],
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

/// 关软件时正在升级大库：壳发完收尾、等 `Limits::close_grace`（5 秒）还没走就结束它。
/// 这里让它停在升级里（等着写锁）时强杀：原件还是旧格式那一份，下次启动从头升级。
/// 改格式改到一半强杀见 `ai7-tests` 的 `store::kill::migration_killed`。
#[test]
fn a_kill_during_an_upgrade_leaves_the_old_library_and_the_next_start_redoes_it() {
    const OLD: Format = Format {
        migrations: &[LIBRARY.migrations[0], LIBRARY.migrations[1]],
        ..LIBRARY
    };
    let dir = ai7_tests::new_data_dir();
    let library = dir.join("library.sqlite");
    let target = Target {
        path: &library,
        copies: &dir.join("copies"),
        low_water: 0,
    };
    drop(migrate::open(&target, &OLD, Some("本社库"), &mut |_| {}).unwrap());
    let version = || -> u32 {
        Connection::open(&library)
            .unwrap()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap()
    };
    let old = version();
    assert!(old < LIBRARY.latest());

    // 占着写锁，让它停在升级里。
    let busy = Connection::open(&library).unwrap();
    busy.execute_batch("BEGIN IMMEDIATE").unwrap();
    let mut service = Service::start(&dir, None);
    std::thread::sleep(Duration::from_millis(500));
    drop(service.input.take());
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        service.child.try_wait().unwrap().is_none(),
        "升级没完不自己走"
    );
    service.kill();
    drop(busy);
    assert_eq!(version(), old, "原件不动");

    let mut service = Service::start(&dir, None);
    service.first_page();
    assert_eq!(service.close(), Some(exit::NORMAL));
    assert_eq!(version(), LIBRARY.latest());
    finish(dir);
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

/// 改完还没离开这本书就被强杀：字数没来得及更新，下次开机时补上。
#[test]
fn a_kill_before_the_count_is_made_good_at_the_next_start() {
    let characters = |dir: &Path| -> i64 {
        rusqlite::Connection::open(dir.join("library.sqlite"))
            .unwrap()
            .query_row("SELECT characters FROM books", [], |row| row.get(0))
            .unwrap()
    };
    let dir = ai7_tests::new_data_dir();
    let mut service = Service::start(&dir, None);
    let (manuscript, page, version) = service.first_page();
    let before = characters(&dir);
    let op = insert(&page, manuscript, version, "多三个");
    service.write(WriteId::random(), &op);
    service.kill();
    assert_eq!(characters(&dir), before);

    let mut service = Service::start(&dir, None);
    service.wait_until_reading();
    assert_eq!(characters(&dir), before + 3);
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

/// 五种结局各造一次。被结束的来不及自己记，由测试扮成壳，在下次握手时说明。
#[test]
fn each_of_the_five_endings_is_told_apart() {
    let dir = ai7_tests::new_data_dir();
    // 一、正常关闭。走的时候还有一个慢的读没有回音。
    let mut normal = Service::start_with(&dir, None, &["--slow-list", "60000"]);
    let slow = Call::Read {
        op: ReadOp::Books(ReadBooks::default()),
        known: None,
    };
    normal.call(slow.clone());
    normal.wait_until_reading();
    let began = Instant::now();
    let normal_epoch = normal.epoch;
    assert_eq!(normal.close(), Some(exit::NORMAL));
    assert!(began.elapsed() < Duration::from_secs(20), "慢的读要停下");

    // 二、没处理的错误：真的让写线程出一个，那时另有一个读在途。
    let mut reader = Service::start(&dir, None);
    let (manuscript, page, version) = reader.first_page();
    reader.close();
    let args = ["--slow-list", "60000", "--panic-on-edit"];
    let mut panicked = Service::start_with(&dir, None, &args);
    panicked.call(slow);
    panicked.wait_until_reading();
    let op = insert(&page, manuscript, version, "哨兵");
    panicked.call(Call::Write {
        op,
        write_id: WriteId::random(),
    });
    let panicked_epoch = panicked.epoch;
    let code = panicked.wait();
    assert_eq!(code, Some(exit::UNHANDLED_ERROR));
    let log = fs::read_to_string(dir.join("log.txt")).unwrap();
    let line = log.lines().find(|line| line.contains("未处理的错误"));
    let line = line.expect("退出以前先记下");
    for part in [
        "crates/ai7-service/src/trial.rs:",
        "线程 writer",
        "最后 manuscript.commit_edit",
        r#"在途 ["library.books", "manuscript.commit_edit"]"#,
    ] {
        assert!(line.contains(part), "少了 {part}：{line}");
    }
    let in_flight = ["library.books", "manuscript.commit_edit"];
    let last = told(panicked_epoch, false, code, &in_flight, None);

    // 三、没有心跳，被壳结束。
    let mut hung = Service::start_with(&dir, Some(last), &[]);
    hung.first_page();
    let hung_epoch = hung.epoch;
    let code = hung.kill();
    let last = told(hung_epoch, true, code, &["library.books"], Some(12_000));

    // 四、被系统结束。
    let mut killed = Service::start_with(&dir, Some(last), &[]);
    killed.first_page();
    let killed_epoch = killed.epoch;
    let code = killed.kill();
    assert!(!code.is_some_and(exit::is_own), "认得出不是它自己退出的");
    let last = told(killed_epoch, false, None, &[], None);

    // 五、原因不明：没有人说明，下次启动时才发现。
    let mut unknown = Service::start_with(&dir, Some(last), &[]);
    unknown.first_page();
    let unknown_epoch = unknown.epoch;
    unknown.kill();

    // 另外，服务自己决定退出的，和上面五种都分得开。
    let mut quit = Service::start(&dir, None);
    quit.first_page();
    let quit_epoch = quit.epoch;
    quit.input.as_mut().unwrap().write_all(&[0xff; 8]).unwrap();
    let code = quit.wait();
    assert_eq!(code, Some(exit::CHANNEL_BROKEN));
    let last = told(quit_epoch, false, code, &[], None);
    let mut after = Service::start_with(&dir, Some(last), &[]);
    after.first_page();
    after.close();

    let run = |epoch| run_of(&dir, epoch);
    let (ending, code, detail) = run(normal_epoch);
    assert_eq!((&*ending, code), ("normal", Some(0)));
    // 慢的读以后还问过状态，最后一个操作是问状态。
    assert_eq!(
        detail,
        r#"{"last_op":"system.status","in_flight":["library.books"]}"#
    );
    let (ending, code, detail) = run(panicked_epoch);
    assert_eq!((&*ending, code), ("unhandled_error", Some(101)));
    assert_eq!(
        detail,
        r#"{"last_op":"manuscript.commit_edit","in_flight":["library.books","manuscript.commit_edit"]}"#
    );
    let (ending, _, detail) = run(hung_epoch);
    assert_eq!(ending, "unresponsive");
    assert_eq!(
        detail,
        r#"{"last_op":"library.books","in_flight":["library.books"],"silent_ms":12000}"#
    );
    assert_eq!(run(killed_epoch).0, "killed");
    let (ending, code, _) = run(unknown_epoch);
    assert_eq!((&*ending, code), ("unknown", None));
    let (ending, code, _) = run(quit_epoch);
    assert_eq!((&*ending, code), ("unknown", Some(exit::CHANNEL_BROKEN)));
    finish(dir);
}

/// 壳在下次握手时说的话。
fn told(
    epoch: ServiceEpoch,
    unresponsive: bool,
    code: Option<i32>,
    in_flight: &[&str],
    silent_ms: Option<u64>,
) -> (LastExit, LastWork) {
    let exit = LastExit {
        epoch,
        unresponsive,
        code,
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let work = LastWork {
        ended_at: now.as_secs() as i64,
        last_op: in_flight.last().map(|op| (*op).into()),
        in_flight: in_flight.iter().map(|op| (*op).into()).collect(),
        silent_ms,
    };
    (exit, work)
}

/// 这个进程的结局、退出码和当时在做什么。知道何时结束的，还要算得出运行了多久。
fn run_of(dir: &Path, epoch: ServiceEpoch) -> (String, Option<i32>, String) {
    let database = rusqlite::Connection::open(dir.join("library.sqlite")).unwrap();
    let (ending, code, detail, ran): (String, _, _, Option<i64>) = database
        .query_row(
            "SELECT ending, code, detail, ended_at - started_at FROM service_runs WHERE epoch = ?1",
            [epoch.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    if ending != "unknown" {
        assert!(ran.is_some_and(|ran| (0..600).contains(&ran)), "{ending}");
    }
    (ending, code, detail)
}

/// 稿件里、书名里、路径里都埋上“哨兵”，把会出错的都走一遍，日志和退出记录里一处也不许有。
#[test]
fn no_wording_gets_into_logs_or_exit_records() {
    let base = ai7_tests::new_data_dir();
    let dir = base.join("哨兵目录");
    let sample = base.join("哨兵书名.docx");
    fs::copy(sample_book(), &sample).unwrap();
    let args = ["--sample-book", sample.to_str().unwrap()];

    let mut service = Service::start_with(&dir, None, &args);
    let (manuscript, page, version) = service.first_page();
    let write_id = WriteId::random();
    let op = insert(&page, manuscript, version, "哨兵一");
    service.write(write_id, &op);
    // 过期、写号重用、位置不对、超时、取消。
    let mut failures = vec![
        service.call(Call::Write {
            op,
            write_id: WriteId::random(),
        }),
        service.call(Call::Write {
            op: insert(&page, manuscript, version, "哨兵二"),
            write_id,
        }),
    ];
    let mut bad = page.clone();
    bad.paragraphs[0].id = ParagraphId::random();
    failures.push(service.call(Call::Write {
        op: insert(&bad, manuscript, DataVersion(version.0 + 1), "哨兵三"),
        write_id: WriteId::random(),
    }));
    for id in failures {
        assert!(matches!(service.outcome(id), Outcome::Failed { .. }));
    }
    let epoch = service.epoch;
    let code = {
        // 读不懂的一帧，里面也有稿件文字。
        let body = r#"{"type":"哨兵"}"#.as_bytes();
        let frame = [&(body.len() as u32).to_be_bytes(), body].concat();
        service.input.as_mut().unwrap().write_all(&frame).unwrap();
        service.wait()
    };
    let (exit, mut work) = told(epoch, false, code, &[], None);
    // 就算有人把文字当成操作名送来，也不能进库。
    work.last_op = Some("哨兵".into());
    let mut service = Service::start_with(&dir, Some((exit, work)), &["--panic-on-edit"]);
    service.first_page();
    let op = insert(&page, manuscript, version, "哨兵四");
    service.call(Call::Write {
        op,
        write_id: WriteId::random(),
    });
    assert_eq!(service.wait(), Some(exit::UNHANDLED_ERROR));
    // 书的文件坏了，数据库会报错。
    fs::write(only_book(&dir), "哨兵".repeat(5000)).unwrap();
    let mut service = Service::start(&dir, None);
    let op = ReadOp::Paragraphs(ReadParagraphs {
        manuscript,
        part: Part::Body,
        skip: 0,
    });
    let id = service.call(Call::Read { op, known: None });
    assert!(matches!(service.outcome(id), Outcome::Failed { .. }));
    service.close();

    let log = fs::read_to_string(dir.join("log.txt")).unwrap();
    for part in [
        "EditStale",
        "WriteIdReused",
        "EditInvalid",
        "FrameMalformed",
        "未处理的错误",
        "StorageFailed",
    ] {
        assert!(log.contains(part), "没有走到 {part}：\n{log}");
    }
    assert_eq!(leaks(&dir, "哨兵"), Vec::<String>::new());

    // 扫描本身要管用：故意写进去的，两处都抓得到。
    fs::write(dir.join("log-1.txt"), "1 服务 哨兵").unwrap();
    let database = rusqlite::Connection::open(dir.join("library.sqlite")).unwrap();
    database
        .execute("UPDATE service_runs SET detail = '在哨兵那一段'", [])
        .unwrap();
    drop(database);
    assert_eq!(leaks(&dir, "哨兵"), ["log-1.txt", "service_runs"]);
    finish(base);
}

/// 除了书库和本社库本身，数据目录里哪些地方有这段文字；另查本社库里的退出记录。
fn leaks(dir: &Path, text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        if name.starts_with("library.sqlite") || entry.path().is_dir() {
            continue;
        }
        let bytes = fs::read(entry.path()).unwrap();
        if bytes
            .windows(text.len())
            .any(|part| part == text.as_bytes())
        {
            found.push(name);
        }
    }
    found.sort();
    let database = rusqlite::Connection::open(dir.join("library.sqlite")).unwrap();
    let recorded: bool = database
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM service_runs
             WHERE instr(epoch || coalesce(ending, '') || detail, ?1))",
            [text],
            |row| row.get(0),
        )
        .unwrap();
    if recorded {
        found.push("service_runs".into());
    }
    found
}

/// Mac 上一个进程默认只能开 256 个文件，写整库备份时每本书要占约三个。服务开机时要自己调高。
#[test]
fn a_library_of_many_small_books_backs_up_whole() {
    const BOOKS: usize = 120;
    let dir = ai7_tests::new_data_dir();
    // 分几批建：测试自己的进程没有调高过。
    for batch in 0..BOOKS / 20 {
        let shelf = Shelf::open(Arc::new(DataDir::lock(&dir).unwrap()), |_| Ok(()));
        for nth in 0..20 {
            let title = format!("自拟的第 {} 本", batch * 20 + nth);
            books::create(&shelf, &title, &["几个字".to_owned()]).unwrap();
        }
        shelf.close(|_| Ok(())).unwrap();
    }
    let mut service = Service::start_limited(&dir);
    let to = ai7_tests::new_data_dir().join("整库.zip");
    let id = service.call(Call::Act {
        op: ActOp::BackupWrite(WriteBackup {
            scope: BackupScope::Library,
            to: to.to_str().unwrap().into(),
            back_up_damaged: false,
        }),
        known: None,
    });
    let outcome = service.outcome(id);
    let whole = BackupResult::Written {
        books: BOOKS as u32,
        missing: vec![],
    };
    let data = ActData::BackupWrite(whole);
    assert_eq!(outcome, Outcome::Done { data });
    service.close();
    finish(dir);
}

/// 恢复整个书库换过了库，服务自己走，用专门的退出码请壳再启动一次。没换成、库却已经关掉的也一样：
/// 编辑看到的是没有恢复，重新启动以后最后改的字还在。
#[test]
fn a_service_whose_library_was_swapped_leaves_with_its_own_code() {
    for late in [false, true] {
        let dir = ai7_tests::new_data_dir();
        let to = ai7_tests::new_data_dir().join("整库.zip");
        let slow: &[&str] = if late { &["--slow-steps", "100"] } else { &[] };
        let mut service = Service::start_with(&dir, None, slow);
        let (manuscript, page, version) = service.first_page();
        let was = page.paragraphs[0].text.clone();
        service.back_up(&to);
        let receipt = service.write(
            WriteId::random(),
            &insert(&page, manuscript, version, "备份以后，"),
        );

        let id = service.restore(&to, BackupScope::Library);
        let mut writing = None;
        if late {
            // 全备好了、马上要关库的时候又改了一笔：那以后才发现，这时库已经关了。
            service.wait_for_restore_to_reach(200);
            let base = receipt.changed[0].version;
            let op = insert(&page, manuscript, base, "最后，");
            let write_id = WriteId::random();
            writing = Some(service.call(Call::Write { op, write_id }));
        }
        if let Some(writing) = writing {
            let done = service.outcome(writing);
            assert!(matches!(done, Outcome::Written { .. }), "{done:?}");
        }
        match service.outcome(id) {
            Outcome::Done {
                data: ActData::BackupRestore(done),
            } => assert!(!late && done.restarting),
            Outcome::Failed { error } => {
                assert!(
                    late && matches!(error.kind, ErrorKind::EditStale(_)),
                    "{error:?}"
                );
            }
            other => panic!("{late}: {other:?}"),
        }
        let epoch = service.epoch;
        assert_eq!(service.wait(), Some(exit::RESTART), "{late}");

        let last = told(epoch, false, Some(exit::RESTART), &[], None);
        let mut service = Service::start(&dir, Some(last));
        let (_, page, _) = service.first_page();
        let now = if late {
            format!("最后，备份以后，{was}")
        } else {
            was
        };
        assert_eq!(page.paragraphs[0].text, now);
        assert_eq!(service.close(), Some(exit::NORMAL));
        assert_eq!(run_of(&dir, epoch).0, "restart");
        let log = fs::read_to_string(dir.join("log.txt")).unwrap();
        assert!(!log.contains("没能记下正常关闭"), "{log}");
        assert!(!log.contains("store.check"), "不当成上次出了错：{log}");
        finish(dir);
    }
}

/// 恢复完头一次启动，库刚换上去，这时又断了：再启动，书和字都在，不说成总库坏了、书读不出来。
#[test]
fn a_kill_at_the_first_start_after_a_restore_loses_nothing() {
    let dir = ai7_tests::new_data_dir();
    let to = ai7_tests::new_data_dir().join("整库.zip");
    let mut service = Service::start(&dir, None);
    let (manuscript, page, _) = service.first_page();
    service.back_up(&to);
    let id = service.restore(&to, BackupScope::Library);
    let done = service.outcome(id);
    assert!(matches!(done, Outcome::Done { .. }), "{done:?}");
    assert_eq!(service.wait(), Some(exit::RESTART));

    // 断在哪一刻说不准，照这一刻抄几份，各断各的。
    for round in 0..24 {
        let copy = ai7_tests::new_data_dir();
        copy_folder(&dir, &copy);
        let mut service = Service::start(&copy, None);
        // 一半断在开总库的时候，一半断在开那本书的时候。
        if round % 2 == 1 {
            let op = ReadOp::Paragraphs(ReadParagraphs {
                manuscript,
                part: Part::Body,
                skip: 0,
            });
            service.call(Call::Read { op, known: None });
        }
        std::thread::sleep(Duration::from_micros(800 * round));
        service.kill();

        let mut service = Service::start(&copy, None);
        let (_, now, _) = service.first_page();
        assert_eq!(now.paragraphs[0].text, page.paragraphs[0].text, "{round}");
        assert_eq!(service.state(), DataState::Ready, "{round}");
        assert_eq!(service.close(), Some(exit::NORMAL));
        finish(copy);
    }
    finish(dir);
}

fn copy_folder(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let to = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_folder(&entry.path(), &to);
        } else {
            fs::copy(entry.path(), to).unwrap();
        }
    }
}

/// 只恢复一本，换到一半，换库的标记和那本书都被别的程序开着，换不完也退不回去：编辑看到的是结果不明，
/// 服务自己走，请壳再启动一次，松开以后的那次启动接着换完。
#[cfg(windows)]
#[test]
fn a_service_with_a_book_half_switched_leaves_to_be_started_again() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = ai7_tests::new_data_dir();
    let to = ai7_tests::new_data_dir().join("整库.zip");
    let mut service = Service::start(&dir, None);
    let (manuscript, page, version) = service.first_page();
    service.back_up(&to);
    let op = insert(&page, manuscript, version, "备份以后，");
    service.write(WriteId::random(), &op);
    assert_eq!(service.close(), Some(exit::NORMAL));

    // 只有恢复要走慢一点，好赶在挪文件以前把它们开着。
    let mut service = Service::start_with(&dir, None, &["--slow-steps", "100"]);
    let book = only_book(&dir);
    let scope = BackupScope::Book {
        book: book.file_stem().unwrap().to_str().unwrap().parse().unwrap(),
    };
    let id = service.restore(&to, scope);
    let mark = dir.join("switching");
    wait_until(|| mark.exists());
    // 开着，别人不能改名，也不能删。标记刚写好时服务自己还没松手，打不开就再试。
    let held = [&mark, &book].map(|file| {
        let begun = Instant::now();
        loop {
            match OpenOptions::new().read(true).share_mode(3).open(file) {
                Ok(held) => break held,
                Err(why) => assert!(begun.elapsed() < Duration::from_secs(5), "{why}"),
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    });
    let done = service.outcome(id);
    assert!(
        matches!(&done, Outcome::Failed { error } if matches!(error.kind, ErrorKind::OutcomeUnknown(_))),
        "{done:?}"
    );
    let epoch = service.epoch;
    assert_eq!(service.wait(), Some(exit::RESTART));

    // 再启动时还占着：说得清是被占着，不是目录用不了。等过一会儿才说，但不久。
    let begun = Instant::now();
    let again = Command::new(env!("CARGO_BIN_EXE_ai7-service"))
        .arg("--data-dir")
        .arg(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert_eq!(again.code(), Some(exit::DATA_DIR_IN_USE));
    assert!(begun.elapsed() < Duration::from_secs(8), "{begun:?}");
    drop(held);

    let last = told(epoch, false, Some(exit::RESTART), &[], None);
    let mut service = Service::start(&dir, Some(last));
    let (_, now, _) = service.first_page();
    assert_eq!(now.paragraphs[0].text, page.paragraphs[0].text);
    assert!(!mark.exists());
    assert_eq!(service.close(), Some(exit::NORMAL));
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
