//! 额度用尽以后到点自动继续，只算不做的那一半：不写库，不起定时器，不外发，不看钟。
//!
//! 一份计划怎么走，全在 [`step`] 里。纵着是出了什么事，横着是计划现在的样子：
//!
//! | | 没有，或者结束了 | 已排程 | 触发中 | 已取消 |
//! |---|---|---|---|---|
//! | 定时、巡查 | 不理 | 到点抢到；错过太久停；总开关关着就取消 | 不理 | 不理 |
//! | 编辑点现在就继续 | 另开一次 | 抢到 | 答：已经在试 | 试一次，计划不动 |
//! | 复查完 | 编辑点的才发，不发就答为什么 | 同“没有” | 发；占着就等，等过宽限停；变了停 | 同“没有” |
//! | 探路有了结局 | 编辑点的才接上，或者新排 | 同触发中 | 接上、改期或者停 | 编辑点的才接上；计划只改时间 |
//! | 平常的一条被拒 | 三个条件齐了新排 | 只留一个时间 | 不动 | 只改时间 |
//! | 编辑取消 | 答：没有计划 | 取消 | 取消 | 不变 |
//! | 编辑恢复 | 答：没有计划 | 不变 | 不变 | 排上；总开关关着就答 |
//! | 总开关关了 | 不变 | 取消 | 取消；编辑点的那一次照样试完 | 不变 |
//! | 任务不等它了 | 不变 | 停 | 停 | 不变 |
//! | 重启接手 | 不变 | 不变 | 看那次尝试到了哪一步 | 不变 |
//!
//! 编辑点的那一次，中途计划停了、取消了、重新排过，都照样试完，不成的告诉他为什么。定时、巡查的，
//! 计划停了、取消了就作罢。
//!
//! 任务已经不要了，才回来的结局（`wanted` 填否），一律照“任务不等它了”那一行办：不接上，也不新排。
//!
//! 用的时候：
//!
//! 1. 一个事务里做完：读那一行和要对的几样（授权、稿次、任务还要不要、还剩什么），过一遍 [`step`]，照
//!    [`Turn::write`] 写那一行；得了 [`Then::Resume`]、[`Then::Halt`] 的，任务那一行也在这里改。写稳了，
//!    才派发、复查、发、答复编辑。计划和任务分两次写，中间断电，就成了计划说接上了、任务还停着，以后
//!    没有谁再叫它。
//! 2. 引出这件事的那次改动，也在这个事务里：[`Event::Refused`]、[`Event::Probed`] 的回执落盘；
//!    [`Event::TakeOver`] 的那次尝试记成“结果不明”；[`Event::GiveUp`] 的任务取消、做完、换线路；
//!    [`Event::SwitchOff`] 的开关存下。
//! 3. 重启后先给每一份“触发中”的过 [`Event::TakeOver`]，再开始巡查。
//! 4. 抢分两步。先读着过一遍，得了 [`Then::Go`] 的交给 [`pick()`]，选中的占住内存里那把同池的锁；再照
//!    第 1 条重过一遍。没写成，或者拿到的不是 [`Then::Go`]、[`Then::Send`]、[`Then::CheckAgain`]，就把锁
//!    放掉，等着的几个再选一次，见 [`Reply::Share`]。
//! 5. 一个任务同时只有一路，在试的、在等同池的都算，拿着一张凭条走到有结局。这时又来敲门的，得了
//!    [`Then::Go`] 也不写库，不另开，凭条扔掉；是编辑点的，把那一路的凭条换成 [`Ticket::asked`]。
//!    看有没有一路、换凭条、拿凭条过 [`step`]，要在同一把锁里，不然刚好在有结局那一刻点的会漏掉。
//! 6. 没有结束的每一份各有一个 [`Countdown`]，到没到点由它数，不拿系统时间直接比。
//!
//! 重置时间只从真实的回执里来（[`Ending`]）：额度快照和用量日志递不进来。

mod clock;
mod ending;
mod limits;
mod pick;
mod recheck;
#[cfg(test)]
mod tests;

use ai7_model::send::{Outcome, Refusal, Stage, UnknownReason};
use ai7_protocol::work::{
    order::GapWhy,
    status::{PlanState, PlanStopped},
};

