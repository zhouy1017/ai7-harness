//! 两串文字按先后配对：段落和句子共用。
//!
//! 先列出所有够像的配法（一对一、一拆多、多并一），再挑出先后不交叉、相同的字最多的一组。
//! 换一种配法也差不多好的，不挑，归到“分不清”。全程用整数比较，不用小数，也不依赖哈希表的次序。

use std::ops::Range;

use crate::{
    like::Item,
    options::{Gap, Options},
    tuning::UNCLEAR_PERCENT,
};

/// 一组对应：旧的几段对新的几段，至少有一边只有一段。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Group {
    pub(crate) old: Range<usize>,
    pub(crate) new: Range<usize>,
}

/// 分不清的一组：旧的几段、新的几段。
pub(crate) type Unclear = (Vec<usize>, Vec<usize>);

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Alignment {
    /// 配上的，新旧两边都按先后排列。
    pub(crate) groups: Vec<Group>,
    /// 分不清的：这些旧段和这些新段之间有对应，但不止一种说法。
    pub(crate) unclear: Vec<Unclear>,
    /// 太多段都长得差不多，这些旧段、这些新段没有全都比，只比了估的那几处。
    pub(crate) narrowed: Unclear,
}

/// `old_break`、`new_break` 是接起来的两截之间的分界，拆段并段不跨过它。`spare` 是比较次数的余量，见 [`Gap::options`]。
pub(crate) fn align(
    old: &[&Item],
    new: &[&Item],
    old_break: Option<usize>,
    new_break: Option<usize>,
    spare: &mut usize,
) -> Alignment {
    if old.is_empty() || new.is_empty() {
        return Alignment::default();
    }
    let Options {
        mut links,
        copies,
        narrowed,
        doubtful,
    } = Gap::new(old, new, old_break, new_break).options(spare);
    let mut ties = Ties::new(old.len(), new.len());
    for (olds, news) in copies {
        ties.tie(olds, news);
    }
    for at in doubtful {
        ties.tie(links[at].old.range(), links[at].new.range());
    }
    links.sort_unstable_by_key(|link| (link.old, link.new));
    let mut result = choose(old, new, &links, ties);
    if narrowed {
        result.narrowed = ((0..old.len()).collect(), (0..new.len()).collect());
    }
    result
}

/// 一种配法。大片相似的稿子会有几百万种，所以存得紧。
pub(crate) struct Link {
    old: Span,
    new: Span,
    /// 相同字数的四倍（两边各算一次，再放大一倍），逐字相同的再加一。
    pub(crate) weight: u32,
    pub(crate) exact: bool,
}

/// 相连的几段：从第几段起，到第几段前面为止。
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Span {
    start: u32,
    end: u32,
}

impl Span {
    fn new(range: Range<usize>) -> Self {
        Self {
            start: range.start as u32,
            end: range.end as u32,
        }
    }

    fn range(self) -> Range<usize> {
        self.start as usize..self.end as usize
    }

    fn shares(self, other: Self) -> bool {
        self.start < other.end && other.start < self.end
    }

    fn within(self, other: Self) -> bool {
        other.start <= self.start && self.end <= other.end
    }

    /// 把一共 `length` 段倒过来看，它在哪里。
    fn turned(self, length: usize) -> Self {
        Self {
            start: length as u32 - self.end,
            end: length as u32 - self.start,
        }
    }
}

impl Link {
    pub(crate) fn new(old: Range<usize>, new: Range<usize>, same: usize) -> Self {
        Self {
            old: Span::new(old),
            new: Span::new(new),
            weight: same as u32 * 4,
            exact: false,
        }
    }

    /// 一条线索：第 `old` 段大约占着对面从第几个字到第几个字。
    pub(crate) fn clue(old: usize, new: Range<usize>, weight: u32) -> Self {
        Self {
            old: Span::new(old..old + 1),
            new: Span::new(new),
            weight,
            exact: false,
        }
    }

    pub(crate) fn ranges(&self) -> (Range<usize>, Range<usize>) {
        (self.old.range(), self.new.range())
    }

