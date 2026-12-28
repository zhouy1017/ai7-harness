//! 登记以后的事：取消、收回执、把应答变成结果、收拾上一个进程没收尾的。
//!
//! 取消和收回执走 [`Store::finish`](ai7_store::queue::Store::finish)：磁盘快满了也要写下来，不然发过的事记不住。

use std::collections::{BTreeSet, HashSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{AttemptId, ParagraphId, ServiceEpoch, TaskId, VersionId},
    ops::{settings::Route, tasks::ProviderNote},
    work::{
        inputs::{Input, Seen, Weight},
        keys::Digest,
        order::Span,
        status::{SendOutcome, UnknownWhy},
        terms::{Artifact, Tags},
    },
};
use ai7_store::queue::Write;
use rusqlite::{Connection, params};
use serde::Deserialize;

use super::{
    Piece, all, broken, changed, counts,
    facts::{Body, Mine, input_id, task_of},
    go, json, name, named, one, read_json,
};
use crate::{
    gate::{Asked, Checked, Failure, Place, Via, paragraphs_in, text_digest},
    listing,
};

/// 一次外发的回执。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Receipt {
    pub outcome: SendOutcome,
    /// 结果不明的才有，而且一定要有。
    pub why: Option<UnknownWhy>,
    /// 服务商给的状态、原因码和请求标识。它的原话不收：里面可能夹着书稿文字。
    pub note: Option<ProviderNote>,
    /// 回执全文，JSON。里面有模型写的字，按书稿文字对待。
    pub text: String,
}

/// 由应答做成的一份材料。
#[derive(Debug, Clone, Copy)]
pub struct Made<'a> {
    pub kind: Artifact,
    /// 来存的这一步手里的材料，各带什么标签。发出去的那一次带过的，登记时已经记下，不用再给；这里给的并进去算，
    /// 只会多，不会少。
    pub seen: &'a [&'a Tags],
    /// 正文，JSON。里面有书稿文字和由它写出来的。
    pub body: &'a str,
    /// 写到上限、只有半截的，写完的是哪几处，一定要给。完整的不给。
    pub checked: Option<&'a [Span]>,
}

/// 登记以后决定不发了，把键让出来。已经不在“登记了没有发”的，不动它。
pub(super) fn cancel(write: &mut Write<'_>, attempt: AttemptId) -> Result<bool, ServiceError> {
    let done = go(
        write,
        "UPDATE attempts SET stage = 'cancelled' WHERE id = ?1 AND stage = 'registered'",
        [attempt.to_string()],
    )?;
    if done > 0 {
        let sent = Sent::of(write, attempt)?;
        if sent.resends {
            relist(write, attempt)?;
        }
        changed(write)?;
    }
    Ok(done > 0)
}

/// 许可还在手里就不发了：一定没有发出去过。
pub(super) fn give_up(write: &mut Write<'_>, attempt: AttemptId) -> Result<(), ServiceError> {
    if cancel(write, attempt)? {
        return Ok(());
    }
    let left = one(
        write,
        "SELECT 1 FROM attempts WHERE id = ?1 AND stage = 'maybe_sent'",
        [attempt.to_string()],
        |_| Ok(()),
    )?;
    if left.is_none() {
        return Ok(());
    }
    let never = Receipt {
        outcome: SendOutcome::Unknown,
        why: Some(UnknownWhy::NotConnected),
        note: None,
        text: NO_ENDING.into(),
    };
    receive(write, attempt, &never)
}

/// 没有回执时存的那一份。写法和装进备份包时停下的一样，见 ai7-store 的 `backup/staging.rs`。
const NO_ENDING: &str = r#"{"kind":"refused","class":"unknown","reason":{"kind":"no_ending"}}"#;

