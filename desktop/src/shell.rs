//! 看护服务，替页面和它说话。不认识窗口，所以测试里不开窗口也能用。

use std::{
    fs::{File, OpenOptions},
    io::Write,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use ai7_protocol::{
    error::{ErrorKind, FrameMalformed, ServiceError, ServiceStopped},
    frame::FrameDecoder,
    handshake::LastExit,
    message::ClientMessage,
};

pub use crate::service::{Launch, Sink};
use crate::{
    limits::Limits,
    service::{Ending, Phase, Service, not_connected},
};

pub struct Shell {
    launch: Launch,
    limits: Limits,
    /// 一次只办一个连接。
    connecting: tokio::sync::Mutex<Care>,
    current: Mutex<Option<Arc<Service>>>,
    closing: AtomicBool,
}

/// 看护到哪一步了。
#[derive(Default)]
struct Care {
    restarted: Option<Instant>,
    /// 不再启动的原因。有了它，要重开软件才会再试。
    given_up: Option<ServiceError>,
}

impl Shell {
    pub fn new(launch: Launch, limits: Limits) -> Self {
        Self {
            launch,
            limits,
            connecting: Default::default(),
            current: Mutex::new(None),
            closing: AtomicBool::new(false),
        }
    }

    /// 给页面接上服务，服务没有启动就启动它。
    ///
    /// 连上后页面先收到 `Welcome`，断了会收到空的一帧，那时再来接一次：服务刚没了会自动重启一次，
    /// 重启后不久又没了就不再启动，返回 `SERVICE_STOPPED`。页面重新载入也走这里，服务不重启。
    pub async fn connect(&self, to_page: Sink) -> Result<(), ServiceError> {
        let mut care = self.connecting.lock().await;
        if let Some(error) = &care.given_up {
            return Err(error.clone());
        }
        let current = self.current.lock().unwrap().clone();
        let mut last_exit = match current.map(|service| service.attach(to_page.clone())) {
            None => None,
            Some(Ok(())) => return Ok(()),
            Some(Err(ending)) => self.after(ending, &mut care)?,
        };
        loop {
            if self.closing.load(Ordering::Acquire) {
                return Err(not_connected());
            }
            let started = self.log_file().and_then(|log| {
                Service::start(
                    &self.launch,
                    log,
                    &self.limits,
                    last_exit.take(),
                    to_page.clone(),
                )
            });
            let service = match started {
                Ok(service) => service,
                Err(error) => {
                    self.log(&format!("服务启动不了：{:?}", error.kind()));
                    let error = ErrorKind::ServiceStopped(ServiceStopped::CannotStart);
                    return Err(give_up(&mut care, error.into()));
                }
            };
            *self.current.lock().unwrap() = Some(service.clone());
            match service.started().await {
                Phase::Ended(ending) => last_exit = self.after(ending, &mut care)?,
                Phase::Starting | Phase::Ready => return Ok(()),
            }
        }
    }

    /// 服务没了，还能不能再启动。能就返回要告诉新服务的话。
    fn after(&self, ending: Ending, care: &mut Care) -> Result<Option<LastExit>, ServiceError> {
        let last_exit = match ending {
            Ending::Refused(error) => {
                self.log("服务和壳的版本不同");
                return Err(give_up(care, error));
            }
            Ending::Gone(last_exit) => last_exit,
        };
        self.log(&format!("服务没了：{last_exit:?}"));
        let window = self.limits.restart_window;
        if care.restarted.is_some_and(|at| at.elapsed() < window) {
            self.log("重启后不久又没了，不再启动");
            let error = ErrorKind::ServiceStopped(ServiceStopped::KeepsFailing);
            return Err(give_up(care, error.into()));
        }
        care.restarted = Some(Instant::now());
        Ok(last_exit)
    }

    /// 转发页面的一帧。只有操作表里的请求和取消会转出去。
    ///
    /// 出错就确定没有转出去；转出去了的，一定会有应答，服务没了也由壳来答。
    pub fn send(&self, frame: &[u8]) -> Result<(), ServiceError> {
        let message = match only_message(frame) {
            Ok(message @ (ClientMessage::Request(_) | ClientMessage::Cancel(_))) => message,
            Ok(ClientMessage::Hello(_) | ClientMessage::Ping(_)) => {
                return Err(self.refuse(ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage)));
            }
            Err(error) => return Err(self.refuse(error.kind)),
        };
        let current = self.current.lock().unwrap().clone();
        if current.is_some_and(|service| service.forward(message)) {
            Ok(())
        } else {
            Err(not_connected())
        }
    }

    /// 请服务收尾退出。等不到就结束它。之后不再启动。
    pub async fn close(&self) {
        self.closing.store(true, Ordering::Release);
        let current = self.current.lock().unwrap().clone();
        if let Some(service) = current {
            service.stop(self.limits.close_grace).await;
        }
    }

    fn refuse(&self, kind: ErrorKind) -> ServiceError {
        self.log("拒绝了页面的一次请求：不在操作表里，或者格式不对");
        kind.into()
    }

    fn log(&self, text: &str) {
        if let Ok(mut file) = self.log_file() {
            let now = SystemTime::now().duration_since(UNIX_EPOCH);
            let _ = writeln!(file, "{} {text}", now.unwrap_or_default().as_secs());
        }
    }

    fn log_file(&self) -> std::io::Result<File> {
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.launch.log)
    }
}

fn give_up(care: &mut Care, error: ServiceError) -> ServiceError {
    care.given_up = Some(error.clone());
    error
}

fn only_message(frame: &[u8]) -> Result<ClientMessage, ServiceError> {
    let mut decoder = FrameDecoder::default();
    decoder.push(frame);
    let message = decoder.next_message()?;
    decoder.finish()?;
    message.ok_or(ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage).into())
}
