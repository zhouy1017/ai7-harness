//! 配好以后再核一遍：长得像的几段换了位置，按先后配会配到别人头上，错了还看不出来。
//!
//! 拿每一对和像它的另一对比：换过来配合起来更像，就换过来；两种配法差不多，两边都列为待重定位，不猜。
//! 三段轮换靠一次次两两交换换到位。附近几段一段段比；隔得远的先按“连着的两个字”找，只看比现在配上的还像的。

use std::ops::Range;

use crate::{
    align::{Group, Unclear},
    like::{Item, alike, same_in_order},
    moved::{Search, likeness, surely_moved},
    quick::QuickMap,
    tuning::{MAX_SWAP_ROUNDS, MOVED_CHARS, SWAP_REACH, UNCLEAR_PERCENT},
};

/// 核一遍 `groups`，换过来的直接改在里面，说不清的加进 `unclear`，由调用方归到一起。
///
/// 已有独立的连续移动证据或逐字相同的对不在这里重排。原地改写的冲突另在 evidence 复查。`lookups_per_char` 见 [`Search`]。
pub(crate) fn recheck(
    old: &[Item],
    new: &[Item],
    groups: &mut Vec<Group>,
    unclear: &mut Vec<Unclear>,
    lookups_per_char: usize,
    runs: &[Option<usize>],
) {
    let (sure, open): (Vec<_>, Vec<_>) = groups.iter().cloned().partition(|group| {
        let single = group.old.len() == 1 && group.new.len() == 1;
        single
            && (old[group.old.start].key() == new[group.new.start].key()
                || runs.get(group.old.start) == Some(&Some(group.new.start)))
    });
    if open.is_empty() {
        return;
    }
    let (old_homes, new_homes) = homes(groups, old.len(), new.len());
    let mut taken = (vec![false; old.len()], vec![false; new.len()]);
    for group in &sure {
        taken.0[group.old.start] = true;
        taken.1[group.new.start] = true;
    }
    let mut stuck = (vec![false; old.len()], vec![false; new.len()]);
    for (olds, news) in unclear.iter() {
        if bounded(old, new, olds, news, runs) {
            olds.iter().for_each(|&i| taken.0[i] = true);
            news.iter().for_each(|&j| taken.1[j] = true);
        }
        olds.iter().for_each(|&at| stuck.0[at] = true);
        news.iter().for_each(|&at| stuck.1[at] = true);
    }
    let old_side = Units::new(old, open.iter().map(|group| &group.old), &taken.0);
    let new_side = Units::new(new, open.iter().map(|group| &group.new), &taken.1);
    let mut table = Table {
        partner_of_old: vec![None; old_side.ranges.len()],
        partner_of_new: vec![None; new_side.ranges.len()],
        same: QuickMap::default(),
        olds: old_side.items(old),
        news: new_side.items(new),
        old_ranges: &old_side.ranges,
        new_ranges: &new_side.ranges,
    };
    for group in &open {
        let (one, other) = (old_side.unit(&group.old), new_side.unit(&group.new));
        table.join(one, other);
    }

    let first = table.partner_of_old.clone();
    let edges = table.edges(&old_homes, &new_homes, lookups_per_char);
    let blocked = |one: usize, other: usize| {
        stuck.0[table.old_ranges[one].start] || stuck.1[table.new_ranges[other].start]
    };
    let edges: Vec<Vec<Edge>> = edges
        .into_iter()
        .enumerate()
        .map(|(one, list)| {
            let mark = |edge: Edge| Edge {
                firm: edge.firm && !blocked(one, edge.other),
                ..edge
            };
            list.into_iter().map(mark).collect()
        })
        .collect();

    for _ in 0..MAX_SWAP_ROUNDS {
        let mut settled = true;
        for (one, list) in edges.iter().enumerate() {
            for edge in list.iter().filter(|edge| edge.firm) {
                if table.loss(one, edge.other).is_some_and(|loss| loss < 0) {
                    settled &= !table.swap(one, edge);
                }
            }
        }
        if settled {
            break;
        }
    }

    for (one, list) in edges.iter().enumerate() {
        for edge in list {
            let Some(loss) = table.loss(one, edge.other) else {
                continue;
            };
            let (mine, rival) = (table.partner_of_old[one], table.partner_of_new[edge.other]);
            let kept =
                mine == first[one] && rival.is_none_or(|rival| first[rival] == Some(edge.other));
            // 原来就这样配、没有更像的，隔得远就信先后；附近的先后靠不住。
            if loss >= 0 && (!edge.firm || !edge.near && kept) {
                continue;
            }
            let total = table
                .total(Some(one), mine)
                .max(table.total(rival, Some(edge.other)));
            if loss * 200 <= (UNCLEAR_PERCENT * total) as isize {
                let olds = [Some(one), rival].into_iter().flatten();
                let news = [Some(edge.other), mine].into_iter().flatten();
                unclear.push((
                    olds.flat_map(|at| table.old_ranges[at].clone()).collect(),
                    news.flat_map(|at| table.new_ranges[at].clone()).collect(),
                ));
            }
        }
    }

    *groups = sure;
    for (one, other) in table.partner_of_old.iter().enumerate() {
        if let Some(other) = *other {
            groups.push(Group {
                old: table.old_ranges[one].clone(),
                new: table.new_ranges[other].clone(),
            });
        }
    }
}

