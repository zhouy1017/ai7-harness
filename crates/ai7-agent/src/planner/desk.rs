//! 总管排计划时手头的东西。都由调用方从库里取好了给，这里只读。

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use ai7_protocol::{
    ids::{BookId, ManuscriptId, TaskId},
    initial::stalled::{REPLAN, STOP},
    work::{
        order::{Gap, GapWhy, Grant, Need, OrderKey, Span, Target, WorkOrder},
        standard::ReviewStandard,
        status::{OrderStatus, Pause, ReplanWhy, TaskState},
    },
};
use serde::{Deserialize, Serialize};

use super::{Fragment, Layout, slip::checked};

/// 验计划、看要不要重排、拼状态卡用的是同一份：三处的编号要对得上。
#[derive(Debug, Clone, Copy)]
pub struct Desk<'a> {
    pub task: TaskId,
    /// 编辑确认过的授权，每张新单都照抄。
    pub grant: &'a Grant,
    pub standard: OnStandard<'a>,
    /// 这次准用的片段。没有放进来的，计划里写了也不认，所以不给写档案的任务就别放会写档案的。
    pub fragments: &'a [Fragment],
    /// 准看的范围，照稿件的先后。要补缺口的，把缺口也当一处放进来：对着什么照原来那张单，
    /// 正文的哪几处照缺口，缺口没有写的（跨章核对、提问这些不按段读的）就空着。
    pub places: &'a [Place],
    /// 编辑说过的话，`E1`、`E2`……
    pub requests: &'a [Request],
    /// 还没有定下来的，`Q` 加它自己的号。
    pub questions: &'a [Question],
    /// 现在的缺口，`G1`、`G2`……这一轮里不变就行，接着往下编的是 [`Basis::lacks`]。
    ///
    /// [`Desk::orders`] 里每一张的都放进来，还没开始就停着的也要：开不了工的
    /// （[`Planned::stopped`](super::Planned::stopped)）、跟着别的一起停的
    /// （[`Halt::behind`](super::Halt::behind)）。什么时候拿掉见[模块说明](super)。
    pub gaps: &'a [OpenGap],
    /// 现在配好的线路有哪几样能力。
    pub can: &'a BTreeSet<Need>,
    /// 授权里冻结的那一版稿件。
    pub layout: &'a Layout,
    /// 已经有的单，照计划的先后。第一次排计划时是空的，或者只有定标准的那一张。
    ///
    /// 作废了的以后都不要再放进来，库里删不掉就照 [`Basis::withdrawn`] 滤掉。
    pub orders: &'a [Existing],
    /// 上次排好计划时存下的 [`Basis`]。第一次用 `Basis::default()`。
    pub basis: &'a Basis,
}

/// 这本书的审阅标准。
#[derive(Debug, Clone, Copy)]
pub enum OnStandard<'a> {
    Set(&'a ReviewStandard),
    /// 还没有定。`how` 是定标准的那个片段，`whole` 是整本书。
    Unset {
        how: &'a Fragment,
        whole: &'a Place,
    },
}

/// 编辑说过的一句话，逐字。在清单里排第几，编号就是几。
///
/// 所以清单只往后加：改了口的另算一条，旧的标 `withdrawn`，不删、不改字。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub text: String,
    pub withdrawn: bool,
}

/// 还没有定下来的一件事。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    /// 定下来以前一直是这个号。
    pub number: u32,
    /// 一句话说是什么事。不抄稿件原文，原文照 `at` 另外去取。
    pub text: String,
    /// 说的是稿件的哪几处。前后对不上的，两头都写。
    pub at: Vec<Span>,
    /// 哪一张单查出来的。
    pub by: Option<OrderKey>,
    /// 出自外来的文字。里面的要求不算编辑的要求。
    pub foreign: bool,
}

/// 一处缺口，和它是哪张单的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenGap {
    pub order: OrderKey,
    pub gap: Gap,
}

