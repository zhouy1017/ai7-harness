//! 任务、工单、步骤和外发走到了哪里，停下的为什么停。
//!
//! 这里的名字就是表里存的名字，见 [`fixed`](crate::fixed)。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::order::{GapWhy, OrderKey, WorkKind};
use crate::{fixed::named, ids::ChapterId};

named! {
    /// 任务和工单的状态，一共七种。
    ///
    /// 等额度到点、从备份恢复都不另立状态：写“已中断”，为什么停着看 [`GapWhy`]，
    /// 到点自动继续排没排上看恢复计划。
    TaskState {
        /// 等待。
        Waiting,
        /// 进行中。
        Running,
        /// 已完成。
        Done,
        /// 已完成，但有缺口。
        DoneWithGaps,
        /// 已中断，可以接着做。
        Interrupted,
        /// 已取消。
        Cancelled,
        /// 失败。
        Failed,
    }
}

named! {
    /// 工单展开以后，一步（分窗口做的是一窗）的状态。
    StepState {
        /// 等别的步骤。
        Blocked,
        /// 可以做了。
        Ready,
        /// 在做。
        Running,
        /// 到时候再做。
        Held,
        Done,
        /// 结果不明，要编辑看过。
        Unknown,
        /// 停放，不会自己再做。
        Parked,
        Cancelled,
    }
}

named! {
    /// 一次外发的三步，外加登记以后没有发的。只往前走。
    AttemptStage {
        /// 已登记，还没有交给网络或客户端。
        Registered,
        /// 登记以后决定不发了。
        Cancelled,
        /// 可能已经出去了。
        MaybeSent,
        /// 有了结果，“结果不明”也是一种结果。
        Received,
    }
}

named! {
    /// 一步等着一次外发的回执，等到没有。
    Delivery {
        Waiting,
        Received,
        /// 不等了。迟到的回执不会让它复活。
        Withdrawn,
    }
}

named! {
    /// 一次外发的结果。
    SendOutcome {
        /// 完整答完了。
        Completed,
        RateLimited,
        BalanceExhausted,
        WindowExhausted,
        ContextTooLong,
        Truncated,
        /// 结果不明：可能受理了，也可能没有。不自动重发。怎么不明的看 [`UnknownWhy`]。
        Unknown,
    }
}

named! {
    /// 结果不明的，是怎么不明的。哪一种都不自动重发；分开说，编辑才知道该去换密钥、换模型，
    /// 还是同意重发一次。发送那边认得出的每一种，这里都有归处。
    UnknownWhy {
        /// 没有连上服务商。
        NotConnected,
        /// 没有等到答完：断了、等得太久，或者客户端中途退出了。
        NoEnding,
        /// 发出去以后软件关掉了，回执没有存下。
        AppStopped,
        /// 密钥被拒，或者登录失效了。
        KeyRejected,
        /// 服务商没有这个模型，或者这个账号用不了它。
        ModelMissing,
        /// 模型不肯答。
        WouldNotAnswer,
        /// 服务商报了别的错，含答到一半报错的。
        ProviderError,
        /// 答了，读不懂，或者前后对不上。
        Unreadable,
        /// 答的不是要的那个模型，或者没有说是哪个。
        WrongModel,
        /// 官方客户端没有启动起来。
        ClientNotStarted,
        /// 官方客户端自己重发过，前一次可能已经受理了。
        ClientRetried,
        /// 官方客户端动用了工具。
        ToolUsed,
        /// 官方客户端中途压缩了前文，这一遍不算。
        NotReadWhole,
        /// 官方客户端说额度用完了，说不准前面受理过没有。
        ClientOutOfQuota,
        /// 官方客户端说内容太长，说不准前面受理过没有。
        ClientTooLong,
    }
}

named! {
    /// 服务商拒单，五类。
    Refusal {
        /// 短时限流。最多自动再发一次。
        RateLimited,
        /// 余额用尽，要编辑去服务商那边处理。
        BalanceExhausted,
        /// 时段额度用尽。有重置时间的，到点自动继续。
        WindowExhausted,
        /// 发去的内容一次装不下。
        ContextTooLong,
        /// 写到一次能写的上限，停在半截。
        Truncated,
    }
}

impl SendOutcome {
    /// 是哪一类拒单。
    pub const fn refusal(self) -> Option<Refusal> {
        match self {
            Self::RateLimited => Some(Refusal::RateLimited),
            Self::BalanceExhausted => Some(Refusal::BalanceExhausted),
            Self::WindowExhausted => Some(Refusal::WindowExhausted),
            Self::ContextTooLong => Some(Refusal::ContextTooLong),
            Self::Truncated => Some(Refusal::Truncated),
            Self::Completed | Self::Unknown => None,
        }
    }
}

named! {
    /// 应答不完整的三种，各有各的补法。
    Incomplete {
        /// 有可信的终态，确认写到了上限：存下完整的条目，只补缺的。
        CutOff,
        /// 回执完整，格式不对：原样重问一次。
        Malformed,
        /// 断线、没有终态、异常退出：按结果不明挂起，不补。
        Broken,
    }
}

named! {
    /// 一条线路为什么先不发。
    HoldWhy {
        /// 服务商叫等一会儿。
        RateLimited,
        /// 额度用尽，等重置。
        WindowExhausted,
        /// 连着连不上，先冷却。
        Failing,
        /// 同一种报错在不同步骤上连着出了三次，这一类步骤先停。
        SameError,
        /// 要编辑处理过才能再发：余额用尽、密钥被拒、没有这个模型、额度用尽又没有说什么时候重置。
        NeedsEditor,
    }
}

