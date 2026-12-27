//! 成片相似的稿子里，先估出每一段照先后大约该在对面的哪里，细比时只看那附近。
//!
//! 一段自己认不准，连着几段一起认：几段里少见的字，在对面挨着的几段里也对得上，就是那里。
//! 认准的再按先后去掉离群的，中间的按比例匀开。

use crate::{
    like::Item,
    nearby::Nearby,
    pair::longest_rise,
    tuning::{COURSE_LEAD_PERCENT, COURSE_RUN, COURSE_WEIGHT, NARROW_LOOKUPS_PER_CHAR},
};

/// 一段在对面的大约位置。
#[derive(Clone, Copy)]
pub(crate) struct Home {
    pub(crate) at: usize,
    /// 真正的位置最多可能偏开几段。
    pub(crate) doubt: usize,
    /// 夹在同一处的对面有这么多倍的字，每段就多看这么多倍。总共看多少还是只和字数成比例。
    pub(crate) scale: usize,
}

pub(crate) struct Course {
    pub(crate) old: Vec<Home>,
    pub(crate) new: Vec<Home>,
}

impl Course {
    pub(crate) fn new(old: &[&Item], new: &Nearby) -> Self {
        let runs = runs(old, new);
        let steady = longest_rise(&runs.iter().map(|one| one.1).collect::<Vec<_>>());
        let sure = runs.into_iter().zip(steady).filter(|one| one.1);
        let sure: Vec<_> = sure.map(|one| one.0).collect();
        let turned: Vec<_> = sure.iter().map(|&(old, new)| (new, old)).collect();
        let old = edges(old.iter().map(|item| item.key().len()));
        let new = edges((0..new.len()).map(|at| new.length(at)));
        Self {
            old: between(&sure, &old, &new),
            new: between(&turned, &new, &old),
        }
    }
}

/// 每一段从第几个字起，最后多一项是一共几个字。
fn edges(lengths: impl Iterator<Item = usize>) -> Vec<usize> {
    let sum = |total: &mut usize, length| {
        *total += length;
        Some(*total)
    };
    std::iter::once(0).chain(lengths.scan(0, sum)).collect()
}

/// 从旧稿的哪些段起，连着几段在新稿里认得准从哪里起。
fn runs(old: &[&Item], new: &Nearby) -> Vec<(usize, usize)> {
    let lists: Vec<_> = old.iter().map(|item| telling(item, new)).collect();
    let lookups: usize = lists.iter().flatten().map(|one| one.0.len()).sum();
    let chars: usize = old.iter().map(|item| item.key().len()).sum();
    // 查的次数有上限，不够每段都起一次头，就隔几段起一次。
    let step = (lookups * COURSE_RUN)
        .div_ceil(chars * NARROW_LOOKUPS_PER_CHAR + 1)
        .max(1);
    let mut scores = vec![0; new.len() + COURSE_RUN];
    let mut found = Vec::new();
    for start in (0..old.len()).step_by(step) {
        let mut touched = Vec::new();
        for (ahead, own) in lists[start..].iter().take(COURSE_RUN).enumerate() {
            for &(list, weight) in own {
                for &at in list {
                    // 这几段的头一段照此该在哪里。
                    let slot = at as usize + COURSE_RUN - ahead;
                    if scores[slot] == 0 {
                        touched.push(slot);
                    }
                    scores[slot] += weight;
                }
            }
        }
        let best = touched.iter().map(|&slot| (scores[slot], slot)).max();
        let others = touched
            .iter()
            .filter(|&&slot| Some(slot) != best.map(|one| one.1));
        let second = others.map(|&slot| scores[slot]).max().unwrap_or(0);
        // 第二像的也差不多像，就不算认准。
        if let Some((score, slot)) = best
            && slot >= COURSE_RUN
            && score * 100 >= second * (100 + COURSE_LEAD_PERCENT)
        {
            found.push((start, slot - COURSE_RUN));
        }
        touched.into_iter().for_each(|slot| scores[slot] = 0);
    }
    found
}

/// 一段里少见的字各出现在哪些段，和它们的分量。最少见的在前，够说明问题就行。
fn telling<'n>(item: &Item, new: &'n Nearby) -> Vec<(&'n [u32], u32)> {
    let mut enough = 0;
    let weigh = |list: &'n [u32]| {
        // 半数以上的段都有的字说明不了什么；每少见一半，分量加一。
        let weight = (new.len() / list.len()).ilog2();
        let useful = weight > 0 && enough < COURSE_WEIGHT;
        enough += weight;
        useful.then_some((list, weight))
    };
    new.lists(item).into_iter().map_while(weigh).collect()
}

/// `sure` 是认准的段：本稿、对面。`own`、`other` 是两边每一段从第几个字起。
///
/// 中间的按字数匀开，不按段数：拆开、并起来的，段数变了，字数差不多。
fn between(sure: &[(usize, usize)], own: &[usize], other: &[usize]) -> Vec<Home> {
    let mut homes = Vec::with_capacity(own.len());
    let mut last = (0, 0);
    for &next in sure.iter().chain([&(own.len() - 1, other.len() - 1)]) {
        let mine = own[next.0] - own[last.0];
        let their = other[next.1] - other[last.1];
        let count = next.1 - last.1;
        // 两边的字数差多少，就可能偏开那么多字的段；对面夹在中间的一共也只有这么多段。
        let doubt = (mine.abs_diff(their) * count)
            .div_ceil(their.max(1))
            .min(count);
        let scale = ((mine + their) / (2 * mine).max(1)).max(1);
        let mut at = last.1;
        for start in &own[last.0..next.0] {
            let place = other[last.1] + (start - own[last.0]) * their / mine.max(1);
            while at + 1 < next.1 && other[at + 1] <= place {
                at += 1;
            }
            homes.push(Home {
                at,
                doubt: doubt + COURSE_RUN,
                scale,
            });
        }
        last = next;
    }
    homes
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 只差一个数的几千段，中间删掉一截、又添了一截：估的位置最多偏这么多，要说到做到。
    #[test]
    fn a_home_is_off_by_no_more_than_it_admits() {
        let line = |n: usize| format!("第{n}天，晴，无事。");
        let old: Vec<_> = (0..3_000).map(line).collect();
        let truth = |at: usize| match at {
            0..500 => Some(at),
            500..700 => None,
            700..2_000 => Some(at - 200),
            _ => Some(at - 200 + 90),
        };
        let mut new: Vec<_> = (0..500).chain(700..2_000).map(line).collect();
        new.extend((7_000..7_090).map(line));
        new.extend((2_000..3_000).map(line));
        let (olds, news): (Vec<_>, Vec<_>) = (
            old.iter().map(|text| Item::new(text)).collect(),
            new.iter().map(|text| Item::new(text)).collect(),
        );
        let news: Vec<_> = news.iter().collect();
        let course = Course::new(&olds.iter().collect::<Vec<_>>(), &Nearby::new(&news));
        let mut far = 0;
        for (at, home) in course.old.iter().enumerate() {
            let Some(place) = truth(at) else {
                continue;
            };
            assert!(home.at.abs_diff(place) <= home.doubt, "{at} → {place}");
            let back = course.new[place];
            assert!(back.at.abs_diff(at) <= back.doubt, "{place} → {at}");
            far += usize::from(home.doubt > 2 * COURSE_RUN);
        }
        // 大多数都要估得准，不然等于没有收窄。
        assert!(far < 300, "{far}");
    }
}
