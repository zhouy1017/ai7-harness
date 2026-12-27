//! 把传进来的事实和事件排成固定的先后，认出各是谁的，算出各在什么时候。
//!
//! 后面各条规则只看这张表，传进来的先后到这里就没有影响了。

use std::{
    cmp::Ordering,
    collections::{BTreeMap, HashMap, VecDeque},
};

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::archive::{Event, Fact, Layer, MentionKey, Place},
};

use super::{
    Input, Item, Reason,
    number::tidy,
    time::{self, Clock, Reading, Shift, Span},
};

pub(super) struct Table<'a> {
    pub input: &'a Input<'a>,
    /// 照稿中先后；位置相同的按内容排。
    pub entries: Vec<Entry<'a>>,
    /// 段在第几章的第几段。
    pub paragraphs: HashMap<ParagraphId, (usize, usize)>,
}

pub(super) struct Entry<'a> {
    pub item: Item,
    pub what: What<'a>,
    /// 说的是谁。事件可以有好几个。
    pub who: Vec<usize>,
    /// 亲属事实的另一头。
    pub other: Option<usize>,
    pub narrated: bool,
    /// 规范值，没有就用原话。事件是空的。
    pub said: String,
    pub read: Result<Reading, Reason>,
    /// 时间从哪几条算起。
    pub since: Vec<usize>,
    pub when: Option<When>,
    /// 这一条是什么：在哪一段、说谁、说的什么。先后和别的事实变了它不变。
    pub tag: String,
}

#[derive(Clone, Copy)]
pub(super) enum What<'a> {
    Fact(&'a Fact),
    Event(&'a Event),
}

/// 在哪条时间线上的什么时候。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct When {
    /// 0 是真的日子；别的只知道彼此隔多久，不同的线不能比。
    pub line: usize,
    pub span: Span,
    pub clock: Option<Clock>,
    /// 和谁隔了多久。两处写得一样，就是同一个时候。
    pub moment: Option<(usize, i64, i64)>,
}

/// 哪一天、几点，只用来比先后。
pub(super) type Point = (i64, i64);

impl When {
    /// 一定比 `other` 晚。
    pub fn after(&self, other: &Self) -> bool {
        self.line == other.line && other.end() <= self.begin()
    }

    /// 最早从什么时候起：哪一天、几点。一个的 [`When::end`] 不晚于另一个的起头，就一定在它前面。
    pub fn begin(&self) -> Point {
        let clock = self.clock.filter(|_| self.day().is_some());
        (self.span.from, clock.map_or(-1, |clock| clock.from))
    }

    /// 最晚到什么时候止。
    pub fn end(&self) -> Point {
        let clock = self.clock.filter(|_| self.day().is_some());
        (self.span.to, clock.map_or(i64::MAX, |clock| clock.to))
    }

    pub fn day(&self) -> Option<i64> {
        (self.span.from == self.span.to).then_some(self.span.from)
    }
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

    /// 给核对的模型看的名字。
    pub fn name(&self) -> String {
        match self.what {
            What::Fact(fact) => format!("{}：{}", fact.subject, fact.value),
            What::Event(event) => event.gist.clone(),
        }
    }

