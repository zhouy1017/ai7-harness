//! 认人：两批记录里哪个和哪个是同一个人的号。
//!
//! 只认两边都只有这一个对得上的：称呼有重合（全半角、简繁归成一种写法以后），身份没有说反。拿不准的不认。
//!
//! - 带姓称谓只在同章辅助认人。代词、无姓称谓和整个是一个现成词的叫法（“老头”“女人”）不是名字。只有同一章、两边都只剩这些时才凭
//!   它们认。
//! - 两边各有姓加名的称呼、没有一个相同的，不认。
//! - 身份和出生、籍贯多是自由文字，同一章两次读法不同很常见，作者也会改。同一章里有一个称呼两边都只有一个人
//!   用的，直接认，不比身份；跨章的、只有撞名的称呼对得上的，任何一项身份说反都算两个人。
//! - 同一章里别人都配完、两边各剩一个同名的，认。

use std::collections::BTreeSet;

use crate::{
    Fact,
    merge::{Identity, conflict, identifying},
    names::{NameKind, classify_all, is_ranked_surname, normal_name, worded},
};

#[derive(Debug, Clone)]
pub(crate) struct Who {
    /// 当名字用的称呼。
    names: BTreeSet<String>,
    /// 带姓称谓可在同章区分同名者，不能跨章继承旧号。
    local: BTreeSet<String>,
    /// 无姓称谓和现成的词。
    titles: BTreeSet<String>,
    /// `names` 里姓加名的。
    full: BTreeSet<String>,
    /// 同一章里别人也用的称呼。
    crowded: BTreeSet<String>,
    identity: Identity,
}

impl Who {
    pub(crate) fn new<'f>(names: &[String], facts: impl Iterator<Item = &'f Fact>) -> Self {
        let written: Vec<String> = names.iter().map(|name| normal_name(name)).collect();
        let kinds = classify_all(written.iter().map(String::as_str));
        let (mut names, mut titles, mut full) = (BTreeSet::new(), BTreeSet::new(), BTreeSet::new());
        let mut local = BTreeSet::new();
        for (&name, &kind) in &kinds {
            let held = match kind {
                NameKind::Pronoun => continue,
                NameKind::Title => &mut titles,
                _ if matches!(kind, NameKind::Titled { .. }) || is_ranked_surname(name) => {
                    local.insert(name.to_owned());
                    &mut names
                }
                NameKind::Other if worded(name) => &mut titles,
                NameKind::Full { .. } => {
                    full.insert(name.to_owned());
                    &mut names
                }
                _ => &mut names,
            };
            held.insert(name.to_owned());
        }
        Self {
            names,
            local,
            titles,
            full,
            crowded: BTreeSet::new(),
            identity: facts.filter_map(identifying).collect(),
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

    /// 两边都对得上的称呼。全名对不上的是两个人。
    fn shared<'a>(&'a self, other: &'a Self, same_chapter: bool) -> Vec<&'a String> {
        let apart =
            !self.full.is_empty() && !other.full.is_empty() && self.full.is_disjoint(&other.full);
        let titles_only = same_chapter && self.names.is_empty() && other.names.is_empty();
        let (mine, theirs) = match titles_only {
            true => (&self.titles, &other.titles),
            false => (&self.names, &other.names),
        };
        match apart {
            true => Vec::new(),
            false => mine
                .intersection(theirs)
                .filter(|name| {
                    same_chapter || !self.local.contains(*name) && !other.local.contains(*name)
                })
                .collect(),
        }
    }

    /// 像不像同一个人：先比重合的称呼有几个，再比说得一样的身份有几项。
    fn score(&self, other: &Self, same_chapter: bool) -> Option<(usize, usize)> {
        let shared = self.shared(other, same_chapter);
        let alone = same_chapter
            && shared
                .iter()
                .any(|&name| !self.crowded.contains(name) && !other.crowded.contains(name));
        if shared.is_empty() || !alone && conflict(&self.identity, &other.identity) {
            return None;
        }
        Some((
            shared.len(),
            self.identity.intersection(&other.identity).count(),
        ))
    }

    /// 在 `others` 里唯一最像的那个。并列就是说不清，除非并列的按 `one_person` 本来就是一个人，那就取最后
    /// 的那个。
    fn pick(
        &self,
        others: &[Self],
        same_chapter: bool,
        one_person: impl Fn(usize, usize) -> bool,
    ) -> Option<usize> {
        let scores: Vec<(usize, (usize, usize))> = others
            .iter()
            .enumerate()
            .filter_map(|(at, one)| Some((at, self.score(one, same_chapter)?)))
            .collect();
        let top = scores.iter().map(|one| one.1).max()?;
        let best: Vec<usize> = scores
            .iter()
            .filter(|one| one.1 == top)
            .map(|one| one.0)
            .collect();
        let (&last, rest) = best.split_last()?;
        rest.iter()
            .all(|&one| one_person(one, last))
            .then_some(last)
    }

    /// 在 `others` 里唯一最像的那个。
    pub(crate) fn best(&self, others: &[Self], same_chapter: bool) -> Option<usize> {
        self.pick(others, same_chapter, |_, _| false)
    }
}

/// `new` 里每一个沿用 `old` 里的哪一个：互相都是唯一最像的才沿用。`one_person` 说 `old` 里哪两个本来就是
/// 一个人。
pub(crate) fn pair_up(
    old: &[Who],
    new: &[Who],
    same_chapter: bool,
    one_person: impl Fn(usize, usize) -> bool,
) -> Vec<Option<usize>> {
    let mut found: Vec<Option<usize>> = new
        .iter()
        .enumerate()
        .map(|(at, one)| {
            let was = one.pick(old, same_chapter, &one_person)?;
            (old[was].best(new, same_chapter) == Some(at)).then_some(was)
        })
        .collect();
    // 同一章里别人都配完、两边各剩一个的，身份换了写法也认。
    let used: BTreeSet<usize> = found.iter().flatten().copied().collect();
    let mut left_old = (0..old.len()).filter(|at| !used.contains(at));
    let mut left_new = (0..new.len()).filter(|&at| found[at].is_none());
    if let (true, Some(was), None, Some(at), None) = (
        same_chapter,
        left_old.next(),
        left_old.next(),
        left_new.next(),
        left_new.next(),
    ) && !old[was].shared(&new[at], true).is_empty()
    {
        found[at] = Some(was);
    }
    found
}
