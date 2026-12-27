//! 成片相似的稿子里，先估出每一段照先后大约该在对面的哪里，细比时只看那附近。
//!
//! 少见的字在对面哪几段里也有，是一条条线索；一段自己说不清时，连着几段一起认。到处都有的说明不了在哪里，
//! 所以分量只算比别处多出来的。线索接成先后不交叉的一条线，分量最多的那一条说明每一段在哪里。
//!
//! 估得准不准也从线索里来：还有差不多好的另一条线、附近线索太少、整块像是挪到了别处，都如实说可能偏开很远，
//! 不当成认准了。

use std::{cmp::Reverse, ops::Range};

use crate::{
    align::{Lines, Link},
    like::{Item, count_work},
    nearby::{Index, Nearby},
    tuning::{
        COURSE_CHARS, COURSE_LEAD_PERCENT, COURSE_LOOKUPS_PER_CHAR, COURSE_MARGIN, COURSE_RIVALS,
        COURSE_RUN, COURSE_WEIGHT, SWAP_REACH,
    },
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

impl Home {
    fn covers(&self, other: usize) -> bool {
        other.abs_diff(self.at) <= self.doubt + SWAP_REACH
    }

    fn reach(&mut self, other: usize) {
        self.doubt = self.doubt.max(other.abs_diff(self.at));
    }
}

pub(crate) struct Course {
    pub(crate) old: Vec<Home>,
    pub(crate) new: Vec<Home>,
}

impl Course {
    /// `near` 是照 `new` 建的表。
    pub(crate) fn new(old: &[&Item], new: &[&Item], near: &Nearby) -> Self {
        let from_old = edges(old);
        let from_new = edges(new);
        // 并在一起的几段，两个字的到处都有，连着几个字的才说得清是哪一段。
        let long = Index::new(new);
        let near = (near, &long);
        let lists = telling(old, near, &|_| 0..new.len());
        let (links, runs) = clues(&lists, &from_old, &from_new);
        let steps = line(&links, old.len(), new.len());
        let rough = homes(&steps, &from_old, &from_new);
        // 第一遍只知道大概，在那个范围里才算少见的字，第二遍就认得出了。
        let close = |at: usize| {
            let Home { at, doubt, .. } = rough[at];
            at.saturating_sub(doubt)..new.len().min(at + doubt + 1)
        };
        let (links, _) = clues(&telling(old, near, &close), &from_old, &from_new);
        let steps = line(&links, old.len(), new.len());
        let mut course = Self {
            old: homes(&steps, &from_old, &from_new),
            new: homes(&turn(&steps), &from_new, &from_old),
        };
        course.widen(&runs, &from_old, &from_new);
        course
    }

    /// 整块挪了位置的不在线上，线上看不出来。认得准是在别处，那里照线上的位置又没有认得这么准的，范围要放宽到那里。
    fn widen(&mut self, runs: &[Run], from_old: &[usize], from_new: &[usize]) {
        let each = |mark: &mut dyn FnMut(usize, usize, u32)| {
            for run in runs {
                for at in run.lines.clone() {
                    let near = run.place.covers(at, run.end, from_old, from_new);
                    near.for_each(|other| mark(at, other, run.place.lead));
                }
            }
        };
        let (mut old, mut new) = (vec![0; self.old.len()], vec![0; self.new.len()]);
        each(&mut |at, other, lead| {
            if self.old[at].covers(other) || self.new[other].covers(at) {
                old[at] = lead.max(old[at]);
                new[other] = lead.max(new[other]);
            }
        });
        each(&mut |at, other, lead| {
            if lead > old[at].max(new[other]) {
                self.old[at].reach(other);
                self.new[other].reach(at);
            }
        });
    }
}

/// 连着的几段，整串认得准在对面哪里。
struct Run {
    /// 替哪几段说话。隔开的中间几段也算在里面。
    lines: Range<usize>,
    /// 整串到第几段前为止。
    end: usize,
    place: Place,
}

/// 一段里少见的字各出现在对面哪些段，和它们的分量。
type Clues<'n> = Vec<(&'n [u32], u32)>;

