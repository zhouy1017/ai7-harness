//! 后台整理和连接器。
//!
//! 后台整理默认关着：空闲的时候把改过的章重新记进全书资料，不改稿，不产生标记。编辑一动手就让路。
//! 学习的开关在 [`learning`](super::learning)。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::tasks::UsageTotal;
use crate::{fixed::named, ids::BookId, message::DataVersion, work::order::GapWhy};

named! {
    /// 后台做的是哪一件事。
    UpkeepKind {
        /// 改过的章重新记进全书资料。
        Archive,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Upkeep {
    pub parts: Vec<UpkeepPart>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UpkeepPart {
    pub what: UpkeepKind,
    pub on: bool,
    /// 最近做过的几次，新的在前。
    pub recent: Vec<UpkeepRun>,
    /// 等着做的几章。
    pub waiting: u32,
    /// 一共用了多少，和编辑自己发起的分开算。
    pub used: Vec<UsageTotal>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UpkeepRun {
    pub book: BookId,
    pub title: String,
    pub chapters: u32,
    /// 停下的是为什么。连着两次没做成就不再做，等编辑看。
    pub why: Option<GapWhy>,
    pub at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SwitchUpkeep {
    pub base: DataVersion,
    pub what: UpkeepKind,
    pub on: bool,
}

named! {
    /// 接的是哪一类。0.9 里只有自带的两类，不能加别的。
    ConnectorKind {
        /// 模型服务。
        Model,
        /// 搜索服务。
        Search,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Connectors {
    pub connectors: Vec<Connector>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Connector {
    pub kind: ConnectorKind,
    pub name: String,
    /// 会收到什么，一句话。
    pub receives: String,
    pub enabled: bool,
}
