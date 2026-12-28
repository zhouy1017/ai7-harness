//! 一段拆成几段、几段并成一段：合起来够像，而且每一小段都确实出自这一段，才算。

use std::ops::Range;

use crate::{
    diff::matching,
    like::{Counter, Item, mostly_from, similar_enough},
    nearby::Common,
    options::Effort,
    quick::QuickMap,
    tuning::{EXACT_COUNT_WORK, EXACT_DIFF_WORK, MAX_PIECES, SIMILAR_PERCENT},
};

/// 整的一段，对着 `many` 里相连的几段。
pub(crate) struct Whole<'w, 'n> {
    one: &'w Item<'w>,
    many: &'w [&'w Item<'w>],
    /// 接起来的两截之间的分界，不跨过它。
    wall: Option<usize>,
    /// 数一小段有几个字也在这一段里，不看次序。
    common: &'w mut Common<'n>,
    counter: Option<Counter>,
    /// 倒着数的。
    backward: Option<Counter>,
    /// 从头几小段往后数、从末几小段往前数。
    heads: Sums,
    tails: Sums,
    /// 单独一小段按先后有几个字也在这一段里；不够六成的是 `None`。
    alone: QuickMap<usize, Option<usize>>,
}

impl<'w, 'n> Whole<'w, 'n> {
    pub(crate) fn new(
        one: &'w Item<'w>,
        many: &'w [&'w Item<'w>],
        wall: Option<usize>,
        common: &'w mut Common<'n>,
    ) -> Self {
        Self {
            one,
            many,
            wall,
            common,
            counter: None,
            backward: None,
            heads: Sums::default(),
            tails: Sums::default(),
            alone: QuickMap::default(),
        }
    }

    fn length(&self, piece: usize) -> usize {
        self.many[piece].key().len()
    }

    /// 找出所有的拆法，连同相同的字数交给 `found`。`near` 是可能出自这一段的，拆开的第一小段从里面找。
    /// 返回看了 `near` 里的几个：次数用完就停。
    pub(crate) fn divided(
        &mut self,
        near: &[usize],
        effort: &mut Effort,
        mut found: impl FnMut(Range<usize>, usize),
    ) -> usize {
        for (done, &start) in near.iter().enumerate() {
            if !effort.allows(done) {
                return done;
            }
            self.from(start, effort, &mut found);
            // 只有一个字的段没有“连着的两个字”，由它后面那段带出来。
            if start > 0 && self.length(start - 1) == 1 {
                self.from(start - 1, effort, &mut found);
            }
        }
        near.len()
    }

    /// 第一小段是 `start` 的拆法。
    fn from(
        &mut self,
        start: usize,
        effort: &mut Effort,
        found: &mut impl FnMut(Range<usize>, usize),
    ) {
        let own = self.one.key().len();
        self.heads.restart();
        let (mut total, mut most) = (own, 0);
        for end in start + 1..=self.many.len().min(start + MAX_PIECES) {
            let piece = end - 1;
            total += self.length(piece);
            // 每一小段都要有这么多字出自这一段，合起来太长就不可能了。先看两小段的长短，不够格的最多。
            let next = if end - start < 2 && end < self.many.len() {
                self.length(end)
            } else {
                0
            };
            if end - start > 1 && self.wall == Some(piece)
                || self.many[piece].wordless
                || !mostly_from(own, total + next - own)
            {
                return;
            }
            effort.charge(self.common.cost(piece));
            let same = self.common.with(piece);
            if !mostly_from(same, self.length(piece)) {
                return;
            }
            // 各小段单独数会重复用到同一批字。合起来的上界最多是整段的字数，
            // 尤其是太长、跳过 count_heads 时，不能拿虚高的数去估改动量。
            most = own.min(most + same);
            if end - start < 2 || !similar_enough(most, total) {
                continue;
            }
            if own.saturating_mul(total - own) <= EXACT_COUNT_WORK {
                if !self.count_heads(start..end, effort) {
                    return;
                }
                most = self.heads.same[end - start];
                if !similar_enough(most, total) {
                    continue;
                }
            }
            if let Some(same) = self.fit(start..end, most, effort) {
                found(start..end, same);
            }
        }
    }

