//! 走一遍轻门，能发的登记下来。

use std::{collections::BTreeSet, sync::Arc};

use ai7_protocol::{
    error::{ErrorKind, ServiceError},
    ids::{AttemptId, ServiceEpoch},
    ops::{
        findings::Standing,
        settings::{Route, Track},
        tasks::{SentContent, UsedVersion},
    },
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        keys::{Digest, Vote},
        order::{GapWhy, Need, Span, Step, WorkOrder},
        status::Denial,
        terms::{Operator, Tags},
    },
};
use ai7_skills::core::Skill;
use ai7_store::queue::{Store, Write};
use rusqlite::{Connection, params};

use super::{
    all, broken, changed, counts,
    facts::{self, Body, Mine, Past, Shelf, input_id, step_id},
    go, journal, json,
    ledger::{self, relist},
    name, one,
    permit::Permit,
};
use crate::gate::{
    Ask, Asked, Change, Checked, Cut, Keys, Para, Place, Question, Refused, Tool, Update, Verdict,
    Via, channel_allowed, decide, op_allowed, overlaps, result_text, send_text, standard_first,
    taste_allowed, tool_allowed,
};

/// 要问模型的一步：工单、哪一步的第几窗、读什么。
///
/// 各项的意思和 [`Question`] 的一样；这里拿着自己的一份，好交给写线程。
#[derive(Debug, Clone)]
pub struct Piece {
    pub order: WorkOrder,
    /// 工单里那一步的名字。
    pub step: String,
    /// 第几窗。不分窗的是 0。
    pub place: u32,
    pub draft: Vec<Para>,
    pub spans: Vec<Span>,
    pub read: Vec<Input>,
    pub update: Option<Updating>,
    pub versions: BTreeSet<Digest>,
    pub rules: BTreeSet<Digest>,
    pub vote: Vote,
    /// 带的技能。
    pub skills: Vec<Skill>,
    /// 进这次请求的每一份材料，各带什么标签。
    pub seen: Vec<Tags>,
    /// 让模型自己多轮取材料的，给它的是哪几样工具。
    pub tools: Vec<Tool>,
    /// 凭的来源管到什么时候，Unix 秒，几样里最早的那个。没有期限的空着。每一次外发各记各的。
    pub valid_until: Option<i64>,
    /// 编辑选了全部重读：只认这个任务自己做出来的。
    pub redo: bool,
    /// 编辑看过说明、同意重发的那几次。
    pub agreed: Vec<AttemptId>,
}

/// 照改动更新旧结论的，见 [`Update`]。
#[derive(Debug, Clone)]
pub struct Updating {
    pub old: Vec<(ResultRef, Digest)>,
    pub changes: Vec<Change>,
}

/// 走哪条线路，用哪个登录、哪个额度池。登记和真发的时候要一模一样。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Through {
    pub route: Route,
    /// 服务商的哪个站点，或者哪个官方客户端。
    pub site: String,
    /// 额度池。
    pub pool: String,
    /// 凭据第几代。换过密钥、重新登录过就加一。
    pub credential: u32,
    /// 这个模型在这条线路上能做的。
    pub can: Vec<Need>,
}

/// 发出去的是什么，只有摘要和字数。
#[derive(Debug, Clone)]
pub struct Sending {
    /// 整个请求的摘要。许可只管这一份。
    pub request: Digest,
    pub sent: Vec<SentContent>,
    pub used: Vec<UsedVersion>,
}

/// 现在怎么样。书库以外的，这里查不到，由调用方给。
#[derive(Debug, Clone)]
pub struct Now {
    /// 这个服务进程。
    pub process: ServiceEpoch,
    /// Unix 秒。
    pub at: i64,
    /// 本社库里现在的撤销代。
    pub revocation: u32,
    /// 撤回了的整包，本社库的视图 `revoked_bundles`。
    pub revoked: BTreeSet<String>,
}

