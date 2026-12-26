//! 一条连接从握手到断开。

use std::{io, path::PathBuf, sync::Arc, time::Duration};

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::{ErrorKind, FrameMalformed, ServiceError},
    frame::{FrameDecoder, encode},
    handshake::{Hello, Refused, Welcome},
    ids::ServiceEpoch,
    message::{
        Call, CancelTarget, ClientMessage, Outcome, OwnMessage, ServerMessage, ServiceRequest,
        ServiceResponse, ShellMessage,
    },
};
use ai7_store::{
    queue::{DataDir, DataDirError},
    runs::{Detail, LastRun},
};
use serde::de::DeserializeOwned;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::{Notify, mpsc, oneshot, watch},
    time::{MissedTickBehavior, interval, sleep, timeout},
};

use ai7_model::vault::Vault;

use crate::{
    act::Acts,
    activity::Activity,
    books::Books,
    events::Events,
    files::Files,
    import::Imports,
    machine::Machine,
    packages::Packages,
    reads::{Reads, Ready},
    trial::Trial,
    writes::{self, Order},
};

/// 一本书多久没人用就关掉它的库。初值，待测。
const IDLE_BOOK: Duration = Duration::from_secs(10 * 60);
/// 关闭时最多等正在读的多久。它们已经被打断，等不到就不等了。
const GRACE: Duration = Duration::from_secs(2);

pub struct Options {
    pub data_dir: PathBuf,
    /// 正在做什么。出了没处理的错误时，由主程序拿去记日志。
    pub activity: Activity,
    pub idle_book: Duration,
    pub trial: Trial,
    /// 系统保险箱，整个服务就这一个。没有的话，凡是要它的操作都报用不了。
    pub vault: Option<Arc<Vault>>,
    /// 旧版默认放数据的地方，找旧库时看一眼。空的就哪里也不看。
    pub old_libraries: Vec<PathBuf>,
}

impl Options {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            activity: Activity::default(),
            idle_book: IDLE_BOOK,
            trial: Trial::default(),
            vault: None,
            old_libraries: Vec::new(),
        }
    }
}

/// 没有正常关闭的原因。
#[derive(Debug)]
pub enum Stopped {
    /// 恢复或者合并换过了库，这个进程不能再用它，要重新启动。不是出错。
    Restart,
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
    let held = Arc::downgrade(&data_dir);
    let (out, outgoing) = mpsc::unbounded_channel();
    let (finish, finished) = oneshot::channel();
    let sending = tokio::spawn(send_all(output, outgoing, finished));
    let ended = talk(Incoming::new(input), out, data_dir, options).await;
    // 该回的都送出去再走。对方已经不收了，这里会马上出错返回。
    let _ = finish.send(());
    let _ = sending.await;
    // 数据目录也放开了才算走。被打断的读可能还差一点没有收完。
    let _ = timeout(GRACE, async {
        while held.strong_count() > 0 {
            sleep(Duration::from_millis(1)).await;
        }
    })
    .await;
    ended
}