    /// 一小段一小段往后数，补齐 [`Whole::heads`]。哪一小段不可能有六成出自这一段，就返回 `false`。
    fn count_heads(&mut self, pieces: Range<usize>, effort: &mut Effort) -> bool {
        let one = self.one.key();
        let counter = self.counter.get_or_insert_with(|| Counter::new(one));
        if self.heads.same.len() == 1 {
            counter.restart();
        }
        for piece in pieces.start + self.heads.same.len() - 1..pieces.end {
            let key = self.many[piece].key();
            let words = one.len().div_ceil(64);
            let alone = *self.alone.entry(piece).or_insert_with(|| {
                let least = (key.len() * SIMILAR_PERCENT).div_ceil(100);
                let (alone, fed) = counter.aside(|counter| counter.count(key, least));
                effort.spend(words * fed);
                alone
            });
            if alone.is_none() {
                return false;
            }
            effort.spend(words * key.len());
            counter.feed(key);
            self.heads.push(counter);
        }
        true
    }

    /// 合起来已经够像了，再看每一小段是不是都有六成出自这一段。是就返回相同的字数，最多是 `most`。
    ///
    /// 逐字比对慢，先用几个数夹住每一小段在比对结果里能有几个字相同：夹得准就不用比。
    fn fit(&mut self, pieces: Range<usize>, most: usize, effort: &mut Effort) -> Option<usize> {
        let (one, heads) = (self.one.key(), &self.heads);
        let length: usize = pieces.clone().map(|at| self.length(at)).sum();
        let work = one.len().saturating_mul(length);
        // 能数准最长公共子序列，不等于逐字比对也一定选中它。只有逐字比对
        // 保证最优时，才可以拿这个数直接打分，否则会挤掉本来分不清的另一种拆法。
        if work <= EXACT_DIFF_WORK {
            // 它前面的合起来最多占去这么多，后面的各占去这么多，剩下的都是它的。
            let mut behind = 0;
            let sure = |(place, piece): (usize, usize)| {
                let own = most.saturating_sub(heads.same[place] + behind);
                behind += self.alone[&piece].unwrap_or(0);
                mostly_from(own, self.length(piece))
            };
            if pieces.clone().enumerate().rev().all(sure) {
                return Some(most);
            }
            // 倒过来再数一遍，两头一对，就知道比对结果在两小段之间能从哪里切开。
            effort.spend(one.len().div_ceil(64) * length + one.len() * pieces.len() / 8);
            let backward = self.backward.get_or_insert_with(|| {
                let turned: Vec<_> = one.iter().rev().copied().collect();
                Counter::new(&turned)
            });
            backward.restart();
            self.tails.restart();
            for piece in pieces.clone().rev() {
                backward.feed(self.many[piece].key().iter().rev());
                self.tails.push(backward);
            }
            let count = pieces.len();
            let bounds = |cut: &dyn Fn(usize) -> (usize, usize)| {
                let (mut after, mut sure) = ((most, most), true);
                for (place, piece) in pieces.clone().enumerate().rev() {
                    let before = if place == 0 { (0, 0) } else { cut(place) };
                    if !mostly_from(after.1 - before.0, self.length(piece)) {
                        return Some(false);
                    }
                    sure &= mostly_from(after.0.saturating_sub(before.1), self.length(piece));
                    after = before;
                }
                sure.then_some(true)
            };
            // 先粗算，说不准再细看每一处。
            let rough = |place| (most - self.tails.same[count - place], heads.same[place]);
            let fine = |place| {
                let (front, back) = (heads.marks(place), self.tails.marks(count - place));
                cuts(front, back, one.len(), most)
            };
            match bounds(&rough).or_else(|| bounds(&fine)) {
                Some(true) => return Some(most),
                Some(false) => return None,
                None => {}
            }
        }
        let total = one.len() + length;
        // 超过逐字精确范围后走有上限的比对。已经逐段数过的，再按整串数一遍计费。
        if work > EXACT_DIFF_WORK && work <= EXACT_COUNT_WORK {
            effort.spend(one.len().div_ceil(64) * length);
        } else {
            effort.spend(total * (total - 2 * most) / 2);
        }
        let pieces = &self.many[pieces];
        let joined: Vec<char> = pieces
            .iter()
            .flat_map(|piece| piece.key())
            .copied()
            .collect();
        let blocks = matching(one, &joined);
        let mut start = 0;
        for piece in pieces {
            let end = start + piece.key().len();
            let same = blocks
                .iter()
                .map(|&(_, at, len)| end.min(at + len).saturating_sub(start.max(at)))
                .sum();
            if !mostly_from(same, piece.key().len()) {
                return None;
            }
            start = end;
        }
        let same = blocks.iter().map(|block| block.2).sum();
        similar_enough(same, total).then_some(same)
    }
}

