//! 做过没有、能不能发。
//!
//! 次序固定：授权还作不作数 → 旧结果能不能直接用 → 是不是正在发 → 上一次是不是结果不明 → 能不能发。

use std::collections::BTreeSet;

use ai7_protocol::{
    ids::{AttemptId, TaskId},
    ops::findings::Standing,
    work::{
        order::{AuthScope, GapWhy, Grant},
        status::{AttemptStage, Denial, Refusal, SendOutcome, UnknownWhy},
    },
};

use super::{Refused, limits};

/// 一件事现在的情形。要在登记外发的那个事务里取，取完马上判，判完马上登记。
#[derive(Debug, Clone, Copy)]
pub struct Ask<'a> {
    /// 替哪个任务问。
    pub task: TaskId,
    /// 编辑明确要重做（全部重读）：只有这个任务自己做出来的才算数。
    pub redo: bool,
    /// 工单里冻结的授权，和现在的。
    pub frozen: &'a Grant,
    pub now: &'a Grant,
    /// 现在的时刻，Unix 秒。只用来看来源过期没有。
    pub at: i64,
    /// 以前做成的那一份。
    pub kept: Option<&'a Kept>,
    /// 同一把**结果键**下的全部外发，先后不论。不能只取同一把发送键的：换了模型、换了服务商，
    /// 靠它才认得出上一次结果不明。
    pub sent: &'a [Sent],
    /// 编辑看过说明、同意重发的那几次。
    pub agreed: &'a [AttemptId],
}

/// 以前做成、合格的一份结果。先按结果键找；没有的，再找改稿以前对着同一处下的结论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    /// 真是按结果键找到的。
    pub same_key: bool,
    /// 哪个任务做的。
    pub task: TaskId,
    /// 里面用了哪几本书的材料。
    pub scope: AuthScope,
    /// 稿件改动以后还算不算数。空的是还没有比过。
    pub standing: Option<Standing>,
    /// 里面说的位置，在现在的稿件里都还指得准。
    pub placed: bool,
    /// 来源有效到什么时候，Unix 秒，到了这一刻就过期。没有期限的空着。
    pub valid_until: Option<i64>,
    /// 做它的技能后来退了版。
    pub rolled_back: bool,
}

/// 以前的一次外发。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sent {
    pub attempt: AttemptId,
    pub task: TaskId,
    /// 发送键也一样。
    pub same_send: bool,
    pub stage: AttemptStage,
    /// 有了回执的才有。该有而没有的，当作结果不明。
    pub outcome: Option<SendOutcome>,
    /// 结果不明的，是怎么不明的。
    pub why: Option<UnknownWhy>,
    /// 发它的那个进程已经不在了。
    pub sender_gone: bool,
    /// 替哪一次重发的。
    pub resends: Option<AttemptId>,
    pub answer: Answer,
}

/// 收到的应答取用过没有。没有应答的写 `Unread`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// 回执存下了，还没有取用。软件正好这时关掉的，重启后就是这样。
    Unread,
    /// 取用过了。
    Taken,
    /// 取用不了：格式不对。没能存成结果的都写它，不然会一直叫人再取。
    Malformed,
}

/// 判下来怎么办。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// 不发，直接用 [`Ask::kept`]。
    Reuse,
    /// 不发，同一件事正在发：订阅那一次，等它的回执。
    Wait {
        attempt: AttemptId,
    },
    /// 不发，应答已经在本机：把那一次的回执取来用。
    Collect {
        attempt: AttemptId,
    },
    /// 可以发。
    Send {
        /// 替哪一次重发，登记时照着写明。这时发送账按原来的键不给登记（见 `ai7_model::send::may_register`），
        /// 要另起一个键；空着的，原来的键就登记得上。
        resends: Option<AttemptId>,
        /// 有旧结果而没有用上的，为什么。
        not_reused: Option<Refused>,
    },
    Refused(Refused),
}

impl Verdict {
    /// 没有发的，是哪一种。记账用。
    pub fn denial(&self) -> Option<Denial> {
        match self {
            Self::Reuse | Self::Collect { .. } => Some(Denial::AlreadyDone),
            Self::Wait { .. } => Some(Denial::InFlight),
            Self::Send { .. } => None,
            Self::Refused(refused) => Some(refused.denial),
        }
    }
}