    /// 旧段、新段各从第几段起。
    pub(crate) fn starts(&self) -> (usize, usize) {
        (self.old.start as usize, self.new.start as usize)
    }

    /// 另一种说法和这一种矛盾：同一段给了不同的去处。只是少认了一小段的不算矛盾。
    fn contradicts(&self, other: &Link) -> bool {
        self.old.shares(other.old) && !other.new.within(self.new)
            || self.new.shares(other.new) && !other.old.within(self.old)
    }
}

/// 每一种配法之前最多能攒下多少：旧段和新段都排在它前面、先后不交叉的一组里，相同的字最多有多少。
///
/// `by_start`、`by_end` 是按旧段的起、止排好的次序，`place` 给出一种配法的旧段和新段在哪里。
/// 把两稿都倒过来看，算的就是之后。
fn best_before(
    links: &[Link],
    by_start: impl Iterator<Item = u32>,
    by_end: impl Iterator<Item = u32>,
    width: usize,
    place: impl Fn(&Link) -> (Span, Span),
) -> Vec<u32> {
    let place = |at: u32| place(&links[at as usize]);
    let mut best = vec![0; links.len()];
    let mut tree = vec![0; width + 2];
    let mut ended = by_end.peekable();
    for at in by_start {
        let (old, new) = place(at);
        while let Some(done) = ended.next_if(|&done| place(done).0.end <= old.start) {
            let total = best[done as usize] + links[done as usize].weight;
            let mut slot = place(done).1.end as usize + 1;
            while slot < tree.len() {
                tree[slot] = total.max(tree[slot]);
                slot += slot.isolate_lowest_one();
            }
        }
        let mut slot = new.start as usize + 1;
        let best = &mut best[at as usize];
        while slot > 0 {
            *best = tree[slot].max(*best);
            slot -= slot.isolate_lowest_one();
        }
    }
    best
}

/// 先后不交叉的配法能接成许多条线，挑分量最多的一条。
pub(crate) struct Lines<'l> {
    links: &'l [Link],
    before: Vec<u32>,
    after: Vec<u32>,
    /// 最好的一条一共有多少分量。
    pub(crate) most: usize,
}

impl<'l> Lines<'l> {
    /// `links` 按旧段、新段的先后排好；`height`、`width` 是两边各有几段。
    pub(crate) fn new(links: &'l [Link], height: usize, width: usize) -> Self {
        let by_start = 0..links.len() as u32;
        let mut by_end: Vec<u32> = by_start.clone().collect();
        by_end.sort_by_key(|&at| links[at as usize].old.end);
        let ends = || by_end.iter().copied();
        let before = best_before(links, by_start.clone(), ends(), width, |link| {
            (link.old, link.new)
        });
        let after = best_before(links, ends().rev(), by_start.rev(), width, |link| {
            (link.old.turned(height), link.new.turned(width))
        });
        let mut lines = Self {
            links,
            before,
            after,
            most: 0,
        };
        lines.most = (0..links.len())
            .map(|at| lines.through(at))
            .max()
            .unwrap_or(0);
        lines
    }

    /// 经过某一种配法的，最多有多少分量。
    pub(crate) fn through(&self, at: usize) -> usize {
        (self.before[at] + self.links[at].weight + self.after[at]) as usize
    }

    /// 最好的一条经过哪些配法。
    pub(crate) fn best(&self) -> Vec<usize> {
        let mut chosen: Vec<usize> = Vec::new();
        let (mut gained, mut old_from, mut new_from) = (0, 0, 0);
        for (at, link) in self.links.iter().enumerate() {
            let fits = link.old.start >= old_from && link.new.start >= new_from;
            if fits && self.before[at] == gained && self.through(at) == self.most {
                gained += link.weight;
                (old_from, new_from) = (link.old.end, link.new.end);
                chosen.push(at);
            }
        }
        chosen
    }
}