/// 被框在同一段连续改写中的几行已经保留为一组疑问，不能把其中一段
/// 当作空闲的行去和全书换位。核实它们至少共享一侧的邻段和实质文字。
fn bounded(old: &[Item], new: &[Item], a: &[usize], b: &[usize], runs: &[Option<usize>]) -> bool {
    if runs.is_empty() || a.is_empty() || b.is_empty() {
        return false;
    }
    let follows = a.iter().any(|&i| {
        [1isize, -1].into_iter().any(|step| {
            (1..=SWAP_REACH as isize).any(|n| {
                let Some(j) = i
                    .checked_add_signed(step * n)
                    .and_then(|p| runs.get(p).copied().flatten())
                else {
                    return false;
                };
                let k = b.partition_point(|&q| q < j);
                if step > 0 {
                    k > 0 && j - b[k - 1] <= SWAP_REACH
                } else {
                    b.get(k).is_some_and(|&q| q > j && q - j <= SWAP_REACH)
                }
            })
        })
    });
    if !follows {
        return false;
    }
    let group = |side: &[Item], ids: &[usize]| {
        let mut words: Vec<_> = ids
            .iter()
            .map(|&i| &side[i])
            .filter(|item| !item.wordless)
            .flat_map(|item| item.key().iter().copied())
            .collect();
        words.sort_unstable();
        words
    };
    let (left, right) = (group(old, a), group(new, b));
    !left.is_empty()
        && !right.is_empty()
        && crate::like::common_sorted(&left, &right) * 100
            >= left.len().min(right.len()) * crate::tuning::MOVED_PERCENT
}

/// 照先后，每一段本该在对面的哪里。没配上的跟在前一段后面。
fn homes(groups: &[Group], olds: usize, news: usize) -> (Vec<usize>, Vec<usize>) {
    let mut homes = (vec![None; olds], vec![None; news]);
    for group in groups {
        for (n, at) in group.old.clone().enumerate() {
            homes.0[at] = Some(group.new.start + n.min(group.new.len() - 1));
        }
        for (n, at) in group.new.clone().enumerate() {
            homes.1[at] = Some(group.old.start + n.min(group.old.len() - 1));
        }
    }
    let fill = |list: Vec<Option<usize>>| {
        let mut next = 0;
        let follow = |home: Option<usize>| {
            let home = home.unwrap_or(next);
            next = home + 1;
            home
        };
        list.into_iter().map(follow).collect()
    };
    (fill(homes.0), fill(homes.1))
}

/// 一稿里参加核对的：拆开、并起来的几段算一个，没配上的一段算一个。按先后排列。
struct Units {
    ranges: Vec<Range<usize>>,
    /// 几段合起来的文字；只有一段的是 `None`。
    joined: Vec<Option<Item<'static>>>,
}

impl Units {
    fn new<'g>(
        items: &[Item],
        paired: impl Iterator<Item = &'g Range<usize>>,
        taken: &[bool],
    ) -> Self {
        let mut ranges: Vec<Range<usize>> = paired.cloned().collect();
        let mut taken = taken.to_vec();
        for range in &ranges {
            taken[range.clone()].fill(true);
        }
        let free = (0..items.len()).filter(|&at| !taken[at] && items[at].words() > 0);
        ranges.extend(free.map(|at| at..at + 1));
        ranges.sort_unstable_by_key(|range| range.start);
        let joined = ranges
            .iter()
            .map(|range| (range.len() > 1).then(|| Item::joined(&items[range.clone()])))
            .collect();
        Self { ranges, joined }
    }

    fn items<'a>(&'a self, items: &'a [Item<'a>]) -> Vec<&'a Item<'a>> {
        let pairs = self.ranges.iter().zip(&self.joined);
        pairs
            .map(|(range, joined)| joined.as_ref().unwrap_or(&items[range.start]))
            .collect()
    }

    fn unit(&self, range: &Range<usize>) -> usize {
        self.ranges.partition_point(|one| one.start < range.start)
    }
}