/// 走下来怎么办。
#[derive(Debug)]
pub enum Answered<T> {
    Go(T),
    /// 不发，直接用这一份。`differs` 是只作参考、和那时候不一样了的几样：不影响用它，记一笔就行。
    Reuse {
        artifact: String,
        differs: Vec<Seen>,
    },
    /// 不发：要问的每一处，这几份合起来都核过了。
    Covered {
        artifacts: Vec<String>,
    },
    /// 不发，同一件事正在发。已经替这一步订上那一次的回执。它的应答存成结果以后，重新来问：等的可能是同一步
    /// 换分窗、重新分批以前的那一次，和这一次问的不是正好一样的几处、几条。
    Wait {
        attempt: AttemptId,
    },
    /// 不发，那一次的应答已经在本机：用 [`answer`](super::answer) 取来，照 [`asked`](super::asked) 说的问了什么
    /// 解析，用 [`keep`](super::keep) 存下，再重新来问。一条条问的，先去掉那一次答了的几条。
    Collect {
        attempt: AttemptId,
    },
    /// 只剩这几处没有核过。换成它们，重新拼请求再来。
    Narrow {
        spans: Vec<Span>,
    },
    Refused {
        refused: Refused,
        /// 有旧结果、卡在它身上的，是哪一份：先拿它比对，或者照改动更新它。
        old: Option<String>,
    },
}

/// 可以发。
#[derive(Debug)]
pub struct Open {
    /// 替哪一次重发。
    pub resends: Option<AttemptId>,
    /// 有旧结果而没有用上的，是哪一份，为什么。
    pub old: Option<String>,
    pub not_reused: Option<Refused>,
}

/// 登记没有写稳时，这么说。
pub const NOT_SAVED: Refused = Refused::told(Denial::NotSaved, GapWhy::StorageFailed {});

/// 只看不写：要不要发，还剩哪几处要发。到真发以前可能又变了，以 [`register`] 说的为准。
pub fn look(
    book: &Connection,
    piece: &Piece,
    through: &Through,
    now: &Now,
) -> Result<Answered<Open>, ServiceError> {
    judge(book, piece, through, now)
}

/// 走一遍轻门。能发的登记下来，写稳了才有许可。
///
/// 报错就是没有写稳，什么都不许发，原因照 [`NOT_SAVED`] 记。不能在写线程里叫。
pub fn register(
    store: &Store,
    piece: Piece,
    through: Through,
    sending: Sending,
    now: Now,
) -> Result<Answered<Box<Permit>>, ServiceError> {
    // 号先定下来：写线程可能把这件事重做一遍，结果不明的也要认得出是哪一次。
    let attempt = AttemptId::random();
    let asked = Arc::new((piece, through, sending, now));
    let doing = asked.clone();
    let entered = store.run(move |write| {
        let (piece, through, sending, now) = &*doing;
        enter(write, attempt, piece, through, sending, now)
    });
    let entered = match entered {
        Ok(entered) => entered,
        Err(error) => {
            if matches!(error.kind, ErrorKind::OutcomeUnknown(_)) {
                // 可能登记上了，而这一次不会再发：把键让出来。让不成，重启时会收拾。
                let _ = store.finish(move |write| ledger::cancel(write, attempt));
            }
            return Err(error);
        }
    };
    let (piece, through, sending, _) = &*asked;
    if let Some(denial) = entered.denial() {
        journal::note(store, piece, denial);
    }
    Ok(entered.map(|(number, open)| {
        Box::new(Permit::issue(
            attempt,
            number,
            step_id(&piece.order, &piece.step, piece.place),
            piece.order.work.kind(),
            piece.order.grant.clone(),
            through.clone(),
            sending.request,
            open,
        ))
    }))
}