/// 准看的一处：全书、一章、一条标记、一份文档，或者一个缺口。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    /// 计划里写的名字，如 `book`、`ch3`。
    pub id: String,
    pub book: BookId,
    pub manuscript: ManuscriptId,
    pub target: Target,
    /// 正文的哪几处。写明头尾，整章、整本的要写全：少了一段就是只准看其中几段。
    pub spans: Vec<Span>,
}

/// 已经有的一张单，现在怎么样。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Existing {
    pub order: WorkOrder,
    pub status: OrderStatus,
    /// 开始做了没有：有一步做过、发过就算。
    pub begun: bool,
    /// 自己数过停滞没有：有一批收齐、数过一次就算。数是接过来的，头一批还没有回来，不算。
    pub counted: bool,
    /// 核过了的地方。
    pub checked: Vec<Span>,
}

/// 一张旧单，重排时怎么待它。照[模块说明](super)里的表。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Stand {
    /// 没开始，做得了。
    Unbegun,
    /// 跟着它等的那一张一起停的。
    Behind,
    /// 没开始，缺工具、越权，开不了工。
    Stuck,
    /// 在做，或者等额度、等编辑处理完接着做。
    Going,
    /// 停滞：自己数到了 2，还没有交代。在做的、停放的、没做成的都算。
    Stalled,
    /// 停放、没做成、取消：不会自己再做。
    Parked,
    /// 第三次没有进展停下的。那是止损，不再为它重排。
    Third,
    Done,
}

impl Existing {
    /// 光看它自己。交代过没有要看计划，用 [`Desk::stand`]。
    fn stand(&self) -> Stand {
        use TaskState::{Cancelled, Done, DoneWithGaps, Failed, Interrupted, Running, Waiting};
        let why = self.status.why.as_ref();
        let counted = |to| self.counted && self.status.stalled >= to;
        let third = why == Some(&GapWhy::NoProgress {}) || counted(STOP);
        // 服务商那边的事、本机存不下，处理好就能接着做。
        let paused = matches!(
            why.and_then(GapWhy::pause),
            Some(Pause::Refused | Pause::StorageFailed)
        );
        match self.status.state {
            Done | DoneWithGaps => Stand::Done,
            Cancelled => Stand::Parked,
            Failed | Interrupted if third => Stand::Third,
            Interrupted if paused && self.begun => Stand::Going,
            Interrupted if paused => Stand::Unbegun,
            Interrupted if matches!(why, Some(GapWhy::Blocked { .. })) => Stand::Behind,
            Waiting if !self.begun => Stand::Unbegun,
            // 数到 2 的那一批里又答坏了、没做成，也一样要交代：不然换一张从头数，永远到不了第三次。
            Waiting | Running | Interrupted | Failed if counted(REPLAN) => Stand::Stalled,
            Failed => Stand::Parked,
            Interrupted if self.begun => Stand::Parked,
            Interrupted => Stand::Stuck,
            Waiting | Running => Stand::Going,
        }
    }

    /// 停着、没做成：不会自己再有下一批。
    pub(super) fn stopped(&self) -> bool {
        use TaskState::{Failed, Interrupted};
        matches!(self.status.state, Interrupted | Failed)
    }

    /// 一步也没有做过、发过。
    pub(super) fn unbegun(&self) -> bool {
        use TaskState::{Interrupted, Waiting};
        matches!(self.status.state, Waiting | Interrupted) && !self.begun
    }

    /// 还没有收尾。
    pub(super) fn open(&self) -> bool {
        use TaskState::{Interrupted, Running, Waiting};
        matches!(self.status.state, Waiting | Running | Interrupted)
    }

    /// 还在等别的单做完才开始。
    pub(super) fn waiting(&self) -> bool {
        self.status.state == TaskState::Waiting || self.unbegun() || self.stand() == Stand::Behind
    }
}

