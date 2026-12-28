//! 审阅的范围和方案。开始、续做见 [`tasks`](super::tasks)。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::tasks::TierRoute;
use crate::{
    fixed::named,
    ids::{BookId, ChapterId, CorrectionId, FindingId, ManuscriptId, MarkId, SchemeId, SeriesId},
    message::DataVersion,
    ops::findings::CoverageState,
    page::Cursor,
    work::archive::MentionKey,
    work::standard::{Level, SetBy},
};

/// 审阅哪里。
///
/// 界面上的第五种“续审”不在这里：接着做的是原来那个任务，用
/// [`TaskChange::Continue`](super::tasks::TaskChange::Continue)，不另起一个。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReviewRange {
    /// 全书。稿件没有改动过的部分沿用旧结果。
    Book {},
    /// 所选的章。
    Chapters { chapters: Vec<ChapterId> },
    /// 只审改动，和受改动牵连的。
    Changes {},
    /// 只补缺口。
    Gaps {
        /// 只补这几章的。空的是全书的。
        chapters: Vec<ChapterId>,
        /// 只补这几种。空的是都补。一键补低把握的，给 `low` 一种。
        states: Vec<CoverageState>,
    },
}

named! {
    /// 旧结果用不用。稿件大改过的，由编辑在后三种里选一种，不自动重读。
    Reread {
        /// 能沿用的沿用。
        Reuse,
        /// 能沿用的沿用；全书大改过，全书的判断也沿用，标明未复核。
        ReuseUnchecked,
        /// 重新通读全书；各章查错能沿用的仍沿用。
        Book,
        /// 全部重读，“用新模型全部重读”也是它。
        Everything,
    }
}

/// 这一次要做多少，写在确认框里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ReviewScope {
    /// 这本书还没有审过。
    pub first: bool,
    /// 按改动更新几章、重读几章、沿用几章。
    pub updated: u32,
    pub reread: u32,
    pub kept: u32,
    /// 补几处缺口。
    pub gaps: u32,
    /// 全书属于大改：要编辑选重新通读，还是沿用并标明未复核。照 [`Reread::Reuse`] 开始，
    /// 报 `TASK_REFUSED` 的 `choose_reread`。
    pub major: bool,
    /// 现在的审阅标准。空的是还没有定，开工以后先定，不挡着开始。
    pub standard: Option<StandardLine>,
}

/// 审阅标准写成一行。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct StandardLine {
    pub level: Level,
    pub set_by: SetBy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSchemes {
    pub book: BookId,
}

/// 能选的方案，和这本书现在用的。应答里的版本号是“设置”分区的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Schemes {
    /// 内置的排在最前。
    pub schemes: Vec<Scheme>,
    /// 这本书现在的默认：本书选过的，没有选过就是本社的。
    pub current: SchemeId,
    /// 本书自己选过没有。
    pub chosen_here: bool,
}

/// 一个审阅方案：用哪些技能，三档各走哪条线路。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Scheme {
    pub id: SchemeId,
    pub name: String,
    /// 第几版。每次审阅记下用的是哪一版。
    pub version: u32,
    /// 软件自带的，不能改。
    pub built_in: bool,
    pub skills: Vec<SchemeSkill>,
    /// 空的照设置里的三档。
    pub routes: Vec<TierRoute>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SchemeSkill {
    pub name: String,
    pub version: u32,
}

/// 把一个方案设成默认。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChooseScheme {
    /// 改之前看到的“设置”分区版本。
    pub base: DataVersion,
    pub choice: SchemeChoice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "for", rename_all = "snake_case", deny_unknown_fields)]
pub enum SchemeChoice {
    /// 这本书的。`scheme` 空的是取消本书自己选的，跟着本社。
    Book {
        book: BookId,
        scheme: Option<SchemeId>,
    },
    /// 本社的。
    House { scheme: SchemeId },
    /// 一个书系的。`scheme` 空的是取消书系自己选的，跟着本社。
    Series {
        series: SeriesId,
        scheme: Option<SchemeId>,
    },
}

/// 新建方案，或者改一套：没有见过的号就加上，见过的另起一版。自带的不能改，要改先另存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveScheme {
    // 另存一次审阅时，取 TaskDetail.scheme 的 skills 和 routes，另给新编号和名字。
    /// 改之前看到的“设置”分区版本。
    pub base: DataVersion,
    pub scheme: SchemeId,
    pub name: String,
    pub skills: Vec<SchemeSkill>,
    /// 空的照设置里的三档。
    pub routes: Vec<TierRoute>,
}

/// 删掉自己的一套方案。选了它作默认的书和书系，跟着本社。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RemoveScheme {
    pub base: DataVersion,
    pub scheme: SchemeId,
}

/// 一套方案里的技能，在这本书上还能不能照用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSchemeIssues {
    pub scheme: SchemeId,
    pub book: Option<BookId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SchemeIssues {
    pub issues: Vec<SchemeIssue>,
}

named! {
    /// 方案里的一项技能哪里不对。
    SchemeTrouble {
        /// 停用了。
        Disabled,
        /// 删了。
        Removed,
        /// 有新的一版。
        NewVersion,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SchemeIssue {
    pub skill: String,
    /// 方案里写的是第几版。
    pub version: u32,
    pub trouble: SchemeTrouble,
    /// 现在第几版。删了的没有。
    pub newest: Option<u32>,
}

/// 方案里有问题的一项技能，这一次怎么办。只管这一次，不改方案。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SkillChoice {
    pub skill: String,
    /// 用第几版。空的是这一次不用它。
    pub version: Option<u32>,
}

/// 编辑否定跨章发现时明确指定，不能从理由猜测两个称呼是不是同一个人。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ArchiveDecision {
    SamePerson {
        first: MentionKey,
        second: MentionKey,
    },
    DifferentPeople {
        first: MentionKey,
        second: MentionKey,
    },
    ReasonOnly {},
}

/// 哪一条发现。至少给一处，服务核实各处都属于本稿、指向同一件事。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CorrectionSource {
    pub mark: Option<MarkId>,
    pub finding: Option<FindingId>,
    pub conflict: Option<String>,
}

/// 只追加。结果不明时按 id 查列表，不自动重发。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CorrectArchive {
    pub manuscript: ManuscriptId,
    /// 编辑看到的发现分区版本。
    pub base: DataVersion,
    pub id: CorrectionId,
    pub source: CorrectionSource,
    pub reason: String,
    pub decision: ArchiveDecision,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CorrectionReceipt {
    pub id: CorrectionId,
    pub recorded: ArchiveDecision,
    pub can_undo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UndoCorrection {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub id: CorrectionId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadArchiveCorrections {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ArchiveCorrection {
    pub receipt: CorrectionReceipt,
    pub source: CorrectionSource,
    pub reason: String,
    pub at: i64,
    pub undone: bool,
}
