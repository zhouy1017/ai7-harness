//! 对账收什么、交什么。

use std::ops::Range;

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::archive::{Event, Fact, MentionKey, Place},
};
use serde::{Deserialize, Serialize};

/// 一条事实、一件事，或者模型提的一条：在传进来的那张表里的序号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Item {
    Fact(usize),
    Event(usize),
    Proposal(usize),
}

/// 一章有哪些段，每段多少字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chapter {
    pub id: ChapterId,
    pub paragraphs: Vec<(ParagraphId, usize)>,
}

/// 对账要的全部东西。没有的留空。
#[derive(Debug, Clone, Copy, Default)]
pub struct Input<'a> {
    /// 现稿的章，照稿中先后。用来定哪一处最早、一批装多少、预计有多少条。
    pub chapters: &'a [Chapter],
    pub facts: &'a [Fact],
    pub events: &'a [Event],
    /// 哪几处是同一个人，一个人一行。
    pub people: &'a [Vec<MentionKey>],
    /// 前一条的时间（“三天后”）从后一条算起。
    pub since: &'a [(Item, Item)],
    /// 第几条亲属事实，说的另一头是谁。
    pub kin: &'a [(usize, MentionKey)],
    /// 模型读稿时提的。
    pub proposals: &'a [Proposal],
    /// 以前出过、已经存着的候选。
    pub known: &'a [Known],
}

/// 照哪条规则对的。先后就是排列的先后。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Rule {
    /// 生死。
    Life,
    /// 年龄。
    Age,
    /// 日期先后。
    Order,
    /// 亲属辈分。
    Kin,
    /// 地点。
    Place,
    /// 物件与伤病。
    Thing,
    /// 称谓身份。
    Identity,
    /// 别的。程序没有规则，只有模型会提。
    Other,
}

/// 模型读稿时提的一条：哪几处说不到一块儿。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proposal {
    pub rule: Rule,
    pub ends: Vec<Place>,
    pub reason: String,
}

/// 以前出过的一条候选。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Known {
    /// [`Candidate::key`]
    pub key: String,
    /// [`Candidate::ends`]
    pub ends: Vec<String>,
    /// 已经有了处置。没有变的话，这回不再占批次。
    pub settled: bool,
}

/// 排在哪一档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// 叙述和叙述对不上。
    Narrated,
    /// 有一头是对白、回忆、梦里的说法，或者说不清是哪一层。
    Told,
}

/// 规则排除不了、为什么还留着。核对时照着看。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kept {
    /// 有一头是人物说的、回忆或梦里的，可能是说谎、记错。
    Told,
    /// 书里没写这两处隔了多久，中间可能变过。
    NoTime,
    /// 两处写的是同一段日子，不是同一刻，中间可能变过，也可能两样都是。
    LooseTime,
    /// 两个地方可能一个在另一个里面。
    PerhapsInside,
    /// 书里写过找回来、又有了一件，但没写在什么时候，或者只是人物说的。
    PerhapsRecovered,
    /// 书里交代过原来没死，但分不清说的是不是这一回。
    PerhapsNotDead,
    /// 后一处写着死亡，可能只是说那时候他已经不在了。
    PerhapsDeadAlready,
    /// 两种说法可能说的是一回事：一种说得更细，换了个叫法，或者两个人其实是一个。
    PerhapsSame,
}

/// 一条候选。只说这几处可能说不到一块儿。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Candidate {
    /// 去重键。重算以后不变。
    pub key: String,
    pub rule: Rule,
    pub tier: Tier,
    /// 挂出来的这一头。只有模型提的是空的。
    pub items: Vec<Item>,
    /// 拿来对照的那一头。只是参照，不表示它对。
    pub against: Vec<Item>,
    /// 模型也提了同一处的，是第几条提的。
    pub proposals: Vec<usize>,
    /// 核对时要取的原文，先是挂出来的，再是对照的。
    pub places: Vec<Place>,
    /// 有几条事实没有原文位置，取不到。
    pub unplaced: usize,
    /// 哪里对不上，给核对的模型看。
    pub note: String,
    pub kept: Vec<Kept>,
    /// 照哪条规则对的、两头各是什么（事实的指纹，模型圈的是哪一段第几个字到第几个字），和键一起存，
    /// 重算时靠它认出还是这一条。
    pub ends: Vec<String>,
    /// 以前出过。
    pub known: bool,
    /// 以前出过，但又添了新的位置，或者对照的那一头换掉了，或者同一处又撞上了另一回事（另一次死、另一条腿、
    /// 另一处地方、另一种关系）：以前的处置要重看。同一回事又写了一遍的不标。
    pub changed: bool,
}

/// 为什么没能检查。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// 没写书中时间。
    NoTime,
    /// 书中时间空着，或者不合写法。
    Unread,
    /// 年号不认得、有重名，没有这个闰月、这一天：换不准。
    Uncertain,
    /// 起止倒了。
    Backwards,
    /// 没给出是从哪件事算起。
    NoAnchor,
    /// 有时间，但和要对的那几条不在一条时间线上，或者只写了一头。
    Apart,
    /// 时间没写到哪一天，比不出是不是同时。
    Coarse,
    /// 规范值空着，或者不合写法；写他死了以后又写到他的，看不出是不是说他还在。
    Value,
    /// 说的不是眼下的职务：曾任、将任、冒充的。
    NotNow,
    /// 没给出亲属的另一头是谁。
    NoOther,
    /// 要绕太多条关系，两头放在一起也看不出来。
    TooFar,
    /// 书里后来自己更正了，照更正后的说法算，这条旧说法不再对。
    Corrected,
    /// 这一类没有规则。
    NoRule,
    /// 只有人物嘴里的、回忆里的说法，没有一条叙述可以对。
    NoNarration,
    /// 模型只给了一头，或者两头是同一处。
    OneEnd,
}

/// 这几条在这条规则下没能检查。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Unchecked {
    pub rule: Rule,
    pub reason: Reason,
    pub items: Vec<Item>,
}

/// 候选多得不对劲，先查归一是不是坏了，再发请求。候选一条不少。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Alarm {
    /// 这条规则占了一半以上。
    OneRule {
        rule: Rule,
        count: usize,
        total: usize,
    },
    /// 总数超过预计的三倍。
    TooMany { total: usize, expected: usize },
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Report {
    /// 照先核哪条排好。
    pub candidates: Vec<Candidate>,
    /// 分成几批核，每批是 `candidates` 里连着的一段。处置过又没有变的排在最后，不在哪一批里。
    pub batches: Vec<Range<usize>>,
    pub unchecked: Vec<Unchecked>,
    pub alarms: Vec<Alarm>,
    /// 这些规则找到了顶，可能还有没找出来的。
    pub unfinished: Vec<Rule>,
    /// 以前出过、这次没有再出的键。
    pub gone: Vec<String>,
}
