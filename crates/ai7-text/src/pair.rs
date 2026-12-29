//! 新旧两稿的段落配对。规则写在包文档里。

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    hash::Hash,
    mem,
    ops::Range,
};

use crate::{
    PositionError, QuoteMatch, TextRange,
    align::{Alignment, Group, Ties, Unclear, align},
    carry,
    diff::doubtful_edits,
    find_quote,
    like::Item,
    moved::{self, Search},
    quick::QuickMap,
    swapped,
    tuning::{
        COINCIDENCE_CHARS, LOOSE_ANCHOR_CHARS, MAX_LOOKUPS_PER_CHAR, NARROW_LOOKUPS_PER_CHAR,
        SPARE_WORK, UNIQUE_QUOTE_CHARS,
    },
    utf16_len,
};

/// 一组段落的去向。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum LinkKind {
    /// 一段对一段，逐字相同。
    Same,
    /// 一段对一段，改过。
    Edited,
    /// 一段拆成了几段。
    Split,
    /// 几段并成了一段。
    Merged,
    /// 待重定位：这些旧段和这些新段之间有对应，但分不清谁是谁。
    Unclear,
    /// 旧稿有、新稿没有。
    Removed,
    /// 新稿才有。
    Added,
}

/// 一组段落的去向。段落用它在各自那一稿里的序号（从 0 数）表示，按先后排列。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub kind: LinkKind,
    pub old: Vec<usize>,
    pub new: Vec<usize>,
    /// 和其余段落的先后关系变了。只对配上的有意义。
    pub moved: bool,
}

/// 两稿的配对结果。每一个旧段、每一个新段都恰好出现在一组里。
#[derive(Debug, Clone)]
pub struct Pairing<'a> {
    old: Vec<&'a str>,
    new: Vec<&'a str>,
    links: Vec<Link>,
    /// 旧段在 `links` 里的位置。
    place: Vec<usize>,
    flow: Option<crate::reflow::Flow>,
    confirmed: Vec<bool>,
}

impl Pairing<'_> {
    /// 先按旧段的先后，再是新增的段。
    pub fn links(&self) -> &[Link] {
        &self.links
    }

    /// 旧段的段号该给哪个新段用。没有新段沿用它时返回 `None`：旧段删了、待重定位，或者并进了别的号。
    ///
    /// 序号超出旧稿时也返回 `None`。
    pub fn heir(&self, old: usize) -> Option<usize> {
        let link = &self.links[*self.place.get(old)?];
        let paired = !matches!(link.kind, LinkKind::Unclear | LinkKind::Removed);
        (paired && link.old[0] == old).then(|| link.new[0])
    }

    /// 按编辑选定的去向重新配对。每项的旧段和新段必须是同一待核组里的连续段。
    /// 新侧留空表示明确选了“原段已删”。多项一起交回时，只要一项失效，整批不生效。
    /// 调用方负责把编辑看到的候选绑定到本次返稿和本轮配对。
    pub fn confirm(&self, choices: &[(&[usize], &[usize])]) -> Option<Self> {
        if choices.is_empty() {
            return None;
        }
        let mut used_old = vec![false; self.old.len()];
        let mut used_new = vec![false; self.new.len()];
        let mut touched = vec![false; self.links.len()];
        let mut links = Vec::with_capacity(self.links.len());
        for &(left, right) in choices {
            let at = *self.place.get(*left.first()?)?;
            let group = &self.links[at];
            if group.kind != LinkKind::Unclear || (left.len() != 1 && right.len() != 1) {
                return None;
            }
            for (chosen, pool, taken) in [
                (left, &group.old, &mut used_old),
                (right, &group.new, &mut used_new),
            ] {
                if !chosen.windows(2).all(|w| w[0].checked_add(1) == Some(w[1])) {
                    return None;
                }
                for &i in chosen {
                    if pool.binary_search(&i).is_err() || mem::replace(&mut taken[i], true) {
                        return None;
                    }
                }
            }
            touched[at] = true;
            let kind = match (left.len(), right.len()) {
                (_, 0) => LinkKind::Removed,
                (1, 1) if self.old[left[0]] == self.new[right[0]] => LinkKind::Same,
                (1, 1) => LinkKind::Edited,
                (1, _) => LinkKind::Split,
                _ => LinkKind::Merged,
            };
            links.push(Link {
                kind,
                old: left.to_vec(),
                new: right.to_vec(),
                moved: false,
            });
        }
        let counts = std::cell::OnceCell::new();
        for (at, group) in self.links.iter().enumerate() {
            if !touched[at] {
                links.push(group.clone());
                continue;
            }
            let remaining = |all: &[usize], used: &[bool]| {
                all.iter()
                    .copied()
                    .filter(|&i| !used[i])
                    .collect::<Vec<_>>()
            };
            let old = remaining(&group.old, &used_old);
            if old.is_empty() {
                continue;
            }
            let new = remaining(&group.new, &used_new);
            // 还没确认的旧段即使眼下没有去向，也不能替编辑说它删了。
            if let Some(proved) = self.independent(&counts, &old, &new) {
                links.extend(proved);
            } else {
                links.push(Link {
                    kind: LinkKind::Unclear,
                    old,
                    new,
                    moved: false,
                });
            }
        }
        let mut next = finish(&self.old, &self.new, links);
        next.flow = self.flow.clone();
        for (used, previous) in used_old.iter_mut().zip(&self.confirmed) {
            *used |= previous;
        }
        next.confirmed = used_old;
        next.order();
        Some(next)
    }

    fn order(&mut self) {
        let matched = self
            .links
            .iter_mut()
            .filter(|l| {
                !matches!(
                    l.kind,
                    LinkKind::Added | LinkKind::Removed | LinkKind::Unclear
                )
            })
            .collect::<Vec<_>>();
        let starts = matched.iter().map(|l| l.new[0]).collect::<Vec<_>>();
        for (link, steady) in matched.into_iter().zip(longest_rise(&starts)) {
            link.moved = !steady;
        }
    }

    /// 这一段的去向是否已经另行核准（包括明确选了删除）。
    pub fn confirmed(&self, old: usize) -> bool {
        self.confirmed.get(old) == Some(&true)
    }

    /// 用章表发现跨章孤立同文时，可以撤下自动归属，不能用它改配别处。
    /// 编辑已经选过的段和没有失去相邻正文的整块挪动都不在此列。
    pub fn question_isolated(&self, numbers: &[usize]) -> Option<Self> {
        let mut result = self.clone();
        for &i in numbers {
            let &at = self.place.get(i)?;
            let l = &mut result.links[at];
            if l.kind != LinkKind::Same || self.confirmed(i) || i == 0 || i + 1 == self.old.len() {
                return None;
            }
            let beside = |n: usize| {
                let other = &self.links[self.place[n]];
                (other.kind == LinkKind::Same && !other.moved).then(|| other.new[0])
            };
            if beside(i - 1)? + 1 != beside(i + 1)? {
                return None;
            }
            l.kind = LinkKind::Unclear;
            l.moved = false;
        }
        result.order();
        Some(result)
    }

    /// 余段要全稿双向唯一，再重做配对。组外副本、只差标点的重文也算竞争。
    fn independent(
        &self,
        counts: &std::cell::OnceCell<HashMap<Vec<char>, [usize; 2]>>,
        old: &[usize],
        new: &[usize],
    ) -> Option<Vec<Link>> {
        if old.len() != new.len() {
            return None;
        }
        // 整批至多重扫一次。只数旧稿中原本待核的文字。
        let single = counts.get_or_init(|| {
            let mut count = HashMap::new();
            for group in self.links.iter().filter(|l| l.kind == LinkKind::Unclear) {
                for &i in &group.old {
                    count.insert(Item::new(self.old[i]).key().to_vec(), [0, 0]);
                }
            }
            for (side, book) in [&self.old, &self.new].into_iter().enumerate() {
                for text in book {
                    if let Some(n) = count.get_mut(Item::new(text).key()) {
                        n[side] += 1;
                    }
                }
            }
            count
        });
        if old
            .iter()
            .any(|&i| single.get(Item::new(self.old[i]).key()) != Some(&[1, 1]))
        {
            return None;
        }
        let a: Vec<_> = old.iter().map(|&i| self.old[i]).collect();
        let b: Vec<_> = new.iter().map(|&i| self.new[i]).collect();
        if a.iter().any(|s| Item::new(s).words() < COINCIDENCE_CHARS) {
            return None;
        }
        pair(&a, &b)
            .links()
            .iter()
            .map(|l| {
                (l.kind == LinkKind::Same).then(|| Link {
                    kind: LinkKind::Same,
                    old: vec![old[l.old[0]]],
                    new: vec![new[l.new[0]]],
                    moved: false,
                })
            })
            .collect()
    }

    /// 旧段里的一个位置，在新稿里是哪一段的哪里。
    ///
    /// 只有所指文字原样还在、而且说得清是哪一处时才给出新位置；其余返回 `Ok(None)`，也就是待重定位。
    /// 位置本身不合法（或者没有这一段）时报错。
    pub fn locate(
        &self,
        old: usize,
        range: TextRange,
    ) -> Result<Option<(usize, TextRange)>, PositionError> {
        let text = self.old.get(old).ok_or(PositionError::OutOfBounds)?;
        let link = &self.links[self.place[old]];
        if !self.confirmed(old)
            && let Some(flow) = &self.flow
            && matches!(link.kind, LinkKind::Merged | LinkKind::Split)
        {
            return flow.locate(old, range, &link.new);
        }
        let range = range.expand(text)?;
        match link.kind {
            LinkKind::Same => return Ok(Some((link.new[0], range))),
            LinkKind::Edited | LinkKind::Split | LinkKind::Merged => {}
            LinkKind::Unclear | LinkKind::Removed | LinkKind::Added => return Ok(None),
        }
        let join = |all: &[&str], numbers: &[usize]| -> String {
            numbers.iter().map(|&number| all[number]).collect()
        };
        let (before, after) = (join(&self.old, &link.old), join(&self.new, &link.new));
        let ahead: u32 = link
            .old
            .iter()
            .take_while(|&&number| number != old)
            .map(|&number| utf16_len(self.old[number]))
            .sum();
        let whole = TextRange::new(range.start + ahead, range.end + ahead);
        let found = carry(&doubtful_edits(&before, &after), whole)
            .or_else(|| only_copy(range.slice(text).ok()?, &before, &after));
        let Some(found) = found else {
            return Ok(None);
        };
        let mut start = 0;
        for &number in &link.new {
            let end = start + utf16_len(self.new[number]);
            if start <= found.start && found.end <= end {
                let range = TextRange::new(found.start - start, found.end - start);
                return Ok(Some((number, range)));
            }
            start = end;
        }
        // 跨了两段。
        Ok(None)
    }
}

