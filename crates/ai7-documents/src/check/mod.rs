//! 文章和改写交出去以前，程序能查的都查一遍。只算，不改文字。
//!
//! 只收普通值，不碰数据库、网络、模型和时钟；同样的输入永远同样的输出。稿件、人物表、依据、谜底、对内的材料
//! 都由调用方取好交进来，**没有交的那一项写“没有查”，不算通过**。
//!
//! - [`check_rewrite`]：改这段。人名、书名、数字、日期、否定词的增减，改动幅度，接缝和标点。只提示。
//! - [`check_article`]：一篇文章。引文、逐句依据、标点、和范例相同的长段只提示；泄底和对内的意见，确凿的拦交。
//!
//! 拦交（[`Block`]）和提示（[`Hint`]）是两种类型，混不到一起。查过的盖验讫（[`Stamp`]），只对这一份文字有效。
//!
//! # 泄底：挡的
//!
//! 去向是“对外”才查。一条谜底是“谁＋什么结果”，同一句里或者相邻两句里两样都有，**默认就拦**：
//!
//! 1. 谁：人物表里的本名、别名和称呼都认。紧挨着的称呼、身份（“林晚医生”“林晚这个善良的女人”），逗号后面说他是谁的
//!    （“林晚，小镇上唯一的女医生”），都还是他本人。代词、“这个女孩”、没有写主语的，接着前面说，也算他。
//! 2. 什么结果：“死”和“凶手”两类认常见的换法（见 `words.rs`），别的结果词只认调用方给的那几个写法。调用方给的词在前：
//!    给了“假死”“死里逃生”，词表里说它平时不算死，也照给的查。
//! 3. 写法怎样变都认得出：中间夹别的字，拆成相邻两句或两段，全半角，繁体和异体，夹空格、换行、零宽字符、间隔号和
//!    别的装饰符号，把“咽气”说成“咽下最后一口气”。
//! 4. 问句（“周砚就是凶手吗”）、别人以为的、梦见的，写出来就等于说破了，照拦。
//! 5. 只有三种情形降成提示：
//!    - 说的是别人的事：主语或者宾语是书里另一个人、亲属（“林晚的父亲去世后”）、按身份叫的人；说的是一样东西
//!      （“失踪的怀表”）、另一本书（“小说《死于雪夜》”）。写了是谁、人物表里却没有的（“首富赵天成死了”“隔壁王婶死了”），
//!      照姓、称呼和职业的常见写法认；连是不是在说人都认不出的，也降成提示，不当作没有写主语。
//!    - 没有真的发生：紧挨着“没、没有、未”；“差点、试图、打算、以为”直接管着结果词的（“试图逃走时遇害”不是）；
//!      没有说是谁的“如果”。
//!    - 说身份的词（凶手、卧底、某人的生父）只是同在一句里。要用“是、就是、为、系、成了”连着，或者紧挨着，才算确凿：
//!      悬疑书的简介里，侦探和凶手总在一句里。“警方怀疑周砚是凶手”也只提示。
//! 6. 相邻两句的，分不清说的是不是他（“那个人死了”，前面提过几个人）也提示。那一句写明了是另一个人、他的亲属，
//!    或者只提到“凶手”“死者”、没有和谁连起来的，才不出声。
//! 7. 书名自己不算；揭底的那章以前稿件就写明了的不算。
//!
//! # 泄底：明知不挡的
//!
//! - 换了说法的（“再也没有醒来”“付出了生命”“那是最后一次有人见到他”）：常见的只提示，别的认不出，
//!   要靠模型那一次对照。只写了动作、没有写结果的（“周砚把沈青推下了楼”）也认不出。
//! - 隔开一句以上的，和靠几句话合起来才猜得到的。
//! - 人物表里没有的称呼；只有一个字的称呼只提示；谐音、拼音、拆字、图片里的字、外文。
//! - 看的是词的先后和固定的词表，不懂语法，两头都会错：
//!   - 该拦的只提示了：名单、并列里带到他的（“遇难者名单上有林晚”），“到死也没有等到”，主语和结果中间隔着认不出的话的。
//!   - 不该拦的拦了：说的是另一本书、一出戏里的人（“林晚翻到最后一页，主人公死了”），写了又否认的
//!     （“林晚死了？不，她还活着”），别人弄错了的（“周砚以为林晚死了”）。这时把人和结果分开写，中间隔开一句，就不拦了。
//! - 代词不分男女，同一句里先提过他，就可能算成他。
//! - 调用方没有交进来的谜底。缺人物或者缺结果词的谜底查不了，这一项写“没有查全”，不给验讫。
//!
//! # 对内的意见：挡的
//!
//! 去向是对外、给作者和工具都查。标了 [`Tag::InternalOnly`] 的材料，成稿里连着 [`limits::INTERNAL_RUN`] 个字以上
//! 和它相同就拦。只比字：改标点、换行、跨段、夹空格和零宽字符、全半角、繁体、汉字数字换成阿拉伯数字都一样。
//! 意见里引的稿件原文不算字数：加了引号、稿件里又有的，和连着 [`limits::MANUSCRIPT_RUN`] 个字以上同稿件一样的。
//!
//! # 对内的意见：明知不挡的
//!
//! - 换了说法、每隔几个字改一个字的；一条意见不到十二个字的。
//! - 没有贴标签的材料。贴标签是取料那一步的事。
//!
//! # 别的几项明知查不出的
//!
//! - 增减：人物表里没有的名称，一个字的名称；量词和前面的朝代、上下午换了的（“三斤”改成“三公斤”）；
//!   汉字写的几分之几（`ai7-text` 不认，“三分之一”改成“三分之二”看不出）。
//! - 依据：人物表里没有的名称；模型把讲事实的句子写明成评价的。写明是评价的有几句会写在结果里。
//! - 引文：调用方没有交进来的稿件段落；引号里不到五个字、前后又看不出是在引话的，当作着重。

