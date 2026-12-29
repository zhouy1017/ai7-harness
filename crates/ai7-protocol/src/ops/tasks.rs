//! 任务：开始、任务页、续做和取消、发送明细和用量。
//!
//! 开始一个任务是一次写入：任务号由发起方定，同一个写入再来一次只有一个任务。写稳以后由服务自己往下做，
//! 进度用 [`EventBody::Task`](crate::message::EventBody::Task) 推。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    asides::AskAbout,
    documents::{DocumentAt, Revision, WriteWith},
    factcheck::{Necessity, SearchPath},
    layers::LayerOf,
    marks::ModelTier,
    review::{Reread, ReviewRange, ReviewScope, Scheme, SchemeIssue, SkillChoice},
    settings::Route,
};
use crate::{
    fixed::named,
    ids::{
        AsideId, AttemptId, BookId, ChapterId, ComparisonId, ConversationId, DocumentId,
        ManuscriptId, MaterialId, PlanId, RoundId, SchemeId, SeriesId, SkillDraftId, TaskId,
        VersionId, WordListId,
    },
    message::DataVersion,
    page::Cursor,
    position::Position,
    work::{
        order::{GapWhy, Need, OrderKey, Product, WorkKind},
        standard::ReviewStandard,
        status::{
            AttemptStage, PlanState, PlanStopped, QuotaWindow, SendOutcome, StepCount, TaskState,
            UnknownWhy,
        },
        terms::{Channel, DocumentKind},
    },
};

named! {
    /// 任务是哪一种。
    TaskKind {
        /// 全面审阅。
        Review,
        /// 单轮专项。
        Scan,
        /// 审稿报告。
        Report,
        /// 衍生文章。
        Article,
        /// 改这段。
        Rewrite,
        /// 提问。
        Ask,
        /// 文档和稿件核对。
        Check,
        /// 联网核查。
        FactCheck,
        /// 把外文资料译成中文。
        Translate,
        /// 转写、改写技能。
        DraftSkill,
        /// 整理字表。
        ArrangeWords,
        /// 抽样复核，在开发者模式里开。
        SampleReview,
        /// 工作区里的一句。
        Converse,
        /// 新旧两种做法对照。
        Compare,
        /// 把这一卷并进书系资料。
        SeriesArchive,
        /// 和书系里别的卷核对。
        SeriesCheck,
        /// 归纳规则建议和习惯。服务自己开的。
        Learn,
        /// 后台整理。服务自己开的。
        Upkeep,
    }
}

named! {
    /// 任务页的三组。等额度的在“需要我处理”里。
    TaskGroup {
        /// 进行中，含等待。
        Running,
        /// 需要我处理。
        NeedsEditor,
        /// 已完成，含已取消和处理过的。
        Finished,
    }
}

named! {
    /// 编辑现在能对一个任务做的。由服务给，界面有哪一样就放哪个按钮，不自己推。
    TaskAction {
        /// 接着做。
        Continue,
        /// 不等到点，现在就继续。
        ContinueNow,
        /// 取消自动继续。
        CancelPlan,
        /// 取消以后恢复自动继续。
        RestorePlan,
        /// 剩下的改用别的线路。没有别的线路时不给。
        SwitchRoute,
        /// 去设置里配模型、换密钥、换模型。不改过，接着做、重发都还是同样的错。
        SetUpModel,
        /// 有结果不明的，看过说明以后重发。
        Resend,
        /// 补查缺口：另起一个只补缺口的审阅。
        FillGaps,
        /// 看结果。
        SeeResult,
        /// 取消任务。
        Cancel,
    }
}

