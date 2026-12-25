//! 写操作。分发线程按到达先后交给各个库的写线程，同一个库里先到先做。

use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
};

use ai7_manuscript::edit::{self, Edited};
use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, ManuscriptId, RequestId, ServiceEpoch, WriteId},
    message::Outcome,
    ops::WriteOp,
    write::{Interruption, WriteProgress, interrupted_write},
};
use ai7_store::{
    queue::{DataDir, Request, Write},
    runs::{self, Detail, LastRun},
};
use tokio::sync::{oneshot, watch};

use crate::{
    act::not_implemented,
    activity::{AGAIN, Stop},
    books::Books,
    events::Events,
    log::{self, Entry},
    startup::{self, Opened},
    trial::Trial,
};

pub(crate) struct Setup {
    pub dir: Arc<DataDir>,
    pub epoch: ServiceEpoch,
    pub last: Option<LastRun>,
    pub events: Arc<Events>,
    pub ready: watch::Sender<Option<Result<Arc<Books>, ServiceError>>>,
    pub trial: Arc<Trial>,
}

pub(crate) enum Order {
    Write(Job),
    /// 做完已经排上的，关掉各个库。给了 `Detail` 就记下“正常关闭”。
    Close(Option<Detail>),
}

/// 排着队的一次写入。
pub(crate) struct Job {
    request: RequestId,
    write_id: WriteId,
    op: WriteOp,
    claim: Claim,
    /// 交给写线程时说一声，时限从这时算起。
    queued: oneshot::Sender<()>,
}

impl Job {
    pub(crate) fn new(request: RequestId, write_id: WriteId, op: WriteOp) -> (Self, Waiting) {
        let claim = Claim::default();
        let (queued, on_queue) = oneshot::channel();
        let waiting = Waiting {
            claim: claim.clone(),
            on_queue,
        };
        let job = Self {
            request,
            write_id,
            op,
            claim,
            queued,
        };
        (job, waiting)
    }
}

/// 一次写入由谁回话：写线程先动手就归它，超时或取消先到就归它们。只有先到的一方算数。
#[derive(Clone, Default)]
struct Claim(Arc<AtomicBool>);

impl Claim {
    fn take(&self) -> bool {
        !self.0.swap(true, Ordering::AcqRel)
    }
}

/// 等着轮到的一次写入，等的时候可以停下。
pub(crate) struct Waiting {
    claim: Claim,
    on_queue: oneshot::Receiver<()>,
}

impl Waiting {
    /// 等到被取消或者超时。还没动手就停下，确定没有写；已经动手的停不了，由写线程照实回话。
    ///
    /// 等库打开的时间不算进时限：升级可能要几分钟，那时另有进度。
    pub(crate) async fn give_up(self, mut stop: Stop) -> Option<Outcome> {
        let why = tokio::select! {
            why = stop.cancelled() => why,
            _ = self.on_queue => stop.or_late().await,
        };
        self.claim.take().then(|| not_written(why))
    }
}

fn not_written(why: Interruption) -> Outcome {
    interrupted_write(WriteProgress::NotWritten, why)
}

/// 开分发线程。叫它关闭以后，它把已经排上的都做完再结束。
pub(crate) fn start(setup: Setup) -> (mpsc::Sender<Order>, JoinHandle<()>) {
    let (orders, queue) = mpsc::channel();
    let thread = thread::Builder::new()
        .name("dispatch".into())
        .spawn(move || work(setup, &queue))
        .expect("系统开不出线程");
    (orders, thread)
}

fn work(setup: Setup, queue: &mpsc::Receiver<Order>) {
    let Setup {
        dir,
        epoch,
        last,
        events,
        ready,
        trial,
    } = setup;
    let Opened { books, to_check } = match startup::open(dir, epoch, last, &events) {
        Ok(opened) => opened,
        Err(error) => {
            let _ = ready.send(Some(Err(error.clone())));
            while let Ok(Order::Write(job)) = queue.recv() {
                refuse(&job, &events, &error);
            }
            return;
        }
    };
    log::write(&Entry::Started(epoch));
    let usable = trial.import(&books.shelf);
    let _ = ready.send(Some(usable.clone().map(|()| books.clone())));
    let checking = to_check.map(|left| {
        let (books, events) = (books.clone(), events.clone());
        thread::Builder::new()
            .name("check".into())
            .spawn(move || startup::check(&books, &events, left))
            .expect("系统开不出线程")
    });

    // 稿件不换书，查到过的不用再查。
    let mut homes = HashMap::new();
    let close = loop {
        let job = match queue.recv() {
            Ok(Order::Write(job)) => job,
            Ok(Order::Close(detail)) => break detail,
            Err(_) => break None,
        };
        let home = usable
            .clone()
            .and_then(|()| home_of(&books, &mut homes, &job.op));
        match home {
            Ok(book) => submit(&books, book, job, &events, &trial),
            Err(error) => refuse(&job, &events, &error),
        }
    };
    if let Some(checking) = checking {
        while !checking.is_finished() {
            events.activity.stop_own(None);
            thread::sleep(AGAIN);
        }
        checking.join().expect("核对线程出了未处理的错误");
    }
    let closed = books.close(move |write| match &close {
        Some(detail) => runs::end(write, epoch, detail),
        None => Ok(()),
    });
    if let Err(error) = closed {
        log::write(&Entry::NotRecorded(&error));
    }
}

/// 这次写入归哪本书的库。
fn home_of(
    books: &Books,
    homes: &mut HashMap<ManuscriptId, BookId>,
    op: &WriteOp,
) -> Result<BookId, ServiceError> {
    // 只写下做好了的。书目和人物那几种写的是本社库，做的时候这里要分两种去处。
    let WriteOp::CommitEdit(edit) = op else {
        return Err(not_implemented());
    };
    if let Some(book) = homes.get(&edit.manuscript) {
        return Ok(*book);
    }
    let book = ai7_manuscript::books::find(&*books.shelf.library().read()?, edit.manuscript)?;
    homes.insert(edit.manuscript, book);
    Ok(book)
}

/// 改完稿件，在同一次写入里让标记跟着走，再把两样一起记进操作日志。
///
/// 凡是动了正文的写操作，最后都走这里：正文、标记和日志要么都写下，要么都不写。
fn with_marks(write: &mut Write<'_>, edited: &Edited) -> Result<(), ServiceError> {
    let moved = ai7_marks::follow(write, edited)?;
    edit::log(write, edited, &moved)
}

fn refuse(job: &Job, events: &Events, error: &ServiceError) {
    if job.claim.take() {
        events.answer_write(job.request, Err(error.clone()));
    }
}

fn submit(books: &Arc<Books>, book: BookId, job: Job, events: &Arc<Events>, trial: &Arc<Trial>) {
    let (events, trial) = (events.clone(), trial.clone());
    books.with(book, move |using| {
        let using = match using {
            Ok(using) => using,
            Err(error) => return refuse(&job, &events, &error),
        };
        using.visit();
        let Job {
            request,
            write_id,
            op,
            claim,
            queued,
        } = job;
        let _ = queued.send(());
        using.store().write(Request {
            write_id,
            op: &op.clone(),
            claim: Box::new(move || claim.take()),
            change: Box::new(move |write| match &op {
                WriteOp::CommitEdit(edit) => {
                    trial.before_edit(edit);
                    let edited = edit::commit_edit(write, edit)?;
                    with_marks(write, &edited)
                }
                _ => Err(not_implemented()),
            }),
            done: Box::new(move |done| {
                events.answer_write(request, done);
                // 写稳了才算用完。
                drop(using);
            }),
        });
    });
}
