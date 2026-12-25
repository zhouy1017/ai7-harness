//! 两串文字按先后配对：段落和句子共用。
//!
//! 先列出所有够像的配法（一对一、一拆多、多并一），再挑出先后不交叉、相同的字最多的一组。
//! 换一种配法也差不多好的，不挑，归到“分不清”。全程用整数比较，不用小数，也不依赖哈希表的次序。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use crate::{
    diff::matching,
    tuning::{EXACT_COUNT_WORK, MAX_PIECES, MAX_REPEATS, SIMILAR_PERCENT, UNCLEAR_PERCENT},
};

/// 待配的一段或一句。
pub(crate) struct Item<'a> {
    pub(crate) text: &'a str,
    /// 用来比较的字：只留文字和数字，全角字母数字换成半角。一个都没有时（如“＊＊＊”）留全部，只认逐字相同。
    key: Vec<char>,
    sorted: Vec<char>,
    wordless: bool,
}

impl<'a> Item<'a> {
    pub(crate) fn new(text: &'a str) -> Self {
        let mut key: Vec<char> = letters(text).collect();
        let wordless = key.is_empty();
        if wordless {
            key = text.chars().collect();
        }
        let mut sorted = key.clone();
        sorted.sort_unstable();
        Self {
            text,
            key,
            sorted,
            wordless,
        }
    }

    /// 相连的几段合起来，只用来比较。
    pub(crate) fn joined(items: &[Item]) -> Item<'static> {
        let key: Vec<char> = items.iter().flat_map(|item| &item.key).copied().collect();
        let mut sorted = key.clone();
        sorted.sort_unstable();
        Item {
            text: "",
            key,
            sorted,
            wordless: items.iter().all(|item| item.wordless),
        }
    }

    /// 只留文字和数字；一个都没有时是全部。
    pub(crate) fn key(&self) -> &[char] {
        &self.key
    }

    /// 有多少个字，不算标点和空白。
    pub(crate) fn words(&self) -> usize {
        if self.wordless { 0 } else { self.key.len() }
    }
}

/// 只留文字和数字，全角字母数字换成半角。
pub(crate) fn letters(text: &str) -> impl Iterator<Item = char> {
    text.chars().map(half_width).filter(|c| c.is_alphanumeric())
}

pub(crate) fn half_width(c: char) -> char {
    match c {
        '\u{FF01}'..='\u{FF5E}' => char::from_u32(u32::from(c) - 0xFEE0).unwrap_or(c),
        _ => c,
    }
}

/// 一组对应：旧的几段对新的几段，至少有一边只有一段。
#[derive(Debug, Clone, PartialEq, Eq)]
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
}

/// `old_break`、`new_break` 是接起来的两截之间的分界，拆段并段不跨过它。
pub(crate) fn align(
    old: &[&Item],
    new: &[&Item],
    old_break: Option<usize>,
    new_break: Option<usize>,
) -> Alignment {
    if old.is_empty() || new.is_empty() {
        return Alignment::default();
    }
    let mut links = Vec::new();
    single(old, new, &mut links);
    divided(old, new, new_break, |one, many, weight| {
        links.push(Link::new(one..one + 1, many, weight));
    });
    divided(new, old, old_break, |one, many, weight| {
        links.push(Link::new(many, one..one + 1, weight));
    });
    links.sort_by_key(|link| (link.old.start, link.new.start, link.old.end, link.new.end));
    choose(old, new, &links)
}

struct Link {
    old: Range<usize>,
    new: Range<usize>,
    /// 相同字数的四倍（两边各算一次，再放大一倍），逐字相同的再加一。
    weight: usize,
    exact: bool,
}

impl Link {
    fn new(old: Range<usize>, new: Range<usize>, same: usize) -> Self {
        Self {
            old,
            new,
            weight: same * 4,
            exact: false,
        }
    }

