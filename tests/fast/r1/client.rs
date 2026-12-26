//! 隔着内存管道和服务说话：读、写、办事、长操作。

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use ai7_model::vault::Vault;
use ai7_protocol::{
    PROTOCOL_VERSION,
    error::ServiceError,
    frame::{FrameDecoder, encode},
    handshake::{Hello, LastExit},
    ids::*,
    message::*,
    operation::{Operation, OperationEnd, OperationKind, OperationStatus},
    ops::{
        ActData, ActOp, ReadData, ReadOp, WriteOp,
        import::RevisionChoice,
        library::{BookSummary, ReadBooks},
        manuscript::*,
    },
};
use ai7_service::{Options, serve};
use ai7_store::{queue::DataDir, shelf::Shelf};
use rusqlite::Connection;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf, duplex, split},
    task::JoinHandle,
};

/// 带内存保险箱的选项。系统的保险箱和旧版默认位置一个也不碰。
pub fn options(dir: &Path) -> Options {
    Options {
        vault: Some(Arc::new(Vault::with_store(ai7_tests::memory_credentials()))),
        ..Options::new(dir.into())
    }
}

/// 解一份旧库样本到新目录里。
pub fn old_library(sample: &str) -> PathBuf {
    let folder = ai7_tests::new_data_dir();
    let archive = ai7_tests::fixture("legacy").join(format!("{sample}.zip"));
    zip::ZipArchive::new(fs::File::open(archive).unwrap())
        .unwrap()
        .extract(&folder)
        .unwrap();
    folder
}

/// 一个目录里每个文件的内容。
pub fn contents(folder: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut found = Vec::new();
    let mut folders = vec![folder.to_owned()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let bytes = fs::read(&path).unwrap();
                found.push((path, bytes));
            }
        }
    }
    found.sort();
    found
}

/// 在服务开起来以前放几本自拟的书。
pub fn seed(dir: &Path, books: &[(&str, &str)]) -> Vec<BookId> {
    let held = Arc::new(DataDir::lock(dir).unwrap());
    let shelf = Shelf::open(held, |_| Ok(()));
    shelf.library().opened().unwrap();
    let made = books
        .iter()
        .map(|(title, text)| {
            let docx = dir.join(format!("{title}.docx"));
            write_docx(&docx, text);
            let read = ai7_docx::import::open(title, &fs::read(&docx).unwrap()).unwrap();
            fs::remove_file(docx).unwrap();
            let stored = read.manuscript(RevisionChoice::IntoText);
            let paragraphs: Vec<String> =
                stored.paragraphs.into_iter().map(|one| one.text).collect();
            ai7_manuscript::books::create(&shelf, title, &paragraphs).unwrap();
            let library = shelf.library().read().unwrap();
            let id: String = library
                .query_row("SELECT id FROM books WHERE title = ?1", [title], |row| {
                    row.get(0)
                })
                .unwrap();
            id.parse().unwrap()
        })
        .collect();
    shelf.close(|_| Ok(())).unwrap();
    made
}