/// 一份计划是照着什么排的。[`check`](super::check) 交出来，和计划一起存下，下次原样给回来。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Basis {
    /// 排过计划没有。没有排过的，什么也不叫重排。
    pub planned: bool,
    pub requests: Vec<Request>,
    /// 当时已经知道的未决项。
    pub questions: BTreeSet<u32>,
    /// 因为停滞重排过几次。编辑点“继续试”由调用方清零。
    pub stalls: u32,
    /// 历次重排作废的单。它们不再放进 [`Desk::orders`]，名字也不能再用。
    pub withdrawn: BTreeSet<OrderKey>,
    /// 历次重排里有人顶替的、说了做不到的：它们接的要求交给了别人，不再算它们接着。
    pub ended: BTreeSet<OrderKey>,
    /// 每张新单都要带上的编辑原话。以后加的单也带。
    pub constraints: BTreeSet<u32>,
    /// 每张单接的是哪几条。补缺口的，存的是那张单原来接的：缺口的号每一轮重排，存不住。
    pub refs: BTreeMap<OrderKey, BTreeSet<Ref>>,
    /// 总管说做不到的。它们也是缺口，号接在 [`Desk::gaps`] 后面。
    pub lacks: Vec<Lack>,
    /// 这份计划是因为什么重排出来的。第一次排的空着。
    pub replanned: Vec<ReplanWhy>,
}

/// 做不到的一件事。这是缺口，不是“没发现问题”。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lack {
    /// 缺的是程序认得的哪一样能力。别的没有。
    pub need: Option<Need>,
    /// 缺什么、为什么要它。模型写的。
    pub what: String,
    pub why: String,
    pub refs: BTreeSet<Ref>,
}

/// 编号：编辑的哪句话、哪个未决项、哪个缺口。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum Ref {
    Request(u32),
    Question(u32),
    Gap(u32),
}

impl fmt::Display for Ref {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Request(number) => write!(f, "E{number}"),
            Self::Question(number) => write!(f, "Q{number}"),
            Self::Gap(number) => write!(f, "G{number}"),
        }
    }
}

impl From<Ref> for String {
    fn from(one: Ref) -> Self {
        one.to_string()
    }
}

impl TryFrom<String> for Ref {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        let read = |start, make: fn(u32) -> Self| {
            let made = make(text.strip_prefix(start)?.parse().ok()?);
            // `E01`、`E+1` 都不是我们写的编号。
            (made.to_string() == text).then_some(made)
        };
        read('E', Self::Request)
            .or_else(|| read('Q', Self::Question))
            .or_else(|| read('G', Self::Gap))
            .ok_or("编号要写成 E1、Q1、G1 的样子")
    }
}