    /// 另一种说法和这一种矛盾：同一段给了不同的去处。只是少认了一小段的不算矛盾。
    fn contradicts(&self, other: &Link) -> bool {
        let shares = |a: &Range<usize>, b: &Range<usize>| a.start < b.end && b.start < a.end;
        let within = |a: &Range<usize>, b: &Range<usize>| b.start <= a.start && a.end <= b.end;
        shares(&self.old, &other.old) && !within(&other.new, &self.new)
            || shares(&self.new, &other.new) && !within(&other.old, &self.old)
    }
}

/// 测试里数比较了多少次，用来看比较次数随段落数怎样涨。正式程序里什么也不做。
pub(crate) fn count_work(_times: usize) {
    #[cfg(test)]
    WORK.set(WORK.get() + _times);
}

#[cfg(test)]
thread_local! {
    pub(crate) static WORK: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn similar_enough(same: usize, total: usize) -> bool {
    2 * same * 100 >= SIMILAR_PERCENT * total
}

fn mostly_from(same: usize, piece: usize) -> bool {
    same * 100 >= SIMILAR_PERCENT * piece
}

/// 不看次序时最多能有几个字相同，用来先筛掉明显不像的。
fn shared(a: &[char], b: &[char]) -> usize {
    count_work(1);
    let (mut i, mut j, mut same) = (0, 0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                same += 1;
                i += 1;
                j += 1;
            }
        }
    }
    same
}

/// 数一段文字和别的文字按先后最多有几个字相同（最长公共子序列的长度）。
///
/// 一个机器字一次算 64 个字。对方可以分几截喂进来，每喂一截都能问一次结果。
pub(crate) struct Counter {
    /// 每种字在 `masks` 里从哪里开始，`None` 是这一段里没有。
    places: HashMap<char, usize>,
    /// 每种字出现在哪些位置，一位一个字。
    masks: Vec<u64>,
    /// 还没有配上的位置是 1。
    open: Vec<u64>,
}

impl Counter {
    fn new(key: &[char]) -> Self {
        let width = key.len().div_ceil(64);
        let mut places = HashMap::new();
        let mut masks = Vec::new();
        for (at, &c) in key.iter().enumerate() {
            let place = *places.entry(c).or_insert_with(|| {
                masks.resize(masks.len() + width, 0);
                masks.len() - width
            });
            masks[place + at / 64] |= 1 << (at % 64);
        }
        Self {
            places,
            masks,
            open: vec![u64::MAX; width],
        }
    }

    fn restart(&mut self) {
        self.open.fill(u64::MAX);
    }

    fn feed(&mut self, key: &[char]) {
        for c in key {
            let Some(&place) = self.places.get(c) else {
                continue;
            };
            let mut carry = false;
            for (open, mask) in self.open.iter_mut().zip(&self.masks[place..]) {
                let (sum, first) = open.overflowing_add(*open & mask);
                let (sum, second) = sum.overflowing_add(u64::from(carry));
                carry = first || second;
                *open = sum | (*open & !mask);
            }
        }
    }

    fn same(&self) -> usize {
        // 末尾用不到的位一直是 1，不会算进来。
        let closed: u32 = self.open.iter().map(|open| open.count_zeros()).sum();
        closed as usize
    }
}

/// 两段按先后有几个字相同。`counter` 由调用方留着，同一个 `one` 连着比几段时不用重建；换了 `one` 要清空。
pub(crate) fn same_in_order(counter: &mut Option<Counter>, one: &Item, other: &Item) -> usize {
    count_work(1);
    if one.key.len().saturating_mul(other.key.len()) > EXACT_COUNT_WORK {
        let blocks = matching(&one.key, &other.key);
        return blocks.iter().map(|block| block.2).sum();
    }
    let counter = counter.get_or_insert_with(|| Counter::new(&one.key));
    counter.restart();
    counter.feed(&other.key);
    counter.same()
}

/// 不看次序时两段最多能有几个字相同。
pub(crate) fn most_in_common(one: &Item, other: &Item) -> usize {
    shared(&one.sorted, &other.sorted)
}

