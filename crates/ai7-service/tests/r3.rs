//! 第三阶段的操作：分派接到了该去的地方；没做好的照实说没做好，不留下东西；恢复、合并以后，每个分区的
//! 版本都比原来大，恢复一本书时也都说变了。

use std::{
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use ai7_manuscript::books;
use ai7_protocol::{
    PROTOCOL_VERSION,
    error::{ErrorKind, NotImplemented},
    frame::{FrameDecoder, encode},
    handshake::Hello,
    ids::*,
    message::*,
    ops::{
        ActData, ActOp, ReadOp,
        backup::{BackupScope, WriteBackup},
        manuscript::{Part, ReadParagraphs},
        restore::{OpenBackup, RestoreBackup},
    },
};
use ai7_service::{Options, Stopped, serve};
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    not_written,
    queue::DataDir,
    restore::{BookWork, Package, Step},
    shelf::Shelf,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf, duplex, split},
    task::JoinHandle,
};

/// 协议那边的样例，每一种新操作各有一条。
#[path = "../../ai7-protocol/tests/contract/replies.rs"]
#[allow(dead_code)]
mod replies;

/// 一本自拟的书，打开好了。
struct Client {
    path: PathBuf,
    book: BookId,
    manuscript: ManuscriptId,
    input: ReadHalf<DuplexStream>,
    output: WriteHalf<DuplexStream>,
    decoder: FrameDecoder,
    serving: JoinHandle<Result<(), Stopped>>,
    changed: Vec<PartitionVersion>,
}