/// 新旧两边都只出现一次的原文，附近怎么改都还是它。
fn only_copy(quote: &str, before: &str, after: &str) -> Option<TextRange> {
    if Item::new(quote).words() < UNIQUE_QUOTE_CHARS {
        return None;
    }
    match (find_quote(before, quote), find_quote(after, quote)) {
        (QuoteMatch::Once(_), QuoteMatch::Once(found)) => Some(found),
        _ => None,
    }
}

/// 给没有段号的新稿（返稿、重新导入）和旧稿配对。相同的输入永远得到相同的结果。
pub fn pair<'a>(old: &[&'a str], new: &[&'a str]) -> Pairing<'a> {
    pair_within(old, new, SPARE_WORK)
}

/// `spare` 是比较次数的余量，见 [`SPARE_WORK`]。测试里给得少，段数不多也能看出封没封住。
fn pair_within<'a>(old: &[&'a str], new: &[&'a str], mut spare: usize) -> Pairing<'a> {
    if let Some(mut links) = crate::reflow::exact(old, new) {
        pair_blanks(old, new, &mut links);
        let mut combined = finish(old, new, links);
        combined.flow = Some(crate::reflow::Flow::new(old, new));
        return combined;
    }
    let (olds, news) = (Side::new(old), Side::new(new));
    let mut ties = Ties::new(olds.items.len(), news.items.len());
    let mut anchors = anchors(&olds, &news, &mut ties);
    anchors.extend(
        loose_anchors(&olds, &news, &anchors)
            .into_iter()
            .filter(|&(i, j)| !ties.has_old(i) && !ties.has_new(j)),
    );
    let runs = crate::runs::add(&olds.items, &news.items, &mut anchors, &mut ties);
    let Alignment {
        mut groups,
        unclear,
        mut narrowed,
    } = fill(&olds, &news, &anchors, None, &mut spare);
    groups.extend(anchors.into_iter().map(one_to_one));
    let (mut groups, mut unclear) = settle(&olds, &news, groups, unclear);
    recheck(&olds, &news, &mut groups, &mut unclear, &narrowed, &runs);
    if find_moved(
        &olds,
        &news,
        &mut groups,
        &mut unclear,
        &mut narrowed,
        &mut spare,
    ) {
        // 又配上了一些，再核一遍。
        recheck(&olds, &news, &mut groups, &mut unclear, &narrowed, &runs);
    }

    for (old, new) in unclear {
        ties.tie(old, new);
    }
    tie_whereabouts(&olds, &news, &groups, &narrowed, &mut ties);
    tie_leftover_copies(&olds, &news, &groups, &mut ties);
    crate::evidence::check(&olds.items, &news.items, &mut groups, &mut ties);
    crate::reflow::crossings(&olds.items, &news.items, &groups, &runs, &mut ties);
    crate::copies::check(&olds.items, &news.items, &groups, &mut ties);
    let (groups, unclear) = ties.settle(groups);
    let (mut groups, unclear) = crate::replicas::review(&olds.items, &news.items, groups, unclear);
    groups.sort_by_key(|group| group.old.start);
    let starts: Vec<_> = groups.iter().map(|group| group.new.start).collect();
    let steady = longest_rise(&starts);

    let mut links: Vec<Link> = Vec::new();
    for (group, steady) in groups.iter().zip(&steady) {
        let old_numbers = olds.numbers[group.old.clone()].to_vec();
        let new_numbers = news.numbers[group.new.clone()].to_vec();
        let kind = match (old_numbers.len(), new_numbers.len()) {
            (1, 1) if old[old_numbers[0]] == new[new_numbers[0]] => LinkKind::Same,
            (1, 1) => LinkKind::Edited,
            (1, _) => LinkKind::Split,
            _ => LinkKind::Merged,
        };
        links.push(Link {
            kind,
            old: old_numbers,
            new: new_numbers,
            moved: !steady,
        });
    }
    pair_blanks(old, new, &mut links);
    for (old, new) in unclear {
        links.push(Link {
            kind: LinkKind::Unclear,
            old: old.iter().map(|&at| olds.numbers[at]).collect(),
            new: new.iter().map(|&at| news.numbers[at]).collect(),
            moved: false,
        });
    }
    finish(old, new, links)
}

/// 一稿里有内容的段。空段不参加比较，最后按先后补上。
struct Side<'a> {
    items: Vec<Item<'a>>,
    /// 每一项在原稿里的序号。
    numbers: Vec<usize>,
}

