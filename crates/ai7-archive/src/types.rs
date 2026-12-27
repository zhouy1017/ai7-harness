//! 档案计算用的类型。
//!
//! 要存下来的都是普通结构体和枚举，能用 serde 存取，不引用数据库。
//! 字段对应落地约定的 A11（事实、事件、未决线索、泄底）和 A12（归并决定）。
//! 取不到的值写“不明”：`Option` 的 `None`，或枚举的 `Unknown`。

use std::collections::BTreeSet;

use ai7_protocol::ids::{ChapterId, ParagraphId};
use serde::{Deserialize, Serialize};

/// 参加比对的一段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Paragraph<'a> {
    pub id: ParagraphId,
    pub text: &'a str,
}

/// 参加比对的一章。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chapter<'a> {
    pub id: ChapterId,
    /// 标题层级。
    pub level: u8,
    pub paragraphs: Vec<Paragraph<'a>>,
}

/// 和现稿比的几个起点。章按稿中先后排列。
///
/// 章条目、全书层、全书判断各有各的上次更新时间（后台维护只更新前两样），
/// 每一层的旧结论只和自己的起点比：拿别人的起点比，会把没更新的说成仍算数。
/// 一层里几条结论的起点不同时，分开各调一次。
#[derive(Debug, Clone, Copy)]
pub struct Baselines<'s, 't> {
    /// 各章条目上次更新时依据的章。
    pub updated: &'s [Chapter<'t>],
    /// 各章上次整章读过的章。
    pub chapter_read: &'s [Chapter<'t>],
    /// 全书层、事实表、跨章核对上次更新时依据的整本。
    pub layer_updated: &'s [Chapter<'t>],
    /// 全书判断和审稿报告上次更新时依据的整本。
    pub judgment_updated: &'s [Chapter<'t>],
    /// 上次通读全书时的整本。
    pub book_read: &'s [Chapter<'t>],
}

impl<'s, 't> Baselines<'s, 't> {
    /// 读过以后还没更新过：几个起点是同一稿。
    pub fn all(book: &'s [Chapter<'t>]) -> Self {
        Self {
            updated: book,
            chapter_read: book,
            layer_updated: book,
            judgment_updated: book,
            book_read: book,
        }
    }
}

/// 不计入的一种改法：采纳过的机械类建议，或本地规则、字表认得出的错别字和异形字。
///
/// 只管从 `from` 改成 `to`；反过来是新写出来的错，照算。碰到关键词的不管它在不在这里都计入。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Harmless {
    pub from: String,
    pub to: String,
}

impl Harmless {
    pub fn new(from: &str, to: &str) -> Self {
        Self {
            from: from.to_owned(),
            to: to.to_owned(),
        }
    }
}

/// 一章的改动等级（ADR 0012 第 3 条的甲乙丙丁）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Level {
    /// 甲：无改动。
    Untouched,
    /// 乙：小改。
    Minor,
    /// 丙：内容有变，按改动更新。
    Changed,
    /// 丁：重写，重读这一章。
    Rewritten,
}

/// 全书结论落在哪一档（ADR 0012 第 7 条）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BookVerdict {
    Keep,
    Update,
    Redo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChapterGrade {
    pub chapter: ChapterId,
    pub level: Level,
    /// 和别的章的先后关系变了。
    pub moved: bool,
    /// 现稿里改动过、还没查过的段（含小改）。
    pub unchecked: Vec<ParagraphId>,
}

/// 过往结论的种类，决定照哪一行处理（ADR 0012 第 5 条）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ConclusionKind {
    /// 章条目、评估笔记。
    ChapterEntry,
    /// 找错发现和标记。
    Finding,
    /// 全书层、事实表、跨章核对。
    BookLayer,
    /// 全书深读的判断、审稿报告。
    Judgment,
}

/// 一条旧结论依据了什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conclusion {
    /// 调用方自己的编号，原样带回。
    pub key: u64,
    pub kind: ConclusionKind,
    /// 依据的章。依据段落所在的章不用重复写。
    pub chapters: Vec<ChapterId>,
    pub paragraphs: Vec<ParagraphId>,
    /// 依据的事实，按结构化内容记。
    pub facts: Vec<FactContent>,
    /// 用过“某人的全部事实”的那些称呼。
    pub people: Vec<String>,
    /// 当时搜过、没搜到的词。
    pub not_found: Vec<String>,
    /// 涉及先后次序。只对章一级的结论有用，全书层的挪了章都要更新。
    pub ordered: bool,
}