/// 一个任务的样子：列表里、任务页和书里各处、推来的进度，用的都是这一份。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct TaskSummary {
    pub task: TaskId,
    pub book: BookId,
    pub manuscript: ManuscriptId,
    pub book_title: String,
    pub kind: TaskKind,
    /// 任务的名字，如“全面审阅”“新闻稿”。不含稿件文字。
    pub title: String,
    pub state: TaskState,
    pub group: TaskGroup,
    /// 为什么停着、没做成。
    pub why: Option<GapWhy>,
    pub steps: StepCount,
    /// 正在做的那一步。
    pub now: Option<CurrentStep>,
    /// 额度到点自动继续的安排。取消了的、没能继续的也在，直到任务往下走。
    pub plan: Option<RecoveryPlan>,
    /// 几处缺口。
    pub gaps: u32,
    /// 几次外发结果不明，等编辑看。
    pub unknown: u32,
    pub actions: Vec<TaskAction>,
    /// Unix 秒。
    pub started_at: i64,
    pub changed_at: i64,
}

/// 正在做什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CurrentStep {
    pub work: WorkKind,
    /// 对着哪一章，全书里排第几（从 1 数）。
    pub chapter: Option<ChapterId>,
    pub number: Option<u32>,
}

/// 额度到点自动继续。时间都是 Unix 秒。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RecoveryPlan {
    pub plan: PlanId,
    pub state: PlanState,
    /// 只有未能继续的才有。
    pub why: Option<PlanStopped>,
    pub window: QuotaWindow,
    /// 服务商说的重置时间。因为 `no_reset_time` 停下的，这是上一次说的，已经过了，不拿来显示。
    pub resets_at: i64,
    /// 到这一刻继续，比重置晚一点。
    pub continue_at: i64,
    /// 改过几次期。
    pub rescheduled: u32,
}

/// 取一页任务，新动过的在前。`book` 空的是所有图书的，照本社库里的摘要表给。
///
/// 摘要表是照各个书库重算得出来的副本：书库里的才算数，对不上的时候以打开那本书读到的为准。
/// 应答里的版本号，给了书的是那本书“任务”分区的，不给的是本社那一份的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadTasks {
    pub book: Option<BookId>,
    pub group: TaskGroup,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadTaskCounts {
    pub book: Option<BookId>,
}

/// 任务页顶上的几个数。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct TaskCounts {
    pub running: u32,
    pub needs_editor: u32,
    /// 其中等额度重置、到点会自己继续的。
    pub waiting_for_quota: u32,
    pub finished: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadTask {
    pub book: BookId,
    pub task: TaskId,
}

/// 点开一个任务看到的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct TaskDetail {
    pub summary: TaskSummary,
    /// 做的是哪一稿、稿件的哪一版，开工那一刻定的。
    pub round: RoundId,
    pub version: VersionId,
    /// 按什么标准审、为什么，在任务里显示一行。还没有定下来，或者用不着，是空的。
    pub standard: Option<ReviewStandard>,
    /// 审阅时冻结的方案、实际技能版本和三档线路。另存方案用这一份，不读现在的默认值。
    pub scheme: Option<Scheme>,
    /// 走哪些线路。换过的是现在的。
    pub routes: Vec<TierRoute>,
    /// 编辑说过的要求，逐字，按先后。
    pub said: Vec<String>,
    /// 还没有定下来的几件事。
    pub open: Vec<String>,
    /// 缺的能力。缺了不能写成“没发现问题”。
    pub missing: Vec<Need>,
    /// 交出来的东西。
    pub products: Vec<Product>,
}

/// 一个任务里的工单，按计划的先后，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadTaskOrders {
    pub book: BookId,
    pub task: TaskId,
    pub after: Option<Cursor>,
}

/// 哪一档走哪条线路。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TierRoute {
    pub tier: ModelTier,
    /// 空的是还没有配。
    pub route: Option<Route>,
}

/// 开始以前看一眼：范围、线路、有没有缺的。只看不写，也不发请求。每次现算，应答里的版本号恒为 0。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PreviewTask {
    pub manuscript: ManuscriptId,
    pub request: TaskRequest,
}

