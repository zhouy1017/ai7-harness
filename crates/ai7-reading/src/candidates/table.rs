//! 把传进来的事实和事件排成固定的先后，认出各是谁的，规范值和书中时间各读一次。
//!
//! 后面各条规则只看这张表里读好的值：传进来的先后到这里就没有影响了，原话也只到这里为止，后面只抄进说明。

use std::{
    cmp::Ordering,
    collections::{BTreeMap, HashMap},
};

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::{
        archive::{Attribute, Event, Fact, Layer, MentionKey, Place},
        norm::Norm,
    },
};

use super::{
    Input, Item, Reason, Rule,
    time::{self, Reading, Shift},
    timeline::Timeline,
    tuning::{LISTED, QUOTED_CHARS},
};

pub(super) struct Table<'a> {
    pub input: &'a Input<'a>,
    /// 照稿中先后；位置相同的按内容排。
    pub entries: Vec<Entry<'a>>,
    /// 段在第几章的第几段。
    pub paragraphs: HashMap<ParagraphId, (usize, usize)>,
    /// 各在书中的什么时候。
    pub times: Timeline,
}

pub(super) struct Entry<'a> {
    pub item: Item,
    pub what: What<'a>,
    /// 说的是谁。事件可以有好几个。
    pub who: Vec<usize>,
    /// 亲属事实的另一头。
    pub other: Option<usize>,
    pub narrated: bool,
    /// 读好的规范值。空着的、不合写法的、事件，都没有。
    pub norm: Option<Norm>,
    pub read: Result<Reading, Reason>,
    /// 时间从哪几条算起。
    pub since: Vec<usize>,
    /// 这一条是什么：在哪一段、说谁、说的什么。先后和别的事实变了它不变。
    pub tag: String,
    /// 调用方给的这一处人物编号，不从原话认人。
    pub mention: String,
}

#[derive(Clone, Copy)]
pub(super) enum What<'a> {
    Fact(&'a Fact),
    Event(&'a Event),
}

impl<'a> Entry<'a> {
    pub fn fact(&self) -> Option<&'a Fact> {
        match self.what {
            What::Fact(fact) => Some(fact),
            What::Event(_) => None,
        }
    }

    pub fn place(&self) -> Option<&'a Place> {
        match self.what {
            What::Fact(fact) => fact.at.as_ref(),
            What::Event(event) => event.at.as_ref(),
        }
    }

    /// 归哪条规则对。
    pub fn rule(&self) -> Option<Rule> {
        match self.fact()?.attribute {
            Attribute::Alive => Some(Rule::Life),
            Attribute::Age | Attribute::Birth => Some(Rule::Age),
            Attribute::Kinship => Some(Rule::Kin),
            Attribute::Whereabouts => Some(Rule::Place),
            Attribute::Possession | Attribute::Health => Some(Rule::Thing),
            Attribute::Role | Attribute::Address | Attribute::Origin => Some(Rule::Identity),
            Attribute::Appearance | Attribute::Knowledge | Attribute::Other => None,
        }
    }

    /// 书里自己说先前写错了、以这一条为准。人物嘴里的不算。
    pub fn corrects(&self) -> bool {
        self.narrated && self.norm.as_ref().is_some_and(|norm| norm.corrects)
    }

    /// 给核对的模型看的时间。
    pub fn time(&self) -> &'a str {
        let time = match self.what {
            What::Fact(fact) => &fact.time,
            What::Event(event) => &event.time,
        };
        let any = time
            .text
            .as_ref()
            .or(time.from.as_ref())
            .or(time.to.as_ref());
        any.map_or("", String::as_str)
    }

    /// 给核对的模型看的名字，太长的截短。
    pub fn name(&self) -> String {
        match self.what {
            What::Fact(fact) => quoted(&format!("{}：{}", fact.subject, fact.value)),
            What::Event(event) => quoted(&event.gist),
        }
    }
}

