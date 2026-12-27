//! 在全书找挪走的段：前后段都没配上它，只能靠文字自己认。
//!
//! 不两两全比。先按“连着的两个字”列出每一对字出现在哪些段，从少见的查起，共有得够多的才逐字比。
//! 到处都像的套话会有太多候选：到了上限就停，这一段不认挪动，像的列为待重定位。

use std::cmp::Reverse;

use crate::{
    align::Unclear,
    like::{Item, count_work, most_in_common, same_in_order},
    nearby::{Nearby, in_order},
    tuning::{
        MAX_LOOKUPS_PER_CHAR, MAX_RIVALS, MOVED_CHARS, MOVED_LEAD_PERCENT, MOVED_PERCENT,
        MOVED_SHARED_PERCENT,
    },
};

/// 像的程度按万分之几算，全程整数。
const PERCENT: usize = 100;

/// 两段有多像。`total` 是两段一共多少个字。
pub(crate) fn likeness(same: usize, total: usize) -> usize {
    2 * same * 100 * PERCENT / total.max(1)
}

/// 隔得远也认得出是同一段。
pub(crate) fn surely_moved(likeness: usize) -> bool {
    likeness >= MOVED_PERCENT * PERCENT
}

/// 找到的挪动，和分不清的。`old`、`new` 是两稿里还没有去处的段，返回的是在这两个列表里的序号。
///
/// 短段自己不参加认，但它要是和某个长段更像，也算一个对手。
pub(crate) fn find(old: &[&Item], new: &[&Item]) -> (Vec<(usize, usize)>, Vec<Unclear>) {
    if old.is_empty() || new.is_empty() {
        return Default::default();
    }
    let mut among_new = Search::new(new);
    let from_old: Vec<_> = old.iter().map(|item| among_new.near(item, 0)).collect();
    let mut among_old = Search::new(old);

    let mut found = Vec::new();
    let mut old_left = vec![true; old.len()];
    let mut new_left = vec![true; new.len()];
    for (at, near) in from_old.iter().enumerate() {
        if let Some(other) = near.only()
            && among_old.near(new[other], 0).only() == Some(at)
        {
            found.push((at, other));
            old_left[at] = false;
            new_left[other] = false;
        }
    }
    let mut unclear = Vec::new();
    for (at, mut near) in from_old.into_iter().enumerate() {
        // 已经有了去处的新段不再算。
        near.rivals.retain(|&(other, _)| new_left[other]);
        let closest = near.closest();
        if old_left[at] && !closest.is_empty() {
            unclear.push((vec![at], closest.iter().map(|one| one.0).collect()));
        }
    }
    (found, unclear)
}

/// 和一段像的那些段。
#[derive(Default)]
pub(crate) struct Near {
    /// 哪一段、有多像，最像的在前。
    pub(crate) rivals: Vec<(usize, usize)>,
    /// 候选太多，没有全看。
    pub(crate) crowded: bool,
}

impl Near {
    /// 最像的一段，连同和它差不多像的。最像的也不够像时是空的。
    fn closest(&self) -> &[(usize, usize)] {
        let best = self.rivals.first().map_or(0, |one| one.1);
        if !surely_moved(best) {
            return &[];
        }
        let close = |one: &(usize, usize)| one.1 + MOVED_LEAD_PERCENT * PERCENT > best;
        &self.rivals[..self.rivals.partition_point(close)]
    }

    /// 只有一段够像，而且说得准。
    fn only(&self) -> Option<usize> {
        match self.closest() {
            [one] if !self.crowded => Some(one.0),
            _ => None,
        }
    }
}

/// 在一批段里找和某一段像的。
pub(crate) struct Search<'a> {
    items: &'a [&'a Item<'a>],
    nearby: Nearby,
    /// 每一段和正在找的这一段共有几对字，用完清零。
    shared: Vec<u32>,
}

impl<'a> Search<'a> {
    pub(crate) fn new(items: &'a [&'a Item<'a>]) -> Self {
        Self {
            items,
            nearby: Nearby::new(items),
            shared: vec![0; items.len()],
        }
    }