/// 收拾别的进程没收尾的：登记了没有发的取消，可能发了的记成“结果不明 · 软件关掉了”。交回几次成了结果不明。
///
/// 一个书库同时只有一个服务进程在写，所以别的进程都已经不在了。[`register`](super::register) 自己会先做这一步；
/// 打开一本书的时候也要做，任务页才说得对。
pub fn settle(write: &mut Write<'_>, process: ServiceEpoch) -> Result<usize, ServiceError> {
    let left = all(
        write,
        "SELECT sent.step, original.step FROM attempts AS sent INDEXED BY attempts_in_flight
            LEFT JOIN attempts AS original ON original.id = sent.resends
            WHERE sent.stage IN ('registered', 'maybe_sent') AND sent.process <> ?1",
        [process.to_string()],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        Ok,
    )?;
    if left.is_empty() {
        return Ok(0);
    }
    let gone = go(
        write,
        "UPDATE attempts SET stage = 'received', outcome = 'unknown', why = ?2, receipt = ?3
            WHERE stage = 'maybe_sent' AND process <> ?1",
        [
            process.to_string(),
            json(&UnknownWhy::AppStopped),
            NO_ENDING.to_owned(),
        ],
    )?;
    go(
        write,
        "UPDATE attempts SET stage = 'cancelled' WHERE stage = 'registered' AND process <> ?1",
        [process.to_string()],
    )?;
    let tasks: BTreeSet<TaskId> = left
        .iter()
        .flat_map(|(step, original)| std::iter::once(step).chain(original))
        .map(|step| task_of(step))
        .collect::<Result<_, _>>()?;
    for task in tasks {
        listing::post(write, task)?;
    }
    changed(write)?;
    Ok(gone)
}

/// 把回执存下，不管答得对不对。同一份再存一次，什么也不变。
///
/// 要排到点继续的计划，在同一个事务里接着写。
pub fn receive(
    write: &mut Write<'_>,
    attempt: AttemptId,
    receipt: &Receipt,
) -> Result<(), ServiceError> {
    let sent = Sent::of(write, attempt)?;
    if answer(write, attempt)?.as_ref() == Some(receipt) {
        return Ok(());
    }
    let done = go(
        write,
        "UPDATE attempts SET stage = 'received', outcome = ?2, why = ?3, note = ?4, receipt = ?5,
            received_at = unixepoch() WHERE id = ?1",
        params![
            attempt.to_string(),
            name(&receipt.outcome),
            receipt.why.as_ref().map(json),
            receipt.note.as_ref().map(json),
            receipt.text,
        ],
    )?;
    if done == 0 {
        return Err(broken());
    }
    let failure = match (receipt.outcome.refusal(), receipt.why) {
        (Some(refusal), _) => Some(Failure::Refused(refusal)),
        (None, Some(why)) => Some(Failure::Unknown(why)),
        (None, None) => None,
    };
    if let Some(failure) = failure {
        let work = sent.body.key.work;
        counts::count(write, task_of(&sent.step)?, |errors| {
            errors.failed(work, failure);
        })?;
    }
    // 不明的多了一处，或者重发的没有被受理、原来那一处又回来了，或者不明的查清了。
    if sent.resends || sent.unknown || receipt.outcome == SendOutcome::Unknown {
        relist(write, attempt)?;
    }
    changed(write)
}

/// 存着的那份回执。还没有收到的没有。
pub fn answer(book: &Connection, attempt: AttemptId) -> Result<Option<Receipt>, ServiceError> {
    let found = one(
        book,
        "SELECT outcome, why, note, receipt FROM attempts WHERE id = ?1 AND stage = 'received'",
        [attempt.to_string()],
        |row| {
            let why: Option<String> = row.get(1)?;
            let note: Option<String> = row.get(2)?;
            Ok((row.get::<_, String>(0)?, why, note, row.get(3)?))
        },
    )?;
    found
        .map(|(outcome, why, note, text)| {
            Ok(Receipt {
                outcome: named(outcome)?,
                why: why.as_deref().map(read_json).transpose()?,
                note: note.as_deref().map(read_json).transpose()?,
                text,
            })
        })
        .transpose()
}

/// 那一次问的是什么。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Enquiry {
    /// 做的是稿件的哪一版。
    pub version: VersionId,
    /// 稿件的哪几处。不读正文的是空的。
    pub spans: Vec<Span>,
    /// 这几处以外读了什么，一条条问的是哪几条也在里面。先后和 [`Keys::read`](crate::gate::Keys) 里的一样。
    ///
    /// 只作参考的称呼和词，来取的这一步手里没有的，这里也没有：它们是稿件里的字，发送记录里只有摘要。
    pub read: Vec<Input>,
}

