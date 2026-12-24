//! 写操作。唯一的写线程按到达先后一个一个做。

use std::{
    fs::File,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    handshake::LastExit,
    ids::{RequestId, ServiceEpoch, WriteId},
    message::{EventBody, Outcome, ServerMessage, ServiceEvent},
    ops::WriteOp,
    write::{Interruption, WriteProgress, interrupted_write},
};
use ai7_store::queue::{DataDir, Writer};
use tokio::sync::watch;

use crate::connection::{Out, Running, answer};

pub(crate) struct Setup {
    pub data_dir: Arc<DataDir>,
    pub sample_book: Option<PathBuf>,
    pub epoch: ServiceEpoch,
    pub last_exit: Option<LastExit>,
    pub opened: watch::Sender<Option<Result<(), ServiceError>>>,
    pub out: Out,
    pub running: Running,
}

/// 排着队的一次写入。
pub(crate) struct Job {
    request: RequestId,
    write_id: WriteId,
    op: WriteOp,
    claim: Claim,
}

impl Job {
    pub(crate) fn new(request: RequestId, write_id: WriteId, op: WriteOp) -> (Self, Claim) {
        let claim = Claim::default();
        let job = Self {
            request,
            write_id,
            op,
            claim: claim.clone(),
        };
        (job, claim)
    }
}

/// 一次写入由谁回话：写线程先动手就归它，超时或取消先到就归它们。只有先到的一方算数。
#[derive(Clone, Default)]
pub(crate) struct Claim(Arc<AtomicBool>);

impl Claim {
    fn take(&self) -> bool {
        !self.0.swap(true, Ordering::AcqRel)
    }

    /// 还没动手就停下，确定没有写。已经动手的停不了，由写线程照实回话。
    pub(crate) fn give_up(&self, why: Interruption) -> Option<Outcome> {
        self.take()
            .then(|| interrupted_write(WriteProgress::NotWritten, why))
    }
}

/// 开写线程。丢掉返回的队列，它做完已经排上的，记下“正常关闭”，然后结束。
pub(crate) fn start(setup: Setup) -> (mpsc::Sender<Job>, JoinHandle<()>) {
    let (jobs, queue) = mpsc::channel();
    let thread = thread::Builder::new()
        .name("writer".into())
        .spawn(move || work(setup, queue))
        .expect("系统开不出线程");
    (jobs, thread)
}

fn work(setup: Setup, queue: mpsc::Receiver<Job>) {
    let mut writer = open(&setup);
    let _ = setup
        .opened
        .send(Some(writer.as_ref().map(|_| ()).map_err(Clone::clone)));
    let mut seq = 0;
    for job in queue {
        if !job.claim.take() {
            continue;
        }
        let done = match &mut writer {
            Ok(writer) => writer.commit(job.write_id, &job.op, |write| match &job.op {
                WriteOp::CommitEdit(edit) => ai7_manuscript::edit::commit_edit(write, edit),
            }),
            Err(error) => Err(error.clone()),
        };
        setup.running.finish(job.request);
        match done {
            Ok(done) => {
                let changed = done.receipt.changed.clone();
                let receipt = done.receipt;
                answer(&setup.out, job.request, Outcome::Written { receipt });
                // 重发的写入没有新变化，不再通知。
                for one in changed.into_iter().filter(|_| done.fresh) {
                    seq += 1;
                    let _ = setup.out.send(ServerMessage::Event(ServiceEvent {
                        epoch: setup.epoch,
                        seq,
                        body: EventBody::DataChanged(one),
                    }));
                }
            }
            Err(error) => answer(&setup.out, job.request, Outcome::Failed { error }),
        }
    }
    if let Ok(writer) = &mut writer
        && let Err(error) = writer.end_run(setup.epoch)
    {
        eprintln!("没能记下正常关闭：{error}");
    }
}

fn open(setup: &Setup) -> Result<Writer, ServiceError> {
    let mut writer = setup.data_dir.open_writer()?;
    writer.begin_run(setup.epoch, setup.last_exit.as_ref())?;
    if let Some(path) = &setup.sample_book {
        import_sample(&mut writer, path)?;
    }
    Ok(writer)
}

/// 库还空着，就把样书读进来当第一本。
fn import_sample(writer: &mut Writer, path: &Path) -> Result<(), ServiceError> {
    writer.transaction(|write| {
        let (existing, _) = ai7_manuscript::books::list(write)?;
        if !existing.is_empty() {
            return Ok(());
        }
        let paragraphs = File::open(path)
            .ok()
            .and_then(|file| ai7_docx::import::plain_paragraphs(file).ok())
            .ok_or_else(|| ServiceError {
                detail: Some("sample book".into()),
                ..ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
            })?;
        let title = path.file_stem().unwrap_or_default().to_string_lossy();
        ai7_manuscript::books::create(write, &title, &paragraphs)?;
        Ok(())
    })
}
