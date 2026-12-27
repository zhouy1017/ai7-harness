//! 在许多段里找可能像某一段的：按“连着的两个字”查表，再看一眼记号，不两两全比。

use std::ops::Range;

use crate::{
    course::Home,
    like::{Item, count_work, counted, most_shared},
    quick::QuickMap,
    tuning::{MAX_NEARBY, MAX_NEARBY_PER_CHAR, NARROW_LOOKUPS_PER_CHAR},
};

/// 一批段，和其中每一种“连着的两个字”出现在哪些段。没有任何两个连着的字相同的，不算像。
pub(crate) struct Nearby {
    index: QuickMap<(char, char), Vec<u32>>,
    /// 每一段有几个字、它的记号在 `sketches` 里到哪里为止；最前面多一项。挨着存，连着看很多段时才快。
    briefs: Vec<(u32, u32)>,
    sketches: Vec<u64>,
}

impl Nearby {
    pub(crate) fn new(items: &[&Item]) -> Self {
        let mut index: QuickMap<_, Vec<u32>> = QuickMap::default();
        let mut briefs = vec![(0, 0)];
        let mut sketches = Vec::new();
        for (number, item) in items.iter().enumerate() {
            let number = number as u32;
            sketches.extend(item.sketch.words());
            briefs.push((item.key().len() as u32, sketches.len() as u32));
            if item.wordless {
                continue;
            }
            for two in item.key().windows(2) {
                let found = index.entry((two[0], two[1])).or_default();
                if found.last() != Some(&number) {
                    found.push(number);
                }
            }
        }
        Self {
            index,
            briefs,
            sketches,
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.briefs.len() - 1
    }

    /// 第几段有多少个字。
    pub(crate) fn length(&self, at: usize) -> usize {
        self.briefs[at + 1].0 as usize
    }

    /// 不看次序时，`item` 和第几段里短的那段，最多有几个字也在长的那段里。会估多，不会估少。
    pub(crate) fn most_shared(&self, item: &Item, at: usize) -> usize {
        let (start, (length, end)) = (self.briefs[at].1, self.briefs[at + 1]);
        most_shared(
            (item.key().len(), item.sketch.words()),
            (
                length as usize,
                &self.sketches[start as usize..end as usize],
            ),
        )
    }

    /// `item` 里每一种“连着的两个字”各出现在哪些段，短的在前。
    pub(crate) fn lists(&self, item: &Item) -> Vec<&[u32]> {
        let mut twos: Vec<_> = item.key().windows(2).map(|two| (two[0], two[1])).collect();
        twos.sort_unstable();
        twos.dedup();
        let lists = twos.iter().filter_map(|two| self.index.get(two));
        let mut lists: Vec<_> = lists.map(Vec::as_slice).collect();
        lists.sort_by_key(|list| list.len());
        lists
    }

    /// 查一遍 `item` 的字要看多少处。
    pub(crate) fn lookups(&self, item: &Item) -> usize {
        let twos = item.key().windows(2);
        let list = |two: &[char]| self.index.get(&(two[0], two[1])).map_or(0, Vec::len);
        twos.map(list).sum()
    }

    /// 和 `item` 有两字相连相同的段，不保证排好次序。
    ///
    /// 给了 `home` 时，到处都像的段只在那前后找 [`MAX_NEARBY`] 段。返回的第二项是这样少找时，
    /// 前后各找了几段。
    pub(crate) fn near(
        &self,
        item: &Item,
        home: Option<Home>,
        seen: &mut Seen,
    ) -> (Vec<u32>, Option<usize>) {
        if item.wordless {
            return (Vec::new(), None);
        }
        let all = 0..self.len();
        let Some(Home { at, scale, .. }) = home else {
            return (self.within(item, &all, seen), None);
        };
        let reach = MAX_NEARBY / 2 * scale;
        let close = at.saturating_sub(reach)..at + reach;
        let most = item.key().len() * scale;
        if self.lookups(item) > most * NARROW_LOOKUPS_PER_CHAR {
            return (self.within(item, &close, seen), Some(reach));
        }
        let mut found = self.within(item, &all, seen);
        if found.len() <= (most * MAX_NEARBY_PER_CHAR).max(2 * reach) {
            return (found, None);
        }
        found.retain(|&at| close.contains(&(at as usize)));
        (found, Some(reach))
    }

    fn within(&self, item: &Item, range: &Range<usize>, seen: &mut Seen) -> Vec<u32> {
        let mut found = Vec::new();
        seen.now += 1;
        seen.times.resize(self.len(), 0);
        for two in item.key().windows(2) {
            let Some(mut list) = self.index.get(&(two[0], two[1])).map(Vec::as_slice) else {
                continue;
            };
            if range.len() < self.len() {
                let place = |at: usize| list.partition_point(|&other| (other as usize) < at);
                list = &list[place(range.start)..place(range.end)];
            }
            count_work(list.len());
            for &other in list {
                let time = &mut seen.times[other as usize];
                if *time != seen.now {
                    *time = seen.now;
                    found.push(other);
                }
            }
        }
        in_order(&mut found, self.len(), |at| seen.times[at] == seen.now);
        found
    }
}

/// `list` 是 `0..length` 里合格的那些。多得占了一大片时重排成从小到大，挨着存的东西就能连着读。
pub(crate) fn in_order(list: &mut Vec<u32>, length: usize, listed: impl Fn(usize) -> bool) {
    if list.len() * 4 < length {
        return;
    }
    list.resize(length, 0);
    let mut count = 0;
    for at in 0..length {
        // 合不合格没有规律，不用判断跳转才快。
        list[count] = at as u32;
        count += usize::from(listed(at));
    }
    list.truncate(count);
}

/// 哪些段这一次已经列过了。
#[derive(Default)]
pub(crate) struct Seen {
    times: Vec<u32>,
    now: u32,
}

/// 给每一种字编号，同一个字在一段里第几次出现各算一种。两段共有几个号，就是不看次序有几个字相同。
#[derive(Default)]
pub(crate) struct Letters(QuickMap<(char, u32), u32>);

impl Letters {
    pub(crate) fn number(&mut self, items: &[&Item]) -> Numbers {
        let mut number = |letter| {
            let next = self.0.len() as u32;
            *self.0.entry(letter).or_insert(next)
        };
        let mut found = Numbers {
            ends: vec![0],
            all: Vec::new(),
        };
        for item in items {
            found.all.extend(counted(&item.sorted).map(&mut number));
            found.ends.push(found.all.len() as u32);
        }
        found
    }
}

/// 许多段的字的编号，挨着存。
pub(crate) struct Numbers {
    ends: Vec<u32>,
    all: Vec<u32>,
}

impl Numbers {
    pub(crate) fn of(&self, at: usize) -> &[u32] {
        &self.all[self.ends[at] as usize..self.ends[at + 1] as usize]
    }
}

/// 拿一段和许多段比，不看次序各有几个字相同。
pub(crate) struct Common {
    /// 每个编号最近一次出现在第几轮的那一段里。
    rounds: Vec<u32>,
    now: u32,
}

impl Common {
    pub(crate) fn new(letters: &Letters) -> Self {
        Self {
            rounds: vec![0; letters.0.len()],
            now: 0,
        }
    }

