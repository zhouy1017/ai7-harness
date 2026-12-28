//! 有一批近似副本时，恰好消失的原段不能静默改挂在副本上。
//! 在返稿自身检索，不需要知道作者的操作。相同片段要逐字核实，并要求另一端有实际的段界。

use crate::{
    align::{Group, Ties},
    like::Item,
    quick::QuickMap,
    tuning::{
        COINCIDENCE_CHARS, COURSE_CHARS, MAX_PIECES, MAX_WITNESS_CHARS, MOVED_CHARS, MOVED_PERCENT,
        SIMILAR_PERCENT, SWAP_REACH,
    },
};
use std::ops::Range;

const N: usize = COINCIDENCE_CHARS;
struct Stream {
    text: Vec<char>,
    edges: Vec<usize>,
    hits: QuickMap<[char; N], Vec<usize>>,
}

fn clues(key: &[char]) -> impl Iterator<Item = (usize, [char; N])> + '_ {
    let last = key.len().saturating_sub(N);
    [0, last / 2, last]
        .into_iter()
        .filter_map(move |at| Some((at, key.get(at..at + N)?.try_into().ok()?)))
}

impl Stream {
    fn new<'a>(
        items: &[Item],
        lost: impl Iterator<Item = &'a [char]>,
        candidates: impl Iterator<Item = &'a Range<usize>>,
    ) -> Option<Self> {
        let mut text = Vec::new();
        let mut edges = vec![0];
        for p in items {
            text.extend_from_slice(p.key());
            edges.push(text.len());
        }
        let mut index = Self {
            text,
            edges,
            hits: QuickMap::default(),
        };
        let parts = (0..items.len()).map(|i| i..i + 1);
        let joined = candidates.filter(|s| s.len() > 1).cloned();
        for range in parts.chain(joined) {
            if let Some((_, word)) = index.middle(&range) {
                if index.hits.len() >= MAX_WITNESS_CHARS {
                    return None;
                }
                index.hits.entry(word).or_default();
            }
        }

        for key in lost {
            for (_, word) in clues(key) {
                if index.hits.len() >= MAX_WITNESS_CHARS {
                    return None;
                }
                index.hits.entry(word).or_default();
            }
        }
        for (i, s) in index.text.array_windows::<N>().enumerate() {
            if let Some(places) = index.hits.get_mut(s)
                && places.len() <= SWAP_REACH
            {
                places.push(i);
            }
        }
        Some(index)
    }

    fn span(&self, rows: &Range<usize>) -> Range<usize> {
        self.edges[rows.start]..self.edges[rows.end]
    }

    fn middle(&self, rows: &Range<usize>) -> Option<(usize, [char; N])> {
        let whole = self.span(rows);
        if whole.len() < MOVED_CHARS {
            return None;
        }
        let i = whole.start + (whole.len() - N) / 2;
        Some((i, self.text[i..i + N].try_into().unwrap()))
    }

    /// 在完整的字符流里查找丢了段界的行，也包括少量等长改字的情况。
    /// 三个位置分别查，常见片段不展开。按原字逐一复核，一个位置最多核八次。
    fn find(&self, key: &[char], mut visit: impl FnMut(Range<usize>, usize)) {
        let mut previous = Vec::new();
        for (offset, word) in clues(key) {
            let Some(hits) = self.hits.get(&word) else {
                continue;
            };
            if hits.len() > SWAP_REACH {
                continue;
            }
            for &hit in hits {
                let Some(start) = hit.checked_sub(offset) else {
                    continue;
                };
                let end = start + key.len();
                if end > self.text.len() || previous.contains(&start) {
                    continue;
                }
                previous.push(start);
                let content = &self.text[start..end];
                let same = content.iter().zip(key).filter(|(x, y)| x == y).count();
                if same * 100 < key.len() * MOVED_PERCENT {
                    continue;
                }
                // 头尾可能新添了字。把相同部分对齐后，不能靠补齐长度
                // 拉进恰好贴着窗口、却没贡献一个相同字的邻段。
                let matching = || content.iter().zip(key);
                let first = matching().position(|(x, y)| x == y).unwrap();
                let last = matching().rposition(|(x, y)| x == y).unwrap() + 1;
                let mut a = self.edges.partition_point(|&p| p <= start + first) - 1;
                let mut b = self.edges.partition_point(|&p| p < start + last);
                // 保留下来的短头、短尾本身也可能多了字。它在邻段的另一头
                // 确实占大半时，要把这个拆出去的小段也交给编辑看。
                if first >= 2 && a > 0 && self.edges[a] == start + first {
                    let head = &self.text[self.edges[a - 1]..self.edges[a]];
                    if first * 100 >= head.len() * SIMILAR_PERCENT
                        && head.starts_with(&key[..first])
                    {
                        a -= 1
                    }
                }
                let tail = key.len() - last;
                if tail >= 2 && b + 1 < self.edges.len() && self.edges[b] == start + last {
                    let foot = &self.text[self.edges[b]..self.edges[b + 1]];
                    if tail * 100 >= foot.len() * SIMILAR_PERCENT && foot.ends_with(&key[last..]) {
                        b += 1
                    }
                }
                visit(a..b, start);
            }
        }
    }

    // 已配上的一段，不能仅凭和相邻段碰巧撞上一个字就改判为拆并。
    // 有真正的单字跨界时，仍由 reflow 使用两侧连续同文来核对。
    fn spills(&self, key: &[char], start: usize, here: &Range<usize>, rows: &Range<usize>) -> bool {
        if rows.end <= here.start || rows.start >= here.end {
            return true;
        }
        let span = self.span(here);
        let end = start + key.len();
        let evidence = |lo: usize, hi: usize| {
            hi.saturating_sub(lo) >= 2
                && self.text[lo..hi]
                    .windows(2)
                    .zip(key[lo - start..hi - start].windows(2))
                    .any(|(x, y)| x == y)
        };
        (rows.start >= here.start || evidence(start, span.start.min(end)))
            && (rows.end <= here.end || evidence(start.max(span.end), end))
    }

    /// 独有的几个词只能用来找位置。已有配法时，另一处须整段也足够像，
    /// 不能让书后两处短引文争走正文的批注。
    fn plausible(&self, key: &[char], rows: &Range<usize>) -> bool {
        let other = &self.text[self.span(rows)];
        let longest = key.len().max(other.len());
        if key.len().min(other.len()) * 100 < longest * SIMILAR_PERCENT {
            return false;
        }
        let same: usize = crate::diff::bounded_matches(key, other)
            .iter()
            .map(|m| m.2)
            .sum();
        same * 100 >= longest * SIMILAR_PERCENT
    }

    /// 一枚少见的连续片段作索引。向两端核实到实际段界，另一处是一段或几段
    /// 完整的文字，且这里多出了一小截。没有别处、过于常见或有多个来源就不单选。
    fn shorter(&self, rows: &Range<usize>) -> Option<Range<usize>> {
        let (own, word) = self.middle(rows)?;
        let hits = self.hits.get(&word)?;
        if !(2..=SWAP_REACH).contains(&hits.len()) {
            return None;
        }
        let full = self.span(rows);
        let mut other = None;
        for &at in hits {
            if full.contains(&at) {
                continue;
            }
            let mut left = at;
            while left > 0
                && at - left < own - full.start
                && self.text[left - 1] == self.text[own - (at - left) - 1]
            {
                left -= 1;
            }
            let mut right = at + N;
            while right < self.text.len()
                && right - at < full.end - own
                && self.text[right] == self.text[own + right - at]
            {
                right += 1;
            }
            let start = self.edges.partition_point(|&p| p < left);
            let end = self.edges.partition_point(|&p| p <= right) - 1;
            if start >= end || end - start > MAX_PIECES || (start < rows.end && end > rows.start) {
                continue;
            }
            let length = self.edges[end] - self.edges[start];
            if length >= full.len() || length * 100 < full.len() * MOVED_PERCENT {
                continue;
            }
            if other.as_ref().is_some_and(|r| r != &(start..end)) {
                return None;
            }
            other = Some(start..end);
        }
        other
    }
}