impl<'a> Side<'a> {
    fn new(texts: &[&'a str]) -> Self {
        let filled = texts.iter().enumerate().filter(|(_, text)| !blank(text));
        let (numbers, items) = filled.map(|(at, text)| (at, Item::new(text))).unzip();
        Self { items, numbers }
    }

    /// 只出现一次的文字在第几项；出现多次的是 `None`。`label` 说明拿什么当文字比。
    fn unique<'s, K: Hash + Eq>(
        &'s self,
        label: impl Fn(&'s Item<'a>) -> K,
    ) -> HashMap<K, Option<usize>> {
        let mut found = HashMap::new();
        for (at, item) in self.items.iter().enumerate() {
            found
                .entry(label(item))
                .and_modify(|place| *place = None)
                .or_insert(Some(at));
        }
        found
    }
}

fn blank(text: &str) -> bool {
    text.trim().is_empty()
}

/// 第一步：两稿里都只出现一次的相同文字。单独挪了位置的短段可能是碰巧相同，不算。
fn anchors(old: &Side, new: &Side, ties: &mut Ties) -> Vec<(usize, usize)> {
    let (in_old, in_new) = (old.unique(|item| item.text), new.unique(|item| item.text));
    let mut found = vec![None; old.items.len()];
    for (at, item) in old.items.iter().enumerate() {
        if in_old.get(item.text) == Some(&Some(at)) {
            found[at] = in_new.get(item.text).copied().flatten();
        }
    }
    // 先排除有原地改字解释的同文，避免它抢走相邻的短标题在顺序里的位置。
    crate::evidence::alternatives(&old.items, &new.items, &found, ties);
    for (i, p) in found.iter_mut().enumerate() {
        if ties.has_old(i) {
            *p = None
        }
    }
    let all: Vec<_> = (0..found.len())
        .filter_map(|at| Some((at, found[at]?)))
        .collect();
    let steady = longest_rise(&all.iter().map(|&(_, new)| new).collect::<Vec<_>>());
    let together = |at: usize, new: usize| {
        let before = at > 0 && new > 0 && found[at - 1] == Some(new - 1);
        before || found.get(at + 1).copied().flatten() == Some(new + 1)
    };
    all.iter()
        .zip(steady)
        .filter(|&(&(at, new), steady)| {
            steady || old.items[at].words() >= COINCIDENCE_CHARS || together(at, new)
        })
        .map(|(&found, _)| found)
        .collect()
}

/// 第二步：没配上的段只留文字和数字再配一次，整本去缩进、换引号靠它。
///
/// 在两稿的全部段落里都要只有这一处，不只是在剩下的段里：同样的字还有别处的，交给后面按先后分。
fn loose_anchors(old: &Side, new: &Side, anchors: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let (in_old, in_new) = (old.unique(Item::key), new.unique(Item::key));
    let mut left_old = vec![true; old.items.len()];
    let mut left_new = vec![true; new.items.len()];
    for &(old, new) in anchors {
        left_old[old] = false;
        left_new[new] = false;
    }
    let match_of = |(at, item): (usize, &Item)| {
        if !left_old[at] || item.words() < LOOSE_ANCHOR_CHARS || in_old[item.key()] != Some(at) {
            return None;
        }
        let other = (*in_new.get(item.key())?)?;
        left_new[other].then_some((at, other))
    };
    old.items.iter().enumerate().filter_map(match_of).collect()
}

fn one_to_one((old, new): (usize, usize)) -> Group {
    Group {
        old: old..old + 1,
        new: new..new + 1,
    }
}

/// 碰到分不清的段的配法作废，归进分不清的里面。
fn settle(
    old: &Side,
    new: &Side,
    groups: Vec<Group>,
    unclear: Vec<Unclear>,
) -> (Vec<Group>, Vec<Unclear>) {
    let mut ties = Ties::new(old.items.len(), new.items.len());
    for (old, new) in unclear {
        ties.tie(old, new);
    }
    ties.settle(groups)
}

/// 长得像的几段换了位置的，换过来；说不清的归进分不清的里面。
fn recheck(
    old: &Side,
    new: &Side,
    groups: &mut Vec<Group>,
    unclear: &mut Vec<Unclear>,
    narrowed: &Unclear,
    runs: &[Option<usize>],
) {
    let lookups_per_char = if narrowed.0.is_empty() {
        MAX_LOOKUPS_PER_CHAR
    } else {
        NARROW_LOOKUPS_PER_CHAR
    };
    swapped::recheck(
        &old.items,
        &new.items,
        groups,
        unclear,
        lookups_per_char,
        runs,
    );
    let (kept, doubtful) = settle(old, new, mem::take(groups), mem::take(unclear));
    (*groups, *unclear) = (kept, doubtful);
}