/// `links` 按旧段、新段的先后排好。
fn choose(old: &[&Item], new: &[&Item], links: &[Link], mut ties: Ties) -> Alignment {
    // 分量是相同的字数。
    let lines = Lines::new(links, old.len(), new.len());
    let chosen = lines.best();
    let by_old = Touching::new(links, |link| link.old, old.len());
    let by_new = Touching::new(links, |link| link.new, new.len());
    for &at in &chosen {
        let link = &links[at];
        let length = |items: &[&Item]| items.iter().map(|item| item.key().len()).sum::<usize>();
        let total = length(&old[link.old.range()]) + length(&new[link.new.range()]);
        let rivals = by_old.of(link.old).iter().chain(by_new.of(link.new));
        for &rival in rivals {
            let other = &links[rival as usize];
            let short = lines.most - lines.through(rival as usize);
            let close = short * 100 <= UNCLEAR_PERCENT * total * 2;
            if close && (other.exact || !link.exact) && link.contradicts(other) {
                ties.tie(link.old.range(), link.new.range());
                ties.tie(other.old.range(), other.new.range());
            }
        }
    }
    let groups: Vec<_> = chosen
        .iter()
        .map(|&at| Group {
            old: links[at].old.range(),
            new: links[at].new.range(),
        })
        .collect();
    let (groups, unclear) = ties.settle(groups);
    Alignment {
        groups,
        unclear,
        ..Default::default()
    }
}

/// 碰到每一段的各有哪些配法。
struct Touching {
    starts: Vec<u32>,
    links: Vec<u32>,
}

impl Touching {
    fn new(links: &[Link], side: impl Fn(&Link) -> Span, length: usize) -> Self {
        let mut starts = vec![0; length + 1];
        for link in links {
            side(link).range().for_each(|at| starts[at + 1] += 1);
        }
        for at in 0..length {
            starts[at + 1] += starts[at];
        }
        let mut next = starts.clone();
        let mut found = vec![0; starts[length] as usize];
        for (number, link) in links.iter().enumerate() {
            for at in side(link).range() {
                found[next[at] as usize] = number as u32;
                next[at] += 1;
            }
        }
        Self {
            starts,
            links: found,
        }
    }

    /// 碰到这几段里任何一段的。
    fn of(&self, span: Span) -> &[u32] {
        let (start, end) = (
            self.starts[span.start as usize],
            self.starts[span.end as usize],
        );
        &self.links[start as usize..end as usize]
    }
}

/// 把互相说不清的段归到一起。
pub(crate) struct Ties {
    parent: Vec<usize>,
    tied: Vec<bool>,
    olds: usize,
}

impl Ties {
    pub(crate) fn new(olds: usize, news: usize) -> Self {
        Self {
            parent: (0..olds + news).collect(),
            tied: vec![false; olds + news],
            olds,
        }
    }

    fn root(&mut self, mut at: usize) -> usize {
        while self.parent[at] != at {
            self.parent[at] = self.parent[self.parent[at]];
            at = self.parent[at];
        }
        at
    }

    /// 这些旧段和这些新段分不清。
    pub(crate) fn tie(
        &mut self,
        old: impl IntoIterator<Item = usize>,
        new: impl IntoIterator<Item = usize>,
    ) {
        let olds = self.olds;
        let mut first = None;
        for at in old.into_iter().chain(new.into_iter().map(|at| at + olds)) {
            let root = self.root(at);
            let target = *first.get_or_insert(root);
            let target = self.root(target);
            // 总是并到编号小的，结果和先后无关。
            let (low, high) = (root.min(target), root.max(target));
            self.parent[high] = low;
            self.tied[low] = true;
        }
    }

    pub(crate) fn has_old(&mut self, at: usize) -> bool {
        let root = self.root(at);
        self.tied[root]
    }

    pub(crate) fn has_new(&mut self, at: usize) -> bool {
        self.has_old(at + self.olds)
    }

