//! 两段像不像：只比文字和数字，先看记号、再数字数，够像了才按先后细比。

use std::mem;

use crate::{
    diff::matching,
    quick::{QuickSet, scatter},
    tuning::{EXACT_COUNT_WORK, SIMILAR_PERCENT},
};

/// 待配的一段或一句。
pub(crate) struct Item<'a> {
    pub(crate) text: &'a str,
    /// 用来比较的字：只留文字和数字，全角字母数字换成半角。一个都没有时（如“＊＊＊”）留全部，只认逐字相同。
    key: Vec<char>,
    pub(crate) sorted: Vec<char>,
    pub(crate) sketch: Sketch,
    pub(crate) wordless: bool,
}

impl<'a> Item<'a> {
    pub(crate) fn new(text: &'a str) -> Self {
        let mut key: Vec<char> = letters(text).collect();
        let wordless = key.is_empty();
        if wordless {
            key = text.chars().collect();
        }
        Self::with_key(text, key, wordless)
    }

    fn with_key(text: &'a str, key: Vec<char>, wordless: bool) -> Self {
        let mut sorted = key.clone();
        sorted.sort_unstable();
        Self {
            text,
            sketch: Sketch::new(&sorted),
            key,
            sorted,
            wordless,
        }
    }

    /// 相连的几段合起来，只用来比较。
    pub(crate) fn joined(items: &[Item]) -> Item<'static> {
        let key = items.iter().flat_map(|item| &item.key).copied().collect();
        Item::with_key("", key, items.iter().all(|item| item.wordless))
    }

    /// 只留文字和数字；一个都没有时是全部。
    pub(crate) fn key(&self) -> &[char] {
        &self.key
    }

    /// 不看次序时，两段里短的那段最多有几个字也在长的那段里。见 [`most_shared`]。
    pub(crate) fn most_shared(&self, other: &Item) -> usize {
        most_shared(
            (self.key.len(), self.sketch.words()),
            (other.key.len(), other.sketch.words()),
        )
    }

    /// 有多少个字，不算标点和空白。
    pub(crate) fn words(&self) -> usize {
        if self.wordless { 0 } else { self.key.len() }
    }
}

/// 一段里有哪些字的粗略记号，用来先筛掉明显不像的，不用一个字一个字数。
///
/// 每个字连同它是第几次出现，散到一位上。从窄到宽存几份，长短不同的两段拿一样宽的比。
pub(crate) struct Sketch(Vec<u64>);

impl Sketch {
    /// 最宽的一份占几个机器字：平均每个字至少五位，撞在一起的不多。
    fn width(length: usize) -> usize {
        (length * 5).div_ceil(64).next_power_of_two()
    }

    fn new(sorted: &[char]) -> Self {
        let width = Self::width(sorted.len());
        // 宽 n 的那一份从第 n-1 个开始。
        let mut words = vec![0; 2 * width - 1];
        for (c, times) in counted(sorted) {
            let mark = u64::from(u32::from(c)) | u64::from(times) << 32;
            let place = scatter(mark) as usize % (width * 64);
            words[width - 1 + place / 64] |= 1 << (place % 64);
        }
        // 宽的对折起来就是窄的。
        let mut wide = width;
        while wide > 1 {
            let half = wide / 2;
            for at in 0..half {
                words[half - 1 + at] = words[wide - 1 + at] | words[wide - 1 + half + at];
            }
            wide = half;
        }
        Self(words)
    }

    pub(crate) fn words(&self) -> &[u64] {
        &self.0
    }
}

/// 排好的字，附每个字是第几次出现，从 0 数。
pub(crate) fn counted(sorted: &[char]) -> impl Iterator<Item = (char, u32)> {
    let (mut last, mut times) = (None, 0);
    sorted.iter().map(move |&c| {
        times = if last == Some(c) { times + 1 } else { 0 };
        last = Some(c);
        (c, times)
    })
}