/// 第四步：还没有去处的段在全书找挪走的。找到的当新的已配段落，再按先后和相似度配一次它们的邻段。
/// 返回有没有找到。
///
/// 前面配上的不改。前面分不清的，紧挨着刚找到的段时才算有了新依据，可以重新分；离得远的不动。
fn find_moved(
    old: &Side,
    new: &Side,
    groups: &mut Vec<Group>,
    unclear: &mut Vec<Unclear>,
    narrowed: &mut Unclear,
    spare: &mut usize,
) -> bool {
    let (left_old, left_new) = leftovers(old, new, groups, unclear);
    let numbers =
        |left: &[bool]| -> Vec<usize> { (0..left.len()).filter(|&at| left[at]).collect() };
    let (olds, news) = (numbers(&left_old), numbers(&left_new));
    let mut crowded = Unclear::default();
    let (moved, doubtful) = moved::find(
        &olds.iter().map(|&at| &old.items[at]).collect::<Vec<_>>(),
        &news.iter().map(|&at| &new.items[at]).collect::<Vec<_>>(),
        &mut crowded,
    );
    narrowed.0.extend(crowded.0.into_iter().map(|at| olds[at]));
    narrowed.1.extend(crowded.1.into_iter().map(|at| news[at]));
    unclear.extend(doubtful.into_iter().map(|(old, new)| {
        let old = old.into_iter().map(|at| olds[at]).collect();
        (old, new.into_iter().map(|at| news[at]).collect())
    }));
    if moved.is_empty() {
        return false;
    }
    let moved: Vec<_> = moved
        .into_iter()
        .map(|(old, new)| (olds[old], news[new]))
        .collect();
    groups.extend(moved.iter().copied().map(one_to_one));

    let single = groups
        .iter()
        .filter(|group| group.old.len() == 1 && group.new.len() == 1);
    let anchors: Vec<_> = single
        .map(|group| (group.old.start, group.new.start))
        .collect();
    let more = fill(old, new, &anchors, Some(&moved), spare);
    join(narrowed, more.narrowed);

    let (left_old, left_new) = leftovers(old, new, groups, unclear);
    let (free_old, free_new) = leftovers(old, new, groups, &[]);
    let near_old = beside(&anchors, &moved, |one| one.0, old.items.len());
    let near_new = beside(&anchors, &moved, |one| one.1, new.items.len());
    groups.extend(more.groups.into_iter().filter(|group| {
        let (olds, news) = (group.old.clone(), group.new.clone());
        let all =
            |range: &Range<usize>, table: &[bool]| table[range.clone()].iter().all(|&yes| yes);
        let untouched = all(&olds, &left_old) && all(&news, &left_new);
        let fresh = all(&olds, &near_old) || all(&news, &near_new);
        untouched || fresh && all(&olds, &free_old) && all(&news, &free_new)
    }));

    let (free_old, free_new) = leftovers(old, new, groups, &[]);
    unclear.extend(more.unclear);
    for (old, new) in unclear.iter_mut() {
        old.retain(|&at| free_old[at]);
        new.retain(|&at| free_new[at]);
    }
    unclear.retain(|(old, new)| !old.is_empty() && !new.is_empty());
    true
}

/// 哪些段和刚找到的段之间没有隔着别的已配段落。`side` 取本稿的编号。
fn beside(
    anchors: &[(usize, usize)],
    moved: &[(usize, usize)],
    side: impl Fn(&(usize, usize)) -> usize,
    length: usize,
) -> Vec<bool> {
    let mut paired = vec![false; length];
    let mut fresh = vec![false; length];
    anchors.iter().for_each(|one| paired[side(one)] = true);
    moved.iter().for_each(|one| fresh[side(one)] = true);
    let mut found = vec![false; length];
    let mut sweep = |order: &mut dyn Iterator<Item = usize>| {
        let mut near = false;
        for at in order {
            if paired[at] {
                near = fresh[at];
            }
            found[at] |= near;
        }
    };
    sweep(&mut (0..length));
    sweep(&mut (0..length).rev());
    found
}

/// 两稿里还没有去处的段。
fn leftovers(
    old: &Side,
    new: &Side,
    groups: &[Group],
    unclear: &[Unclear],
) -> (Vec<bool>, Vec<bool>) {
    let mut left_old = vec![true; old.items.len()];
    let mut left_new = vec![true; new.items.len()];
    for group in groups {
        left_old[group.old.clone()].fill(false);
        left_new[group.new.clone()].fill(false);
    }
    for (olds, news) in unclear {
        olds.iter().for_each(|&at| left_old[at] = false);
        news.iter().for_each(|&at| left_new[at] = false);
    }
    (left_old, left_new)
}

/// 第三步：已配段落之间剩下的段，按先后和相似度配。
///
/// 两头对得上的空当只有一种看法。挪动过的地方，旧稿的一处空当在新稿里对着两处（前一段的后面、
/// 后一段的前面），反过来也是；从旧稿看和从新稿看得到同一个结果才算数，否则分不清。
///
/// 给了 `moved` 时，只配边上有这些段的空当：别处的看法没有变，不用再配一遍。
fn fill(
    old: &Side,
    new: &Side,
    anchors: &[(usize, usize)],
    moved: Option<&[(usize, usize)]>,
    spare: &mut usize,
) -> Alignment {
    let old_gaps = Gaps::new(anchors.iter().copied(), old.items.len());
    let turned = anchors.iter().map(|&(old, new)| (new, old));
    let new_gaps = Gaps::new(turned, new.items.len());

    let fresh_old: Option<HashSet<usize>> =
        moved.map(|moved| moved.iter().map(|one| one.0).collect());
    let fresh_new: Option<HashSet<usize>> =
        moved.map(|moved| moved.iter().map(|one| one.1).collect());
    // 三处空当边上的已配段落，`gaps` 里的本稿编号。
    let settled = |gaps: [&Gap; 3], fresh: [&Option<HashSet<usize>>; 3]| {
        let mut edges = gaps.into_iter().zip(fresh).flat_map(|(gap, fresh)| {
            [gap.left, gap.right]
                .into_iter()
                .flatten()
                .map(move |edge| (edge.0, fresh))
        });
        edges.all(|(own, fresh)| fresh.as_ref().is_some_and(|fresh| !fresh.contains(&own)))
            && moved.is_some()
    };

    let mut all = Alignment::default();
    let (mut from_old, mut from_new) = (Vec::new(), Vec::new());
    for gap in &old_gaps.0 {
        let own: Vec<_> = (gap.start..gap.end).collect();
        let (after, before) = (new_gaps.after(gap.left), new_gaps.before(gap.right));
        if settled([gap, after, before], [&fresh_old, &fresh_new, &fresh_new]) {
            continue;
        }
        let (after, before) = (after.numbers(), before.numbers());
        let closed = after == before;
        let result = view(
            old,
            new,
            &own,
            &after,
            if closed { &[] } else { &before },
            spare,
        );
        all.unclear.extend(result.unclear);
        join(&mut all.narrowed, result.narrowed);
        if closed {
            all.groups.extend(result.groups);
        } else {
            from_old.extend(result.groups);
        }
    }
    for gap in &new_gaps.0 {
        let own: Vec<_> = (gap.start..gap.end).collect();
        let (after, before) = (old_gaps.after(gap.left), old_gaps.before(gap.right));
        if settled([gap, after, before], [&fresh_new, &fresh_old, &fresh_old]) {
            continue;
        }
        let (after, before) = (after.numbers(), before.numbers());
        if after != before {
            let result = view(new, old, &own, &after, &before, spare);
            let turned = |(new, old): Unclear| (old, new);
            all.unclear.extend(result.unclear.into_iter().map(turned));
            join(&mut all.narrowed, turned(result.narrowed));
            from_new.extend(result.groups.into_iter().map(|group| Group {
                old: group.new,
                new: group.old,
            }));
        }
    }
    let (seen_old, seen_new): (HashSet<_>, HashSet<_>) =
        (from_old.iter().collect(), from_new.iter().collect());
    let apart = |group: &Group| (group.old.clone().collect(), group.new.clone().collect());
    for group in &from_old {
        if seen_new.contains(group) {
            all.groups.push(group.clone());
        } else {
            all.unclear.push(apart(group));
        }
    }
    let only_new = from_new.iter().filter(|group| !seen_old.contains(group));
    all.unclear.extend(only_new.map(apart));
    all
}