/// 只有一段字的 Word 文件。
pub fn write_docx(path: &Path, text: &str) {
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    zip.start_file(
        "word/document.xml",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    write!(
        zip,
        "<w:document><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>"
    )
    .unwrap();
    zip.finish().unwrap();
}

/// 占着写锁，开库时要换格式的就得等着。
pub fn hold(path: &Path) -> Connection {
    let busy = Connection::open(path).unwrap();
    busy.execute_batch("BEGIN IMMEDIATE").unwrap();
    busy
}

pub struct Client {
    input: ReadHalf<DuplexStream>,
    output: WriteHalf<DuplexStream>,
    decoder: FrameDecoder,
    /// 等别的消息时先到的。
    waiting: Vec<ServerMessage>,
    serving: JoinHandle<Result<(), ai7_service::Stopped>>,
    /// 收到过的全部字节。
    pub heard: Vec<u8>,
}

impl Client {
    pub async fn open(options: Options) -> Self {
        Self::open_after(options, None).await
    }

    /// 扮成壳，说一声上一个服务是怎么没的。
    pub async fn open_after(options: Options, last_exit: Option<LastExit>) -> Self {
        let (ours, theirs) = duplex(64 * 1024);
        let (input, output) = split(theirs);
        let serving = tokio::spawn(serve(input, output, options));
        let (input, output) = split(ours);
        let mut client = Self {
            input,
            output,
            decoder: FrameDecoder::default(),
            waiting: Vec::new(),
            serving,
            heard: Vec::new(),
        };
        client
            .send(ClientMessage::Hello(Hello {
                protocol: PROTOCOL_VERSION,
                client_version: "0.9.0".into(),
                last_exit,
                last_work: None,
            }))
            .await;
        client
            .wait_for(|message| matches!(message, ServerMessage::Welcome(_)).then_some(()))
            .await;
        client
    }

    /// 断开，等服务收尾。返回收尾时还收到的通知和回话。
    pub async fn close(mut self) -> Vec<ServerMessage> {
        self.output.shutdown().await.unwrap();
        let mut rest = std::mem::take(&mut self.waiting);
        while let Some(message) = self.receive().await {
            rest.push(message);
        }
        self.serving.await.unwrap().unwrap();
        rest
    }

    /// 扮成壳：编辑选好了一个文件。
    pub async fn choose(&mut self, file: FileGrant) {
        let message = ShellMessage::Own(OwnMessage::File(file));
        let frame = encode(&message).unwrap();
        self.output.write_all(&frame).await.unwrap();
    }

    async fn send(&mut self, message: ClientMessage) {
        let frame = encode(&message).unwrap();
        self.output.write_all(&frame).await.unwrap();
    }

    pub async fn call(&mut self, call: Call) -> RequestId {
        let id = RequestId::random();
        self.send(ClientMessage::Request(ServiceRequest {
            id,
            timeout_ms: 60_000,
            call,
        }))
        .await;
        id
    }

    pub async fn cancel(&mut self, target: CancelTarget) {
        self.send(ClientMessage::Cancel(Cancel { target })).await;
    }

    pub async fn response(&mut self, id: RequestId) -> Outcome {
        self.wait_for(|message| match message {
            ServerMessage::Response(response) if response.id == id => {
                Some(response.outcome.clone())
            }
            _ => None,
        })
        .await
    }

    pub async fn send_read(&mut self, op: ReadOp) -> RequestId {
        self.call(Call::Read { op, known: None }).await
    }

    pub async fn read(&mut self, op: ReadOp) -> Result<ReadData, ServiceError> {
        self.read_at(op).await.map(|(data, _)| data)
    }

    /// 连同读到的是哪一版。
    pub async fn read_at(&mut self, op: ReadOp) -> Result<(ReadData, DataVersion), ServiceError> {
        let id = self.send_read(op).await;
        match self.response(id).await {
            Outcome::Read { data, version } => Ok((data, version)),
            Outcome::Failed { error } => Err(error),
            other => panic!("读不该得到 {other:?}"),
        }
    }

    pub async fn write(
        &mut self,
        write_id: WriteId,
        op: WriteOp,
    ) -> Result<WriteReceipt, ServiceError> {
        let id = self.call(Call::Write { op, write_id }).await;
        match self.response(id).await {
            Outcome::Written { receipt } => Ok(receipt),
            Outcome::Failed { error } => Err(error),
            other => panic!("写不该得到 {other:?}"),
        }
    }

    pub async fn send_act(&mut self, op: ActOp) -> RequestId {
        self.call(Call::Act { op, known: None }).await
    }

    pub async fn done(&mut self, id: RequestId) -> Result<ActData, ServiceError> {
        match self.response(id).await {
            Outcome::Done { data } => Ok(data),
            Outcome::Failed { error } => Err(error),
            other => panic!("办事不该得到 {other:?}"),
        }
    }

    pub async fn act(&mut self, op: ActOp) -> Result<ActData, ServiceError> {
        let id = self.send_act(op).await;
        self.done(id).await
    }

    pub async fn operation(&mut self, kind: OperationKind) -> Operation {
        self.wait_for(|message| match message {
            ServerMessage::Event(ServiceEvent {
                body: EventBody::Operation(operation),
                ..
            }) if operation.kind() == kind => Some(operation.clone()),
            _ => None,
        })
        .await
    }

    /// 从现在起到结束的通知：进度只增不减，终态只有一个。返回终态。
    pub async fn ended(&mut self, kind: OperationKind) -> OperationEnd {
        let mut last = 0;
        loop {
            let operation = self.operation(kind).await;
            assert!(operation.progress().done >= last, "进度倒退了");
            last = operation.progress().done;
            if let OperationStatus::Ended { end } = operation.status() {
                let again = self.waiting.iter().any(|message| {
                    matches!(message, ServerMessage::Event(ServiceEvent {
                        body: EventBody::Operation(other), ..
                    }) if other.id() == operation.id())
                });
                assert!(!again, "结束以后又有通知");
                return end.clone();
            }
        }
    }

    /// 第一部叫这个名字的稿件，和它的头一页。
    pub async fn open_book(&mut self, title: &str) -> (BookSummary, ParagraphPage, DataVersion) {
        let Ok(ReadData::Books(all)) = self.read(ReadOp::Books(ReadBooks::default())).await else {
            panic!("应当读到稿件");
        };
        let manuscript = all
            .items
            .into_iter()
            .find(|one| one.info.title.contains(title))
            .unwrap();
        let op = ReadOp::Paragraphs(ReadParagraphs {
            manuscript: manuscript.manuscript,
            part: Part::Body,
            skip: 0,
        });
        let id = self.send_read(op).await;
        let Outcome::Read {
            data: ReadData::Paragraphs(page),
            version,
        } = self.response(id).await
        else {
            panic!("应当读到段落");
        };
        (manuscript, page, version)
    }

    /// 在这部稿件第一段开头插一个字。
    pub async fn edit(&mut self, title: &str, text: &str) {
        let (manuscript, page, version) = self.open_book(title).await;
        let op = WriteOp::CommitEdit(CommitEdit {
            manuscript: manuscript.manuscript,
            base: version,
            intent: IntentId::random(),
            changes: vec![EditChange::Text(TextChange {
                paragraph: page.paragraphs[0].id,
                start: 0,
                end: 0,
                text: text.into(),
                before_anchors: false,
            })],
        });
        self.write(WriteId::random(), op).await.unwrap();
    }

    async fn wait_for<T>(&mut self, pick: impl Fn(&ServerMessage) -> Option<T>) -> T {
        if let Some(at) = self.waiting.iter().position(|one| pick(one).is_some()) {
            return pick(&self.waiting.remove(at)).unwrap();
        }
        loop {
            let message = self.receive().await.expect("服务不该断开");
            if let Some(found) = pick(&message) {
                return found;
            }
            self.waiting.push(message);
        }
    }

    async fn receive(&mut self) -> Option<ServerMessage> {
        let mut chunk = [0; 4096];
        loop {
            if let Some(message) = self.decoder.next_message().unwrap() {
                return Some(message);
            }
            let read = tokio::time::timeout(Duration::from_secs(120), self.input.read(&mut chunk))
                .await
                .expect("服务一直没有回话")
                .unwrap();
            if read == 0 {
                return None;
            }
            self.heard.extend_from_slice(&chunk[..read]);
            self.decoder.push(&chunk[..read]);
        }
    }
}
