//! 第四阶段的操作：分派接到了该去的地方；没做好的照实说没做好，不留下东西；分层的各去各的库，找不到
//! 那本书就说没有这本书，不会写到本社库里去；没选过的文件用不了。

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use ai7_manuscript::books;
use ai7_protocol::{
    PROTOCOL_VERSION,
    error::{ErrorKind, NotFound, NotImplemented},
    frame::{FrameDecoder, encode},
    handshake::Hello,
    ids::*,
    message::*,
    ops::{
        ReadOp,
        manuscript::{Part, ReadParagraphs},
    },
};
use ai7_service::{Options, Stopped, serve};
use ai7_store::{queue::DataDir, shelf::Shelf};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf, duplex, split},
    task::JoinHandle,
};

/// 协议那边的样例，每一种新操作至少各有一条。
#[path = "../../ai7-protocol/tests/contract/calls_r4.rs"]
#[allow(dead_code)]
mod calls_r4;
#[path = "../../ai7-protocol/tests/contract/replies.rs"]
#[allow(dead_code)]
mod replies;

const STUB: ErrorKind = ErrorKind::NotImplemented(NotImplemented::Stub);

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

    async fn refused(&mut self, name: &str, call: Call) -> ErrorKind {
        match self.ask(call).await {
            Outcome::Failed { error } => error.kind,
            other => panic!("{name}：{other:?}"),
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

/// 把样例里的书和稿件换成别的。
fn about(call: &Call, book: BookId, manuscript: ManuscriptId) -> Call {
    let [from_book, from_manuscript]: [String; 2] = [
        replies::n::<BookId>(7).to_string(),
        replies::n::<ManuscriptId>(2).to_string(),
    ];
    let call = serde_json::to_string(call).unwrap();
    let call = call
        .replace(&from_book, &book.to_string())
        .replace(&from_manuscript, &manuscript.to_string());
    serde_json::from_str(&call).unwrap()
}

/// 哪一种做好了，就从这里拿掉，另写它自己的用例。第四阶段收尾时这一条应当一种也不剩。
#[tokio::test]
async fn what_is_not_made_yet_says_so_and_leaves_nothing_behind() {
    let mut client = Client::open().await;
    let (from, to) = (client.path.join("收进来.txt"), client.path.join("导出"));
    std::fs::write(&from, "自拟的一行").unwrap();
    client.grant(replies::n(12), &from, FileAccess::Read).await;
    client.grant(replies::n(14), &to, FileAccess::Write).await;
    let (book, manuscript) = (client.book, client.manuscript);
    for (name, call) in calls_r4::calls() {
        let kind = client.refused(name, about(&call, book, manuscript)).await;
        assert_eq!(kind, STUB, "{name}");
    }
    assert!(!to.exists(), "没导出成的不留文件");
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

/// 说了是哪本书的，一定先去找那本书。分派漏看了这一层，书里的规则、建议就会写进本社库，别的书也看得到。
#[tokio::test]
async fn what_belongs_to_a_book_never_ends_up_in_the_house() {
    let mut client = Client::open().await;
    let manuscript = replies::n::<ManuscriptId>(2).to_string();
    let missing = ErrorKind::NotFound(NotFound::Manuscript);
    let mut both = [0, 0];
    for (name, call) in calls_r4::calls() {
        if matches!(call, Call::Act { .. }) {
            continue;
        }
        let in_book = serde_json::to_string(&call).unwrap().contains(&manuscript);
        // 样例里的稿件哪本书也没有。
        let kind = client.refused(name, call).await;
        assert_eq!(kind, if in_book { missing.clone() } else { STUB }, "{name}");
        both[usize::from(in_book)] += 1;
    }
    assert!(both.iter().all(|count| *count > 20), "{both:?}");
    client.close().await;
}

/// 页面手里只有令牌。没经系统对话框选过的、选来写却要读的，都用不了。
#[tokio::test]
async fn a_file_nobody_picked_cannot_be_used() {
    let mut client = Client::open().await;
    let to = client.path.join("导出");
    // 选来写的，不能拿去读；选来读的，不能拿去写。
    client.grant(replies::n(12), &to, FileAccess::Write).await;
    client.grant(replies::n(14), &to, FileAccess::Read).await;
    let tokens = [12, 14].map(|token| replies::n::<FileToken>(token).to_string());
    let (book, manuscript) = (client.book, client.manuscript);
    let mut asked = 0;
    for (name, call) in calls_r4::calls() {
        let text = serde_json::to_string(&call).unwrap();
        let with_file =
            matches!(call, Call::Act { .. }) && tokens.iter().any(|token| text.contains(token));
        if with_file {
            let kind = client.refused(name, about(&call, book, manuscript)).await;
            assert_eq!(kind, ErrorKind::NotFound(NotFound::File), "{name}");
            asked += 1;
        }
    }
    assert_eq!(asked, 13, "收和导出的都问到了");
    client.close().await;
}
