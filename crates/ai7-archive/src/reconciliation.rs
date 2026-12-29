//! 把同一份现稿的章条目和归并结果交给对账。序号指下面两张扁平表，从 0 数。
use crate::{
    AgeBasis, Attribute, BookTime, Entry, EntryKind, Layer, MentionKey, Place, Table,
    normalize::location,
};
use ai7_protocol::work::{
    archive as wire,
    norm::{Moment, Norm, Said},
};
use std::collections::HashMap;

/// 调用方按同名分支换成 candidates::Item，档案不反向依赖读稿包。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reference {
    Fact(usize),
    Event(usize),
}

#[derive(Default)]
pub struct Reconciliation {
    pub facts: Vec<wire::Fact>,
    pub events: Vec<wire::Event>,
    pub people: Vec<Vec<wire::MentionKey>>,
    pub since: Vec<(Reference, Reference)>,
    pub kin: Vec<(usize, wire::MentionKey)>,
}

impl Attribute {
    pub(crate) fn protocol(self) -> wire::Attribute {
        match self {
            Self::Age => wire::Attribute::Age,
            Self::Birth => wire::Attribute::Birth,
            Self::Role => wire::Attribute::Role,
            Self::Kinship => wire::Attribute::Kinship,
            Self::Address => wire::Attribute::Address,
            Self::Whereabouts => wire::Attribute::Whereabouts,
            Self::Alive => wire::Attribute::Alive,
            Self::Health => wire::Attribute::Health,
            Self::Possession => wire::Attribute::Possession,
            Self::Appearance => wire::Attribute::Appearance,
            Self::Origin => wire::Attribute::Origin,
            Self::Knowledge => wire::Attribute::Knowledge,
            Self::Other => wire::Attribute::Other,
        }
    }
}

fn mention(key: MentionKey) -> wire::MentionKey {
    wire::MentionKey {
        chapter: key.chapter,
        number: key.number,
    }
}
fn place(p: &Place) -> wire::Place {
    wire::Place {
        chapter: p.chapter,
        paragraph: p.paragraph,
        start: p.start,
        end: p.end,
        fingerprint: p.fingerprint.clone(),
    }
}
fn time(t: &BookTime) -> wire::BookTime {
    wire::BookTime {
        text: t.text.clone(),
        from: t.from.clone(),
        to: t.to.clone(),
    }
}
fn anchor(t: &BookTime) -> Option<String> {
    let get = |s: &str| match Moment::parse(s)? {
        Moment::Since { anchor, .. } => anchor,
        Moment::On(_) => None,
    };
    let start = get(t.from.as_deref()?)?;
    (start == get(t.to.as_deref()?)?).then_some(start)
}

/// `entries` 按现稿先后给，人物表和条目来自同一次读。不同章的同名不用于猜亲属。
pub fn reconciliation(entries: &[Entry], table: &Table) -> Reconciliation {
    let mut result = Reconciliation::default();
    let mut mentions = HashMap::new();
    for entry in entries.iter().filter(|e| e.kind == EntryKind::Chapter) {
        let Some(chapter) = entry.chapter else {
            continue;
        };
        let mut names = HashMap::new();
        for p in &entry.people {
            let key = wire::MentionKey {
                chapter,
                number: p.number,
            };
            mentions.insert((chapter, p.person.as_str()), key);
            for name in &p.names {
                let found = names.entry(name.as_str()).or_insert(Some(key));
                if *found != Some(key) {
                    *found = None;
                }
            }
        }
        let mut positions = HashMap::new();
        let mut pending = Vec::new();
        let mut record = |kind, reference, at: Option<&Place>, t: &BookTime| {
            if let Some(at) = at {
                positions
                    .entry(location(kind, at))
                    .and_modify(|found| *found = None)
                    .or_insert(Some(reference));
            }
            if let Some(key) = anchor(t) {
                pending.push((reference, key));
            }
        };
        for (_, f) in &entry.facts {
            let index = result.facts.len();
            record('f', Reference::Fact(index), f.at.as_ref(), &f.time);
            let attribute = f.attribute.protocol();
            if attribute == wire::Attribute::Kinship
                && let Some(Norm {
                    said: Said::Kin(_, other),
                    ..
                }) = f
                    .normalized
                    .as_deref()
                    .and_then(|v| Norm::parse(attribute, v))
                && let Some(&Some(key)) = names.get(other.as_str())
                && key != mention(f.mention)
            {
                result.kin.push((index, key));
            }
            result.facts.push(wire::Fact {
                mention: mention(f.mention),
                subject: f.subject.clone(),
                attribute,
                value: f.value.clone(),
                normalized: f.normalized.clone(),
                time: time(&f.time),
                said_by: f.said_by.clone(),
                layer: match f.layer {
                    Layer::Narration => wire::Layer::Narration,
                    Layer::Dialogue => wire::Layer::Dialogue,
                    Layer::Memory => wire::Layer::Memory,
                    Layer::Dream => wire::Layer::Dream,
                    Layer::Unknown => wire::Layer::Unknown,
                },
                age_basis: match f.age_basis {
                    AgeBasis::Full => wire::AgeBasis::Full,
                    AgeBasis::Nominal => wire::AgeBasis::Nominal,
                    AgeBasis::Unknown => wire::AgeBasis::Unknown,
                },
                at: f.at.as_ref().map(place),
            });
        }
        for (_, e) in &entry.events {
            record(
                'e',
                Reference::Event(result.events.len()),
                e.at.as_ref(),
                &e.time,
            );
            result.events.push(wire::Event {
                gist: e.gist.clone(),
                who: e.who.iter().copied().map(mention).collect(),
                place: e.place.clone(),
                time: time(&e.time),
                at: e.at.as_ref().map(place),
            });
        }
        for (source, key) in pending {
            if let Some(&Some(target)) = positions.get(&key)
                && source != target
            {
                result.since.push((source, target));
            }
        }
    }
    for person in &table.people {
        let group: Vec<_> = person
            .records
            .iter()
            .filter_map(|r| mentions.get(&(r.chapter, r.id.as_str())).copied())
            .collect();
        if !group.is_empty() {
            result.people.push(group);
        }
    }
    result
}
