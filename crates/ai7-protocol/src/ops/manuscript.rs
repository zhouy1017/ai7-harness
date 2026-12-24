//! 稿件。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    ids::{ManuscriptId, ParagraphId},
    message::DataVersion,
};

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