fn enter(
    write: &mut Write<'_>,
    attempt: AttemptId,
    piece: &Piece,
    through: &Through,
    sending: &Sending,
    now: &Now,
) -> Result<Answered<(u32, Open)>, ServiceError> {
    // 上一个进程没收尾的先收拾好，不然它占着键，看着又像是正在发。
    ledger::settle(write, now.process)?;
    let step = step_id(&piece.order, &piece.step, piece.place);
    let answered = judge(write, piece, through, now)?;
    match &answered {
        Answered::Go(_) => {}
        Answered::Wait { attempt } | Answered::Collect { attempt } => {
            let key = one(
                write,
                "SELECT send_key FROM attempts WHERE id = ?1",
                [attempt.to_string()],
                |row| row.get::<_, String>(0),
            )?;
            subscribe(write, &key.ok_or_else(broken)?, &step)?;
            changed(write)?;
        }
        _ => {}
    }
    let Answered::Go(open) = answered else {
        return Ok(answered.map(|_| unreachable!("能发的在下面登记")));
    };

    let keys = piece.keys(through).map_err(|_| broken())?;
    let (key, result_key) = (send_text(&keys.send), result_text(&keys.result));
    go(
        write,
        "INSERT INTO repeat_guard_keys (key, result_key, body) SELECT ?1, ?2, ?3
            WHERE NOT EXISTS (SELECT 1 FROM repeat_guard_keys WHERE key = ?1)",
        [&key, &result_key, &json(&Body::of(piece, keys))],
    )?;
    // 键里没有的，跟着每一次外发记：同一把键过一阵重做，来源的期限、材料的标签可能都不一样，而键只记一次。存结果
    // 的不一定是发它的那一步，这几样只有这时候说得清。
    let seen: Vec<&Tags> = piece.seen.iter().collect();
    let route = serde_json::json!({
        "route": through.route, "site": through.site, "pool": through.pool, "epoch": through.credential,
        "valid_until": piece.valid_until, "version": piece.order.grant.version,
        "tags": Tags::after_model(&seen),
    });
    go(
        write,
        "INSERT INTO attempts (id, send_key, number, resends, step, process, stage, route, sent, versions)
            VALUES (?1, ?2, (SELECT coalesce(max(number), 0) + 1 FROM attempts WHERE send_key = ?2),
                ?3, ?4, ?5, 'registered', ?6, ?7, ?8)",
        params![
            attempt.to_string(),
            key,
            open.resends.map(|one| one.to_string()),
            step,
            now.process.to_string(),
            route.to_string(),
            json(&sending.sent),
            json(&sending.used),
        ],
    )?;
    let number = one(
        write,
        "SELECT number FROM attempts WHERE id = ?1",
        [attempt.to_string()],
        |row| row.get(0),
    )?;
    subscribe(write, &key, &step)?;
    if open.resends.is_some() {
        // 替的那一次结果不明的，任务页上少一处。
        relist(write, attempt)?;
    }
    changed(write)?;
    Ok(Answered::Go((number.ok_or_else(broken)?, open)))
}

/// 这一步等这个键的回执。以前等过、已经收过或者撤了的，换一条新的。
fn subscribe(write: &Write<'_>, key: &str, step: &str) -> Result<(), ServiceError> {
    go(
        write,
        "DELETE FROM subscriptions WHERE send_key = ?1 AND step = ?2 AND delivery <> 'waiting'",
        [key, step],
    )?;
    go(
        write,
        "INSERT INTO subscriptions (send_key, step) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
        [key, step],
    )?;
    Ok(())
}

impl Piece {
    fn question(&self) -> Question<'_> {
        Question {
            order: &self.order,
            draft: &self.draft,
            spans: &self.spans,
            read: &self.read,
            update: self
                .update
                .as_ref()
                .map(|Updating { old, changes }| Update { old, changes }),
            versions: &self.versions,
            rules: &self.rules,
            vote: self.vote,
        }
    }

    /// 这一步走这条线路，两把键是什么。
    pub fn keys(&self, through: &Through) -> Result<Keys, GapWhy> {
        self.keys_via(&Via {
            provider: &through.route.provider,
            line: &through.site,
            model: &through.route.model,
        })
    }

    pub(super) fn keys_via(&self, via: &Via<'_>) -> Result<Keys, GapWhy> {
        let batch = |step: &Step| step.op == Operator::LlmJudgeBatch;
        if self.found_step().is_some_and(batch) {
            self.question().batch_keys(via)
        } else {
            self.question().keys(via)
        }
    }

    fn found_step(&self) -> Option<&Step> {
        self.order.steps.iter().find(|one| one.id == self.step)
    }

    fn step(&self) -> Result<&Step, ServiceError> {
        self.found_step().ok_or_else(broken)
    }

    /// 不用查库就知道不行的：这类工作准不准做这一步，材料准不准进，线路做不做得了。
    fn fits(&self, through: &Through) -> Result<Result<(), Refused>, ServiceError> {
        let step = self.step()?;
        Ok(self.fence(step, through))
    }

    fn fence(&self, step: &Step, through: &Through) -> Result<(), Refused> {
        let (work, op) = (&self.order.work, step.op);
        standard_first(work.kind(), work.standard())?;
        op_allowed(work, op)?;
        // 不调模型的算子没有什么要发的。
        let asks = matches!(
            op,
            Operator::LlmRunSkill
                | Operator::LlmMapWindows
                | Operator::LlmJudgeBatch
                | Operator::ControlRepairOnce
        );
        if !asks {
            return Err(Refused::told(
                Denial::OpNotAllowed,
                GapWhy::OpNotAllowed { op },
            ));
        }
        for need in &step.needs {
            // 官方客户端只一问一答，说自己会也不行。
            if through.route.track == Track::OfficialClient || !through.can.contains(need) {
                let why = GapWhy::ToolMissing { need: *need };
                return Err(Refused::told(Denial::ToolMissing, why));
            }
        }
        let seen: Vec<&Tags> = self.seen.iter().collect();
        let skills: Vec<&Skill> = self.skills.iter().collect();
        taste_allowed(work.kind(), op, &skills, &seen)?;
        channel_allowed(self.order.channel, &seen)?;
        let tools = step.needs.iter().copied().filter_map(Tool::of);
        for tool in tools.chain(self.tools.iter().copied()) {
            tool_allowed(&seen, tool)?;
        }
        Ok(())
    }
}

