//! 做过没有、能不能发。
//!
//! 次序固定：授权还作不作数 → 旧结果能不能直接用 → 是不是正在发 → 上一次是不是结果不明 → 能不能发。

use std::{collections::BTreeMap, iter};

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
    /// 问的是哪件事，见 [`Keys::purpose`](super::Keys)。
    pub purpose: &'a str,
    /// 正文以外凭的是什么，见 [`Keys::grounds`](super::Keys)。
    pub grounds: &'a str,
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
    ///
    /// 换了分窗、改了稿的那几次，结果键也不同，由 [`guard`](crate::guard) 照步骤号另找，用同一套另判一遍。
    pub sent: &'a [Sent],
    /// 编辑看过说明、同意重发的那几次。
    pub agreed: &'a [AttemptId],
}

/// 以前做成、合格的一份结果。先按结果键找；没有的，再找同一个目的、改稿以前对着同一处下的结论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    /// 真是按结果键找到的。
    pub same_key: bool,
    /// 当时的 [`Keys::purpose`](super::Keys)。和这一次的不同，就是另一件事的结果，当作没有。
    pub purpose: String,
    /// 当时的 [`Keys::grounds`](super::Keys)。
    pub grounds: String,
    /// 哪个任务做的。
    pub task: TaskId,
    /// 里面用了哪几本书的材料。
    pub scope: AuthScope,
    /// 稿件改动以后还算不算数。空的是还没有比过。
    ///
    /// 照它的整份输入表比，正文以外凭的东西变了没有也在内：那些变了这里只当作还是那件事，不另外拦。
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
    /// 发送键也一样。重发不另起一个键，用的还是原来那一个。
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
    /// 取用不了，可是编辑后来点过“继续试”：不再取它，也不再算进重问过几次。
    Passed,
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
        /// 替哪一次重发。不另起一个键：登记时用原来的发送键，次数加一，把它写进 `attempts.resends`。
        /// 不写明，发送账不给登记；空着的，一定登记得上。
        resends: Option<AttemptId>,
        /// 有旧结果而没有用上的，为什么。
        not_reused: Option<Refused>,
        /// 整份发，不许裁，原样交给 [`Checked::cut`](super::Checked::cut)。编辑要重做，或者旧结果作废了：
        /// 以前核过的地方也就不算核过。只因为改了几段、要照改动更新的不在内，没有改的段落还算。
        whole: bool,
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
    let old = old(ask);
    let missing = matches!(old, Old::Missing);
    let (not_reused, void) = match old {
        Old::Missing => (None, false),
        Old::Good => return Verdict::Reuse,
        Old::Wrong(refused) => return Verdict::Refused(refused),
        Old::Edited => (Some(NEEDS_UPDATE), false),
        Old::Void(why) => (why, true),
    };

    // 没有被受理的几次什么也没有留下，不看；它们替的那一次还在，照旧看那一次。
    // 排好先后，免得同样的几次外发因为给的次序不同判出两样。
    let mut went: Vec<&Sent> = ask.sent.iter().collect();
    went.retain(|one| !one.never_accepted());
    went.sort_by_key(|one| one.attempt);
    // 重发过的，以重发的那一次为准。
    let mut replaced = BTreeMap::new();
    for one in &went {
        if let Some(first) = one.resends {
            replaced.insert(first, one.attempt);
        }
    }
    let mut sent = went.clone();
    sent.retain(|one| !replaced.contains_key(&one.attempt));

    if let Some(one) = sent.iter().find(|one| one.is_out()) {
        return Verdict::Wait {
            attempt: one.attempt,
        };
    }
    let mut agreed = None;
    for one in &sent {
        let Some(why) = one.unclear() else { continue };
        if !one.same_send || !ask.agreed.contains(&one.attempt) {
            return Verdict::Refused(Refused::told(Denial::ResultUnknown, why));
        }
        agreed = agreed.or(Some(one.attempt));
    }
    // 应答已经在本机的，先取来用，不管是哪个模型答的。
    if let Some(one) = sent.iter().find(|one| one.uncollected(ask, missing)) {
        return Verdict::Collect {
            attempt: one.attempt,
        };
    }
    // 同意只管仍在等处理的原请求。迟到的回执可以取，不能再据此登记一次。
    // 全部确定未受理时，发送键仍空着。只认得出本键的旧号才忽略它们，照常登记，不记代重发。
    let only_unaccepted = went.is_empty()
        && ask.agreed.iter().all(|id| {
            ask.sent
                .iter()
                .any(|one| one.same_send && one.attempt == *id)
        });
    if !ask.agreed.is_empty() && agreed.is_none() && !only_unaccepted {
        return Verdict::Refused(Refused::told(
            Denial::ResultUnknown,
            GapWhy::ResultUnknown {},
        ));
    }
    for one in sent.iter().filter(|one| {
        one.answered()
            && (one.same_send
                || (one.answer == Answer::Taken && one.outcome == Some(SendOutcome::Truncated)))
    }) {
        if one.task == ask.task
            && let Some(refused) = one.no_use_asking(ask.sent)
        {
            return Verdict::Refused(refused);
        }
    }
    // 原来的键用过一次就一直占着，哪怕那一次后来由别的模型重发了。顺着找到最后作数的那一次，替它重发。
    let last = |one: &Sent| {
        // 只有这么多次，数到头为止：记乱了、互相替来替去的，也停得下来。
        let chain = iter::successors(Some(one.attempt), |at| replaced.get(at).copied());
        chain.take(went.len()).last()
    };
    let taken = went.iter().filter(|one| one.same_send);
    Verdict::Send {
        resends: agreed.or_else(|| taken.filter_map(|one| last(one)).min()),
        not_reused,
        whole: ask.redo || void,
    }
}