/// 不看次序时，短的那段最多有几个字也在长的那段里。每段给字数和记号。
///
/// 不同的字可能落在同一位，所以会估多，不会估少。
pub(crate) fn most_shared(one: (usize, &[u64]), other: (usize, &[u64])) -> usize {
    let (short, long) = if one.0 <= other.0 {
        (one, other)
    } else {
        (other, one)
    };
    // 两份都有的宽度里取最宽的，也就是短的那段最后存的一份。
    let part = short.1.len() / 2..short.1.len();
    let words = short.1[part.clone()].iter().zip(&long.1[part]);
    let missing: u32 = words.map(|(own, their)| (own & !their).count_ones()).sum();
    short.0 - missing as usize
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

/// 测试里数比较了多少次，用来看比较次数随段落数怎样涨。正式程序里什么也不做。
pub(crate) fn count_work(_times: usize) {
    #[cfg(test)]
    WORK.set(WORK.get() + _times);
}

#[cfg(test)]
thread_local! {
    pub(crate) static WORK: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// 相同的字够不够多（[`SIMILAR_PERCENT`]）。`total` 是两段一共多少个字。
pub(crate) fn similar_enough(same: usize, total: usize) -> bool {
    same >= least_similar(total)
}

/// 两段一共 `total` 个字时，至少要有这么多字相同才算像。
pub(crate) fn least_similar(total: usize) -> usize {
    (SIMILAR_PERCENT * total).div_ceil(200)
}

/// 一小段的 `piece` 个字里有 `same` 个出自对方，够不够多。
pub(crate) fn mostly_from(same: usize, piece: usize) -> bool {
    same * 100 >= SIMILAR_PERCENT.saturating_mul(piece)
}

/// 不看次序时两段有几个字相同。
pub(crate) fn most_in_common(one: &Item, other: &Item) -> usize {
    count_work(1);
    common_sorted(&one.sorted, &other.sorted)
}

pub(crate) fn common_sorted(a: &[char], b: &[char]) -> usize {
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
    /// 每种字在 `masks` 里从哪里开始。要查的次数极多，所以自己排一张稀疏的表：撞上了就往后挪一格，
    /// [`Counter::NONE`] 是空格。
    places: Vec<(char, u32)>,
    /// 每种字出现在哪些位置，一位一个字。
    masks: Vec<u64>,
    /// 还没有配上的位置是 1。
    open: Vec<u64>,
}

impl Counter {
    const NONE: u32 = u32::MAX;

    pub(crate) fn new(key: &[char]) -> Self {
        let width = key.len().div_ceil(64);
        let size = (key.len() * 4).next_power_of_two();
        let mut counter = Self {
            places: vec![(char::MAX, Self::NONE); size],
            masks: Vec::with_capacity(key.len() * width.min(4)),
            open: vec![u64::MAX; width],
        };
        for (at, &c) in key.iter().enumerate() {
            let slot = counter.slot(c);
            if counter.places[slot].1 == Self::NONE {
                counter.places[slot] = (c, counter.masks.len() as u32);
                counter.masks.resize(counter.masks.len() + width, 0);
            }
            let place = counter.places[slot].1 as usize;
            counter.masks[place + at / 64] |= 1 << (at % 64);
        }
        counter
    }

    /// `c` 在表里的那一格；表里没有时是它该放的空格。表里至少空着四分之三，总能找到。
    fn slot(&self, c: char) -> usize {
        let last = self.places.len() - 1;
        let mut slot = scatter(u32::from(c).into()) as usize & last;
        while self.places[slot].1 != Self::NONE && self.places[slot].0 != c {
            slot = (slot + 1) & last;
        }
        slot
    }

    pub(crate) fn restart(&mut self) {
        self.open.fill(u64::MAX);
    }

    /// 数到一半先另外数一件事，数完接着原来的数。
    pub(crate) fn aside<T>(&mut self, count: impl FnOnce(&mut Self) -> T) -> T {
        let fresh = vec![u64::MAX; self.open.len()];
        let kept = mem::replace(&mut self.open, fresh);
        let found = count(self);
        self.open = kept;
        found
    }

    pub(crate) fn feed<'k>(&mut self, key: impl IntoIterator<Item = &'k char>) {
        for &c in key {
            let place = self.places[self.slot(c)].1;
            if place == Self::NONE {
                continue;
            }
            let mut carry = false;
            for (open, mask) in self.open.iter_mut().zip(&self.masks[place as usize..]) {
                let sum;
                (sum, carry) = open.carrying_add(*open & mask, carry);
                *open = sum | (*open & !mask);
            }
        }
    }

    /// 从头数一段，看相同的能不能有 `least` 个。眼看凑不够就停，返回 `None`；第二项是喂了几个字。
    pub(crate) fn count(&mut self, key: &[char], least: usize) -> (Option<usize>, usize) {
        self.restart();
        let mut fed = 0;
        for part in key.chunks(16) {
            self.feed(part);
            fed += part.len();
            if self.same() + key.len() - fed < least {
                return (None, fed);
            }
        }
        (Some(self.same()), fed)
    }

    /// 数到现在的样子：第几位是 0，头几个字里相同的就在那里多一个。
    pub(crate) fn marks(&self) -> &[u64] {
        &self.open
    }

    pub(crate) fn same(&self) -> usize {
        // 末尾用不到的位一直是 1，不会算进来。
        let closed: u32 = self.open.iter().map(|open| open.count_zeros()).sum();
        closed as usize
    }
}

/// 两段按先后有几个字相同；到不了 `least` 个时是 `None`。
///
/// `counter` 由调用方留着，同一个 `one` 连着比几段时不用重建；换了 `one` 要清空。
pub(crate) fn same_in_order(
    counter: &mut Option<Counter>,
    one: &Item,
    other: &Item,
    least: usize,
) -> Option<usize> {
    count_work(1);
    let same = if one.key.len().saturating_mul(other.key.len()) > EXACT_COUNT_WORK {
        let blocks = matching(&one.key, &other.key);
        blocks.iter().map(|block| block.2).sum()
    } else {
        let counter = counter.get_or_insert_with(|| Counter::new(&one.key));
        counter.count(&other.key, least).0?
    };
    (same >= least).then_some(same)
}

/// 两段够不够像（[`SIMILAR_PERCENT`]，还要有两个连着的字相同），够的返回按先后有几个字相同。
/// `counter` 的用法见 [`same_in_order`]。
pub(crate) fn alike(counter: &mut Option<Counter>, one: &Item, other: &Item) -> Option<usize> {
    let total = one.key.len() + other.key.len();
    let least = one.key.len().min(other.key.len());
    if one.wordless
        || other.wordless
        || !similar_enough(least, total)
        || !similar_enough(one.most_shared(other), total)
        || !similar_enough(most_in_common(one, other), total)
    {
        return None;
    }
    let same = same_in_order(counter, one, other, least_similar(total))?;
    let twos: QuickSet<&[char]> = one.key.windows(2).collect();
    let linked = one.key == other.key || other.key.windows(2).any(|two| twos.contains(two));
    linked.then_some(same)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 固定的伪随机文字，只用 `kinds` 种字母，重复的多。
    fn text(seed: &mut u32, length: usize, kinds: u8) -> String {
        let letter = |_| {
            *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            char::from(b'a' + (*seed >> 24) as u8 % kinds)
        };
        (0..length).map(letter).collect()
    }

    /// 教科书上的算法：最长公共子序列有多长。
    fn longest_common(one: &[char], two: &[char]) -> usize {
        let mut row = vec![0; two.len() + 1];
        for a in one {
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
        row[two.len()]
    }

    #[test]
    fn counting_agrees_with_the_textbook_method() {
        let mut seed = 7;
        for (left, right) in [
            (1, 1),
            (5, 9),
            (63, 70),
            (64, 64),
            (65, 40),
            (130, 200),
            (3, 0),
        ] {
            let (one, two) = (text(&mut seed, left, 6), text(&mut seed, right, 6));
            let (one, two): (Vec<_>, Vec<_>) = (one.chars().collect(), two.chars().collect());
            let expected = longest_common(&one, &two);
            let mut counter = Counter::new(&one);
            counter.feed(&two[..right / 2]);
            counter.feed(&two[right / 2..]);
            assert_eq!(counter.same(), expected, "{left} {right}");
            assert_eq!(counter.count(&two, 0), (Some(expected), right));
        }
    }

    /// 提前停下的，都是真的凑不够；够的一个不漏。
    #[test]
    fn giving_up_early_never_loses_a_match() {
        let mut seed = 11;
        for round in 0..300 {
            let (left, right) = (1 + round % 90, 1 + round * 7 % 90);
            let (one, two) = (text(&mut seed, left, 5), text(&mut seed, right, 5));
            let (one, two) = (Item::new(&one), Item::new(&two));
            let same = longest_common(one.key(), two.key());
            for least in [0, same, same + 1, left + right] {
                let found = same_in_order(&mut None, &one, &two, least);
                assert_eq!(found, (same >= least).then_some(same));
            }
        }
    }

    /// 记号是拿来筛的：只能估多，估少一次就会漏掉一对。
    #[test]
    fn a_sketch_never_underestimates() {
        let mut seed = 5;
        let mut close = 0;
        for round in 0..2_000 {
            let (left, right) = (1 + round * 13 % 170, 1 + round * 31 % 230);
            let (one, two) = (text(&mut seed, left, 26), text(&mut seed, right, 26));
            let (one, two) = (Item::new(&one), Item::new(&two));
            let (real, guess) = (most_in_common(&one, &two), one.most_shared(&two));
            assert!(real <= guess, "{left} {right}：{real} {guess}");
            assert!(real <= two.most_shared(&one), "{right} {left}");
            close += usize::from(guess * 10 <= real * 11 + 20);
        }
        // 估得也不能太离谱，不然筛不掉什么。
        assert!(close > 1_800, "{close}");
    }
}
