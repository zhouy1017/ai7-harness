//! 工单和回执。
//!
//! 两样都要存下来，以后单看自己这一条就读得懂：当时叫模型做什么，存的是说明的正文，不是文件名。
//!
//! 带 `tag` 的几种里，没有内容的也写成 `Done {}`：写成 `Done`，serde 会把多出来的字段悄悄丢掉。

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    standard::ReviewStandard,
    terms::{Mount, Operator},
};
use crate::ids::{
    BookId, ChapterId, DocumentId, ManuscriptId, MarkId, ParagraphId, RoundId, TaskId,
};

/// 工单和回执现在是第几版写法。认不得的写法不能猜着读。
pub const WORK_FORMAT: u32 = 1;

macro_rules! works {
    (
        judging { $($(#[doc = $judging_doc:literal])+ $judging:ident,)+ }
        other { $($(#[doc = $other_doc:literal])+ $other:ident,)+ }
    ) => {
        /// 工作类别。工单按它分派，防重键按它认是不是同一件事，所以是定死的几种，换个说法造不出新的。
        ///
        /// 这里是 R3 要做的几种，后面的随做随加。
        #[derive(
            Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS,
        )]
        #[serde(rename_all = "snake_case")]
        pub enum WorkKind {
            $($(#[doc = $judging_doc])+ $judging,)+
            $($(#[doc = $other_doc])+ $other,)+
        }

        /// 一张工单做什么。要判断对错的几种，必须带着审阅标准：
        ///
        /// ```
        /// use ai7_protocol::work::{order::Work, standard::ReviewStandard};
        /// fn check(standard: ReviewStandard) -> Work {
        ///     Work::CloseCheck { standard }
        /// }
        /// ```
        ///
        /// 不带标准，编译不过：
        ///
        /// ```compile_fail,E0063
        /// use ai7_protocol::work::{order::Work, standard::ReviewStandard};
        /// fn check(_: ReviewStandard) -> Work {
        ///     Work::CloseCheck {}
        /// }
        /// ```
        ///
        /// 可有可无的标准也不行：
        ///
        /// ```compile_fail,E0308
        /// use ai7_protocol::work::{order::Work, standard::ReviewStandard};
        /// fn check(standard: Option<ReviewStandard>) -> Work {
        ///     Work::CloseCheck { standard }
        /// }
        /// ```
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
        #[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
        pub enum Work {
            $($(#[doc = $judging_doc])+ $judging { standard: ReviewStandard },)+
            $($(#[doc = $other_doc])+ $other {},)+
        }

        impl WorkKind {
            pub const ALL: [Self; [$(stringify!($judging),)+ $(stringify!($other),)+].len()] =
                [$(Self::$judging,)+ $(Self::$other,)+];

            /// 要不要判断对错。要的，先得有审阅标准。
            pub const fn judges(self) -> bool {
                matches!(self, $(Self::$judging)|+)
            }
        }

        impl Work {
            pub const fn kind(&self) -> WorkKind {
                match self {
                    $(Self::$judging { .. } => WorkKind::$judging,)+
                    $(Self::$other {} => WorkKind::$other,)+
                }
            }

            /// 要判断对错的一定有。
            pub const fn standard(&self) -> Option<&ReviewStandard> {
                match self {
                    $(Self::$judging { standard })|+ => Some(standard),
                    $(Self::$other {})|+ => None,
                }
            }
        }
    };
}

works! {
    judging {
        /// 本地规则检查，不调模型。
        LocalCheck,
        /// 模型复审本地检查的候选。
        Recheck,
        /// 分段细查。
        CloseCheck,
        /// 单轮专项：只写原始发现和专项报告。
        Scan,
        /// 连贯深读。
        DeepRead,
        /// 汇总、跨章核对和回读核对。
        Reconcile,
        /// 审稿报告，含打分。
        Report,
        /// 改这段。
        RewriteSelection,
        /// 提问。
        Ask,
    }
    other {
        /// 定审阅标准。先于上面的每一种。
        SetStandard,
        /// 只记章条目，不挑错。
        BuildArchive,
        /// 重写评语，不重新打分。
        RewriteComments,
        /// 衍生文章。
        DerivedDocument,
        /// 总管排计划。
        Plan,
    }
}

impl WorkKind {
    /// 在哪个挂载点上做。能用哪些算子由它定。
    pub const fn mount(self) -> Mount {
        match self {
            Self::LocalCheck
            | Self::Recheck
            | Self::CloseCheck
            | Self::Scan
            | Self::SetStandard => Mount::MechanicalPass,
            Self::DeepRead | Self::BuildArchive => Mount::ReadingPass,
            Self::Reconcile => Mount::Reconcile,
            Self::Report | Self::RewriteComments => Mount::ReviewReport,
            Self::DerivedDocument => Mount::DerivedDoc,
            Self::RewriteSelection => Mount::RewriteSelection,
            Self::Ask => Mount::Ask,
            Self::Plan => Mount::AgentWorkspace,
        }
    }
}

/// 一张工单。总管一次把整份计划的几张都排好，用 `depends_on` 写明先后。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct WorkOrder {
    /// 见 [`WORK_FORMAT`]。
    pub format: u32,
    pub task: TaskId,
    pub key: OrderKey,
    /// 等哪几张做完才能开始。停下一张，只挡住等着它的。
    pub depends_on: Vec<OrderKey>,
    /// 补哪个缺口、答哪个还没定的问题，一句话。
    pub why: String,
    /// 编辑的原话：提的问题、专项要查什么。逐字，没有说就空着。
    pub asked: Option<String>,
    pub work: Work,
    pub target: Target,
    /// 读稿件的哪几处。整章、整本也写明头尾；空的是不读正文。
    pub spans: Vec<Span>,
    pub grant: Grant,
    /// 按先后。焊死在头尾的几步由程序按挂载点补上，不写在这里。
    pub steps: Vec<Step>,
}

/// 一个任务里的哪一张工单，如 `check-3`。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(transparent)]
pub struct OrderKey(pub String);

/// 对着什么做。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "on", rename_all = "snake_case", deny_unknown_fields)]
pub enum Target {
    Manuscript { manuscript: ManuscriptId },
    Chapter { chapter: ChapterId },
    Mark { mark: MarkId },
    Document { document: DocumentId },
}

/// 稿件里连着的一片，可以跨段。左闭右开。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Span {
    pub from: Spot,
    pub to: Spot,
}

/// 一段里的一个位置，按 UTF-16 码元数。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Spot {
    pub paragraph: ParagraphId,
    pub offset: u32,
}

/// 整单的授权，编辑确认一次就冻结。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    pub scope: AuthScope,
    /// 授权代。授权一改就加一，对不上的停。
    pub epoch: u32,
    /// 撤销代。退版或撤权就加一，比冻结的优先。
    pub revocation: u32,
    /// 稿次。
    pub round: RoundId,
}

/// 授权域：准用哪几本书的材料。书系里别的卷没有列进来，就不能带出去。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(transparent)]
pub struct AuthScope(pub BTreeSet<BookId>);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Step {
    /// 这张单里不重。
    pub id: String,
    pub op: Operator,
    /// 收哪几步的产出，每步取它用得上的那一样。只能是排在它前面的。
    pub takes: Vec<String>,
    /// 给模型的说明，按先后。不调模型的步骤没有。
    pub instructions: Vec<Instruction>,
    /// 除了一问一答还要什么能力。空的，两条轨都能做。
    pub needs: Vec<Need>,
}

/// 给模型的一份说明：技能或固定的提示词。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Instruction {
    /// 当时叫什么。
    pub name: String,
    pub version: u32,
    /// 当时的全文。文件后来改了、删了，都不影响读这条记录。
    pub text: String,
}

/// 只有接口直连才有的能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Need {
    /// 让模型自己多轮取材料。
    ToolLoop,
    /// 联网搜索。
    WebSearch,
}

/// 回执：一张工单做成了什么。由程序从库里算，不听模型自己说。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Receipt {
    /// 见 [`WORK_FORMAT`]。
    pub format: u32,
    pub task: TaskId,
    pub order: OrderKey,
    /// 做的是什么，照的哪一份标准。
    pub work: Work,
    pub target: Target,
    pub ending: Ending,
    /// 核过了的地方。查完没有发现的也算。
    pub checked: Vec<Span>,
    pub products: Vec<Product>,
    /// 真的发给过模型的说明。
    pub instructions: Vec<Instruction>,
}

/// 怎么收的尾。有缺口的，写不成“做完了”。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub enum Ending {
    Done {},
    DoneWithGaps {
        gaps: Vec<Gap>,
    },
    /// 停下了。已经交出来的照留。
    Interrupted {
        gaps: Vec<Gap>,
    },
}

impl Ending {
    pub fn gaps(&self) -> &[Gap] {
        match self {
            Self::Done {} => &[],
            Self::DoneWithGaps { gaps } | Self::Interrupted { gaps } => gaps,
        }
    }
}

/// 没有做到的一处。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Gap {
    /// 卡在哪一步。
    pub step: Option<String>,
    /// 稿件的哪几处因此没有核。
    pub spans: Vec<Span>,
    pub why: GapWhy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum GapWhy {
    /// 这一类工作不准用这个算子，如单轮专项写档案。
    OpNotAllowed { op: Operator },
    /// 要用的材料不在授权里。
    OutsideGrant {},
    /// 现在配好的通道没有这个能力。
    ToolMissing { need: Need },
}

/// 交出来的一样东西。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Product {
    /// 落进原始发现的。查过而一条也没有，写 0；没有查成的不列这一样，免得读成“没有发现”。
    Findings {
        found: u32,
        /// 其中没有来源、标了“未核实”的。
        unsourced: u32,
    },
    /// 一份文档的新版本。
    Document { document: DocumentId },
}
