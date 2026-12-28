//! 一处正文同时有改写本和重抄本。先让普通配对找齐证据，再看两处各自的
//! 段序。这里只添相争的去向，不从其中选原件，也不把相邻两段并作一个疑问。

use crate::{
    align::{Group, Ties, Unclear},
    like::Item,
    tuning::{
        COINCIDENCE_CHARS, EXCERPT_CHARS, MAX_PIECES, MOVED_CHARS, SIMILAR_PERCENT, SWAP_REACH,
    },
};
use std::ops::Range;

pub(crate) fn plausible(one: &[char], other: &[char]) -> bool {
    let longest = one.len().max(other.len());
    if one.len().min(other.len()) * 100 < longest * SIMILAR_PERCENT {
        return false;
    }
    let same: usize = crate::diff::bounded_matches(one, other)
        .iter()
        .map(|m| m.2)
        .sum();
    same * 100 >= longest * SIMILAR_PERCENT
}

/// 一段在另一稿里的两处去向。两处各自可能已经拆成几段。
fn tracks(rows: &[usize]) -> Option<[Range<usize>; 2]> {
    if !(2..=2 * MAX_PIECES).contains(&rows.len()) {
        return None;
    }
    let mut runs = rows.chunk_by(|a, b| *a + 1 == *b);
    let range = |xs: &[usize]| xs[0]..xs[xs.len() - 1] + 1;
    let pair = [range(runs.next()?), range(runs.next()?)];
    runs.next().is_none().then_some(pair)
}

type Copies = (usize, [Range<usize>; 2]);
type Located = (usize, Range<usize>);

struct Evidence<'a> {
    old: &'a [Item<'a>],
    new: &'a [Item<'a>],
    here: Vec<Option<Range<usize>>>,
    used: Vec<bool>,
    open: Vec<bool>,
}