/// 两段够不够像（[`SIMILAR_PERCENT`]，还要有两个连着的字相同），够的返回按先后有几个字相同。
pub(crate) fn alike(one: &Item, other: &Item) -> Option<usize> {
    let total = one.key.len() + other.key.len();
    if one.wordless
        || other.wordless
        || !similar_enough(one.key.len().min(other.key.len()), total)
        || !similar_enough(most_in_common(one, other), total)
    {
        return None;
    }
    let same = same_in_order(&mut None, one, other);
    let twos: HashSet<&[char]> = one.key.windows(2).collect();
    let linked = one.key == other.key || other.key.windows(2).any(|two| twos.contains(two));
    (similar_enough(same, total) && linked).then_some(same)
}

/// 按“连着的两个字”找可能像的段。没有任何两个连着的字相同的，不算像。
pub(crate) struct Pairs(HashMap<(char, char), Vec<usize>>);

impl Pairs {
    pub(crate) fn new(items: &[&Item]) -> Self {
        let mut index: HashMap<_, Vec<usize>> = HashMap::new();
        for (number, item) in items.iter().enumerate() {
            if item.wordless {
                continue;
            }
            for two in item.key.windows(2) {
                let found = index.entry((two[0], two[1])).or_default();
                if found.last() != Some(&number) {
                    found.push(number);
                }
            }
        }
        Self(index)
    }

    /// `item` 里每一种“连着的两个字”各出现在哪些段，短的在前。
    pub(crate) fn lists(&self, item: &Item) -> Vec<&[usize]> {
        let mut twos: Vec<_> = item.key.windows(2).map(|two| (two[0], two[1])).collect();
        twos.sort_unstable();
        twos.dedup();
        let lists = twos.iter().filter_map(|two| self.0.get(two));
        let mut lists: Vec<_> = lists.map(Vec::as_slice).collect();
        lists.sort_by_key(|list| list.len());
        lists
    }

    /// 按先后列出和 `item` 有两字相连相同的段。`seen` 由调用方备好，长度等于段数，初值为空。
    fn near(&self, item: &Item, number: usize, seen: &mut [Option<usize>]) -> Vec<usize> {
        let mut found = Vec::new();
        if !item.wordless {
            for two in item.key.windows(2) {
                let list = self.0.get(&(two[0], two[1]));
                count_work(list.map_or(0, Vec::len));
                for &other in list.into_iter().flatten() {
                    if seen[other] != Some(number) {
                        seen[other] = Some(number);
                        found.push(other);
                    }
                }
            }
            found.sort_unstable();
        }
        found
    }
}

/// 一对一。
fn single(old: &[&Item], new: &[&Item], links: &mut Vec<Link>) {
    let mut same_key: HashMap<&[char], (usize, Vec<usize>)> = HashMap::new();
    for (number, item) in new.iter().enumerate() {
        same_key.entry(&item.key).or_default().1.push(number);
    }
    for item in old {
        if let Some((count, _)) = same_key.get_mut(item.key.as_slice()) {
            *count += 1;
        }
    }
    let pairs = Pairs::new(new);
    let mut seen = vec![None; new.len()];
    for (at, item) in old.iter().enumerate() {
        if let Some((count, found)) = same_key.get(item.key.as_slice())
            && count * found.len() <= MAX_REPEATS
        {
            for &other in found {
                let exact = item.text == new[other].text;
                if exact || !item.wordless {
                    let mut link = Link::new(at..at + 1, other..other + 1, item.key.len());
                    link.weight += usize::from(exact);
                    link.exact = exact;
                    links.push(link);
                }
            }
        }
        let mut counter = None;
        for other in pairs.near(item, at, &mut seen) {
            let candidate = new[other];
            let total = item.key.len() + candidate.key.len();
            let most = item.key.len().min(candidate.key.len());
            if item.key == candidate.key
                || !similar_enough(most, total)
                || !similar_enough(shared(&item.sorted, &candidate.sorted), total)
            {
                continue;
            }
            let same = same_in_order(&mut counter, item, candidate);
            if similar_enough(same, total) {
                links.push(Link::new(at..at + 1, other..other + 1, same));
            }
        }
    }
}