/// 确认框里要说的。不预计用量。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct TaskPreview {
    pub kind: TaskKind,
    /// 用到哪几档，各走哪条线路。
    pub routes: Vec<TierRoute>,
    /// 另外配好的、能当场改用的线路。
    pub others: Vec<Route>,
    /// 缺的能力，如要多轮查找而没有接口直连。
    pub missing: Vec<Need>,
    /// 同一件事上次发过、结果不明的。编辑看过、同意重发，才能放进 [`StartTask::resend`]。
    pub unknown: Vec<SendRecord>,
    /// 这次要重新发的里头，有几处是从备份恢复回来、当时没做完的。备份以后可能已经做过、付过钱，库里
    /// 看不出来，`unknown` 里也没有。编辑认了，照 [`StartTask::saw_restored`] 带上。没有是空的。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub restored: Option<u32>,
    /// 审阅才有：更新几章、重读几章、沿用几章。
    pub review: Option<ReviewScope>,
    /// 要发给模型的是哪几类内容、各多少字。发给谁看 `routes`。算不出来是空的。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sending: Option<Vec<SentContent>>,
    /// 要联网查的才有：检索词发给谁、要查几条。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub search: Option<SearchReach>,
    /// 审阅方案里有停用的、删了的、换了版本的技能，要编辑先选。没有问题是空的。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scheme_issues: Option<Vec<SchemeIssue>>,
}

/// 联网查的部分。发出去的只有检索词，没有稿件原文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SearchReach {
    /// 检索词发给哪一家。没有能用的是空的，不能开始。
    pub to: Option<String>,
    pub path: Option<SearchPath>,
    /// 要查几条断言。已经有结论的不算。
    pub claims: u32,
}

/// 开始一个任务。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct StartTask {
    pub task: TaskId,
    pub manuscript: ManuscriptId,
    pub request: TaskRequest,
    /// 确认框里改选的线路，只管这一个任务。空的照设置里的三档。
    pub routes: Vec<TierRoute>,
    /// 编辑看过说明、同意重发的那几次。还有别的结果不明的，报 `TASK_REFUSED` 的 `resend_unconfirmed`。
    pub resend: Vec<AttemptId>,
    /// 编辑看过说明，知道 [`TaskPreview::restored`] 那几处可能重复计费，同意照做。有那几处而没有带上的，
    /// 报 `TASK_REFUSED` 的 `restored_unconfirmed`，什么也不发。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub saw_restored: Option<bool>,
}