    /// 找和 `item` 像的，只列比 `above` 更像的。
    pub(crate) fn near(&mut self, item: &Item, above: usize) -> Near {
        if item.words() < MOVED_CHARS {
            return Near::default();
        }
        let mut near = Near::default();
        let lists = self.nearby.lists(item);
        // 最常见的几对字不查：漏掉它们，也不会漏掉共有得够多的段。
        let twos = item.key().len() - 1;
        let needed = (twos * MOVED_SHARED_PERCENT / 100).max(1);
        let skipped = needed / 2;
        let mut lookups = 0;
        let mut seen = Vec::new();
        for list in &lists[..lists.len().saturating_sub(skipped)] {
            lookups += list.len();
            if lookups > MAX_LOOKUPS_PER_CHAR * item.key().len() {
                near.crowded = true;
                break;
            }
            for &other in *list {
                let shared = &mut self.shared[other as usize];
                if *shared == 0 {
                    seen.push(other);
                }
                *shared += 1;
            }
        }
        count_work(lookups);
        in_order(&mut seen, self.items.len(), |at| self.shared[at] > 0);

        // 低于这个程度的，连对手也算不上。
        let own = item.key().len();
        let floor = (MOVED_PERCENT - MOVED_LEAD_PERCENT) * PERCENT;
        // 至少要有这么多字相同，才比 `floor` 更像。
        let least = |floor: usize, at: usize| {
            ((floor + 1) * (own + self.nearby.length(at))).div_ceil(2 * 100 * PERCENT)
        };
        let worth = seen.iter().copied().filter(|&at| {
            let (shared, at) = (self.shared[at as usize], at as usize);
            let most = own.min(self.nearby.length(at));
            shared as usize >= needed - skipped && most >= least(floor, at)
        });
        // 共有得多的在前，一样多的照先后。并成一个数，排起来快。
        let rank = |at: u32| u64::from(u32::MAX - self.shared[at as usize]) << 32 | u64::from(at);
        let mut worth: Vec<u64> = worth.map(rank).collect();
        seen.iter()
            .for_each(|&other| self.shared[other as usize] = 0);
        if worth.len() > MAX_RIVALS {
            near.crowded = true;
            worth.select_nth_unstable(MAX_RIVALS);
            worth.truncate(MAX_RIVALS);
        }
        worth.sort_unstable();

        let mut counter = None;
        for at in worth {
            let at = at as u32 as usize;
            let other = self.items[at];
            let least = least(floor.max(above), at);
            if self.nearby.most_shared(item, at) < least
                || own > 64 && most_in_common(item, other) < least
            {
                continue;
            }
            if let Some(same) = same_in_order(&mut counter, item, other, least) {
                let score = likeness(same, own + self.nearby.length(at));
                near.rivals.push((at, score));
            }
        }
        near.rivals.sort_by_key(|&(at, score)| (Reverse(score), at));
        near
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::like::WORK;

    fn search(old: &[String], new: &[String]) -> (Vec<(usize, usize)>, Vec<Unclear>) {
        let items = |texts: &[String]| -> Vec<Item<'static>> {
            let texts = texts.iter();
            texts.map(|text| Item::new(text.clone().leak())).collect()
        };
        let (old, new) = (items(old), items(new));
        find(
            &old.iter().collect::<Vec<_>>(),
            &new.iter().collect::<Vec<_>>(),
        )
    }

    fn one(text: &str) -> Vec<String> {
        text.split('|').map(str::to_owned).collect()
    }

    #[test]
    fn the_lines_are_where_the_table_says() {
        let old = "天地玄黄宇宙洪荒日月盈昃辰宿列张";
        // 十六个字改三个是 81%，改四个是 75%。
        let three = "天地玄黄某宙洪荒某月盈昃辰某列张";
        let four = "天地玄黄某宙洪荒某月盈昃某某列张";
        assert_eq!(search(&one(old), &one(three)).0, [(0, 0)]);
        assert_eq!(search(&one(old), &one(four)), (vec![], vec![]));
        // 第一像的 93%，第二像的 87%：差得不够。第二像的 81%：够了。
        let (first, second) = (
            "天地玄黄宇宙洪荒某月盈昃辰宿列张",
            "天地玄黄某宙洪荒某月盈昃辰宿列张",
        );
        let both = one(&format!("{first}|{second}"));
        assert_eq!(
            search(&one(old), &both),
            (vec![], vec![(vec![0], vec![0, 1])])
        );
        let both = one(&format!("{first}|{three}"));
        assert_eq!(search(&one(old), &both).0, [(0, 0)]);
        // 反过来，两个旧段抢一个新段也一样。
        let both = one(&format!("{first}|{second}"));
        assert_eq!(search(&both, &one(old)).0, []);
        // 十二个字够，十一个字不够。
        assert_eq!(
            search(
                &one("天地玄黄宇宙洪荒日月盈昃"),
                &one("天地玄黄宇宙洪荒日月盈某")
            )
            .0,
            [(0, 0)]
        );
        assert_eq!(
            search(
                &one("天地玄黄宇宙洪荒日月盈"),
                &one("天地玄黄宇宙洪荒日月某")
            ),
            (vec![], vec![])
        );
        // 不够长的不参加认，但它更像时不能装作没看见。最像的排在前面。
        let both = one("天地玄黄宇宙洪荒日月盈某|天地玄黄宇宙洪荒日月盈");
        assert_eq!(
            search(&one("天地玄黄宇宙洪荒日月盈昃"), &both),
            (vec![], vec![(vec![0], vec![1, 0])])
        );
    }

    /// 到处都像的套话：到了上限就停，一段也不认，工作量不超过上限。
    #[test]
    fn too_many_rivals_means_no_answer() {
        let count = MAX_RIVALS + 50;
        let line =
            |n: usize, end: &str| format!("本月{n}日铺子照常开门收进铜钱若干都锁进柜子{end}");
        let old: Vec<_> = (0..count).map(|n| line(n, "里")).collect();
        let new: Vec<_> = (0..count).map(|n| line(n, "中")).collect();
        WORK.set(0);
        let (found, unclear) = search(&old, &new);
        assert_eq!(found, []);
        assert_eq!(unclear.len(), count);
        // 每段逐字比的不超过上限，筛一遍、数一遍各算一次；其余是查表。
        let letters = old.iter().map(|text| text.chars().count()).sum::<usize>();
        assert!(WORK.get() <= count * MAX_RIVALS * 2 + letters * MAX_LOOKUPS_PER_CHAR);
        assert!(WORK.get() <= count * MAX_RIVALS * 2 + letters * count);
    }
}