impl Client {
    async fn open() -> Self {
        let path = ai7_tests::new_data_dir();
        let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
        let manuscript = books::create(&shelf, "渡口", &["渡口的灯还亮着。".into()]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        shelf.close(|_| Ok(())).unwrap();
        drop(shelf);

        let (ours, theirs) = duplex(64 * 1024);
        let (input, output) = split(theirs);
        let serving = tokio::spawn(serve(input, output, Options::new(path.clone())));
        let (input, output) = split(ours);
        let mut client = Self {
            path,
            book,
            manuscript,
            input,
            output,
            decoder: FrameDecoder::default(),
            serving,
            changed: Vec::new(),
        };
        let hello = ClientMessage::Hello(Hello {
            protocol: PROTOCOL_VERSION,
            client_version: "0.9.0".into(),
            last_exit: None,
            last_work: None,
        });
        client.send(&hello).await;
        client
    }

    /// 关掉，剩下的通知都收完，数据删掉。返回说过哪些分区变了。
    async fn close(mut self) -> Vec<PartitionVersion> {
        self.output.shutdown().await.unwrap();
        while self.next().await.is_some() {}
        self.serving.await.unwrap().unwrap();
        std::fs::remove_dir_all(self.path).unwrap();
        self.changed
    }

    async fn ask(&mut self, call: Call) -> Outcome {
        let id = RequestId::random();
        let request = ServiceRequest {
            id,
            timeout_ms: 60_000,
            call,
        };
        self.send(&ClientMessage::Request(request)).await;
        loop {
            match self.next().await.expect("服务不该断开") {
                ServerMessage::Response(response) if response.id == id => return response.outcome,
                _ => {}
            }
        }
    }

    async fn act(&mut self, op: ActOp) -> ActData {
        match self.ask(Call::Act { op, known: None }).await {
            Outcome::Done { data } => data,
            other => panic!("应当办成：{other:?}"),
        }
    }

    /// 扮成壳，把编辑选好的文件告诉服务。
    async fn grant(&mut self, token: FileToken, path: &Path, access: FileAccess) {
        let path = path.to_str().unwrap().into();
        let grant = FileGrant {
            token,
            path,
            access,
        };
        self.send(&OwnMessage::File(grant)).await;
    }

    async fn send(&mut self, message: &impl serde::Serialize) {
        let frame = encode(message).unwrap();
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
                    self.changed.push(changed.clone());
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

/// 哪一种做好了，就从这里拿掉，另写它自己的用例。第三阶段收尾时这一条应当一种也不剩。
#[tokio::test]
async fn what_is_not_made_yet_says_so_and_leaves_nothing_behind() {
    let mut client = Client::open().await;
    let to = client.path.with_extension("导出.docx");
    let [book, manuscript]: [String; 2] = [
        replies::n::<BookId>(7).to_string(),
        replies::n::<ManuscriptId>(2).to_string(),
    ];
    let not_made = ErrorKind::NotImplemented(NotImplemented::Stub);
    for (name, call) in replies::calls() {
        // 样例里的书换成真有的这一本：没有这本书就轮不到分派。
        let call = serde_json::to_string(&call).unwrap();
        let call = call
            .replace(&book, &client.book.to_string())
            .replace(&manuscript, &client.manuscript.to_string());
        let call: Call = serde_json::from_str(&call).unwrap();
        if let Call::Act {
            op: ActOp::ExportDocument(asked),
            ..
        } = &call
        {
            client.grant(asked.to, &to, FileAccess::Write).await;
        }
        match client.ask(call).await {
            Outcome::Failed { error } => assert_eq!(error.kind, not_made, "{name}"),
            other => panic!("{name}：{other:?}"),
        }
    }
    assert!(!to.exists(), "没导出成的不留文件");
    let manuscript = client.manuscript;
    let op = ReadOp::Paragraphs(ReadParagraphs {
        manuscript,
        part: Part::Body,
        skip: 0,
    });
    let after = client.ask(Call::Read { op, known: None }).await;
    assert!(matches!(after, Outcome::Read { .. }), "别的照常：{after:?}");
    // 书目会变：这本书刚刚打开过。
    let changed = client.close().await;
    let others: Vec<_> = changed
        .iter()
        .filter(|one| one.area != Area::Catalog)
        .collect();
    assert!(others.is_empty(), "{others:?}");
}

/// 恢复一本书，任务、发现、文档也都换成了备份里的，开着的窗口要去读新的。
#[tokio::test]
async fn a_restored_book_tells_every_area_it_has() {
    let mut client = Client::open().await;
    let scope = BackupScope::Book { book: client.book };
    let to = client.path.with_extension("备份.zip");
    let write = WriteBackup {
        scope,
        to: to.to_str().unwrap().into(),
        back_up_damaged: false,
    };
    client.act(ActOp::BackupWrite(write)).await;
    let (package, file) = (PackageId::random(), FileToken::random());
    client.grant(file, &to, FileAccess::Read).await;
    client
        .act(ActOp::BackupOpen(OpenBackup { package, file }))
        .await;
    let restore = RestoreBackup { package, scope };
    client.act(ActOp::BackupRestore(restore)).await;
    let book = client.book;
    let changed = client.close().await;
    std::fs::remove_file(to).unwrap();
    for area in Area::ALL.into_iter().filter(|area| area.in_book()) {
        let told = |one: &PartitionVersion| {
            one.book == Some(book) && one.area == area && one.version > DataVersion(0)
        };
        assert!(changed.iter().any(told), "没有说{area:?}变了：{changed:?}");
    }
}

/// 一个数据目录，里面一本书。不经过服务，直接恢复和合并。
struct Machine {
    path: PathBuf,
    book: BookId,
    shelf: Option<Shelf>,
}

impl Machine {
    fn new() -> Self {
        let path = ai7_tests::new_data_dir();
        let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
        let manuscript = books::create(&shelf, "渡口", &["渡口的灯还亮着。".into()]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        let shelf = Some(shelf);
        Self { path, book, shelf }
    }

    fn shelf(&self) -> &Shelf {
        self.shelf.as_ref().unwrap()
    }

    /// 改一次正文，每个分区的版本都往前走一步：备份以后又做过事，才看得出恢复回来的有没有倒退。
    fn write(&self, text: &str) {
        let (book, text) = (self.book, text.to_owned());
        self.shelf()
            .book(book)
            .run(move |write| {
                write
                    .execute("UPDATE paragraphs SET text = ?1", [&text])
                    .map_err(not_written)?;
                Area::ALL
                    .into_iter()
                    .try_for_each(|area| write.touch(book, area))
            })
            .unwrap();
        self.shelf()
            .library()
            .run(|write| {
                Area::ALL
                    .into_iter()
                    .try_for_each(|area| write.touch(None, area))
            })
            .unwrap();
    }

    fn backup(&self) -> PathBuf {
        let to = self
            .path
            .with_extension(format!("{}.zip", PackageId::random()));
        let (scope, damaged) = (Scope::Library, IfDamaged::BackUpTheRest);
        backup::write(self.shelf(), scope, &to, damaged, &mut |_| {
            ControlFlow::Continue(())
        })
        .unwrap();
        to
    }

    /// 打开这个包做一件事，用完删掉。换过整个库的，像服务那样重新打开。
    fn with(&mut self, package: &Path, act: impl FnOnce(&Shelf, &Package) -> bool) {
        let shelf = self.shelf();
        let opened = Package::open(shelf, package, PackageId::random(), &mut go).unwrap();
        let restarting = act(shelf, &opened);
        drop(opened);
        std::fs::remove_file(package).unwrap();
        if restarting {
            self.shelf = None;
            let dir = Arc::new(DataDir::lock(&self.path).unwrap());
            self.shelf = Some(Shelf::open(dir, |_| Ok(())));
        }
    }

    /// 每个分区到了第几版：这本书的，和本社的。先后照 `Area::ALL`，从来没有动过的是 0。
    fn versions(&self) -> [Vec<i64>; 2] {
        let book = self.shelf().book(self.book);
        [
            versions(&book.read().unwrap()),
            versions(&self.shelf().library().read().unwrap()),
        ]
    }

    fn text(&self) -> String {
        let book = self.shelf().book(self.book);
        let reader = book.read().unwrap();
        reader
            .query_row("SELECT text FROM paragraphs", [], |row| row.get(0))
            .unwrap()
    }
}

impl Drop for Machine {
    fn drop(&mut self) {
        self.shelf = None;
        if !std::thread::panicking() {
            std::fs::remove_dir_all(&self.path).unwrap();
        }
    }
}

fn go(_: Step) -> ControlFlow<()> {
    ControlFlow::Continue(())
}

fn versions(library: &rusqlite::Connection) -> Vec<i64> {
    let find = "SELECT coalesce(max(version), 0) FROM partition_versions WHERE area = ?1";
    let version = |area: Area| {
        let name = serde_json::to_value(area).unwrap();
        let found = library.query_row(find, [name.as_str().unwrap()], |row| row.get(0));
        found.unwrap()
    };
    Area::ALL.map(version).to_vec()
}

/// 清单照 `Area::ALL`，以后加的分区自己就在里面。
fn all_went_up(what: &str, before: &[i64], after: &[i64]) {
    for (at, area) in Area::ALL.into_iter().enumerate() {
        let (before, after) = (before[at], after[at]);
        assert!(after > before, "{what}的{area:?}：{before} 变成了 {after}");
    }
}

/// 版本没有比原来大，旧页面会以为自己的依据还是最新的，拿旧内容盖掉新的。
#[test]
fn a_whole_restore_raises_every_area() {
    let mut machine = Machine::new();
    let package = machine.backup();
    machine.write("备份以后改的。");
    let before = machine.versions();
    machine.with(&package, |shelf, package| {
        let done = package.restore(shelf, BackupScope::Library, &mut go);
        done.unwrap().restarting
    });
    let after = machine.versions();
    assert_eq!(machine.text(), "渡口的灯还亮着。");
    all_went_up("这本书", &before[0], &after[0]);
    all_went_up("本社", &before[1], &after[1]);
}

#[test]
fn restoring_one_book_raises_every_area_of_it() {
    let mut machine = Machine::new();
    let package = machine.backup();
    machine.write("备份以后改的。");
    let before = machine.versions();
    let scope = BackupScope::Book { book: machine.book };
    machine.with(&package, |shelf, package| {
        package.restore(shelf, scope, &mut go).unwrap().restarting
    });
    assert_eq!(machine.text(), "渡口的灯还亮着。");
    all_went_up("这本书", &before[0], &machine.versions()[0]);
}

#[test]
fn a_merge_raises_every_area() {
    let mut machine = Machine::new();
    let first = machine.backup();
    machine.write("那边改的。");
    let theirs = machine.backup();
    // 退回去，再把改过的那一份并进来：只有包里动过，用包里的。
    machine.with(&first, |shelf, package| {
        let done = package.restore(shelf, BackupScope::Library, &mut go);
        done.unwrap().restarting
    });
    let before = machine.versions();
    machine.with(&theirs, |shelf, package| {
        let work = BookWork {
            keep_text: books::keep_text,
            recheck: ai7_marks::recheck,
        };
        let seen = package.preview_merge(shelf, &mut go).unwrap();
        let done = package.apply_merge(shelf, &seen, &[], None, work, &mut go);
        done.unwrap().restarting
    });
    let after = machine.versions();
    assert_eq!(machine.text(), "那边改的。");
    all_went_up("这本书", &before[0], &after[0]);
    all_went_up("本社", &before[1], &after[1]);
}