/// 那一次问的是什么。`piece` 是来取的这一步；和它不相干的那几次，问不出来。
///
/// [`register`](super::register) 叫人去取的，不一定是手里这一窗、这一批问的：软件重启以后分法可能变了。解析它的
/// 应答，要照它那一次问的来。
pub fn asked(
    book: &Connection,
    attempt: AttemptId,
    piece: &Piece,
) -> Result<Enquiry, ServiceError> {
    let sent = Sent::of(book, attempt)?;
    Ok(Enquiry {
        read: sent.read_for(piece)?,
        version: sent.route.version,
        spans: sent.body.key.spans,
    })
}

/// 把那一次的应答存成结果：材料、读过的每一样输入，和“这类工作做成了一次”。交回材料的号，就是那一次外发的号。
///
/// `piece` 是来存的这一步，不一定是发它的那一步：订着这次回执的另一单、重启以后重新分过窗的同一步，都存得成；
/// 问的事不相干的存不成。读过什么、依据哪一版、带着什么标签，一律照登记时记下的写，不照手里的写：换了模型、
/// 改了稿、凭的事实后来变了，都不要紧。步骤自己的状态、覆盖和订阅，由调用方在同一个事务里接着写。
pub fn keep(
    write: &mut Write<'_>,
    attempt: AttemptId,
    piece: &Piece,
    made: &Made<'_>,
) -> Result<String, ServiceError> {
    let sent = Sent::of(write, attempt)?;
    let cut_off = sent.outcome == Some(SendOutcome::Truncated);
    let whole = sent.outcome == Some(SendOutcome::Completed);
    if !(whole || cut_off) || cut_off != made.checked.is_some() {
        return Err(broken());
    }
    let read = sent.read_for(piece)?;
    let unfinished = match made.checked {
        Some(checked) => sent.body.unfinished(checked)?,
        None => HashSet::new(),
    };
    let id = attempt.to_string();
    let task = task_of(&sent.step)?;
    let mut seen = vec![&sent.route.tags];
    seen.extend(made.seen);
    go(
        write,
        "INSERT INTO artifacts (id, task, step, kind, result_key, version, model, tags, digest, body)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, unhex(?9), ?10)",
        params![
            id,
            task.to_string(),
            sent.step,
            name(&made.kind),
            sent.result_key,
            sent.route.version.to_string(),
            sent.route.route.model,
            json(&Tags::after_model(&seen)),
            text_digest(made.body).to_string(),
            made.body,
        ],
    )?;
    let text = sent.body.paragraphs.iter().map(|one| {
        // 没有写完的那几段不算核过，照记，只是不作数。
        let missed = unfinished.contains(&one.id);
        Input {
            read: Seen::Paragraph {
                paragraph: one.id,
                digest: one.text,
            },
            weight: if missed {
                Weight::Reference
            } else {
                Weight::Decisive
            },
        }
    });
    for Input { read, weight } in text.chain(read) {
        go(
            write,
            "INSERT INTO result_inputs (result, result_kind, input_kind, input, digest, weight)
                VALUES (?1, 'artifact', ?2, ?3, unhex(?4), ?5) ON CONFLICT DO NOTHING",
            params![
                id,
                name(&read.kind()),
                input_id(write, &read)?,
                digest_of(&read).map(|one| one.to_string()),
                name(&weight),
            ],
        )?;
    }
    let work = sent.body.key.work;
    counts::count(write, task, |errors| errors.succeeded(work))?;
    changed(write)?;
    Ok(id)
}

/// 那一次的应答取用不了：格式不对，或者别的什么存不成结果。记一次就行，再记不重数。
///
/// 不记，下一次来问还是叫人去取它。记了以后可以原样重问一次，再不行就停下，等编辑点“继续试”。
pub fn unusable(write: &mut Write<'_>, attempt: AttemptId) -> Result<(), ServiceError> {
    let sent = Sent::of(write, attempt)?;
    let answered = matches!(
        sent.outcome,
        Some(SendOutcome::Completed | SendOutcome::Truncated)
    );
    if !answered {
        return Err(broken());
    }
    let task = task_of(&sent.step)?;
    if counts::mark_unusable(write, task, attempt)? {
        let work = sent.body.key.work;
        counts::count(write, task, |errors| {
            errors.failed(work, Failure::BadAnswer);
        })?;
        changed(write)?;
    }
    Ok(())
}