/// 一小段一小段接着数，每加一小段记下的样子。
#[derive(Default)]
struct Sums {
    /// 合起来按先后有几个字也在这一段里。最前面多一项。
    same: Vec<usize>,
    /// [`Counter::marks`]，一份挨着一份。
    marks: Vec<u64>,
}

impl Sums {
    fn restart(&mut self) {
        self.same.clear();
        self.same.push(0);
        self.marks.clear();
    }

    fn push(&mut self, counter: &Counter) {
        self.same.push(counter.same());
        self.marks.extend(counter.marks());
    }

    fn marks(&self, pieces: usize) -> &[u64] {
        let words = self.marks.len() / (self.same.len() - 1);
        &self.marks[(pieces - 1) * words..pieces * words]
    }
}

/// 最好的比对结果从中间切开，前半最少、最多有几个字相同。
///
/// `front` 是前半从头数的样子，`back` 是后半倒着数的样子；这一段有 `length` 个字，一共有 `most` 个字相同。
fn cuts(front: &[u64], back: &[u64], length: usize, most: usize) -> (usize, usize) {
    let hit = |marks: &[u64], at: usize| usize::from(marks[at / 64] >> (at % 64) & 1 == 0);
    let mut before = 0;
    let mut behind: usize = (0..length).map(|at| hit(back, at)).sum();
    let mut found = (usize::MAX, 0);
    for at in 0..=length {
        if before + behind == most {
            found = (found.0.min(before), before);
        }
        if at < length {
            before += hit(front, at);
            behind -= hit(back, length - 1 - at);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 两头一对得出的范围，要和把每一种切法都试一遍得出的一样。
    #[test]
    fn cuts_agree_with_trying_every_place() {
        let mut seed = 9_u32;
        let mut text = |length: u32| -> Vec<char> {
            let letter = |_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                char::from(b'a' + (seed >> 24) as u8 % 5)
            };
            (0..length).map(letter).collect()
        };
        for round in 0..200 {
            let (one, two, three) = (text(1 + round), text(1 + round % 41), text(1 + round % 67));
            let same = |a: &[char], b: &[char]| Counter::new(a).count(b, 0).0.unwrap();
            let turned = |text: &[char]| -> Vec<char> { text.iter().rev().copied().collect() };
            let (mut front, mut back) = (Counter::new(&one), Counter::new(&turned(&one)));
            front.feed(&two);
            back.feed(three.iter().rev());
            let most = same(&one, &[&two[..], &three].concat());
            let tried: Vec<_> = (0..=one.len())
                .map(|at| (same(&one[..at], &two), same(&one[at..], &three)))
                .filter(|(before, behind)| before + behind == most)
                .map(|one| one.0)
                .collect();
            let expected = (*tried.iter().min().unwrap(), *tried.iter().max().unwrap());
            assert_eq!(cuts(front.marks(), back.marks(), one.len(), most), expected);
        }
    }
}