pub use clock::{Countdown, Now};
pub use ending::Ending;
use ending::{Verdict, WINDOW};
pub use pick::{Claim, Reply, pick, shared};
pub use recheck::{Checked, Client, Frozen, Local, Revocation, recheck};

/// 一份计划里会变的几样。冻结的几样另在 [`Frozen`]，排上以后不变。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub standing: Standing,
    /// 等的是哪个额度池，或者官方客户端的哪个登录。探路的锁按它分，探路用的也是它的账号，不另挑。
    pub pool: String,
    /// 服务商说的重置时间，Unix 秒。
    pub resets_at: i64,
    /// 得知这个重置时间的那一刻，Unix 秒。不用另存一列：就是计划记着的那次尝试，回执到的时刻。
    /// 所以它变了，记着的尝试也换成这一次的；没变就不换。
    pub since: i64,
    /// 改过几次期。
    pub rescheduled: u32,
    /// 连着几次到点都没有进展：没有一条请求拿到完整的回执。
    pub idle: u32,
}

/// 计划走到了哪一步。和 [`PlanState`] 一一对着，只是把各自要带的带上了。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Standing {
    Scheduled,
    /// 正在试的是哪个进程。
    Triggering {
        process: String,
    },
    Done,
    Cancelled,
    Stopped(PlanStopped),
}

impl Standing {
    pub const fn state(&self) -> PlanState {
        match self {
            Self::Scheduled => PlanState::Scheduled,
            Self::Triggering { .. } => PlanState::Triggering,
            Self::Done => PlanState::Done,
            Self::Cancelled => PlanState::Cancelled,
            Self::Stopped(_) => PlanState::Stopped,
        }
    }
}

/// 谁来敲的门。同时来的，排在前面的先。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum By {
    /// 编辑点了“现在就继续”。
    Editor,
    /// 精确定时器。
    Timer,
    /// 每分钟的巡查。
    Patrol,
}

/// 抢到以后拿着的凭条，一直带到这一次有了结局。只在内存里，只有 [`step`] 开得出来。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticket {
    by: By,
    /// 是到点以后试的。到点以前、没有在排的计划时，编辑自己点的，没有进展不算次数。
    due: bool,
}

impl Ticket {
    /// 这一路还没有结局，编辑也点了“现在就继续”：从这时起算他点的，不管 [`step`] 答的是
    /// [`Then::Go`] 还是 [`No::AlreadyTrying`]。
    ///
    /// 不换的话，他再取消自动继续、关总开关，或者早就取消了、关了的，成了也不接上，没有人告诉他。
    pub const fn asked(self) -> Self {
        Self {
            by: By::Editor,
            ..self
        }
    }
}

/// 出了什么事。
#[derive(Debug, Clone, Copy)]
pub enum Event<'a> {
    /// 定时器到了、巡查到了，或者编辑点了“现在就继续”。没有在排的计划，编辑点“接着做”也是它。
    Knock {
        by: By,
        /// [`Countdown::late`] 给的。没有在排的计划就不看它。
        late: i64,
        switch_on: bool,
    },
    /// 本机复查完了。等着的几个后来选中了，也从这里进，见 [`Reply::Share`]。
    Checked {
        found: Checked,
        ticket: Ticket,
        late: i64,
    },
    /// 探路有了结局，或者能共用同池那一条的结局（[`shared`]）。
    Probed {
        ending: Ending<'a>,
        ticket: Ticket,
        /// 任务还要不要做下去，同 [`Local::wanted`]。取消了、叫停了、做完了的填否。
        wanted: bool,
        /// 除了这一条，还有没有能接着做的。同 [`Local::left`]。
        left: bool,
        switch_on: bool,
    },
    /// 任务里平常的一条（不是探路）没有做成，要停下。
    Refused {
        ending: Ending<'a>,
        /// 同 [`Event::Probed`] 的。
        wanted: bool,
        switch_on: bool,
    },
    /// 编辑取消自动继续。
    Cancel,
    /// 编辑恢复自动继续。
    Restore { switch_on: bool },
    /// 编辑关了总开关。每一份计划都过一遍。自己在试的也停：没有发的不发了，发出去的有了结局也不接着做；
    /// 编辑点的那一次照样试完。打开的时候不用过：取消了的不悄悄重开。
    SwitchOff,
    /// 任务不再等它了：取消了、叫停了、做完了、换了线路。写上是哪一样。
    ///
    /// 换了线路的，旧线路上还没有回来的先退订，迟到的结局不再交进来。
    GiveUp(PlanStopped),
    /// 重启后，每一份“触发中”的都过一遍。探路的那一支没有交回结局就没了，也用它。
    TakeOver {
        /// 原来在试的那一个确实不在了。拿不准就填否，什么也不动。
        gone: bool,
        /// 那一次探路，盘上记到了哪一步。没有登记过的空着。
        probe: Option<&'a Stage>,
        /// 那一次的回执是什么时候到的，Unix 秒。没有回执就不看它。
        received_at: i64,
        /// 同 [`Event::Probed`] 的。
        wanted: bool,
        /// 除了那一条，还有没有能接着做的。同 [`Local::left`]。
        left: bool,
        switch_on: bool,
    },
}