impl Conclusion {
    pub fn new(key: u64, kind: ConclusionKind) -> Self {
        Self {
            key,
            kind,
            chapters: Vec::new(),
            paragraphs: Vec::new(),
            facts: Vec::new(),
            people: Vec::new(),
            not_found: Vec::new(),
            ordered: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Fate {
    /// 保留。
    Keep,
    /// 按改动更新。
    Update,
    /// 重做。
    Redo,
}

/// 为什么不能原样保留。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Reason {
    CitedChanged,
    FactChanged,
    /// 当时没搜到的，现在有了。
    NowFound,
    ChapterChanged,
    ChapterRewritten,
    ChapterRemoved,
    /// 章增删或换了先后。
    ChapterList,
    /// 改动了正文，全书判断要看改动段落。
    TextChanged,
    OrderChanged,
    /// 全书大改。
    MajorRevision,
}

/// 一章挪动前后排第几（从 1 数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChapterOrder {
    pub chapter: ChapterId,
    pub before: u32,
    pub after: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Judged {
    pub key: u64,
    pub fate: Fate,
    pub reasons: BTreeSet<Reason>,
    /// 挪过的章和前后章序：全书层的结论都带，章一级的只有涉及先后次序的带。
    pub order: Vec<ChapterOrder>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Report {
    /// 现稿的每一章，按现稿先后。
    pub chapters: Vec<ChapterGrade>,
    /// 删掉的章，条目移除。
    pub removed: Vec<ChapterId>,
    pub verdict: BookVerdict,
    pub conclusions: Vec<Judged>,
}

/// 事实的属性类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Attribute {
    Age,
    Birth,
    Role,
    Kinship,
    Address,
    Whereabouts,
    Alive,
    Health,
    Possession,
    Appearance,
    Origin,
    Knowledge,
    /// “其他”照收，不参与程序比对。
    Other,
}

impl Attribute {
    /// 从模型答的类别名认；认不得的算“其他”。
    pub fn from_name(name: &str) -> Self {
        match name {
            "年龄" => Self::Age,
            "出生" => Self::Birth,
            "身份职务" => Self::Role,
            "亲属关系" => Self::Kinship,
            "称呼" => Self::Address,
            "所在地" => Self::Whereabouts,
            "生死" => Self::Alive,
            "伤病" => Self::Health,
            "持有物" => Self::Possession,
            "外貌" => Self::Appearance,
            "籍贯出身" => Self::Origin,
            "知情" => Self::Knowledge,
            _ => Self::Other,
        }
    }
}

/// 叙述层。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Layer {
    Narration,
    Dialogue,
    Memory,
    /// 梦或假设。
    Dream,
    Unknown,
}

/// 年龄口径。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum AgeBasis {
    /// 周岁。
    Full,
    /// 虚岁。
    Nominal,
    Unknown,
}

/// 书中时间：原话和起止区间。
#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct BookTime {
    pub text: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// 原文位置。区间按 UTF-16 码元数；只存位置和段落内容指纹（`ai7_text::fingerprint` 的十六进制），不存引文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub chapter: ChapterId,
    pub paragraph: ParagraphId,
    pub start: u32,
    pub end: u32,
    pub fingerprint: String,
}

/// 章条目里的一个人：章号加这一章内的序号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct MentionKey {
    pub chapter: ChapterId,
    pub number: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mention {
    pub key: MentionKey,
    /// 这一章里对这个人用过的称呼。
    pub names: Vec<String>,
}

/// 一条事实。原始条目不被归并改写。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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

impl Fact {
    /// 能当叙述事实用。对白、回忆、梦里的说法和说不清的都不算。
    pub fn is_narrated(&self) -> bool {
        self.layer == Layer::Narration
    }
}

/// 比较新旧用的结构化内容：不含措辞和位置。
pub trait Structured {
    type Content: Ord;
    fn content(&self) -> Self::Content;
}

/// 重算出的结构化条目和旧的相同，就不再往下传。
pub fn unchanged<T: Structured>(old: &[T], new: &[T]) -> bool {
    // 条数也要比：人物、地点、时间相同的两件事，少一件也是变了。
    let sorted = |all: &[T]| {
        let mut contents: Vec<_> = all.iter().map(T::content).collect();
        contents.sort_unstable();
        contents
    };
    sorted(old) == sorted(new)
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct FactContent {
    pub subject: String,
    pub attribute: Attribute,
    /// 有规范值用规范值；没有时只能比原话，宁可多核对。
    pub value: String,
    pub time: BookTime,
    pub said_by: Option<String>,
    pub layer: Layer,
    pub age_basis: AgeBasis,
}

impl Structured for Fact {
    type Content = FactContent;

    fn content(&self) -> FactContent {
        let mut time = self.time.clone();
        // 换算出了区间的，原话怎么说不算。
        if time.from.is_some() || time.to.is_some() {
            time.text = None;
        }
        FactContent {
            subject: self.subject.clone(),
            attribute: self.attribute,
            value: self.normalized.as_ref().unwrap_or(&self.value).clone(),
            time,
            said_by: self.said_by.clone(),
            layer: self.layer,
            age_basis: self.age_basis,
        }
    }
}

/// 事件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
    pub gist: String,
    pub who: Vec<MentionKey>,
    pub place: Option<String>,
    pub time: BookTime,
    pub at: Option<Place>,
}

