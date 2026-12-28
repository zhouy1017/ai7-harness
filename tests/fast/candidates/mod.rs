//! 前后矛盾由程序先对账（T-436）。人、事、书全是自拟的。

mod book;
mod family;
mod keys;
mod merged;
mod pairs;
mod random;
mod relative;
mod rules;
mod said;
mod scale;

use std::collections::BTreeMap;

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::archive::{AgeBasis, Attribute, BookTime, Event, Fact, Layer, MentionKey, Place},
};
use ai7_reading::candidates::{
    Candidate, Chapter, Input, Item, Known, Proposal, Reason, Report, Rule, Tier, reconcile,
};

pub(crate) fn chapter_id(n: u32) -> ChapterId {
    format!("00000000-0000-0000-0000-{n:012}").parse().unwrap()
}

pub(crate) fn paragraph_id(n: u32) -> ParagraphId {
    format!("00000000-0000-0000-0001-{n:012}").parse().unwrap()
}

/// 每段都按这么多字算。
pub(crate) const PARAGRAPH_CHARS: usize = 100;

/// 一本书的事实表。每添一条就在那一章占一段新的。
#[derive(Default, Clone)]
pub(crate) struct Book {
    pub chapters: Vec<Chapter>,
    pub facts: Vec<Fact>,
    pub events: Vec<Event>,
    /// 谁在哪几章出现过。名字后面带“#二”的是同名的另一个人。
    pub people: BTreeMap<String, BTreeMap<u32, MentionKey>>,
    /// 每章出现过几个人。
    counts: BTreeMap<u32, u32>,
    pub since: Vec<(Item, Item)>,
    pub kin: Vec<(usize, MentionKey)>,
    pub proposals: Vec<Proposal>,
    pub known: Vec<Known>,
}

impl Book {
    pub fn who(&mut self, chapter: u32, name: &str) -> MentionKey {
        let places = self.people.entry(name.to_owned()).or_default();
        let count = self.counts.entry(chapter).or_default();
        *places.entry(chapter).or_insert_with(|| {
            *count += 1;
            MentionKey {
                chapter: chapter_id(chapter),
                number: *count,
            }
        })
    }

    pub fn paragraph(&mut self, chapter: u32) -> Place {
        while self.chapters.len() < chapter as usize {
            self.chapters.push(Chapter {
                id: chapter_id(self.chapters.len() as u32 + 1),
                paragraphs: Vec::new(),
            });
        }
        let paragraphs = &mut self.chapters[chapter as usize - 1].paragraphs;
        let paragraph = paragraph_id(chapter * 100_000 + paragraphs.len() as u32);
        paragraphs.push((paragraph, PARAGRAPH_CHARS));
        Place {
            chapter: chapter_id(chapter),
            paragraph,
            start: 10,
            end: 20,
            fingerprint: String::new(),
        }
    }

    /// 叙述里的一条事实。
    pub fn fact(
        &mut self,
        chapter: u32,
        name: &str,
        attribute: Attribute,
        value: &str,
        time: &str,
    ) -> Item {
        let mention = self.who(chapter, name);
        let at = self.paragraph(chapter);
        self.facts.push(Fact {
            mention,
            subject: name.split('#').next().unwrap().to_owned(),
            attribute,
            value: value.to_owned(),
            normalized: (!value.is_empty()).then(|| value.to_owned()),
            time: written(time),
            said_by: None,
            layer: Layer::Narration,
            age_basis: AgeBasis::Unknown,
            at: Some(at),
        });
        Item::Fact(self.facts.len() - 1)
    }

    /// 对白、回忆、梦里的一条事实。
    pub fn told(
        &mut self,
        layer: Layer,
        chapter: u32,
        name: &str,
        attribute: Attribute,
        value: &str,
        time: &str,
    ) -> Item {
        let item = self.fact(chapter, name, attribute, value, time);
        self.facts.last_mut().unwrap().layer = layer;
        item
    }

    pub fn event(
        &mut self,
        chapter: u32,
        gist: &str,
        who: &[&str],
        place: &str,
        time: &str,
    ) -> Item {
        let who = who.iter().map(|name| self.who(chapter, name)).collect();
        let at = self.paragraph(chapter);
        self.events.push(Event {
            gist: gist.to_owned(),
            who,
            place: (!place.is_empty()).then(|| place.to_owned()),
            time: written(time),
            at: Some(at),
        });
        Item::Event(self.events.len() - 1)
    }

