//! 一条连接从握手到断开。

use std::{
    collections::HashMap,
    io,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::{ErrorKind, FrameMalformed, ServiceError},
    frame::{FrameDecoder, encode},
    handshake::{Refused, Welcome},
    ids::{RequestId, ServiceEpoch},
    message::{
        Call, CancelTarget, ClientMessage, Outcome, ServerMessage, ServiceRequest, ServiceResponse,
    },
    write::Interruption,
};
use ai7_store::{
    queue::{DataDir, DataDirError},
    runs,
    shelf::Shelf,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, oneshot, watch},
};

use crate::{reads, writes};

pub struct Options {
    pub data_dir: PathBuf,
    /// 库里还没有稿件时，读进来当第一本的公开样书。只供骨架和测试用。
    pub sample_book: Option<PathBuf>,
}

/// 没有正常关闭的原因。
#[derive(Debug)]
pub enum Stopped {
    DataDir(DataDirError),
    /// 对方的协议版本不同，已经告诉它了。
    Refused,
    /// 收到了读不懂的内容，这条连接不能再用。
    Broken(ServiceError),
    Io(io::Error),
}

/// 接一条连接，直到对方断开。
pub async fn serve(
    input: impl AsyncRead + Unpin + Send + 'static,
    output: impl AsyncWrite + Unpin + Send + 'static,
    options: Options,
) -> Result<(), Stopped> {
    let data_dir = Arc::new(DataDir::lock(&options.data_dir).map_err(Stopped::DataDir)?);
    let (out, outgoing) = mpsc::unbounded_channel();
    let sending = tokio::spawn(send_all(output, outgoing));
    let ended = talk(Incoming::new(input), out, data_dir, options).await;
    // 该回的都送出去再走。对方已经不收了，这里会马上出错返回。
    let _ = sending.await;
    ended
}

async fn talk(
    mut incoming: Incoming<impl AsyncRead + Unpin>,
    out: Out,
    data_dir: Arc<DataDir>,
    options: Options,
) -> Result<(), Stopped> {
    let hello = match incoming.next().await? {
        Some(ClientMessage::Hello(hello)) => hello,
        Some(_) => return Err(out_of_order()),
        None => return Ok(()),
    };
    if let Err(error) = hello.check() {
        let _ = out.send(ServerMessage::Refused(Refused { error }));
        return Err(Stopped::Refused);
    }
    let epoch = ServiceEpoch::random();
    let _ = out.send(ServerMessage::Welcome(Welcome {
        protocol: PROTOCOL_VERSION,
        service_version: env!("CARGO_PKG_VERSION").into(),
        epoch,
    }));

    // 本社库在它自己的写线程里打开，打开多久都不耽误握手和心跳。
    let last = hello.last_exit.map(runs::LastRun::from);
    let shelf = Arc::new(Shelf::open(data_dir, move |write| {
        runs::begin(write, epoch, last.as_ref())
    }));
    let (opened, ready) = watch::channel(None);
    let running = Running::default();
    let (jobs, writing) = writes::start(writes::Setup {
        shelf: shelf.clone(),
        sample_book: options.sample_book,
        epoch,
        opened,
        out: out.clone(),
        running: running.clone(),
    });

    let ended = loop {
        match incoming.next().await {
            Ok(Some(ClientMessage::Ping(heartbeat))) => {
                let _ = out.send(ServerMessage::Pong(heartbeat));
            }
            Ok(Some(ClientMessage::Cancel(cancel))) => match cancel.target {
                CancelTarget::Request(id) => running.cancel(id),
                // 长操作还没有。
                CancelTarget::Operation(_) => {}
            },
            Ok(Some(ClientMessage::Request(ServiceRequest {
                id,
                timeout_ms,
                call,
            }))) => {
                let stop = running.watch(id, timeout_ms);
                match call {
                    Call::Read { op, known } => {
                        let (shelf, ready) = (shelf.clone(), ready.clone());
                        let (out, running) = (out.clone(), running.clone());
                        tokio::spawn(async move {
                            let outcome = reads::run(shelf, ready, op, known, stop).await;
                            running.finish(id);
                            answer(&out, id, outcome);
                        });
                    }
                    Call::Write { op, write_id } => {
                        let (job, claim) = writes::Job::new(id, write_id, op);
                        let _ = jobs.send(job);
                        let (out, running) = (out.clone(), running.clone());
                        tokio::spawn(async move {
                            let why = stop.await;
                            if let Some(outcome) = claim.give_up(why) {
                                running.finish(id);
                                answer(&out, id, outcome);
                            }
                        });
                    }
                }
            }
            Ok(Some(ClientMessage::Hello(_))) => break Err(out_of_order()),
            Ok(None) => break Ok(()),
            Err(stopped) => break Err(stopped),
        }
    };
    drop(jobs);
    tokio::task::spawn_blocking(move || writing.join())
        .await
        .expect("等写线程的任务不会出错")
        .expect("写线程出了未处理的错误");
    ended
}

