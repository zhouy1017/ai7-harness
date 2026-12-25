//! 隔着内存管道和服务说话的客户端。

use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::ServiceError,
    frame::{FrameDecoder, encode},
    handshake::{Heartbeat, Hello},
    ids::*,
    message::*,
    operation::{Operation, OperationKind, OperationStatus},
    ops::{
        ReadData, ReadOp, WriteOp,
        library::{BookSummary, ReadBooks},
        manuscript::*,
    },
};
use ai7_service::{Options, Stopped, Trial, serve};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf, duplex, split},
    task::JoinHandle,
};

/// 公开样书《呐喊》。
pub fn nahan() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../SampleBooks/luxun-nahan.docx")
}

pub fn library(dir: &Path) -> PathBuf {
    dir.join("library.sqlite")
}

pub fn book(dir: &Path, book: BookId) -> PathBuf {
    dir.join("books").join(format!("{book}.sqlite"))
}

/// 用自拟的几段文字做一本书，给服务当样书。
pub fn small_book(dir: &Path, paragraphs: &[&str]) -> PathBuf {
    let path = dir.join("自拟.docx");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    zip.start_file(
        "word/document.xml",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    let body: String = paragraphs
        .iter()
        .map(|text| format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"))
        .collect();
    write!(zip, "<w:document><w:body>{body}</w:body></w:document>").unwrap();
    zip.finish().unwrap();
    path
}

pub fn edit(
    manuscript: ManuscriptId,
    base: DataVersion,
    changes: &[(ParagraphId, u32, u32, &str)],
) -> WriteOp {
    WriteOp::CommitEdit(CommitEdit {
        manuscript,
        base,
        intent: IntentId::random(),
        changes: changes
            .iter()
            .map(|&(paragraph, start, end, text)| {
                EditChange::Text(TextChange {
                    paragraph,
                    start,
                    end,
                    text: text.into(),
                    before_anchors: false,
                })
            })
            .collect(),
    })
}

pub fn options(dir: &Path, sample_book: Option<PathBuf>) -> Options {
    let trial = Trial {
        sample_book,
        ..Trial::default()
    };
    Options {
        trial,
        ..Options::new(dir.into())
    }
}

pub struct Client {
    input: ReadHalf<DuplexStream>,
    output: WriteHalf<DuplexStream>,
    decoder: FrameDecoder,
    /// 等别的消息时先到的，留着以后取。
    waiting: Vec<ServerMessage>,
    serving: Option<JoinHandle<Result<(), Stopped>>>,
    pub epoch: ServiceEpoch,
    pub events: usize,
}

impl Client {
    pub fn connect(
        dir: &Path,
        sample_book: Option<PathBuf>,
    ) -> (Self, JoinHandle<Result<(), Stopped>>) {
        Self::connect_with(options(dir, sample_book))
    }

    fn connect_with(options: Options) -> (Self, JoinHandle<Result<(), Stopped>>) {
        let (ours, theirs) = duplex(64 * 1024);
        let (input, output) = split(theirs);
        let serving = tokio::spawn(serve(input, output, options));
        let (input, output) = split(ours);
        let client = Self {
            input,
            output,
            decoder: FrameDecoder::default(),
            waiting: Vec::new(),
            serving: None,
            epoch: ServiceEpoch::random(),
            events: 0,
        };
        (client, serving)
    }

    pub async fn open(dir: &Path, sample_book: Option<PathBuf>) -> Self {
        Self::open_with(options(dir, sample_book)).await
    }

    pub async fn open_with(options: Options) -> Self {
        let (mut client, serving) = Self::connect_with(options);
        client.serving = Some(serving);
        client.hello(PROTOCOL_VERSION).await;
        let Some(ServerMessage::Welcome(welcome)) = client.next().await else {
            panic!("应当握手成功");
        };
        client.epoch = welcome.epoch;
        client
    }

    /// 断开，等服务自己收尾。
    pub async fn close(mut self) {
        self.output.shutdown().await.unwrap();
        while self.next().await.is_some() {}
        self.serving.take().unwrap().await.unwrap().unwrap();
    }

    pub async fn hello(&mut self, protocol: u32) {
        self.send(ClientMessage::Hello(Hello {
            protocol,
            client_version: "0.9.0".into(),
            last_exit: None,
            last_work: None,
        }))
        .await;
    }

    pub async fn ping(&mut self, number: u32) {
        self.send(ClientMessage::Ping(Heartbeat { number })).await;
    }

    pub async fn cancel(&mut self, request: RequestId) {
        self.cancel_target(CancelTarget::Request(request)).await;
    }

    pub async fn cancel_target(&mut self, target: CancelTarget) {
        self.send(ClientMessage::Cancel(Cancel { target })).await;
    }

    pub async fn read(&mut self, op: ReadOp, known: Option<DataVersion>) -> Outcome {
        let id = self.request(Call::Read { op, known }, 60_000).await;
        self.response(id).await
    }

    pub async fn write(
        &mut self,
        write_id: WriteId,
        op: WriteOp,
    ) -> Result<WriteReceipt, ServiceError> {
        let id = self.send_write(write_id, op, 60_000).await;
        match self.response(id).await {
            Outcome::Written { receipt } => Ok(receipt),
            Outcome::Failed { error } => Err(error),
            other => panic!("写入不该得到 {other:?}"),
        }
    }

    pub async fn send_write(&mut self, write_id: WriteId, op: WriteOp, limit: u32) -> RequestId {
        self.request(Call::Write { op, write_id }, limit).await
    }

    pub async fn send_read(&mut self, op: ReadOp, limit: u32) -> RequestId {
        self.request(Call::Read { op, known: None }, limit).await
    }

    async fn request(&mut self, call: Call, timeout_ms: u32) -> RequestId {
        let id = RequestId::random();
        self.send(ClientMessage::Request(ServiceRequest {
            id,
            timeout_ms,
            call,
        }))
        .await;
        id
    }

    pub async fn first_book(&mut self) -> BookSummary {
        match self.read(ReadOp::Books(ReadBooks::default()), None).await {
            Outcome::Read {
                data: ReadData::Books(mut all),
                ..
            } => all.items.remove(0),
            other => panic!("应当读到书目：{other:?}"),
        }
    }

    pub async fn paragraphs(&mut self, manuscript: ManuscriptId) -> (Vec<Paragraph>, DataVersion) {
        let mut all = Vec::new();
        loop {
            let op = ReadOp::Paragraphs(ReadParagraphs {
                manuscript,
                part: Part::Body,
                skip: all.len() as u32,
            });
            let Outcome::Read {
                data: ReadData::Paragraphs(page),
                version,
            } = self.read(op, None).await
            else {
                panic!("应当读到段落");
            };
            all.extend(page.paragraphs);
            if all.len() as u32 == page.total {
                return (all, version);
            }
        }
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

    pub async fn next_pong(&mut self) -> u32 {
        self.wait_for(|message| match message {
            ServerMessage::Pong(heartbeat) => Some(heartbeat.number),
            _ => None,
        })
        .await
    }

    /// 下一条这种长操作的通知。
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

    /// 这种长操作从头到尾的通知，等到它结束。
    pub async fn whole_operation(&mut self, kind: OperationKind) -> Vec<Operation> {
        let mut all = Vec::new();
        loop {
            all.push(self.operation(kind).await);
            if matches!(all.last().unwrap().status(), OperationStatus::Ended { .. }) {
                return all;
            }
        }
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

    /// 按到达先后取下一条。服务断开时是 `None`。
    pub async fn next(&mut self) -> Option<ServerMessage> {
        if self.waiting.is_empty() {
            self.receive().await
        } else {
            Some(self.waiting.remove(0))
        }
    }

    async fn receive(&mut self) -> Option<ServerMessage> {
        let mut chunk = [0; 4096];
        loop {
            if let Some(message) = self.decoder.next_message().unwrap() {
                self.events += usize::from(matches!(message, ServerMessage::Event(_)));
                return Some(message);
            }
            let read = tokio::time::timeout(Duration::from_secs(30), self.input.read(&mut chunk))
                .await
                .expect("服务一直没有回话")
                .unwrap();
            if read == 0 {
                self.decoder.finish().unwrap();
                return None;
            }
            self.decoder.push(&chunk[..read]);
        }
    }

    async fn send(&mut self, message: ClientMessage) {
        let frame = encode(&message).unwrap();
        self.output.write_all(&frame).await.unwrap();
    }
}