/// 拿一处空当和对面的两截比，结果换回各自那一稿的编号。
fn view(
    own: &Side,
    other: &Side,
    mine: &[usize],
    first: &[usize],
    second: &[usize],
    spare: &mut usize,
) -> Alignment {
    let theirs = [first, second].concat();
    let result = align(
        &mine.iter().map(|&at| &own.items[at]).collect::<Vec<_>>(),
        &theirs
            .iter()
            .map(|&at| &other.items[at])
            .collect::<Vec<_>>(),
        None,
        (!second.is_empty()).then_some(first.len()),
        spare,
    );
    let back = |numbers: Vec<usize>, table: &[usize]| -> Vec<usize> {
        numbers.into_iter().map(|at| table[at]).collect()
    };
    let home = |(old, new): Unclear| (back(old, mine), back(new, &theirs));
    Alignment {
        groups: result
            .groups
            .into_iter()
            .map(|group| Group {
                old: mine[group.old.start]..mine[group.old.end - 1] + 1,
                new: theirs[group.new.start]..theirs[group.new.end - 1] + 1,
            })
            .collect(),
        unclear: result.unclear.into_iter().map(home).collect(),
        narrowed: home(result.narrowed),
    }
}

fn join(all: &mut Unclear, more: Unclear) {
    all.0.extend(more.0);
    all.1.extend(more.1);
}

/// 已配段落的一头：旧稿、新稿里的编号；开头和结尾各算一个虚的。
type Edge = Option<(usize, usize)>;

/// 一稿里夹在两个已配段落之间的空当 `start..end`，可以是空的。
struct Gap {
    start: usize,
    end: usize,
    left: Edge,
    right: Edge,
}

impl Gap {
    fn numbers(&self) -> Vec<usize> {
        (self.start..self.end).collect()
    }
}

struct Gaps(Vec<Gap>);

impl Gaps {
    /// `anchors` 是 `(本稿, 对面)`。
    fn new(anchors: impl Iterator<Item = (usize, usize)>, length: usize) -> Self {
        let mut anchors: Vec<_> = anchors.collect();
        anchors.sort_unstable();
        let mut gaps = Vec::with_capacity(anchors.len() + 1);
        let (mut start, mut left) = (0, None);
        for anchor in anchors {
            gaps.push(Gap {
                start,
                end: anchor.0,
                left,
                right: Some(anchor),
            });
            start = anchor.0 + 1;
            left = Some(anchor);
        }
        gaps.push(Gap {
            start,
            end: length,
            left,
            right: None,
        });
        Self(gaps)
    }

    /// 对面那个已配段落（`None` 是开头）在本稿里，后面紧跟的空当。
    fn after(&self, edge: Edge) -> &Gap {
        &self.0[edge.map_or(0, |(_, own)| self.0.partition_point(|gap| gap.start <= own))]
    }

    /// 对面那个已配段落（`None` 是结尾）在本稿里，前面紧挨的空当。
    fn before(&self, edge: Edge) -> &Gap {
        let last = self.0.len() - 1;
        &self.0[edge.map_or(last, |(_, own)| self.0.partition_point(|gap| gap.end < own))]
    }
}

/// 收窄过的地方（`narrowed`），没有去处的段不能就说是删了、新加的：真正的去处可能没有比过，也可能在别处被归进了
/// 分不清的里面。所以拿全书还没有配准的段再找一遍，找得到像的就归到那一处分不清里。
fn tie_whereabouts(old: &Side, new: &Side, groups: &[Group], narrowed: &Unclear, ties: &mut Ties) {
    if narrowed.0.is_empty() && narrowed.1.is_empty() {
        return;
    }
    let marked = |numbers: &[usize], length: usize| -> Vec<bool> {
        let mut marked = vec![false; length];
        numbers.iter().for_each(|&at| marked[at] = true);
        marked
    };
    let narrow_old = marked(&narrowed.0, old.items.len());
    let narrow_new = marked(&narrowed.1, new.items.len());
    let (left_old, left_new) = leftovers(old, new, groups, &[]);
    let open = |left: &[bool]| -> Vec<usize> { (0..left.len()).filter(|&at| left[at]).collect() };
    let (olds, news) = (open(&left_old), open(&left_new));
    let lost_old: Vec<_> = olds
        .iter()
        .copied()
        .filter(|&at| !ties.has_old(at))
        .collect();
    let lost_new: Vec<_> = news
        .iter()
        .copied()
        .filter(|&at| !ties.has_new(at))
        .collect();
    let find = |lost: &[usize], own: (&Side, &[bool]), other: (&Side, &[bool], &[usize])| {
        let theirs: Vec<_> = other.2.iter().map(|&at| &other.0.items[at]).collect();
        let mut search = Search::new(&theirs, NARROW_LOOKUPS_PER_CHAR);
        let mut found = Vec::new();
        let mut unseen: QuickMap<_, Vec<usize>> = QuickMap::default();
        for &at in lost {
            let item = &own.0.items[at];
            let (places, crowded) =
                search.whereabouts(item, |place| own.1[at] || other.1[other.2[place]]);
            // 连第一张表都可能超过预算。没查完又没找到的，按共有的二字组保留歧义，不拿它认挪动。
            if crowded && places.is_empty() {
                for &two in item.key().array_windows::<2>() {
                    unseen.entry((two, own.1[at])).or_default().push(at);
                }
            }
            found.extend(places.into_iter().map(|place| (at, other.2[place])));
        }
        // 一类段只连成一组：头一次连上本方全部，以后只需连到其中一个，避免两两展开。
        if !unseen.is_empty() {
            for &place in other.2 {
                let item = &other.0.items[place];
                if item.wordless {
                    continue;
                }
                for &two in item.key().array_windows::<2>() {
                    for narrowed in [true, false] {
                        if (narrowed || other.1[place])
                            && let Some(list) = unseen.get_mut(&(two, narrowed))
                        {
                            found.extend(list.iter().map(|&at| (at, place)));
                            list.truncate(1);
                        }
                    }
                }
            }
        }
        found
    };
    let from_old = find(&lost_old, (old, &narrow_old), (new, &narrow_new, &news));
    let from_new = find(&lost_new, (new, &narrow_new), (old, &narrow_old, &olds));
    for (at, other) in from_old {
        ties.tie([at], [other]);
    }
    for (at, other) in from_new {
        ties.tie([other], [at]);
    }
}

