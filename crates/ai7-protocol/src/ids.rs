//! 每种对象一个独立的标识类型，值是随机的全局标识。
//!
//! 不同对象的标识不能互相赋值：
//!
//! ```compile_fail,E0308
//! use ai7_protocol::ids::{BookId, ManuscriptId};
//! let book: BookId = ManuscriptId::random();
//! ```

macro_rules! ids {
    ($($(#[doc = $doc:literal])+ $name:ident;)+) => {$(
        $(#[doc = $doc])+
        #[derive(
            Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash,
            serde::Serialize, serde::Deserialize,
        )]
        #[serde(transparent)]
        pub struct $name(uuid::Uuid);

        impl $name {
            pub fn random() -> Self {
                Self(uuid::Uuid::new_v4())
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                self.0.fmt(f)
            }
        }

        impl std::str::FromStr for $name {
            type Err = uuid::Error;

            fn from_str(text: &str) -> Result<Self, Self::Err> {
                text.parse().map(Self)
            }
        }

        // 手写而不用派生：前端的类型也要带上各自的名字，才不能互相赋值。
        impl ts_rs::TS for $name {
            type WithoutGenerics = Self;
            type OptionInnerType = Self;

            fn docs() -> Option<String> {
                Some(format!("/**\n *{}\n */\n", concat!($($doc),+)))
            }

            fn name(_: &ts_rs::Config) -> String {
                stringify!($name).to_owned()
            }

            fn inline(_: &ts_rs::Config) -> String {
                format!("string & {{ readonly __id: \"{}\" }}", stringify!($name))
            }

            fn decl(cfg: &ts_rs::Config) -> String {
                format!("type {} = {};", Self::name(cfg), Self::inline(cfg))
            }

            fn decl_concrete(cfg: &ts_rs::Config) -> String {
                Self::decl(cfg)
            }

            fn output_path() -> Option<std::path::PathBuf> {
                Some(concat!(stringify!($name), ".ts").into())
            }
        }
    )+

        /// 把全部标识类型写给前端，包括眼下还没有消息用到的。
        pub fn export_all(cfg: &ts_rs::Config) -> Result<(), ts_rs::ExportError> {
            $(<$name as ts_rs::TS>::export(cfg)?;)+
            Ok(())
        }
    };
}

ids! {
    /// 一本书。
    BookId;
    /// 账号引用：接口密钥在系统保险箱里按它存取。和旧版的 `credential_reference` 同一种。
    AccountId;
    /// 一个书系。
    SeriesId;
    /// 一部稿件。
    ManuscriptId;
    /// 一个稿次。
    RoundId;
    /// 稿件的一个版本。
    VersionId;
    /// 稿件里的一章。
    ChapterId;
    /// 稿件里的一段。停用以后不再发给别的段。
    ParagraphId;
    /// 一条原始发现。
    FindingId;
    /// 稿面上的一个标记。
    MarkId;
    /// 编辑对一个标记的一次决定。
    DecisionId;
    /// 一次提交的编辑。
    EditId;
    /// 一次编辑意图，撤销以它为一步。一步可以分几次提交，几次用同一个号。
    IntentId;
    /// 标记下面的一条回复。
    ReplyId;
    /// 要一起处置的一组标记。
    BundleId;
    /// 一次恢复或返回。
    RestoreId;
    /// 收到过的一份 Word 原件。同一个文件收到两次是两份。
    SourceId;
    /// 一个还没确认的导入。只在服务活着时有效。
    ImportId;
    /// 一个打开来恢复或合并的备份包。只在服务活着时有效。
    PackageId;
    /// 壳替编辑选好的一个文件，只能用来办成一件事。页面和服务的回话里都没有路径。
    FileToken;
    /// 一次导出。
    ExportId;
    /// 一个人，如作者。
    PersonId;
    /// 一条规则。
    RuleId;
    /// 资料库里的一份资料。
    MaterialId;
    /// 一项技能。
    SkillId;
    /// 一份文档，如审稿报告。
    DocumentId;
    /// 一个根任务。
    TaskId;
    /// 发给模型服务的一次尝试。
    AttemptId;
    /// 一份“额度到点自动继续”的安排。
    PlanId;
    /// 一份改这段的草稿，或者一条提问和它的回答。
    AsideId;
    /// 一个审阅方案。
    SchemeId;
    /// 一套评估方案：打哪些分、按什么口径打。
    EvaluationId;
    /// 一次设为发稿版本。
    FinalId;
    /// 一版图书交付包。
    DeliveryId;
    /// 出版以后的一条维护记录。
    MaintenanceId;
    /// 一份规范文件。
    NormId;
    /// 一张字表。
    WordListId;
    /// 一篇范例。
    ExampleId;
    /// 一份还没有存成版本的技能。
    SkillDraftId;
    /// 一条等编辑确认的规则建议。
    SuggestionId;
    /// AI7 学到的一条习惯。
    HabitId;
    /// 一次新旧对照。
    ComparisonId;
    /// 一张升级卡。
    CardId;
    /// 一条旧卷更正。
    CorrectionId;
    /// 作者在返稿里留的一条批注或修订。
    ReturnedNoteId;
    /// 和作者说好的一件事。
    AgreementId;
    /// 工作区里的一段对话。
    ConversationId;
    /// 对话里的一条：谁说的话，或者做的一步。
    TurnId;
    /// 工作区里等编辑同意的一条修改建议。
    ProposalId;
    /// 一次长操作。
    OperationId;
    /// 一次请求。重发时换新的。
    RequestId;
    /// 一次写入。重发时不换，服务靠它认出已经写过的。
    WriteId;
    /// 一件要送到另一个库的事。那边靠它认出已经做过的。
    EventId;
    /// 一个本社库。换了电脑也不变。
    LibraryId;
    /// 服务进程的代号。每次启动换新的，前端靠它丢掉上一个进程的事件。
    ServiceEpoch;
}

/// 不属于哪本书的活（译本社的资料、转技能、跨书归纳）记在这一本里：一本固定编号、正文空着的书，
/// 任务、外发和防重照别的书一样做。书目、计数、合并的清单里都不出现它。
macro_rules! house {
    ($($name:ident = $last:literal;)+) => {$(
        impl $name {
            pub const HOUSE: Self =
                Self(uuid::Uuid::from_u128(0x0a17_0000_0000_4000_8000_0000_0000_0000 + $last));
        }
    )+};
}

house! {
    BookId = 1;
    ManuscriptId = 2;
    RoundId = 3;
    VersionId = 4;
}