mod changes;
mod copied;
mod figures;
mod fold;
mod grounds;
mod layout;
pub mod limits;
mod people;
mod quotes;
mod roles;
mod spoilers;
mod variants;
mod whose;
mod words;

use std::collections::BTreeMap;

use ai7_protocol::{
    ids::ChapterId,
    work::{
        archive::Reveal,
        terms::{Channel, Seal, Tag, Tags},
    },
};
use ai7_text::{Lexicon, TextRange, fingerprint};

pub use grounds::factual_sentences;

/// 成稿的一段。标题、小标题、列表的每一条、表格的每一格都各算一段交进来，漏交的不会被查。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Passage<'a> {
    pub kind: PassageKind,
    pub text: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PassageKind {
    Text,
    /// 标题。不用写依据，别的照查。
    Title,
    /// 没有加引号的引文块，整段当作一条引文核。
    Quote,
}

impl<'a> Passage<'a> {
    pub fn text(text: &'a str) -> Self {
        let kind = PassageKind::Text;
        Self { kind, text }
    }

    pub fn title(text: &'a str) -> Self {
        let kind = PassageKind::Title;
        Self { kind, text }
    }

    pub fn quote(text: &'a str) -> Self {
        let kind = PassageKind::Quote;
        Self { kind, text }
    }
}

/// 一个人，或者谜底里说的一个地方、一件东西。
///
/// 从底账归并以后的人物表来：本名、别名、带姓的称呼（“林老师”“老周”）。只收认得准是他的；
/// “父亲”“师父”这样换一本书、换一句话就是别人的，不要放进来。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Person<'a> {
    pub names: &'a [&'a str],
}

/// 改写前后的一处，和它在同一段里的前后文。
#[derive(Debug, Clone, Copy)]
pub struct Rewrite<'a> {
    pub before: &'a str,
    pub old: &'a str,
    pub new: &'a str,
    pub after: &'a str,
    /// 编辑只要求改错。
    pub fix_only: bool,
    /// 空的写“人名没有查”。
    pub people: &'a [Person<'a>],
    pub titles: &'a [&'a str],
}

