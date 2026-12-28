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

use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, ManuscriptId, RequestId, ServiceEpoch, WriteId},
    message::Outcome,
    ops::{WriteOp, layers::LayerOf},
    write::{Interruption, WriteProgress, interrupted_write},
};
use ai7_store::{
    queue::{DataDir, Request, Store, Write},
    runs::{self, Detail, LastRun},
};
use tokio::sync::{oneshot, watch};

use crate::{
    activity::{AGAIN, Stop},
    books::{Books, Using},
    events::Events,
    library,
    log::{self, Entry},
    manuscript, marks,
    r3::{asides, documents, review, rules, settings, tasks},
    r4,
    startup::{self, Opened},
    trial::Trial,
    versions,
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
    let imported = match books.usable() {
        Ok(()) => trial.import(&books.shelf),
        // 总库坏了，什么也不放进去，照样交出去：恢复要用它。
        Err(_) => Ok(()),
    };
    let _ = ready.send(Some(imported.clone().map(|()| books.clone())));
    let usable = imported.and_then(|()| books.usable());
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
            Ok(Home::Library) => {
                let library = books.shelf.library();
                put(library, None, job, events.clone(), trial.clone());
            }
            Ok(Home::Book(book)) => submit(&books, book, job, &events, &trial),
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

/// 写到哪个库。
enum Home {
    /// 本社库：书目、人物、设置、审阅方案。
    Library,
    Book(BookId),
}

/// 这次写入归哪个库。
fn home_of(
    books: &Books,
    homes: &mut HashMap<ManuscriptId, BookId>,
    op: &WriteOp,
) -> Result<Home, ServiceError> {
    let manuscript = match op {
        WriteOp::ChangeBook(_)
        | WriteOp::RenamePerson(_)
        | WriteOp::ShelveBook(_)
        | WriteOp::ChooseScheme(_)
        | WriteOp::ChangeSettings(_)
        | WriteOp::SkipKind(_)
        | WriteOp::SaveEvaluation(_)
        | WriteOp::ChangeEvaluation(_)
        | WriteOp::SaveOutcomes(_)
        | WriteOp::ConfirmWords(_)
        | WriteOp::ChangeWordList(_)
        | WriteOp::ChangeExample(_)
        | WriteOp::SaveSkillDraft(_)
        | WriteOp::DiscardSkillDraft(_)
        | WriteOp::KeepSkill(_)
        | WriteOp::ChangeSkill(_)
        | WriteOp::SaveScheme(_)
        | WriteOp::RemoveScheme(_)
        | WriteOp::ChangeHabit(_)
        | WriteOp::SwitchLearning(_)
        | WriteOp::DecideCard(_)
        | WriteOp::RollBack(_)
        | WriteOp::SaveSeries(_)
        | WriteOp::ChangeMembers(_)
        | WriteOp::RemoveSeries(_)
        | WriteOp::SettleConflict(_)
        | WriteOp::GrantReuse(_)
        | WriteOp::CorrectVolume(_)
        | WriteOp::ChangePools(_)
        | WriteOp::ConfirmAddress(_)
        | WriteOp::ChangeSearch(_)
        | WriteOp::ChangeLogin(_)
        | WriteOp::SwitchUpkeep(_) => return Ok(Home::Library),
        WriteOp::CommitEdit(asked) => asked.manuscript,
        WriteOp::Undo(asked) => asked.manuscript,
        WriteOp::ReplaceAll(asked) => asked.manuscript,
        WriteOp::SaveVersion(asked) => asked.manuscript,
        WriteOp::RestoreVersion(asked) => asked.manuscript,
        WriteOp::ReturnFromRestore(asked) => asked.manuscript,
        WriteOp::RemoveRound(asked) => asked.manuscript,
        WriteOp::AddMarks(asked) => asked.manuscript,
        WriteOp::ChangeMarks(asked) => asked.manuscript,
        WriteOp::StartTask(asked) => asked.manuscript,
        WriteOp::ChangeTask(asked) => asked.manuscript,
        WriteOp::SaveDocument(asked) => asked.manuscript,
        WriteOp::SaveDocumentVersion(asked) => asked.manuscript,
        WriteOp::RestoreDocument(asked) => asked.manuscript,
        WriteOp::ChangeScore(asked) => asked.manuscript,
        WriteOp::SaveRewrite(asked) => asked.manuscript,
        WriteOp::AdoptRewrite(asked) => asked.manuscript,
        WriteOp::DiscardAside(asked) => asked.manuscript,
        WriteOp::SaveBrief(asked) => asked.manuscript,
        WriteOp::SetStandard(asked) => asked.manuscript,
        WriteOp::SaveBookRules(asked) => asked.manuscript,
        WriteOp::RemoveBookRules(asked) => asked.manuscript,
        WriteOp::ArrangeEntries(asked) => asked.manuscript,
        WriteOp::ShelveDocument(asked) => asked.manuscript,
        WriteOp::SetFinal(asked) => asked.manuscript,
        WriteOp::SaveMaintenance(asked) => asked.manuscript,
        WriteOp::SaveLayerRules(asked) => match asked.of.in_book() {
            Some(manuscript) => manuscript,
            None => return Ok(Home::Library),
        },
        WriteOp::RemoveLayerRules(asked) => match asked.of.in_book() {
            Some(manuscript) => manuscript,
            None => return Ok(Home::Library),
        },
        WriteOp::ConfirmClauses(asked) => match asked.of.in_book() {
            Some(manuscript) => manuscript,
            None => return Ok(Home::Library),
        },
        WriteOp::ChangeNorm(asked) => match asked.of.in_book() {
            Some(manuscript) => manuscript,
            None => return Ok(Home::Library),
        },
        WriteOp::ChangeMaterial(asked) => match asked.of.and_then(LayerOf::in_book) {
            Some(manuscript) => manuscript,
            None => return Ok(Home::Library),
        },
        WriteOp::SetSkillUse(asked) => match asked.of.in_book() {
            Some(manuscript) => manuscript,
            None => return Ok(Home::Library),
        },
        WriteOp::DecideSuggestion(asked) => match asked.of.in_book() {
            Some(manuscript) => manuscript,
            None => return Ok(Home::Library),
        },
        WriteOp::SettleNote(asked) => asked.manuscript,
        WriteOp::SaveAgreement(asked) => asked.manuscript,
        WriteOp::DecideClaims(asked) => asked.manuscript,
        WriteOp::ChangeConversation(asked) => asked.manuscript,
        WriteOp::SettleProposals(asked) => asked.manuscript,
        WriteOp::ConfirmOrders(asked) => asked.manuscript,
        WriteOp::UndoCorrection(asked) => asked.manuscript,
        WriteOp::AllowSearch(asked) => asked.manuscript,
    };
    if let Some(book) = homes.get(&manuscript) {
        return Ok(Home::Book(*book));
    }
    let book = ai7_manuscript::books::find(&*books.shelf.library().read()?, manuscript)?;
    homes.insert(manuscript, book);
    Ok(Home::Book(book))
}

/// 每一种写由谁写。都在一次写入里，报错就一点也不留下。
fn change(write: &mut Write<'_>, op: &WriteOp, trial: &Trial) -> Result<(), ServiceError> {
    match op {
        WriteOp::ChangeBook(asked) => library::change_book(write, asked),
        WriteOp::RenamePerson(asked) => library::rename_person(write, asked),
        WriteOp::ShelveBook(asked) => library::shelve(write, asked),
        WriteOp::CommitEdit(asked) => {
            trial.before_edit(asked);
            manuscript::commit_edit(write, asked)
        }
        WriteOp::Undo(asked) => manuscript::undo(write, asked),
        WriteOp::ReplaceAll(asked) => manuscript::replace_all(write, asked),
        WriteOp::SaveVersion(asked) => versions::save(write, asked),
        WriteOp::RestoreVersion(asked) => versions::restore(write, asked),
        WriteOp::ReturnFromRestore(asked) => versions::return_back(write, asked),
        WriteOp::RemoveRound(asked) => versions::remove_round(write, asked),
        WriteOp::AddMarks(asked) => marks::add(write, asked),
        WriteOp::ChangeMarks(asked) => marks::change(write, asked),
        WriteOp::StartTask(asked) => tasks::start(write, asked),
        WriteOp::ChangeTask(asked) => tasks::change(write, asked),
        WriteOp::ChooseScheme(asked) => review::choose(write, asked),
        WriteOp::SaveDocument(asked) => documents::save(write, asked),
        WriteOp::SaveDocumentVersion(asked) => documents::save_version(write, asked),
        WriteOp::RestoreDocument(asked) => documents::restore(write, asked),
        WriteOp::ChangeScore(asked) => documents::score(write, asked),
        WriteOp::SaveRewrite(asked) => asides::save(write, asked),
        WriteOp::AdoptRewrite(asked) => asides::adopt(write, asked),
        WriteOp::DiscardAside(asked) => asides::discard(write, asked),
        WriteOp::SaveBrief(asked) => rules::save_brief(write, asked),
        WriteOp::SetStandard(asked) => rules::set_standard(write, asked),
        WriteOp::SaveBookRules(asked) => rules::save(write, asked),
        WriteOp::RemoveBookRules(asked) => rules::remove(write, asked),
        WriteOp::ChangeSettings(asked) => settings::change(write, asked),
        WriteOp::ArrangeEntries(asked) => r4::documents::arrange(write, asked),
        WriteOp::ShelveDocument(asked) => r4::documents::shelve(write, asked),
        WriteOp::SkipKind(asked) => r4::documents::skip_kind(write, asked),
        WriteOp::SaveEvaluation(asked) => r4::evaluation::save(write, asked),
        WriteOp::ChangeEvaluation(asked) => r4::evaluation::change(write, asked),
        WriteOp::SaveOutcomes(asked) => r4::evaluation::save_outcomes(write, asked),
        WriteOp::SetFinal(asked) => r4::delivery::set_final(write, asked),
        WriteOp::SaveMaintenance(asked) => r4::delivery::save_maintenance(write, asked),
        WriteOp::SaveLayerRules(asked) => r4::rules::save_layer(write, asked),
        WriteOp::RemoveLayerRules(asked) => r4::rules::remove_layer(write, asked),
        WriteOp::ConfirmClauses(asked) => r4::norms::confirm(write, asked),
        WriteOp::ChangeNorm(asked) => r4::norms::change(write, asked),
        WriteOp::ConfirmWords(asked) => r4::words::confirm(write, asked),
        WriteOp::ChangeWordList(asked) => r4::words::change(write, asked),
        WriteOp::ChangeMaterial(asked) => r4::materials::change(write, asked),
        WriteOp::ChangeExample(asked) => r4::materials::change_example(write, asked),
        WriteOp::SaveSkillDraft(asked) => r4::skills::save_draft(write, asked),
        WriteOp::DiscardSkillDraft(asked) => r4::skills::discard_draft(write, asked),
        WriteOp::KeepSkill(asked) => r4::skills::keep(write, asked),
        WriteOp::SetSkillUse(asked) => r4::skills::set_use(write, asked),
        WriteOp::ChangeSkill(asked) => r4::skills::change(write, asked),
        WriteOp::SaveScheme(asked) => r4::review::save_scheme(write, asked),
        WriteOp::RemoveScheme(asked) => r4::review::remove_scheme(write, asked),
        WriteOp::DecideSuggestion(asked) => r4::learning::decide(write, asked),
        WriteOp::ChangeHabit(asked) => r4::learning::change_habit(write, asked),
        WriteOp::SwitchLearning(asked) => r4::learning::switch(write, asked),
        WriteOp::DecideCard(asked) => r4::release::decide(write, asked),
        WriteOp::RollBack(asked) => r4::release::roll_back(write, asked),
        WriteOp::SaveSeries(asked) => r4::series::save(write, asked),
        WriteOp::ChangeMembers(asked) => r4::series::change_members(write, asked),
        WriteOp::RemoveSeries(asked) => r4::series::remove(write, asked),
        WriteOp::SettleConflict(asked) => r4::series::settle(write, asked),
        WriteOp::GrantReuse(asked) => r4::series::grant(write, asked),
        WriteOp::CorrectVolume(asked) => r4::series::correct(write, asked),
        WriteOp::SettleNote(asked) => r4::returned::settle_note(write, asked),
        WriteOp::SaveAgreement(asked) => r4::returned::save_agreement(write, asked),
        WriteOp::DecideClaims(asked) => r4::factcheck::decide(write, asked),
        WriteOp::ChangePools(asked) => r4::settings::change_pools(write, asked),
        WriteOp::ConfirmAddress(asked) => r4::settings::confirm_address(write, asked),
        WriteOp::ChangeSearch(asked) => r4::search::change(write, asked),
        WriteOp::ChangeLogin(asked) => r4::clients::change_login(write, asked),
        WriteOp::SwitchUpkeep(asked) => r4::upkeep::switch(write, asked),
        WriteOp::ChangeConversation(asked) => r4::workspace::change(write, asked),
        WriteOp::SettleProposals(asked) => r4::workspace::settle(write, asked),
        WriteOp::ConfirmOrders(asked) => r4::workspace::confirm_orders(write, asked),
        WriteOp::UndoCorrection(asked) => r4::review::undo_correction(write, asked),
        WriteOp::AllowSearch(asked) => r4::workspace::allow_search(write, asked),
    }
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
        let store = using.store();
        put(&store, Some(using), job, events, trial);
    });
}

/// 交给这个库的写线程，写好了由它回话。`using` 是正在用的那本书，写稳了才算用完。
fn put(store: &Store, using: Option<Using>, job: Job, events: Arc<Events>, trial: Arc<Trial>) {
    let Job {
        request,
        write_id,
        op,
        claim,
        queued,
    } = job;
    let _ = queued.send(());
    store.write(Request {
        write_id,
        op: &op.clone(),
        claim: Box::new(move || claim.take()),
        change: Box::new(move |write| change(write, &op, &trial)),
        done: Box::new(move |done| {
            events.answer_write(request, done);
            drop(using);
        }),
    });
}
