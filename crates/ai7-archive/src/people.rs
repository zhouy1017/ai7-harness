//! 认人：两批记录里哪个和哪个是同一个人的号。
//!
//! 只认两边都只有这一个对得上的：称呼有重合（全半角、简繁归成一种写法以后），身份、籍贯、出生没有说反。
//! 拿不准的不认。

use std::collections::BTreeSet;

use crate::{
    Fact,
    merge::{Identity, conflict, identifying},
    names::normal_name,
};

#[derive(Debug, Clone)]
pub(crate) struct Who {
    names: BTreeSet<String>,
    identity: Identity,
}

impl Who {
    pub(crate) fn new<'f>(names: &[String], facts: impl Iterator<Item = &'f Fact>) -> Self {
        Self {
            names: names.iter().map(|name| normal_name(name)).collect(),
            identity: facts.filter_map(identifying).collect(),
        }
    }

    /// 像不像同一个人：先比重合的称呼有几个，再比说得一样的身份有几项。
    fn score(&self, other: &Self) -> Option<(usize, usize)> {
        let names = self.names.intersection(&other.names).count();
        if names == 0 || conflict(&self.identity, &other.identity) {
            return None;
        }
        Some((names, self.identity.intersection(&other.identity).count()))
    }

    /// 在 `others` 里唯一最像的那个。并列就是说不清。
    pub(crate) fn best(&self, others: &[Self]) -> Option<usize> {
        let scores: Vec<(usize, (usize, usize))> = others
            .iter()
            .enumerate()
            .filter_map(|(at, one)| Some((at, self.score(one)?)))
            .collect();
        let top = scores.iter().map(|one| one.1).max()?;
        let mut best = scores.iter().filter(|one| one.1 == top);
        let found = best.next()?.0;
        best.next().is_none().then_some(found)
    }
}

/// `new` 里每一个沿用 `old` 里的哪一个：互相都是唯一最像的才沿用。
pub(crate) fn pair_up(old: &[Who], new: &[Who]) -> Vec<Option<usize>> {
    new.iter()
        .enumerate()
        .map(|(at, one)| one.best(old).filter(|&was| old[was].best(new) == Some(at)))
        .collect()
}
