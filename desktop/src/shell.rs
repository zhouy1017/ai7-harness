//! 看护服务，替页面和它说话。不认识窗口，所以测试里不开窗口也能用。

use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

use ai7_protocol::{
    error::{ErrorKind, FrameMalformed, NotFound, ServiceError, ServiceStopped, StorageFailed},
    exit,
    frame::FrameDecoder,
    ids::FileToken,
    message::{ClientMessage, FileAccess, FileGrant},
};

pub use crate::service::{Launch, Sink};
use crate::{
    limits::Limits,
    log::{Entry, Log},
    service::{Ending, Gone, Phase, Service, Why, not_connected},
};

pub struct Shell {
    launch: Launch,
    limits: Limits,
    log: Arc<Log>,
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
            log: Arc::new(Log::new(launch.log.clone())),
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
    /// 重启后不久又没了就不再启动，返回 `SERVICE_STOPPED`；是因为数据目录里的文件被别的程序占着起不来的，
    /// 返回 `STORAGE_FAILED`，请编辑关掉那个程序。它自己请求重启的不算。
    /// 页面重新载入也走这里，服务不重启。
    pub async fn connect(&self, to_page: Sink) -> Result<(), ServiceError> {
        let mut care = self.connecting.lock().await;
        if let Some(error) = &care.given_up {
            return Err(error.clone());
        }
        let current = self.current.lock().unwrap().clone();
        let mut lost = match current.map(|service| service.attach(to_page.clone())) {
            None => None,
            Some(Ok(())) => return Ok(()),
            Some(Err(ending)) => Some(ending),
        };
        loop {
            if self.closing.load(Ordering::Acquire) {
                return Err(not_connected());
            }
            let last = match lost.take() {
                None => None,
                Some(ending) => self.after(ending, &mut care)?,
            };
            let log = self.log.clone();
            let started = Service::start(&self.launch, log, &self.limits, last, to_page.clone());
            let service = match started {
                Ok(service) => service,
                Err(error) => {
                    self.log.write(&Entry::CannotStart(error.kind()));
                    let error = ErrorKind::ServiceStopped(ServiceStopped::CannotStart);
                    return Err(give_up(&mut care, error.into()));
                }
            };
            *self.current.lock().unwrap() = Some(service.clone());
            // 正好在启动的时候要关：`close` 可能没看见它，在这里收尾。
            if self.closing.load(Ordering::Acquire) {
                service.stop(self.limits.close_grace).await;
                return Err(not_connected());
            }
            match service.started().await {
                Phase::Ended(ending) => lost = Some(ending),
                Phase::Starting | Phase::Ready => return Ok(()),
            }
        }
    }

    /// 服务没了，还能不能再启动。能就返回要告诉新服务的话。
    fn after(&self, ending: Ending, care: &mut Care) -> Result<Option<Gone>, ServiceError> {
        let mut stopped = ErrorKind::ServiceStopped(ServiceStopped::KeepsFailing);
        let gone = match ending {
            Ending::Refused(error) => {
                self.log.write(&Entry::OtherVersion);
                return Err(give_up(care, error));
            }
            Ending::Gone(gone) => {
                self.log.write(&Entry::Gone(&gone));
                // 恢复、合并换过了库，是它自己收好尾、请人再启动一次的：不是出错，也不占自动重启的那一次。
                if gone.why == Why::AskedToRestart {
                    return Ok(Some(gone));
                }
                Some(gone)
            }
            Ending::NeverUp(code) => {
                self.log.write(&Entry::NeverUp(code));
                if code == Some(exit::DATA_DIR_IN_USE) {
                    stopped = ErrorKind::StorageFailed(StorageFailed::InUse);
                }
                None
            }
        };
        let window = self.limits.restart_window;
        if care.restarted.is_some_and(|at| at.elapsed() < window) {
            self.log.write(&Entry::GaveUp);
            return Err(give_up(care, stopped.into()));
        }
        care.restarted = Some(Instant::now());
        Ok(gone)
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

    /// 编辑选了这个文件：编一个令牌告诉服务，页面拿着令牌去用它。
    ///
    /// 令牌只有这个服务进程认得。服务重启过，页面会得到“找不到这个文件”，再选一次。
    pub fn grant(&self, path: &Path, access: FileAccess) -> Result<FileGrant, ServiceError> {
        // 名字里有读不出的字，帧里写不下，服务也就打不开它。
        let path = path.to_str().ok_or(ErrorKind::NotFound(NotFound::File))?;
        let grant = FileGrant {
            token: FileToken::random(),
            path: path.into(),
            access,
        };
        let current = self.current.lock().unwrap().clone();
        if current.is_some_and(|service| service.grant(grant.clone())) {
            Ok(grant)
        } else {
            Err(not_connected())
        }
    }

    /// 请服务收尾退出。等不到就结束它。之后不再启动。多叫几次和叫一次一样。
    pub async fn close(&self) {
        self.closing.store(true, Ordering::Release);
        let current = self.current.lock().unwrap().clone();
        if let Some(service) = current {
            service.stop(self.limits.close_grace).await;
        }
    }

    fn refuse(&self, kind: ErrorKind) -> ServiceError {
        self.log.write(&Entry::PageRefused);
        kind.into()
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
