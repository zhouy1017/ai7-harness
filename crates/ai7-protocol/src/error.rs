//! 三要素错误：错误码、原因、下一步。
//!
//! 服务不写给编辑看的句子，文案由前端按“错误码加原因”查表（`web/src/shell/errorText.ts`）。
//! 加一个原因而没有补文案，前端编译不过。参数和技术细节里不得有稿件文字、提示词和模型应答。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    ids::{AccountId, MarkId, ParagraphId, RoundId, SeriesId, TaskId},
    message::{Area, DataVersion},
    ops::{documents::DocumentAt, marks::ModelTier},
    work::order::Need,
};

/// 错误码和原因。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "code", content = "reason", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorKind {
    /// 一帧没收完，连接就断了。
    FrameTruncated(FrameTruncated),
    /// 一帧超过上限。
    FrameTooLong(FrameTooLong),
    /// 收完整了，但读不懂。
    FrameMalformed(FrameMalformed),
    /// 两边的协议版本不同。
    ProtocolMismatch(ProtocolMismatch),
    /// 提交所依据的内容已经变了。
    EditStale(EditStale),
    /// 提交的修改用不上，一个字也没有写。
    EditInvalid(EditInvalid),
    /// 给出的位置在稿件里用不上。标记、引文和读取用它，编辑用上面那一个。
    PositionInvalid(PositionInvalid),
    /// 要找的东西不在：可能刚被删掉，也可能本来就没有。
    NotFound(NotFound),
    /// 标记现在不能这样处理。
    MarkRefused(MarkRefused),
    /// 规则放错了地方。
    RuleInvalid(RuleInvalid),
    /// 这一步不能撤销，什么也没有动。
    UndoRefused(UndoRefused),
    /// 稿次或版本不能这样处理。
    VersionRefused(VersionRefused),
    /// 这个文件不能导入。
    ImportRefused(ImportRefused),
    /// 没有导出成，也没有留下写了一半的文件。
    ExportFailed(ExportFailed),
    /// 这个包不能这样恢复或合并，现在的库没有动。
    PackageRefused(PackageRefused),
    /// 同一个写入标识，前后两次的参数不同。
    WriteIdReused(WriteIdReused),
    /// 被取消。
    Cancelled(Cancelled),
    /// 超过时限。
    TimedOut(TimedOut),
    /// 服务中断。
    ServiceInterrupted(ServiceInterrupted),
    /// 服务不会再自动启动。
    ServiceStopped(ServiceStopped),
    /// 读写本机保存的数据时出错。
    StorageFailed(StorageFailed),
    /// 可能写了，也可能没写。
    OutcomeUnknown(OutcomeUnknown),
    /// 操作已登记，还没有实现。
    NotImplemented(NotImplemented),
    /// 系统保险箱里的接口密钥没能读写。
    CredentialFailed(CredentialFailed),
    /// 导入旧库停下了。
    LegacyImport(LegacyImport),
    /// 任务现在不能这样开始或改动，什么也没有做。
    TaskRefused(TaskRefused),
    /// 文档现在不能这样改或交出去，原来的不变。
    DocumentRefused(DocumentRefused),
    /// 改这段的草稿不能采用，稿件没有动。
    AsideRefused(AsideRefused),
    /// 设置不能这样改，原来的不变。
    SettingsRefused(SettingsRefused),
    /// 交付包没有准备成、导出成，什么也没有留下。
    DeliveryRefused(DeliveryRefused),
    /// 这份规范文件、资料、字表或范例收不进来，什么也没有留下。
    MaterialRefused(MaterialRefused),
    /// 技能不能这样收、这样存，原来的不变。
    SkillRefused(SkillRefused),
    /// 规则建议、习惯不能这样改，原来的不变。
    LearningRefused(LearningRefused),
    /// 不能换过去、退回去，现在用的不变。
    ReleaseRefused(ReleaseRefused),
    /// 书系不能这样改，原来的不变。
    SeriesRefused(SeriesRefused),
    /// 返稿不能这样收，稿件没有动。
    ReturnedRefused(ReturnedRefused),
    /// 官方客户端现在做不了这一步。
    ClientRefused(ClientRefused),
    /// 开发者模式里的东西现在不给看。
    InspectRefused(InspectRefused),
    /// 工作区里现在不能这样做。
    TalkRefused(TalkRefused),
}

macro_rules! reasons {
    ($($name:ident { $($body:tt)+ })+) => {$(
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
        #[serde(tag = "kind", rename_all = "snake_case")]
        pub enum $name { $($body)+ }
    )+};
}