fn judge(
    book: &Connection,
    piece: &Piece,
    through: &Through,
    now: &Now,
) -> Result<Answered<Open>, ServiceError> {
    let no = |refused| Ok(Answered::Refused { refused, old: None });
    if let Err(refused) = piece.fits(through)? {
        return no(refused);
    }
    let order = &piece.order;
    let step = step_id(order, &piece.step, piece.place);
    let granted = match facts::allowed(book, &step, &order.grant, now.revocation)? {
        Ok(granted) => granted,
        Err(refused) => return no(refused),
    };
    let keys = match piece.keys(through) {
        Ok(keys) => keys,
        // 要读的地方在稿件里指不准。
        Err(why) => return no(Refused::told(Denial::StaleResult, why)),
    };
    let result_key = result_text(&keys.result);
    // 键算得出来，这几处就指得准。
    let place = Place::of(Asked {
        paras: &piece.draft,
        spans: &keys.send.spans,
    });
    let place = place.ok_or_else(broken)?;
    let mut shelf = Shelf::new(book, order, &piece.draft, Some(&keys.send.spans), now);
    let sent = facts::sent(book, &result_key, &send_text(&keys.send), now)?;
    // 异键的同意不能用于本次发送。先让两次判断都能返回等待或取回执。
    let consent: Vec<_> = piece
        .agreed
        .iter()
        .copied()
        .filter(|id| sent.iter().any(|one| one.attempt == *id))
        .collect();
    let ask = Ask {
        task: order.task,
        purpose: &keys.purpose,
        grounds: &keys.grounds,
        redo: piece.redo,
        frozen: &order.grant,
        now: &granted,
        at: now.at,
        kept: None,
        sent: &sent,
        agreed: &consent,
    };

    // 先按结果键找；没有的，再找改稿以前对着同一处下的结论。
    let same_key = shelf.same_key(&result_key)?;
    let mut others = Vec::new();
    let mut here = Vec::new();
    if same_key.is_empty() {
        for mut past in shelf.same_purpose(&keys)? {
            let same_place = shelf.here(&mut past, &place)?;
            // 显式更新的旧版本和改动都在结果键里。键不同只能作为待更新的依据，不能当作更新成果。
            if piece.update.is_some() && past.kept.standing != Some(Standing::Update) {
                continue;
            }
            if same_place {
                here.push(past);
            } else {
                others.push(past);
            }
        }
    }
    let old = best(
        if same_key.is_empty() {
            &here
        } else {
            &same_key
        },
        &ask,
    );
    let ask = Ask {
        kept: old.map(|past| &past.kept),
        ..ask
    };
    let old_id = old.map(|past| past.artifact.clone());
    // 旧账若出现同键不同用途，不能把已经落库的材料交给调用方再存一遍。
    if old.is_some_and(|past| past.kept.same_key && past.kept.purpose != keys.purpose) {
        return no(Refused::told(Denial::StaleResult, GapWhy::MustRedo {}));
    }
    let (resends, not_reused, whole) = match decide(&ask) {
        Verdict::Reuse => {
            let artifact = old_id.ok_or_else(broken)?;
            let differs = differs(book, &artifact, &keys.read)?;
            return Ok(Answered::Reuse { artifact, differs });
        }
        Verdict::Wait { attempt } => return Ok(Answered::Wait { attempt }),
        Verdict::Collect { attempt } => return Ok(Answered::Collect { attempt }),
        Verdict::Refused(refused) => {
            let stale = refused.denial == Denial::StaleResult;
            let old = old_id.filter(|_| stale);
            return Ok(Answered::Refused { refused, old });
        }
        Verdict::Send {
            resends,
            not_reused,
            whole,
        } => (resends, not_reused, whole),
    };

    // 换了分窗、重新分了批、改了稿，上面照键认不出前一次。照步骤号找出来，用同一套判断核清了再说。
    let near = facts::nearby(book, &Mine::new(piece, &keys, &place), now)?;
    let ask_near = Ask {
        kept: None,
        sent: &near,
        agreed: &[],
        ..ask
    };
    match decide(&ask_near) {
        Verdict::Wait { attempt } => return Ok(Answered::Wait { attempt }),
        Verdict::Collect { attempt } => return Ok(Answered::Collect { attempt }),
        Verdict::Refused(refused) => return no(refused),
        Verdict::Send {
            resends: Some(_), ..
        } => {
            return no(Refused::told(
                Denial::ResultUnknown,
                GapWhy::ResultUnknown {},
            ));
        }
        Verdict::Send { resends: None, .. } | Verdict::Reuse => {}
    }
    if !piece.agreed.is_empty() && consent.is_empty() {
        return no(Refused::told(
            Denial::ResultUnknown,
            GapWhy::ResultUnknown {},
        ));
    }
    let errors = counts::errors(book, order.task)?;
    let stopped = counts::tally(book, order.task, &order.key)?;
    if let Err(refused) = errors
        .allow(order.work.kind())
        .and_then(|()| stopped.allow())
    {
        return no(refused);
    }

    let mut checked = Checked::of(keys.purpose.clone());
    let mut counted = Vec::new();
    for past in here.iter().chain(&others) {
        if past.kept.still_counts(&ask) {
            past.add_to(&mut checked);
            counted.push(past);
        }
    }
    let cut = checked.cut(&piece.question(), &keys, whole);
    match cut.map_err(|_| broken())? {
        Cut::Whole => Ok(Answered::Go(Open {
            resends,
            old: old_id,
            not_reused,
        })),
        Cut::Only(spans) => Ok(Answered::Narrow { spans }),
        Cut::Nothing => {
            let covers = |past: &&&Past| {
                Place::of(past.asked()).is_some_and(|before| overlaps(&place, &before))
            };
            let artifacts = counted.iter().filter(covers);
            Ok(Answered::Covered {
                artifacts: artifacts.map(|past| past.artifact.clone()).collect(),
            })
        }
    }
}