    /// 同一处既提到间隔又交代了日子，分别记录，用“同一天”连接两个锚点。
    pub fn also_on(&mut self, item: Item, date: &str) -> Item {
        let place = self.place_of(item);
        let mut add = |time| {
            self.events.push(Event {
                gist: "同日".into(),
                who: vec![],
                place: None,
                time: written(time),
                at: Some(place.clone()),
            });
            Item::Event(self.events.len() - 1)
        };
        let day = add(date);
        let link = add("+0天");
        self.after(link, item);
        self.after(link, day);
        day
    }

    /// 改写某条记录的日期。
    pub fn dated(&mut self, item: Item, date: &str) {
        let time = match item {
            Item::Fact(at) => &mut self.facts[at].time,
            Item::Event(at) => &mut self.events[at].time,
            Item::Proposal(_) => panic!("模型提的没有时间"),
        };
        (time.from, time.to) = (Some(date.to_owned()), Some(date.to_owned()));
    }

    /// 每章补到这么多字，像一本真书那么长。
    pub fn fill(&mut self, chars: usize) {
        for at in 0..self.chapters.len() {
            while self.chapters[at].paragraphs.len() * PARAGRAPH_CHARS < chars {
                self.paragraph(at as u32 + 1);
            }
        }
    }

    /// `item` 的时间从 `from` 算起。
    pub fn after(&mut self, item: Item, from: Item) -> Item {
        self.since.push((item, from));
        item
    }

    /// `name` 是 `other` 的什么人。
    pub fn kin(&mut self, chapter: u32, name: &str, other: &str, value: &str) -> Item {
        let item = self.fact(
            chapter,
            name,
            Attribute::Kinship,
            &format!("{value}|{other}"),
            "",
        );
        let mention = self.who(chapter, other);
        self.kin.push((self.facts.len() - 1, mention));
        item
    }

    pub fn place_of(&self, item: Item) -> Place {
        let place = match item {
            Item::Fact(at) => &self.facts[at].at,
            Item::Event(at) => &self.events[at].at,
            Item::Proposal(_) => panic!("模型提的没有一处位置"),
        };
        place.clone().unwrap()
    }

    pub fn propose(&mut self, rule: Rule, ends: &[Item], reason: &str) {
        let ends = ends.iter().map(|end| self.place_of(*end)).collect();
        self.proposals.push(Proposal {
            rule,
            ends,
            reason: reason.to_owned(),
        });
    }

    pub fn run(&self) -> Report {
        let people: Vec<Vec<MentionKey>> = self
            .people
            .values()
            .map(|one| one.values().copied().collect())
            .collect();
        reconcile(&Input {
            chapters: &self.chapters,
            facts: &self.facts,
            events: &self.events,
            people: &people,
            since: &self.since,
            kin: &self.kin,
            proposals: &self.proposals,
            known: &self.known,
        })
    }
}

pub(crate) fn written(text: &str) -> BookTime {
    let (from, to) = text.split_once("..").unwrap_or((text, text));
    BookTime {
        text: (!text.is_empty()).then(|| text.to_owned()),
        from: (!from.is_empty()).then(|| from.into()),
        to: (!to.is_empty()).then(|| to.into()),
    }
}

/// 存起来，下回重算时传回去。
pub(crate) fn kept(report: &Report) -> Vec<Known> {
    let known = |one: &Candidate| Known {
        settled: true,
        key: one.key.clone(),
        ends: one.ends.clone(),
    };
    report.candidates.iter().map(known).collect()
}

/// 每条候选：规则、档、挂出来的、对照的。
pub(crate) fn shape(report: &Report) -> Vec<(Rule, Tier, Vec<Item>, Vec<Item>)> {
    let one = |one: &Candidate| (one.rule, one.tier, one.items.clone(), one.against.clone());
    report.candidates.iter().map(one).collect()
}

pub(crate) fn unchecked(report: &Report, rule: Rule, reason: Reason) -> Vec<Item> {
    let same = report
        .unchecked
        .iter()
        .find(|one| (one.rule, one.reason) == (rule, reason));
    same.map(|one| one.items.clone()).unwrap_or_default()
}

/// 小小的伪随机数，种子一样结果就一样。
pub(crate) struct Dice(u64);

impl Dice {
    pub fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1)
    }

    pub fn below(&mut self, count: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0.wrapping_mul(0x2545_f491_4f6c_dd1d) >> 33) as usize % count
    }

    /// 从 `from` 到 `to`，两头都算。
    pub fn between(&mut self, from: i64, to: i64) -> i64 {
        from + self.below((to - from + 1) as usize) as i64
    }

    pub fn pick<'a, T>(&mut self, all: &'a [T]) -> &'a T {
        &all[self.below(all.len())]
    }

    pub fn shuffle<T>(&mut self, all: &mut [T]) {
        for at in (1..all.len()).rev() {
            all.swap(at, self.below(at + 1));
        }
    }
}