pub(crate) type Out = mpsc::UnboundedSender<ServerMessage>;

pub(crate) fn answer(out: &Out, id: RequestId, outcome: Outcome) {
    // 对方已经走了就没有人要这个应答，写入的结果在回执表里。
    let _ = out.send(ServerMessage::Response(ServiceResponse { id, outcome }));
}

fn out_of_order() -> Stopped {
    Stopped::Broken(ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage).into())
}

/// 还没有回话的请求，供取消时找到它们。
#[derive(Clone, Default)]
pub(crate) struct Running(Arc<Mutex<HashMap<RequestId, oneshot::Sender<()>>>>);

impl Running {
    /// 记下一个请求。返回的等待在被取消、到时限或请求做完时结束。
    fn watch(
        &self,
        id: RequestId,
        limit_ms: u32,
    ) -> impl Future<Output = Interruption> + Send + use<> {
        let (cancel, cancelled) = oneshot::channel();
        self.0.lock().unwrap().insert(id, cancel);
        async move {
            let limit = Duration::from_millis(limit_ms.into());
            match tokio::time::timeout(limit, cancelled).await {
                Ok(Ok(())) => Interruption::Cancelled,
                // 请求先做完了：已经有人回话，用不到这个结果。
                Ok(Err(_)) => Interruption::Cancelled,
                Err(_) => Interruption::TimedOut { limit_ms },
            }
        }
    }

    fn cancel(&self, id: RequestId) {
        if let Some(cancel) = self.0.lock().unwrap().remove(&id) {
            let _ = cancel.send(());
        }
    }

    pub(crate) fn finish(&self, id: RequestId) {
        self.0.lock().unwrap().remove(&id);
    }
}

struct Incoming<R> {
    input: R,
    decoder: FrameDecoder,
    chunk: Vec<u8>,
}

impl<R: AsyncRead + Unpin> Incoming<R> {
    fn new(input: R) -> Self {
        Self {
            input,
            decoder: FrameDecoder::default(),
            chunk: vec![0; 64 * 1024],
        }
    }

    /// 下一条消息。对方正常断开时是 `None`。
    async fn next(&mut self) -> Result<Option<ClientMessage>, Stopped> {
        loop {
            if let Some(message) = self.decoder.next_message().map_err(Stopped::Broken)? {
                return Ok(Some(message));
            }
            let read = match self.input.read(&mut self.chunk).await {
                // 壳没了，Windows 上报的是管道断开。
                Err(error) if error.kind() == io::ErrorKind::BrokenPipe => 0,
                read => read.map_err(Stopped::Io)?,
            };
            if read == 0 {
                return self
                    .decoder
                    .finish()
                    .map(|()| None)
                    .map_err(Stopped::Broken);
            }
            self.decoder.push(&self.chunk[..read]);
        }
    }
}

async fn send_all(
    mut output: impl AsyncWrite + Unpin,
    mut messages: mpsc::UnboundedReceiver<ServerMessage>,
) -> io::Result<()> {
    while let Some(message) = messages.recv().await {
        let frame = encode(&message).or_else(|error| match message {
            // 应答太长就告诉对方太长，不能让它一直等。
            ServerMessage::Response(ServiceResponse { id, .. }) => {
                encode(&ServerMessage::Response(ServiceResponse {
                    id,
                    outcome: Outcome::Failed { error },
                }))
            }
            _ => Err(error),
        });
        let frame = frame.expect("应答以外的消息都很短");
        output.write_all(&frame).await?;
        output.flush().await?;
    }
    Ok(())
}
