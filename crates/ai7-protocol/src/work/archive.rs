//! 档案里要让程序对账的五种条目：事实、事件、未决线索、泄底、归并决定。
//!
//! 字段照 `docs/0.9/research/00-selection-proposal.md` 的 A11、A12，和 `ai7-archive` 算账用的类型一项对一项。
//! 普通模式不展示档案。跨章更正只引用称呼的位置 MentionKey。
//! 取不到的写“不明”：`None`，或者枚举里的 `Unknown`。

use serde::{Deserialize, Serialize};

use crate::{
    fixed::named,
    ids::{ChapterId, ParagraphId},
};

named! {
    /// 事实说的是哪一类。
    Attribute {
        /// 年龄。
        Age,
        /// 出生。
        Birth,
        /// 身份职务。
        Role,
        /// 亲属关系。
        Kinship,
        /// 称呼。
        Address,
        /// 所在地。
        Whereabouts,
        /// 生死。
        Alive,
        /// 伤病。
        Health,
        /// 持有物。
        Possession,
        /// 外貌。
        Appearance,
        /// 籍贯出身。
        Origin,
        /// 知情。
        Knowledge,
        /// 别的。照收，不参与程序对账。
        Other,
    }
}

named! {
    /// 叙述层。
    Layer {
        /// 叙述。
        Narration,
        /// 对白。
        Dialogue,
        /// 回忆。
        Memory,
        /// 梦或假设。
        Dream,
        Unknown,
    }
}

named! {
    /// 年龄口径。
    AgeBasis {
        /// 周岁。
        Full,
        /// 虚岁。
        Nominal,
        Unknown,
    }
}

named! {
    /// 两处说的是不是同一个人。
    Verdict {
        Same,
        Different,
        /// 拿不准，不合。
        Unsure,
        /// 身份揭示：先当两个人写，从某一处起才说破是同一个（化名、隐瞒身份）。照两个人分开记，
        /// 揭示前后的事实都留着。
        SameFrom,
    }
}

named! {
    /// 归并是谁定的。
    DecidedBy {
        Program,
        Model,
        Editor,
    }
}

/// 书中时间：原话和起止区间。
#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BookTime {
    pub text: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// 原文位置。只存位置和那一段的内容指纹，不存引文。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Place {
    pub chapter: ChapterId,
    pub paragraph: ParagraphId,
    /// 按 UTF-16 码元数，左闭右开。
    pub start: u32,
    pub end: u32,
    /// `ai7_text::fingerprint` 的十六进制。
    pub fingerprint: String,
}

/// 章条目里的一个人：哪一章、这一章里的第几个。
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, ts_rs::TS,
)]
#[serde(deny_unknown_fields)]
pub struct MentionKey {
    pub chapter: ChapterId,
    pub number: u32,
}

/// 一条事实。归并不改写它。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Fact {
    pub mention: MentionKey,
    /// 主体。
    pub subject: String,
    pub attribute: Attribute,
    /// 原话值。
    pub value: String,
    /// 规范值。
    pub normalized: Option<String>,
    pub time: BookTime,
    /// 谁说的。
    pub said_by: Option<String>,
    pub layer: Layer,
    pub age_basis: AgeBasis,
    pub at: Option<Place>,
}

/// 一件事。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub gist: String,
    pub who: Vec<MentionKey>,
    pub place: Option<String>,
    pub time: BookTime,
    pub at: Option<Place>,
}

/// 未决线索：在哪里埋下，在哪里了结。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Thread {
    pub gist: String,
    pub opened: Option<Place>,
    pub closed: Option<Place>,
}

/// 泄底：关键的谜底，和揭开它的那一章。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reveal {
    pub secret: String,
    pub chapter: ChapterId,
    pub at: Option<Place>,
}

/// 一条归并决定。只追加；撤掉的标 `revoked`，人物表照剩下的重算。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MergeDecision {
    /// 存的时候给号，还没存的是 0。
    pub id: u64,
    pub first: MentionKey,
    pub second: MentionKey,
    pub verdict: Verdict,
    /// 从哪里起说破。[`Verdict::SameFrom`] 一定有，别的没有。
    pub revealed: Option<Place>,
    pub by: DecidedBy,
    /// 凭什么，说成一句话。模型指出的依据位置核对过以后，依据的那几段记进这一条的输入表，不写在这里。
    pub basis: String,
    pub revoked: bool,
}
