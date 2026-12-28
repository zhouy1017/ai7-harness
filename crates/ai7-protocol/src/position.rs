//! 稿件里的位置。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ids::{ChapterId, ParagraphId};

/// 一段里的一处文字：段号加段内区间 `start..end`，按 UTF-16 码元数，左闭右开。
///
/// 规则和 `ai7_text::TextRange` 是同一套：倒着的、超出段末的、切开代理对的都报
/// [`PositionInvalid`](crate::error::PositionInvalid)，不自动修正。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub paragraph: ParagraphId,
    pub start: u32,
    pub end: u32,
}

/// 章条目里的一个人：哪一章、这一章里的第几个。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MentionKey {
    pub chapter: ChapterId,
    pub number: u32,
}
