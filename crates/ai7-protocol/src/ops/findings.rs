//! 原始发现和覆盖账。
//!
//! 应答里的版本号是“发现与覆盖”“标记与处置”“正文与结构”三个分区的版本之和：处置一条，还剩几条就跟着变；
//! 稿件一改，位置和“改动后未查”也跟着变。只有 [`FindingCounts`] 不看稿件，是前两个分区的。
//!
//! 发现和标记分开存：要落稿的才变成标记，没有落稿的不算编辑不采纳。处置标记用
//! [`marks.change`](super::marks::ChangeMarks)，在哪一页处置都一样。编辑自己写的、作者带来的批注不是发现，
//! 在 [`marks.page`](super::marks::ReadMarks) 里。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    fixed::named,
    ids::{ChapterId, FindingId, ManuscriptId, MarkId, RoundId, TaskId},
    ops::marks::MarkState,
    page::Cursor,
    work::{
        order::{GapWhy, Span},
        standard::{Level, Quoted},
    },
};

named! {
    /// 批注总览的三种看法。是同一份数据的筛选，会有重叠，条数不相加。
    FindingView {
        /// 要和作者谈的：判断类。
        WithAuthor,
        /// 逐章要改的，按稿件先后。
        ByChapter,
        /// 机械类，可以成批处理。
        Batch,
    }
}

named! {
    /// 发现是哪一类。
    FindingCategory {
        /// 错别字。
        Typo,
        /// 用词和语法。
        Wording,
        /// 标点和数字用法。
        Punctuation,
        /// 体例。
        Format,
        /// 称谓和名称。
        Naming,
        /// 情节和逻辑。
        Plot,
        /// 时间。
        Timeline,
        /// 人物设定。
        Character,
        /// 事实存疑。
        Fact,
        /// 别的。
        Other,
    }
}

named! {
    /// 把握，三档，各有书面判据。没有分数。
    Sureness {
        /// 确定。
        Certain,
        /// 多半是。
        Likely,
        /// 存疑。
        Doubt,
    }
}

named! {
    /// 一条发现现在去了哪里。
    FindingFate {
        /// 刚找到，还没有定去向。
        Open,
        /// 转成了标记。
        Landed,
        /// 并进了别的发现。
        Merged,
        /// 舍弃，写着理由。
        Dropped,
        /// 只列在报告里。
        Listed,
        /// 待对底本：拿不准是当时的写法还是错字，不算错。
        Collate,
        /// 稿件改动以后不成立了。
        Withdrawn,
    }
}

named! {
    /// 一条发现是谁找到的。
    FindingOrigin {
        /// 本地规则。
        Rules,
        /// 模型。
        Model,
    }
}

named! {
    /// 模型复审、回读核对怎么答的。漏答的算拿不准。
    Recheck {
        /// 该改。
        Change,
        /// 不用改。
        Keep,
        /// 拿不准。
        Unsure,
    }
}

named! {
    /// 稿件改动以后，一条旧结论还算不算数。
    Standing {
        /// 算数。
        Keep,
        /// 要按改动更新。
        Update,
        /// 要重做。
        Redo,
    }
}

/// 取一页发现。一次一页，按稿件先后；没有位置的排在最后。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadFindings {
    pub manuscript: ManuscriptId,
    /// 空的是不分看法，全部。
    pub view: Option<FindingView>,
    pub filter: Box<FindingFilter>,
    pub after: Option<Cursor>,
}

