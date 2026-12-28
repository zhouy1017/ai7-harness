//! 换掉默认的做法：新旧对照、升级卡、退回去。归“学习”分区。
//!
//! 系统自己提的、整包换的，都要编辑看过对照单再定。对照由编辑发起，是一个任务，
//! 见 [`TaskRequest::Compare`](super::tasks::TaskRequest::Compare)：两路用同一段稿、同一个模型、同样的要求。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::tasks::UsageTotal;
use crate::{
    fixed::named,
    ids::{BookId, CardId, ComparisonId, TaskId},
    page::Cursor,
};

/// 能拿来和现在的比一比的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Candidate {
    /// 管哪一件事，内部的名字，照原样交回来。
    pub purpose: String,
    /// 给编辑看的名字，如“全面审阅”。
    pub title: String,
    /// 整包的摘要，照原样交回来。
    pub bundle: String,
    /// 改了什么，一条一句。
    pub changes: Vec<String>,
    /// 最近一次对照。还没有比过是空的。
    pub compared: Option<ComparisonId>,
    pub at: i64,
}

named! {
    /// 新的和旧的比。
    Compared {
        Better,
        Worse,
        /// 看不出差别，样本不够也算这一种。
        NoDifference,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadComparison {
    pub comparison: ComparisonId,
}

/// 一张对照单。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Comparison {
    pub id: ComparisonId,
    pub title: String,
    pub book: BookId,
    pub tasks: Vec<TaskId>,
    /// 同一处成对地比，一项一行。
    pub rows: Vec<ComparedRow>,
    pub overall: Compared,
    /// 一共试过几个候选；拿来最后验的那一份看过几次。看过不止一次的不算证据。
    pub tried: u32,
    pub looks: u32,
    /// 用量，只给人看，不影响上面怎么说。
    pub now_used: Vec<UsageTotal>,
    pub new_used: Vec<UsageTotal>,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ComparedRow {
    /// 比的是哪一项，如“错别字查到几处”。
    pub what: String,
    pub result: Compared,
    /// 一共比了几处，其中只有旧的对、只有新的对。
    pub places: u32,
    pub only_now: u32,
    pub only_new: u32,
}

named! {
    /// 换过去以后要另外给的授权。
    ExtraGrant {
        /// 发给新的服务商。
        Provider,
        /// 联网。
        Network,
        /// 能写更多的东西。
        Write,
    }
}

named! {
    /// 一张升级卡现在怎样。
    CardState {
        /// 等编辑定。
        Open,
        /// 过期了，不能再批准。
        Expired,
        /// 现在用的已经换过，和卡上比的不是同一个了。
        Moved,
        /// 定过了。
        Decided,
    }
}

/// 一张升级卡，用大白话写改了什么、有什么好处、什么风险。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UpgradeCard {
    pub id: CardId,
    pub title: String,
    pub changes: Vec<String>,
    pub gains: Vec<String>,
    pub risks: Vec<String>,
    pub grants: Vec<ExtraGrant>,
    pub comparison: ComparisonId,
    pub state: CardState,
    /// 卡上比的是第几代，批准时带回来。
    pub seen_epoch: u32,
    pub expires_at: i64,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadCards {
    /// 定过的、过期的也要。
    pub all: bool,
    pub after: Option<Cursor>,
}

named! {
    /// 编辑怎么定一张卡。
    CardDecision {
        /// 换过去。
        Approved,
        /// 不换。
        Declined,
        /// 以后再说。
        Later,
    }
}

/// 定一张卡。过期、换过代的不能批准，报 `RELEASE_REFUSED`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DecideCard {
    pub card: CardId,
    pub seen_epoch: u32,
    pub decision: CardDecision,
    /// 编辑同意另外给的授权。卡上要的没有都同意，不能批准。
    pub grants: Vec<ExtraGrant>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadReleases {
    pub after: Option<Cursor>,
}

/// 换过的一次，新的在前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Release {
    pub purpose: String,
    pub title: String,
    /// 换到第几代。
    pub epoch: u32,
    /// 换以前、换以后各叫什么。空的是停用着。
    pub from: Option<String>,
    pub to: Option<String>,
    pub reason: String,
    /// 是现在用着的。
    pub current: bool,
    pub at: i64,
}

named! {
    /// 退到哪里。
    RollBackTo {
        /// 上一次用的。
        Previous,
        /// 随软件带的。
        Factory,
        /// 先停用。
        Off,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadRollBack {
    pub purpose: String,
    pub to: RollBackTo,
}

/// 退回去会影响什么。编辑自己改的、定的分都不动。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RollBackImpact {
    pub epoch: u32,
    /// 正在做、会停下的任务。
    pub running: u32,
    /// 用过它的几本书、几处会标成待补查。不自动重跑。
    pub books: u32,
    pub places: u32,
    /// 退到的那一个叫什么。没有可退的是空的。
    pub to: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RollBack {
    pub purpose: String,
    pub to: RollBackTo,
    /// 看影响的时候是第几代。
    pub seen_epoch: u32,
}
