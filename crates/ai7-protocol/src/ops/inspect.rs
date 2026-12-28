//! 开发者模式：看档案、本机检查的原始候选、抽样复核、诊断包。只读，不刷新，不调模型。
//!
//! 开发者模式关着的时候一律答 `INSPECT_REFUSED`。抽样复核要调模型，是一个任务，
//! 见 [`TaskRequest::SampleReview`](super::tasks::TaskRequest::SampleReview)，编辑点了才发。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    findings::{FindingCategory, Recheck},
    layers::LayerOf,
};
use crate::{
    fixed::named,
    ids::{ChapterId, FileToken, FindingId, ManuscriptId, TaskId},
    page::Cursor,
    work::standard::Quoted,
};

named! {
    /// 档案的哪一部分。
    ArchivePart {
        /// 各章的条目。
        Chapters,
        /// 人物。
        People,
        /// 事实。
        Facts,
        /// 事件。
        Events,
        /// 未收的线索。
        Threads,
        /// 泄底的地方。
        Reveals,
        /// 全书的。
        Book,
    }
}

/// 看本书的或者一个书系的档案。本社一层没有档案。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadArchive {
    pub of: LayerOf,
    pub part: ArchivePart,
    pub after: Option<Cursor>,
}

/// 一条，照存着的样子排成几栏。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ArchiveLine {
    pub chapter: Option<ChapterId>,
    pub title: String,
    pub fields: Vec<ArchiveField>,
    /// 出处，程序回稿件取的。
    pub seen: Vec<Quoted>,
    /// 稿件后来改过，这一条还没有更新。
    pub stale: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ArchiveField {
    pub name: String,
    pub value: String,
}

/// 导出档案。文件开头写明含有稿件的内容，要当稿件对待。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportArchive {
    pub of: LayerOf,
    pub to: FileToken,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadLocalCandidates {
    pub manuscript: ManuscriptId,
    /// 只要没有复审过的。
    pub unreviewed_only: bool,
    pub after: Option<Cursor>,
}

/// 本机检查找出来的一处，没有筛过的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LocalCandidate {
    /// 哪一条检查找到的。
    pub check: String,
    pub category: FindingCategory,
    pub seen: Quoted,
    pub fix: Option<String>,
    /// 模型复审怎么说。空的是没有复审过。
    pub recheck: Option<Recheck>,
    pub reason: Option<String>,
    pub finding: Option<FindingId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSampleReview {
    pub manuscript: ManuscriptId,
}

/// 抽样复核的结果，只用来估计准不准，不改标记。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SampleReview {
    /// 空的是还没有做过。
    pub task: Option<TaskId>,
    /// 抽了几条，两次说法一样的几条、不一样的几条、拿不准的几条。
    pub sampled: u32,
    pub agreed: u32,
    pub disagreed: u32,
    pub unsure: u32,
    pub differences: Vec<SampleDifference>,
    pub at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SampleDifference {
    pub finding: FindingId,
    pub seen: Option<Quoted>,
    /// 独立再看一次，说了什么。
    pub says: String,
}

named! {
    /// 诊断包里放了什么。没有书稿、档案、书名、人名和文件路径。
    DiagnosticPart {
        /// 后台服务每次怎么退出的。
        Exits,
        /// 任务记录。
        Tasks,
        /// 用量。
        Usage,
        /// 各样东西的版本。
        Versions,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct WriteDiagnostics {
    pub to: FileToken,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct WrittenDiagnostics {
    pub parts: Vec<DiagnosticPart>,
    pub bytes: u64,
}