/// 一篇要交出去的文字，和核对它要用的东西。`None` 的那一项没有查。
#[derive(Debug, Clone, Copy)]
pub struct Article<'a> {
    pub channel: Channel,
    pub passages: &'a [Passage<'a>],
    /// 全书的人物表。空的写“人名没有查”。
    pub people: &'a [Person<'a>],
    /// 书名，连同副题、丛书名各种写法。
    pub titles: &'a [&'a str],
    /// 稿件的段落。
    pub manuscript: Option<&'a [&'a str]>,
    pub sources: Option<Sources<'a>>,
    pub secrets: Option<Secrets<'a>>,
    /// 起草这一篇时，这本书手头的全部材料：评估笔记、发现、差评。标了对内的才比，别的跳过。
    pub materials: Option<&'a [Material<'a>]>,
    pub examples: Option<Examples<'a>>,
}

/// 第几段的第几句，都从 0 数。句子照 `ai7_text::sentences` 分，见 [`factual_sentences`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SentenceAt {
    pub passage: usize,
    pub sentence: usize,
}

/// 逐句对依据要用的。
#[derive(Debug, Clone, Copy)]
pub struct Sources<'a> {
    pub grounds: &'a [Ground<'a>],
    pub claims: &'a [Claim<'a>],
    /// 模型对照句子和依据以后的回答。`None` 是没有问过。
    pub answers: Option<&'a [Answer<'a>]>,
}

/// 一条依据：一段稿件、一条底账、一份参考材料。
#[derive(Debug, Clone, Copy)]
pub struct Ground<'a> {
    pub id: &'a str,
    pub text: &'a str,
    /// 带 [`Tag::DerivedSummary`] 的是整理过的转述，只靠它的句子算“部分”。
    pub tags: &'a Tags,
}

/// 起草时给一句话写明的依据。没有写的句子也会查，按没有依据算。
#[derive(Debug, Clone, Copy)]
pub struct Claim<'a> {
    pub at: SentenceAt,
    pub basis: Basis<'a>,
}

#[derive(Debug, Clone, Copy)]
pub enum Basis<'a> {
    /// 依据号，和 [`Ground::id`] 对。
    Grounds(&'a [&'a str]),
    /// 写明是评价，可以没有依据。
    Opinion,
}

/// 模型的一个回答，原样交进来。只认“支持、部分、不支持”。
#[derive(Debug, Clone, Copy)]
pub struct Answer<'a> {
    pub at: SentenceAt,
    pub said: &'a str,
}

/// 这本书的全部谜底。
#[derive(Debug, Clone, Copy)]
pub struct Secrets<'a> {
    pub list: &'a [Secret<'a>],
    /// 全书的章，照先后。
    pub chapters: &'a [ChapterId],
}

/// 一条谜底，和拦它要用的人物、结果词。
///
/// 底账的泄底条目 [`Reveal`] 眼下只有一句话 `secret`、揭开的章和位置，没有写明是谁、是什么结果，
/// 所以由调用方另外给。缺人物或者缺结果词的查不了，会写明没有查全。
#[derive(Debug, Clone, Copy)]
pub struct Secret<'a> {
    pub reveal: &'a Reveal,
    /// 说的是谁，几个人的要都出现才算（“周砚是林晚的生父”是两个人）。
    /// 从哪里来：`secret` 里提到的称呼，到归并以后的人物表里换成这个人的全部叫法。
    pub who: &'a [Person<'a>],
    pub outcome: Outcome,
    /// 结果词。从哪里来：同一个人在揭底那一处的事实条目，[`Fact::value`](ai7_protocol::work::archive::Fact::value)
    /// 的原话和规范值；没有对应事实的，从 `secret` 里取关键的词。只收说得出结果的词，“秘密”“真相”不要放进来。
    pub words: &'a [&'a str],
    /// 稿件在哪几章已经写明了同一件事。从哪里来：同一个人、同一个结果的事实条目，只取叙述层
    /// （[`Layer::Narration`](ai7_protocol::work::archive::Layer::Narration)）的 `at.chapter`；
    /// 对白里的猜测、梦和假设不算写明。
    pub told_in: &'a [ChapterId],
}