/// 这件事直接用旧结果，还是发，还是都不行。
pub fn decide(ask: &Ask<'_>) -> Verdict {
    if let Err(refused) = still_granted(ask.frozen, ask.now) {
        return Verdict::Refused(refused);
    }
    let not_reused = match ask.kept.map(|kept| reuse(kept, ask)) {
        None => None,
        Some(Old::Good) => return Verdict::Reuse,
        Some(Old::Wrong(refused)) => return Verdict::Refused(refused),
        Some(Old::Unfit(why)) => why,
    };

    // 重发过的，以重发的那一次为准；重发的那一次根本没有被受理的，原来的那一次还在，照旧看它。
    // 排好先后，免得同样的几次外发因为给的次序不同判出两样。
    let went = ask.sent.iter().filter(|one| !one.never_accepted());
    let replaced: BTreeSet<_> = went.filter_map(|one| one.resends).collect();
    let standing = |one: &&Sent| !replaced.contains(&one.attempt);
    let mut sent: Vec<&Sent> = ask.sent.iter().filter(standing).collect();
    sent.sort_by_key(|one| one.attempt);

    if let Some(one) = sent.iter().find(|one| one.is_out()) {
        return Verdict::Wait {
            attempt: one.attempt,
        };
    }
    let mut agreed = None;
    for one in &sent {
        let Some(why) = one.unclear() else { continue };
        if !ask.agreed.contains(&one.attempt) {
            return Verdict::Refused(Refused::told(Denial::ResultUnknown, why));
        }
        agreed = agreed.or(Some(one.attempt));
    }
    // 应答已经在本机的，先取来用，不管是哪个模型答的。
    if let Some(one) = sent.iter().find(|one| one.uncollected(ask)) {
        return Verdict::Collect {
            attempt: one.attempt,
        };
    }
    let mut again = agreed;
    for one in sent.iter().filter(|one| one.same_send && one.answered()) {
        if one.task == ask.task
            && let Some(refused) = one.no_use_asking(ask.sent)
        {
            return Verdict::Refused(refused);
        }
        again = again.or(Some(one.attempt));
    }
    Verdict::Send {
        resends: again,
        not_reused,
    }
}

/// 开工时冻结的授权，现在还作不作数。对不上的，旧结果不能用，也不能发。
fn still_granted(frozen: &Grant, now: &Grant) -> Result<(), Refused> {
    if frozen.revocation != now.revocation {
        return Err(Refused::told(Denial::RolledBack, GapWhy::RolledBack {}));
    }
    if !frozen.scope.0.is_subset(&now.scope.0) {
        return Err(Refused::told(Denial::OutsideGrant, GapWhy::OutsideGrant {}));
    }
    if frozen.epoch != now.epoch {
        return Err(Refused::told(Denial::GrantChanged, GapWhy::Withdrawn {}));
    }
    if frozen.round != now.round {
        return Err(Refused::told(
            Denial::GrantChanged,
            GapWhy::DraftReplaced {},
        ));
    }
    Ok(())
}

/// 旧结果怎么样。
enum Old {
    Good,
    /// 用不上，接着看能不能发。
    Unfit(Option<Refused>),
    /// 问得不对，不能照这样发。
    Wrong(Refused),
}

fn reuse(kept: &Kept, ask: &Ask<'_>) -> Old {
    // 编辑要重做，不是旧结果有什么不对。
    if ask.redo && kept.task != ask.task {
        return Old::Unfit(None);
    }
    let stale = Refused::unsaid(Denial::StaleResult);
    match (kept.same_key, kept.standing) {
        (_, Some(Standing::Keep)) | (true, None) => {}
        // 还没有比过：先在本机比，不花钱，比完再来。
        (false, None) => return Old::Wrong(stale),
        // 该照改动更新，却原样又问一遍：要换成带 `update` 的问法。
        (true, Some(Standing::Update)) => return Old::Wrong(stale),
        (false, Some(Standing::Update)) | (_, Some(Standing::Redo)) => {
            return Old::Unfit(Some(stale));
        }
    }
    let unfit = if kept.rolled_back {
        Refused::told(Denial::RolledBack, GapWhy::RolledBack {})
    } else if !kept.scope.0.is_subset(&ask.frozen.scope.0) {
        Refused::told(Denial::OutsideGrant, GapWhy::OutsideGrant {})
    } else if !kept.placed {
        Refused::told(Denial::StaleResult, GapWhy::Unplaced {})
    } else if kept.valid_until.is_some_and(|until| ask.at >= until) {
        stale
    } else {
        return Old::Good;
    };
    Old::Unfit(Some(unfit))
}