/// 库里那一行怎么写。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Write {
    /// 不写。
    Keep,
    /// 改这一行。
    Update(Plan),
    /// 另开一行，旧的不动。
    Insert(Plan),
}

/// 写稳以后做什么。只有任务那一行不等写稳：[`Resume`](Self::Resume)、[`Halt`](Self::Halt) 说的，
/// 和计划在同一个事务里改。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Then {
    Nothing,
    /// 抢到了：先 [`recheck()`]，交回 [`Event::Checked`]。
    ///
    /// 计划还是“触发中”的，照存着的 [`Frozen`] 查；别的是编辑另开一次，照现在的重新冻结。
    Go(Ticket),
    /// 复查过了：只发一条，交回 [`Event::Probed`]。
    Send,
    /// 账号被占着：锁不放，过一会儿再查一遍。
    CheckAgain,
    /// 接上了。任务那一行转“进行中”；写稳以后恢复并发，接着做没有做完的。
    Resume,
    /// 停着。任务那一行是“已中断”，“为什么”换成这个。
    Halt(GapWhy),
    /// 没有照编辑说的做，答复为什么。
    Refuse(No),
}

/// 为什么没有照编辑说的做。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum No {
    /// 已经在试了，等结果就行。那一路从此也算他点的，见 [`Ticket::asked`]。
    AlreadyTrying,
    /// 账号正在登录、升级，或者被别的任务占着。
    Busy,
    /// 本机这一侧变了，接着做不了。
    Changed(PlanStopped),
    /// 总开关关着，要先打开。
    SwitchedOff,
    /// 没有在排的计划。
    NoPlan,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Turn {
    pub write: Write,
    pub then: Then,
}

/// 出了一件事，计划怎么走。
///
/// `plan` 是这个任务最近的一份，没有就空着；`me` 是现在这个进程的代号。
pub fn step(plan: Option<&Plan>, me: &str, event: &Event<'_>) -> Turn {
    if let Event::Probed { wanted: false, .. }
    | Event::Refused { wanted: false, .. }
    | Event::TakeOver { wanted: false, .. } = event
    {
        return give_up(plan, PlanStopped::GrantChanged);
    }
    match *event {
        Event::Knock {
            by,
            late,
            switch_on,
        } => knock(plan, me, by, late, switch_on),
        Event::Checked {
            found,
            ticket,
            late,
        } => checked(plan, me, found, ticket, late),
        Event::Probed {
            ending,
            ticket,
            wanted: _,
            left,
            switch_on,
        } => probed(plan, me, &ending, ticket, left, switch_on),
        Event::Refused {
            ending,
            wanted: _,
            switch_on,
        } => refused(plan, &ending, switch_on),
        Event::Cancel => match open(plan) {
            None => no(No::NoPlan),
            Some((plan, Open::Scheduled | Open::Triggering(_))) => {
                update(plan.now(Standing::Cancelled), Then::Nothing)
            }
            Some((_, Open::Cancelled)) => keep(Then::Nothing),
        },
        Event::Restore { switch_on } => match open(plan) {
            None => no(No::NoPlan),
            Some((_, Open::Scheduled | Open::Triggering(_))) => keep(Then::Nothing),
            Some((_, Open::Cancelled)) if !switch_on => no(No::SwitchedOff),
            // 编辑过问了，没有进展的次数从头数。
            Some((plan, Open::Cancelled)) => {
                let restored = Plan {
                    standing: Standing::Scheduled,
                    idle: 0,
                    ..plan.clone()
                };
                update(restored, Then::Nothing)
            }
        },
        Event::SwitchOff => match open(plan) {
            Some((plan, Open::Scheduled | Open::Triggering(_))) => {
                update(plan.now(Standing::Cancelled), Then::Nothing)
            }
            None | Some((_, Open::Cancelled)) => keep(Then::Nothing),
        },
        Event::GiveUp(why) => give_up(plan, why),
        Event::TakeOver {
            gone,
            probe,
            received_at,
            wanted: _,
            left,
            switch_on,
        } => match open(plan) {
            Some((plan, Open::Triggering(_))) if gone => {
                take_over(plan, probe, received_at, left, switch_on)
            }
            None | Some((_, Open::Scheduled | Open::Triggering(_) | Open::Cancelled)) => {
                keep(Then::Nothing)
            }
        },
    }
}