/// 换过来，从对面看这条线。几段并进同一段的，从头一段算起。
fn turn(steps: &[Step]) -> Vec<Step> {
    let mut turned: Vec<Step> = Vec::with_capacity(steps.len());
    for step in steps {
        if let Some(last) = turned.last_mut().filter(|last| last.own == step.other) {
            last.weight += step.weight;
            continue;
        }
        turned.push(Step {
            own: step.other,
            other: step.own,
            weight: step.weight,
            range: step.turned.clone(),
            turned: step.range.clone(),
        });
    }
    turned
}

/// 查的次数有上限，不够每段都看，就隔这么多段看一串。
fn apart(lists: &[Clues], own: &[usize]) -> usize {
    let lookups: usize = lists.iter().flatten().map(|one| one.0.len()).sum();
    let most = own[lists.len()] * COURSE_LOOKUPS_PER_CHAR + 1;
    (lookups * 2 * COURSE_RUN).div_ceil(most).max(1)
}

/// 每一段从第几个字起，最后多一项是一共几个字。
fn edges(items: &[&Item]) -> Vec<usize> {
    let sum = |total: &mut usize, item: &&Item| {
        *total += item.key().len();
        Some(*total)
    };
    std::iter::once(0)
        .chain(items.iter().scan(0, sum))
        .collect()
}

/// 旧段可能在对面哪一段里的线索，按旧段、新段的先后排好。`lists` 见 [`telling`]。
fn clues(lists: &[Clues], own: &[usize], other: &[usize]) -> (Vec<Link>, Vec<Run>) {
    // 隔开的中间几段，按匀开的估。
    let step = apart(lists, own);
    let mut found: Vec<(usize, usize, u32)> = Vec::new();
    let mut runs = Vec::new();
    let mut scores = Scores::new(other.len());
    for start in (0..lists.len()).step_by(step) {
        let end = lists.len().min(start + COURSE_RUN);
        let next = lists.len().min(start + step);
        let each = |lines: Range<usize>| lines.clone().zip(&lists[lines]);
        for (at, lists) in each(start..end.min(next)) {
            let best = scores.best(lists);
            found.extend(best.into_iter().map(|(other, weight)| (at, other, weight)));
        }
        for place in scores.places(&lists[start..end], &own[start..=end], other) {
            for (at, lists) in each(start..end) {
                // 里头这一段自己最像的才算，不然挨着的几段都沾光。整串的分量，各段平分。
                let share = place.weight.div_ceil(COURSE_RUN as u32);
                let near = place.covers(at, end, own, other);
                let best = scores.highest(lists, near);
                found.extend(best.into_iter().map(|other| (at, other, share)));
            }
            if place.lead > 0 {
                let lines = start..end.max(next);
                runs.push(Run { lines, end, place });
            }
        }
    }
    found.sort_unstable_by_key(|&(at, other, weight)| (at, other, Reverse(weight)));
    found.dedup_by_key(|one| (one.0, one.1));
    let clue = |(at, other, weight)| Link::clue(at, other, weight);
    (found.into_iter().map(clue).collect(), runs)
}

/// 连着的几段整串放在对面的一处。
struct Place {
    /// 整串的末尾大约在对面第几个字。
    at: Range<usize>,
    /// 比别处多出多少分量。
    weight: u32,
    /// 认得准的，比第二像的一处多出多少分量；认不准的是零。
    lead: u32,
}

impl Place {
    /// 整串到第 `end` 段前为止，第 `at` 段落在对面的哪几段里。`own`、`other` 是两边每一段从第几个字起。
    fn covers(&self, at: usize, end: usize, own: &[usize], other: &[usize]) -> Range<usize> {
        let from = (self.at.start + own[at]).saturating_sub(own[end]);
        let to = (self.at.end + own[at + 1]).saturating_sub(own[end]);
        let first = other.partition_point(|&edge| edge <= from).max(1) - 1;
        let last = other.partition_point(|&edge| edge < to);
        first..last.min(other.len() - 1)
    }
}

/// 每一格的分量，用完清零。
struct Scores {
    all: Vec<u32>,
    touched: Vec<u32>,
}