/// 结果是哪一种。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// 发生在他身上的事：死、失踪、嫁人。对应事实里的生死、伤病、所在地。
    Happens,
    /// 他其实是谁：凶手、卧底、某人的生父。对应事实里的身份职务、亲属关系。
    Is,
}

/// 一份材料。
#[derive(Debug, Clone, Copy)]
pub struct Material<'a> {
    /// 给编辑看的叫法：“第三章的评估笔记”。
    pub name: &'a str,
    pub text: &'a str,
    pub tags: &'a Tags,
}

/// 起草时照着写的范例。
#[derive(Debug, Clone, Copy)]
pub struct Examples<'a> {
    pub list: &'a [Example<'a>],
    /// 不算照抄的说法：书名、机构名、法定套话。
    pub exempt: &'a [&'a str],
}

#[derive(Debug, Clone, Copy)]
pub struct Example<'a> {
    pub name: &'a str,
    pub text: &'a str,
}

/// 一处文字：第几段、段内位置、原话。改写的都在第 0 段，位置从换上去的那一截开头数。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Spot {
    pub passage: usize,
    pub range: TextRange,
    pub words: String,
}

impl Spot {
    fn new(passages: &[Passage], passage: usize, range: TextRange) -> Self {
        let text = passages[passage].text;
        let range = range.expand(text).unwrap_or(range);
        Self {
            passage,
            range,
            words: range.slice(text).unwrap_or_default().to_owned(),
        }
    }
}

/// 拦交：有它就不能交出去。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    pub why: BlockWhy,
    pub at: Vec<Spot>,
    pub says: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockWhy {
    /// 第几条谜底，从 0 数。
    Spoiler { secret: usize },
    /// 第几份材料，从 0 数。
    Internal { material: usize },
}

/// 提示：标在草稿上给编辑看，不拦。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hint {
    pub why: HintWhy,
    pub at: Vec<Spot>,
    /// 改写以前的那一处。只有比对改写的几种有。
    pub old: Option<Spot>,
    pub says: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HintWhy {
    Added(ItemKind),
    Removed(ItemKind),
    Moved(ItemKind),
    SizeChanged,
    /// 只要改错，却改了很多。
    FixedTooMuch,
    /// 接缝两边重复。
    Repeated,
    DoubledMarks,
    Unpaired,
    QuoteMissing,
    /// 字一样，标点不一样。
    QuoteMarksDiffer,
    /// 拿不准是引文还是着重。
    QuoteUnsure,
    NoGround,
    UnknownGround,
    NotInGround,
    OnlyDerived,
    PartlySupported,
    NotSupported,
    /// 模型没有答。
    NotAnswered,
    MaybeSpoiler {
        secret: usize,
    },
    SameAsExample {
        example: usize,
    },
}

/// 比对改写时抽的几样。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ItemKind {
    Person,
    Title,
    Number,
    Date,
    Negation,
}

impl ItemKind {
    fn name(self) -> &'static str {
        match self {
            Self::Person => "人名",
            Self::Title => "书名",
            Self::Number => "数字",
            Self::Date => "日期",
            Self::Negation => "否定词",
        }
    }
}

/// 核对的一项。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Check {
    Changes,
    Size,
    Seam,
    Marks,
    Quotes,
    Grounds,
    Meaning,
    Spoilers,
    Internal,
    Examples,
}

impl Check {
    fn name(self) -> &'static str {
        match self {
            Self::Changes => "人名、书名、数字、日期和否定词的增减",
            Self::Size => "改动幅度",
            Self::Seam => "接缝和标点",
            Self::Marks => "标点",
            Self::Quotes => "引号里的话",
            Self::Grounds => "每句话的依据",
            Self::Meaning => "意思和依据对不对得上",
            Self::Spoilers => "泄底",
            Self::Internal => "对内的意见",
            Self::Examples => "和范例相同的长段",
        }
    }
}

