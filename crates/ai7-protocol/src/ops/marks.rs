//! 稿面上的标记。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    ids::{
        BundleId, DecisionId, FindingId, IntentId, ManuscriptId, MarkId, ParagraphId, ReplyId,
        RoundId, VersionId,
    },
    message::DataVersion,
    ops::import::HiddenWhy,
    page::Cursor,
    position::Position,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum MarkKind {
    /// 修改建议。
    Suggestion,
    /// 批注。
    Comment,
    /// 备注，只有编辑自己看。
    Note,
    /// 高亮。
    Highlight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum MarkState {
    Open,
    Accepted,
    Rejected,
    /// 批注已处理。
    Resolved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum MarkOrigin {
    Editor,
    Model,
    /// 导入的稿件里带来的。
    Author,
}

/// 谁提的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "from", rename_all = "snake_case")]
pub enum MarkSource {
    Editor,
    /// `tier` 空的是旧版没有记。
    Model {
        name: String,
        tier: Option<ModelTier>,
    },
    Author {
        name: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ModelTier {
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Mark {
    pub id: MarkId,
    pub kind: MarkKind,
    /// `placed` 为假时是最后一次认得的位置，不能拿来改稿。
    pub position: Position,
    pub placed: bool,
    /// 冲突：这处文字已经照另一条建议改了，是哪一条。它的 `placed` 是假的，但不算“位置待确认”：
    /// 文字去了哪里是知道的，要编辑定的是这一条还要不要。重新定位以后就没有了。
    pub conflict: Option<MarkId>,
    /// 当时的原文。
    pub quote: String,
    /// 修改建议才有：换成什么。
    pub replacement: Option<String>,
    /// `replacement` 里在原件上看不见的几处，按先后排，不重叠。没有就不带。带着的接受不了：写进稿件，
    /// 它们就变成看得见的了。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hidden: Option<Vec<HiddenWords>>,
    pub body: Option<String>,
    pub state: MarkState,
    pub source: MarkSource,
    pub finding: Option<FindingId>,
    pub round: Option<RoundId>,
    pub bundle: Option<MarkBundle>,
    /// 恢复旧版时退回来的，所以又等着处置。再处置一次，或者从那次恢复返回，就没有了。
    pub returned: Option<MarkReturned>,
    /// 下面有几条回复。
    pub replies: u32,
    /// Unix 秒。
    pub created_at: i64,
}

/// 换上去的字里在原件上看不见的一处：第几个 UTF-16 单位起、到第几个以前，是怎么藏的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct HiddenWords {
    pub start: u32,
    pub end: u32,
    pub why: HiddenWhy,
}

/// 处置过的一条，为什么又等着处置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MarkReturned {
    pub why: ReturnedWhy,
    /// 当时的文字留在哪一版，就是恢复以前那一版。
    pub kept: VersionId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReturnedWhy {
    /// 接受过，改上去的文字退回了。
    Accepted,
    /// 编辑自己改过这一处，改的字退掉了。
    Edited,
}

/// 同一组的一起处置，处置其中一条就是处置整组。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MarkBundle {
    pub id: BundleId,
    /// 跨几段的批注拆成几条，这是第几部分，从 1 起。几处一起改的建议没有先后。
    pub place: Option<u32>,
    /// 这一组一共几条。
    pub size: u32,
    /// 其中几条已经写进稿件了。只有恢复过旧版的，才会有的写进了、有的又开着：那时整组接受不了，拒绝和
    /// 重新打开也只办没写进去的那几条。
    pub written: u32,
}

/// 取一页标记。应答里的版本号是“标记与处置”分区的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMarks {
    pub manuscript: ManuscriptId,
    pub which: WhichMarks,
    pub after: Option<Cursor>,
}

/// 要哪些标记。除了最后一种，都不含没经过复审的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "by", rename_all = "snake_case")]
pub enum WhichMarks {
    /// 这几段上的，按段的先后再按位置。取下一页时给同样的几段。
    Paragraphs { paragraphs: Vec<ParagraphId> },
    /// 按条件，按在稿件里的先后。
    Matching { filter: MarkFilter },
    /// 位置待确认的，不含冲突的。
    Unplaced,
    /// 还没处置、和已经接受的另一条冲突的。
    Conflicts,
    /// 旧版带来、没经过复审的本地检查结果。
    Unreviewed,
}

/// 每一项给几种就是其中任一种，空的是都要。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MarkFilter {
    pub states: Vec<MarkState>,
    pub kinds: Vec<MarkKind>,
    pub origins: Vec<MarkOrigin>,
}

/// 从一处往后（或往前）找下一条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadNextMark {
    pub manuscript: ManuscriptId,
    pub filter: MarkFilter,
    pub from: Position,
    pub backwards: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMarkCounts {
    pub manuscript: ManuscriptId,
}

/// 标记栏上的各项计数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MarkCounts {
    /// 没有的不列。
    pub marks: Vec<MarkCount>,
    /// 其中位置待确认的，不含冲突的。
    pub unplaced: u32,
    /// 其中还没处置、和已经接受的另一条冲突的。
    pub conflicts: u32,
    /// 没经过复审、上面几项都没算进去的。
    pub unreviewed: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MarkCount {
    pub state: MarkState,
    pub kind: MarkKind,
    /// 空的是来源读不出来。
    pub origin: Option<MarkOrigin>,
    pub count: u32,
}

/// 一条标记的决定或者回复，按先后一页一页取。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMarkThread {
    pub manuscript: ManuscriptId,
    pub mark: MarkId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MarkDecision {
    pub id: DecisionId,
    /// 决定以后的状态。
    pub state: MarkState,
    pub reason: Option<String>,
    /// 改过再接受时，实际写进稿件的文字。
    pub applied: Option<String>,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MarkReply {
    pub id: ReplyId,
    /// 署名。
    pub author: String,
    pub body: String,
    pub at: i64,
}

/// 编辑自己加标记，算一步，可以撤销。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AddMarks {
    pub manuscript: ManuscriptId,
    /// 位置是按哪一版“正文与结构”给的。
    pub text: DataVersion,
    pub intent: IntentId,
    /// 选中的文字跨了几段：每段一条，用这个号连成一组，按先后就是第几部分。不跨段的不给。
    pub bundle: Option<BundleId>,
    pub marks: Vec<NewMark>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct NewMark {
    pub id: MarkId,
    pub kind: MarkKind,
    pub position: Position,
    /// 修改建议一定要有，别的一定没有。
    pub replacement: Option<String>,
    pub body: Option<String>,
}

/// 处置和改动标记，一条或者一批：要么全成，要么全不成，算一步。
///
/// 接受修改建议时，稿件里的字在同一次写入里换掉。一次接受几条的，服务先自动留一版；已经有一模一样的一版，
/// 就不另留。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeMarks {
    pub manuscript: ManuscriptId,
    /// 改之前看到的“标记与处置”分区版本。
    pub base: DataVersion,
    /// 看到的“正文与结构”分区版本。
    pub text: DataVersion,
    pub intent: IntentId,
    pub changes: Vec<MarkChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MarkChange {
    /// 接受、拒绝、处理完、重新打开。`applied` 只在改过再接受时给，是实际写进稿件的文字。
    Decide {
        decision: DecisionId,
        mark: MarkId,
        state: MarkState,
        reason: Option<String>,
        applied: Option<String>,
    },
    Reply {
        reply: ReplyId,
        mark: MarkId,
        body: String,
    },
    /// 换掉种类和内容。批注转为修改建议用它。
    Rewrite {
        mark: MarkId,
        #[serde(rename = "to")]
        kind: MarkKind,
        replacement: Option<String>,
        body: Option<String>,
    },
    /// 重新定位，原文跟着换成新位置上的。
    Place {
        mark: MarkId,
        position: Position,
    },
    Remove {
        mark: MarkId,
    },
}