/// 还没有结束的几种。
enum Open<'a> {
    Scheduled,
    /// 哪个进程在试。
    Triggering(&'a str),
    Cancelled,
}

/// 没有计划、已经结束的，都是空的：这两种在哪里都一样办。
fn open(plan: Option<&Plan>) -> Option<(&Plan, Open<'_>)> {
    let plan = plan?;
    let open = match &plan.standing {
        Standing::Scheduled => Open::Scheduled,
        Standing::Triggering { process } => Open::Triggering(process),
        Standing::Cancelled => Open::Cancelled,
        Standing::Done | Standing::Stopped(_) => return None,
    };
    Some((plan, open))
}

const fn keep(then: Then) -> Turn {
    Turn {
        write: Write::Keep,
        then,
    }
}

const fn no(why: No) -> Turn {
    keep(Then::Refuse(why))
}

const fn update(plan: Plan, then: Then) -> Turn {
    Turn {
        write: Write::Update(plan),
        then,
    }
}

impl Plan {
    /// 到这一刻继续，比重置晚一点。
    pub const fn continue_at(&self) -> i64 {
        self.resets_at.saturating_add(limits::AFTER_RESET)
    }

    /// 账号被占着时，最晚等到这一刻。
    pub const fn grace_until(&self) -> i64 {
        self.continue_at().saturating_add(limits::GRACE)
    }

    fn now(&self, standing: Standing) -> Self {
        Self {
            standing,
            ..self.clone()
        }
    }

    /// 换成这一次回执说的时间。
    fn told(&self, ending: &Ending<'_>, resets_at: i64) -> Self {
        Self {
            pool: ending.pool.to_owned(),
            resets_at,
            since: ending.received_at,
            ..self.clone()
        }
    }

    /// 再等下一次到点。总开关关着就不排，次数到了就停。
    fn again(self, switch_on: bool) -> Self {
        let standing = if !switch_on {
            Standing::Cancelled
        } else if self.idle >= limits::IDLE_BEFORE_STOP {
            Standing::Stopped(PlanStopped::NoProgress)
        } else {
            Standing::Scheduled
        };
        Self { standing, ..self }
    }
}

/// 任务不等它了。还会自己动的停下，别的不动。
fn give_up(plan: Option<&Plan>, why: PlanStopped) -> Turn {
    match open(plan) {
        Some((plan, Open::Scheduled | Open::Triggering(_))) => {
            update(plan.now(Standing::Stopped(why)), Then::Nothing)
        }
        None | Some((_, Open::Cancelled)) => keep(Then::Nothing),
    }
}

/// 没有在排的计划，又没有做成。三个条件齐了才新排：明确没有受理，时段额度用尽，回执带着能用的重置时间。
fn first(ending: &Ending<'_>, verdict: Verdict, switch_on: bool) -> Turn {
    let resets_at = match verdict {
        Verdict::Open => return keep(Then::Nothing),
        Verdict::Untold => return keep(Then::Halt(WINDOW)),
        Verdict::Refused(why) | Verdict::Unclear(why) => return keep(Then::Halt(why)),
        Verdict::Shut(at) => at,
    };
    let plan = Plan {
        standing: Standing::Scheduled,
        pool: ending.pool.to_owned(),
        resets_at,
        since: ending.received_at,
        rescheduled: 0,
        idle: 0,
    };
    Turn {
        write: Write::Insert(plan.again(switch_on)),
        then: Then::Halt(WINDOW),
    }
}