/// 一项查了没有。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// 查过了，结果是一句话。查过不等于没有问题，也不等于写的都对。
    Done(String),
    /// 只查了一部分，缺了什么。
    Partly(String),
    NotDone,
    /// 这个去向不用查。
    NotNeeded,
}

/// 核对的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub blocks: Vec<Block>,
    pub hints: Vec<Hint>,
    /// 每一项查了没有。
    pub items: BTreeMap<Check, State>,
    text: u128,
}

impl Report {
    fn new(text: u128) -> Self {
        Self {
            blocks: Vec::new(),
            hints: Vec::new(),
            items: BTreeMap::new(),
            text,
        }
    }

    /// 给编辑看的结果，一项一行。
    pub fn lines(&self) -> Vec<String> {
        let line = |(check, state): (&Check, &State)| {
            let says = match state {
                State::Done(says) | State::Partly(says) => says,
                State::NotDone => "没有查",
                State::NotNeeded => "这个去向不用查",
            };
            format!("{}：{says}", check.name())
        };
        self.items.iter().map(line).collect()
    }

    /// 验讫。查全了的才有，拦下的没有，没有查、没有查全、不用查的都没有。
    pub fn stamps(&self) -> Vec<Stamp> {
        let done = |check| matches!(self.items.get(&check), Some(State::Done(_)));
        let needless = |check| self.items.get(&check) == Some(&State::NotNeeded);
        let internal = done(Check::Internal);
        let spoilers = done(Check::Spoilers) || needless(Check::Spoilers);
        let seals = [
            (Seal::QuoteVerified, done(Check::Quotes)),
            (Seal::SeamChecked, done(Check::Seam)),
            (Seal::FactScanned, done(Check::Grounds)),
            (
                Seal::SpoilerScanned,
                internal && spoilers && self.blocks.is_empty(),
            ),
        ];
        let passed = seals.into_iter().filter(|(_, passed)| *passed);
        passed
            .map(|(seal, _)| Stamp {
                seal,
                text: self.text,
            })
            .collect()
    }
}

/// 验讫：哪一项、对哪一份文字。只能从 [`Report::stamps`] 得到。
///
/// 去向、分段和文字一起算在里面，改一个字、挪一段、换一个去向，都对不上。稿件、底账换了以后要不要重查，由调用方定。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    seal: Seal,
    text: u128,
}

impl Stamp {
    pub fn seal(self) -> Seal {
        self.seal
    }

    /// 存库用的摘要，和 [`article_digest`]、[`rewrite_digest`] 比。
    pub fn digest(self) -> String {
        format!("{:032x}", self.text)
    }

    pub fn holds_article(self, channel: Channel, passages: &[Passage]) -> bool {
        self.digest() == article_digest(channel, passages)
    }

    pub fn holds_rewrite(self, rewrite: &Rewrite) -> bool {
        self.digest() == rewrite_digest(rewrite)
    }
}

/// 一篇文章这一份文字的摘要。
pub fn article_digest(channel: Channel, passages: &[Passage]) -> String {
    format!("{:032x}", article_print(channel, passages))
}

/// 改写这一份文字的摘要，连同它的前后文。
pub fn rewrite_digest(rewrite: &Rewrite) -> String {
    format!("{:032x}", rewrite_print(rewrite))
}

fn article_print(channel: Channel, passages: &[Passage]) -> u128 {
    // 写明长度，挪动分段的地方也算改动。
    let mut whole = format!("article/{channel:?}");
    for one in passages {
        whole += &format!("/{:?}/{}/{}", one.kind, one.text.len(), one.text);
    }
    fingerprint(&whole)
}

fn rewrite_print(rewrite: &Rewrite) -> u128 {
    let mut whole = "rewrite".to_owned();
    for part in [rewrite.before, rewrite.new, rewrite.after] {
        whole += &format!("/{}/{part}", part.len());
    }
    fingerprint(&whole)
}