impl Evidence<'_> {
    /// 原件从头到尾逐字相同且连在一起。只有另一处连续多行也只是
    /// 在原文前加了引语时，才认作另附的摘录，不能凭一处前缀猜原件。
    fn intact(&self) -> bool {
        let Some(Some(first)) = self.here.first() else {
            return false;
        };
        self.here.iter().enumerate().all(|(i, r)| {
            r.as_ref().is_some_and(|r| {
                r.start == first.start + i
                    && r.len() == 1
                    && self.old[i].text == self.new[r.start].text
            })
        })
    }

    fn cited(&self, i: usize, j: usize) -> bool {
        let prefixed = |k: usize, at: usize| {
            let one = self.old[k].key();
            let two = self.new[at].key();
            self.old[k].words() >= COINCIDENCE_CHARS && two.len() > one.len() && two.ends_with(one)
        };
        prefixed(i, j)
            && ((i > 0 && j > 0 && prefixed(i - 1, j - 1))
                || (i + 1 < self.old.len() && j + 1 < self.new.len() && prefixed(i + 1, j + 1)))
    }

    /// 原处的邻段都在，异处却有一字不差的副本。只有原处遗下的那一段
    /// 也与原文实质相符，才保留两种解释。空隙没有原文证据就仍认真搬段。
    fn rewrite(&self, i: usize, rows: &Range<usize>) -> Option<Range<usize>> {
        let from = self.old[i].key();
        if rows.len() != 1 || from != self.new[rows.start].key() {
            return None;
        }
        let mut before = if i == 0 {
            0
        } else {
            self.here[i - 1].as_ref()?.end
        };
        let mut after = if i + 1 == self.old.len() {
            self.new.len()
        } else {
            self.here[i + 1].as_ref()?.start
        };
        // 复制件可能就贴在原段前面或后面。只排除已经占用的那一段。
        if rows.start == before {
            before = rows.end;
        }
        if rows.end == after {
            after = rows.start;
        }
        if before >= after || after - before > SWAP_REACH {
            return None;
        }
        if after - before > 1 {
            return self.alternate(i, before..after);
        }
        (!self.used[before] && self.resembles(i, before)).then_some(before..after)
    }

    fn resembles(&self, i: usize, j: usize) -> bool {
        let from = self.old[i].key();
        let candidate = &self.new[j];
        if plausible(from, candidate.key()) {
            return true;
        }
        // 标点也可能被改成字，去标点后整段偏移。按原段字位能直接证明
        // 有六成相同且不是标点凑数时，也只记为另一处候选。
        let (one, two) = (self.old[i].text, candidate.text);
        let same = one
            .chars()
            .zip(two.chars())
            .filter(|(a, b)| a == b && a.is_alphanumeric())
            .count();
        let identical = one.chars().zip(two.chars()).filter(|(a, b)| a == b).count();
        same >= COINCIDENCE_CHARS
            && same * 2 > from.len().max(candidate.words())
            && identical * 100 >= one.chars().count().max(two.chars().count()) * SIMILAR_PERCENT
    }

    fn copied(&self, i: usize) -> Option<usize> {
        let r = self.here.get(i)?.as_ref()?;
        (r.len() == 1 && self.old[i].key() == self.new[r.start].key()).then_some(r.start)
    }

    /// 在长度可能相差很大的两列中找可能的改写。每个空隙两端各进
    /// 一次。近端至多 SWAP_REACH 行试全列，之后只试定宽窗口。
    fn rewrites(
        &self,
        i: usize,
        j: usize,
        step: isize,
        count: usize,
        size: usize,
        rewritten: &[bool],
    ) -> Vec<(usize, usize)> {
        let mut candidates = Vec::new();
        let mut hits = vec![0usize; size];
        // 删节会使偏移不断增大。除了原行号附近，也要从最近一次命中处
        // 继续找，允许小范围换序。每个旧段至多多查两个近邻窗口。
        let mut cursor = 0usize;
        for offset in 0..count {
            let k = if step > 0 { i + offset } else { i - offset };
            let old = &self.old[k];
            if old.wordless {
                continue;
            }
            let limit = if offset < SWAP_REACH {
                size
            } else {
                SWAP_REACH.min(size)
            };
            let diagonal =
                offset.saturating_sub(SWAP_REACH).max(limit)..size.min(offset + SWAP_REACH + 1);
            let nearby =
                cursor.saturating_sub(SWAP_REACH).max(limit)..size.min(cursor + SWAP_REACH + 1);
            let extra = nearby.filter(|n| !diagonal.contains(n));
            let found = (0..limit)
                .chain(diagonal.clone())
                .chain(extra)
                .find_map(|n| {
                    let at = if step > 0 { j + n } else { j - n };
                    let target = &self.new[at];
                    (rewritten[at]
                        && old.most_shared(target) * 2 > old.words().max(target.words())
                        && old.key() != target.key()
                        && crate::like::most_in_common(old, target) * 2
                            > old.words().max(target.words())
                        && self.resembles(k, at))
                    .then_some(at)
                });
            if let Some(at) = found {
                let n = at.abs_diff(j);
                cursor = n + 1;
                hits[n] += 1;
                candidates.push((k, at));
            }
        }
        candidates.retain(|&(_, at)| hits[at.abs_diff(j)] == 1);
        candidates
    }

    /// 夹在改写和短对白之间的段落也可能被删掉。每段只查左右各一个近邻窗口。
    fn corroborated(&self, candidates: &[(usize, usize)], bounded: bool) -> Vec<(usize, usize)> {
        candidates
            .iter()
            .enumerate()
            .filter_map(|(n, &(k, at))| {
                if self.old[k].words() >= MOVED_CHARS {
                    return Some((k, at));
                }
                let lo = n.saturating_sub(SWAP_REACH);
                let hi = candidates.len().min(n + SWAP_REACH + 1);
                let shared = candidates[lo..hi]
                    .iter()
                    .filter(|&&(q, p)| k.abs_diff(q) <= SWAP_REACH && at.abs_diff(p) <= SWAP_REACH)
                    .map(|&(q, _)| self.old[q].words())
                    .sum::<usize>();
                // 旧段和候选都相邻才合看。两侧有独立定位时，
                // 也保留成对的短改写，不拿孤立的几个字作证。
                (shared >= MOVED_CHARS || bounded && shared > self.old[k].words())
                    .then_some((k, at))
            })
            .collect()
    }

    /// 从正文里抽出一整列再插入另一处。扣掉这次插入后，原列以及
    /// 两边各一段都逐段同文且连续时，不能把整列原件改判为待核。
    /// 摘录恰好紧贴自己的开头或末尾时，两种改法仍可能相同。
    fn inserted(&self, gap: Range<usize>, candidates: &[(usize, usize)]) -> bool {
        if candidates.len() < 2 {
            return false;
        }
        // 用有对应的首尾两行定原文边界，不能把摘录标题和结语算进去。
        let first = candidates[0];
        let last = candidates[candidates.len() - 1];
        let ((start, left), (end, right)) = if first.0 < last.0 {
            (first, last)
        } else {
            (last, first)
        };
        if start == 0 || end + 1 >= self.old.len() {
            return false;
        }
        let Some(p) = self.copied(start - 1) else {
            return false;
        };
        let without = |j: usize| if j < gap.start { j } else { j - gap.len() };
        let base = without(p) + 1;
        // 若插在被引的几段中间，本次只从一侧查到切口。须在另一侧
        // 再有接得上的改写，才能排除紧贴首尾的两种解释。
        let crosses = |i: usize, j: usize| {
            gap.contains(&j) && self.old[i].words() >= MOVED_CHARS && self.resembles(i, j)
        };
        if base == gap.start && (left == gap.start || !crosses(start - 1, left - 1))
            || base + (end - start) + 1 == gap.start && !crosses(end + 1, right + 1)
        {
            return false;
        }
        (start..=end + 1).all(|i| {
            self.copied(i)
                .is_some_and(|j| without(j) == base + (i - start))
        })
    }

    /// 空隙里可能只剩一段改写，其余已删或完全重写。异处连续同文不能
    /// 互相证明去向。允许改写段换序，但同一位置不用于证明多处改写，
    /// 避免把一整列相似条款串到同一段上。仅在核实是另插的摘录时返回真。
    fn abridged(
        &self,
        i: usize,
        j: usize,
        step: isize,
        rewritten: &[bool],
        hold: &mut impl FnMut(usize, Range<usize>),
    ) -> bool {
        if self.used.get(j) != Some(&false) {
            return false;
        }
        let Some(mut copy) = self.copied(i) else {
            return false;
        };
        let mut last = i;
        while let (Some(p), Some(q)) =
            (last.checked_add_signed(step), copy.checked_add_signed(step))
        {
            if self.copied(p) != Some(q) {
                break;
            }
            (last, copy) = (p, q);
        }
        if last == i {
            return false;
        }
        let block = i.min(last)..=i.max(last);
        let mut edge = j;
        while let Some(at) = edge.checked_add_signed(step) {
            if self.used.get(at) != Some(&false) {
                break;
            }
            edge = at;
        }
        let size = j.abs_diff(edge) + 1;
        let candidates = self.rewrites(i, j, step, i.abs_diff(last) + 1, size, rewritten);
        let (lo, hi) = (*block.start(), *block.end());
        let (front, back) = (j.min(edge), j.max(edge));
        if self.copied(i) == edge.checked_add_signed(step)
            && self.inserted(front..back + 1, &candidates)
        {
            return true;
        }
        let bounded = lo > 0
            && self.here[lo - 1].as_ref().is_some_and(|r| r.end == front)
            && self
                .here
                .get(hi + 1)
                .and_then(Option::as_ref)
                .is_some_and(|r| r.start == back + 1);
        let candidates = self.corroborated(&candidates, bounded);
        // 仅有连续的段首引语，原段仍可能位于正文。若同列另有改写、
        // 原段序中断，或两侧正文夹着改写本，不能只凭引语忽略删节。
        if candidates.is_empty()
            || (!bounded
                && candidates.iter().all(|&(k, at)| self.cited(k, at))
                && candidates
                    .windows(2)
                    .all(|two| two[0].0.abs_diff(two[1].0) == 1))
        {
            return false;
        }
        let mut hold_copies = |rows: Range<usize>| {
            let first = rows.start;
            for (offset, row) in self.here[rows].iter().enumerate() {
                if let Some(here) = row {
                    hold(first + offset, here.clone());
                }
            }
        };
        // 两侧均能独立定位时，改写本首尾也可能经过删节。向两边
        // 按有证据的段数延伸。近处若还有别的行，至多再查同样多的旧段。
        if bounded {
            let first = candidates[0].0;
            let last = candidates[candidates.len() - 1].0;
            let start = first.min(last);
            let end = first.max(last);
            let reach = candidates
                .len()
                .max(size.min(SWAP_REACH).min(2 * candidates.len()));
            hold_copies(start.saturating_sub(reach).max(lo)..start);
            hold_copies(end + 1..hi.min(end.saturating_add(reach)) + 1);
        }
        // 两处有证据的改写之间，旧段可能删掉或整段重写。新段个数
        // 不足以证明旧段搬到了抄本，不能把新插段充作真实去向。
        for two in candidates.windows(2) {
            let (a, b) = (two[0].0.min(two[1].0), two[0].0.max(two[1].0));
            if b - a <= SWAP_REACH || bounded && b - a <= candidates.len() {
                hold_copies(a + 1..b);
            }
        }
        for (k, at) in candidates {
            hold(k, at..at + 1);
            for neighbour in [k.saturating_sub(1), k + 1] {
                if block.contains(&neighbour)
                    && self.old[neighbour].words() < MOVED_CHARS
                    && let Some(here) = &self.here[neighbour]
                {
                    hold(neighbour, here.clone());
                }
            }
        }
        false
    }

    /// 相邻几段一起改写时，原文可能整块对到了别处，不能拿块内相邻的
    /// 两个旧位置互相证明。由空隙两端向里对两列，只让同向改写互证。
    /// 可以跳过新稿插段，不能越过已有去向的旧段找后面的摘录。
    /// 每个空隙只从两头进入，跳过的无关新段不会绑到旧段上。
    fn rewritten_run(
        &self,
        intact: bool,
        unclear: &[Unclear],
        reverse: bool,
        mut hold: impl FnMut(usize, Range<usize>),
    ) {
        if self.old.is_empty() || self.used.iter().all(|b| *b) {
            return;
        }
        // 原样重抄的段落不能单独作为另一段被改写的证据。不复制正文。
        let original = self
            .old
            .iter()
            .map(|p| p.text)
            .collect::<std::collections::HashSet<_>>();
        let rewritten = self
            .new
            .iter()
            .zip(&self.used)
            .map(|(p, used)| !used && !original.contains(p.text))
            .collect::<Vec<_>>();
        let mut scan = |mut i: usize, mut j: usize, step: isize| {
            if !intact && self.abridged(i, j, step, &rewritten, &mut hold) {
                return;
            }
            let mut previous: Option<(usize, usize, bool)> = None;
            while i < self.old.len() && j < self.new.len() && !self.used[j] {
                let Some(known) = &self.here[i] else { break };
                let from = &self.old[i];
                if known.len() != 1 || from.words() == 0 {
                    break;
                }
                let target = &self.new[j];
                if (rewritten[j] || from.key() == target.key())
                    && from.most_shared(target) * 2 > from.words().max(target.words())
                    && from.key() == self.new[known.start].key()
                    && crate::like::most_in_common(from, target) * 2
                        > from.words().max(target.words())
                    && self.resembles(i, j)
                {
                    let edited = from.key() != target.key() && !(intact && self.cited(i, j));
                    if let Some((last, at, changed)) = previous
                        && (edited || changed)
                        && self.old[last].words() + from.words() >= MOVED_CHARS
                    {
                        hold(last, at..at + 1);
                        hold(i, j..j + 1);
                    }
                    previous = Some((i, j, edited));
                    let Some(next) = i.checked_add_signed(step) else {
                        break;
                    };
                    i = next;
                }
                let Some(next) = j.checked_add_signed(step) else {
                    break;
                };
                j = next;
            }
        };
        scan(0, 0, 1);
        scan(self.old.len() - 1, self.new.len() - 1, -1);
        let mut around = |i: usize, start: usize, end: usize| {
            if end < self.new.len() && !self.used[end] {
                scan(i + 1, end, 1);
            }
            if i > 0 && start > 0 && !self.used[start - 1] {
                scan(i - 1, start - 1, -1);
            }
        };
        for (i, r) in self.here.iter().enumerate() {
            if let Some(r) = r {
                around(i, r.start, r.end);
            }
        }
        // 一对一同文也可能正等人确认。它只指示从哪儿查空隙，
        // 不作认定原件的证据，更不能改变它自己的待核状态。
        for (one, two) in unclear {
            let (a, b) = if reverse { (two, one) } else { (one, two) };
            if let ([i], [j]) = (a.as_slice(), b.as_slice())
                && self.old[*i].text == self.new[*j].text
            {
                around(*i, *j, *j + 1);
            }
        }
    }

    /// 两处抄本中间各有缺行。按实际段界试空隙里的行，避免把旁边一段
    /// 新写的文字算到改写本里。每个起点至多比较 MAX_PIECES 段。
    fn alternate(&self, i: usize, gap: Range<usize>) -> Option<Range<usize>> {
        let key = self.old[i].key();
        let mut best = None;
        let (mut score, mut best_size) = (0, 1);
        for start in gap.clone() {
            let mut text = Vec::new();
            let mut parts = Vec::new();
            for end in start..gap.end.min(start + MAX_PIECES) {
                if self.used[end] {
                    break;
                }
                let more = self.new[end].key();
                if (text.len() + more.len()) * SIMILAR_PERCENT > key.len() * 100 {
                    break;
                }
                parts.push(text.len()..text.len() + more.len());
                text.extend_from_slice(more);
                if text.len() * 100 < key.len() * SIMILAR_PERCENT {
                    continue;
                }
                let matches = crate::diff::bounded_matches(key, &text);
                let same: usize = matches.iter().map(|m| m.2).sum();
                let size = text.len().max(key.len());
                // 每个小段本身也要足够像。旁边新加的短标题不是拆出来的一部分。
                if same * 100 >= size * SIMILAR_PERCENT
                    && same * best_size > score * size
                    && parts.iter().all(|part| {
                        let retained: usize = matches
                            .iter()
                            .map(|&(_, offset, len)| {
                                (offset + len)
                                    .min(part.end)
                                    .saturating_sub(offset.max(part.start))
                            })
                            .sum();
                        retained * 100 >= part.len() * SIMILAR_PERCENT
                    })
                {
                    score = same;
                    best_size = size;
                    best = Some(start..end + 1);
                    if same == size {
                        return best;
                    }
                }
            }
        }
        best
    }

    /// 两册都有这一段，原件未动且上下文连贯时不靠重抄本本身作证。
    /// 只取两端最近的独立正文，前后各自推回来的段距都须独指当前这一路。
    fn supported(
        &self,
        from: usize,
        to: usize,
        gaps: &[Range<usize>; 2],
        known: &[Located],
    ) -> bool {
        if gaps.iter().any(|r| r.len() < to - from - 1) {
            return false;
        }
        let left = known
            .partition_point(|v| v.0 < from)
            .checked_sub(1)
            .map(|i| &known[i]);
        let right = known.get(known.partition_point(|v| v.0 <= to));
        // 稿首稿尾也可能刚刚删节过，行号或距稿尾的距离本身不能作证。
        let (Some((a, previous)), Some((b, following))) = (left, right) else {
            return false;
        };
        let before = previous.end + from - a;
        let Some(after) = following.start.checked_sub(b - to) else {
            return false;
        };
        for side in 0..2 {
            let (path, other) = (&gaps[side], &gaps[1 - side]);
            if path.start < previous.end
                || path.end > following.start
                || before.abs_diff(path.start) >= before.abs_diff(other.start)
                || after.abs_diff(path.end) >= after.abs_diff(other.end)
            {
                continue;
            }
            let mut next = path.start;
            for part in &self.here[from + 1..to] {
                let Some(r) = part else { return false };
                if r.start != next {
                    return false;
                }
                next = r.end;
            }
            return next == path.end;
        }
        false
    }

    /// 一处抄本紧贴另一处，或插在原段中间。若原处前后已经接上，
    /// 而另一边多出一行，这行也可能是已删原件的抄本。
    fn edge(&self, i: usize, pair: &[Range<usize>; 2], mut hold: impl FnMut(usize, Range<usize>)) {
        for (a, b) in [(&pair[0], &pair[1]), (&pair[1], &pair[0])] {
            if i >= 2
                && let (Some(one), Some(two)) = (&self.here[i - 2], &self.here[i - 1])
                && one.end == a.start
                && two.end == b.start
                && one.end != two.start
            {
                hold(i - 1, two.clone());
            }
            if i + 2 < self.old.len()
                && let (Some(one), Some(two)) = (&self.here[i + 1], &self.here[i + 2])
                && one.start == a.end
                && two.start == b.end
                && one.end != two.start
            {
                hold(i + 1, one.clone());
            }
        }
    }

    /// 原稿前半、整份重抄本、原稿后半。中间的候选不能跳过两边
    /// 仍在原处的碎片。只核对边界上有限的空档。
    fn inside(
        &self,
        start: usize,
        end: usize,
        left: &[Range<usize>; 2],
        right: &[Range<usize>; 2],
        mut hold: impl FnMut(usize, Range<usize>),
    ) {
        let middle = left[1].end..right[0].start;
        let limit = MAX_PIECES * (end - start);
        if middle.start >= middle.end || middle.len() > limit {
            return;
        }
        let a = left[0].end;
        let b = right[1].start;
        let gaps = [
            a..(a + limit).min(left[1].start),
            b.saturating_sub(limit).max(right[0].end)..b,
        ];
        for i in start + 1..end {
            let Some(rows) = &self.here[i] else { continue };
            if rows.start < middle.start || rows.end > middle.end {
                continue;
            }
            hold(i, rows.clone());
            for gap in &gaps {
                if let Some(other) = self.alternate(i, gap.clone()) {
                    hold(i, other)
                }
            }
        }
    }

    /// 连着两份几乎逐行相同的文字，第一份尾部和第二份开头都没有
    /// 独立上下文。中间少了一行时，不能让较齐全的一份自动继承段号。
    /// 三个下标分别指原稿、第一份和第二份。只沿同时向前的两列找一次。
    fn adjacent(&self, twins: &mut [[usize; 3]], mut hold: impl FnMut(usize, Range<usize>)) {
        twins.sort_unstable();
        let follows = |x: &[usize; 3], y: &[usize; 3]| {
            let step = y[0] - x[0];
            step <= 2 && (1..=2).all(|k| y[k] > x[k] && y[k] - x[k] <= step)
        };
        for block in twins.chunk_by(follows).filter(|b| b.len() >= 2) {
            let [i, a, b] = block[0];
            let [j, c, d] = block[block.len() - 1];
            let exact = |i: usize, at: usize| {
                self.here.get(i).is_some_and(|r| *r == Some(at..at + 1))
                    && self.old[i].key() == self.new[at].key()
            };
            // 两列之间只多出一段，且恰好是原稿里本应紧贴这一列的段。
            let seam = c + 1;
            let head = i.checked_sub(1);
            if seam + 1 == b {
                if let Some(k) = head.filter(|&k| exact(k, seam)) {
                    hold(k, seam..b);
                } else if exact(j + 1, seam) {
                    hold(j + 1, seam..b);
                } else {
                    continue;
                }
            } else if seam != b {
                continue;
            } else if c - a == j - i && d - b == j - i {
                // A B B C 也可能由 A B 被抄后删掉原 A 得到；另一端同理。
                // 仅留紧贴的一个边界，不向更远的正文传播。
                let other = |row| twins.binary_search_by_key(&row, |r| r[0]).ok();
                let left = head.and_then(other);
                let right = other(j + 1);
                for n in [left, right].into_iter().flatten() {
                    let [k, x, y] = twins[n];
                    if x + 1 == a || y + 1 == a || x == d + 1 || y == d + 1 {
                        hold(k, x..x + 1);
                        hold(k, y..y + 1);
                    }
                }
                // A A X B B 仍可能只是中间贴入了 A X B，不能牵连两端。
                if left.is_none() && right.is_none() {
                    let prior = i.checked_sub(2).and_then(other).is_some();
                    let next = other(j + 2).is_some();
                    if !next && let Some(k) = head.filter(|&k| a > 0 && exact(k, a - 1)) {
                        hold(k, a - 1..a);
                    }
                    if !prior && exact(j + 1, d + 1) {
                        hold(j + 1, d + 1..d + 2);
                    }
                }
            }
            for &[k, first, second] in block {
                hold(k, first..first + 1);
                hold(k, second..second + 1);
            }
            for w in block.windows(2) {
                let k = w[0][0] + 1;
                if k < w[1][0] {
                    for side in 1..=2 {
                        let at = w[0][side] + 1;
                        if at < w[1][side] && exact(k, at) {
                            hold(k, at..at + 1);
                        }
                    }
                }
            }
        }
    }

    /// 每边各有实质共文才是两份，拆开的两个碎片不算。
    fn doubles(&self, unclear: &[Unclear], reverse: bool) -> Vec<Copies> {
        // 两边的编号不同，反向检查也要按来源顺序访问。
        unclear
            .iter()
            .filter_map(|(a, b)| {
                let (a, b) = if reverse { (b, a) } else { (a, b) };
                let &[i] = a.as_slice() else { return None };
                if self.old[i].words() < COINCIDENCE_CHARS {
                    return None;
                }
                // 相邻两条完全相同的行仍是两个位置。反过来，大段删节
                // 后若干碎片隔着缺行并为一段，不能仅凭间隔误算成两份重抄。
                let paths = match b.as_slice() {
                    &[j, k]
                        if self.new[j].key() == self.old[i].key()
                            && self.new[k].key() == self.old[i].key() =>
                    {
                        [j..j + 1, k..k + 1]
                    }
                    _ => tracks(b)?,
                };
                paths
                    .iter()
                    .all(|r| {
                        let n = self.old[i].words();
                        let m: usize = self.new[r.clone()].iter().map(|x| x.words()).sum();
                        if n.min(m) * 100 < n.max(m) * SIMILAR_PERCENT {
                            return false;
                        }
                        let words: Vec<_> = self.new[r.clone()]
                            .iter()
                            .flat_map(|p| p.key())
                            .copied()
                            .collect();
                        plausible(self.old[i].key(), &words)
                    })
                    .then_some((i, paths))
            })
            .collect()
    }

    fn additional(
        &self,
        doubles: &[Copies],
        mut hold: impl FnMut(usize, Range<usize>),
    ) -> (Vec<Copies>, Vec<bool>) {
        // 抄本两端有时紧接着已认准的原件，另一稿中还有一份单独的同文。
        // 这些段只用来补外侧的边界。不能把区间内恰好待查的段本身当作旁证。
        let mut free = std::collections::HashMap::new();
        for (j, item) in self.new.iter().enumerate() {
            if !self.used[j] && item.words() >= COINCIDENCE_CHARS {
                free.entry(item.key())
                    .and_modify(|v| *v = None)
                    .or_insert(Some(j));
            }
        }
        let mut twins: Vec<_> = doubles
            .iter()
            .filter_map(|(i, r)| {
                r.iter()
                    .all(|part| part.len() == 1 && self.old[*i].key() == self.new[part.start].key())
                    .then_some([*i, r[0].start, r[1].start])
            })
            .collect();
        let mut competing = vec![false; self.old.len()];
        let mut extra = Vec::new();
        if !free.is_empty() {
            for (i, here) in self.here.iter().enumerate() {
                let Some(rows) = here else { continue };
                if rows.len() != 1 || self.old[i].key() != self.new[rows.start].key() {
                    continue;
                }
                let Some(&Some(j)) = free.get(self.old[i].key()) else {
                    continue;
                };
                twins.push([i, j.min(rows.start), j.max(rows.start)]);
                competing[i] = true;
                let at = doubles.partition_point(|v| v.0 < i);
                let left = at > 0 && i - doubles[at - 1].0 <= SWAP_REACH;
                let right = at < doubles.len() && doubles[at].0 - i <= SWAP_REACH;
                if left == right {
                    continue;
                }
                let (a, b) = (j.min(rows.start), j.max(rows.start));
                if a + 1 < b {
                    extra.push((i, [a..a + 1, b..b + 1]));
                }
            }
        }
        self.adjacent(&mut twins, &mut hold);
        (extra, competing)
    }

    fn witnesses(&self, competing: &[bool]) -> Vec<Located> {
        self.here
            .iter()
            .enumerate()
            .filter_map(|(i, r)| {
                let r = r.as_ref()?;
                // 书名等短段只有两稿确实同在首尾、逐字相同且两边
                // 都仅有一处时才算旁证。不能仅凭两份稿的长度推算。
                let unique = |items: &[Item]| {
                    items
                        .iter()
                        .filter(|p| p.key() == self.old[i].key())
                        .take(2)
                        .count()
                        == 1
                };
                let edge = (i == 0 && r.start == 0
                    || i + 1 == self.old.len() && r.end == self.new.len())
                    && r.len() == 1
                    && self.old[i].words() != 0
                    && self.old[i].text == self.new[r.start].text
                    && unique(self.old)
                    && unique(self.new);
                if competing[i] || (!edge && self.old[i].words() < COINCIDENCE_CHARS) {
                    return None;
                }
                let prior = i.checked_sub(1).is_some_and(|j| {
                    !competing[j] && self.here[j].as_ref().is_some_and(|p| p.end == r.start)
                });
                let next = i + 1 < self.old.len()
                    && !competing[i + 1]
                    && self.here[i + 1].as_ref().is_some_and(|p| p.start == r.end);
                (edge || prior || next).then(|| (i, r.clone()))
            })
            .collect()
    }

    fn check_extra(
        &self,
        extra: &[Copies],
        known: &[Located],
        mut hold: impl FnMut(usize, Range<usize>),
    ) {
        // 连续同文片段本身也可能全被锁在重抄本上。若未占用的
        // 另一处紧接已确认的邻段，而现有配法与它交叉或突然跳开，保留两处。
        for (i, rows) in extra {
            let Some(chosen) = &self.here[*i] else {
                continue;
            };
            let other = if rows[0] == *chosen {
                &rows[1]
            } else {
                &rows[0]
            };
            let at = known.partition_point(|v| v.0 < *i);
            let close = |j: usize, r: &Range<usize>| {
                if i.abs_diff(j) > SWAP_REACH {
                    return false;
                }
                let expected = if j < *i {
                    r.end + (*i - j - 1)
                } else {
                    r.start.saturating_sub(j - *i)
                };
                expected.abs_diff(other.start) <= 1 && expected.abs_diff(chosen.start) > 1
            };
            if at
                .checked_sub(1)
                .and_then(|n| known.get(n))
                .is_some_and(|(j, r)| close(*j, r))
                || known.get(at).is_some_and(|(j, r)| close(*j, r))
            {
                hold(*i, other.clone());
            }
        }
    }

    fn fill(
        &self,
        start: usize,
        end: usize,
        gaps: [Range<usize>; 2],
        known: &[Located],
        mut hold: impl FnMut(usize, Range<usize>),
    ) {
        let span = end - start - 1;
        if gaps
            .iter()
            .any(|r| r.start > r.end || r.len() > MAX_PIECES * (span + 1))
            || self.supported(start, end, &gaps, known)
        {
            return;
        }
        for i in start + 1..end {
            let Some(rows) = &self.here[i] else { continue };
            let Some(side) = gaps
                .iter()
                .position(|r| rows.start >= r.start && rows.end <= r.end)
            else {
                continue;
            };
            // 任一边缺行时，只剩的一行也可能仅是摘录，不能继承原件的段号。
            hold(i, rows.clone());
            let rival = &gaps[1 - side];
            // 段数未变时，先试对应的一格。两个同样短的标题或独白
            // 也不能排除，尤其是一个字改成了标点的情形。
            if rival.len() == span {
                let j = rival.start + i - start - 1;
                if self.open[j]
                    && (self.old[i].key() == self.new[j].key()
                        || self.old[i].words().max(self.new[j].words()) < COINCIDENCE_CHARS)
                {
                    hold(i, j..j + 1);
                    continue;
                }
            }
            if self.old[i].words() >= COINCIDENCE_CHARS
                && let Some(j) = rival
                    .clone()
                    .find(|&j| self.open[j] && self.old[i].key() == self.new[j].key())
            {
                hold(i, j..j + 1);
                continue;
            }
            // 先按原序给同组其他段留位置。另一册也有删段时再查整个空隙。
            let aligned = if rival.len() >= span {
                let slot = rival.start + (i - start - 1)..rival.end - (end - i - 1);
                self.alternate(i, slot)
            } else {
                None
            };
            if let Some(other) = aligned.or_else(|| self.alternate(i, rival.clone())) {
                hold(i, other);
            }
        }
    }

    fn between(
        &self,
        unclear: &[Unclear],
        reverse: bool,
        mut hold: impl FnMut(usize, Range<usize>),
    ) {
        let mut doubles = self.doubles(unclear, reverse);
        if doubles.is_empty() && self.used.iter().filter(|&&v| !v).take(2).count() < 2 {
            return;
        }
        doubles.sort_unstable_by_key(|v| v.0);
        let (extra, competing) = self.additional(&doubles, &mut hold);
        if doubles.is_empty() {
            return;
        }
        let known = self.witnesses(&competing);
        self.check_extra(&extra, &known, &mut hold);
        let mut last = None;
        doubles.extend(extra);
        doubles.sort_unstable_by_key(|v| v.0);
        for (end, pair) in doubles {
            self.edge(end, &pair, &mut hold);
            let Some((start, left)) = last.replace((end, pair.clone())) else {
                continue;
            };
            if end - start > SWAP_REACH || end - start < 2 {
                continue;
            }
            if pair[0].end > left[1].start {
                self.inside(start, end, &left, &pair, &mut hold);
                continue;
            }
            let gaps = [left[0].end..pair[0].start, left[1].end..pair[1].start];
            self.fill(start, end, gaps, &known, &mut hold);
        }
    }

    /// 两列的来源相互穿插，短列还须有另一列的邻段作证。
    fn columns(&self, run: &[(usize, usize, &[char])]) -> bool {
        if run.len() < 4 {
            return false;
        }
        let (first, last) = (run[0].1, run[run.len() - 1].1);
        let step = run[1].0 - run[0].0;
        let interval = run[1].1 - first;
        let regular = run.windows(2).all(|w| w[1].0 - w[0].0 == step)
            || run
                .windows(2)
                .all(|w| (w[1].0 - w[0].0) * interval == step * (w[1].1 - w[0].1));
        regular
            && (run.len() >= 5
                || [-1, 1].into_iter().any(|direction| {
                    run.iter()
                        .filter(|&&(i, _, _)| {
                            let Some(k) = i.checked_add_signed(direction) else {
                                return false;
                            };
                            self.here.get(k).is_some_and(|r| {
                                r.as_ref().is_some_and(|r| {
                                    (r.end <= first || r.start > last)
                                        && r.len() == 1
                                        && self.old[k].key() == self.new[r.start].key()
                                })
                            })
                        })
                        .count()
                        >= 3
                }))
    }

    /// 两列交错的摘录，之间的正文已大幅删去。三段同一引语可相互作证；
    /// 只有前缀等长时，再核对来源的排列。普通搬段、少量增删仍保留原配法。
    fn extracts(&self, mut hold: impl FnMut(usize, Range<usize>)) {
        let mut run: Vec<(usize, usize, &[char])> = Vec::with_capacity(5);
        for (i, here) in self.here.iter().enumerate() {
            let Some(rows) = here else { continue };
            if rows.len() != 1 || self.old[i].words() < EXCERPT_CHARS {
                continue;
            }
            let j = rows.start;
            let Some(prefix) = self.new[j].key().strip_suffix(self.old[i].key()) else {
                continue;
            };
            if prefix.is_empty() {
                continue;
            }
            if let Some(&(prior, at, label)) = run.last() {
                let related = || {
                    if j <= at
                        || j - at > SWAP_REACH
                        || i - prior <= j - at + 1
                        || prefix.len() != label.len()
                    {
                        return false;
                    }
                    let middle = &self.here[prior + 1..i];
                    let mut kept = middle.iter().flatten();
                    kept.clone().count() * 2 < middle.len()
                        && kept.any(|r| r.end <= at || r.start > j)
                };
                if !related() {
                    run.clear()
                }
            }
            if run.len() == 5 {
                run.remove(0);
            }
            run.push((i, j, prefix));
            let Some(triple) = run.last_chunk::<3>() else {
                continue;
            };
            let select = if triple.iter().all(|v| v.2 == prefix) {
                &triple[..]
            } else if self.columns(&run) {
                &run[..]
            } else {
                continue;
            };
            for &(k, p, _) in select {
                hold(k, p..p + 1);
            }
        }
    }
}