impl Scores {
    fn new(length: usize) -> Self {
        Self {
            all: vec![0; length + 1],
            touched: Vec::new(),
        }
    }

    /// 一段最像在对面的哪几段里，各比别处多出多少分量。
    fn best(&mut self, lists: &Clues) -> Vec<(usize, u32)> {
        for &(list, weight) in lists {
            count_work(list.len());
            list.iter().for_each(|&at| self.add(at as usize, weight));
        }
        self.top(COURSE_RIVALS)
    }

    /// 只在 `near` 这几段里找，一段的字最多在哪几段里。
    fn highest(&mut self, lists: &Clues, near: Range<usize>) -> Vec<usize> {
        for &(list, weight) in lists {
            let first = list.partition_point(|&at| (at as usize) < near.start);
            let list = list[first..].iter().map(|&at| at as usize);
            list.take_while(|&at| at < near.end)
                .for_each(|at| self.add(at, weight));
        }
        let most = self.most();
        let all = &self.all;
        let touched = self.touched.iter().map(|&slot| slot as usize);
        let found = touched.filter(|&slot| all[slot] == most).collect();
        self.clear();
        found
    }

    /// 连着的几段照字数接在一起，整串放到对面的哪里最合得上。拆开、并起来都不影响。
    ///
    /// `lists`、`own` 是这几段的字和起止，`other` 是对面每一段的起止。
    fn places(&mut self, lists: &[Clues], own: &[usize], other: &[usize]) -> Vec<Place> {
        let (start, end) = (own[0], own[lists.len()]);
        let wide = ((end - start) * 2 / lists.len()).max(1);
        let slots = (other[other.len() - 1] + 2 * (end - start)) / wide + 2;
        self.all.resize(self.all.len().max(slots), 0);
        for (at, lists) in lists.iter().enumerate() {
            let length = own[at + 1] - own[at];
            // 这一段的正中间，从整串的末尾倒着数。
            let back = 2 * end - own[at] - own[at + 1];
            for &(list, weight) in lists {
                count_work(list.len());
                let mut done = 0;
                for &at in list {
                    let (from, to) = (other[at as usize], other[at as usize + 1]);
                    // 两段的正中间相差不到长的那段的一半。整串都装得下的，放在哪里都一样，只算放在开头。
                    let slack = length.max(to - from);
                    let (first, last) = if to - from >= end - start {
                        ((from + end - start) / wide, (from + end - start) / wide)
                    } else {
                        let twice = from + to + back;
                        (
                            twice.saturating_sub(slack) / 2 / wide,
                            (twice + slack - 1) / 2 / wide,
                        )
                    };
                    let first = first.max(done);
                    (first..=last).for_each(|slot| self.add(slot, weight));
                    done = done.max(last + 1);
                }
            }
        }
        let most = self.most();
        // 挨着的两格多半是同一处。
        let mut places: Vec<Place> = Vec::new();
        for (slot, weight) in self.top(2 * COURSE_RIVALS) {
            let at = slot * wide..(slot + 1) * wide;
            match places.last_mut() {
                Some(last) if last.at.end == at.start => {
                    last.at.end = at.end;
                    last.weight = last.weight.max(weight);
                }
                _ => places.push(Place {
                    at,
                    weight,
                    lead: 0,
                }),
            }
        }
        let mut weights: Vec<_> = places.iter().map(|place| place.weight).collect();
        weights.sort_unstable();
        let first = weights.pop().unwrap_or(0);
        let lead = first - weights.pop().unwrap_or(0);
        let sure = lead as usize >= COURSE_MARGIN && lead * 100 >= most * COURSE_LEAD_PERCENT;
        if let Some(best) = places
            .iter_mut()
            .find(|place| sure && place.weight == first)
        {
            best.lead = lead;
        }
        places
    }

    fn add(&mut self, slot: usize, weight: u32) {
        if self.all[slot] == 0 {
            self.touched.push(slot as u32);
        }
        self.all[slot] += weight;
    }