/// 开工时冻结的授权，现在还作不作数。对不上的，旧结果不能用，也不能发。
pub(crate) fn still_granted(frozen: &Grant, now: &Grant) -> Result<(), Refused> {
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

impl Kept {
    /// 它核过的地方现在还算不算核过。从库里排 [`Checked`](super::Checked) 时，只放答“算”的那些结果的。
    ///
    /// 和 [`decide`] 判旧结果是同一套，还没有比过的不算。改过的段落不用管，`Checked` 自己认得出来。
    pub fn still_counts(&self, ask: &Ask<'_>) -> bool {
        let ask = Ask {
            kept: Some(self),
            ..*ask
        };
        matches!(old(&ask), Old::Good | Old::Edited)
    }
}

const NEEDS_UPDATE: Refused = Refused::told(Denial::StaleResult, GapWhy::OldNotUpdated {});
const MUST_REDO: Refused = Refused::told(Denial::StaleResult, GapWhy::MustRedo {});

/// 旧结果怎么样。
enum Old {
    /// 这件事没有旧结果。
    Missing,
    Good,
    /// 改了几段，要照改动更新。没有改的段落还算核过。
    Edited,
    /// 作废了，它核过的地方也不算。编辑要重做的不说为什么：不是旧结果有什么不对。
    Void(Option<Refused>),
    /// 问得不对，不能照这样发。
    Wrong(Refused),
}

fn old(ask: &Ask<'_>) -> Old {
    // 另一件事的结果：换了问的话、标准、技能版本，或者是另一票。
    let Some(kept) = ask.kept.filter(|kept| kept.purpose == ask.purpose) else {
        return Old::Missing;
    };
    if ask.redo && kept.task != ask.task {
        return Old::Void(None);
    }
    match (kept.same_key, kept.standing) {
        // 还没有比过：先在本机比，不花钱，比完再来。
        (false, None) => {
            return Old::Wrong(Refused::told(Denial::StaleResult, GapWhy::NotCompared {}));
        }
        // 该照改动更新，却原样又问一遍：要换成带 `update` 的问法。
        (true, Some(Standing::Update)) => return Old::Wrong(NEEDS_UPDATE),
        _ => {}
    }
    let void = if kept.rolled_back {
        Refused::told(Denial::RolledBack, GapWhy::RolledBack {})
    } else if !kept.scope.0.is_subset(&ask.frozen.scope.0) {
        Refused::told(Denial::OutsideGrant, GapWhy::OutsideGrant {})
    } else if kept.valid_until.is_some_and(|until| ask.at >= until) {
        Refused::told(Denial::StaleResult, GapWhy::SourceStale {})
    } else {
        match kept.standing {
            Some(Standing::Redo) => MUST_REDO,
            // 正文以外凭的东西也变了：没有改过的段落一样要重查，裁剪看不出来。
            Some(Standing::Update) if kept.grounds != ask.grounds => MUST_REDO,
            // 要更新的不看位置：改过的段落里那几条本来就指不准，反正要重查。
            Some(Standing::Update) => return Old::Edited,
            _ if !kept.placed => Refused::told(Denial::StaleResult, GapWhy::Unplaced {}),
            _ => return Old::Good,
        }
    };
    Old::Void(Some(void))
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
    pub(crate) fn answered(&self) -> bool {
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

    /// 应答在本机，还没有变成能用的结果。`missing` 是这件事一份旧结果也没有。
    fn uncollected(&self, ask: &Ask<'_>, missing: bool) -> bool {
        let ours = !ask.redo || self.task == ask.task;
        let lost = self.outcome == Some(SendOutcome::Completed) && missing;
        ours && self.answered()
            && match self.answer {
                Answer::Unread => true,
                Answer::Taken => lost,
                Answer::Malformed | Answer::Passed => false,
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
