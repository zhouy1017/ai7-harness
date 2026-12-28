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
    status::{Pause, Refusal, TaskState},
    terms::{Channel, DocumentKind, Mount, Operator, SampleBy, Select, When},
};
use crate::{
    fixed::{named, tagged},
    ids::{
        AsideId, BookId, ChapterId, ComparisonId, ConversationId, DocumentId, ManuscriptId, MarkId,
        MaterialId, ParagraphId, RoundId, SeriesId, SkillDraftId, TaskId, VersionId, WordListId,
    },
    ops::layers::LayerOf,
};

/// 工单和回执现在是第几版写法。
pub const WORK_FORMAT: u32 = 1;

/// 第几版写法。存着的时候是一个数，只认 [`WORK_FORMAT`]：别的版本整张读不进来，不猜着读。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(try_from = "u32", into = "u32")]
#[ts(type = "number")]
pub struct Format;

impl TryFrom<u32> for Format {
    type Error = String;

    fn try_from(found: u32) -> Result<Self, Self::Error> {
        (found == WORK_FORMAT)
            .then_some(Self)
            .ok_or_else(|| format!("认不得第 {found} 版的工单写法"))
    }
}

impl From<Format> for u32 {
    fn from(_: Format) -> Self {
        WORK_FORMAT
    }
}