    /// 分量最多的 `count` 格，按先后排好。分量只算比再下一格多出来的：到处都有的说明不了在哪里。
    fn top(&mut self, count: usize) -> Vec<(usize, u32)> {
        let all = &self.all;
        let score = |slot: u32| all[slot as usize];
        let mut rest = 0;
        if self.touched.len() > count {
            let by = |slot: &u32| Reverse(score(*slot));
            rest = score(*self.touched.select_nth_unstable_by_key(count, by).1);
        }
        let more = |&slot: &u32| (slot as usize, score(slot) - rest);
        let best = self.touched.iter().take(count).map(more);
        let mut top: Vec<_> = best.filter(|one| one.1 > 0).collect();
        top.sort_unstable();
        self.clear();
        top
    }

    fn most(&self) -> u32 {
        let score = |&slot: &u32| self.all[slot as usize];
        self.touched.iter().map(score).max().unwrap_or(0)
    }

    fn clear(&mut self) {
        for slot in self.touched.drain(..) {
            self.all[slot as usize] = 0;
        }
    }
}

/// 每一段里少见的字各出现在对面哪些段，和它们的分量。最少见的在前，够说明问题就行。
/// `range` 是第几段只在对面哪一片里找。
fn telling<'n>(
    items: &[&Item],
    (near, long): (&'n Nearby, &'n Index<COURSE_CHARS>),
    range: &dyn Fn(usize) -> Range<usize>,
) -> Vec<Clues<'n>> {
    // 半数以上的段都有的字说明不了什么；每少见一半，分量加一。全书少见，或者这一片里少见，都算。
    let rare = |all: usize, list: &[u32]| (all / list.len()).max(1).ilog2();
    let own = |(at, item): (usize, &&Item)| {
        let range = range(at);
        let weigh = |list: &'n [u32]| {
            let place = |at: usize| list.partition_point(|&other| (other as usize) < at);
            let close = &list[place(range.start)..place(range.end)];
            (!close.is_empty()).then(|| {
                let weight = rare(near.len(), list).max(rare(range.len(), close));
                (close, weight)
            })
        };
        let mut lists: Vec<_> = near
            .index
            .lists(item)
            .chain(long.lists(item))
            .filter_map(weigh)
            .collect();
        lists.sort_by_key(|&(list, weight)| (Reverse(weight), list.len()));
        let mut enough = 0;
        lists.retain(|&(_, weight)| {
            let useful = weight > 0 && enough < COURSE_WEIGHT;
            enough += weight;
            useful
        });
        lists
    };
    items.iter().enumerate().map(own).collect()
}

/// 线上的一步：本稿的哪一段在对面的哪一段。
struct Step {
    own: usize,
    other: usize,
    weight: usize,
    /// 照差不多好的别的线，这一段最前、最后可能在对面哪里（都算在内）。
    range: Range<usize>,
    /// 换过来，对面这一段最前、最后可能在本稿哪里。
    turned: Range<usize>,
}

/// 分量最多的一条线。`links` 是线索。
fn line(links: &[Link], olds: usize, news: usize) -> Vec<Step> {
    let lines = Lines::new(links, olds, news);
    // 比最好的差不了多少的都算站得住。一条线走到哪里，后面的就不会比那里更靠前，前面的不会更靠后。
    let sound = |at: &usize| lines.through(*at) + COURSE_MARGIN >= lines.most;
    let (mut last_new, mut last_old) = (vec![0; olds], vec![0; news]);
    let (mut first_new, mut first_old) = (vec![news; olds], vec![olds; news]);
    for (old, new) in (0..links.len()).filter(sound).map(|at| links[at].starts()) {
        last_new[old] = last_new[old].max(new);
        last_old[new] = last_old[new].max(old);
        first_new[old] = first_new[old].min(new);
        first_old[new] = first_old[new].min(old);
    }
    for list in [&mut last_new, &mut last_old] {
        (1..list.len()).for_each(|at| list[at] = list[at].max(list[at - 1]));
    }
    for list in [&mut first_new, &mut first_old] {
        (1..list.len())
            .rev()
            .for_each(|at| list[at - 1] = list[at].min(list[at - 1]));
    }
    let step = |at: usize| {
        let (old, new) = links[at].starts();
        Step {
            own: old,
            other: new,
            weight: links[at].weight as usize,
            range: first_new[old]..last_new[old],
            turned: first_old[new]..last_old[new],
        }
    };
    lines.best().into_iter().map(step).collect()
}

