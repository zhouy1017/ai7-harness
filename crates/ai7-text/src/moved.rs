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
        MOVED_SHARED_PERCENT, SIMILAR_PERCENT, SWAP_REACH,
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
/// 短段自己不参加认，但它要是和某个长段更像，也算一个对手。两头没查完的记入 `crowded`，留给最后找去向。
pub(crate) fn find(
    old: &[&Item],
    new: &[&Item],
    crowded: &mut Unclear,
) -> (Vec<(usize, usize)>, Vec<Unclear>) {
    if old.is_empty() || new.is_empty() {
        return Default::default();
    }
    let mut among_new = Search::new(new, MAX_LOOKUPS_PER_CHAR);
    let from_old: Vec<_> = old.iter().map(|item| among_new.near(item, 0)).collect();
    let mut among_old = Search::new(old, MAX_LOOKUPS_PER_CHAR);

    let mut found = Vec::new();
    let mut old_left = vec![true; old.len()];
    let mut new_left = vec![true; new.len()];
    let mut reverse = vec![None; new.len()];
    for (at, near) in from_old.iter().enumerate() {
        if near.crowded {
            crowded.0.push(at);
        }
        let Some(other) = near.only() else { continue };
        let back = reverse[other].get_or_insert_with(|| {
            let back = among_old.near(new[other], 0);
            if back.crowded {
                crowded.1.push(other);
            }
            back.only()
        });
        if *back == Some(at) {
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
    /// 找一段时平均每个字最多查这么多处，超过就算候选太多。
    lookups_per_char: usize,
    /// 每一段和正在找的这一段共有几对字，用完清零。
    shared: Vec<u32>,
}

impl<'a> Search<'a> {
    pub(crate) fn new(items: &'a [&'a Item<'a>], lookups_per_char: usize) -> Self {
        Self {
            items,
            nearby: Nearby::new(items),
            lookups_per_char,
            shared: vec![0; items.len()],
        }
    }

    /// 找和 `item` 像的，只列比 `above` 更像的。
    pub(crate) fn near(&mut self, item: &Item, above: usize) -> Near {
        if item.words() < MOVED_CHARS {
            return Near::default();
        }
        // 低于这个程度的，连对手也算不上。
        let floor = (MOVED_PERCENT - MOVED_LEAD_PERCENT) * PERCENT;
        let own = item.key().len();
        // 至少要有这么多字相同，才比 `floor` 更像。
        let least =
            |floor: usize, their: usize| ((floor + 1) * (own + their)).div_ceil(2 * 100 * PERCENT);
        let (worth, crowded) = self.likely(item, |their| own.min(their) >= least(floor, their));
        let mut near = Near {
            rivals: Vec::new(),
            crowded,
        };
        let mut counter = None;
        for at in worth {
            let their = self.nearby.length(at);
            let least = least(floor.max(above), their);
            if self.nearby.most_shared(item, at) < least
                || own > 64 && most_in_common(item, self.items[at]) < least
            {
                continue;
            }
            if let Some(same) = same_in_order(&mut counter, item, self.items[at], least) {
                near.rivals.push((at, likeness(same, own + their)));
            }
        }
        near.rivals.sort_by_key(|&(at, score)| (Reverse(score), at));
        near
    }

    /// `item` 可能在哪几段：短的那段有六成的字按先后出自长的那段，和配段、拆并用的是同一条线。
    /// `counts` 说哪几段算数。最多列 [`SWAP_REACH`] 段。第二项是有没有因为候选太多没查完。
    /// 只用来说明它还在、分不清是哪一段，不拿来认挪动，所以多短都找。
    pub(crate) fn whereabouts(
        &mut self,
        item: &Item,
        counts: impl Fn(usize) -> bool,
    ) -> (Vec<usize>, bool) {
        let own = item.key().len();
        let least = |their: usize| (SIMILAR_PERCENT * own.min(their)).div_ceil(100);
        let (worth, crowded) = self.likely(item, |_| true);
        let mut counter = None;
        let alike = |&at: &usize| {
            let least = least(self.nearby.length(at));
            counts(at)
                && self.nearby.most_shared(item, at) >= least
                && same_in_order(&mut counter, item, self.items[at], least).is_some()
        };
        (
            worth.into_iter().filter(alike).take(SWAP_REACH).collect(),
            crowded,
        )
    }

    /// 和 `item` 共有的“连着的两个字”够多的段，共有得多的在前。`fits` 看对面的长短合不合格。
    /// 第二项是候选太多，没有全看。
    fn likely(&mut self, item: &Item, fits: impl Fn(usize) -> bool) -> (Vec<usize>, bool) {
        let mut crowded = false;
        let lists = self.nearby.lists(item);
        // 最常见的几对字不查：漏掉它们，也不会漏掉共有得够多的段。
        let twos = item.key().len().saturating_sub(1);
        let needed = (twos * MOVED_SHARED_PERCENT / 100).max(1);
        let skipped = needed / 2;
        let mut lookups = 0;
        let mut seen = Vec::new();
        for list in &lists[..lists.len().saturating_sub(skipped)] {
            if lookups + list.len() > self.lookups_per_char * item.key().len() {
                crowded = true;
                break;
            }
            lookups += list.len();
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

        let worth = seen.iter().copied().filter(|&at| {
            let shared = self.shared[at as usize] as usize;
            shared >= needed - skipped && fits(self.nearby.length(at as usize))
        });
        // 共有得多的在前，一样多的照先后。并成一个数，排起来快。
        let rank = |at: u32| u64::from(u32::MAX - self.shared[at as usize]) << 32 | u64::from(at);
        let mut worth: Vec<u64> = worth.map(rank).collect();
        seen.iter()
            .for_each(|&other| self.shared[other as usize] = 0);
        if worth.len() > MAX_RIVALS {
            crowded = true;
            worth.select_nth_unstable(MAX_RIVALS);
            worth.truncate(MAX_RIVALS);
        }
        worth.sort_unstable();
        (
            worth.into_iter().map(|at| at as u32 as usize).collect(),
            crowded,
        )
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
            &mut Unclear::default(),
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
