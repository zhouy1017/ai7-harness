//! 规范文件：收进来、切成条款，编辑确认过的条款成为规则。都在本机做，不外发。
//!
//! 切出来的条款和没归类的文字，按先后接起来就是原文，一个字不漏。归“资料”分区。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    layers::LayerOf,
    rules::{BookRule, CoveredBy},
};
use crate::{
    fixed::named,
    ids::{BookId, FileToken, NormId, RuleId},
    message::DataVersion,
    page::Cursor,
};

named! {
    /// 收文件的时候，哪里没有读出来。规范文件、资料、字表和范例共用。
    FileLoss {
        /// 扫描件，没有文字，要先识别。
        Scanned,
        /// 读出来的是乱码。
        Garbled,
        /// 坏了。
        Damaged,
        /// 有密码。
        Encrypted,
        /// 太长，后面的没有读。
        TooLarge,
        /// 读得太久，停下了。
        TimedOut,
        /// 图里的字没有读。
        Images,
    }
}

/// 没有读出来的一处。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct NotRead {
    pub why: FileLoss,
    /// 在哪里，如“第 12 页”。空的是整份。
    pub place: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadNorms {
    /// 空的是编辑看得到的全部：本社和各书系的。
    pub of: Option<LayerOf>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Norm {
    pub id: NormId,
    pub of: LayerOf,
    pub title: String,
    pub file_name: String,
    pub enabled: bool,
    /// 第几版。
    pub version: u32,
    pub clauses: u32,
    /// 其中已经确认成规则的。
    pub confirmed: u32,
    /// 没归类的几段。
    pub loose: u32,
    /// 要编辑看一眼的几条：断号、重号这些。
    pub doubtful: u32,
    pub not_read: Vec<NotRead>,
    /// 还照旧的一版来的，有几项技能、几本书。
    pub behind: Behind,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Behind {
    pub skills: u32,
    pub books: u32,
    pub affected_skills: Vec<super::review::SchemeSkill>,
    pub affected_books: Vec<AffectedBook>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AffectedBook {
    pub book: BookId,
    pub title: String,
}

named! {
    /// 一条条款哪里可疑。
    ClauseDoubt {
        /// 前面断了号。
        Gap,
        /// 和别的条重号。
        Repeated,
        /// 编号往回走。
        Backward,
        /// 太长，带给模型时装不下，要拆开。
        TooLong,
    }
}

/// 一份规范文件的条款，按先后，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadClauses {
    pub of: LayerOf,
    pub norm: NormId,
    /// 空的是最新一版。
    pub version: Option<u32>,
    /// 只要可疑的和没归类的。
    pub doubtful_only: bool,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Clause {
    /// 这一版里的第几块，从 0 数。
    pub place: u32,
    /// 条号，照原文。空的是没归类的文字。
    pub number: Option<String>,
    pub heading: Option<String>,
    pub text: String,
    pub doubts: Vec<ClauseDoubt>,
    /// 已经确认成的规则。
    pub rules: Vec<RuleId>,
    /// 说的是同一件事，被下面一层的哪一条盖住了。
    pub covered_by: Option<CoveredBy>,
}

/// 收一份规范文件。号见过的，是这一份的新一版，旧的留着。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct OpenNorm {
    pub norm: NormId,
    pub of: LayerOf,
    pub title: String,
    pub file: FileToken,
}

/// 编辑看过条款，把主题、适用范围、触发条件定下来。存下以后才成为规则。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConfirmClauses {
    pub of: LayerOf,
    /// 改之前看到的“规则和本书简报”分区版本。
    pub base: DataVersion,
    pub norm: NormId,
    pub version: u32,
    pub clauses: Vec<ConfirmedClause>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConfirmedClause {
    pub place: u32,
    pub rule: BookRule,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeNorm {
    pub of: LayerOf,
    /// 改之前看到的“资料”分区版本。
    pub base: DataVersion,
    pub norm: NormId,
    pub change: NormChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum NormChange {
    Rename {
        title: String,
    },
    Enable {
        on: bool,
    },
    /// 删除。照它确认的规则还在，以前引用过它的写着文件已经删除。
    Remove {},
}
