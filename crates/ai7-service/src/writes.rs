//! 写操作。分发线程按到达先后交给各个库的写线程，同一个库里先到先做。

use std::{
    collections::HashMap,
    fs::File,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, ManuscriptId, RequestId, ServiceEpoch, WriteId},
    message::{EventBody, Outcome, PartitionVersion, ServerMessage, ServiceEvent},
    ops::WriteOp,
    write::{Interruption, WriteProgress, interrupted_write},
};
use ai7_store::{
    queue::{Committed, Request},
    runs,
    shelf::Shelf,
};
use tokio::sync::watch;

use crate::connection::{Out, Running, answer};

pub(crate) struct Setup {
    pub shelf: Arc<Shelf>,
    pub sample_book: Option<PathBuf>,
    pub epoch: ServiceEpoch,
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

/// 开分发线程。丢掉返回的队列，它等已经排上的都做完，记下“正常关闭”，然后结束。
pub(crate) fn start(setup: Setup) -> (mpsc::Sender<Job>, JoinHandle<()>) {
    let (jobs, queue) = mpsc::channel();
    let thread = thread::Builder::new()
        .name("dispatch".into())
        .spawn(move || work(setup, queue))
        .expect("系统开不出线程");
    (jobs, thread)
}

fn work(setup: Setup, queue: mpsc::Receiver<Job>) {
    let Setup {
        shelf,
        sample_book,
        epoch,
        opened,
        out,
        running,
    } = setup;
    let ready = shelf.library().opened().and_then(|()| match &sample_book {
        Some(path) => import_sample(&shelf, path),
        None => Ok(()),
    });
    let _ = opened.send(Some(ready.clone()));
    let announcer = Arc::new(Announcer {
        epoch,
        out,
        running,
        seq: Mutex::new(0),
    });
    // 稿件不换书，查到过的不用再查。
    let mut homes = HashMap::new();
    for job in queue {
        let home = ready
            .clone()
            .and_then(|()| home_of(&shelf, &mut homes, &job.op));
        match home {
            Ok(book) => submit(&shelf, book, job, announcer.clone()),
            Err(error) if job.claim.take() => announcer.answer(job.request, Err(error)),
            Err(_) => {}
        }
    }
    let closed = shelf.close(move |write| runs::end(write, epoch, &runs::Detail::default()));
    if let (Ok(()), Err(error)) = (ready, closed) {
        eprintln!("没能记下正常关闭：{error}");
    }
}

/// 这次写入归哪本书的库。
fn home_of(
    shelf: &Shelf,
    homes: &mut HashMap<ManuscriptId, BookId>,
    op: &WriteOp,
) -> Result<BookId, ServiceError> {
    let WriteOp::CommitEdit(edit) = op;
    if let Some(book) = homes.get(&edit.manuscript) {
        return Ok(*book);
    }
    let book = ai7_manuscript::books::find(&*shelf.library().read()?, edit.manuscript)?;
    homes.insert(edit.manuscript, book);
    Ok(book)
}

fn submit(shelf: &Shelf, book: BookId, job: Job, announcer: Arc<Announcer>) {
    let Job {
        request,
        write_id,
        op,
        claim,
    } = job;
    shelf.book(book).write(Request {
        write_id,
        op: &op.clone(),
        claim: Box::new(move || claim.take()),
        change: Box::new(move |write| match &op {
            WriteOp::CommitEdit(edit) => ai7_manuscript::edit::commit_edit(write, edit),
        }),
        done: Box::new(move |done| announcer.answer(request, done)),
    });
}

/// 把写入的结果告诉对方：先回话，再通知哪些数据变了。几个库的写线程共用。
struct Announcer {
    epoch: ServiceEpoch,
    out: Out,
    running: Running,
    seq: Mutex<u64>,
}

impl Announcer {
    fn answer(&self, request: RequestId, done: Result<Committed, ServiceError>) {
        self.running.finish(request);
        let (outcome, changed) = match done {
            Ok(done) => {
                let receipt = done.receipt.expect("带写号的都有回执");
                // 重发的写入没有新变化，不再通知。
                let changed = done.fresh.then(|| receipt.changed.clone());
                (Outcome::Written { receipt }, changed.unwrap_or_default())
            }
            Err(error) => (Outcome::Failed { error }, Vec::new()),
        };
        answer(&self.out, request, outcome);
        self.announce(changed);
    }

    fn announce(&self, changed: Vec<PartitionVersion>) {
        // 拿着序号送完才放手，不然别的库的通知会插到前面。
        let mut seq = self.seq.lock().unwrap();
        for one in changed {
            *seq += 1;
            let _ = self.out.send(ServerMessage::Event(ServiceEvent {
                epoch: self.epoch,
                seq: *seq,
                body: EventBody::DataChanged(one),
            }));
        }
    }
}

/// 一本书也没有，就把样书读进来当第一本。
fn import_sample(shelf: &Shelf, path: &Path) -> Result<(), ServiceError> {
    let (existing, _) = ai7_manuscript::books::list(&mut *shelf.library().read()?)?;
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
    ai7_manuscript::books::create(shelf, &title, &paragraphs)?;
    Ok(())
}
