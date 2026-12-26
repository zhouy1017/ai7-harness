//! 一个服务进程，从启动到没了。

use std::{
    ffi::OsString,
    fmt::{self, Display, Formatter},
    path::PathBuf,
    process::{ExitStatus, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::{ErrorKind, ProtocolMismatch, ServiceError},
    exit,
    frame::{FrameDecoder, encode},
    handshake::{Heartbeat, Hello, LastExit, LastWork, Welcome},
    ids::RequestId,
    message::{
        Call, ClientMessage, EventBody, FileGrant, Outcome, OwnMessage, ServerMessage,
        ServiceResponse,
    },
    operation::OperationStatus,
    write::{Interruption, WriteProgress, interrupted_act, interrupted_write},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdout, Command},
    sync::{Notify, mpsc, watch},
    time::{MissedTickBehavior, interval, timeout},
};

use crate::{
    limits::Limits,
    log::{self, Entry, Log},
    pulse::{Beat, Pulse},
};

/// 把一帧交给页面。空的一帧表示这条连接断了。
pub type Sink = Arc<dyn Fn(Vec<u8>) + Send + Sync>;

/// 服务程序在哪里、怎么启动。
#[derive(Debug, Clone)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    /// 服务和壳都往这个文件里记技术情况，没有稿件文字。
    pub log: PathBuf,
}

/// 走到哪一步了。
#[derive(Debug, Clone)]
pub(crate) enum Phase {
    Starting,
    Ready,
    Ended(Ending),
}

#[derive(Debug, Clone)]
pub(crate) enum Ending {
    /// 握过手，后来退出了，或者被结束了。
    Gone(Gone),
    /// 没有握手就没了。自己退出的有退出码。
    NeverUp(Option<i32>),
    /// 两边版本不同，再启动也一样。
    Refused(ServiceError),
}

/// 一个服务进程是怎么没的，当时在做什么。
#[derive(Debug, Clone)]
pub(crate) struct Gone {
    pub exit: LastExit,
    pub work: LastWork,
    pub why: Why,
    /// 系统给的退出码或信号，原样记在日志里。
    pub status: Option<ExitStatus>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Why {
    /// 自己退出的，不论正常不正常。
    Exited,
    /// 恢复或者合并换过了库，自己收好尾，请壳再启动一次。不是出错。
    AskedToRestart,
    /// 被系统或者别的程序结束的。
    Terminated,
    /// 没有心跳，由壳结束的。
    Unresponsive,
    /// 发来的内容读不懂，或者不说话了又不退出，由壳结束的。
    Broken,
}

impl Display for Why {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Exited => "自己退出",
            Self::AskedToRestart => "换过了书库，请求重新启动",
            Self::Terminated => "被系统结束",
            Self::Unresponsive => "没有回应，被壳结束",
            Self::Broken => "通道坏了，被壳结束",
        })
    }
}

pub(crate) struct Service {
    log: Arc<Log>,
    phase: watch::Sender<Phase>,
    kill: Notify,
    link: Mutex<Link>,
}

/// 页面和服务之间的一条连接。
struct Link {
    /// 通向服务的标准输入。没有了就是不再发。
    to_service: Option<mpsc::UnboundedSender<Vec<u8>>>,
    /// 通向页面。
    to_page: Sink,
    /// 已经转出去、还没有回音的请求。
    unanswered: Vec<Unanswered>,
    /// 最后转出去的操作，或者服务说它自己在做的。
    last_op: Option<&'static str>,
    welcome: Option<Welcome>,
}

pub(crate) struct Unanswered {
    id: RequestId,
    pub op: &'static str,
    /// 做到没做到可能说不准：写入和办事。
    pub write: bool,
    /// 办事类请求断掉时回什么，按操作定。
    act: Option<ServiceError>,
    pub since: Instant,
    /// 问的那个页面还在不在。
    wanted: bool,
}