/// 一个旧的也可以配这个新的。
struct Edge {
    other: usize,
    /// 就在附近。
    near: bool,
    /// 够得上换过去。不够的只能说明现在的配法靠不住。
    firm: bool,
}

struct Table<'a> {
    partner_of_old: Vec<Option<usize>>,
    partner_of_new: Vec<Option<usize>>,
    /// 比过的两段有几个字相同。
    same: QuickMap<(u32, u32), u32>,
    olds: Vec<&'a Item<'a>>,
    news: Vec<&'a Item<'a>>,
    old_ranges: &'a [Range<usize>],
    new_ranges: &'a [Range<usize>],
}

impl Table<'_> {
    fn join(&mut self, one: usize, other: usize) {
        self.partner_of_old[one] = Some(other);
        self.partner_of_new[other] = Some(one);
    }

    fn same(&mut self, one: Option<usize>, other: Option<usize>) -> usize {
        let (Some(one), Some(other)) = (one, other) else {
            return 0;
        };
        let (olds, news) = (&self.olds, &self.news);
        let same = || same_in_order(&mut None, olds[one], news[other], 0);
        let count = || same().unwrap_or(0) as u32;
        let place = (one as u32, other as u32);
        *self.same.entry(place).or_insert_with(count) as usize
    }

    /// 这一对一共有多少个字；缺了一边就不算一对。
    fn total(&self, one: Option<usize>, other: Option<usize>) -> usize {
        match (one, other) {
            (Some(one), Some(other)) => self.olds[one].key().len() + self.news[other].key().len(),
            _ => 0,
        }
    }

    /// 把 `one` 改配 `other`、原来的两个对家互配，会少几个字相同；是负的就是换过来更像。
    ///
    /// 换不换都一样的不用说：两边都没配上，或者两段的字一模一样。一模一样的照先后。
    fn loss(&mut self, one: usize, other: usize) -> Option<isize> {
        let (mine, rival) = (self.partner_of_old[one], self.partner_of_new[other]);
        if mine == Some(other) {
            return None;
        }
        let twins = rival.is_some_and(|rival| self.olds[rival].key() == self.olds[one].key())
            || mine.is_some_and(|mine| self.news[mine].key() == self.news[other].key());
        if mine.is_none() && rival.is_none() || twins {
            return None;
        }
        let now = self.same(Some(one), mine) + self.same(rival, Some(other));
        let then = self.same(Some(one), Some(other)) + self.same(rival, mine);
        Some(now as isize - then as isize)
    }

    /// 换过来。剩下的两个对家不够像就都空着，隔得远的要像到认得出是挪走的。几段对几段的不换，返回 `false`。
    fn swap(&mut self, one: usize, edge: &Edge) -> bool {
        let other = edge.other;
        let single = |one: usize, other: usize| {
            self.old_ranges[one].len() == 1 || self.new_ranges[other].len() == 1
        };
        if !single(one, other) {
            return false;
        }
        let (mine, rival) = (self.partner_of_old[one], self.partner_of_new[other]);
        let rest = mine.zip(rival).filter(|&(mine, rival)| {
            let total = self.total(Some(rival), Some(mine));
            let same = alike(&mut None, self.olds[rival], self.news[mine]);
            single(rival, mine)
                && same.is_some_and(|same| edge.near || surely_moved(likeness(same, total)))
        });
        if let Some(mine) = mine {
            self.partner_of_new[mine] = None;
        }
        if let Some(rival) = rival {
            self.partner_of_old[rival] = None;
        }
        self.join(one, other);
        if let Some((mine, rival)) = rest {
            self.join(rival, mine);
        }
        true
    }

    /// 每个旧的可以配谁。现在的对家也列在里面：换开以后，还要回头比一比原来的配法是不是也差不多。
    fn edges(
        &mut self,
        old_homes: &[usize],
        new_homes: &[usize],
        lookups_per_char: usize,
    ) -> Vec<Vec<Edge>> {
        let news = self.news.clone();
        let mut search = Search::new(&news, lookups_per_char);
        let within = |ranges: &[Range<usize>], home: usize| {
            let from = ranges.partition_point(|one| one.start + SWAP_REACH < home);
            from..ranges.partition_point(|one| one.start <= home + SWAP_REACH)
        };
        let mut all = Vec::with_capacity(self.olds.len());
        for one in 0..self.olds.len() {
            let mine = self.partner_of_old[one];
            let start = self.old_ranges[one].start;
            // 照旧稿看在附近，或者照新稿看在附近，都算。
            let mut others: Vec<usize> = within(self.new_ranges, old_homes[start]).collect();
            others.extend(
                within(self.old_ranges, start).filter_map(|other| self.partner_of_old[other]),
            );
            others.retain(|&other| {
                let home = new_homes[self.new_ranges[other].start];
                home.abs_diff(start) <= SWAP_REACH
                    || self.new_ranges[other].start.abs_diff(old_homes[start]) <= SWAP_REACH
            });
            others.sort_unstable();
            others.dedup();
            let mut list = Vec::new();
            let mut counter = None;
            for &other in &others {
                if let Some(same) = alike(&mut counter, self.olds[one], self.news[other]) {
                    self.same.insert((one as u32, other as u32), same as u32);
                    list.push(Edge {
                        other,
                        near: true,
                        firm: true,
                    });
                }
            }
            // 换过来更像，总有一段比现在配上的更像，所以只记更像的。太短的隔远了像也是碰巧。
            let now = likeness(self.same(Some(one), mine), self.total(Some(one), mine));
            let found = search.near(self.olds[one], now);
            for &(other, score) in &found.rivals {
                let long = self.news[other].words() >= MOVED_CHARS;
                if long && others.binary_search(&other).is_err() {
                    list.push(Edge {
                        other,
                        near: false,
                        firm: !found.crowded && surely_moved(score),
                    });
                }
            }
            all.push(list);
        }
        all
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{like::WORK, tuning::MAX_LOOKUPS_PER_CHAR};

    /// 每段都改过、都要核一遍：段落多三倍，比较次数也只该多三倍左右。数次数，不计时。
    #[test]
    fn rechecking_grows_in_step_with_the_book() {
        let work = |count: u32, line: &dyn Fn(u32, char) -> String| {
            let lines = |mark| -> Vec<String> { (0..count).map(|n| line(n, mark)).collect() };
            let (old, new) = (lines('旧'), lines('新'));
            let old: Vec<Item> = old.iter().map(|text| Item::new(text)).collect();
            let new: Vec<Item> = new.iter().map(|text| Item::new(text)).collect();
            let straight = |at: usize| Group {
                old: at..at + 1,
                new: at..at + 1,
            };
            let expected: Vec<Group> = (0..count as usize).map(straight).collect();
            let (mut groups, mut unclear) = (expected.clone(), Vec::new());
            WORK.set(0);
            recheck(
                &old,
                &new,
                &mut groups,
                &mut unclear,
                MAX_LOOKUPS_PER_CHAR,
                &[],
            );
            assert_eq!((groups, unclear), (expected, vec![]));
            WORK.get()
        };
        // 各段的字互不相同。
        let distinct = |n: u32, mark: char| -> String {
            let letters = (0..16).filter_map(|k| char::from_u32(0x4E00 + n * 7 + k));
            letters.chain([mark]).collect()
        };
        let (small, large) = (work(500, &distinct), work(2_000, &distinct));
        assert!(small > 0);
        assert!(large <= small * 5, "{small} → {large}");
        // 句子的骨架都一样：查表有上限，每段逐字比的也有上限。
        let alike = |n: u32, mark: char| {
            let (a, b, c) = (n % 10, n / 10 % 10, n / 100);
            let digit = |n: u32, from: u32| char::from_u32(from + n * 3).unwrap();
            let (a, b, c) = (digit(a, 0x5000), digit(b, 0x5100), digit(c, 0x5200));
            format!("{mark}账本{a}{a}{a}{b}{b}{b}{c}{c}{c}记清楚")
        };
        let count = 2_000;
        let each = work(count, &alike) / count as usize;
        let most = 16 * MAX_LOOKUPS_PER_CHAR + 2 * crate::tuning::MAX_RIVALS + 100;
        assert!(each <= most, "{each}");
    }
}