/// 有好几份的，给还算数的那一份，几份都算数的给能直接用的；都不算数的给最近的一份，好说出为什么。
fn best<'a>(found: &'a [Past], ask: &Ask<'_>) -> Option<&'a Past> {
    let usable = |past: &&Past| {
        let ask = Ask {
            kept: Some(&past.kept),
            sent: &[],
            ..*ask
        };
        decide(&ask) == Verdict::Reuse
    };
    let counts = |past: &&Past| past.kept.still_counts(ask);
    found
        .iter()
        .find(usable)
        .or_else(|| found.iter().find(counts))
        .or_else(|| found.first())
}

/// 只作参考的几样里，和做那一份结果时不一样的。
fn differs(book: &Connection, artifact: &str, read: &[Input]) -> Result<Vec<Seen>, ServiceError> {
    let was = all(
        book,
        "SELECT input_kind, input, lower(hex(digest)) FROM result_inputs WHERE result = ?1",
        [artifact],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        |one: (String, String, String)| Ok(one),
    )?;
    let was: BTreeSet<_> = was.into_iter().collect();
    let mut differs = Vec::new();
    for one in read.iter().filter(|one| one.weight == Weight::Reference) {
        let digest = ledger::digest_of(&one.read);
        let digest = digest.map(|one| one.to_string()).unwrap_or_default();
        let this = (name(&one.read.kind()), input_id(book, &one.read)?, digest);
        if !was.contains(&this) {
            differs.push(one.read.clone());
        }
    }
    Ok(differs)
}

impl<T> Answered<T> {
    /// 没有发的，是哪一种。
    pub fn denial(&self) -> Option<Denial> {
        match self {
            Self::Go(_) | Self::Narrow { .. } => None,
            Self::Reuse { .. } | Self::Covered { .. } | Self::Collect { .. } => {
                Some(Denial::AlreadyDone)
            }
            Self::Wait { .. } => Some(Denial::InFlight),
            Self::Refused { refused, .. } => Some(refused.denial),
        }
    }

    fn map<U>(self, go: impl FnOnce(T) -> U) -> Answered<U> {
        match self {
            Self::Go(one) => Answered::Go(go(one)),
            Self::Reuse { artifact, differs } => Answered::Reuse { artifact, differs },
            Self::Covered { artifacts } => Answered::Covered { artifacts },
            Self::Wait { attempt } => Answered::Wait { attempt },
            Self::Collect { attempt } => Answered::Collect { attempt },
            Self::Narrow { spans } => Answered::Narrow { spans },
            Self::Refused { refused, old } => Answered::Refused { refused, old },
        }
    }
}