impl<'a> Table<'a> {
    pub fn new(input: &'a Input<'a>) -> Self {
        let mut paragraphs = HashMap::new();
        let mut chapters = HashMap::new();
        for (at, chapter) in input.chapters.iter().enumerate() {
            chapters.entry(chapter.id).or_insert(at);
            for (nth, paragraph) in chapter.paragraphs.iter().enumerate() {
                paragraphs.entry(paragraph.0).or_insert((at, nth));
            }
        }
        let facts = input.facts.iter().enumerate().map(|(at, fact)| Entry {
            item: Item::Fact(at),
            what: What::Fact(fact),
            who: Vec::new(),
            other: None,
            narrated: fact.layer == Layer::Narration,
            norm: norm(fact),
            read: time::read(&fact.time),
            since: Vec::new(),
            tag: tag(&fact_text(fact)),
            mention: format!("{}/{}", fact.mention.chapter, fact.mention.number),
        });
        let events = input.events.iter().enumerate().map(|(at, event)| Entry {
            item: Item::Event(at),
            what: What::Event(event),
            who: Vec::new(),
            other: None,
            narrated: true,
            norm: None,
            read: time::read(&event.time),
            since: Vec::new(),
            tag: tag(&event_text(event)),
            mention: String::new(),
        });
        let mut entries: Vec<Entry> = facts.chain(events).collect();
        let position = |entry: &Entry| {
            let place = entry.place();
            let chapter = place.map(|place| place.chapter).or(match entry.what {
                What::Fact(fact) => Some(fact.mention.chapter),
                What::Event(event) => event.who.iter().map(|who| who.chapter).min(),
            });
            let known = place.and_then(|place| paragraphs.get(&place.paragraph));
            let nth: Option<&usize> = chapter.as_ref().and_then(|id| chapters.get(id));
            Position {
                chapter: known
                    .map(|known| known.0)
                    .or(nth.copied())
                    .unwrap_or(usize::MAX),
                id: chapter,
                paragraph: known.map_or(usize::MAX, |known| known.1),
                paragraph_id: place.map(|place| place.paragraph),
                range: place.map(|place| (place.start, place.end)),
            }
        };
        let mut order: Vec<(Position, usize)> = entries
            .iter()
            .map(&position)
            .zip(0..entries.len())
            .collect();
        order.sort_by(|(one, at), (other, to)| {
            one.cmp(other)
                .then_with(|| content(&entries[*at], &entries[*to]))
        });
        let mut slots: Vec<Option<Entry>> = entries.drain(..).map(Some).collect();
        let entries = order
            .iter()
            .filter_map(|&(_, at)| slots[at].take())
            .collect();
        let mut table = Self {
            input,
            entries,
            paragraphs,
            times: Timeline::default(),
        };
        table.find_people();
        table.find_anchors();
        table
    }

    fn find_people(&mut self) {
        let mut groups = Groups::default();
        for row in self.input.people {
            for mention in row {
                groups.join(row[0], *mention);
            }
        }
        let mut others: BTreeMap<usize, Option<MentionKey>> = BTreeMap::new();
        for &(fact, mention) in self.input.kin {
            // 同一条给了两个不同的人，不替调用方挑。
            let same = |old: &mut Option<MentionKey>| *old = old.filter(|old| *old == mention);
            others.entry(fact).and_modify(same).or_insert(Some(mention));
        }
        // 照先后给人编号。
        let mut numbers = HashMap::new();
        let mut number = |mention: MentionKey| {
            let next = numbers.len();
            *numbers.entry(groups.root(mention)).or_insert(next)
        };
        for entry in &mut self.entries {
            match entry.what {
                What::Fact(fact) => entry.who = vec![number(fact.mention)],
                What::Event(event) => {
                    entry.who = event.who.iter().map(|who| number(*who)).collect();
                    entry.who.sort_unstable();
                    entry.who.dedup();
                }
            }
        }
        for entry in &mut self.entries {
            if let Item::Fact(at) = entry.item
                && let Some(Some(mention)) = others.get(&at)
            {
                entry.other = Some(number(*mention));
            }
        }
    }

    fn find_anchors(&mut self) {
        let ranks: HashMap<Item, usize> = self
            .entries
            .iter()
            .enumerate()
            .map(|(at, entry)| (entry.item, at))
            .collect();
        for (item, from) in self.input.since {
            if let (Some(&at), Some(&from)) = (ranks.get(item), ranks.get(from))
                && at != from
            {
                self.entries[at].since.push(from);
            }
        }
        for entry in &mut self.entries {
            entry.since.sort_unstable();
            entry.since.dedup();
        }
    }

    /// 一条事实写着隔了多久、又给了从哪儿算起的，各是哪几对。叙述只从叙述算起。
    pub fn gaps(&self) -> impl Iterator<Item = (usize, usize, Shift)> {
        self.entries
            .iter()
            .enumerate()
            .flat_map(move |(at, entry)| {
                let shift = entry.read.ok().and_then(Reading::shift);
                let since = entry.since.iter();
                since.filter_map(move |&from| {
                    let usable = !entry.narrated || self.entries[from].narrated;
                    shift.filter(|_| usable).map(|shift| (at, from, shift))
                })
            })
    }

    /// 一串里的各条，太多的只列前几条，写明一共几条。
    pub fn names(&self, all: &[usize]) -> String {
        listed(all.iter().map(|&at| self.entries[at].name()), "、")
    }

