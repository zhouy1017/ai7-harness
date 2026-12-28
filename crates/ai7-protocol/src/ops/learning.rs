//! 学习：等编辑确认的规则建议，和 AI7 学到的习惯。归“学习”分区。
//!
//! 建议没有确认不生效；习惯只在拟改和写文章时作参考，从不用来找错、判断对错。归纳由服务自己在空闲时做，
//! 只发处置过的短片段和理由，关着、排除了的书一条也不发。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    findings::FindingCategory,
    layers::{LayerOf, RuleLayer},
    rules::BookRule,
};
use crate::{
    fixed::named,
    ids::{
        AsideId, BookId, ChapterId, DocumentId, HabitId, ManuscriptId, MarkId, RuleId, SuggestionId,
    },
    message::DataVersion,
    page::Cursor,
};

named! {
    /// 一条规则建议现在怎样。
    SuggestionState {
        /// 等编辑定。
        Waiting,
        /// 接受了，成了一条规则。
        Accepted,
        /// 编辑排除了，同一件事不再提。
        Excluded,
        /// 依据的处置撤了，不够数了，程序收回的。
        Withdrawn,
    }
}

named! {
    /// 建议怎么办。
    SuggestionOffer {
        /// 保留这种写法，不再当错。
        KeepWording,
        /// 这一类以后别查。硬伤和事实类的从不提它。
        StopChecking,
    }
}

named! {
    /// 建议是从哪里来的。
    SuggestionFrom {
        /// 从处置里归纳的。
        Learning,
        /// 书系核对的时候提的。
        SeriesCheck,
        /// 旧版带来的。
        Legacy,
    }
}

/// 说的是哪一条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SuggestionAbout {
    /// 一种写法。
    Wording { words: String },
    /// 已有的一条规则。
    Rule { rule: RuleId, text: String },
    /// 一整类。
    Category { category: FindingCategory },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSuggestions {
    pub of: LayerOf,
    /// 空的是都要。
    pub state: Option<SuggestionState>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Suggestion {
    pub id: SuggestionId,
    pub of: LayerOf,
    pub about: SuggestionAbout,
    pub offer: SuggestionOffer,
    /// 建议写成的规则，可以改过再接受。
    pub rule: BookRule,
    pub from: SuggestionFrom,
    pub state: SuggestionState,
    /// 没有采纳几次、采纳几次。
    pub rejected: u32,
    pub accepted: u32,
    pub at: i64,
}

/// 编辑定一条建议。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DecideSuggestion {
    pub of: LayerOf,
    pub base: DataVersion,
    pub suggestion: SuggestionId,
    pub decision: SuggestionDecision,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SuggestionDecision {
    /// 成为这一层的一条规则，照编辑最后定的字。
    Accept { rule: BookRule },
    /// 不要。同一件事以后不再提。
    Exclude {},
}

/// 一条建议或者习惯凭的是哪几次处置，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadLearnedFrom {
    pub of: LearnedThing,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LearnedThing {
    Suggestion {
        of: LayerOf,
        suggestion: SuggestionId,
    },
    Habit {
        habit: HabitId,
    },
}

impl LearnedThing {
    /// 在哪本书自己的库里。习惯都在本社库。
    pub const fn in_book(self) -> Option<ManuscriptId> {
        match self {
            Self::Suggestion { of, .. } => of.in_book(),
            Self::Habit { .. } => None,
        }
    }
}

named! {
    /// 编辑当时是怎么处置的。
    FeedbackKind {
        /// 接受。
        Accepted,
        /// 不采纳。
        Rejected,
        /// 改过再接受。
        Changed,
        /// 接受以后又自己改掉。
        Rewritten,
        /// 点了“AI 说错了”。
        SaidWrong,
    }
}

/// 一次处置。书删了、标记不在了的，只剩下这一行。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LearnedFrom {
    pub what: FeedbackKind,
    pub book: BookId,
    pub book_title: Option<String>,
    pub manuscript: Option<ManuscriptId>,
    pub chapter: Option<ChapterId>,
    pub mark: Option<MarkId>,
    /// 当时的短片段。
    pub quote: Option<String>,
    /// 编辑填过的理由。
    pub reason: Option<String>,
    pub at: i64,
}

named! {
    /// 一条习惯现在用不用。
    HabitState {
        On,
        /// 编辑停用的。
        Off,
        /// 照它改的又被改掉太多次，自己停的。
        Stopped,
        /// 编辑撤销的，不再提。
        Withdrawn,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadHabits {
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Habit {
    pub id: HabitId,
    pub category: FindingCategory,
    pub text: String,
    pub state: HabitState,
    /// 凭几次处置学来的。
    pub learned_from: u32,
    /// 照它拟过几次，其中又被改掉几次。
    pub used: u32,
    pub overturned: u32,
    /// 编辑改写过。
    pub edited: bool,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeHabit {
    pub base: DataVersion,
    pub habit: HabitId,
    pub change: HabitChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum HabitChange {
    /// 重新启用的换一个新号，从头数：`again` 是发起方定的新号。
    TurnOn {
        again: HabitId,
    },
    TurnOff {},
    Rewrite {
        text: String,
    },
    /// 撤销，不再用，也不再提。
    Withdraw {},
}

/// 一份改稿、一篇文章参考了哪几条习惯。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadInfluences {
    pub manuscript: ManuscriptId,
    pub of: Influenced,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Influenced {
    Aside { aside: AsideId },
    Document { document: DocumentId, version: u32 },
}

/// 学不学。应答里的版本号是“学习”分区的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LearningNow {
    pub on: bool,
    /// 排除在外的几本书。
    pub excluded: Vec<ExcludedBook>,
    /// 等编辑定的建议，三层各几条。
    pub waiting: Vec<LayerCount>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ExcludedBook {
    pub book: BookId,
    pub title: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LayerCount {
    pub layer: RuleLayer,
    pub count: u32,
}

/// 整个关掉、打开，或者把一本书排除在外。已有的规则和习惯不删。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SwitchLearning {
    pub base: DataVersion,
    /// 空的是总开关。
    pub book: Option<BookId>,
    pub on: bool,
}