/// 第五步：配完还剩下的段里，两边都有同样的文字，说明它挪了位置又分不清是哪一处。
/// 够长的段不看标点和空白。
fn tie_leftover_copies(old: &Side, new: &Side, groups: &[Group], ties: &mut Ties) {
    fn label<'i>(item: &'i Item) -> (&'i [char], &'i str) {
        if item.words() < LOOSE_ANCHOR_CHARS {
            (&[], item.text)
        } else {
            (item.key(), "")
        }
    }
    let (left_old, left_new) = leftovers(old, new, groups, &[]);
    let mut copies: BTreeMap<_, (Vec<usize>, Vec<usize>)> = BTreeMap::new();
    for (at, item) in old.items.iter().enumerate() {
        if left_old[at] && !ties.has_old(at) {
            copies.entry(label(item)).or_default().0.push(at);
        }
    }
    for (at, item) in new.items.iter().enumerate() {
        if left_new[at] && !ties.has_new(at) {
            copies.entry(label(item)).or_default().1.push(at);
        }
    }
    for (olds, news) in copies.into_values() {
        if !olds.is_empty() && !news.is_empty() {
            ties.tie(olds, news);
        }
    }
}

/// 空段没有可以配错的内容：跟着前面那个有内容的段，按先后一个对一个。
fn pair_blanks(old: &[&str], new: &[&str], links: &mut Vec<Link>) {
    let mut follows = vec![None; old.len()];
    for link in links.iter() {
        if let (Some(&last_old), Some(&last_new)) = (link.old.last(), link.new.last()) {
            follows[last_old] = Some((last_new, link.moved));
        }
    }
    let mut head = Some((0, false));
    for at in 0..old.len() {
        if !blank(old[at]) {
            head = follows[at].map(|(last, moved)| (last + 1, moved));
            continue;
        }
        let Some((next, moved)) = head else {
            continue;
        };
        if new.get(next).is_some_and(|text| blank(text)) {
            let kind = if old[at] == new[next] {
                LinkKind::Same
            } else {
                LinkKind::Edited
            };
            links.push(Link {
                kind,
                old: vec![at],
                new: vec![next],
                moved,
            });
            head = Some((next + 1, moved));
        } else {
            head = None;
        }
    }
}