/// 要做什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TaskRequest {
    /// 全面审阅。
    Review {
        range: ReviewRange,
        /// 空的用这本书现在的默认方案。
        scheme: Option<SchemeId>,
        reread: Reread,
        /// 随审阅一起联网核查，查到哪一档。不写就是不查。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        necessity: Option<Necessity>,
        /// 方案里有问题的几项技能，编辑选的办法。没有问题的不用写；有问题又没有写，
        /// 报 `TASK_REFUSED` 的 `choose_skills`。
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[ts(optional, as = "Option<Vec<SkillChoice>>")]
        skills: Vec<SkillChoice>,
    },
    /// 单轮专项：照编辑的一句话把全书（或这几章）查一遍，出专项报告。
    Scan {
        asked: String,
        /// 空的是全书。
        chapters: Vec<ChapterId>,
    },
    /// 新写一篇。“再写一篇”也是它，不动已有的。
    Write {
        document: DocumentId,
        what: DocumentKind,
        /// 给谁看。没有说就空着，按对外写。
        audience: Option<String>,
        channel: Channel,
        /// 有什么要求，编辑的原话。
        asked: Option<String>,
        /// 用哪项技能、哪套评估方案、哪几份资料。不写照平常的来。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, as = "Option<WriteWith>")]
        with: Option<Box<WriteWith>>,
    },
    /// 改已有的一篇，做完另起一版。
    Revise {
        document: DocumentId,
        /// 看到的是哪一版。已经不是它了就不动，报 `DOCUMENT_REFUSED` 的 `moved`。
        base: DocumentAt,
        how: Revision,
    },
    /// 改这段。出的是草稿，采用以前不动稿件。
    Rewrite {
        aside: AsideId,
        at: Position,
        /// 位置是按哪一版“正文与结构”给的。
        text: DataVersion,
        /// 改写方式，是哪一项技能的名字。空的是润色。
        skill: Option<String>,
        asked: Option<String>,
    },
    /// 提问。
    Ask {
        aside: AsideId,
        about: AskAbout,
        asked: String,
    },
    /// 把一份文档和稿件核对一遍，结论落在每一条上，不改文档。
    Check {
        document: DocumentId,
        base: DocumentAt,
        /// 只核这几条。空的是全部。
        entries: Vec<String>,
    },
    /// 联网核查。没有能用的搜索，报 `TASK_REFUSED` 的 `no_search`。
    FactCheck {
        necessity: Necessity,
        /// 只查这几条。空的是够得上这一档的全部。
        claims: Vec<String>,
        /// 有结论的也重新查。
        again: bool,
    },
    /// 把一份外文资料译成中文，整份发出去。
    Translate { of: LayerOf, material: MaterialId },
    /// 请模型把外来的说明转成技能，或者照编辑的话改草稿。
    DraftSkill {
        draft: SkillDraftId,
        asked: Option<String>,
    },
    /// 请模型把不规整的字表整理成一条一条，出的还是草稿。
    ArrangeWords { list: WordListId },
    /// 抽样复核，估一估准不准。只在开发者模式里能开。
    SampleReview {},
    /// 在工作区说一句。上一句还在做的不收，报 `TALK_REFUSED` 的 `running`。
    /// 这句话不授权后续新工单外发。总管用 TurnBody::ConfirmOrders 逐批请编辑确认。
    Converse {
        conversation: ConversationId,
        said: String,
        /// 点名用哪一项技能。
        skill: Option<String>,
    },
    /// 用同一段稿、同一个模型，把新旧两种做法各跑一遍。花两份钱。
    Compare {
        comparison: ComparisonId,
        /// 比哪一件事、比哪一个，照 [`Candidate`](super::release::Candidate) 给的。
        purpose: String,
        bundle: String,
        /// 用哪几章来比。
        chapters: Vec<ChapterId>,
    },
    /// 把这一卷并进书系资料。
    SeriesArchive { series: SeriesId },
    /// 和书系里别的卷核对。
    SeriesCheck { series: SeriesId },
    /// 归纳规则建议和习惯。只由服务自己开，页面来的不收。
    Learn {},
    /// 后台整理。只由服务自己开，页面来的不收。
    Upkeep {},
}

/// 对一个已经有的任务做点什么。照任务自己的状态判断，不带分区版本：任务在做的时候，那个数一直在变。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeTask {
    pub manuscript: ManuscriptId,
    pub task: TaskId,
    pub change: TaskChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TaskChange {
    /// 接着做没做完的。做完的不重做，结果不明的不重发。
    ///
    /// 从备份恢复回来的（`why` 是 `restored`），备份以后可能已经做过、付过钱：编辑看过说明、同意照做的才带
    /// `saw_restored`，没有带上的报 `TASK_REFUSED` 的 `restored_unconfirmed`，什么也不发。
    Continue {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        saw_restored: Option<bool>,
    },
    /// 不等到点，现在就继续。和到点触发抢同一把锁，只会发一条探路。
    ContinueNow {
        plan: PlanId,
    },
    CancelPlan {
        plan: PlanId,
    },
    RestorePlan {
        plan: PlanId,
    },
    /// 只换这一个任务里还没发出去的部分，不改设置里的三档。
    SwitchRoute {
        routes: Vec<TierRoute>,
    },
    /// 编辑看过说明，同意重发这几次结果不明的，可能重复计费。
    Resend {
        attempts: Vec<AttemptId>,
    },
    /// 取消。已经交出来的照留，迟到的结果不再收。
    Cancel {},
    /// 给做着的任务补一句要求。做完的部分不重做。
    Say {
        asked: String,
    },
}

/// 发送明细，新的在前。没有正文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSends {
    pub book: BookId,
    pub task: TaskId,
    /// 只要结果不明、还没处理的。
    pub unknown_only: bool,
    pub after: Option<Cursor>,
}