fn knock(plan: Option<&Plan>, me: &str, by: By, late: i64, switch_on: bool) -> Turn {
    let editor = by == By::Editor;
    let go = |due| Then::Go(Ticket { by, due });
    match open(plan) {
        None if editor => keep(go(false)),
        Some((_, Open::Cancelled)) if editor => keep(go(late >= 0)),
        Some((_, Open::Triggering(_))) if editor => no(No::AlreadyTrying),
        None | Some((_, Open::Cancelled | Open::Triggering(_))) => keep(Then::Nothing),
        Some((plan, Open::Scheduled)) => {
            if !editor && !switch_on {
                update(plan.now(Standing::Cancelled), Then::Nothing)
            } else if !editor && late < 0 {
                keep(Then::Nothing)
            } else if !editor && late > limits::TOO_LATE {
                let stopped = Standing::Stopped(PlanStopped::TooLate);
                update(plan.now(stopped), Then::Nothing)
            } else {
                let process = me.to_owned();
                update(plan.now(Standing::Triggering { process }), go(late >= 0))
            }
        }
    }
}

fn checked(plan: Option<&Plan>, me: &str, found: Checked, ticket: Ticket, late: i64) -> Turn {
    let editor = ticket.by == By::Editor;
    // 计划不动，只管答复编辑。
    let answer = || match found {
        Checked::Fits => keep(Then::Send),
        Checked::Busy => no(No::Busy),
        Checked::Changed(why) => no(No::Changed(why)),
    };
    let stop = |plan: &Plan, why| {
        let then = if editor {
            Then::Refuse(No::Changed(why))
        } else {
            Then::Nothing
        };
        update(plan.now(Standing::Stopped(why)), then)
    };
    match open(plan) {
        Some((plan, Open::Triggering(process))) if process == me => match found {
            Checked::Fits => keep(Then::Send),
            Checked::Changed(why) => stop(plan, why),
            // 编辑在等答复，不让他干等。
            Checked::Busy if editor => {
                update(plan.now(Standing::Scheduled), Then::Refuse(No::Busy))
            }
            Checked::Busy if late <= limits::GRACE => keep(Then::CheckAgain),
            Checked::Busy => stop(plan, PlanStopped::StillBusy),
        },
        // 抢到以后，计划被编辑取消、停掉或者重新排过：编辑点的照样试，别的就不发了。
        None | Some((_, Open::Scheduled | Open::Cancelled)) if editor => answer(),
        None | Some((_, Open::Scheduled | Open::Triggering(_) | Open::Cancelled)) => {
            keep(Then::Nothing)
        }
    }
}

fn probed(
    plan: Option<&Plan>,
    me: &str,
    ending: &Ending<'_>,
    ticket: Ticket,
    left: bool,
    switch_on: bool,
) -> Turn {
    match open(plan) {
        // 试到一半，编辑取消了又恢复，就成了“已排程”，照样收这个结局。
        Some((plan, Open::Scheduled)) => settle(plan, ending, ticket.due, left, switch_on),
        Some((plan, Open::Triggering(process))) if process == me => {
            settle(plan, ending, ticket.due, left, switch_on)
        }
        Some((plan, Open::Cancelled)) => match ending.verdict() {
            Verdict::Open if ticket.by == By::Editor => keep(Then::Resume),
            // 自己试的时候编辑取消了：答案收下，不往下发。
            Verdict::Open => keep(Then::Nothing),
            verdict => still_cancelled(plan, ending, verdict),
        },
        // 点的时候就没有在排的，或者试到一半停了：接上，或者另排一份。
        None if ticket.by == By::Editor => match ending.verdict() {
            Verdict::Open => keep(Then::Resume),
            verdict => first(ending, verdict, switch_on),
        },
        None | Some((_, Open::Triggering(_))) => keep(Then::Nothing),
    }
}