    /// 为什么没有可用的时间。
    pub fn no_time(&self) -> Reason {
        if self.when.is_some() {
            return Reason::Apart;
        }
        match self.read {
            Err(reason) => reason,
            Ok(_) if self.since.is_empty() => Reason::NoAnchor,
            Ok(_) => Reason::Apart,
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
            said: said(fact),
            read: time::read(&fact.time),
            since: Vec::new(),
            when: None,
            tag: tag(&fact_text(fact)),
        });
        let events = input.events.iter().enumerate().map(|(at, event)| Entry {
            item: Item::Event(at),
            what: What::Event(event),
            who: Vec::new(),
            other: None,
            narrated: true,
            said: String::new(),
            read: time::read(&event.time),
            since: Vec::new(),
            when: None,
            tag: tag(&event_text(event)),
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
        };
        table.find_people();
        table.find_anchors();
        table.set_times();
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
                let shift = entry.read.ok().and_then(|reading| reading.shift);
                let since = entry.since.iter();
                since.filter_map(move |&from| {
                    let usable = !entry.narrated || self.entries[from].narrated;
                    shift.filter(|_| usable).map(|shift| (at, from, shift))
                })
            })
    }

    /// 写着日子的先定，再顺着“三天后”推到别的。整串都没有日子的，自成一条时间线。
    fn set_times(&mut self) {
        let count = self.entries.len();
        let mut near: Vec<Vec<(usize, Shift, bool)>> = vec![Vec::new(); count];
        let mut hearsay: Vec<Vec<(usize, Shift)>> = vec![Vec::new(); count];
        for (at, from, shift) in self.gaps() {
            if self.entries[at].narrated {
                near[from].push((at, shift, true));
                near[at].push((from, shift, false));
            } else {
                hearsay[from].push((at, shift));
            }
        }
        let own = |entry: &Entry, narrated: bool| {
            let reading = entry.read.ok().filter(|_| entry.narrated == narrated)?;
            reading.at.map(|span| (span, reading.clock))
        };
        let mut waiting = VecDeque::new();
        // 只写了一头的（“1937年以后”）留到最后，免得把别的也带得没了边。
        for closed in [true, false] {
            for at in 0..count {
                if let Some((span, clock)) = own(&self.entries[at], true)
                    && span.closed() == closed
                    && self.entries[at].when.is_none()
                {
                    self.set(at, 0, span, clock, None);
                    waiting.push_back(at);
                }
            }
            self.spread(&near, &mut waiting);
        }
        let mut line = 0;
        for at in 0..count {
            if self.entries[at].when.is_none() && !near[at].is_empty() {
                line += 1;
                self.set(at, line, Span { from: 0, to: 0 }, None, None);
                waiting.push_back(at);
                self.spread(&near, &mut waiting);
            }
        }
        // 对白、回忆里的只从别处推过来，不影响别处。
        for at in 0..count {
            if let Some((span, clock)) = own(&self.entries[at], false) {
                self.set(at, 0, span, clock, None);
            }
        }
        waiting.extend((0..count).filter(|&at| self.entries[at].when.is_some()));
        while let Some(from) = waiting.pop_front() {
            let Some(when) = self.entries[from].when else {
                continue;
            };
            for &(at, shift) in &hearsay[from] {
                if self.entries[at].when.is_none() {
                    self.shift_to(at, from, when, shift);
                    waiting.push_back(at);
                }
            }
        }
    }

    fn spread(&mut self, near: &[Vec<(usize, Shift, bool)>], waiting: &mut VecDeque<usize>) {
        while let Some(from) = waiting.pop_front() {
            let Some(when) = self.entries[from].when else {
                continue;
            };
            for &(at, shift, forward) in &near[from] {
                if self.entries[at].when.is_some() {
                    continue;
                }
                if forward {
                    self.shift_to(at, from, when, shift);
                } else {
                    self.set(at, when.line, shift.before(when.span), None, None);
                }
                waiting.push_back(at);
            }
        }
    }

    fn shift_to(&mut self, at: usize, from: usize, when: When, shift: Shift) {
        let clock = self.entries[at].read.ok().and_then(|reading| reading.clock);
        let days = shift.days;
        // “三天后”前后差不到两天，两处都这么写就是同一天。
        let moment = (days.to - days.from <= 2).then_some((from, days.from, days.to));
        self.set(
            at,
            when.line,
            shift.after(when.span, when.line == 0),
            clock,
            moment,
        );
    }

    fn set(
        &mut self,
        at: usize,
        line: usize,
        span: Span,
        clock: Option<Clock>,
        moment: Option<(usize, i64, i64)>,
    ) {
        self.entries[at].when = Some(When {
            line,
            span,
            clock,
            moment,
        });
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
                .then_with(|| one.subject.cmp(&other.subject))
                .then_with(|| one.value.cmp(&other.value))
                .then_with(|| one.normalized.cmp(&other.normalized))
                .then_with(|| one.time.cmp(&other.time))
                .then_with(|| one.said_by.cmp(&other.said_by))
        }
        (What::Event(one), What::Event(other)) => (&one.gist, &one.place, &one.time, &one.who)
            .cmp(&(&other.gist, &other.place, &other.time, &other.who)),
        (What::Fact(_), What::Event(_)) => Ordering::Less,
        (What::Event(_), What::Fact(_)) => Ordering::Greater,
    }
}

fn said(fact: &Fact) -> String {
    let normalized = fact
        .normalized
        .as_ref()
        .filter(|text| !text.trim().is_empty());
    tidy(normalized.unwrap_or(&fact.value))
        .into_iter()
        .collect()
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
    format!(
        "{place}|{:?}|{}|{}",
        fact.attribute,
        fact.subject,
        said(fact)
    )
}

fn event_text(event: &Event) -> String {
    let place = event.at.as_ref().map(|place| place.paragraph.to_string());
    let time = event.time.text.as_deref().unwrap_or_default();
    let (place, scene) = (
        place.unwrap_or_default(),
        event.place.as_deref().unwrap_or_default(),
    );
    format!("{place}|{}|{scene}|{time}", event.gist)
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