impl Structured for Event {
    /// 带上原文所在段：人物、地点、时间没变，换了一件事也看得出来。
    type Content = (
        BTreeSet<MentionKey>,
        Option<String>,
        BookTime,
        Option<ParagraphId>,
    );

    fn content(&self) -> Self::Content {
        let who = self.who.iter().copied().collect();
        let at = self.at.as_ref().map(|at| at.paragraph);
        (who, self.place.clone(), self.time.clone(), at)
    }
}

/// 未决线索。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Thread {
    pub gist: String,
    pub opened: Option<Place>,
    pub closed: Option<Place>,
}

impl Structured for Thread {
    type Content = (Option<ParagraphId>, Option<ParagraphId>);

    fn content(&self) -> Self::Content {
        let paragraph = |place: &Option<Place>| place.as_ref().map(|at| at.paragraph);
        (paragraph(&self.opened), paragraph(&self.closed))
    }
}

/// 泄底：关键谜底和揭开它的章。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reveal {
    pub secret: String,
    pub chapter: ChapterId,
    pub at: Option<Place>,
}

impl Structured for Reveal {
    type Content = (String, ChapterId);

    fn content(&self) -> Self::Content {
        (self.secret.clone(), self.chapter)
    }
}

/// 归并决定的结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Verdict {
    Same,
    Different,
    Unsure,
    /// 身份揭示：照两个人写，从这一章的这一段起才说破是同一个。两个人不合，也不再问。
    SameFrom {
        chapter: ChapterId,
        paragraph: ParagraphId,
    },
}

/// 谁定的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DecidedBy {
    Program,
    Model,
    Editor,
}

/// 一条归并决定。只追加，撤掉时标 `revoked`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeDecision {
    /// 存的时候给号；[`resolve`](crate::resolve) 交出的程序决定是 0。
    pub id: u64,
    pub first: MentionKey,
    pub second: MentionKey,
    pub verdict: Verdict,
    pub by: DecidedBy,
    /// 依据。
    pub basis: String,
    pub revoked: bool,
}

/// 归并出来的一个人。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Person {
    /// 标准名。
    pub name: String,
    pub names: BTreeSet<String>,
    pub mentions: Vec<MentionKey>,
    /// 归到这个人名下的事实，是传进来的事实表里的序号。
    pub facts: Vec<usize>,
}

/// 为什么疑心是同一个人。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Why {
    SameName,
    FullAndGiven,
    SurnameTitle,
    /// 差一个字，可能是写错了。
    Spelling,
    /// 全半角、简繁写法不同的同一称呼。
    Variant,
    /// 一个称呼去掉头一两个字就是另一个。
    Suffix,
    /// 原文写明的别名（字、号、又名）。
    Alias,
    /// 称呼里有同一个不常见的字，身份的说法也有共同的词。
    SharedRare,
    /// 模型以前说过，凭的段落后来改了或删了：重问。
    Reopened,
}

/// 归并时另外给的两样，都是程序从书和规则里取的。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Hints {
    /// 术语和专名规则指定的标准名。
    pub standard: Vec<String>,
    /// 原文写明是同一个人的两个称呼，见 [`aliases`](crate::aliases)。只列候选，不自动合。
    pub aliases: Vec<(String, String)>,
}

/// 疑心是同一个人的两位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Link {
    pub first: usize,
    pub second: usize,
    pub why: Why,
}

/// 没合上、但里面可能有同一个人的一组。整组送去看，在组里挑谁和谁是同一人，不要两两送。
///
/// 数字都是 [`Resolution::people`] 里的序号，各章的记录、称呼和事实在那里。一个人最多在一组里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Candidate {
    pub people: Vec<usize>,
    /// 为什么疑心。同一个称呼的只列能连起来的最少几对，两个称呼之间至少列一对；
    /// 没列出的两位也可能是同一人。
    pub links: Vec<Link>,
    /// 编辑或模型说过不是同一个人的，不再问。
    pub ruled_out: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resolution {
    /// 按最早那条记录的先后。
    pub people: Vec<Person>,
    /// 没合、要人或模型看的，一组一条。
    pub candidates: Vec<Candidate>,
    /// 程序自己认定、还没记过账的。只凭记录、事实和程序自己的账，不管编辑和模型怎么说；
    /// 他们说了不是的，这里照记，`people` 里不合。
    pub decisions: Vec<MergeDecision>,
}