    pub(crate) fn set(&mut self, one: &[u32]) {
        self.now += 1;
        one.iter()
            .for_each(|&at| self.rounds[at as usize] = self.now);
    }

    pub(crate) fn with(&self, other: &[u32]) -> usize {
        count_work(1);
        let same = other
            .iter()
            .filter(|&&at| self.rounds[at as usize] == self.now);
        same.count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::like::most_in_common;

    /// 查表找到的，要和一段段比出来的一样多；不看次序的字数也一样。
    #[test]
    fn looking_up_finds_what_comparing_would() {
        let mut seed = 3_u32;
        let mut text = |length: u32| -> String {
            let letter = |_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                char::from(b'a' + (seed >> 24) as u8 % 12)
            };
            (0..length).map(letter).collect()
        };
        let texts: Vec<_> = (0..200).map(|n| text(n % 9)).collect();
        let items: Vec<_> = texts.iter().map(|text| Item::new(text)).collect();
        let items: Vec<_> = items.iter().collect();
        let nearby = Nearby::new(&items);
        let mut letters = Letters::default();
        let numbers = letters.number(&items);
        let (mut common, mut seen) = (Common::new(&letters), Seen::default());
        for (at, item) in items.iter().enumerate() {
            let twos: Vec<_> = item.key().windows(2).collect();
            let linked = |other: &&Item| other.key().windows(2).any(|two| twos.contains(&two));
            let expected: Vec<_> = (0..items.len()).filter(|&at| linked(&items[at])).collect();
            let (found, cut) = nearby.near(item, None, &mut seen);
            let mut found: Vec<_> = found.into_iter().map(|at| at as usize).collect();
            found.sort_unstable();
            assert_eq!((found, cut), (expected, None));
            common.set(numbers.of(at));
            for (other, them) in items.iter().enumerate() {
                assert_eq!(common.with(numbers.of(other)), most_in_common(item, them));
                assert_eq!(nearby.length(other), them.key().len());
                assert_eq!(nearby.most_shared(item, other), item.most_shared(them));
            }
        }
    }
}
