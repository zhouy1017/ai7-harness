//! 稿次、版本、比较、恢复。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::manuscript::Paragraph;
use crate::{
    ids::{ChapterId, ManuscriptId, MarkId, ParagraphId, RestoreId, RoundId, SourceId, VersionId},
    message::DataVersion,
    page::Cursor,
};

/// 版本是怎么来的。库里存的就是这些名字。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum VersionKind {
    /// 编辑起名存的。
    Milestone,
    /// 一稿收到时的样子。
    Received,
    /// 批量接受以前自动留的。
    BeforeAccept,
    /// 全部替换以前自动留的。
    BeforeReplace,
    /// 导出以前自动留的。
    BeforeExport,
    /// 恢复以前自动留的。
    BeforeRestore,
    /// 审阅、写作开工时自动留的：任务做的、文档依据的就是这一版。
    BeforeTask,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Version {
    pub id: VersionId,
    pub kind: VersionKind,
    pub name: String,
    pub note: Option<String>,
    /// 属于哪一稿。
    pub round: Option<RoundId>,
    /// 现在定为发稿的就是这一版。
    pub is_final: bool,
    pub characters: u32,
    pub paragraphs: u32,
    /// Unix 秒。
    pub created_at: i64,
}

/// 一页版本，新的在前。应答里的版本号是“稿次与版本”分区的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadVersions {
    pub manuscript: ManuscriptId,
    /// 只要这一稿的。空的是全部。
    pub round: Option<RoundId>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadRounds {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

/// 作者交来的一稿。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Round {
    pub id: RoundId,
    /// 第几稿。
    pub number: u32,
    pub name: Option<String>,
    /// 收到时的样子。
    pub version: VersionId,
    pub source: Option<RoundSource>,
    pub received_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RoundSource {
    pub id: SourceId,
    /// 当时的文件名，不含所在目录。
    pub name: String,
}

/// 只读地看一个版本，一次一页。版本存下就不改，应答里的版本号恒为 0。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadVersionText {
    pub manuscript: ManuscriptId,
    pub version: VersionId,
    pub after: Option<Cursor>,
}

/// 拿来比的一边。
///
/// 两种比较的应答里，只要有一边是现在的稿件，版本号就是“正文与结构”分区的，稿件一改就过期；
/// 两边都是存下的版本，恒为 0，永远不过期。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "at", rename_all = "snake_case")]
pub enum VersionSide {
    /// 现在的稿件。
    Now,
    Version {
        version: VersionId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CompareVersions {
    pub manuscript: ManuscriptId,
    pub old: VersionSide,
    pub new: VersionSide,
    pub after: Option<Cursor>,
}

/// 一章变了多少。按新的一边的先后，去掉的章排在原来的地方。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ChapterDifference {
    /// 空的是第一章以前的内容。
    pub chapter: Option<ChapterId>,
    pub title: String,
    pub change: ChangeKind,
    /// 各有几段。
    pub added: u32,
    pub removed: u32,
    pub changed: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Same,
    Added,
    Removed,
    Changed,
    /// 内容没变，挪了地方。
    Moved,
}

/// 逐段看一章的不同。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CompareChapter {
    pub manuscript: ManuscriptId,
    pub old: VersionSide,
    pub new: VersionSide,
    pub chapter: Option<ChapterId>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ParagraphDifference {
    pub paragraph: ParagraphId,
    pub change: ChangeKind,
    /// 两边各自的样子。没有的一边是空的。
    pub old: Option<Paragraph>,
    pub new: Option<Paragraph>,
    /// 改过的段：依次拼起来的几截。
    pub pieces: Vec<TextPiece>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", content = "text", rename_all = "snake_case")]
pub enum TextPiece {
    Same(String),
    Removed(String),
    Added(String),
}

/// 起名存一版。总会存下，哪怕和上一版一样。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveVersion {
    pub manuscript: ManuscriptId,
    /// 看到的“稿次与版本”分区版本。
    pub base: DataVersion,
    /// 看到的“正文与结构”分区版本：存下的就是编辑看到的。
    pub text: DataVersion,
    pub version: VersionId,
    pub name: String,
    pub note: Option<String>,
}

/// 预览时各样东西是第几版。确认时原样交回，任何一样变了就报 `EDIT_STALE`，要重新确认。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RestoreBasis {
    pub round: Option<RoundId>,
    pub text: DataVersion,
    pub marks: DataVersion,
    pub versions: DataVersion,
    /// 最后一条处置是第几条。
    pub last_decision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadRestorePreview {
    pub manuscript: ManuscriptId,
    pub version: VersionId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RestorePreview {
    pub basis: RestoreBasis,
    /// 会变的段数。
    pub paragraphs: u32,
    /// 接受过、文字要退回，会转回待处置的。
    pub reopened: u32,
    /// 编辑自己改过、改的字要退掉，会转回待处置的。改的字留在恢复以前那一版。
    pub edited: u32,
    /// 找不到原文，会变成位置待确认的。
    pub unplaced: u32,
}

/// 恢复到一个版本。先把现在的样子自动留一版，和上一版一样就不另存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RestoreVersion {
    pub manuscript: ManuscriptId,
    pub restore: RestoreId,
    pub version: VersionId,
    pub basis: RestoreBasis,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadRestores {
    pub manuscript: ManuscriptId,
}

/// 一次还能返回的恢复。嵌套恢复的，最后一次在前，要从它开始返回。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Restored {
    pub restore: RestoreId,
    pub version: VersionId,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadReturnPreview {
    pub manuscript: ManuscriptId,
    pub restore: RestoreId,
}

/// 从这次恢复返回会怎样。之后新加的批注、之后的改判都留着，不在冲突里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReturnPreview {
    pub basis: RestoreBasis,
    pub paragraphs: u32,
    pub conflicts: Vec<ReturnConflict>,
}

/// 恢复以后又动过、返回时不能两全的一处。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "what", rename_all = "snake_case")]
pub enum ReturnConflict {
    /// 恢复以后又改过这一段。返回以后这些字只留在自动留的那一版里。
    Text { paragraph: ParagraphId },
    /// 恢复以后又处置过这一条。返回以后以后来的处置为准。
    Decision { mark: MarkId },
}

/// 返回到恢复以前。只逆转那一次恢复的影响。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReturnFromRestore {
    pub manuscript: ManuscriptId,
    /// 这一次返回自己的号。
    pub restore: RestoreId,
    pub returns: RestoreId,
    pub basis: RestoreBasis,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadRoundRemoval {
    pub manuscript: ManuscriptId,
    pub round: RoundId,
}

/// 删掉导错的一稿会一起去掉什么。不能删的，读的时候就报 `VERSION_REFUSED`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RoundRemoval {
    /// 删掉以后稿件回到哪一版。
    pub back_to: VersionId,
    pub versions: u32,
    /// 这一稿带来的标记。
    pub marks: u32,
    pub basis: RestoreBasis,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RemoveRound {
    pub manuscript: ManuscriptId,
    pub round: RoundId,
    pub basis: RestoreBasis,
}