const NO_PEOPLE: &str = "没有人物表，人名没有查";

/// 改写以后查一遍。全是提示，没有拦交。
pub fn check_rewrite(rewrite: &Rewrite) -> Report {
    let mut report = Report::new(rewrite_print(rewrite));
    let found = |count: usize| match count {
        0 => "查过了，没有要看的".to_owned(),
        count => format!("查过了，有 {count} 处要看"),
    };
    let changes = changes::compare(rewrite);
    let says = found(changes.len());
    let state = if rewrite.people.is_empty() {
        State::Partly(format!("{says}；{NO_PEOPLE}"))
    } else {
        State::Done(says)
    };
    report.items.insert(Check::Changes, state);
    let size = changes::size(rewrite);
    let says = found(usize::from(size.is_some()));
    report.items.insert(Check::Size, State::Done(says));
    let seam = layout::seam(rewrite);
    let says = found(seam.len());
    report.items.insert(Check::Seam, State::Done(says));
    report.hints = [changes, size.into_iter().collect(), seam].concat();
    report
}

/// 一篇文章交出去以前查一遍。
pub fn check_article(article: &Article) -> Report {
    let mut report = Report::new(article_print(article.channel, article.passages));
    let marks = layout::passages(article.passages);
    let says = format!("查过了，有 {} 处要看", marks.len());
    report.items.insert(Check::Marks, State::Done(says));
    report.hints.extend(marks);
    check_quotes(article, &mut report);
    check_grounds(article, &mut report);
    let text = fold::Letters::new(article.passages);
    check_spoilers(article, &text, &mut report);
    let ours: Vec<char> = text.chars.iter().map(|&c| copied::digit(c)).collect();
    check_internal(article, &text, &ours, &mut report);
    check_examples(article, &text, &ours, &mut report);
    report
}

fn check_quotes(article: &Article, report: &mut Report) {
    let state = match article.manuscript {
        None => State::NotDone,
        Some(manuscript) => {
            let grounds = article.sources.map_or(&[][..], |sources| sources.grounds);
            // 转述过的不是原话，引它不算核上。
            let grounds = grounds
                .iter()
                .filter(|ground| !ground.tags.has(Tag::DerivedSummary));
            let texts: Vec<&str> = grounds.map(|ground| ground.text).collect();
            let found = quotes::check(article.passages, manuscript, &texts);
            report.hints.extend(found.hints);
            State::Done(format!(
                "查了 {} 处，{} 处和稿件对不上，{} 处拿不准",
                found.checked, found.missing, found.unsure
            ))
        }
    };
    report.items.insert(Check::Quotes, state);
}

fn check_grounds(article: &Article, report: &mut Report) {
    let Some(sources) = article.sources else {
        report.items.insert(Check::Grounds, State::NotDone);
        report.items.insert(Check::Meaning, State::NotDone);
        return;
    };
    let found = grounds::check(article.passages, article.people, &sources);
    let mut says = format!("查了 {} 句，{} 句没有依据", found.checked, found.without);
    if found.partly > 0 {
        says += &format!("，{} 句只有一部分依据", found.partly);
    }
    if found.opinions > 0 {
        says += &format!("；另有 {} 句写明是评价，没有查", found.opinions);
    }
    let state = if article.people.is_empty() {
        State::Partly(format!("{says}；{NO_PEOPLE}"))
    } else {
        State::Done(says)
    };
    report.items.insert(Check::Grounds, state);
    let meaning = match (sources.answers, found.unanswered) {
        (None, _) => State::NotDone,
        (Some(_), 0) => State::Done("每一句都对照过".to_owned()),
        (Some(_), missed) => State::Partly(format!("有 {missed} 句没有得到回答，等于没有查")),
    };
    report.items.insert(Check::Meaning, meaning);
    report.hints.extend(found.hints);
}

