//! 认人：两批记录里哪个和哪个是同一个人的号。
//!
//! 只认两边都只有这一个对得上的：称呼有重合（全半角、简繁归成一种写法以后），身份没有说反。拿不准的不认。
//!
//! - 代词和无姓称谓不是名字。只有同一章、两边都只剩称谓时才凭称谓认。
//! - 身份多是自由文字，同一章两次读法不同很常见。同一章里这个称呼只有一个人用的，只有出生、籍贯换算出的
//!   规范值说反了才算换了人；跨章的、这一章里有几个同名的，任何一项身份说反都算。

use std::collections::BTreeSet;

use crate::{
    Attribute, Fact,
    merge::{Identity, conflict, identifying},
    names::{NameKind, classify_all, normal_name},
};

#[derive(Debug, Clone)]
pub(crate) struct Who {
    /// 代词和无姓称谓以外的称呼。
    names: BTreeSet<String>,
    /// 无姓称谓。
    titles: BTreeSet<String>,
    /// 同一章里别人也用的称呼。
    crowded: BTreeSet<String>,
    identity: Identity,
    /// 其中换算得出规范值的出生和籍贯。
    fixed: Identity,
}

impl Who {
    pub(crate) fn new<'f>(names: &[String], facts: impl Iterator<Item = &'f Fact>) -> Self {
        let written: Vec<String> = names.iter().map(|name| normal_name(name)).collect();
        let kinds = classify_all(written.iter().map(String::as_str));
        let of = |wanted: fn(&NameKind) -> bool| {
            let found = kinds.iter().filter(move |one| wanted(one.1));
            found.map(|one| (*one.0).to_owned()).collect()
        };
        let mut identity = Identity::new();
        let mut fixed = Identity::new();
        for fact in facts {
            let Some(held) = identifying(fact) else {
                continue;
            };
            if fact.normalized.is_some()
                && matches!(fact.attribute, Attribute::Birth | Attribute::Origin)
            {
                fixed.insert(held.clone());
            }
            identity.insert(held);
        }
        Self {
            names: of(|kind| !matches!(kind, NameKind::Title | NameKind::Pronoun)),
            titles: of(|kind| *kind == NameKind::Title),
            crowded: BTreeSet::new(),
            identity,
            fixed,
        }
    }

    /// `chapter` 是同一章里的全部记录：记下各人和别人撞了哪些称呼。
    pub(crate) fn crowd<'w>(chapter: impl IntoIterator<Item = &'w mut Self>) {
        let mut all: Vec<&mut Self> = chapter.into_iter().collect();
        let mut seen = BTreeSet::new();
        let mut shared = BTreeSet::new();
        for one in &all {
            for name in one.names.iter().chain(&one.titles) {
                if !seen.insert(name.clone()) {
                    shared.insert(name.clone());
                }
            }
        }
        for one in &mut all {
            let mine = one.names.iter().chain(&one.titles);
            one.crowded = mine
                .filter(|name| shared.contains(*name))
                .cloned()
                .collect();
        }
    }

    /// 像不像同一个人：先比重合的称呼有几个，再比说得一样的身份有几项。
    fn score(&self, other: &Self, same_chapter: bool) -> Option<(usize, usize)> {
        let titles_only = same_chapter && self.names.is_empty() && other.names.is_empty();
        let (mine, theirs) = match titles_only {
            true => (&self.titles, &other.titles),
            false => (&self.names, &other.names),
        };
        let shared: Vec<&String> = mine.intersection(theirs).collect();
        let alone = same_chapter
            && shared
                .iter()
                .all(|&name| !self.crowded.contains(name) && !other.crowded.contains(name));
        let differs = match alone {
            true => conflict(&self.fixed, &other.fixed),
            false => conflict(&self.identity, &other.identity),
        };
        if shared.is_empty() || differs {
            return None;
        }
        Some((
            shared.len(),
            self.identity.intersection(&other.identity).count(),
        ))
    }

    /// 在 `others` 里唯一最像的那个。并列就是说不清。
    pub(crate) fn best(&self, others: &[Self], same_chapter: bool) -> Option<usize> {
        let scores: Vec<(usize, (usize, usize))> = others
            .iter()
            .enumerate()
            .filter_map(|(at, one)| Some((at, self.score(one, same_chapter)?)))
            .collect();
        let top = scores.iter().map(|one| one.1).max()?;
        let mut best = scores.iter().filter(|one| one.1 == top);
        let found = best.next()?.0;
        best.next().is_none().then_some(found)
    }
}

/// `new` 里每一个沿用 `old` 里的哪一个：互相都是唯一最像的才沿用。
pub(crate) fn pair_up(old: &[Who], new: &[Who], same_chapter: bool) -> Vec<Option<usize>> {
    new.iter()
        .enumerate()
        .map(|(at, one)| {
            let was = one.best(old, same_chapter)?;
            (old[was].best(new, same_chapter) == Some(at)).then_some(was)
        })
        .collect()
}
