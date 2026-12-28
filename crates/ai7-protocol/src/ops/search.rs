//! 搜索服务的设置：默认和备用的来源、分数线、测一测。归“设置”分区。
//!
//! 密钥和模型的一样，只在系统保险箱里，存换删查用 [`credential`](super::credential)。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::settings::ConnectionResult;
use crate::{ids::AccountId, message::DataVersion};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SearchSettings {
    pub services: Vec<SearchService>,
    /// 现在能接的几家。
    pub offered: Vec<OfferedSearch>,
    /// 先用哪一家。空的是没有配。
    pub default: Option<AccountId>,
    /// 明确失败以后照这个先后换。不在这里的从不自己换过去。
    pub backups: Vec<AccountId>,
    /// 必要度过了几分算“很有必要”“有必要”。
    pub lines: NecessityLines,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SearchService {
    pub id: AccountId,
    /// 编辑起的名字。
    pub name: String,
    /// 哪一家，照 [`OfferedSearch::id`]。
    pub provider: String,
    pub address: Option<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct OfferedSearch {
    pub id: String,
    pub name: String,
    pub terms: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct NecessityLines {
    pub high: u8,
    pub medium: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeSearch {
    pub base: DataVersion,
    pub changes: Vec<SearchChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SearchChange {
    /// 加一家，或者改它的名字、地址和启停。
    Save {
        service: SearchService,
    },
    /// 移除。还在用着的不能移除，报 `SETTINGS_REFUSED` 的 `service_in_use`。
    Remove {
        service: AccountId,
    },
    /// 先用哪一家、备用的先后，一起定。
    Order {
        default: Option<AccountId>,
        backups: Vec<AccountId>,
    },
    Lines {
        lines: NecessityLines,
    },
}

/// 测一家能不能用。只发一个固定的词，和稿件没有关系。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TestSearch {
    pub service: AccountId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SearchReport {
    /// 发出去的是什么词，发给了哪一家。
    pub sent: String,
    pub to: String,
    pub result: ConnectionResult,
}