    /// 为什么没有可用的时间。
    pub fn no_time(&self, at: usize) -> Reason {
        let entry = &self.entries[at];
        if self.times.span(at).is_some() || self.times.web(at).is_some() {
            return Reason::Apart;
        }
        match entry.read {
            Err(reason) => reason,
            Ok(_) if entry.since.is_empty() => Reason::NoAnchor,
            Ok(_) => Reason::Apart,
        }
    }
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Position {
    chapter: usize,
    id: Option<ChapterId>,
    paragraph: usize,
    paragraph_id: Option<ParagraphId>,
    range: Option<(u32, u32)>,
}

/// 位置相同的，按内容排。全都一样的才分不出先后，也用不着分。
fn content(one: &Entry, other: &Entry) -> Ordering {
    match (one.what, other.what) {
        (What::Fact(one), What::Fact(other)) => {
            let key = |fact: &Fact| (fact.attribute, fact.layer, fact.age_basis, fact.mention);
            key(one)
                .cmp(&key(other))
                .then_with(|| one.normalized.cmp(&other.normalized))
                .then_with(|| one.time.from.cmp(&other.time.from))
                .then_with(|| one.time.to.cmp(&other.time.to))
                .then_with(|| one.said_by.cmp(&other.said_by))
        }
        (What::Event(one), What::Event(other)) => (
            &one.place,
            &one.time.from,
            &one.time.to,
            &one.who,
        )
            .cmp(&(&other.place, &other.time.from, &other.time.to, &other.who)),
        (What::Fact(_), What::Event(_)) => Ordering::Less,
        (What::Event(_), What::Fact(_)) => Ordering::Greater,
    }
}

/// 抄进说明里的一句，太长的截短。
pub(super) fn quoted(text: &str) -> String {
    match text.char_indices().nth(QUOTED_CHARS) {
        Some((at, _)) => format!("“{}……”", &text[..at]),
        None => format!("“{text}”"),
    }
}

/// 只列前几条，写明一共几条。
pub(super) fn listed(all: impl IntoIterator<Item = String>, between: &str) -> String {
    let mut all = all.into_iter();
    let mut text = all.by_ref().take(LISTED).collect::<Vec<_>>().join(between);
    let rest = all.count();
    if rest > 0 {
        text.push_str(&format!("等，共{}条", LISTED + rest));
    }
    text
}

fn norm(fact: &Fact) -> Option<Norm> {
    Norm::parse(fact.attribute, fact.normalized.as_deref()?)
}

/// 一段字的指纹，只用来认是不是同一个，看不出原文。
pub(super) fn tag(text: &str) -> String {
    format!("{:032x}", ai7_text::fingerprint(text))
}

fn fact_text(fact: &Fact) -> String {
    let place = match &fact.at {
        Some(place) => place.paragraph.to_string(),
        None => format!("{}/{}", fact.mention.chapter, fact.mention.number),
    };
    // 同一个值写法上差个空格不算两样。规范值空着也不取原话。
    let said = norm(fact).map(|norm| norm.to_string());
    let said = said.or_else(|| fact.normalized.clone());
    let said = said.as_deref().unwrap_or_default();
    format!("{place}|{:?}|{:?}|{said}", fact.attribute, fact.mention)
}

fn event_text(event: &Event) -> String {
    let place = event.at.as_ref().map(|place| place.paragraph.to_string());
    let mut who = event.who.clone();
    who.sort_unstable();
    who.dedup();
    let (place, scene) = (
        place.unwrap_or_default(),
        event.place.as_deref().unwrap_or_default(),
    );
    format!(
        "{place}|{who:?}|{scene}|{:?}|{:?}",
        event.time.from, event.time.to
    )
}

/// 哪几处是同一个人：两行里有同一处的，就是一个人。
#[derive(Default)]
struct Groups {
    numbers: HashMap<MentionKey, usize>,
    parents: Vec<usize>,
}

impl Groups {
    fn number(&mut self, mention: MentionKey) -> usize {
        let next = self.parents.len();
        let at = *self.numbers.entry(mention).or_insert(next);
        if at == next {
            self.parents.push(next);
        }
        at
    }

    fn root(&mut self, mention: MentionKey) -> usize {
        let mut at = self.number(mention);
        while self.parents[at] != at {
            self.parents[at] = self.parents[self.parents[at]];
            at = self.parents[at];
        }
        at
    }

    fn join(&mut self, one: MentionKey, other: MentionKey) {
        let (one, other) = (self.root(one), self.root(other));
        self.parents[one.max(other)] = one.min(other);
    }
}
