//! 输入表：一条结果是看着什么得出来的。稿件改了以后，照它算哪些旧结论还算数。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::keys::Digest;
use crate::{
    fixed::named,
    ids::{AsideId, DocumentId, FindingId, MarkId, ParagraphId, RuleId},
};

named! {
    /// 读过的东西是哪一种。
    InputKind {
        /// 一段正文。
        Paragraph,
        /// 一条规则。
        Rule,
        /// 编辑确认过的豁免。
        Exemption,
        /// 审阅标准。
        Standard,
        /// 本书简报。
        Brief,
        /// 一条事实。
        Fact,
        /// 别的一条结果。
        Result,
        /// 这次编辑的原话：提的问题、要求。
        Request,
        /// 查过章节清单。
        ChapterList,
        /// 查过某个人的全部事实。
        Person,
        /// 查过某个词的全部命中。
        Word,
        /// 搜过，当时没有搜到。
        NotFound,
        /// 要核实的一条断言。
        Claim,
        /// 从网上取回的一段摘录。
        Excerpt,
        /// 资料库里取回的一段：资料、模板、范例，和要译、要转的原文。
        Material,
        /// 学到的一条习惯。只有拟改能读。
        Habit,
        /// 编辑的一次处置或修改，学习归纳时读。
        Feedback,
    }
}

named! {
    /// 结果是哪一种。
    ResultKind {
        /// 一步交出来的材料。
        Artifact,
        Finding,
        /// 档案的一条。
        Archive,
        /// 文档的一版。
        Document,
        /// 文档里的一条，如人物表的一行。
        Entry,
        /// 一处前后矛盾。
        Conflict,
        /// 改这段的草稿、提问的回答。
        Aside,
    }
}

/// 一条结果和它的输入。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ResultInputs {
    pub result: ResultRef,
    pub inputs: Vec<Input>,
}

/// 哪一条结果。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ResultRef {
    Artifact { artifact: String },
    Finding { finding: FindingId },
    Archive { entry: String },
    Document { document: DocumentId, version: u32 },
    Entry { document: DocumentId, entry: String },
    Conflict { conflict: String },
    Aside { aside: AsideId },
}

/// 读过的一样东西，和它当时的样子。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub read: Seen,
    pub weight: Weight,
}

named! {
    /// 变了要不要重判。
    Weight {
        /// 决定性的：变了，旧结果不能再用。放进结果键的就是它们。
        Decisive,
        /// 只作参考：本章底账、只读的邻句。变了只记一笔，不重判。
        Reference,
    }
}

/// 读的是什么。查过一次也算：清单、命中多了少了，结论都可能要变。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Seen {
    Paragraph {
        paragraph: ParagraphId,
        digest: Digest,
    },
    Rule {
        rule: RuleId,
        digest: Digest,
    },
    Exemption {
        mark: MarkId,
        digest: Digest,
    },
    Standard {
        digest: Digest,
    },
    Brief {
        digest: Digest,
    },
    Fact {
        fact: String,
        digest: Digest,
    },
    Result {
        result: ResultRef,
        digest: Digest,
    },
    Request {
        digest: Digest,
    },
    ChapterList {
        digest: Digest,
    },
    /// `name` 是查的那个称呼。
    Person {
        name: String,
        digest: Digest,
    },
    Word {
        word: String,
        digest: Digest,
    },
    /// 搜过，当时没有搜到。没有内容，也就没有摘要；以后搜到了，结论要重判。
    NotFound {
        word: String,
    },
    Claim {
        claim: String,
        digest: Digest,
    },
    /// 摘要算的是取回来的那段文字。网页后来改了，旧结论凭的还是它。
    Excerpt {
        excerpt: String,
        digest: Digest,
    },
    Material {
        material: String,
        digest: Digest,
    },
    Habit {
        habit: String,
        digest: Digest,
    },
    Feedback {
        event: String,
        digest: Digest,
    },
}

impl Seen {
    pub const fn kind(&self) -> InputKind {
        match self {
            Self::Paragraph { .. } => InputKind::Paragraph,
            Self::Rule { .. } => InputKind::Rule,
            Self::Exemption { .. } => InputKind::Exemption,
            Self::Standard { .. } => InputKind::Standard,
            Self::Brief { .. } => InputKind::Brief,
            Self::Fact { .. } => InputKind::Fact,
            Self::Result { .. } => InputKind::Result,
            Self::Request { .. } => InputKind::Request,
            Self::ChapterList { .. } => InputKind::ChapterList,
            Self::Person { .. } => InputKind::Person,
            Self::Word { .. } => InputKind::Word,
            Self::NotFound { .. } => InputKind::NotFound,
            Self::Claim { .. } => InputKind::Claim,
            Self::Excerpt { .. } => InputKind::Excerpt,
            Self::Material { .. } => InputKind::Material,
            Self::Habit { .. } => InputKind::Habit,
            Self::Feedback { .. } => InputKind::Feedback,
        }
    }
}