    /// 碰到分不清的段的配法也作废，一并归进去。返回剩下的配法和各组分不清的段。
    pub(crate) fn settle(mut self, mut groups: Vec<Group>) -> (Vec<Group>, Vec<Unclear>) {
        loop {
            let count = groups.len();
            groups.retain(|group| {
                let touched = group.old.clone().any(|at| self.has_old(at))
                    || group.new.clone().any(|at| self.has_new(at));
                if touched {
                    self.tie(group.old.clone(), group.new.clone());
                }
                !touched
            });
            if groups.len() == count {
                break;
            }
        }
        let mut place = vec![None; self.parent.len()];
        let mut unclear: Vec<Unclear> = Vec::new();
        for at in 0..self.parent.len() {
            let root = self.root(at);
            if !self.tied[root] {
                continue;
            }
            let number = *place[root].get_or_insert_with(|| {
                unclear.push(Default::default());
                unclear.len() - 1
            });
            if at < self.olds {
                unclear[number].0.push(at);
            } else {
                unclear[number].1.push(at - self.olds);
            }
        }
        (groups, unclear)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 写成 `旧>新`；分不清的前面加问号。
    fn show(old: &[&str], new: &[&str]) -> Vec<String> {
        let items = |texts: &[&str]| -> Vec<Item<'static>> {
            texts
                .iter()
                .map(|text| Item::new(text.to_string().leak()))
                .collect()
        };
        let (old, new) = (items(old), items(new));
        let result = align(
            &old.iter().collect::<Vec<_>>(),
            &new.iter().collect::<Vec<_>>(),
            None,
            None,
            &mut 1_000_000,
        );
        let mut lines: Vec<_> = result
            .groups
            .iter()
            .map(|group| format!("{:?}>{:?}", group.old, group.new))
            .collect();
        lines.extend(
            result
                .unclear
                .iter()
                .map(|(old, new)| format!("?{old:?}>{new:?}")),
        );
        lines
    }

    #[test]
    fn similarity_counts_words_not_punctuation() {
        assert_eq!(show(&["“嗯。”"], &["“不。”"]), Vec::<String>::new());
        assert_eq!(show(&["“嗯。”"], &["「嗯！」"]), ["0..1>0..1"]);
        assert_eq!(show(&["第１２章 归途"], &["第12章归途"]), ["0..1>0..1"]);
        assert_eq!(show(&["＊＊＊"], &["＊＊＊"]), ["0..1>0..1"]);
        assert_eq!(show(&["＊＊＊"], &["———"]), Vec::<String>::new());
    }

    #[test]
    fn sixty_percent_is_the_line() {
        // 五字对五字，三字相同，正好六成。
        assert_eq!(show(&["天地人和同"], &["天地人你我"]), ["0..1>0..1"]);
        assert_eq!(
            show(&["天地人和同一"], &["天地人你我他"]),
            Vec::<String>::new()
        );
    }

    #[test]
    fn order_settles_look_alikes_only_when_it_can() {
        let (one, two) = ("“好。”他点点头说。", "“好。”她点点头说。");
        assert_eq!(show(&[one, two], &[one, two]), ["0..1>0..1", "1..2>1..2"]);
        assert_eq!(
            show(&["一样的话", "一样的话"], &["一样的话"]),
            ["?[0, 1]>[0]"]
        );
        assert_eq!(
            show(
                &["夜里下起了大雨来", "一样的话"],
                &["一样的话", "夜里下起了大雨", "一样的话"]
            ),
            ["0..1>1..2", "1..2>2..3"]
        );
    }

    #[test]
    fn an_exact_copy_beats_a_look_alike() {
        assert_eq!(
            show(
                &["他站在门口等了很久"],
                &["他站在门口等了好久", "他站在门口等了很久"]
            ),
            ["0..1>1..2"]
        );
    }

    #[test]
    fn a_new_neighbour_is_not_a_piece() {
        assert_eq!(
            show(
                &["他沿着河边慢慢走回家去，天已经黑了。"],
                &["他沿着河边慢慢走回家去，天早已黑了。", "屋里没有点灯。"]
            ),
            ["0..1>0..1"]
        );
        assert_eq!(
            show(
                &["他沿着河边慢慢走回家去。屋里没有点灯。"],
                &["他沿着河边慢慢走回家去。", "屋里没有点灯。"]
            ),
            ["0..1>0..2"]
        );
        assert_eq!(
            show(
                &["他沿着河边慢慢走回家去。", "屋里没有点灯。"],
                &["他沿着河边慢慢走回家去，屋里没有点灯。"]
            ),
            ["0..2>0..1"]
        );
    }
}