/// `ones` 里的一段对 `many` 里相连的几段。
fn divided(
    ones: &[&Item],
    many: &[&Item],
    wall: Option<usize>,
    mut found: impl FnMut(usize, Range<usize>, usize),
) {
    let pairs = Pairs::new(many);
    let mut seen = vec![None; many.len()];
    for (at, one) in ones.iter().enumerate() {
        let mut starts = pairs.near(one, at, &mut seen);
        // 只有一个字的段没有“连着的两个字”，由它后面那段带出来。
        let short: Vec<_> = starts
            .iter()
            .filter_map(|start| start.checked_sub(1))
            .filter(|&start| many[start].key.len() == 1)
            .collect();
        starts.extend(short);
        starts.sort_unstable();
        starts.dedup();
        let mut counter = Counter::new(&one.key);
        for start in starts {
            counter.restart();
            let mut key = Vec::new();
            for end in start + 1..=many.len().min(start + MAX_PIECES) {
                let piece = many[end - 1];
                if piece.wordless
                    || (end - 1 > start && wall == Some(end - 1))
                    || !mostly_from(shared(&one.sorted, &piece.sorted), piece.key.len())
                {
                    break;
                }
                key.extend_from_slice(&piece.key);
                let total = one.key.len() + key.len();
                let small = one.key.len().saturating_mul(key.len()) <= EXACT_COUNT_WORK;
                if key.len() > one.key.len() && !similar_enough(one.key.len(), total) {
                    break;
                }
                if small {
                    counter.feed(&piece.key);
                }
                let most = if small {
                    counter.same()
                } else {
                    one.key.len().min(key.len())
                };
                if end - start < 2 || !similar_enough(most, total) {
                    continue;
                }
                if let Some(same) = pieces_match(&one.key, &key, &many[start..end]) {
                    found(at, start..end, same);
                }
            }
        }
    }
}

/// 合起来够像，而且每一小段都确实出自这一段，才算拆开的。返回相同的字数。
fn pieces_match(one: &[char], joined: &[char], pieces: &[&Item]) -> Option<usize> {
    let blocks = matching(one, joined);
    let mut start = 0;
    for piece in pieces {
        let end = start + piece.key.len();
        let same = blocks
            .iter()
            .map(|&(_, at, len)| end.min(at + len).saturating_sub(start.max(at)))
            .sum();
        if !mostly_from(same, piece.key.len()) {
            return None;
        }
        start = end;
    }
    let same = blocks.iter().map(|block| block.2).sum();
    similar_enough(same, one.len() + joined.len()).then_some(same)
}

/// 每一种配法之前最多能攒下多少：旧段和新段都排在它前面、先后不交叉的一组里，相同的字最多有多少。
///
/// `spans` 是 `(旧起, 旧止, 新起, 新止, 分量)`。
fn best_before(spans: &[(usize, usize, usize, usize, usize)], width: usize) -> Vec<usize> {
    let mut by_start: Vec<_> = (0..spans.len()).collect();
    let mut by_end = by_start.clone();
    by_start.sort_by_key(|&at| spans[at].0);
    by_end.sort_by_key(|&at| spans[at].1);
    let mut best = vec![0; spans.len()];
    let mut tree = vec![0; width + 2];
    let mut ended = by_end.into_iter().peekable();
    for at in by_start {
        while let Some(done) = ended.next_if(|&done| spans[done].1 <= spans[at].0) {
            let total = best[done] + spans[done].4;
            let mut slot = spans[done].3 + 1;
            while slot < tree.len() {
                tree[slot] = total.max(tree[slot]);
                slot += slot.isolate_lowest_one();
            }
        }
        let mut slot = spans[at].2 + 1;
        while slot > 0 {
            best[at] = tree[slot].max(best[at]);
            slot -= slot.isolate_lowest_one();
        }
    }
    best
}