/// 任务页上看得见的变了，再送一份去本社库。
pub(super) fn relist(write: &mut Write<'_>, attempt: AttemptId) -> Result<(), ServiceError> {
    let tasks = all(
        write,
        "SELECT step FROM attempts WHERE id = ?1 OR id = (SELECT resends FROM attempts WHERE id = ?1)",
        [attempt.to_string()],
        |row| row.get::<_, String>(0),
        |step| task_of(&step),
    )?;
    for task in tasks.into_iter().collect::<BTreeSet<_>>() {
        listing::post(write, task)?;
    }
    Ok(())
}

/// 读过的那一样，当时的摘要。没有搜到的没有。
pub(super) const fn digest_of(seen: &Seen) -> Option<Digest> {
    match seen {
        Seen::Paragraph { digest, .. }
        | Seen::Rule { digest, .. }
        | Seen::Exemption { digest, .. }
        | Seen::Standard { digest }
        | Seen::Brief { digest }
        | Seen::Fact { digest, .. }
        | Seen::Result { digest, .. }
        | Seen::Request { digest }
        | Seen::ChapterList { digest }
        | Seen::Person { digest, .. }
        | Seen::Word { digest, .. }
        | Seen::Claim { digest, .. }
        | Seen::Excerpt { digest, .. }
        | Seen::Material { digest, .. }
        | Seen::Habit { digest, .. }
        | Seen::Feedback { digest, .. } => Some(*digest),
        Seen::NotFound { .. } => None,
    }
}

/// 登记过的一次外发。
struct Sent {
    step: String,
    result_key: String,
    route: Went,
    outcome: Option<SendOutcome>,
    /// 现在记着结果不明。
    unknown: bool,
    /// 是替别的一次重发的。
    resends: bool,
    body: Body,
}

/// `attempts.route` 里，存结果时要用的几样。
#[derive(Deserialize)]
struct Went {
    route: Route,
    /// 发的那张单做的是稿件的哪一版。
    version: VersionId,
    /// 那一次带的材料，经过模型写出来的东西带什么标签。
    tags: Tags,
}

impl Sent {
    /// 那几段以外读过的每一样。`piece` 是来取的这一步，和它不相干的不给。
    fn read_for(&self, piece: &Piece) -> Result<Vec<Input>, ServiceError> {
        let key = &self.body.key;
        let via = Via {
            provider: &key.provider,
            line: &key.line,
            model: &key.model,
        };
        let keys = piece.keys_via(&via).map_err(|_| broken())?;
        let place = Place::of(Asked {
            paras: &piece.draft,
            spans: &keys.send.spans,
        });
        let place = place.ok_or_else(broken)?;
        let mine = Mine::new(piece, &keys, &place);
        let read = mine.takes(&self.step, &self.result_key, &self.body);
        read.ok_or_else(broken)
    }

    fn of(book: &Connection, attempt: AttemptId) -> Result<Self, ServiceError> {
        let found = one(
            book,
            "SELECT sent.step, key.result_key, sent.route, sent.outcome, sent.resends IS NOT NULL, key.body
             FROM attempts AS sent JOIN repeat_guard_keys AS key ON key.key = sent.send_key
             WHERE sent.id = ?1",
            [attempt.to_string()],
            |row| {
                let texts: [String; 3] = [row.get(0)?, row.get(1)?, row.get(2)?];
                let outcome: Option<String> = row.get(3)?;
                Ok((texts, outcome, row.get(4)?, row.get::<_, String>(5)?))
            },
        )?;
        let ([step, result_key, route], outcome, resends, body) = found.ok_or_else(broken)?;
        let outcome: Option<SendOutcome> = outcome.map(named).transpose()?;
        Ok(Self {
            step,
            result_key,
            route: read_json(&route)?,
            outcome,
            unknown: outcome == Some(SendOutcome::Unknown),
            resends,
            body: read_json(&body)?,
        })
    }
}

impl Body {
    /// 写到上限、只写完了 `checked` 这几处的，问到的哪几段没有写完。沾着一点没有写完的，整段不算。
    fn unfinished(&self, checked: &[Span]) -> Result<HashSet<ParagraphId>, ServiceError> {
        let paras = self.paras();
        let mut done = Checked::default();
        done.add(&paras, checked).map_err(|_| broken())?;
        let left = done.left(&paras, &self.key.spans).map_err(|_| broken())?;
        let left = Asked {
            paras: &paras,
            spans: &left,
        };
        Ok(paragraphs_in(left).into_iter().map(|one| one.id).collect())
    }
}