impl Sent {
    /// 正在发：发它的进程还在，回执还没有来。
    fn is_out(&self) -> bool {
        matches!(
            self.stage,
            AttemptStage::Registered | AttemptStage::MaybeSent
        ) && !self.sender_gone
    }

    /// 结果不明的，说给编辑的是哪一种。
    fn unclear(&self) -> Option<GapWhy> {
        match (self.stage, self.outcome) {
            (AttemptStage::MaybeSent, _) => Some(GapWhy::ResultUnknown {}),
            (AttemptStage::Received, None | Some(SendOutcome::Unknown)) => {
                Some(self.why.map_or(GapWhy::ResultUnknown {}, unknown))
            }
            _ => None,
        }
    }

    /// 服务商受理了，也答了：完整的，或者写到上限的半截。
    fn answered(&self) -> bool {
        self.stage == AttemptStage::Received
            && matches!(
                self.outcome,
                Some(SendOutcome::Completed | SendOutcome::Truncated)
            )
    }

    /// 肯定没有被受理：没有发，或者服务商明说不收。
    fn never_accepted(&self) -> bool {
        !self.is_out() && self.unclear().is_none() && !self.answered()
    }

    /// 应答在本机，还没有变成能用的结果。
    fn uncollected(&self, ask: &Ask<'_>) -> bool {
        let ours = !ask.redo || self.task == ask.task;
        let lost = self.outcome == Some(SendOutcome::Completed) && ask.kept.is_none();
        ours && self.answered()
            && match self.answer {
                Answer::Unread => true,
                Answer::Taken => lost,
                Answer::Malformed => false,
            }
    }

    /// 同一个任务里，原样再问也没有用的。换一个任务是编辑又要做一次，不受它限制。
    fn no_use_asking(&self, all: &[Sent]) -> Option<Refused> {
        if self.outcome == Some(SendOutcome::Truncated) {
            // 写到上限的，写完的几条已经存下：只补缺的那几处，不原样再问。
            let refusal = Refusal::Truncated;
            let why = GapWhy::Refused { refusal };
            return Some(Refused::told(Denial::AlreadyDone, why));
        }
        let bad = |one: &&Sent| {
            one.same_send
                && one.task == self.task
                && one.answered()
                && one.answer == Answer::Malformed
        };
        (all.iter().filter(bad).count() > limits::ASK_AGAIN)
            .then(|| Refused::told(Denial::SameError, GapWhy::BadAnswer {}))
    }
}

/// 说得清是怎么回事的，不说成“不知道”。服务商报错的状态码不在这里，由存着它的一方补上。
fn unknown(why: UnknownWhy) -> GapWhy {
    match why {
        UnknownWhy::KeyRejected => GapWhy::KeyRejected {},
        UnknownWhy::ModelMissing => GapWhy::ModelMissing {},
        UnknownWhy::WouldNotAnswer => GapWhy::WouldNotAnswer {},
        UnknownWhy::ProviderError => GapWhy::ProviderError { status: None },
        UnknownWhy::NotReadWhole => GapWhy::NotReadWhole {},
        UnknownWhy::NotConnected
        | UnknownWhy::NoEnding
        | UnknownWhy::AppStopped
        | UnknownWhy::Unreadable
        | UnknownWhy::WrongModel
        | UnknownWhy::ClientNotStarted
        | UnknownWhy::ClientRetried
        | UnknownWhy::ToolUsed
        | UnknownWhy::ClientOutOfQuota
        | UnknownWhy::ClientTooLong => GapWhy::ResultUnknown {},
    }
}