/// 每一项给几种就是其中任一种，空的是都要。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FindingFilter {
    /// 只要这几条，如从一处缺口点过来看的那一条。
    pub ids: Vec<FindingId>,
    pub chapters: Vec<ChapterId>,
    pub categories: Vec<FindingCategory>,
    pub sureness: Vec<Sureness>,
    pub fates: Vec<FindingFate>,
    /// 转成的标记处置到了哪一步。给了的，没有转成标记的就不列。
    pub states: Vec<MarkState>,
    pub origins: Vec<FindingOrigin>,
    /// 只要这个任务找到的。
    pub task: Option<TaskId>,
    /// 真的是只要低把握的，假的是只要不低的。
    pub low: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Finding {
    pub id: FindingId,
    pub task: TaskId,
    pub category: FindingCategory,
    /// 在哪几种看法里看得到。空的是哪一种里都没有，如并掉的、舍弃的。
    pub views: Vec<FindingView>,
    pub chapter: Option<ChapterId>,
    /// 位置和原文，程序回稿件核对过的。空的是没能定位。
    pub seen: Option<Quoted>,
    /// 矛盾的另外几头，也是核对过的。
    pub related: Vec<Quoted>,
    pub reason: String,
    /// 建议改成什么。只指出问题的没有。
    pub fix: Option<String>,
    /// 依据哪条规则、哪个来源。空的要标“未核实”。
    pub basis: Option<String>,
    /// 依据的是哪一档审阅标准。和用字、标点无关的没有。
    pub standard: Option<Level>,
    pub sureness: Sureness,
    /// 低把握：程序照档位、依据是不是推断、引文有没有定位来标。照样列出，只影响排序和筛选。
    pub low: bool,
    /// 能不能成批处理。
    pub batch: bool,
    pub recheck: Option<Recheck>,
    pub fate: FindingFate,
    /// 转成了哪条标记，它现在处置到了哪一步。没有转成标记的，两样都空着。
    pub mark: Option<MarkId>,
    pub mark_state: Option<MarkState>,
    /// 并进了哪一条。
    pub merged_into: Option<FindingId>,
    /// 舍弃、合并、撤销的理由。
    pub fate_reason: Option<String>,
    /// 空的是稿件改动以后还没有比过。
    pub standing: Option<Standing>,
    /// 哪个模型找到的。本地规则找到的没有。
    pub model: Option<String>,
    pub round: RoundId,
    pub found_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadFindingCounts {
    pub manuscript: ManuscriptId,
    pub task: Option<TaskId>,
}

/// 总览上的几组数。各组分别数，互相不相加。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FindingCounts {
    pub views: Vec<ViewCount>,
    /// 没有的不列。
    pub categories: Vec<CategoryCount>,
    pub fates: Vec<FateCount>,
    /// 没有来源、标“未核实”的。
    pub unsourced: u32,
    /// 没有复核的低把握。
    pub low: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ViewCount {
    pub view: FindingView,
    /// 这种看法里一共几条，处置过的也在内。
    pub total: u32,
    /// 其中转成了标记、还等着处置的。页签上写的是它，0 就是“这一类没有了”。
    pub open: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CategoryCount {
    pub category: FindingCategory,
    pub count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FateCount {
    pub fate: FindingFate,
    pub count: u32,
}

named! {
    /// 审阅的哪一个阶段。
    CoverageStage {
        /// 本地规则检查。
        LocalCheck,
        /// 本地候选的模型复审。
        Recheck,
        /// 分段细查。
        CloseCheck,
        /// 通读：段落已读。
        Read,
        /// 跨卷疑点已核。和“段落已读”分开记。
        CrossCheck,
        /// 汇总和回读核对。
        Reconcile,
    }
}

named! {
    /// 按什么数。
    CoverageUnit {
        Paragraph,
        Chapter,
        /// 卷、部。
        Volume,
        /// 全书。
        Manuscript,
    }
}

named! {
    /// 查到了没有。
    CoverageState {
        /// 已核。
        Checked,
        /// 按改动更新过。
        Updated,
        /// 只有小改，沿用旧结果。
        MinorKept,
        /// 沿用旧稿结论，未复核。
        KeptUnchecked,
        /// 未核。
        Unchecked,
        /// 改动后未查。
        Changed,
        /// 跳过：条件不成立，不用查。
        Skipped,
        /// 低把握的，没有复核。
        Low,
        /// 服务商拒单。
        Refused,
        /// 结果不明。
        Unknown,
        /// 待重定位。
        Unplaced,
        /// 没读全。
        NotReadWhole,
        /// 待补查：用的技能退了版。
        ToRecheck,
    }
}

named! {
    /// 全书的结论是怎么来的。
    WholeBook {
        /// 还没有。
        None,
        /// 通读全书。
        Read,
        /// 按改动更新。
        Updated,
        /// 小改沿用。
        MinorKept,
        /// 沿用旧稿结论，未复核。
        KeptUnchecked,
    }
}

named! {
    /// 一处缺口的下一步。
    GapNext {
        /// 续审：接着做那个任务。
        Continue,
        /// 补查：用 [`ReviewRange::Gaps`](super::review::ReviewRange::Gaps) 另起一个，给这一章、这一种。
        Fill,
        /// 补查低把握的：也是 `Gaps`，`states` 只给 `low`。
        FillLow,
        /// 重新定位 [`CoverageGap::mark`] 那条标记，用 [`MarkChange::Place`](super::marks::MarkChange::Place)。
        Place,
        /// 看 [`CoverageGap::finding`] 那一条：它没有定住位置，也就没有标记可挪，编辑看过说明自己去找。
        SeeFinding,
        /// 先看发送记录。
        SeeSends,
        /// 先去配模型。
        SetUpModel,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadCoverage {
    pub manuscript: ManuscriptId,
}

/// 覆盖账的总数。如实分列，缺查的不报成查完。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Coverage {
    pub whole: WholeBook,
    pub stages: Vec<StageCoverage>,
    /// 改动后未查的有几段。
    pub changed: u32,
    /// 待对底本的有几条。
    pub collate: u32,
    /// 没有落稿的条目：合并、舍弃。
    pub merged: u32,
    pub dropped: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct StageCoverage {
    pub stage: CoverageStage,
    pub unit: CoverageUnit,
    /// 没有的不列。
    pub counts: Vec<CoverageCount>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CoverageCount {
    pub state: CoverageState,
    pub count: u32,
}

/// 各章查到了哪里，按稿件先后，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadChapterCoverage {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ChapterCoverage {
    /// 空的是第一章以前的内容。
    pub chapter: Option<ChapterId>,
    pub title: Option<String>,
    pub stages: Vec<StageCoverage>,
    pub findings: u32,
    /// 其中转成了标记、还等着处置的。
    pub open: u32,
}

/// 缺口，按稿件先后，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadGaps {
    pub manuscript: ManuscriptId,
    /// 只要这个任务留下的。
    pub task: Option<TaskId>,
    /// 只要这几种。空的是都要。
    pub states: Vec<CoverageState>,
    pub after: Option<Cursor>,
}

/// 一处没有查到的地方。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CoverageGap {
    pub stage: CoverageStage,
    pub state: CoverageState,
    pub chapter: Option<ChapterId>,
    /// 稿件的哪几处，点开跳过去。
    pub spans: Vec<Span>,
    pub why: Option<GapWhy>,
    /// 哪个任务留下的。改动以后没查的没有。
    pub task: Option<TaskId>,
    /// 说的是哪一条发现。整段、整章没有查的没有。
    pub finding: Option<FindingId>,
    /// 要重新定位的是哪条标记。别的没有。
    pub mark: Option<MarkId>,
    pub next: GapNext,
}