/// 每一段照这条线该在对面的哪里。`own`、`other` 是两边每一段从第几个字起。
///
/// 不在线上的按字数匀开，不按段数：拆开、并起来的，段数变了，字数差不多。
/// 前后各去掉一共 [`COURSE_MARGIN`] 分量的线索，剩下的还说得通的范围，就是可能偏开的范围。
fn homes(steps: &[Step], own: &[usize], other: &[usize]) -> Vec<Home> {
    let (count, last) = (own.len() - 1, other.len() - 1);
    let mut homes = Vec::with_capacity(count);
    let mut sums = vec![0];
    sums.extend(steps.iter().scan(0, |sum, step| {
        *sum += step.weight;
        Some(*sum)
    }));
    // 到这一段为止走过了几步。
    let mut passed = 0;
    let mut place = 0;
    for at in 0..count {
        while passed < steps.len() && steps[passed].own <= at {
            passed += 1;
        }
        let exact = passed > 0 && steps[passed - 1].own == at;
        // 前面从 `first` 步起、后面到 `next` 步前为止，分量各自够了。
        let ahead = passed - usize::from(exact);
        let first = sums[..=passed].partition_point(|&sum| sum + COURSE_MARGIN <= sums[passed]);
        let next = ahead + sums[ahead..].partition_point(|&sum| sum < sums[ahead] + COURSE_MARGIN);
        let (start, earliest) = match first.checked_sub(1) {
            Some(step) => (
                (steps[step].own, steps[step].other),
                steps[step].range.start,
            ),
            None => ((0, 0), 0),
        };
        let (end, latest) = match steps.get(next - 1) {
            Some(step) if next < sums.len() => ((step.own, step.other), step.range.end),
            _ => ((count, last), last),
        };
        let place_of = |step: usize| (steps[step].own, steps[step].other);
        let from = passed.checked_sub(1).map_or((0, 0), place_of);
        if exact {
            place = from.1;
        } else {
            let to = if passed < steps.len() {
                place_of(passed)
            } else {
                (count, last)
            };
            place = place.max(from.1);
            let (mine, their) = (own[to.0] - own[from.0], other[to.1] - other[from.1]);
            let aim = other[from.1] + (own[at] - own[from.0]) * their / mine.max(1);
            while place + 1 < to.1 && other[place + 1] <= aim {
                place += 1;
            }
        }
        let mine = own[end.0] - own[start.0];
        let their = other[end.1] - other[start.1];
        homes.push(Home {
            at: place,
            doubt: place
                .saturating_sub(earliest)
                .max(latest.saturating_sub(place)),
            scale: ((mine + their) / (2 * mine).max(1)).max(1),
        });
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
        let course = Course::new(&olds.iter().collect::<Vec<_>>(), &news, &Nearby::new(&news));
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

    /// 整块挪到了别处的不在线上，也不能当成还在原来那里：要说可能偏开这么远。
    #[test]
    fn a_block_moved_away_is_not_taken_for_settled() {
        let line = |n: usize| format!("第{n}天，晴，无事。");
        let block = 2_000..2_200;
        let old: Vec<_> = (0..3_000).map(line).collect();
        let rest = |from: usize, to: usize| (from..to).filter(|at| !block.contains(at)).map(line);
        let new: Vec<_> = rest(0, 500)
            .chain(block.clone().map(line))
            .chain(rest(500, 3_000))
            .collect();
        let items = |texts: &'static [String]| -> Vec<Item<'static>> {
            texts.iter().map(|text| Item::new(text)).collect()
        };
        let (olds, news) = (items(old.leak()), items(new.leak()));
        let news: Vec<_> = news.iter().collect();
        let course = Course::new(&olds.iter().collect::<Vec<_>>(), &news, &Nearby::new(&news));
        for at in block {
            let place = at - 1_500;
            assert!(course.old[at].covers(place), "{at} → {place}");
            assert!(course.new[place].covers(at), "{place} → {at}");
        }
    }
}
