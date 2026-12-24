//! 一个服务进程，从启动到没了。

use std::{
    ffi::OsString,
    fs::File,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use ai7_protocol::{
    PROTOCOL_VERSION,
    error::{ErrorKind, ProtocolMismatch, ServiceError},
    frame::{FrameDecoder, encode},
    handshake::{Heartbeat, Hello, LastExit, Welcome},
    ids::RequestId,
    message::{Call, ClientMessage, Outcome, ServerMessage, ServiceResponse},
    write::{Interruption, WriteProgress, interrupted_write},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdout, Command},
    sync::{Notify, mpsc, watch},
    time::{MissedTickBehavior, interval, timeout},
};

use crate::limits::Limits;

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
    /// 退出了，或者被结束了。握手过的才说得出是哪一个。
    Gone(Option<LastExit>),
    /// 两边版本不同，再启动也一样。
    Refused(ServiceError),
}

pub(crate) struct Service {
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
    welcome: Option<Welcome>,
}

struct Unanswered {
    id: RequestId,
    write: bool,
}

impl Service {
    /// 启动进程并发出握手。程序不在或启动不了时出错。
    pub(crate) fn start(
        launch: &Launch,
        log: File,
        limits: &Limits,
        last_exit: Option<LastExit>,
        to_page: Sink,
    ) -> std::io::Result<Arc<Self>> {
        let mut command = Command::new(&launch.program);
        command
            .args(&launch.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(log)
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
            phase: watch::Sender::new(Phase::Starting),
            kill: Notify::new(),
            link: Mutex::new(Link {
                to_service: Some(to_service),
                to_page,
                unanswered: Vec::new(),
                welcome: None,
            }),
        });
        service.tell(ClientMessage::Hello(Hello {
            protocol: PROTOCOL_VERSION,
            client_version: env!("CARGO_PKG_VERSION").into(),
            last_exit,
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

    /// 还连着，就改由这个页面来收。原来那个页面没了，它的请求不再等。
    pub(crate) fn attach(&self, to_page: Sink) -> Result<(), Ending> {
        let mut link = self.link.lock().unwrap();
        if let Phase::Ended(ending) = &*self.phase.borrow() {
            return Err(ending.clone());
        }
        link.unanswered.clear();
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
            link.unanswered.push(Unanswered {
                id: request.id,
                write: matches!(request.call, Call::Write { .. }),
            });
        }
        link.tell(message);
        true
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
        self.link.lock().unwrap().tell(message);
    }

    async fn watch_over(self: Arc<Self>, mut child: Child, stdout: ChildStdout, limits: Limits) {
        let why = self.relay(stdout, &limits).await;
        if !matches!(why, Lost::Closed) || timeout(limits.close_grace, child.wait()).await.is_err()
        {
            let _ = child.start_kill();
        }
        let status = child.wait().await;

        let mut link = self.link.lock().unwrap();
        let ending = match why {
            Lost::Refused(error) => Ending::Refused(error),
            _ => Ending::Gone(link.welcome.as_ref().map(|welcome| LastExit {
                epoch: welcome.epoch,
                unresponsive: matches!(why, Lost::Unresponsive),
                code: status.ok().and_then(|status| status.code()),
            })),
        };
        // 和 `forward` 用同一把锁：在这之前转出去的都会得到回话，之后的转不出去。
        self.phase.send_replace(Phase::Ended(ending));
        link.to_service = None;
        for Unanswered { id, write } in std::mem::take(&mut link.unanswered) {
            let progress = if write {
                WriteProgress::Unknown
            } else {
                WriteProgress::NotWritten
            };
            let outcome = interrupted_write(progress, Interruption::ServiceLost);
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
        // 电脑睡过去再醒来，不补问睡着时漏掉的，否则一醒就把好好的服务结束了。
        beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let (mut asked, mut answered) = (0, 0);
        loop {
            tokio::select! {
                read = stdout.read(&mut chunk) => {
                    let Ok(read @ 1..) = read else {
                        return Lost::Closed;
                    };
                    decoder.push(&chunk[..read]);
                    loop {
                        match decoder.next_message() {
                            Ok(Some(ServerMessage::Pong(Heartbeat { number }))) => answered = number,
                            Ok(Some(message)) => {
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
                    if asked - answered >= limits.heartbeats_lost {
                        return Lost::Unresponsive;
                    }
                    asked += 1;
                    self.tell(ClientMessage::Ping(Heartbeat { number: asked }));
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
                    // 是上一个页面问的。
                    return Ok(());
                };
                link.unanswered.swap_remove(at);
            }
            ServerMessage::Pong(_) | ServerMessage::Event(_) => {}
        }
        link.show(&message);
        Ok(())
    }
}

impl Link {
    fn tell(&self, message: ClientMessage) {
        if let Some(to_service) = &self.to_service
            && let Ok(frame) = encode(&message)
        {
            let _ = to_service.send(frame);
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
    /// 心跳一直没有回应。
    Unresponsive,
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