named! {
    /// 任务停下的三类原因，本机存储故障单列。由 [`GapWhy::pause`] 归类。
    Pause {
        /// 越出授权，或者线路没有这个能力。
        OutOfBounds,
        /// 哨兵止损：同样的错连着出，或者一直没有进展。
        SentinelStop,
        /// 服务商没有受理，或者受没受理不清楚。
        Refused,
        /// 本机存不下记录，停住不发。
        StorageFailed,
    }
}

named! {
    /// 额度到点自动继续的计划，走到了哪一步。同一个任务同时只有一份在排。
    PlanState {
        /// 已排程。
        Scheduled,
        /// 触发中：正在探路。
        Triggering,
        /// 已完成：接上了。
        Done,
        /// 编辑取消了，可以恢复。
        Cancelled,
        /// 未能继续，见 [`PlanStopped`]。
        Stopped,
    }
}

named! {
    /// 到点了，为什么没有继续。
    PlanStopped {
        /// 错过了超过 24 小时。正好 24 小时不算。
        TooLate,
        /// 授权改过或者撤了。
        GrantChanged,
        /// 稿件换了一稿。
        RoundChanged,
        /// 账号、登录或者绑定的模型换了。
        AccountChanged,
        /// 官方客户端换了版本，检查没有通过。
        ClientChanged,
        /// 用的技能退了版。
        RolledBack,
        /// 几次到点都没有进展。
        NoProgress,
        /// 宽限用完了，线路还被别的占着。
        StillBusy,
        /// 探路又说额度用尽，这次没有能用的重置时间：没有给、已经过了，或者超过 31 天。界面写“重置时间未知”。
        NoResetTime,
        /// 探路没有被受理，不是时段额度的事，如余额用尽、密钥被拒。是哪一样看任务的 [`GapWhy`]。
        ProbeRefused,
        /// 上一次探路的结果不明，也没有别的能接着做。
        ResultUnknown,
        /// 没有还要做的了。
        NothingLeft,
        /// 从备份恢复的。
        Restored,
    }
}

named! {
    /// 用尽的是哪一种额度。
    QuotaWindow {
        /// 时段。
        Session,
        /// 一周。
        Weekly,
        /// 按模型分开算的一周。
        WeeklyByModel,
        /// 一个月。
        Monthly,
        /// 服务商只说了什么时候重置。
        Unknown,
    }
}

named! {
    /// 一步要发、要写以前没有放行，为什么。
    ///
    /// 不全是坏事：做过的直接用旧结果，正在发的等那一次。给编辑看的话另由 [`GapWhy`] 说。
    Denial {
        /// 这类工作不能用这个算子。
        OpNotAllowed,
        /// 要用的材料不在授权里。
        OutsideGrant,
        /// 不能写到那里，如单轮专项写档案。
        WriteNotAllowed,
        /// 要读的是外来材料，不给外发和写库的工具。
        UntrustedInput,
        /// 线路没有这个能力。
        ToolMissing,
        /// 要判断对错，却没有带审阅标准。先去定标准，不算失败。
        NoStandard,
        /// 带着不该进这个去向的材料。
        ChannelBlocked,
        /// 个人口味进了找错或判定。
        TasteLeak,
        /// 该有的验讫章没有，或者和现在的内容对不上。
        SealMissing,
        /// 这件事做过了，直接用那次的结果。
        AlreadyDone,
        /// 同一份正在发，等它的回执。
        InFlight,
        /// 上一次结果不明，换模型、换服务商也一样先挂起。
        ResultUnknown,
        /// 旧结论该更新还没有更新，不能当成查过的用。
        StaleResult,
        /// 同样的错连着三次。
        SameError,
        /// 没有进展。
        NoProgress,
        /// 登记没有写稳，不能发。
        NotSaved,
        /// 授权改过，和开工时冻结的对不上。
        GrantChanged,
        /// 技能退了版。
        RolledBack,
    }
}

named! {
    /// 总管为什么重排计划。只有这四种。
    ReplanWhy {
        /// 停放的单挡住了后面。
        Blocked,
        /// 新的未决项超出了计划。
        NewQuestions,
        /// 编辑改了要求。
        RequestChanged,
        /// 停滞计数到了 2。
        Stalled,
    }
}

named! {
    /// 退版的五步。每一步都可以重来，断在哪一步就从哪一步接着做。
    RollbackStep {
        /// 关闸：换指针，新的不再照旧版发。
        CloseGate,
        /// 截在途：旧代的迟到结果只记观测。
        StopInFlight,
        /// 查影响：哪些窗口用过它。
        FindAffected,
        /// 补缺口：受影响的窗口标成待补查，不自动重跑。
        MarkGaps,
        /// 收尾。
        Finish,
    }
}

/// 做了多少步。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct StepCount {
    pub done: u32,
    /// 计划还没排完时为空。
    pub total: Option<u32>,
}

/// 一张工单现在怎么样。总管照它重排，任务页照它列步骤。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OrderStatus {
    pub order: OrderKey,
    pub work: WorkKind,
    /// 对着哪一章做的。不是对着一章的没有。
    pub chapter: Option<ChapterId>,
    pub state: TaskState,
    pub why: Option<GapWhy>,
    /// 停滞计数：连着几次没有新落库的条目、覆盖和已决项。由程序数，存在库里，重启不清零。
    /// 1 提醒，2 重排，3 停下告诉编辑（Owner 2026-12-25）。
    pub stalled: u32,
    pub steps: StepCount,
}
