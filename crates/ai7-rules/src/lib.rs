//! 规则、字表、规范文件和本书简报。
//!
//! 本社和书系的规则在本社库，本书的在书库。写的时候放错了库会被拒绝，一次读取给出三层合起来生效的，
//! 见 [`in_force`]。旧版内容由库里的来历留着。
//!
//! 写的函数都在一次写入（[`ai7_store::queue::Write`]）里做，参数带着依据的分区版本：对不上就报冲突，
//! 什么也不写。写号由写队列判重，新的分区版本在回执里。

#[cfg(test)]
use ai7_tests as _;

mod assess;
pub mod briefs;
mod check;
mod colophon;
mod context;
mod layers;
mod level;
mod matching;
mod repeat;
mod select;
mod store;
pub mod tables;
#[cfg(test)]
mod tests;
mod tuning;
pub mod word_lists;

use ai7_protocol::{
    ids::{RuleId, SeriesId},
    message::DataVersion,
};
use serde::{Deserialize, Serialize};

pub use assess::{Assessment, Script, assess};
pub use check::{Basis, Candidate, Check, Collapsed, Group, Job, Report, Strength, group, run};
pub use context::{Context, Form, Paragraph};
pub use layers::{Covered, InForce, Rules, in_force};
pub use repeat::{Duplicate, Repeat};
pub use select::{Matched, Selection, select};
pub use store::{RulePage, bring, get, page, remove, save};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Layer {
    /// 本社。
    House,
    /// 书系。
    Series(SeriesId),
    /// 本书。是哪一本，看它在哪个书库。
    Book,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// 偏好：希望怎样写。
    Preference,
    /// 保留用法：不要改的写法。
    Keep,
    /// 词表条目：推荐写法，和不用的写法。
    Word,
    /// 术语：专名的既定写法，和不用的写法。
    Name,
}

impl Kind {
    /// 内容就是要找的字，不是一句说明。
    pub fn is_literal(self) -> bool {
        self != Self::Preference
    }
}

/// 什么情况下才用，由程序判。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Condition {
    HasDialogue,
    HasNumber,
    HasQuotation,
    HasForeign,
    HasVerse,
    HasNote,
}

/// 规则从哪里来的。写在这里，不用查别处也看得懂。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "from", rename_all = "snake_case")]
pub enum Source {
    Editor,
    /// 旧库。`what` 是那里的哪一类。
    Legacy {
        what: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Rule {
    pub id: RuleId,
    pub layer: Layer,
    pub kind: Kind,
    /// 偏好是一句说明，其余三种是写法本身。
    pub text: String,
    /// 不用的写法。只有词表条目和术语有。
    pub avoid: Vec<String>,
    /// 依据或说明。
    pub note: Option<String>,
    /// 主题、适用范围、触发条件。没有写明的照常生效。
    pub topic: Option<String>,
    pub scope: Option<String>,
    pub applies_when: Option<Condition>,
    pub enabled: bool,
    pub source: Source,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SaveRules {
    /// 改之前看到的“规则和本书简报”分区版本，哪个库的规则就是哪个库的。
    pub base: DataVersion,
    pub rules: Vec<Rule>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RemoveRules {
    /// 同 [`SaveRules::base`]。
    pub base: DataVersion,
    pub rules: Vec<RuleId>,
}

/// 编辑处置一条发现时，一步记成本书的保留用法（FR-REF-008）。写下用 [`save`]。
pub fn keep_writing(writing: &str, note: Option<String>) -> Rule {
    Rule {
        id: RuleId::random(),
        layer: Layer::Book,
        kind: Kind::Keep,
        text: writing.to_owned(),
        avoid: Vec::new(),
        note,
        topic: None,
        scope: None,
        applies_when: None,
        enabled: true,
        source: Source::Editor,
    }
}