/// 剩下的算删除和新增，再排好次序。
fn finish<'a>(old: &[&'a str], new: &[&'a str], mut links: Vec<Link>) -> Pairing<'a> {
    let mut left_old = vec![true; old.len()];
    let mut left_new = vec![true; new.len()];
    for link in &links {
        link.old.iter().for_each(|&at| left_old[at] = false);
        link.new.iter().for_each(|&at| left_new[at] = false);
    }
    let lone = |kind, old, new| Link {
        kind,
        old,
        new,
        moved: false,
    };
    let removed = (0..old.len()).filter(|&at| left_old[at]);
    links.extend(removed.map(|at| lone(LinkKind::Removed, vec![at], vec![])));
    let added = (0..new.len()).filter(|&at| left_new[at]);
    links.extend(added.map(|at| lone(LinkKind::Added, vec![], vec![at])));
    links.sort_by_key(|link| {
        (
            link.old.first().copied().unwrap_or(old.len()),
            link.new.first().copied(),
        )
    });
    let mut place = vec![0; old.len()];
    for (at, link) in links.iter().enumerate() {
        link.old.iter().for_each(|&old| place[old] = at);
    }
    Pairing {
        old: old.to_vec(),
        new: new.to_vec(),
        links,
        place,
        flow: None,
        confirmed: Vec::new(),
    }
}

/// 标出最长的一组递增的数。不在里面的就是挪了位置的；同样长时取法固定。
pub(crate) fn longest_rise(values: &[usize]) -> Vec<bool> {
    let mut tails: Vec<usize> = Vec::new();
    let mut previous = vec![None; values.len()];
    for (at, &value) in values.iter().enumerate() {
        let length = tails.partition_point(|&tail| values[tail] < value);
        previous[at] = length.checked_sub(1).map(|shorter| tails[shorter]);
        if length == tails.len() {
            tails.push(at);
        } else {
            tails[length] = at;
        }
    }
    let mut steady = vec![false; values.len()];
    let mut at = tails.last().copied();
    while let Some(one) = at {
        steady[one] = true;
        at = previous[one];
    }
    steady
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::like::WORK;

    fn one_question<'a>(a: &[&'a str], b: &[&'a str]) -> Pairing<'a> {
        finish(
            a,
            b,
            vec![Link {
                kind: LinkKind::Unclear,
                old: (0..a.len()).collect(),
                new: (0..b.len()).collect(),
                moved: false,
            }],
        )
    }

    #[test]
    fn confirming_one_pair_requires_independent_evidence_for_the_rest() {
        let a = "大风刮走了山顶的积雪";
        let b = "湖边村庄的炊烟飘散在暮色里";
        let c = "邮差从远方捎来家里的消息";
        for (last, clear) in [(c, true), (b, false)] {
            let p = one_question(&[a, b, last], &[last, "另一处去向", b]);
            let q = p.confirm(&[(&[0], &[1])]).unwrap();
            assert_eq!(p.heir(0), None);
            assert_eq!(q.heir(0), Some(1));
            assert!(q.confirmed(0));
            assert!(!q.confirmed(1));
            assert_eq!(q.heir(1), clear.then_some(2));
            assert_eq!(q.heir(2), clear.then_some(0));
            if clear {
                assert!(q.links()[2].moved);
                assert_eq!(
                    q.locate(1, TextRange::new(1, 3)),
                    Ok(Some((2, TextRange::new(1, 3))))
                );
            } else {
                assert_eq!(q.links()[1].new, [0, 2]);
                let r = q.confirm(&[(&[1], &[0])]).unwrap();
                assert_eq!(r.heir(1), Some(0));
                assert!(r.confirmed(0));
            }
        }
    }

    #[test]
    fn remaining_pairs_must_also_be_unique_outside_the_question() {
        let a = "大风刮走了山顶的积雪";
        let b = "湖边村庄的炊烟飘散在暮色里";
        let c = "邮差从远方捎来家里的消息";
        for extra in [b, "湖边村庄的炊烟，飘散在暮色里。"] {
            let p = finish(
                &[a, b, c],
                &[c, "另一处去向", b, extra],
                vec![Link {
                    kind: LinkKind::Unclear,
                    old: vec![0, 1, 2],
                    new: vec![0, 1, 2],
                    moved: false,
                }],
            );
            let q = p.confirm(&[(&[0], &[1])]).unwrap();
            assert_eq!(q.heir(1), None);
            assert_eq!(q.locate(1, TextRange::new(0, 3)), Ok(None));
        }
    }

    #[test]
    fn a_selected_split_or_join_recovers_only_the_quote_that_still_fits() {
        let full = "早上送来的布告已经贴在墙上";
        let choices = ["早上送来的布告", "已经贴在墙上", full];
        let p = one_question(&[full], &choices);
        assert!(p.confirm(&[(&[0], &[0, 2])]).is_none());
        let q = p.confirm(&[(&[0], &[0, 1])]).unwrap();
        assert_eq!(q.links()[0].kind, LinkKind::Split);
        assert_eq!(q.links()[1].kind, LinkKind::Added);
        assert_eq!(
            q.locate(0, TextRange::new(7, 10)),
            Ok(Some((1, TextRange::new(0, 3))))
        );
        assert_eq!(q.locate(0, TextRange::new(5, 8)), Ok(None));
        let p = one_question(&choices, &[full]);
        let q = p.confirm(&[(&[0, 1], &[0])]).unwrap();
        assert_eq!(q.links()[0].kind, LinkKind::Merged);
        assert_eq!(
            q.locate(1, TextRange::new(0, 3)),
            Ok(Some((0, TextRange::new(7, 10))))
        );
        assert_eq!(q.links()[1].kind, LinkKind::Unclear);
        let q = q.confirm(&[(&[2], &[])]).unwrap();
        assert_eq!(q.links()[1].kind, LinkKind::Removed);
        assert!(q.confirmed(2));
    }

    /// T-425 的八段候选按逐字比对打分，不能用最长公共子序列长度冒充。
    /// 在补查遗漏段之前直接看候选。完整配对还要认出第九和第十段，另在集成测试核对。
    #[test]
    fn long_partial_merges_use_the_same_score_as_the_character_diff() {
        let mut seed = 12_345_u32;
        let text: Vec<char> = (0..2_600)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                char::from_u32(0x4E00 + (seed >> 16) % 128).unwrap()
            })
            .collect();
        let joined: String = text.iter().collect();
        let whole = [joined.as_str()];
        let check = |sizes: [usize; 10], ambiguous: bool| {
            let mut from = 0;
            let lines = sizes.map(|n| {
                let start = from;
                from += n;
                text[start..from].iter().collect::<String>()
            });
            assert_eq!(from, text.len());
            let parts = lines.each_ref().map(String::as_str);
            let (a, b) = (Side::new(&parts), Side::new(&whole));
            for (left, right, reverse) in [(&a, &b, false), (&b, &a, true)] {
                let mut spare = SPARE_WORK;
                let raw = fill(left, right, &[], None, &mut spare);
                let (groups, unclear) = settle(left, right, raw.groups, raw.unclear);
                if ambiguous {
                    let ten: Vec<_> = (0..10).collect();
                    let one = vec![0];
                    assert!(groups.is_empty(), "{groups:?}");
                    assert_eq!(unclear, [if reverse { (one, ten) } else { (ten, one) }]);
                } else {
                    let (old, new) = if reverse { (0..1, 0..8) } else { (0..8, 0..1) };
                    assert_eq!(groups, [Group { old, new }]);
                    assert!(unclear.is_empty());
                }
            }
        };
        check([440, 760, 50, 50, 50, 50, 50, 60, 590, 500], true);
        check([440, 900, 25, 25, 25, 25, 25, 45, 590, 500], false);
    }

    /// 段落多一倍，比较次数也只该多一倍左右。数次数，不计时。
    #[test]
    fn comparisons_grow_in_step_with_the_book() {
        let work = |count: usize| {
            let old: Vec<String> = (0..count)
                .map(|n| match n % 5 {
                    0 => "　　“知道了。”他说。".to_owned(),
                    // 编号把每段的字岔开，句子的骨架都一样，两两全比就会比很多次。
                    _ => format!("　　他沿着{n}号河堤走到{}号渡口，等船的人都认得他。", n * 7),
                })
                .collect();
            let new: Vec<&str> = old.iter().map(|text| text.trim_start()).collect();
            let old: Vec<&str> = old.iter().map(String::as_str).collect();
            WORK.set(0);
            let pairing = pair(&old, &new);
            assert!((0..count).all(|at| pairing.heir(at) == Some(at)));
            WORK.get()
        };
        let (small, large) = (work(500), work(2_000));
        assert!(small > 0);
        assert!(large <= small * 5, "{small} → {large}");
    }

    /// 成片相似、又每段都改过的段落多一倍，比较次数也只该多一倍左右；没有封顶，两两全比会多到四倍。
    /// 数次数，不计时。封了顶可以说不清，不能认错，也不能把还在的说成删了又新加。
    #[test]
    fn look_alikes_stay_capped_and_are_never_dropped() {
        // 只差一个数的条文；靠姓名认得出的名录。
        let clause = |n: usize, mark: &str| format!("第{n}条，由主管部门办理登记{mark}备案。");
        let entry = |n: usize, mark: &str| {
            let letter = |k: usize| char::from_u32(0x4E00 + (n * k % 2_999) as u32).unwrap();
            let (one, two, three) = (letter(7), letter(31), letter(101));
            format!("{one}{two}，男，汉族，{three}县人，曾任县长{mark}参事。")
        };
        let work = |count: usize, line: &dyn Fn(usize, &str) -> String| {
            let lines = |mark: &str| -> Vec<String> { (0..count).map(|n| line(n, mark)).collect() };
            let (old, new) = (lines("和"), lines("并"));
            let old: Vec<&str> = old.iter().map(String::as_str).collect();
            let new: Vec<&str> = new.iter().map(String::as_str).collect();
            WORK.set(0);
            let pairing = pair_within(&old, &new, 0);
            let work = WORK.get();
            let mut right = 0;
            for link in pairing.links() {
                match link.kind {
                    LinkKind::Edited => {
                        assert_eq!(link.old, link.new);
                        right += 1;
                    }
                    LinkKind::Unclear => {}
                    _ => panic!("{link:?}"),
                }
            }
            (work, right)
        };
        for line in [&clause as &dyn Fn(usize, &str) -> String, &entry] {
            let ((small, _), (large, _)) = (work(1_000, line), work(2_000, line));
            assert!(large <= small * 5 / 2, "{small} → {large}");
        }
        // 名录里每一段都有自己的字，收窄以后一段也不该说不清。
        assert_eq!(work(1_500, &entry).1, 1_500);
    }

    /// 前后两半对调，每段又改过：照先后收窄时有一半估不到真正的去处。可以说不清，不能说成删了又新加。
    #[test]
    fn what_was_not_compared_is_not_called_removed() {
        let line = |n: usize, end: &str| format!("第{n}天，晴，铺子{end}。");
        let count = 1_600;
        let old: Vec<String> = (0..count).map(|n| line(n, "无事")).collect();
        let order = (count / 2..count).chain(0..count / 2);
        let new: Vec<String> = order.map(|n| line(n, "没事")).collect();
        let old: Vec<&str> = old.iter().map(String::as_str).collect();
        let new: Vec<&str> = new.iter().map(String::as_str).collect();
        for link in pair_within(&old, &new, 0).links() {
            let lost = matches!(link.kind, LinkKind::Removed | LinkKind::Added);
            assert!(!lost, "{link:?}");
        }
    }

    /// `home[i]` 是旧稿第 i 段在新稿的哪一段里，删掉的是 `None`。认错了、还在的说成删了，都不过；返回认出几段。
    fn count_right(old: &[String], new: &[String], home: &[Option<usize>], spare: usize) -> usize {
        let old: Vec<&str> = old.iter().map(String::as_str).collect();
        let new: Vec<&str> = new.iter().map(String::as_str).collect();
        let mut right = 0;
        for link in pair_within(&old, &new, spare).links() {
            for &at in &link.old {
                match link.kind {
                    LinkKind::Unclear => {}
                    LinkKind::Removed => assert_eq!(home[at], None, "第 {at} 段还在，说成了删掉"),
                    _ => {
                        let sure = home[at].is_some_and(|home| link.new.contains(&home));
                        assert!(sure, "第 {at} 段认错了：{link:?}");
                        right += 1;
                    }
                }
            }
        }
        right
    }

    /// 换掉第 `at` 个字，换成的字别处没有。
    fn change(text: &str, at: usize) -> String {
        let new = char::from_u32(0x8000 + at as u32).unwrap();
        let mut chars: Vec<char> = text.chars().collect();
        let count = chars.len();
        chars[at % count] = new;
        chars.into_iter().collect()
    }

    /// 后面一大块抄了一份在前面，只有抄的那份里一行没改。这一行两稿都只有一处，会把稿子切成两截，
    /// 前一截的真正去处全在后一截里。收窄时可以说不清，不能说成删了。
    #[test]
    fn a_line_that_cuts_the_book_in_two_hides_nothing() {
        let row = |i: usize| {
            let (long, wide) = (10 + i * 37 % 40, 10 + i * 53 % 41);
            let (price, stock) = (1 + i * 379 % 997, i * 211 % 499);
            format!("产品{i:04}　规格{long}×{wide}　单价{price}元　库存{stock}件")
        };
        let old: Vec<String> = (0..1_600).map(row).collect();
        let changed = |i: usize| old[i].replace("库存", "存货");
        let copy = (800..1_040).map(|i| if i == 920 { old[i].clone() } else { changed(i) });
        let new: Vec<String> = (0..40)
            .map(changed)
            .chain(copy)
            .chain((40..1_600).map(changed))
            .collect();
        let (olds, news): (Vec<&str>, Vec<&str>) = (
            old.iter().map(String::as_str).collect(),
            new.iter().map(String::as_str).collect(),
        );
        for link in pair_within(&olds, &news, 0).links() {
            match link.kind {
                LinkKind::Unclear | LinkKind::Added => {}
                LinkKind::Removed => panic!("还在，说成了删掉：{link:?}"),
                _ => assert_eq!(new[link.new[0]].replace("存货", "库存"), old[link.old[0]]),
            }
        }
    }

    /// 成片相似的又几条并成一段：收窄不收窄都要认得出，不许配错，也不许丢。
    #[test]
    fn look_alikes_run_together_are_still_found() {
        let entry = |n: usize, mark: &str| {
            let letter = |k: usize| char::from_u32(0x4E00 + (n * k % 2_999) as u32).unwrap();
            let (one, two, three) = (letter(7), letter(31), letter(101));
            format!("{one}{two}，男，汉族，{three}县人，曾任县长{mark}参事。")
        };
        let count = 960;
        let old: Vec<String> = (0..count).map(|n| entry(n, "和")).collect();
        for size in [3, 8] {
            let joined = |at: usize| (at..at + size).map(|n| entry(n, "并")).collect();
            let new: Vec<String> = (0..count).step_by(size).map(joined).collect();
            let home: Vec<_> = (0..count).map(|at| Some(at / size)).collect();
            for spare in [0, SPARE_WORK] {
                assert_eq!(
                    count_right(&old, &new, &home, spare),
                    count,
                    "{size} 条并一段"
                );
            }
        }
    }

    /// 几个字的短段只差一个数，每段改一个字、又都拆成几截：没认出来是拆开的，也不能说成删了。
    #[test]
    fn scraps_of_a_lost_line_keep_it_from_being_removed() {
        let old: Vec<String> = (1_000..3_000).map(|n| format!("第{n}号")).collect();
        let scraps = |(at, line): (usize, &String)| -> Vec<String> {
            let letters: Vec<char> = change(line, at * 7).chars().collect();
            letters
                .chunks(2)
                .map(|some| some.iter().collect())
                .collect()
        };
        let new: Vec<String> = old.iter().enumerate().flat_map(scraps).collect();
        let old: Vec<&str> = old.iter().map(String::as_str).collect();
        let new: Vec<&str> = new.iter().map(String::as_str).collect();
        for link in pair_within(&old, &new, 0).links() {
            assert_ne!(link.kind, LinkKind::Removed, "{link:?}");
        }
    }

    /// 只差一个数的，十段只留一段，留下的又都改过一个字：哪一段是哪一段多半看不出来，看不出来要说，不能认错。
    #[test]
    fn keeping_one_line_of_ten_never_takes_the_wrong_number() {
        let count = 6_000;
        let old: Vec<String> = (0..count).map(|n| format!("第{n}天，晴，无事。")).collect();
        let kept = (0..count).step_by(10);
        let new: Vec<String> = kept.map(|at| change(&old[at], at / 10 * 7)).collect();
        let home: Vec<_> = (0..count)
            .map(|at| at.is_multiple_of(10).then_some(at / 10))
            .collect();
        count_right(&old, &new, &home, 0);
    }

    /// 许多短段对着一段很长的：稿子长一倍，数的字也只该多一倍左右。每个短段都把长段从头数一遍，就会多到四倍。
    #[test]
    fn short_lines_do_not_each_read_the_whole_chapter() {
        let work = |count: usize| {
            let letter = |n: usize| char::from_u32(0x4E00 + (n * 7_919 % 3_001) as u32).unwrap();
            let line = |n: usize| (n * 12..n * 12 + 12).map(letter).collect();
            let old: Vec<String> = (0..count).map(line).collect();
            let joined = old.concat();
            let old: Vec<&str> = old.iter().map(String::as_str).collect();
            WORK.set(0);
            pair(&old, &[&joined]);
            WORK.get()
        };
        let (small, large) = (work(1_000), work(2_000));
        assert!(large <= small * 5 / 2, "{small} → {large}");
    }
}
