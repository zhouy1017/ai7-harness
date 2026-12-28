//! 本书简报、审阅标准和三层规则。都归“规则和本书简报”分区，应答里的版本号也是它的。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::layers::{LayerOf, RuleLayer};
use crate::{
    fixed::named,
    ids::{ManuscriptId, NormId, RuleId},
    message::DataVersion,
    page::Cursor,
    work::standard::{Brief, ReviewStandard},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadBrief {
    pub manuscript: ManuscriptId,
}

/// 一本书的简报，连同现在用的审阅标准。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BriefNow {
    pub brief: Brief,
    /// 哪一刻存的。空的是编辑还没有写过。
    pub saved_at: Option<i64>,
}

/// 编辑写简报，四项都可以不填。审阅标准不从这里改。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveBrief {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub words: BriefWords,
}

/// 简报里编辑写的。空的是没有说，不补造。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BriefWords {
    pub genre: Option<String>,
    pub written_period: Option<String>,
    pub story_period: Option<String>,
    pub register: Option<String>,
    pub protected_style: Option<String>,
    pub stage: Option<String>,
}

/// 编辑改审阅标准。存下以后以编辑的为准，AI7 不再改；已有的发现保留，注明依据的是旧标准。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SetStandard {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    /// 空的是不要编辑写的了，下次审阅由 AI7 重新判断。
    pub standard: Option<ReviewStandard>,
}

named! {
    /// 规则的种类。
    RuleKind {
        /// 偏好：希望怎样写。
        Preference,
        /// 保留用法：不要改的写法。
        Keep,
        /// 词表条目：推荐写法，和不用的写法。
        Word,
        /// 术语：专名的既定写法，和不用的写法。
        Name,
    }
}

named! {
    /// 什么情况下才用，由程序判。
    RuleCondition {
        /// 有对白。
        HasDialogue,
        /// 有数字。
        HasNumber,
        /// 有引文。
        HasQuotation,
        /// 有外文。
        HasForeign,
        /// 有诗词。
        HasVerse,
        /// 有注。
        HasNote,
    }
}

/// 一条规则。三层写的都是它。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BookRule {
    pub id: RuleId,
    pub kind: RuleKind,
    /// 偏好是一句说明，其余三种是写法本身。
    pub text: String,
    /// 不用的写法。只有词表条目和术语有。
    pub avoid: Vec<String>,
    /// 依据或说明。
    pub note: Option<String>,
    pub topic: Option<String>,
    pub scope: Option<String>,
    pub applies_when: Option<RuleCondition>,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadBookRules {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

/// 加规则或者改规则：没有见过的号就加上，见过的整条换掉。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveBookRules {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub rules: Vec<BookRule>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RemoveBookRules {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub rules: Vec<RuleId>,
}

named! {
    /// 规则是怎么来的。
    RuleOrigin {
        /// 随软件带的。
        BuiltIn,
        /// 编辑写的。
        Editor,
        /// 编辑接受了一条建议。
        Learned,
        /// 从规范文件的条款确认来的。
        Clause,
        /// 书系核对的时候提的，编辑接受了。
        SeriesCheck,
        /// 旧版带来的。
        Legacy,
    }
}

/// 一层里的规则，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadLayerRules {
    pub of: LayerOf,
    /// 只要写着这几个字的。
    pub search: Option<String>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LayerRule {
    pub rule: BookRule,
    pub from: RuleOrigin,
    /// 从哪份规范文件的第几条来的。
    pub clause: Option<ClauseRef>,
    /// 改过几次，从 1 起。
    pub version: u32,
    pub added_at: i64,
    pub changed_at: i64,
    /// 说的是同一件事，被下面一层的哪一条盖住了。只在给了某本书或某个书系时说得出。
    pub covered_by: Option<CoveredBy>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ClauseRef {
    pub norm: NormId,
    pub norm_title: String,
    pub version: u32,
    /// 条号，照原文。
    pub number: Option<String>,
}

/// 被下面一层的一条盖住了。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CoveredBy {
    pub layer: RuleLayer,
    pub rule: RuleId,
    pub text: String,
}

/// 一条规则以前写过什么，新的在前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadRuleVersions {
    pub of: LayerOf,
    pub rule: RuleId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RuleVersion {
    pub number: u32,
    pub rule: BookRule,
    pub from: RuleOrigin,
    pub at: i64,
}

/// 同一层里互相打架的，成对给，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadRuleClashes {
    pub of: LayerOf,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RuleClash {
    pub one: BookRule,
    pub other: BookRule,
    /// 在哪个词上打架。
    pub word: String,
}

/// 在一层里加规则或者改规则：没有见过的号就加上，见过的整条换掉。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveLayerRules {
    pub of: LayerOf,
    pub base: DataVersion,
    pub rules: Vec<BookRule>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RemoveLayerRules {
    pub of: LayerOf,
    pub base: DataVersion,
    pub rules: Vec<RuleId>,
}
