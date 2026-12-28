//! 书系：成员和卷次、并进书系资料没有、各卷对不上的、逐卷授权、旧卷更正。归“书目”分区。
//!
//! 书系的规则、资料用 [`rules`](super::rules)、[`materials`](super::materials) 的书系一层；
//! 前情提要这些书系文档是 [`TaskRequest::Write`](super::tasks::TaskRequest::Write) 带着书系范围写的。
//! 加入、移出都不重读旧卷，也不调模型。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    fixed::named,
    ids::{BookId, ChapterId, CorrectionId, ManuscriptId, MarkId, SeriesId, TaskId},
    message::DataVersion,
    page::Cursor,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadOneSeries {
    pub series: SeriesId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SeriesDetail {
    pub id: SeriesId,
    pub name: String,
    pub note: Option<String>,
    /// 按卷次。
    pub volumes: Vec<Volume>,
    /// 待处理的：对不上的几处、等确认的规则建议几条。
    pub conflicts: u32,
    pub suggestions: u32,
    /// 成员变动，新的在前。
    pub changes: Vec<MemberChanged>,
}

named! {
    /// 这一卷在书系资料里怎样。
    VolumeStanding {
        /// 定论：已经发稿。
        Settled,
        /// 暂定：还在编。
        Tentative,
        /// 略旧：后来改过，下次有任务时再并。
        Stale,
        /// 还没有并进来。
        NotAdded,
        /// 编辑说了不参与。
        Excluded,
        /// 没有稿件，只有以前的资料，不能并进来。
        NoText,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Volume {
    pub book: BookId,
    pub manuscript: Option<ManuscriptId>,
    pub title: String,
    /// 第几卷。没有排是空的。
    pub number: Option<u32>,
    /// 设过发稿版本，就是已出版。
    pub published: bool,
    pub standing: VolumeStanding,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MemberChanged {
    pub title: String,
    /// 真的是加入，假的是移出。
    pub joined: bool,
    pub at: i64,
}

/// 新建书系，或者改名：没有见过的号就加上。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveSeries {
    pub base: DataVersion,
    pub series: SeriesId,
    pub name: String,
    pub note: Option<String>,
}

/// 改成员。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeMembers {
    pub base: DataVersion,
    pub series: SeriesId,
    pub change: MemberChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum MemberChange {
    /// 加入。已经在别的书系里的，报 `SERIES_REFUSED` 的 `in_another`。
    Add { book: BookId, number: Option<u32> },
    /// 移出。书系资料里来自它的撤掉，书自己的一样不少。
    Remove { book: BookId },
    /// 照给的先后重排卷次。
    Order { books: Vec<BookId> },
    /// 参不参与书系资料和核对。
    TakePart { book: BookId, on: bool },
}

/// 加入、移出、删除以前，看会发生什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSeriesImpact {
    pub series: SeriesId,
    pub change: SeriesStep,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SeriesStep {
    Add {
        book: BookId,
    },
    Remove {
        book: BookId,
    },
    /// 删掉整个书系。
    Delete {},
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SeriesImpact {
    /// 多用或者不再用几条书系规则。
    pub rules: u32,
    /// 几份资料看得到、看不到了。
    pub materials: u32,
    /// 书系资料里几条会加上或撤掉。加入时还没有并，是 0。
    pub entries: u32,
    /// 牵涉几本书。
    pub books: u32,
}

named! {
    /// 删书系时，它的规则和资料怎么办。
    HandDown {
        /// 下放给每一本成员书。
        ToBooks,
        /// 不留。
        Discard,
    }
}

/// 删掉书系。成员书和它们的数据都不动。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RemoveSeries {
    pub base: DataVersion,
    pub series: SeriesId,
    pub rules: HandDown,
    pub materials: HandDown,
}

named! {
    /// 两卷对不上的一处，对着原文看下来是什么。
    SeriesVerdict {
        /// 是矛盾。
        Contradiction,
        /// 不矛盾。
        Consistent,
        /// 记错了，两处原文说的一样。
        Misrecorded,
        /// 说不准。
        Undecided,
        /// 前一卷的原文取不到，没法核。
        CannotCheck,
    }
}

named! {
    /// 编辑怎么处置两卷对不上的一处。
    SeriesSettled {
        /// 改这一卷。
        FixHere,
        /// 改旧的那一卷，记成更正。
        FixEarlier,
        /// 有意改的，从这一卷起就是这样，以后不再提。
        Intended,
        /// 不是同一个人。
        NotSamePerson,
        /// 是同一个人。
        SamePerson,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSeriesConflicts {
    pub series: SeriesId,
    /// 处置过的也要。
    pub all: bool,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SeriesConflict {
    /// 哪一处，照原样交回来。
    pub conflict: String,
    /// 说的是什么，如“周渡的年龄”。
    pub about: String,
    pub sides: Vec<VolumeQuote>,
    /// 空的是还没有核。
    pub verdict: Option<SeriesVerdict>,
    pub reason: Option<String>,
    pub settled: Option<SeriesSettled>,
    /// 落在这一卷稿件上的标记。
    pub mark: Option<MarkId>,
    pub task: Option<TaskId>,
    pub at: i64,
}

/// 一卷里的一处原文，点开跳过去。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct VolumeQuote {
    pub book: BookId,
    pub manuscript: ManuscriptId,
    pub title: String,
    pub chapter: Option<ChapterId>,
    pub chapter_title: Option<String>,
    /// 现在的位置。那一处改过、找不到了是空的。
    pub at: Option<crate::position::Position>,
    /// 取不到原文是空的。
    pub quote: Option<String>,
    /// 这一卷说的是暂定的，还是定论。
    pub settled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SettleConflict {
    pub base: DataVersion,
    pub series: SeriesId,
    pub conflict: String,
    pub how: SeriesSettled,
    pub reason: Option<String>,
}

named! {
    /// 一卷的什么可以给别的卷用。
    Reusable {
        /// 资料。
        Materials,
        /// 核查过的断言和证据。
        Evidence,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReuseGrant {
    pub from: BookId,
    pub from_title: String,
    pub to: BookId,
    pub to_title: String,
    pub what: Reusable,
    pub at: i64,
}

/// 逐卷授权，撤回也是它。撤回以后马上不能再用，已经写好的不动。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GrantReuse {
    pub base: DataVersion,
    pub series: SeriesId,
    pub from: BookId,
    pub to: BookId,
    pub what: Reusable,
    pub on: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadCorrections {
    pub series: SeriesId,
    pub after: Option<Cursor>,
}

/// 旧卷的一条更正，和受影响的卷。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Correction {
    pub id: CorrectionId,
    pub place: VolumeQuote,
    pub was: String,
    pub becomes: String,
    pub reason: Option<String>,
    pub affected: Vec<AffectedVolume>,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AffectedVolume {
    pub book: BookId,
    pub title: String,
    /// 几处可能要跟着改。
    pub places: u32,
}

/// 记一条旧卷更正。只记下来，不改旧卷的稿件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CorrectVolume {
    pub base: DataVersion,
    pub series: SeriesId,
    pub correction: CorrectionId,
    pub book: BookId,
    pub at: crate::position::Position,
    pub was: String,
    pub becomes: String,
    pub reason: Option<String>,
}
