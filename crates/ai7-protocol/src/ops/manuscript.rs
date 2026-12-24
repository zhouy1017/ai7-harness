//! 稿件。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    ids::{BookId, ManuscriptId, ParagraphId},
    message::DataVersion,
};

/// 库里的一部稿件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ManuscriptSummary {
    pub id: ManuscriptId,
    pub book: BookId,
    pub title: String,
}

/// 按先后取一部稿件里的段落，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadParagraphs {
    pub manuscript: ManuscriptId,
    /// 跳过前面多少段。
    pub skip: u32,
}

/// 一页段落。应答里的版本号是“正文与结构”分区的；各页版本不同，说明中途改过，要从头再取。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ParagraphPage {
    /// 整部稿件的段数。
    pub total: u32,
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Paragraph {
    pub id: ParagraphId,
    pub text: String,
}

/// 提交编辑：一次编辑意图里的全部变更，要么都写下，要么都不写。撤销以它为一步。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CommitEdit {
    pub manuscript: ManuscriptId,
    /// 改之前看到的“正文与结构”分区版本。对不上就报 `EDIT_STALE`。
    pub base: DataVersion,
    /// 按顺序执行，后一项的位置以前一项改完后的文字为准。
    pub changes: Vec<TextChange>,
}

/// 把一段里 `start..end` 的文字换成 `text`。位置按 UTF-16 码元数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TextChange {
    pub paragraph: ParagraphId,
    pub start: u32,
    pub end: u32,
    pub text: String,
}