impl Service {
    /// 启动进程并发出握手。程序不在或启动不了时出错。
    pub(crate) fn start(
        launch: &Launch,
        log: Arc<Log>,
        limits: &Limits,
        last: Option<Gone>,
        to_page: Sink,
    ) -> std::io::Result<Arc<Self>> {
        let mut command = Command::new(&launch.program);
        command
            .args(&launch.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(log.open()?)
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn()?;
        let mut stdin = child.stdin.take().expect("上面接了标准输入");
        let stdout = child.stdout.take().expect("上面接了标准输出");

        let (to_service, mut frames) = mpsc::unbounded_channel::<Vec<u8>>();
        tokio::spawn(async move {
            // 写不进去就是服务没了，由读的那一边发现。发送端丢掉后，标准输入随之关上。
            while let Some(frame) = frames.recv().await {
                if stdin.write_all(&frame).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        let service = Arc::new(Self {
            log,
            phase: watch::Sender::new(Phase::Starting),
            kill: Notify::new(),
            link: Mutex::new(Link {
                to_service: Some(to_service),
                to_page,
                unanswered: Vec::new(),
                last_op: None,
                welcome: None,
            }),
        });
        let (last_exit, last_work) = last.map(|last| (last.exit, last.work)).unzip();
        service.tell(ClientMessage::Hello(Hello {
            protocol: PROTOCOL_VERSION,
            client_version: env!("CARGO_PKG_VERSION").into(),
            last_exit,
            last_work,
        }));
        tokio::spawn(service.clone().watch_over(child, stdout, limits.clone()));
        Ok(service)
    }

    /// 等到握手成功或者结束。
    pub(crate) async fn started(&self) -> Phase {
        self.phase
            .subscribe()
            .wait_for(|phase| !matches!(phase, Phase::Starting))
            .await
            .expect("发送端在自己手里")
            .clone()
    }

    pub(crate) async fn ended(&self) {
        let _ = self
            .phase
            .subscribe()
            .wait_for(|phase| matches!(phase, Phase::Ended(_)))
            .await;
    }

    /// 还连着，就改由这个页面来收。原来那个页面没了，它的请求没有人等，只留着记账。
    pub(crate) fn attach(&self, to_page: Sink) -> Result<(), Ending> {
        let mut link = self.link.lock().unwrap();
        if let Phase::Ended(ending) = &*self.phase.borrow() {
            return Err(ending.clone());
        }
        for one in &mut link.unanswered {
            one.wanted = false;
        }
        link.to_page = to_page;
        if let Some(welcome) = link.welcome.clone() {
            link.show(&ServerMessage::Welcome(welcome));
        }
        Ok(())
    }

    /// 把页面的消息转给服务。没连上时返回 `false`，确定没有转出去。
    pub(crate) fn forward(&self, message: ClientMessage) -> bool {
        let mut link = self.link.lock().unwrap();
        if !matches!(*self.phase.borrow(), Phase::Ready) {
            return false;
        }
        if let ClientMessage::Request(request) = &message {
            let op = request.call.name();
            link.last_op = Some(op);
            link.unanswered.push(Unanswered {
                id: request.id,
                op,
                write: !matches!(request.call, Call::Read { .. }),
                act: match &request.call {
                    Call::Act { op, .. } => Some(interrupted_act(op)),
                    _ => None,
                },
                since: Instant::now(),
                wanted: true,
            });
        }
        link.tell(encode(&message));
        true
    }

    /// 告诉服务编辑选了哪个文件。没连上时返回 `false`，那个令牌就没有用。
    pub(crate) fn grant(&self, grant: FileGrant) -> bool {
        let link = self.link.lock().unwrap();
        let ready = matches!(*self.phase.borrow(), Phase::Ready);
        if ready {
            link.tell(encode(&OwnMessage::File(grant)));
        }
        ready
    }

    /// 请它收尾退出，过了时限就结束它。
    pub(crate) async fn stop(&self, grace: Duration) {
        self.link.lock().unwrap().to_service = None;
        if timeout(grace, self.ended()).await.is_err() {
            self.kill.notify_one();
            self.ended().await;
        }
    }

    fn tell(&self, message: ClientMessage) {
        self.link.lock().unwrap().tell(encode(&message));
    }

    async fn watch_over(self: Arc<Self>, mut child: Child, stdout: ChildStdout, limits: Limits) {
        let why = self.relay(stdout, &limits).await;
        let left =
            matches!(why, Lost::Closed) && timeout(limits.close_grace, child.wait()).await.is_ok();
        if !left {
            let _ = child.start_kill();
        }
        let status = child.wait().await.ok();

        let mut link = self.link.lock().unwrap();
        let ending = match why {
            Lost::Refused(error) => Ending::Refused(error),
            why => {
                let silent = match why {
                    Lost::Unresponsive(silent) => Some(silent),
                    _ => None,
                };
                match &link.welcome {
                    Some(welcome) => Ending::Gone(link.gone(welcome, left, silent, status)),
                    None => {
                        let own = status.filter(|_| left);
                        Ending::NeverUp(own.and_then(|status| status.code()))
                    }
                }
            }
        };
        // 和 `forward` 用同一把锁：在这之前转出去的都会得到回话，之后的转不出去。
        self.phase.send_replace(Phase::Ended(ending));
        link.to_service = None;
        for one in std::mem::take(&mut link.unanswered) {
            self.log.write(&Entry::Unanswered(&one));
            if !one.wanted {
                continue;
            }
            let id = one.id;
            let progress = if one.write {
                WriteProgress::Unknown
            } else {
                WriteProgress::NotWritten
            };
            let outcome = match one.act {
                Some(error) => Outcome::Failed { error },
                None => interrupted_write(progress, Interruption::ServiceLost),
            };
            link.show(&ServerMessage::Response(ServiceResponse { id, outcome }));
        }
        if link.welcome.is_some() {
            (link.to_page)(Vec::new());
        }
    }

    /// 转发服务的消息，并一直问它还在不在，直到这条连接没了。
    async fn relay(&self, mut stdout: ChildStdout, limits: &Limits) -> Lost {
        let mut decoder = FrameDecoder::default();
        let mut chunk = vec![0; 64 * 1024];
        let mut beat = interval(limits.heartbeat_every);
        // 电脑睡过去再醒来，不补问睡着时漏掉的。睡着的时间怎么算，见 `Pulse`。
        beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut pulse = Pulse::starting(Instant::now());
        loop {
            tokio::select! {
                read = stdout.read(&mut chunk) => {
                    let Ok(read @ 1..) = read else {
                        return Lost::Closed;
                    };
                    decoder.push(&chunk[..read]);
                    loop {
                        match decoder.next_message() {
                            Ok(Some(ServerMessage::Pong(Heartbeat { number }))) => {
                                pulse.heard(number, Instant::now());
                            }
                            Ok(Some(message)) => {
                                if matches!(message, ServerMessage::Welcome(_)) {
                                    pulse = Pulse::new(Instant::now());
                                }
                                if let Err(lost) = self.receive(message) {
                                    return lost;
                                }
                            }
                            Ok(None) => break,
                            Err(_) => return Lost::Broken,
                        }
                    }
                }
                _ = beat.tick() => {
                    self.log.tidy(log::now());
                    match pulse.tick(Instant::now(), limits) {
                        Beat::Ask(number) => {
                            self.tell(ClientMessage::Ping(Heartbeat { number }));
                        }
                        Beat::Wait => {}
                        Beat::Lost(silent) => return Lost::Unresponsive(silent),
                    }
                }
                () = self.kill.notified() => return Lost::Killed,
            }
        }
    }

    fn receive(&self, message: ServerMessage) -> Result<(), Lost> {
        let mut link = self.link.lock().unwrap();
        match &message {
            ServerMessage::Welcome(welcome) => {
                same_protocol(welcome.protocol).map_err(Lost::Refused)?;
                link.welcome = Some(welcome.clone());
                self.phase.send_replace(Phase::Ready);
            }
            ServerMessage::Refused(refused) => return Err(Lost::Refused(refused.error.clone())),
            ServerMessage::Response(response) => {
                let Some(at) = link.unanswered.iter().position(|one| one.id == response.id) else {
                    // 没有问过，不理它。
                    return Ok(());
                };
                if !link.unanswered.remove(at).wanted {
                    return Ok(());
                }
            }
            ServerMessage::Event(event) => {
                if let EventBody::Operation(operation) = &event.body
                    && !matches!(operation.status(), OperationStatus::Ended { .. })
                {
                    link.last_op = Some(operation.kind().name());
                }
            }
            ServerMessage::Pong(_) => {}
        }
        link.show(&message);
        Ok(())
    }
}

impl Link {
    fn tell(&self, frame: Result<Vec<u8>, ServiceError>) {
        if let Some(to_service) = &self.to_service
            && let Ok(frame) = frame
        {
            let _ = to_service.send(frame);
        }
    }

    /// `left` 是它自己走的，不是壳结束的；`silent` 是多久没有心跳。
    fn gone(
        &self,
        welcome: &Welcome,
        left: bool,
        silent: Option<Duration>,
        status: Option<ExitStatus>,
    ) -> Gone {
        let code = status.and_then(|status| status.code());
        let own = code.filter(|code| exit::is_own(*code));
        let (why, code) = match (silent, left) {
            (Some(_), _) => (Why::Unresponsive, code),
            // Windows 上被结束的也有退出码，不是服务自己会给的就是它。
            (None, true) if own.is_none() => (Why::Terminated, None),
            (None, true) if own == Some(exit::RESTART) => (Why::AskedToRestart, own),
            (None, true) => (Why::Exited, own),
            // 退出码是壳结束它时给的，说明不了什么。
            (None, false) => (Why::Broken, Some(exit::CHANNEL_BROKEN)),
        };
        Gone {
            exit: LastExit {
                epoch: welcome.epoch,
                unresponsive: why == Why::Unresponsive,
                code,
            },
            work: LastWork {
                ended_at: log::now() as i64,
                last_op: self.last_op.map(Into::into),
                in_flight: self.unanswered.iter().map(|one| one.op.into()).collect(),
                silent_ms: silent.map(|silent| silent.as_millis() as u64),
            },
            why,
            status,
        }
    }

    fn show(&self, message: &ServerMessage) {
        (self.to_page)(encode(message).expect("服务发来时就没有超长"));
    }
}

/// 连接怎么没的。
enum Lost {
    /// 服务关上了输出，多半是退出了。
    Closed,
    /// 这么久没有握手，或者心跳没有回应。
    Unresponsive(Duration),
    /// 发来的内容读不懂。
    Broken,
    /// 关闭时等不到它收尾。
    Killed,
    Refused(ServiceError),
}

fn same_protocol(service: u32) -> Result<(), ServiceError> {
    let client = PROTOCOL_VERSION;
    let reason = match client.cmp(&service) {
        std::cmp::Ordering::Equal => return Ok(()),
        std::cmp::Ordering::Less => ProtocolMismatch::ClientOlder { client, service },
        std::cmp::Ordering::Greater => ProtocolMismatch::ClientNewer { client, service },
    };
    Err(ErrorKind::ProtocolMismatch(reason).into())
}

/// 说不准以外的情形：确定没有转出去。
pub(crate) fn not_connected() -> ServiceError {
    match interrupted_write(WriteProgress::NotWritten, Interruption::ServiceLost) {
        Outcome::Failed { error } => error,
        _ => unreachable!("没有写就一定是失败"),
    }
}