/// 对面可能抄了许多份，或者一段中间既加字又删字。按本方的段建索引，
/// 扫过对面一次即可，不把所有重文展开成一个乘积。只补候选，绝不据此发号。
fn traces(
    items: &[Item],
    missing: &[usize],
    stream: &Stream,
    mut visit: impl FnMut(usize, Range<usize>, Range<usize>),
) {
    const W: usize = COURSE_CHARS;
    if missing.is_empty() {
        return;
    }
    let mut distinct: QuickMap<[char; W], Option<(usize, usize)>> = QuickMap::default();
    // 在空间预算内滑动一字收集线索，避免固定步长碰巧总落在被改的字上。
    let length: usize = missing.iter().map(|&i| items[i].words()).sum();
    let stride = length.div_ceil(MAX_WITNESS_CHARS).clamp(1, W);
    for &i in missing {
        for (k, word) in items[i]
            .key()
            .array_windows::<W>()
            .enumerate()
            .step_by(stride)
        {
            if distinct.len() >= MAX_WITNESS_CHARS {
                return;
            }
            distinct
                .entry(*word)
                .and_modify(|v| *v = None)
                .or_insert(Some((i, k)));
        }
    }
    // 查全稿，不能把其他段已经用过的字串当作某个缺口独有的证据。
    for (i, item) in items.iter().enumerate() {
        for (k, gram) in item.key().array_windows::<W>().enumerate() {
            if let Some(slot) = distinct.get_mut(gram)
                && *slot != Some((i, k))
            {
                *slot = None;
            }
        }
    }
    // 只用互不重叠、在索引中只出现一次的字串。次序、间距和覆盖都要对上。
    #[derive(Default, Clone, Copy)]
    struct Trail {
        from: usize,
        at: usize,
        last: usize,
        count: usize,
    }
    let mut trails = vec![Trail::default(); items.len()];
    for (at, word) in stream.text.array_windows::<W>().enumerate() {
        let Some(&Some((i, k))) = distinct.get(word) else {
            continue;
        };
        let n = items[i].words();
        let t = &mut trails[i];
        if t.count == 0
            || k <= t.last
            || (k - t.from).abs_diff(at - t.at) * 100 > n * (100 - MOVED_PERCENT)
        {
            *t = Trail {
                from: k,
                at,
                last: k,
                count: 1,
            };
            continue;
        }
        if k - t.last < W {
            continue;
        }
        t.count += 1;
        t.last = k;
        if (k + W - t.from) * 100 >= n * SIMILAR_PERCENT
            && t.count * W * 100 >= n * (100 - MOVED_PERCENT)
        {
            let first = stream.edges.partition_point(|&p| p <= t.at) - 1;
            let end = stream.edges.partition_point(|&p| p < at + W);
            // 若原段已并进长段，按首尾线索延伸到原段应有的大小。
            // 两端各多看少量可能的插字，不对整条长段反复作逐字比对。
            let extra = n * (100 - MOVED_PERCENT) / 100;
            let low = t.at.saturating_sub(t.from + extra).max(stream.edges[first]);
            let high = (at + n - k + extra).min(stream.edges[end]);
            visit(i, first..end, low..high);
            t.count = 0;
        }
    }
}

