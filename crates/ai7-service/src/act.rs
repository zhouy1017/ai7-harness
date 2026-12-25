//! 办事：系统保险箱、备份包、导入旧库。
//!
//! 保险箱的动作很短，当场办。长的各开一条线程，不挡读写，用“操作”报进度，做完才回话。
//! 取消请求和取消操作都叫得停；关闭时照样叫停，停稳了才关库。

use std::{
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use ai7_model::{http::Secret, vault::VaultError};
use ai7_protocol::{
    error::{Cancelled, ErrorKind, NotImplemented, ServiceError},
    ids::{FileToken, RequestId},
    message::{FileAccess, Outcome},
    operation::{OperationKind, Progress},
    ops::{ActData, ActOp, credential::SetCredential},
};
use tokio::sync::{mpsc, oneshot};

use crate::{
    activity::{Stop, Stopper},
    backup,
    books::Books,
    events::{Events, Running},
    files::Files,
    legacy,
    machine::{Machine, vault_failed},
    reads::{Ready, opened},
    trial::Trial,
};

#[derive(Clone)]
pub(crate) struct Acts {
    pub ready: Ready,
    pub events: Arc<Events>,
    pub trial: Arc<Trial>,
    pub machine: Arc<Machine>,
    pub files: Arc<Files>,
    /// 没有别的用处，只为关闭时知道事情办完了没有。
    pub busy: mpsc::Sender<()>,
}

/// 一个长操作干活时手里的东西。
pub(crate) struct Job {
    pub books: Arc<Books>,
    pub events: Arc<Events>,
    pub trial: Arc<Trial>,
    stopped: Arc<AtomicBool>,
    running: Running,
    told: Option<Progress>,
    /// 说不出总数的活动过几下，和上一下是什么时候。
    beats: u32,
    beat: Instant,
}

/// 说不出做到百分之几的长活，隔这么久让进度动一下。要求是至少每秒一次。
const BEAT: Duration = Duration::from_millis(250);

impl Job {
    /// 走到了一步：磨蹭（只在测试里），看有没有叫停。
    pub(crate) fn stopped(&self) -> bool {
        self.trial.step();
        self.stopped.load(Ordering::Acquire)
    }

    /// 长活中间反复问的“还要不要做”。问得很勤，隔一阵才动一下进度。
    pub(crate) fn alive(&mut self) -> bool {
        if self.beat.elapsed() >= BEAT {
            self.beat();
        }
        !self.stopped.load(Ordering::Acquire)
    }

    /// 总数说不出来时的进度：只增不减，动了就是还在做。
    pub(crate) fn beat(&mut self) {
        self.beat = Instant::now();
        self.beats += 1;
        self.progress(self.beats, None);
    }

    /// 报进度。和上次一样的不再报。
    pub(crate) fn progress(&mut self, done: u32, total: Option<u32>) {
        let now = Progress { done, total };
        if self.told != Some(now) {
            self.told = Some(now);
            self.running.progress(done, total);
        }
    }
}

impl Acts {
    pub(crate) async fn run(self, id: RequestId, op: ActOp, stop: Stop) {
        let done = match op {
            ActOp::CredentialWrite(SetCredential { account, secret }) => {
                let (account, secret) = (account.to_string(), Secret::new(secret.0));
                let done = match self.machine.vault() {
                    Ok(vault) => change(vault.write(&account, secret), stop).await,
                    Err(error) => Err(error),
                };
                done.map(|()| ActData::CredentialWrite)
            }
            ActOp::CredentialReplace(SetCredential { account, secret }) => {
                let (account, secret) = (account.to_string(), Secret::new(secret.0));
                let done = match self.machine.vault() {
                    Ok(vault) => change(vault.replace(&account, secret), stop).await,
                    Err(error) => Err(error),
                };
                done.map(|()| ActData::CredentialReplace)
            }
            ActOp::CredentialDelete(asked) => {
                let account = asked.account.to_string();
                let done = match self.machine.vault() {
                    Ok(vault) => change(vault.delete(&account), stop).await,
                    Err(error) => Err(error),
                };
                done.map(|()| ActData::CredentialDelete)
            }
            ActOp::BackupWrite(request) => {
                let kind = OperationKind::BackupWrite;
                let work = move |job: &mut Job| backup::write(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            ActOp::BackupVerify(request) => {
                let kind = OperationKind::BackupVerify;
                let work = move |job: &mut Job| backup::verify(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            ActOp::LegacyPreview(request) => {
                let kind = OperationKind::LegacyPreview;
                let work = move |job: &mut Job| legacy::preview(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            ActOp::LegacyImport(request) => {
                let kind = OperationKind::LegacyImport;
                let work = move |job: &mut Job| legacy::import(job, &request);
                return self.long(id, stop, kind, work).await;
            }
            // 令牌先认一遍：选文件这一段路，不等功能做好就能走通。
            ActOp::ImportOpen(request) => self.not_ready(request.file, FileAccess::Read),
            ActOp::ExportWord(request) => self.not_ready(request.to, FileAccess::Write),
            ActOp::BackupOpen(request) => self.not_ready(request.file, FileAccess::Read),
            ActOp::CreateBook(_)
            | ActOp::ImportAdjust(_)
            | ActOp::ImportConfirm(_)
            | ActOp::ImportClose(_)
            | ActOp::BackupRestore(_)
            | ActOp::BackupClose(_)
            | ActOp::MergeOpen(_)
            | ActOp::MergeApply(_) => Err(not_implemented()),
        };
        self.answer(id, done);
    }

    fn not_ready(&self, file: FileToken, access: FileAccess) -> Result<ActData, ServiceError> {
        self.files.with(file, access, |_| Err(not_implemented()))
    }

    async fn long(
        self,
        id: RequestId,
        mut stop: Stop,
        kind: OperationKind,
        work: impl FnOnce(&mut Job) -> Result<ActData, ServiceError> + Send + 'static,
    ) {
        let books = tokio::select! {
            biased;
            _ = stop.cancelled() => return self.answer(id, Err(cancelled())),
            books = opened(self.ready.clone()) => books,
        };
        let books = match books {
            Ok(books) => books,
            Err(error) => return self.answer(id, Err(error)),
        };

        let stopped = Arc::new(AtomicBool::new(false));
        let stopper = Some(Stopper::Flag(stopped.clone()));
        let mut job = Job {
            books,
            events: self.events.clone(),
            trial: self.trial.clone(),
            stopped,
            running: Running::start(self.events.clone(), kind, stopper),
            told: None,
            beats: 0,
            beat: Instant::now(),
        };
        let operation = job.running.id();
        let (tell, mut told) = oneshot::channel();
        let busy = self.busy.clone();
        thread::Builder::new()
            .name("act".into())
            .spawn(move || {
                let _busy = busy;
                let done = work(&mut job);
                job.running.end(done.clone().map(Some));
                let _ = tell.send(done);
            })
            .expect("系统开不出线程");

        let done = tokio::select! {
            done = &mut told => done,
            _ = stop.cancelled() => {
                self.events.activity.cancel_own(operation).await;
                told.await
            }
        };
        self.answer(id, done.expect("办事的线程出了未处理的错误"));
    }

    fn answer(&self, id: RequestId, done: Result<ActData, ServiceError>) {
        let outcome = match done {
            Ok(data) => Outcome::Done { data },
            Err(error) => Outcome::Failed { error },
        };
        self.events.answer(id, outcome);
    }
}

/// 改保险箱。交出去以前取消的，确定没有改；交出去以后取消的，说不准。
async fn change(
    action: impl Future<Output = Result<(), VaultError>>,
    mut stop: Stop,
) -> Result<(), ServiceError> {
    let sent = AtomicBool::new(false);
    tokio::select! {
        biased;
        _ = stop.cancelled() => Err(if sent.load(Ordering::Acquire) {
            vault_failed(VaultError::Unconfirmed)
        } else {
            cancelled()
        }),
        done = async {
            sent.store(true, Ordering::Release);
            action.await
        } => done.map_err(vault_failed),
    }
}

/// 还没有做的操作，当场就答，不等库打开。
pub(crate) fn not_implemented() -> ServiceError {
    ErrorKind::NotImplemented(NotImplemented::Stub).into()
}

fn cancelled() -> ServiceError {
    ErrorKind::Cancelled(Cancelled::NothingWritten).into()
}
