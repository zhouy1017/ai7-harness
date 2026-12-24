//! 新旧两稿的段落配对。规则写在包文档里。

use std::collections::{BTreeMap, HashMap};

use crate::{
    PositionError, QuoteMatch, TextRange,
    align::{Alignment, Group, Item, Ties, Unclear, align},
    carry,
    diff::doubtful_edits,
    find_quote,
    tuning::{COINCIDENCE_CHARS, UNIQUE_QUOTE_CHARS},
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
        let range = range.expand(text)?;
        let link = &self.links[self.place[old]];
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
    let (olds, news) = (Side::new(old), Side::new(new));
    let anchors = anchors(&olds, &news);
    let (mut groups, unclear) = fill(&olds, &news, &anchors);
    groups.extend(anchors.iter().map(|&(old, new)| Group {
        old: old..old + 1,
        new: new..new + 1,
    }));

    let mut ties = Ties::new(olds.items.len(), news.items.len());
    for (old, new) in unclear {
        ties.tie(old, new);
    }
    tie_leftover_copies(&olds, &news, &groups, &mut ties);
    let (mut groups, unclear) = ties.settle(groups);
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

    /// 只出现一次的文字在第几项；出现多次的是 `None`。
    fn unique(&self) -> HashMap<&'a str, Option<usize>> {
        let mut found = HashMap::new();
        for (at, item) in self.items.iter().enumerate() {
            found
                .entry(item.text)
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
fn anchors(old: &Side, new: &Side) -> Vec<(usize, usize)> {
    let (in_old, in_new) = (old.unique(), new.unique());
    let mut found = vec![None; old.items.len()];
    for (at, item) in old.items.iter().enumerate() {
        if in_old.get(item.text) == Some(&Some(at)) {
            found[at] = in_new.get(item.text).copied().flatten();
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

/// 第二步：已配段落之间剩下的段，按先后和相似度配。
///
/// 两头对得上的空当只有一种看法。挪动过的地方，旧稿的一处空当在新稿里对着两处（前一段的后面、
/// 后一段的前面），反过来也是；从旧稿看和从新稿看得到同一个结果才算数，否则分不清。
fn fill(old: &Side, new: &Side, anchors: &[(usize, usize)]) -> (Vec<Group>, Vec<Unclear>) {
    let old_gaps = Gaps::new(anchors.iter().copied(), old.items.len());
    let turned = anchors.iter().map(|&(old, new)| (new, old));
    let new_gaps = Gaps::new(turned, new.items.len());

    let (mut groups, mut unclear) = (Vec::new(), Vec::new());
    let (mut from_old, mut from_new) = (Vec::new(), Vec::new());
    for gap in &old_gaps.0 {
        let own: Vec<_> = (gap.start..gap.end).collect();
        let (after, before) = (new_gaps.after(gap.left), new_gaps.before(gap.right));
        let closed = after == before;
        let result = view(old, new, &own, &after, if closed { &[] } else { &before });
        unclear.extend(result.unclear);
        if closed {
            groups.extend(result.groups);
        } else {
            from_old.extend(result.groups);
        }
    }
    for gap in &new_gaps.0 {
        let own: Vec<_> = (gap.start..gap.end).collect();
        let (after, before) = (old_gaps.after(gap.left), old_gaps.before(gap.right));
        if after != before {
            let result = view(new, old, &own, &after, &before);
            unclear.extend(result.unclear.into_iter().map(|(new, old)| (old, new)));
            from_new.extend(result.groups.into_iter().map(|group| Group {
                old: group.new,
                new: group.old,
            }));
        }
    }
    for group in &from_old {
        if from_new.contains(group) {
            groups.push(group.clone());
        } else {
            unclear.push((group.old.clone().collect(), group.new.clone().collect()));
        }
    }
    for group in &from_new {
        if !from_old.contains(group) {
            unclear.push((group.old.clone().collect(), group.new.clone().collect()));
        }
    }
    (groups, unclear)
}

/// 拿一处空当和对面的两截比，结果换回各自那一稿的编号。
fn view(own: &Side, other: &Side, mine: &[usize], first: &[usize], second: &[usize]) -> Alignment {
    let theirs = [first, second].concat();
    let result = align(
        &mine.iter().map(|&at| &own.items[at]).collect::<Vec<_>>(),
        &theirs
            .iter()
            .map(|&at| &other.items[at])
            .collect::<Vec<_>>(),
        None,
        (!second.is_empty()).then_some(first.len()),
    );
    let back = |numbers: Vec<usize>, table: &[usize]| -> Vec<usize> {
        numbers.into_iter().map(|at| table[at]).collect()
    };
    Alignment {
        groups: result
            .groups
            .into_iter()
            .map(|group| Group {
                old: mine[group.old.start]..mine[group.old.end - 1] + 1,
                new: theirs[group.new.start]..theirs[group.new.end - 1] + 1,
            })
            .collect(),
        unclear: result
            .unclear
            .into_iter()
            .map(|(old, new)| (back(old, mine), back(new, &theirs)))
            .collect(),
    }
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

    fn numbers(&self, at: usize) -> Vec<usize> {
        (self.0[at].start..self.0[at].end).collect()
    }

    /// 对面那个已配段落（`None` 是开头）在本稿里，后面紧跟的空当。
    fn after(&self, edge: Edge) -> Vec<usize> {
        let place = edge.map_or(0, |(_, own)| self.0.partition_point(|gap| gap.start <= own));
        self.numbers(place)
    }

    /// 对面那个已配段落（`None` 是结尾）在本稿里，前面紧挨的空当。
    fn before(&self, edge: Edge) -> Vec<usize> {
        let place = edge.map_or(self.0.len() - 1, |(_, own)| {
            self.0.partition_point(|gap| gap.end < own)
        });
        self.numbers(place)
    }
}

/// 第三步：配完还剩下的段里，两边都有同样的文字，说明它挪了位置又分不清是哪一处。
fn tie_leftover_copies(old: &Side, new: &Side, groups: &[Group], ties: &mut Ties) {
    let mut left_old = vec![true; old.items.len()];
    let mut left_new = vec![true; new.items.len()];
    for group in groups {
        left_old[group.old.clone()].fill(false);
        left_new[group.new.clone()].fill(false);
    }
    let mut copies: BTreeMap<&str, (Vec<usize>, Vec<usize>)> = BTreeMap::new();
    for (at, item) in old.items.iter().enumerate() {
        if left_old[at] && !ties.has_old(at) {
            copies.entry(item.text).or_default().0.push(at);
        }
    }
    for (at, item) in new.items.iter().enumerate() {
        if left_new[at] && !ties.has_new(at) {
            copies.entry(item.text).or_default().1.push(at);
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
    }
}

/// 标出最长的一组递增的数。不在里面的就是挪了位置的；同样长时取法固定。
fn longest_rise(values: &[usize]) -> Vec<bool> {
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