/// 试的那一次有了结局，计划跟着走。
fn settle(plan: &Plan, ending: &Ending<'_>, due: bool, left: bool, switch_on: bool) -> Turn {
    let tried = Plan {
        idle: plan.idle.saturating_add(u32::from(due)),
        ..plan.clone()
    };
    let stop = |why| tried.now(Standing::Stopped(why));
    match ending.verdict() {
        Verdict::Open => {
            let done = Plan {
                standing: Standing::Done,
                idle: 0,
                ..plan.clone()
            };
            update(done, Then::Resume)
        }
        Verdict::Shut(at) => {
            let mut next = tried.told(ending, at);
            next.rescheduled += u32::from(at != plan.resets_at);
            update(next.again(switch_on), Then::Halt(WINDOW))
        }
        Verdict::Untold => update(stop(PlanStopped::NoResetTime), Then::Halt(WINDOW)),
        Verdict::Refused(why) => update(stop(PlanStopped::ProbeRefused), Then::Halt(why)),
        // 只挂那一条。换别的再试，时间不变。
        Verdict::Unclear(_) if left => update(tried.again(switch_on), Then::Nothing),
        Verdict::Unclear(why) => update(stop(PlanStopped::ResultUnknown), Then::Halt(why)),
    }
}

/// 已取消的：额度什么时候恢复照实更新，别的不动，绝不悄悄重开。
fn still_cancelled(plan: &Plan, ending: &Ending<'_>, verdict: Verdict) -> Turn {
    match verdict {
        Verdict::Open => keep(Then::Nothing),
        Verdict::Shut(at) => update(plan.told(ending, at), Then::Halt(WINDOW)),
        Verdict::Untold => keep(Then::Halt(WINDOW)),
        Verdict::Refused(why) | Verdict::Unclear(why) => keep(Then::Halt(why)),
    }
}

/// 平常的一条没有做成。
fn refused(plan: Option<&Plan>, ending: &Ending<'_>, switch_on: bool) -> Turn {
    let verdict = ending.verdict();
    match open(plan) {
        None => first(ending, verdict, switch_on),
        Some((plan, Open::Cancelled)) => still_cancelled(plan, ending, verdict),
        // 同时在路上的几条接连被拒，还是这一份。同一个池的、说的是全部账号的，取晚的，免得试早了；
        // 别的池先空出来，就先等它。
        Some((plan, Open::Scheduled)) => {
            let same = plan.pool == ending.pool || ending.for_every_account();
            match verdict {
                Verdict::Shut(at)
                    if (same && at > plan.resets_at) || (!same && at < plan.resets_at) =>
                {
                    update(plan.told(ending, at), Then::Nothing)
                }
                Verdict::Open
                | Verdict::Shut(_)
                | Verdict::Untold
                | Verdict::Refused(_)
                | Verdict::Unclear(_) => keep(Then::Nothing),
            }
        }
        Some((_, Open::Triggering(_))) => keep(Then::Nothing),
    }
}

/// 在试的那一个不在了。计划不许停在“触发中”，也不许直接接着发：还有能做的就回到“已排程”，从头抢、从头查。
fn take_over(
    plan: &Plan,
    probe: Option<&Stage>,
    received_at: i64,
    left: bool,
    switch_on: bool,
) -> Turn {
    // 发出去了没有等到回执，和等到一半断了是一回事。
    let unclear = Outcome::Refused(Refusal::Unknown {
        reason: UnknownReason::NoEnding,
    });
    let (outcome, due) = match probe {
        // 肯定没有发出去过，不算试过。
        None | Some(Stage::Registered | Stage::Cancelled) => {
            return update(plan.clone().again(switch_on), Then::Nothing);
        }
        // 不知道是不是到点以后发的，算上：每次一发就崩的话，靠它停下来。
        Some(Stage::MaybeSent) => (&unclear, true),
        Some(Stage::Received(outcome)) => (outcome, received_at >= plan.continue_at()),
    };
    let ending = Ending {
        outcome,
        pool: &plan.pool,
        exhausted: None,
        received_at,
    };
    if left && matches!(ending.verdict(), Verdict::Open) {
        // 接上过，可是关着的时候本机这一侧可能变了，要重新查过。
        let progressed = Plan {
            idle: 0,
            ..plan.clone()
        };
        return update(progressed.again(switch_on), Then::Nothing);
    }
    settle(plan, &ending, due, left, switch_on)
}