/// 发给模型服务的一次。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SendRecord {
    pub attempt: AttemptId,
    pub order: OrderKey,
    pub work: WorkKind,
    /// 同一件事的第几次。
    pub number: u32,
    pub route: Route,
    pub stage: AttemptStage,
    pub outcome: Option<SendOutcome>,
    /// 结果不明的，是怎么不明的。别的没有。
    pub why: Option<UnknownWhy>,
    /// 服务商给的状态、原因码和请求标识。什么都没有给的是空的。
    pub note: Option<ProviderNote>,
    /// 发了哪几类内容、各多少字。
    pub sent: Vec<SentContent>,
    pub usage: Usage,
    /// 用到的技能和规则，各是第几版。
    pub versions: Vec<UsedVersion>,
    /// 应答来自回放，没有真的发送。
    pub replayed: bool,
    pub at: i64,
}

/// 服务商随应答给的几样记号，查问题时用。没有它的原话，开发者模式里也没有：里面可能夹着稿件文字。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProviderNote {
    /// 状态码，如 401。官方客户端的没有。
    pub status: Option<u16>,
    /// 它自己的原因码，照它的写法，如 `invalid_api_key`。
    pub code: Option<String>,
    /// 这一次请求的标识，找服务商查的时候报给它。
    pub request: Option<String>,
}

named! {
    /// 发出去的是哪一类内容。
    ContentKind {
        /// 稿件正文。
        Manuscript,
        /// 档案和底账。
        Archive,
        /// 规则、字表、简报和审阅标准。
        Rules,
        /// 技能和固定的说明。
        Instructions,
        /// 发现和标记。
        Findings,
        /// 文档草稿。
        Document,
        /// 模板、范例和资料。
        Reference,
        /// 编辑这次说的话。
        Request,
        /// 检索词。
        Queries,
        /// 断言和它所在的那一句。
        Claims,
        /// 网页上摘下来的。
        Excerpts,
        /// 一整份资料、一整张字表。
        WholeMaterial,
        /// 外来技能的文字。
        SkillSource,
        /// 处置过的短片段和理由。
        Feedback,
        /// 工作区里的对话。
        Conversation,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SentContent {
    pub kind: ContentKind,
    pub characters: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UsedVersion {
    pub name: String,
    pub version: u32,
}

/// 一次外发的用量。服务商没有报的是空的，界面写“未知”，不写 0。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
pub struct Usage {
    /// 本机数的字数。
    pub sent_characters: Option<u64>,
    pub received_characters: Option<u64>,
    pub thinking_characters: Option<u64>,
    /// 下面四样照服务商报的。
    pub fresh: Option<u64>,
    pub cached: Option<u64>,
    pub output: Option<u64>,
    pub searches: Option<u64>,
    pub elapsed_ms: Option<u64>,
}

/// 用量和防重的汇总。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadUsage {
    pub book: BookId,
    /// 空的是整本书的。
    pub task: Option<TaskId>,
}

/// 只给人看。自动做的决定都不看它。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UsageSummary {
    /// 真的发出去、有了确定结果的几次。
    pub sends: u32,
    pub totals: Vec<UsageTotal>,
    /// 直接用了以前的结果，没有再发的几次。
    pub reused: u32,
    /// 拦下来的重复几次。
    pub repeats: u32,
    /// 结果不明、可能已经计费的，不并进上面。
    pub unsettled: Unsettled,
}

named! {
    /// 用量的哪一项。
    UsageKind {
        SentCharacters,
        ReceivedCharacters,
        ThinkingCharacters,
        /// 新读。
        Fresh,
        /// 缓存重读。
        Cached,
        Output,
        Searches,
        ElapsedMs,
    }
}

/// 一项用量加起来多少。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct UsageTotal {
    pub kind: UsageKind,
    /// 报了的加起来。一次也没有报过是空的，界面写“未知”。
    pub sum: Option<u64>,
    /// 有几次没有报，没算在里面。
    pub unreported: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Unsettled {
    pub sends: u32,
    /// 本机数的字数。
    pub sent_characters: u64,
}