fn check_spoilers(article: &Article, text: &fold::Letters, report: &mut Report) {
    let state = match (article.channel, article.secrets) {
        (Channel::Author | Channel::Internal | Channel::Tool, _) => State::NotNeeded,
        (Channel::External, None) => State::NotDone,
        (Channel::External, Some(secrets)) => {
            let found = spoilers::check(
                article.passages,
                text,
                article.people,
                article.titles,
                &secrets,
            );
            let checked = secrets.list.len() - found.told - found.unchecked.len();
            let mut says = format!(
                "查了 {checked} 条谜底，{} 处说破了，{} 处要看",
                found.blocks.len(),
                found.hints.len()
            );
            if found.told > 0 {
                says += &format!("；{} 条在揭开以前稿件里就写明了，不算", found.told);
            }
            report.blocks.extend(found.blocks);
            report.hints.extend(found.hints);
            if found.unchecked.is_empty() {
                State::Done(says)
            } else {
                let which: Vec<String> = found.unchecked.iter().map(usize::to_string).collect();
                let which = which.join("、");
                State::Partly(format!(
                    "{says}；第 {which} 条没有写明是谁、是什么结果，没有查"
                ))
            }
        }
    };
    report.items.insert(Check::Spoilers, state);
}

fn check_internal(article: &Article, text: &fold::Letters, ours: &[char], report: &mut Report) {
    let state = match (article.channel, article.materials) {
        (Channel::Internal, _) => State::NotNeeded,
        (_, None) => State::NotDone,
        (_, Some(materials)) => {
            let manuscript = copied::Manuscript::new(article.manuscript.unwrap_or_default());
            let internal = materials.iter().enumerate();
            let internal = internal.filter(|(_, one)| one.tags.has(Tag::InternalOnly));
            let (mut checked, before) = (0, report.blocks.len());
            for (material, one) in internal {
                checked += 1;
                let run = limits::INTERNAL_RUN;
                for range in copied::with_opinion(ours, one.text, &manuscript, run) {
                    report.blocks.push(Block {
                        why: BlockWhy::Internal { material },
                        at: text.spots(article.passages, range),
                        says: format!(
                            "这几句照搬了“{}”。那是只给编辑部看的，不能带出去。请删掉或者重写。",
                            one.name
                        ),
                    });
                }
            }
            let found = report.blocks.len() - before;
            State::Done(format!("比过 {checked} 份，{found} 处照搬了对内的意见"))
        }
    };
    report.items.insert(Check::Internal, state);
}

/// 版权页和图书广告上的法定套话【待验】。
const BOILERPLATE: &[&str] = &[
    "版权所有，侵权必究",
    "版权所有，翻印必究",
    "未经许可，不得以任何方式复制或抄袭本书之部分或全部内容",
    "未经出版者书面许可，不得以任何方式复制或抄袭本书内容",
    "本书如有印装质量问题，请与本社发行部联系调换",
    "如有印装质量问题，请与印刷厂联系调换",
    "图书在版编目（CIP）数据",
    "中国国家版本馆CIP数据核字",
    "中国版本图书馆CIP数据核字",
];

fn check_examples(article: &Article, text: &fold::Letters, ours: &[char], report: &mut Report) {
    let state = match article.examples {
        None => State::NotDone,
        Some(examples) => {
            let exempt = [article.titles, examples.exempt, BOILERPLATE].concat();
            let exempt = Lexicon::new(exempt.iter().map(|one| fold::letters(one)));
            let exempt = text.find_across(&exempt);
            let before = report.hints.len();
            for (example, one) in examples.list.iter().enumerate() {
                for range in copied::with_example(ours, one.text, &exempt, limits::EXAMPLE_RUN) {
                    let size = range.len();
                    report.hints.push(Hint {
                        why: HintWhy::SameAsExample { example },
                        at: text.spots(article.passages, range),
                        old: None,
                        says: format!("连着 {size} 个字和范例“{}”一样，建议换个写法。", one.name),
                    });
                }
            }
            let found = report.hints.len() - before;
            let count = examples.list.len();
            State::Done(format!("比过 {count} 份范例，{found} 处一样"))
        }
    };
    report.items.insert(Check::Examples, state);
}