/// 候选两边仍有副本，且短版在同一处按相同次序出现。若两条证据都在
/// 一侧，还要有原文的相邻位置作证。不要越过另一段已认准的原文凑两条。
fn surrounded(
    i: usize,
    rows: &Range<usize>,
    copies: &[Option<Range<usize>>],
    fixed: &[Option<usize>],
) -> bool {
    let before = rows.start.saturating_sub(SWAP_REACH);
    let after = (rows.end + SWAP_REACH).min(copies.len());
    let mut last: Option<(usize, usize, bool)> = None;
    for at in (before..rows.start).chain(rows.end..after) {
        let Some(other) = &copies[at] else {
            if fixed[at].is_some() {
                if at >= rows.end {
                    break;
                }
                last = None;
            }
            continue;
        };
        if other.start < rows.end && other.end > rows.start {
            continue;
        }
        let near = fixed[other.start]
            .is_some_and(|k| k.abs_diff(i) <= SWAP_REACH && (k < i) == (at < rows.start));
        if let Some((previous, end, source)) = last
            && other.start >= end
            && other.start - end <= SWAP_REACH
            && ((previous < rows.start && at >= rows.end) || (source && near))
        {
            // 两条在前面的证据和当前段之间也不能跨过已认准的段。
            if at >= rows.end || fixed[at + 1..rows.start].iter().all(Option::is_none) {
                return true;
            }
        }
        last = Some((at, other.end, near));
    }
    false
}