reasons! {
    FrameTruncated {
        ConnectionClosed { expected: u32, received: u32 },
    }
    FrameTooLong {
        OverLimit { length: u32, limit: u32 },
    }
    FrameMalformed {
        NotUtf8,
        /// 不是 JSON，或者不是认得的消息。
        UnknownMessage,
    }
    ProtocolMismatch {
        ClientOlder { client: u32, service: u32 },
        ClientNewer { client: u32, service: u32 },
    }
    // 哪个分区变了，就是哪一个原因。各种写操作共用。
    EditStale {
        TextChanged { base: DataVersion, current: DataVersion },
        MarksChanged { base: DataVersion, current: DataVersion },
        VersionsChanged { base: DataVersion, current: DataVersion },
        RulesChanged { base: DataVersion, current: DataVersion },
        CatalogChanged { base: DataVersion, current: DataVersion },
        TasksChanged { base: DataVersion, current: DataVersion },
        FindingsChanged { base: DataVersion, current: DataVersion },
        DocumentsChanged { base: DataVersion, current: DataVersion },
        SettingsChanged { base: DataVersion, current: DataVersion },
        MaterialsChanged { base: DataVersion, current: DataVersion },
        SkillsChanged { base: DataVersion, current: DataVersion },
        LearningChanged { base: DataVersion, current: DataVersion },
        TalksChanged { base: DataVersion, current: DataVersion },
        /// 撤销用：正文或者标记变了，最后一步可能已经不是看到的那一步。
        HistoryChanged { base: DataVersion, current: DataVersion },
    }
    EditInvalid {
        /// 位置不能用。`problem` 是 `ai7_text::PositionError` 的错误码。
        BadPosition { problem: PositionProblem },
        /// 这部稿件里没有这一段。
        NoSuchParagraph,
        /// 一项修改也没有。
        NoChanges,
        /// 这一段在表格里，只能看。
        ReadOnly,
    }
    PositionInvalid {
        BadRange { problem: PositionProblem },
        /// 这部稿件里没有这一段，或者它的段号已经停用。
        NoSuchParagraph,
    }
    NotFound {
        Manuscript,
        Book,
        Person,
        Mark,
        Rule,
        Version,
        Round,
        /// 没有这一次恢复，或者已经从它返回过了。
        Restore,
        /// 文件令牌用过了，或者不是壳给的。
        File,
        /// 导入的预览已经不在：取消了、导完了，或者服务重启过。
        Import,
        /// 打开的备份包已经不在，原因同上。
        Package,
        Task,
        Document,
        /// 改这段的草稿或者回答，已经丢弃了。
        Aside,
        /// 审阅方案。
        Scheme,
        /// 模型账号。
        Account,
        /// 评估方案。
        Evaluation,
        /// 这一次发稿。
        FinalVersion,
        /// 这一版交付包。
        Delivery,
        /// 出版以后的维护记录。
        Maintenance,
        /// 规范文件。
        Norm,
        /// 规范文件里的条款。
        Clause,
        WordList,
        Material,
        Example,
        Skill,
        SkillDraft,
        /// 规则建议。
        Suggestion,
        Habit,
        /// 对照单。
        Comparison,
        /// 升级卡。
        Card,
        Series,
        /// 两卷对不上的一处。
        Conflict,
        /// 返稿里作者留的一条。
        Note,
        /// 和作者说好的一件事。
        Agreement,
        /// 核查的一条断言。
        Claim,
        Conversation,
        /// 工作区里的一条修改建议。
        Proposal,
        WorkFile,
    }
    MarkRefused {
        /// 位置待确认，不能套用。先重新定位。
        Unplaced,
        /// 只有修改建议才有改成什么，也只有它能接受。
        NotASuggestion,
        /// 换上去的文字里有原件里看不见的字，接受以后会变成看得见的。
        HiddenText,
    }
    RuleInvalid {
        /// 本书的规则在书库，本社和书系的在本社库。
        WrongStore,
    }
    UndoRefused {
        /// 后来的编辑又动过其中一处。整步都不撤。
        ChangedSince,
        /// 没有这一步，或者已经撤过了。
        NoSuchStep,
        /// 旧版拆并段时没有记下位置。
        PlaceUnknown,
    }
    VersionRefused {
        /// 只有这一稿，删掉就没有稿件了。
        OnlyRound,
        /// 收下它以后已经在上面做过事。
        RoundInUse,
    }
    ImportRefused {
        /// 不是 Word 文件。
        NotWord,
        /// 有密码。
        Encrypted,
        Damaged,
        /// 解开以后超过上限。边解边数，到上限就停。
        TooLarge { limit_mb: u32 },
        /// 文件不大，里面的编号、署名、批注这些铺开来太多。
        TooMuch,
        HasMacros,
        /// 正文引用了文件外面的内容。没有去读。
        OutsideContent,
        /// 旧版 .doc 里的写法转换不了。
        OldFormat,
        /// 选来装它的那本空书已经有内容了。文件没有毛病，要换的是书。
        BookNotEmpty,
        /// 这本书正在审，审完或者停下以后才能收新的一稿。
        ReviewRunning { task: TaskId },
    }
    ExportFailed {
        /// 选的地方不让写。
        CannotWrite,
        /// 文件正被别的软件打开。
        FileInUse,
        PathTooLong,
        /// `free_mb` 量不出来就是空的，不写成 0。
        DiskFull { free_mb: Option<u32>, needed_mb: u32 },
        /// 写好以后核对，和稿件对不上，没有交出去。
        CheckFailed,
        /// 导入时存的 Word 原件不在或者坏了。
        OriginalMissing,
        /// 这本书不是从 Word 导进来的，本来就没有原件可以照着写。
        NoOriginal,
        /// 原件还在，但这一稿是旧版软件带过来的，或者是用以前的读法读进来的，照原件写不回去。
        /// 再导一次、换个地方、从备份恢复都没有用。
        OldReading,
        /// 看过预览以后稿件或者标记又变了，没有写文件。
        Changed,
        // 下面十种，是稿件里有一处写不回 Word：再导一次还是这样，编辑得先改那一处。
        // 每种什么意思，见 `ai7_docx::export::BlockedWhy`。
        /// 表格里的段改过、删过、挪过。
        Table(BlockedAt),
        /// 这一段里有 Word 存不下的控制字符。
        Character(BlockedAt),
        /// 这一段上的标记、回复或者署名里，有 Word 存不下的控制字符。
        MarkCharacter(BlockedAt),
        /// 这一段里有一处注号、图片或公式，原件里没有这一个。
        Stranger(BlockedAt),
        /// 改了的地方和图或注号是一个整体，拆不开。
        Mixed(BlockedAt),
        /// 新加的注文，原件里没有这种注。
        Nowhere(BlockedAt),
        /// 写出来核对，这一段和稿件对不上。
        Text(BlockedAt),
        /// 写出来核对，这一段上的批注没落在该在的字上。
        Comments(BlockedAt),
        /// 写出来核对，全部拒绝修订以后回不到原件。
        Original(BlockedAt),
        /// 这一段上作者的批注或建议，和原件里的对不上号。
        Imported(BlockedAt),
    }
    PackageRefused {
        /// 包里只有一本书，不能拿来换掉整个书库。
        OneBookOnly,
        /// 读得出来，里面没有书。
        NoBooks,
        /// 还有几处冲突没有选。
        Undecided { conflicts: u32 },
        /// 写备份时编辑选的地方，文件名连同所在的文件夹太长。
        PathTooLong,
        /// 软件自己放数据的文件夹太深，备份、恢复、合并用的临时文件放不下。换包、换地方存都没有用。
        DataFolderTooDeep,
    }
    WriteIdReused {
        DifferentParams,
    }
    Cancelled {
        NothingWritten,
    }
    TimedOut {
        NothingWritten { limit_ms: u32 },
    }
    ServiceInterrupted {
        NothingWritten,
    }
    ServiceStopped {
        /// 服务程序不在，或者启动不了。
        CannotStart,
        /// 自动重启以后又退出了。
        KeepsFailing,
    }
    StorageFailed {
        /// 没有写成，原来的内容不变。
        NothingWritten,
        /// 数据打不开或读不出来。
        Unreadable,
        /// 认不出是什么格式，不去动它。
        UnknownFormat,
        /// 数据是更新的软件存的，这个版本不去动它。
        NewerFormat { found: u32, supported: u32 },
        /// 磁盘剩的空间太少，新的修改先不收。
        DiskLow { free_mb: u32, needed_mb: u32 },
        /// 升级旧格式要先留一份副本，空间不够，还没有动手。
        UpgradeNeedsSpace { free_mb: u32, needed_mb: u32 },
        /// 升级旧格式没有做成，数据还是原来那一份。
        UpgradeFailed,
        /// 书目里有这本书，它自己的文件不在。
        BookMissing,
        /// 核对以后发现内容有损坏。没有去改动它。
        Damaged,
        /// 备份包损坏、打不开，或者根本不是备份包。
        PackageDamaged,
        /// 总库正被别的程序占着。文件是好的，等它放开就行，不能引着编辑去恢复。
        InUse,
        /// 这一次读写出错，没读出来，什么也没有写。不是内容坏了，也不是等过了时限：再试一次。
        ReadInterrupted,
    }
    OutcomeUnknown {
        /// 写入已经交出去，没等到回执。
        NoReceipt,
        /// 交给服务办的事没等到结果，服务就没了：可能办了，也可能没办。先查状态。
        Unanswered,
        /// 导入做到哪一步不知道。已经导进来的都在，再导一次会接着做。
        ImportUnfinished,
    }
    NotImplemented {
        Stub,
    }
    CredentialFailed {
        /// 系统保险箱用不了，或者超时没有回应。
        Unavailable,
        /// 系统不让读写这一条。
        Denied,
        /// 条目在，内容读不成一把密钥。
        Damaged,
        /// 没有这一条。
        Missing,
        /// 已经存着另一把密钥，写入不覆盖。
        Occupied,
        /// 账号引用或交来的密钥不能用。
        InvalidInput,
        /// 写入或删除交出去以后没等到结果，可能做了，也可能没做。先查状态。
        Unconfirmed,
    }
    LegacyImport {
        /// `code` 是导入的错误码（`LEGACY_…`），`why` 和 `next` 是它给编辑看的原话，
        /// 里面没有路径和稿件文字。
        Stopped { code: String, why: String, next: String },
    }
    TaskRefused {
        /// 已经有一个同样的在做。
        AlreadyRunning { task: TaskId },
        /// 还在做，不用接着做。
        StillRunning,
        /// 已经结束了，不能再续做、取消。
        AlreadyEnded,
        /// 自动继续的安排已经不是看到的那样：正在继续、已经接上，或者不再继续了。
        PlanMoved,
        /// 有结果不明的，编辑还没有看过说明。`sends` 是几次。
        ResendUnconfirmed { sends: u32 },
        /// 有从备份恢复回来、当时没做完的，可能重复计费，编辑还没有看过说明。
        RestoredUnconfirmed,
        /// 要用的那一档还没有配模型。
        NoModel { tier: ModelTier },
        /// 现在的线路没有这个能力，如提问要多轮查找，而没有配接口直连。
        ToolMissing { need: Need },
        /// 全书大改过，还没有选重新通读还是沿用。
        ChooseReread,
        /// 选的范围里没有要做的：没有改动，或者没有缺口。
        NothingToDo,
        /// 稿件换了一稿，这个任务做的是以前那一稿，不能接着做。
        DraftReplaced,
        /// 这一种要用全书资料，这本书还没有，先做一次全面审阅。
        NoArchive,
        /// 没有能用的联网搜索：没有配搜索服务，选的模型也不自带。
        NoSearch,
        /// 审阅方案里有停用、删了或者换过版本的技能，还没有选怎么办。写着是哪几项。
        ChooseSkills { skills: Vec<String> },
        /// 恢复、导入带来的接口地址还没有核对过，密钥不发过去。
        AddressUnconfirmed { account: AccountId },
        /// 选的那家官方客户端没有证明过工具全关，稿件不发给它。
        ToolsNotProvenOff,
        /// 这件事由软件自己在空闲时做，不从页面上开始。
        ServiceOnly,
    }
    DocumentRefused {
        /// AI 正在写这一篇，写完以前不收新的要求，也不收手改。
        Writing { task: TaskId },
        /// 要改的已经不是最新的那一版。`current` 是现在到了哪里。
        Moved { current: DocumentAt },
        /// 有几处引文回稿件核不上。
        QuoteNotFound { quotes: u32 },
        /// 会泄底，不能交给外面看。
        Spoiler { places: u32 },
        /// 有高风险还没有复核，不能定成推荐出版。
        RiskNotReviewed,
        /// 从旧版带来的，只能看和导出。
        FromOldVersion,
        /// 没有手改，不用存成一版。
        NothingChanged,
        /// 进过交付包，不能删，只能归档。
        InPackage,
        /// 要动的那一条已经不在了：合并、拆开过，或者重写掉了。
        EntryGone,
    }
    AsideRefused {
        /// 对着的那段原文变了。
        SourceChanged,
        /// 已经采用过了。
        AlreadyAdopted,
        /// 是一条回答，不是改稿。
        NotARewrite,
    }
    SettingsRefused {
        /// 还有这几档在用这个账号。
        AccountInUse { tiers: Vec<ModelTier> },
        /// 服务商档案里没有这一家，或者它没有这个模型、这种思考强度。
        UnknownRoute,
        /// 填的地址不是一个能用的网址。
        BadAddress,
        /// 这一家搜索服务还设着默认或者备用。
        ServiceInUse,
        /// 认不得这一家搜索服务。
        UnknownService,
        /// 几个账号不是同一家、同一站点、同样计费的，不能放进一个轮换池。
        PoolDiffers,
        /// 随软件带的，不能改、不能删。先另存一份。
        BuiltIn,
        /// 正设成默认，不能停用、不能删。先换一个默认的。
        StillDefault,
    }
    DeliveryRefused {
        /// 还没有设发稿版本。
        NoFinal,
        /// 一项也没有勾。
        NothingChosen,
        /// 有几处会泄底。
        Spoiler { places: u32 },
        /// 看过以后，稿件或者文档又变了。
        Changed,
        /// 有几处引文、人名、数字和稿件对不上。
        CheckFailed { places: u32 },
    }
    MaterialRefused {
        /// 是扫描件，没有文字。
        Scanned,
        /// 读出来的是乱码。
        Garbled,
        Damaged,
        /// 有密码。
        Encrypted,
        TooLarge { limit_mb: u32 },
        /// 认不得这种文件。
        Unsupported,
        /// 里面没有文字。
        Empty,
    }
    SkillRefused {
        /// 标出来的还有几处没有看。
        NotSeen { places: u32 },
        /// 随软件带的，不能改、不能删，可以抄一份再改。
        BuiltIn,
        /// 已经有同名的一项。
        NameTaken,
        /// 不合技能的写法：缺名字、缺说明，或者要的比准许的多。
        NotValid,
        /// 里面没有能读的文字。
        NotText,
        TooLarge { limit_mb: u32 },
        /// 不是公开的代码托管网址。
        BadAddress,
        /// 那个网址连不上，或者没有东西。
        NotReached,
        /// 还有一个问题等编辑回答。
        NeedsAnswer,
    }
    LearningRefused {
        /// 已经定过了，或者程序收回了。
        AlreadyDecided,
        /// 学习关着，或者这本书排除在外。
        Off,
    }
    ReleaseRefused {
        /// 过期了，要重新比。
        Expired,
        /// 现在用的已经换过。`current` 是第几代。
        Moved { current: u32 },
        /// 要另外授权的几样没有都同意。
        NeedsGrant,
        /// 还没有比过，或者样本不够。
        NotCompared,
        /// 没有上一次可以退。
        NothingBefore,
    }
    SeriesRefused {
        /// 这本书已经在别的书系里，一本书只在一个书系。
        InAnother { series: SeriesId },
        /// 这本书不在这个书系里。
        NotAMember,
        /// 这一卷没有稿件，只有以前的资料。
        NoText,
        /// 这个卷次已经有一卷了。
        VolumeTaken,
        /// 两卷都还在编，谁也不能当依据。
        NotFinal,
    }
    ReturnedRefused {
        /// 这份文件收过了，就是这一稿。
        SameFile { round: RoundId },
        /// 编辑还没有看过“撤销记录会清空”的说明。
        HistoryNotConfirmed,
        /// 这本书还没有稿件，没有可以比的。
        NothingBefore,
    }
    ClientRefused {
        /// 有几个任务正在用它。
        Busy { tasks: u32 },
        NotInstalled,
        NotSignedIn,
        /// 现在登录的已经不是原来那个账号。
        SignedInChanged,
        /// 已经开着一个登录，等它登完或者取消。
        AlreadySigningIn,
        /// 看过以后计划变了，要重新看。
        PlanChanged,
        /// 这一种装法 AI7 不能替编辑做。
        ByHand,
        /// 它自己的安装、登录或者试用没有成。
        Failed,
        /// 版本太旧，不能用。
        TooOld,
    }
    InspectRefused {
        /// 开发者模式关着。
        DeveloperOff,
    }
    TalkRefused {
        /// 上一句还在做。
        Running { task: TaskId },
        /// 这段对话收起来了。
        Archived,
        /// 这几条已经处理过了。
        AlreadySettled,
        /// 对着的那段原文变了。
        SourceChanged,
    }
}