pub(crate) fn review(
    old: &[Item],
    new: &[Item],
    groups: Vec<Group>,
    unclear: Vec<Unclear>,
) -> (Vec<Group>, Vec<Unclear>) {
    let mut extra = None;
    for reverse in [false, true] {
        let (a, b) = if reverse { (new, old) } else { (old, new) };
        let mut index = Evidence {
            old: a,
            new: b,
            here: vec![None; a.len()],
            used: vec![false; b.len()],
            open: vec![true; b.len()],
        };
        for g in &groups {
            let (from, to) = if reverse {
                (&g.new, &g.old)
            } else {
                (&g.old, &g.new)
            };
            index.used[to.clone()].fill(true);
            index.open[to.clone()].fill(false);
            if from.len() == 1 {
                index.here[from.start] = Some(to.clone());
            }
        }
        for (one, two) in &unclear {
            for &j in if reverse { one } else { two } {
                index.used[j] = true;
                index.open[j] = one.len().max(two.len()) <= SWAP_REACH;
            }
        }
        let mut hold = |i: usize, rows: Range<usize>| {
            let ties = extra.get_or_insert_with(|| Ties::new(old.len(), new.len()));
            if reverse {
                ties.tie(rows, [i])
            } else {
                ties.tie([i], rows)
            }
        };
        let intact = index.intact();
        for (i, here) in index.here.iter().enumerate() {
            if let Some(rows) = here
                && a[i].words() >= MOVED_CHARS
                && let Some(j) = index.rewrite(i, rows)
                && !(intact && j.len() == 1 && index.cited(i, j.start))
            {
                hold(i, j);
            }
        }
        index.rewritten_run(intact, &unclear, reverse, &mut hold);
        index.between(&unclear, reverse, &mut hold);
        index.extracts(hold);
    }
    let Some(mut ties) = extra else {
        return (groups, unclear);
    };
    for (one, two) in unclear {
        ties.tie(one, two)
    }
    ties.settle(groups)
}