fn held_in_place(i: usize, rows: &Range<usize>, fixed: &[Option<usize>]) -> bool {
    let left = rows.start.checked_sub(1).and_then(|k| fixed[k]);
    let right = fixed.get(rows.end).copied().flatten();
    left.is_some_and(|x| x + 1 == i) || right == Some(i + 1)
}
/// 两处摘录都保留了原段独有的字。既要核对摘录里面也改了字的情形，
/// 也要考虑两边各自漏掉了几行。只比较近邻两处证据之间的小段，不把整块连成一组。
fn competitors(
    current: &[Option<Range<usize>>],
    other: &[Option<Range<usize>>],
    fixed: &[Option<usize>],
    used: &[bool],
    mut hold: impl FnMut(usize, Range<usize>),
) {
    let starts: Vec<_> = current.iter().flatten().map(|r| r.start).collect();
    let mut ordered = vec![false; current.len()];
    let active = current.iter().enumerate().filter(|(_, r)| r.is_some());
    for ((i, _), ok) in active.zip(crate::pair::longest_rise(&starts)) {
        ordered[i] = ok;
    }
    let mut prior = None;
    for (i, item) in other.iter().enumerate() {
        let (Some(right), Some(copy)) = (&current[i], item) else {
            continue;
        };
        let Some((k, left, first)): Option<(usize, &Range<usize>, &Range<usize>)> =
            prior.replace((i, right, copy))
        else {
            continue;
        };
        // 两组都须前后相接、同序，两个片段互不相交。
        if i - k > SWAP_REACH
            || first.end > copy.start
            || copy.start - first.end > SWAP_REACH
            || left.end > right.start
            || right.start - left.end > SWAP_REACH
            || !(copy.end <= left.start || right.end <= first.start)
        {
            continue;
        }
        let gap = first.end..copy.start;
        let intact = ordered[k] && ordered[i] && gap.len() == right.start - left.end;
        for h in k..=i {
            let Some(here) = &current[h] else { continue };
            if !(left.start..right.end).contains(&here.start) {
                continue;
            }
            // 正文仍按原序完整保留，附录重抄一份，不牵连已认准的原文。
            if intact && ordered[h] && fixed[here.start].is_some() {
                continue;
            }
            hold(h, here.clone());
            if let Some(also) = &other[h] {
                hold(h, also.clone());
            } else if !gap.is_empty() && !used[gap.clone()].contains(&true) {
                hold(h, gap.clone());
            }
        }
    }
}