/// 稿件里的哪一处写不回 Word。错误会进日志，所以只有号，没有那一处的字。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BlockedAt {
    /// 那一段已经不在稿件里的，是它前面最近的一段；一段也没有就是空的。
    pub paragraph: Option<ParagraphId>,
    /// 毛病在哪一条标记。`paragraph` 空着时靠它去找。
    pub mark: Option<MarkId>,
}

/// 位置为什么不能用。与 `ai7_text::PositionError` 的错误码一一对应。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum PositionProblem {
    Reversed,
    OutOfBounds,
    SplitsSurrogate,
}

/// 编辑现在可以做什么。封闭集合，界面按它给按钮。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum NextStep {
    /// 重试。
    Retry,
    /// 重新连接服务。
    Reconnect,
    /// 重新打开软件。
    RestartApp,
    /// 分几次做。
    SplitContent,
    /// 保留草稿，刷新后比较。
    RefreshCompare,
    /// 用同一个写入标识再问一次，写过就拿回原来的回执。
    CheckResult,
    /// 把没保存的文字另存成文件。
    SaveCopy,
    /// 没有可做的，知道就行。
    Dismiss,
    /// 先查一下现在的状态，再决定要不要重做。
    CheckStatus,
    /// 重新填写密钥。
    FillCredential,
    /// 改用替换。
    UseReplace,
    /// 换一份备份包。
    ChooseAnotherPackage,
    /// 换一个文件。
    ChooseAnotherFile,
    /// 换个地方存。
    ChooseAnotherPlace,
    /// 换一本书。
    ChooseAnotherBook,
    /// 去设置里配模型。
    SetUpModel,
    /// 看正在做的那个任务。
    SeeTask,
    /// 先看发送记录，再决定要不要重发。
    SeeSends,
    /// 去设置里配联网搜索。
    SetUpSearch,
    /// 去做一次全面审阅。
    StartReview,
}

