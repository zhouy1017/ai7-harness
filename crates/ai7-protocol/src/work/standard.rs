//! 本书简报和审阅标准：这本书按什么尺度判断对错。
//!
//! 标准在第一处判断以前就定好，由 AI7 看正文、作者和成书背景来定，直接采用；编辑写过的以编辑的为准。
//! 旧版的规范程度是编辑选的，三档的代号照旧。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{ids::ChapterId, position::Position};

/// 本书简报。空的是没有写，不补造。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Brief {
    /// 体裁。
    pub genre: Option<String>,
    /// 写作年代。定标准看它。
    pub written_period: Option<String>,
    /// 故事发生的年代，旧库的 `period` 就是它。今人写民国的故事仍按当代标准，所以不拿它定标准。
    pub story_period: Option<String>,
    /// 语体。
    pub register: Option<String>,
    /// 作者风格禁区：不要动的地方。
    pub protected_style: Option<String>,
    /// 当前阶段。
    pub stage: Option<String>,
    /// 空的是还没有定。要判断对错的工作得先把它定下来，见 [`Work`](super::order::Work)。
    pub standard: Option<ReviewStandard>,
}

/// 一本书的审阅标准。全书总有一份，所以稿件的哪一处都有标准可依。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReviewStandard {
    /// 没有另外定的部分都照它。
    pub book: Standard,
    /// 另外定的部分。一处文字同时归几份管的，编辑定的优先；同一方定的几份里，照最宽的那一档。
    pub parts: Vec<PartStandard>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PartStandard {
    pub part: StandardPart,
    pub standard: Standard,
}

/// 标准管哪一部分。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "part", rename_all = "snake_case", deny_unknown_fields)]
pub enum StandardPart {
    /// 这几章，如今人写的导读。
    Chapters { chapters: Vec<ChapterId> },
    /// 引文。
    Quotations {},
    /// 诗词。
    Verse {},
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Standard {
    pub level: Level,
    /// 容许的写法，一条一种，如“的、底、地”的旧用法、旧译名、方言词。
    pub allowed: Vec<String>,
    /// 从严的项，一条一种。
    pub strict: Vec<String>,
    pub basis: Vec<Basis>,
    pub set_by: SetBy,
}

/// 规范程度，从宽到严。把握不足时取较宽的，就是较小的那个。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    /// 原貌保留。
    Original,
    /// 轻度规范。
    Light,
    /// 当代标准。
    Contemporary,
}

/// 凭什么这样定。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Basis {
    /// 说明了什么。
    pub says: String,
    /// 正文里的哪一处。空的是正文以外的线索，如作者、版权页；和正文对不上时信正文。
    pub seen: Option<Quoted>,
}

/// 稿件里的一处，连同当时的原文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Quoted {
    pub at: Position,
    pub quote: String,
}

/// 由谁定的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SetBy {
    Ai7,
    /// 编辑写的，AI7 不再改。
    Editor,
}