async fn talk(
    mut incoming: Incoming<impl AsyncRead + Unpin>,
    out: mpsc::UnboundedSender<ServerMessage>,
    dir: Arc<DataDir>,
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
    let activity = options.activity;
    let events = Arc::new(Events::new(epoch, out, activity.clone()));
    events.send(ServerMessage::Welcome(Welcome {
        protocol: PROTOCOL_VERSION,
        service_version: env!("CARGO_PKG_VERSION").into(),
        epoch,
    }));

    // 库在分发线程里打开，打开多久都不耽误握手和心跳。
    let (opened, ready) = watch::channel(None);
    let trial = Arc::new(options.trial);
    let (orders, dispatching) = writes::start(writes::Setup {
        dir,
        epoch,
        last: last_run(hello),
        events: events.clone(),
        ready: opened,
        trial: trial.clone(),
    });
    let closing_idle = tokio::spawn(close_idle(ready.clone(), options.idle_book));
    let (busy, mut reading) = mpsc::channel(1);
    let machine = Arc::new(Machine {
        vault: options.vault,
        old_libraries: options.old_libraries,
    });
    let files = Arc::new(Files::default());
    // 里面放什么由各自的文件定，这里只建一份空的。
    let imports = Arc::<Imports>::default();
    let packages = Arc::<Packages>::default();
    let (acting, mut acted) = mpsc::channel(1);
    let restart = Arc::new(Notify::new());
    let acts = Acts {
        ready: ready.clone(),
        events: events.clone(),
        trial: trial.clone(),
        machine: machine.clone(),
        files: files.clone(),
        imports: imports.clone(),
        packages: packages.clone(),
        restart: restart.clone(),
        busy: acting,
    };
    let reads = Reads {
        ready,
        events: events.clone(),
        trial,
        machine,
        imports,
        packages,
        busy,
    };

    let ended = loop {
        let next = tokio::select! {
            biased;
            () = restart.notified() => break Err(Stopped::Restart),
            next = incoming.next() => next,
        };
        let message = match next {
            Ok(Some(ShellMessage::Page(message))) => message,
            Ok(Some(ShellMessage::Own(OwnMessage::File(grant)))) => {
                files.grant(grant);
                continue;
            }
            Ok(None) => break Ok(()),
            Err(stopped) => break Err(stopped),
        };
        match message {
            ClientMessage::Ping(heartbeat) => {
                events.send(ServerMessage::Pong(heartbeat));
            }
            ClientMessage::Cancel(cancel) => match cancel.target {
                CancelTarget::Request(id) => activity.cancel(id),
                CancelTarget::Operation(id) => {
                    let activity = activity.clone();
                    tokio::spawn(async move { activity.cancel_own(id).await });
                }
            },
            ClientMessage::Request(ServiceRequest {
                id,
                timeout_ms,
                call,
            }) => {
                let stop = activity.begin(id, &call, timeout_ms);
                let events = events.clone();
                match call {
                    Call::Read { op, known } => {
                        let reads = reads.clone();
                        tokio::spawn(async move {
                            events.answer(id, reads.run(op, known, stop).await);
                        });
                    }
                    Call::Act { op, .. } => {
                        tokio::spawn(acts.clone().run(id, op, stop));
                    }
                    Call::Write { op, write_id } => {
                        let (job, waiting) = writes::Job::new(id, write_id, op);
                        let _ = orders.send(Order::Write(job));
                        tokio::spawn(async move {
                            if let Some(outcome) = waiting.give_up(stop).await {
                                events.answer(id, outcome);
                            }
                        });
                    }
                }
            }
            ClientMessage::Hello(_) => break Err(out_of_order()),
        }
    };
    // 这时在做什么，是断开那一刻的，不是收尾以后的。
    let detail = activity.detail();
    activity.stop_reads();
    closing_idle.abort();
    drop(reads);
    drop(acts);
    let _ = timeout(GRACE, reading.recv()).await;
    // 办到一半的事要停稳了才能关库：导入和备份还在往里写。停得慢的，壳到时会结束进程，
    // 两样都经得起中断。
    let _ = acted.recv().await;
    // 自己出错停下的、换了库要重新启动的不算正常关闭：原因由壳按退出码说明。
    let _ = orders.send(Order::Close(ended.is_ok().then_some(detail)));
    tokio::task::spawn_blocking(move || dispatching.join())
        .await
        .expect("等分发线程的任务不会出错")
        .expect("分发线程出了未处理的错误");
    ended
}

/// 上一个服务是怎么没的，照壳说的记。退出码不是服务自己给的，就是被系统结束的，壳已经分好了。
fn last_run(hello: Hello) -> Option<LastRun> {
    let mut last = LastRun::from(hello.last_exit?);
    if let Some(work) = hello.last_work {
        last.ended_at = Some(work.ended_at);
        last.detail = Detail {
            last_op: work.last_op,
            in_flight: work.in_flight,
            silent_ms: work.silent_ms,
        };
    }
    Some(last)
}

/// 隔一阵看一次，关掉久不用的书。
async fn close_idle(mut ready: Ready, idle: Duration) {
    let books: Arc<Books> = match ready.wait_for(Option::is_some).await.as_deref() {
        Ok(Some(Ok(books))) => books.clone(),
        _ => return,
    };
    let mut look = interval(idle.min(Duration::from_secs(60)));
    look.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        look.tick().await;
        let books = books.clone();
        // 关库要等它的写线程收尾。
        let _ = tokio::task::spawn_blocking(move || books.close_idle(idle)).await;
    }
}

fn out_of_order() -> Stopped {
    Stopped::Broken(ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage).into())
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
    async fn next<T: DeserializeOwned>(&mut self) -> Result<Option<T>, Stopped> {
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

/// 按先后送出去。`finished` 来了以后，把已经排上的送完就停：后台可能还有人拿着发送的那一端。
async fn send_all(
    mut output: impl AsyncWrite + Unpin,
    mut messages: mpsc::UnboundedReceiver<ServerMessage>,
    mut finished: oneshot::Receiver<()>,
) -> io::Result<()> {
    loop {
        let message = tokio::select! {
            biased;
            message = messages.recv() => match message {
                Some(message) => message,
                None => return Ok(()),
            },
            _ = &mut finished => {
                messages.close();
                continue;
            }
        };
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
}
