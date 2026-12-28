//! 评估方案：打哪些分、按什么口径打；出版以后的实际结果，和分数并排给本社看。
//!
//! 全在本社这一份“设置”分区。方案每改一次是新的一版，已有的报告照它当时那一版，不跟着变。
//! 分数都按十分之一分记，20 分写 200。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::documents::Grade;
use crate::{
    fixed::named,
    ids::{BookId, EvaluationId},
    message::DataVersion,
    page::Cursor,
};

/// 全部方案，和现在用的那一套。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Evaluations {
    /// 内置的排在最前。
    pub schemes: Vec<Evaluation>,
    pub current: EvaluationId,
    /// 设了发稿版本以后，提不提醒录实际结果。
    pub remind: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Evaluation {
    pub id: EvaluationId,
    pub name: String,
    /// 第几版。
    pub version: u32,
    pub built_in: bool,
    pub enabled: bool,
    pub items: Vec<EvaluationItem>,
    pub at: i64,
}

/// 打分的一项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct EvaluationItem {
    /// 方案里不重，改名以后不变，靠它对上旧报告里的同一项。
    pub key: String,
    pub name: String,
    /// 这一项看什么。
    pub definition: String,
    /// 满分多少，十分之一分。
    pub full: u32,
    /// 每一档给多少分、什么样算这一档。模型只挑档，分由程序照这里查。
    pub steps: Vec<EvaluationStep>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct EvaluationStep {
    pub grade: Grade,
    /// 十分之一分。
    pub score: u32,
    pub says: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadEvaluationVersions {
    pub evaluation: EvaluationId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct EvaluationVersion {
    pub number: u32,
    pub items: Vec<EvaluationItem>,
    pub at: i64,
}

/// 新建一套，或者改一套：没有见过的号就加上，见过的另起一版。内置的不能改，要改先另存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveEvaluation {
    pub base: DataVersion,
    pub evaluation: EvaluationId,
    pub name: String,
    pub items: Vec<EvaluationItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeEvaluation {
    pub base: DataVersion,
    pub change: EvaluationChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum EvaluationChange {
    /// 在用的那一套不能停用，先换一套。
    Enable { evaluation: EvaluationId, on: bool },
    /// 设成在用的。
    Default { evaluation: EvaluationId },
    /// 提不提醒录实际结果。
    Remind { on: bool },
}

named! {
    /// 实际结果是哪一样。
    OutcomeKind {
        /// 定价。
        Price,
        /// 首印数。
        FirstPrint,
        /// 加印。
        Reprint,
        /// 销量。
        Sales,
        /// 别的。
        Other,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ActualResult {
    pub kind: OutcomeKind,
    /// 编辑填的原样，如“58 元”“8000 册”。
    pub value: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadOutcomes {
    pub book: BookId,
}

/// 一本书录过的实际结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BookOutcomes {
    pub outcomes: Vec<ActualResult>,
    /// 空的是还没有录过。
    pub saved_at: Option<i64>,
}

/// 录实际结果，整份换掉。不录不影响别的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveOutcomes {
    pub base: DataVersion,
    pub book: BookId,
    pub outcomes: Vec<ActualResult>,
}

/// 录过实际结果的书，分数和结果并排，一次一页。只摆出来看，不拿它预测，也不改方案。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadCalibration {
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Calibration {
    pub book: BookId,
    pub title: String,
    /// 那份报告用的方案和版本。
    pub evaluation: String,
    pub version: u32,
    pub items: Vec<CalibratedItem>,
    /// 十分之一分。
    pub total: Option<u32>,
    pub outcomes: Vec<ActualResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CalibratedItem {
    pub name: String,
    /// 满分多少，十分之一分。
    pub full: u32,
    /// 十分之一分。编辑改过的照编辑的；还没有分是空的。
    pub score: Option<u32>,
}