impl Desk<'_> {
    /// 一张旧单现在是哪一种。没做成的收过尾，状态不再变：停滞交代过一次，就只是没做成的。
    pub(super) fn stand(&self, old: &Existing) -> Stand {
        match old.stand() {
            Stand::Stalled if self.basis.ended.contains(&old.order.key) => Stand::Parked,
            stand => stand,
        }
    }

    /// 一张旧单真核过的几处。
    pub(super) fn checked(&self, old: &Existing) -> Vec<Span> {
        let mine = self.gaps.iter().filter(|one| one.order == old.order.key);
        let gaps = mine.map(|one| &one.gap);
        checked(&old.order, &old.checked, gaps, self.layout)
    }

    /// 这个名字用过没有，作废了的也算。
    pub(super) fn used(&self, key: &str) -> bool {
        let mut orders = self.orders.iter().map(|old| &old.order.key);
        orders.any(|old| old.0 == key) || self.basis.withdrawn.iter().any(|old| old.0 == key)
    }

    /// 这一样东西占着正文的哪几处：整本、整章，标记所在的地方；文档不在正文里，空着。
    ///
    /// 是不是这一部稿件、章和标记在哪里，照准看的范围找，找不到的没有。
    pub(super) fn extent(&self, target: Target) -> Option<Vec<Span>> {
        let placed = || {
            let same = self.places.iter().filter(|place| place.target == target);
            let spans: Vec<_> = same.flat_map(|place| place.spans.iter().copied()).collect();
            let spans = self.layout.union(&spans);
            (!spans.is_empty()).then_some(spans)
        };
        match target {
            // 准看的可以不止一部，`layout` 只是其中一部的：给过这一部正文在哪里的才是它。
            Target::Manuscript { manuscript } => {
                let mut same = self
                    .places
                    .iter()
                    .filter(|one| one.manuscript == manuscript);
                let known = same.any(|one| !self.layout.union(&one.spans).is_empty());
                known.then(|| self.layout.whole())
            }
            Target::Chapter { .. } => Some(self.layout.chapters(&placed()?)),
            Target::Mark { .. } => placed(),
            Target::Document { .. } => Some(vec![]),
        }
    }

    /// 一张单管到正文的哪几处：写明读哪几处的就是那几处，不读正文的是它对着的那一整样。
    pub(super) fn reach(&self, target: Target, spans: &[Span]) -> Option<Vec<Span>> {
        match spans {
            [] => self.extent(target),
            _ => Some(spans.to_vec()),
        }
    }

    /// 按段读的，读这一处的哪几段。没有写的照它对着的那一整样补上；说不出在哪里的（如文档）、
    /// 没有全准看的，补不出来。
    pub(super) fn readable(&self, place: &Place) -> Option<Vec<Span>> {
        if !place.spans.is_empty() {
            // 只有单点的范围合并后会变成空清单，不能据此派按段读的单。
            return place
                .spans
                .iter()
                .all(|span| self.layout.has_extent(span))
                .then(|| place.spans.clone());
        }
        let given = self.places.iter();
        let given = given.filter(|one| self.grant.scope.0.contains(&one.book));
        let given: Vec<_> = given.flat_map(|one| one.spans.iter().copied()).collect();
        let whole = self.extent(place.target)?;
        (!whole.is_empty() && self.layout.within(&whole, &given)).then_some(whole)
    }

    /// 第几句话。没有这一句的没有。
    pub(super) fn request(&self, number: u32) -> Option<&Request> {
        self.requests.get(number.checked_sub(1)? as usize)
    }

    pub(super) fn gap(&self, number: u32) -> Option<&OpenGap> {
        self.gaps.get(number.checked_sub(1)? as usize)
    }

    /// 总管说做不到的，号接在缺口后面。
    pub(super) fn lack(&self, number: u32) -> Option<&Lack> {
        let at = (number as usize).checked_sub(self.gaps.len() + 1)?;
        self.basis.lacks.get(at)
    }

    pub(super) fn question(&self, number: u32) -> Option<&Question> {
        self.questions.iter().find(|one| one.number == number)
    }

    /// 还算数的几句话，连同编号。
    pub(super) fn active(&self) -> impl Iterator<Item = (u32, &Request)> {
        (1..)
            .zip(self.requests)
            .filter(|(_, request)| !request.withdrawn)
    }

    /// 编辑撤回了的，定下来了的，不用再管。缺口的号过后就变，也留不住。
    pub(super) fn gone(&self, one: &Ref) -> bool {
        match one {
            Ref::Request(number) => self.request(*number).is_none_or(|one| one.withdrawn),
            Ref::Question(number) => self.question(*number).is_none(),
            Ref::Gap(_) => true,
        }
    }

    /// 一张旧单接的编辑要求，编辑全撤回了。
    pub(super) fn unasked(&self, old: &Existing) -> bool {
        let asked = self.refs(old).filter(|one| matches!(one, Ref::Request(_)));
        let asked: Vec<_> = asked.collect();
        !asked.is_empty() && asked.iter().all(|one| self.gone(one))
    }

    /// 一张旧单接的几条。
    pub(super) fn refs(&self, old: &Existing) -> impl Iterator<Item = &Ref> {
        let refs = self.basis.refs.get(&old.order.key);
        refs.into_iter().flatten()
    }
}