macro_rules! works {
    (
        judging { $($(#[doc = $judging_doc:literal])+ $judging:ident,)+ }
        other { $($(#[doc = $other_doc:literal])+ $other:ident,)+ }
    ) => {
        /// 工作类别。工单按它分派，防重键按它认是不是同一件事，所以是定死的几种，换个说法造不出新的。
        ///
        /// R3、R4 要做的都在这里。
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
        /// 联网核查：依据取回的摘录判断一条断言。
        FactCheck,
        /// 文档里的一条条和稿件核对。
        CompareDocument,
        /// 跨卷核对：两卷说法对不上的，判是不是真矛盾。
        CompareVolumes,
        /// 抽样复核：不看原来的结论，重新独立判断一次，只用来估计准确率。
        SampleReview,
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
        /// 把这一卷的事实并入书系档案。不读任何一卷的正文。
        SeriesArchive,
        /// 把外文资料译成中文。发的是资料，不是书稿。
        Translate,
        /// 把不规整的字表整理成一条一条。发的是字表，不是书稿。
        ArrangeWords,
        /// 把外来的说明转成技能草稿。
        DraftSkill,
        /// 从处置和修改里归纳规则建议和习惯。只发短片段和理由。
        Learn,
        /// Agent 工作区里的一轮对话。
        Converse,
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
            | Self::SampleReview
            | Self::SetStandard => Mount::MechanicalPass,
            Self::DeepRead | Self::BuildArchive => Mount::ReadingPass,
            Self::Reconcile
            | Self::FactCheck
            | Self::CompareDocument
            | Self::CompareVolumes
            | Self::SeriesArchive => Mount::Reconcile,
            Self::Report | Self::RewriteComments => Mount::ReviewReport,
            Self::DerivedDocument => Mount::DerivedDoc,
            Self::RewriteSelection => Mount::RewriteSelection,
            Self::Ask => Mount::Ask,
            Self::Plan
            | Self::Translate
            | Self::ArrangeWords
            | Self::DraftSkill
            | Self::Learn
            | Self::Converse => Mount::AgentWorkspace,
        }
    }
}

/// 一张工单。总管一次把整份计划的几张都排好，用 `depends_on` 写明先后。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct WorkOrder {
    pub format: Format,
    pub task: TaskId,
    pub key: OrderKey,
    /// 等哪几张做完才能开始。停下一张，只挡住等着它的。
    pub depends_on: Vec<OrderKey>,
    /// 补哪个缺口、答哪个还没定的问题，一句话。
    pub why: String,
    /// 编辑的原话：提的问题、专项要查什么。逐字，没有说就空着。
    pub asked: Option<String>,
    pub work: Work,
    /// 做出来的东西交给谁看。什么材料不能给模型，由它定。
    pub channel: Channel,
    /// 写哪一种文档。不写文档的没有。
    pub document: Option<DocumentKind>,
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
    /// 开工那一刻稿件的哪一版。以后稿件再改，这张单做的还是它。
    pub version: VersionId,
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
    /// 怎么取、怎么抽、什么时候才做。照算子的默认做法就空着。
    pub params: Option<Params>,
    /// 给模型的说明，按先后。不调模型的步骤没有。
    pub instructions: Vec<Instruction>,
    /// 除了一问一答还要什么能力。空的，两条轨都能做。
    pub needs: Vec<Need>,
}

/// 一步的参数。每一种只给一个算子用，见 [`Params::op`]。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "for", deny_unknown_fields)]
pub enum Params {
    #[serde(rename = "fetch.paragraphs")]
    Paragraphs {
        select: Select,
        /// 点名的那几处。空的就是整张单的 `spans`。
        spans: Vec<Span>,
        /// 前后各多带几段，只给看，不算核过。
        around: u32,
    },
    #[serde(rename = "fetch.chapter_sample")]
    ChapterSample {
        /// 按先后各抽一些，凑够为止。
        by: Vec<SampleBy>,
        chapters: u32,
        /// 避开泄底的那几章。对外的一定要避。
        avoid_spoilers: bool,
    },
    #[serde(rename = "fetch.sentence_scan")]
    SentenceScan {
        /// 找哪些词。空的照收到的规则和字表找。
        words: Vec<String>,
    },
    #[serde(rename = "control.when")]
    When { when: When },
}

impl Params {
    /// 给哪个算子用的。给错了的那一步不能做。
    pub const fn op(&self) -> Operator {
        match self {
            Self::Paragraphs { .. } => Operator::FetchParagraphs,
            Self::ChapterSample { .. } => Operator::FetchChapterSample,
            Self::SentenceScan { .. } => Operator::FetchSentenceScan,
            Self::When { .. } => Operator::ControlWhen,
        }
    }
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

named! {
    /// 只有接口直连才有的能力。
    Need {
        /// 让模型自己多轮取材料。
        ToolLoop,
        /// 联网搜索。
        WebSearch,
    }
}

/// 回执：一张工单做成了什么。由程序从库里算，不听模型自己说。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Receipt {
    pub format: Format,
    pub task: TaskId,
    pub order: OrderKey,
    /// 做的是什么，照的哪一份标准。
    pub work: Work,
    pub target: Target,
    /// 做的是哪一稿、稿件的哪一版。和开工时冻结的一样，不是做完那一刻的。
    pub round: RoundId,
    pub version: VersionId,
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
    /// 停下了，可以接着做。已经交出来的照留。
    Interrupted {
        gaps: Vec<Gap>,
    },
    /// 编辑取消了。迟到的结果不再收。
    Cancelled {
        gaps: Vec<Gap>,
    },
    /// 没有做成，接着做也不行。
    Failed {
        gaps: Vec<Gap>,
    },
}

impl Ending {
    pub fn gaps(&self) -> &[Gap] {
        match self {
            Self::Done {} => &[],
            Self::DoneWithGaps { gaps }
            | Self::Interrupted { gaps }
            | Self::Cancelled { gaps }
            | Self::Failed { gaps } => gaps,
        }
    }

    /// 收了这个尾，工单落在哪个状态。
    pub const fn state(&self) -> TaskState {
        match self {
            Self::Done {} => TaskState::Done,
            Self::DoneWithGaps { .. } => TaskState::DoneWithGaps,
            Self::Interrupted { .. } => TaskState::Interrupted,
            Self::Cancelled { .. } => TaskState::Cancelled,
            Self::Failed { .. } => TaskState::Failed,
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

tagged! {
    /// 为什么没有做到。缺口、停下的工单和任务都用这一份。
    GapWhy {
        /// 这一类工作不准用这个算子，如单轮专项写档案。
        OpNotAllowed { op: Operator = Operator::EmitArchive }
        /// 要用的材料不在授权里。
        OutsideGrant {}
        /// 现在配好的线路没有这个能力。
        ToolMissing { need: Need = Need::ToolLoop }
        /// 要用的那一档还没有配模型。
        NoModel {}
        /// 同样的错连着出。
        SameError {}
        /// 一直没有进展：提醒过、重排过，第三次停下。
        NoProgress {}
        /// 服务商没有受理，或者只写出半截。
        Refused { refusal: Refusal = Refusal::WindowExhausted }
        /// 模型服务连着连不上。
        ServiceDown {}
        /// 答得不合格式，原样重问过一次还是不行。
        BadAnswer {}
        /// 发出去了，不知道服务商收没收到。编辑看过说明才能重发。
        ///
        /// 知道是怎么回事的，用下面四种，不说成“不知道”。能不能重发一样：不自动重发，要编辑同意。
        ResultUnknown {}
        /// 密钥被拒，或者登录失效了。要去设置里换，不换再发也一样。
        KeyRejected {}
        /// 服务商没有这个模型，或者这个账号用不了它。要去设置里换。
        ModelMissing {}
        /// 模型不肯答这一段。
        WouldNotAnswer {}
        /// 服务商报了别的错。只带状态码，没有给就空着；原话不留，里面可能夹着稿件文字。
        ProviderError { status: Option<u16> = Some(500) }
        /// 客户端半路压缩了前文，这一遍不算读过。
        NotReadWhole {}
        /// 本机存不下发送记录，停住不发。
        StorageFailed {}
        /// 跳过了：条件不成立，或者是没有复核的低把握。
        Skipped {}
        /// 说的那一处在现在的稿件里认不准，要先重新定位。
        Unplaced {}
        /// 引文回稿件核不上。
        QuoteNotFound {}
        /// 写出来的会泄底，交不出去。
        Spoiler {}
        /// 等着的那一张没有做成。
        Blocked { order: OrderKey = OrderKey("read-1".into()) }
        /// 做到一半，编辑改了授权或者取消了这一部分。
        Withdrawn {}
        /// 用的技能退了版，这一部分要重查。
        RolledBack {}
        /// 稿件换了一稿。
        DraftReplaced {}
        /// 从备份恢复的，那边做到了哪里不知道。
        Restored {}
        /// 读了外来的材料，这一步不许做。
        ForeignText {}
        /// 个人口味不能用在找错和判断对错上。
        PersonalTaste {}
        /// 旧结论该更新还没有更新，不能当成查过的用。
        OldNotUpdated {}
        /// 依据的来源过期了。
        SourceStale {}
        /// 前面的结果作废了，这一部分要重做。
        MustRedo {}
        /// 新旧还没有比过，不能换过去。
        NotCompared {}
        /// 这家官方客户端没有证明过工具全关，稿件不能发给它。
        ToolsNotProvenOff {}
    }
}

impl GapWhy {
    /// 归到三类暂停里的哪一类。不是停下来等人处理的，没有。
    pub const fn pause(&self) -> Option<Pause> {
        match self {
            Self::OpNotAllowed { .. }
            | Self::OutsideGrant {}
            | Self::ToolMissing { .. }
            | Self::NoModel {}
            | Self::ForeignText {}
            | Self::PersonalTaste {}
            | Self::ToolsNotProvenOff {} => Some(Pause::OutOfBounds),
            Self::SameError {} | Self::NoProgress {} => Some(Pause::SentinelStop),
            Self::Refused { .. }
            | Self::ServiceDown {}
            | Self::ResultUnknown {}
            | Self::KeyRejected {}
            | Self::ModelMissing {}
            | Self::WouldNotAnswer {}
            | Self::ProviderError { .. } => Some(Pause::Refused),
            Self::StorageFailed {} => Some(Pause::StorageFailed),
            Self::BadAnswer {}
            | Self::NotReadWhole {}
            | Self::Skipped {}
            | Self::Unplaced {}
            | Self::QuoteNotFound {}
            | Self::Spoiler {}
            | Self::Blocked { .. }
            | Self::Withdrawn {}
            | Self::RolledBack {}
            | Self::DraftReplaced {}
            | Self::Restored {}
            | Self::OldNotUpdated {}
            | Self::SourceStale {}
            | Self::MustRedo {}
            | Self::NotCompared {} => None,
        }
    }
}

/// 交出来的一样东西。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Product {
    /// 落进原始发现的。查过而一条也没有，写 0；没有查成的不列这一样，免得读成“没有发现”。
    Findings {
        found: u32,
        /// 其中没有来源、标了“未核实”的。
        unsourced: u32,
    },
    /// 一份文档的第几版。
    Document { document: DocumentId, version: u32 },
    /// 定下来的审阅标准，全文。
    Standard { standard: ReviewStandard },
    /// 更新了哪几章的档案。
    Archive { chapters: Vec<ChapterId> },
    /// 那一版报告的评分依据和分数。
    Score { document: DocumentId, version: u32 },
    /// 改这段的草稿，或者提问的答复。
    Aside { aside: AsideId },
    /// 把一份文档的第几版和稿件核对过：几条不一样，几条在稿件里找不到。
    Checked {
        document: DocumentId,
        version: u32,
        differs: u32,
        not_found: u32,
    },
    /// 联网核查了几条断言，其中几条有误、几条没有定论。
    Claims {
        checked: u32,
        wrong: u32,
        undecided: u32,
    },
    /// 一份资料的译文。
    Translation { of: LayerOf, material: MaterialId },
    /// 转成、改成的技能草稿。还没有存，也没有启用。
    SkillDraft { draft: SkillDraftId },
    /// 整理好的字表草稿，等编辑确认。
    WordDraft { list: WordListId },
    /// 抽样复核了几条。
    SampleReview { reviewed: u32 },
    /// 工作区里的一段对话。
    Conversation { conversation: ConversationId },
    /// 新旧对照的对照单。
    Comparison { comparison: ComparisonId },
    /// 这一卷并进了书系资料。
    SeriesArchive { series: SeriesId },
    /// 和书系里别的卷核对过，新找出几处对不上的。
    SeriesConflicts { series: SeriesId, found: u32 },
    /// 归纳出几条规则建议、几条习惯。
    Learned { suggestions: u32, habits: u32 },
}