fn choose(old: &[&Item], new: &[&Item], links: &[Link]) -> Alignment {
    let (height, width) = (old.len(), new.len());
    let spans: Vec<_> = links
        .iter()
        .map(|l| (l.old.start, l.old.end, l.new.start, l.new.end, l.weight))
        .collect();
    let mirrored: Vec<_> = spans
        .iter()
        .map(|s| (height - s.1, height - s.0, width - s.3, width - s.2, s.4))
        .collect();
    let before = best_before(&spans, width);
    let after = best_before(&mirrored, width);
    // 用上某一种配法时，整体最多有多少字相同。
    let through: Vec<_> = (0..links.len())
        .map(|at| before[at] + links[at].weight + after[at])
        .collect();
    let Some(&most) = through.iter().max() else {
        return Alignment::default();
    };

    let mut chosen: Vec<usize> = Vec::new();
    let (mut gained, mut old_from, mut new_from) = (0, 0, 0);
    for (at, link) in links.iter().enumerate() {
        let fits = link.old.start >= old_from && link.new.start >= new_from;
        if fits && before[at] == gained && through[at] == most {
            gained += link.weight;
            (old_from, new_from) = (link.old.end, link.new.end);
            chosen.push(at);
        }
    }

    let mut by_old = vec![Vec::new(); height];
    let mut by_new = vec![Vec::new(); width];
    for (at, link) in links.iter().enumerate() {
        by_old[link.old.clone()]
            .iter_mut()
            .for_each(|list| list.push(at));
        by_new[link.new.clone()]
            .iter_mut()
            .for_each(|list| list.push(at));
    }
    let mut ties = Ties::new(height, width);
    for &at in &chosen {
        let link = &links[at];
        let length = |items: &[&Item]| items.iter().map(|item| item.key.len()).sum::<usize>();
        let total = length(&old[link.old.clone()]) + length(&new[link.new.clone()]);
        let rivals = by_old[link.old.clone()]
            .iter()
            .chain(&by_new[link.new.clone()])
            .flatten();
        for &rival in rivals {
            let other = &links[rival];
            let close = (most - through[rival]) * 100 <= UNCLEAR_PERCENT * total * 2;
            if close && (other.exact || !link.exact) && link.contradicts(other) {
                ties.tie(link.old.clone(), link.new.clone());
                ties.tie(other.old.clone(), other.new.clone());
            }
        }
    }
    let groups: Vec<_> = chosen
        .iter()
        .map(|&at| Group {
            old: links[at].old.clone(),
            new: links[at].new.clone(),
        })
        .collect();
    let (groups, unclear) = ties.settle(groups);
    Alignment { groups, unclear }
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

    #[test]
    fn counting_agrees_with_the_textbook_method() {
        let mut seed = 7_u32;
        let mut text = |length: usize| -> Vec<char> {
            (0..length)
                .map(|_| {
                    seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    char::from(b'a' + (seed >> 24) as u8 % 6)
                })
                .collect()
        };
        for (left, right) in [
            (1, 1),
            (5, 9),
            (63, 70),
            (64, 64),
            (65, 40),
            (130, 200),
            (3, 0),
        ] {
            let (one, two) = (text(left), text(right));
            let mut row = vec![0; right + 1];
            for a in &one {
                let mut corner = 0;
                for (at, b) in two.iter().enumerate() {
                    let above = row[at + 1];
                    row[at + 1] = if a == b {
                        corner + 1
                    } else {
                        above.max(row[at])
                    };
                    corner = above;
                }
            }
            let mut counter = Counter::new(&one);
            counter.feed(&two[..right / 2]);
            counter.feed(&two[right / 2..]);
            assert_eq!(counter.same(), row[right], "{left} {right}");
        }
    }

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