/// 错误影响的范围。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ErrorScope {
    Request,
    Window,
    Task,
    Book,
    Service,
}

/// 服务返回的错误。用 `ErrorKind` 转换得到，下一步等属性由错误码定，不能各处自填。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ServiceError {
    #[serde(flatten)]
    pub kind: ErrorKind,
    pub next: NextStep,
    /// 能否原样重试。写入重试时写入标识不变。
    pub retryable: bool,
    pub scope: ErrorScope,
    /// 技术细节，只在开发者模式显示。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<String>,
}

impl From<ErrorKind> for ServiceError {
    fn from(kind: ErrorKind) -> Self {
        use ErrorKind as K;
        use ErrorScope as S;
        use NextStep as N;
        let (next, retryable, scope) = match &kind {
            K::FrameTruncated(_) => (N::Reconnect, true, S::Service),
            K::FrameTooLong(_) => (N::SplitContent, false, S::Request),
            K::FrameMalformed(_) => (N::RestartApp, false, S::Service),
            K::ProtocolMismatch(_) => (N::RestartApp, false, S::Service),
            K::EditStale(_) => (N::RefreshCompare, false, S::Window),
            K::EditInvalid(EditInvalid::ReadOnly) => (N::Dismiss, false, S::Window),
            K::EditInvalid(_) => (N::RefreshCompare, false, S::Window),
            K::PositionInvalid(_) => (N::RefreshCompare, false, S::Window),
            K::NotFound(NotFound::File | NotFound::Import) => {
                (N::ChooseAnotherFile, false, S::Request)
            }
            K::NotFound(NotFound::Package) => (N::ChooseAnotherPackage, false, S::Request),
            // 这几样是在列表里点到的，列表旧了。
            K::NotFound(
                NotFound::Mark
                | NotFound::Version
                | NotFound::Round
                | NotFound::Task
                | NotFound::Document
                | NotFound::Aside
                | NotFound::Scheme
                | NotFound::Account
                | NotFound::Evaluation
                | NotFound::FinalVersion
                | NotFound::Delivery
                | NotFound::Maintenance
                | NotFound::Norm
                | NotFound::Clause
                | NotFound::WordList
                | NotFound::Material
                | NotFound::Example
                | NotFound::Skill
                | NotFound::SkillDraft
                | NotFound::Suggestion
                | NotFound::Habit
                | NotFound::Comparison
                | NotFound::Card
                | NotFound::Series
                | NotFound::Conflict
                | NotFound::Note
                | NotFound::Agreement
                | NotFound::Claim
                | NotFound::Conversation
                | NotFound::Proposal
                | NotFound::WorkFile,
            ) => (N::RefreshCompare, false, S::Window),
            K::NotFound(_) => (N::Dismiss, false, S::Window),
            K::MarkRefused(MarkRefused::HiddenText) => (N::Dismiss, false, S::Request),
            K::MarkRefused(_) => (N::RefreshCompare, false, S::Request),
            K::RuleInvalid(_) => (N::Dismiss, false, S::Request),
            K::UndoRefused(_) => (N::Dismiss, false, S::Request),
            K::VersionRefused(_) => (N::Dismiss, false, S::Request),
            K::ImportRefused(ImportRefused::BookNotEmpty) => {
                (N::ChooseAnotherBook, false, S::Request)
            }
            K::ImportRefused(ImportRefused::ReviewRunning { .. }) => {
                (N::SeeTask, false, S::Request)
            }
            K::ImportRefused(_) => (N::ChooseAnotherFile, false, S::Request),
            K::ExportFailed(ExportFailed::FileInUse) => (N::Retry, true, S::Request),
            K::ExportFailed(ExportFailed::Changed) => (N::RefreshCompare, false, S::Request),
            K::ExportFailed(
                ExportFailed::CannotWrite
                | ExportFailed::PathTooLong
                | ExportFailed::DiskFull { .. },
            ) => (N::ChooseAnotherPlace, false, S::Request),
            // 换个地方存也没有用，要先改稿件，或者先把原件找回来。
            K::ExportFailed(_) => (N::Dismiss, false, S::Request),
            K::PackageRefused(
                PackageRefused::Undecided { .. } | PackageRefused::DataFolderTooDeep,
            ) => (N::Dismiss, false, S::Request),
            K::PackageRefused(PackageRefused::PathTooLong) => {
                (N::ChooseAnotherPlace, false, S::Request)
            }
            K::PackageRefused(_) => (N::ChooseAnotherPackage, false, S::Request),
            K::WriteIdReused(_) => (N::RefreshCompare, false, S::Request),
            K::Cancelled(_) => (N::Retry, true, S::Request),
            K::TimedOut(_) => (N::Retry, true, S::Request),
            K::ServiceInterrupted(_) => (N::Reconnect, true, S::Service),
            K::ServiceStopped(_) => (N::SaveCopy, false, S::Service),
            K::StorageFailed(
                StorageFailed::NothingWritten
                | StorageFailed::DiskLow { .. }
                | StorageFailed::ReadInterrupted,
            ) => (N::Retry, true, S::Request),
            K::StorageFailed(StorageFailed::BookMissing) => (N::Dismiss, false, S::Book),
            K::StorageFailed(StorageFailed::Damaged) => (N::SaveCopy, false, S::Service),
            K::StorageFailed(StorageFailed::PackageDamaged) => {
                (N::ChooseAnotherPackage, false, S::Request)
            }
            K::StorageFailed(_) => (N::RestartApp, false, S::Service),
            K::OutcomeUnknown(OutcomeUnknown::NoReceipt) => (N::CheckResult, true, S::Request),
            K::OutcomeUnknown(OutcomeUnknown::Unanswered) => (N::CheckStatus, false, S::Request),
            K::OutcomeUnknown(OutcomeUnknown::ImportUnfinished) => (N::Retry, true, S::Request),
            K::NotImplemented(_) => (N::Dismiss, false, S::Request),
            K::CredentialFailed(reason) => {
                use CredentialFailed as C;
                let (next, retryable) = match reason {
                    C::Unavailable | C::Denied => (N::Retry, true),
                    C::Damaged | C::Missing | C::InvalidInput => (N::FillCredential, false),
                    C::Occupied => (N::UseReplace, false),
                    C::Unconfirmed => (N::CheckStatus, false),
                };
                (next, retryable, S::Request)
            }
            // 库太旧、太新、坏了、对不上数的，原样再来没有用。
            K::LegacyImport(LegacyImport::Stopped { code, .. }) => match code.as_str() {
                "LEGACY_VERSION_TOO_OLD"
                | "LEGACY_VERSION_TOO_NEW"
                | "LEGACY_CORRUPT"
                | "LEGACY_COUNT_MISMATCH" => (N::Dismiss, false, S::Request),
                _ => (N::Retry, true, S::Request),
            },
            K::TaskRefused(reason) => {
                use TaskRefused as T;
                let next = match reason {
                    T::AlreadyRunning { .. } => N::SeeTask,
                    T::PlanMoved | T::StillRunning | T::AlreadyEnded => N::RefreshCompare,
                    T::ResendUnconfirmed { .. } => N::SeeSends,
                    T::NoModel { .. }
                    | T::ToolMissing { .. }
                    | T::AddressUnconfirmed { .. }
                    | T::ToolsNotProvenOff => N::SetUpModel,
                    T::NoSearch => N::SetUpSearch,
                    T::NoArchive => N::StartReview,
                    // 确认框还开着，就在那里选；没有要做的，知道就行。
                    T::RestoredUnconfirmed
                    | T::ChooseReread
                    | T::ChooseSkills { .. }
                    | T::NothingToDo
                    | T::DraftReplaced
                    | T::ServiceOnly => N::Dismiss,
                };
                (next, false, S::Task)
            }
            K::DocumentRefused(reason) => {
                use DocumentRefused as D;
                let next = match reason {
                    D::Writing { .. } => N::SeeTask,
                    D::Moved { .. } | D::EntryGone => N::RefreshCompare,
                    D::QuoteNotFound { .. }
                    | D::Spoiler { .. }
                    | D::RiskNotReviewed
                    | D::FromOldVersion
                    | D::NothingChanged
                    | D::InPackage => N::Dismiss,
                };
                (next, false, S::Window)
            }
            K::AsideRefused(AsideRefused::NotARewrite) => (N::Dismiss, false, S::Request),
            K::AsideRefused(_) => (N::RefreshCompare, false, S::Window),
            K::SettingsRefused(_) => (N::Dismiss, false, S::Request),
            K::DeliveryRefused(DeliveryRefused::Changed) => (N::RefreshCompare, false, S::Window),
            K::DeliveryRefused(_) => (N::Dismiss, false, S::Request),
            K::MaterialRefused(_) => (N::ChooseAnotherFile, false, S::Request),
            K::SkillRefused(reason) => {
                use SkillRefused as R;
                let (next, retryable) = match reason {
                    R::NotReached => (N::Retry, true),
                    R::NotText | R::TooLarge { .. } => (N::ChooseAnotherFile, false),
                    R::NotSeen { .. }
                    | R::BuiltIn
                    | R::NameTaken
                    | R::NotValid
                    | R::BadAddress
                    | R::NeedsAnswer => (N::Dismiss, false),
                };
                (next, retryable, S::Request)
            }
            K::LearningRefused(LearningRefused::AlreadyDecided) => {
                (N::RefreshCompare, false, S::Window)
            }
            K::LearningRefused(LearningRefused::Off) => (N::Dismiss, false, S::Request),
            K::ReleaseRefused(ReleaseRefused::Moved { .. }) => {
                (N::RefreshCompare, false, S::Window)
            }
            K::ReleaseRefused(_) => (N::Dismiss, false, S::Request),
            K::SeriesRefused(SeriesRefused::NotAMember) => (N::RefreshCompare, false, S::Window),
            K::SeriesRefused(_) => (N::Dismiss, false, S::Request),
            K::ReturnedRefused(ReturnedRefused::SameFile { .. }) => {
                (N::ChooseAnotherFile, false, S::Request)
            }
            K::ReturnedRefused(ReturnedRefused::NothingBefore) => {
                (N::ChooseAnotherBook, false, S::Request)
            }
            K::ReturnedRefused(ReturnedRefused::HistoryNotConfirmed) => {
                (N::Dismiss, false, S::Request)
            }
            K::ClientRefused(reason) => {
                use ClientRefused as C;
                let (next, retryable) = match reason {
                    C::Failed => (N::Retry, true),
                    C::PlanChanged | C::SignedInChanged => (N::RefreshCompare, false),
                    C::Busy { .. }
                    | C::NotInstalled
                    | C::NotSignedIn
                    | C::AlreadySigningIn
                    | C::ByHand
                    | C::TooOld => (N::Dismiss, false),
                };
                (next, retryable, S::Request)
            }
            K::InspectRefused(_) => (N::Dismiss, false, S::Request),
            K::TalkRefused(TalkRefused::Running { .. }) => (N::SeeTask, false, S::Window),
            K::TalkRefused(TalkRefused::Archived) => (N::Dismiss, false, S::Window),
            K::TalkRefused(_) => (N::RefreshCompare, false, S::Window),
        };
        Self {
            kind,
            next,
            retryable,
            scope,
            detail: None,
        }
    }
}

impl EditStale {
    /// 这个分区已经不是 `base` 那一版了。
    pub fn of(area: Area, base: DataVersion, current: DataVersion) -> Self {
        match area {
            Area::Text => Self::TextChanged { base, current },
            Area::Marks => Self::MarksChanged { base, current },
            Area::Versions => Self::VersionsChanged { base, current },
            Area::Rules => Self::RulesChanged { base, current },
            Area::Catalog => Self::CatalogChanged { base, current },
            Area::Tasks => Self::TasksChanged { base, current },
            Area::Findings => Self::FindingsChanged { base, current },
            Area::Documents => Self::DocumentsChanged { base, current },
            Area::Settings => Self::SettingsChanged { base, current },
            Area::Materials => Self::MaterialsChanged { base, current },
            Area::Skills => Self::SkillsChanged { base, current },
            Area::Learning => Self::LearningChanged { base, current },
            Area::Talks => Self::TalksChanged { base, current },
        }
    }
}

impl std::fmt::Display for ServiceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.kind)
    }
}

impl std::error::Error for ServiceError {}
