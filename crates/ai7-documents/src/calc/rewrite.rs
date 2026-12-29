//! 局部重写：改了哪几项，要重写哪几节，其余一个字节不动。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ops::documents::{Block, DocumentBody, ScoreItem, ScoreSheet, Section},
    work::standard::SetBy,
};

/// 两份评分之间改了什么。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Changed {
    /// 分、档或依据的推翻与否变了的项。
    pub items: BTreeSet<String>,
    pub risks: BTreeSet<String>,
    /// 总分或总档。
    pub total: bool,
    pub conclusion: bool,
}

impl Changed {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty() && self.risks.is_empty() && !self.total && !self.conclusion
    }
}

fn state(item: &ScoreItem) -> impl PartialEq {
    let overruled: BTreeSet<u32> = item
        .evidence
        .iter()
        .filter(|one| one.overruled)
        .map(|one| one.number)
        .collect();
    (item.grade, item.computed, item.edited, overruled)
}

pub fn changed(old: &ScoreSheet, new: &ScoreSheet) -> Changed {
    let mut found = Changed {
        total: (old.total, old.grade) != (new.total, new.grade),
        conclusion: old.conclusion != new.conclusion,
        ..Changed::default()
    };
    for (from, to) in [(old, new), (new, old)] {
        for item in &from.items {
            let other = to.items.iter().find(|one| one.key == item.key);
            if other.map(state) != Some(state(item)) {
                found.items.insert(item.key.clone());
            }
        }
        for risk in &from.risks {
            let other = to.risks.iter().find(|one| one.key == risk.key);
            if other.map(|one| (one.level, one.reviewed)) != Some((risk.level, risk.reviewed)) {
                found.risks.insert(risk.key.clone());
            }
        }
    }
    found
}

/// 一节的话是照什么写的。
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Relies {
    pub items: BTreeSet<String>,
    pub risks: BTreeSet<String>,
    pub total: bool,
    pub conclusion: bool,
}

/// 要重写哪几节。编辑改定的不动；没有写明照什么写的，只要有改动就算受牵连。
pub fn affected(
    body: &DocumentBody,
    relies: &BTreeMap<String, Relies>,
    what: &Changed,
) -> BTreeSet<String> {
    let touched = |on: &Relies| {
        !on.items.is_disjoint(&what.items)
            || !on.risks.is_disjoint(&what.risks)
            || (on.total && what.total)
            || (on.conclusion && what.conclusion)
    };
    body.sections
        .iter()
        .filter(|section| !what.is_empty() && section.set_by != SetBy::Editor)
        .filter(|section| relies.get(&section.key).is_none_or(touched))
        .map(|section| section.key.clone())
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spliced {
    pub body: DocumentBody,
    pub rewritten: Vec<String>,
    /// 要重写、答复里没给（给了空的、或给了不止一次）的，还是旧的。
    pub missing: Vec<String>,
    /// 答复里多给的，没有用。
    pub ignored: Vec<String>,
}

/// 这一节有没有实际的字。
fn has_words(section: &Section) -> bool {
    let said = |one: &String| !one.trim().is_empty();
    section.blocks.iter().any(|block| match block {
        Block::Paragraph { text } | Block::Quote { text, .. } | Block::Item { text, .. } => {
            said(text)
        }
        Block::List { items } => items.iter().any(said),
        Block::Table { rows, .. } => rows.iter().flatten().any(said),
    })
}

/// 只把 `wanted` 里的节换成答复里的，其余原样。
pub fn splice(old: &DocumentBody, wanted: &BTreeSet<String>, reply: &[Section]) -> Spliced {
    let mut body = old.clone();
    let (mut rewritten, mut missing) = (Vec::new(), Vec::new());
    for key in wanted {
        let mut given = reply.iter().filter(|one| one.key == *key);
        let given = given
            .next()
            .filter(|one| given.next().is_none() && has_words(one));
        let place = body
            .sections
            .iter_mut()
            .find(|one| one.key == *key && one.set_by != SetBy::Editor);
        match (place, given) {
            (Some(place), Some(new)) => {
                let title = new.title.clone().filter(|one| !one.trim().is_empty());
                *place = Section {
                    set_by: SetBy::Ai7,
                    title: title.or_else(|| place.title.take()),
                    ..new.clone()
                };
                rewritten.push(key.clone());
            }
            _ => missing.push(key.clone()),
        }
    }
    let ignored: BTreeSet<&String> = reply
        .iter()
        .map(|one| &one.key)
        .filter(|key| !wanted.contains(*key))
        .collect();
    Spliced {
        body,
        rewritten,
        missing,
        ignored: ignored.into_iter().cloned().collect(),
    }
}

/// 只换 `wanted` 里那几项的评语，分和依据不动。第二样是没给新评语的项。
pub fn recomment(
    sheet: &ScoreSheet,
    wanted: &BTreeSet<String>,
    reply: &[(String, String)],
) -> (ScoreSheet, Vec<String>) {
    let mut next = sheet.clone();
    let mut missing = Vec::new();
    for key in wanted {
        let mut given = reply.iter().filter(|(one, _)| one == key);
        let given = given
            .next()
            .filter(|(_, comment)| given.next().is_none() && !comment.trim().is_empty());
        match (next.items.iter_mut().find(|one| one.key == *key), given) {
            (Some(item), Some((_, comment))) => item.comment.clone_from(comment),
            _ => missing.push(key.clone()),
        }
    }
    (next, missing)
}

/// 按改动更新时，模型对一条旧结论的回答。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Update {
    Keep,
    Revise,
    Withdraw,
    Insufficient,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Updated<T> {
    pub kept: Vec<T>,
    pub revised: Vec<T>,
    pub withdrawn: Vec<T>,
    /// 依据不足。
    pub insufficient: Vec<T>,
    /// 漏答的、答得前后不一的。不算维持。
    pub not_updated: Vec<T>,
}

/// 给每条旧结论归到一处，照旧结论的先后。答复里多出来的号不认。
pub fn updated<T: PartialEq + Clone>(old: &[T], answers: &[(T, Update)]) -> Updated<T> {
    let mut done = Updated {
        kept: Vec::new(),
        revised: Vec::new(),
        withdrawn: Vec::new(),
        insufficient: Vec::new(),
        not_updated: Vec::new(),
    };
    for id in old {
        let mut given = answers.iter().filter(|(one, _)| one == id).map(|one| one.1);
        let first = given.next();
        let list = match first.filter(|first| given.all(|other| other == *first)) {
            Some(Update::Keep) => &mut done.kept,
            Some(Update::Revise) => &mut done.revised,
            Some(Update::Withdraw) => &mut done.withdrawn,
            Some(Update::Insufficient) => &mut done.insufficient,
            None => &mut done.not_updated,
        };
        list.push(id.clone());
    }
    done
}