pub(crate) fn check(old: &[Item], new: &[Item], groups: &[Group], ties: &mut Ties) {
    for reverse in [false, true] {
        let (a, b) = if reverse { (new, old) } else { (old, new) };
        let ranges = |g: &Group| {
            if reverse {
                (g.new.clone(), g.old.clone())
            } else {
                (g.old.clone(), g.new.clone())
            }
        };
        let mut fixed = vec![None; b.len()];
        let mut possible = Vec::new();
        let mut located = vec![false; a.len()];
        let mut used = vec![false; b.len()];
        let mut current = vec![None; a.len()];
        for g in groups {
            let (one, many) = ranges(g);
            located[one.clone()].fill(true);
            used[many.clone()].fill(true);
            if one.len() != 1 {
                continue;
            }
            let i = one.start;
            current[i] = Some(many.clone());
            if many.len() == 1 && a[i].key() == b[many.start].key() {
                fixed[many.start] = Some(i);
            }
            if a[i].words() >= MOVED_CHARS {
                possible.push((i, many));
            }
        }
        possible.retain(|(i, rows)| {
            !held_in_place(*i, rows, &fixed) || rows.len() != 1 || fixed[rows.start].is_none()
        });
        let lost: Vec<_> = a
            .iter()
            .enumerate()
            .filter(|(i, item)| !located[*i] && item.words() >= MOVED_CHARS)
            .map(|(i, _)| i)
            .collect();
        if possible.is_empty() && lost.is_empty() {
            continue;
        }
        let Some(stream) = Stream::new(
            b,
            lost.iter()
                .map(|&i| a[i].key())
                .chain(possible.iter().map(|(i, _)| a[*i].key())),
            possible.iter().map(|(_, range)| range),
        ) else {
            continue;
        };

        let mut hold = |i, rows: Range<usize>| {
            if reverse {
                ties.tie(rows, [i])
            } else {
                ties.tie([i], rows)
            }
        };
        for &i in &lost {
            stream.find(a[i].key(), |r, _| {
                if fixed[r.clone()].iter().all(Option::is_none) {
                    hold(i, r)
                }
            });
        }
        // 不仅找没配上的段。配到一个改写版时，另一处尚未分配的改写也可能是原件。
        let mut other = vec![None; a.len()];
        let mut search = lost;
        if used.contains(&false) {
            let mut unused = QuickMap::default();
            for (j, item) in b.iter().enumerate() {
                if !used[j] && item.words() >= N {
                    unused
                        .entry(item.key())
                        .and_modify(|v| *v = None)
                        .or_insert(Some(j));
                }
            }
            for (j, &known) in fixed.iter().enumerate() {
                if let Some(i) = known
                    && let Some(&Some(k)) = unused.get(b[j].key())
                {
                    other[i] = Some(k..k + 1);
                }
            }
            for (i, r) in &possible {
                if a[*i].key() != &stream.text[stream.span(r)] {
                    search.push(*i);
                }
            }
        }
        // 补一段确实跨界的内容时，允许候选和原配法相交，
        // 但不能靠这一条线索把别段已经确定的去向也圈进来。
        let extends = |i: usize, rows: &Range<usize>| {
            let Some(here) = &current[i] else {
                return false;
            };
            (rows.start < here.start || rows.end > here.end)
                && rows.clone().all(|j| here.contains(&j) || !used[j])
        };
        for &i in &search {
            if let Some(here) = &current[i] {
                stream.find(a[i].key(), |r, start| {
                    if extends(i, &r) && stream.spills(a[i].key(), start, here, &r) {
                        hold(i, r)
                    }
                });
            }
        }
        traces(a, &search, &stream, |i, r, slice| {
            let plausible = || {
                let key = a[i].key();
                if stream.span(&r).len() * SIMILAR_PERCENT <= key.len() * 100 {
                    return stream.plausible(key, &r);
                }
                // 原段是长段的一部分时，按旧段的全长复核八成，防止两句摘引抢段号。
                let same: usize = crate::diff::bounded_matches(key, &stream.text[slice])
                    .iter()
                    .map(|m| m.2)
                    .sum();
                same * 100 >= key.len() * MOVED_PERCENT
            };
            if located[i] {
                if !extends(i, &r) || !plausible() {
                    return;
                }
                other[i] = Some(r.clone());
            } else if fixed[r.clone()].iter().any(Option::is_some)
                || (used[r.clone()].contains(&true) && !plausible())
            {
                return;
            }
            hold(i, r)
        });
        if other.iter().filter(|x| x.is_some()).nth(1).is_some() {
            competitors(&current, &other, &fixed, &used, |i, r| {
                if current[i].as_ref() == Some(&r) || other[i].as_ref() == Some(&r) {
                    hold(i, r);
                    return;
                }
                // 间隔内可能有好几条短句。逐个试实际段界，不能拿一条短句
                // 和整个间隔相比。两端的证据最多相距 SWAP_REACH 段。
                for start in r.clone() {
                    for end in start + 1..=r.end {
                        if stream.plausible(a[i].key(), &(start..end)) {
                            hold(i, start..end);
                        }
                    }
                }
            });
        }
        let copies: Vec<_> = (0..b.len()).map(|i| stream.shorter(&(i..i + 1))).collect();
        for (i, rows) in possible {
            let key = a[i].key();
            let current = &stream.text[stream.span(&rows)];
            let batch = !held_in_place(i, &rows, &fixed) && surrounded(i, &rows, &copies, &fixed);
            if current == key && !batch {
                continue;
            }
            let alternate = if rows.len() == 1 {
                copies[rows.start].clone()
            } else {
                stream.shorter(&rows)
            };
            let candidate = alternate.filter(|other| {
                fixed[other.clone()].iter().all(Option::is_none)
                    && (&stream.text[stream.span(other)] == key || batch)
            });
            if candidate.is_some() || batch {
                let choices = rows.chain(candidate.into_iter().flatten());
                if reverse {
                    ties.tie(choices, [i]);
                } else {
                    ties.tie([i], choices);
                }
            }
        }
    }
}
