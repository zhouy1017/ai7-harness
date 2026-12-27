//! 第三阶段的操作：分派接到了该去的地方；没做好的照实说没做好，不留下东西；恢复一本书，新的分区也说变了。

use std::{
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
use ai7_store::{queue::DataDir, shelf::Shelf};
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
        let told = |one: &PartitionVersion| one.book == Some(book) && one.area == area;
        assert!(changed.iter().any(told), "没有说{area:?}变了：{changed:?}");
    }
}
