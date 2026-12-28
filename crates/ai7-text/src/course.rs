//! 成片相似的稿子里，先估出每一段照先后大约该在对面的哪里，细比时只看那附近。
//!
//! 两稿各看成一长串字，不管在哪里分段，拆开、并起来就都不影响。少见的几个连着的字在对面也有，就是一条线索：
//! 这一段大约从对面第几个字起。一段自己说不清时，连着几段一起认。到处都有的说明不了在哪里，所以分量只算比别处
//! 多出来的。线索接成先后不交叉的一条线，分量最多的那一条说明每一段在哪里；对面同一处字只能算给一段，
//! 不然许多段都有点像同一段时，会一起挤到那里，把真正的挤开。
//!
//! 估得准不准也从线索里来：还有差不多好的另一条线、附近线索太少，都如实说可能偏开很远，不当成认准了。
//! 整块像是挪到了别处的，那里也算一处，两处都要比。

use std::{cmp::Reverse, ops::Range};

use crate::{
    align::{Lines, Link},
    like::{Item, count_work},
    quick::QuickMap,
    tuning::{
        COURSE_CHARS, COURSE_LEAD_PERCENT, COURSE_LOOKUPS_PER_CHAR, COURSE_MARGIN, COURSE_RIVALS,
        COURSE_RUN, COURSE_WEIGHT, SWAP_REACH,
    },
};

/// 一段可能在对面的哪几处。
pub(crate) struct Home {
    /// 头一处是照先后估的，后面的是整块像是挪去的地方。
    pub(crate) spots: Vec<Spot>,
    /// 夹在同一处的对面有这么多倍的字，每段就多看这么多倍。总共看多少还是只和字数成比例。
    pub(crate) scale: usize,
}

/// 大约在第 `at` 段，最前、最后可能到哪里。
#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct Spot {
    pub(crate) at: usize,
    pub(crate) range: Range<usize>,
}

impl Home {
    /// 离估的地方有几段远。
    pub(crate) fn away(&self, other: usize) -> usize {
        let spots = self.spots.iter().map(|spot| spot.at.abs_diff(other));
        spots.min().unwrap_or(0)
    }

    pub(crate) fn covers(&self, other: usize) -> bool {
        self.spots.iter().any(|spot| spot.range.contains(&other))
    }
}

pub(crate) struct Course {
    pub(crate) old: Vec<Home>,
    /// 每一个新段照先后大约在旧稿的第几段。
    pub(crate) new: Vec<usize>,
}

impl Course {
    pub(crate) fn new(old: &[&Item], new: &[&Item]) -> Self {
        let (old, new) = (Strip::new(old), Strip::new(new));
        let grams = (Grams::new(&new.text), Grams::new(&new.text));
        let whole = |_| 0..new.text.len();
        let (links, runs) = clues(&telling(&old, &new, &grams, &whole), &old, &new);
        let rough = homes(&line(&links, &old, &new), &old, &new);
        // 第一遍只知道大概，在那个范围里才算少见的字，第二遍就认得出了。
        let close = |at: usize| {
            let Place { from, to, .. } = rough[at];
            from.saturating_sub(old.length(at))..new.text.len().min(to + 2 * old.length(at))
        };
        let (links, _) = clues(&telling(&old, &new, &grams, &close), &old, &new);
        let steps = line(&links, &old, &new);
        let mut course = Self {
            old: homes(&steps, &old, &new)
                .iter()
                .map(|place| place.home(&new))
                .collect(),
            new: back(&steps, &old, &new),
        };
        course.moved(&runs, &old, &new);
        course
    }

    /// 整块挪了位置的不在线上，线上看不出来。认得准是在别处的，那里也算一处。
    fn moved(&mut self, runs: &[Run], old: &Strip, new: &Strip) {
        for run in runs {
            for at in run.lines.clone() {
                let end = (run.end + old.edges[at + 1]).saturating_sub(old.edges[run.lines.end]);
                let from = new.number(end.saturating_sub(old.length(at) + run.wide));
                let to = new.number(end + run.wide);
                let spot = Spot {
                    at: new.number(end.saturating_sub(old.length(at).div_ceil(2))),
                    range: from.saturating_sub(SWAP_REACH)..new.len().min(to + SWAP_REACH + 1),
                };
                if !self.old[at].covers(spot.at) {
                    self.old[at].spots.push(spot);
                }
            }
        }
    }
}

/// 一稿的字接成一长串。
struct Strip<'i> {
    items: &'i [&'i Item<'i>],
    text: Vec<char>,
    /// 每一段从第几个字起，最后多一项是一共几个字。
    edges: Vec<usize>,
}

impl<'i> Strip<'i> {
    fn new(items: &'i [&'i Item<'i>]) -> Self {
        let mut strip = Self {
            items,
            text: Vec::new(),
            edges: vec![0],
        };
        for item in items {
            strip.text.extend(item.key());
            strip.edges.push(strip.text.len());
        }
        strip
    }

    fn len(&self) -> usize {
        self.items.len()
    }

    fn length(&self, at: usize) -> usize {
        self.edges[at + 1] - self.edges[at]
    }

    /// 第几个字在第几段里。
    fn number(&self, place: usize) -> usize {
        let after = self.edges.partition_point(|&edge| edge <= place);
        (after.max(1) - 1).min(self.len() - 1)
    }
}

/// 每一种“连着的 `N` 个字”从哪些地方起。
struct Grams<const N: usize>(QuickMap<[char; N], Vec<u32>>);

impl<const N: usize> Grams<N> {
    fn new(text: &[char]) -> Self {
        let mut grams: QuickMap<_, Vec<u32>> = QuickMap::default();
        for (at, gram) in text.array_windows::<N>().enumerate() {
            grams.entry(*gram).or_default().push(at as u32);
        }
        Self(grams)
    }

    /// `key` 里每一种各从对面哪些地方起，连同它是 `key` 的第几个字。
    fn of(&self, key: &[char]) -> impl Iterator<Item = (usize, &[u32])> {
        let mut grams: Vec<_> = key.array_windows::<N>().zip(0..).collect();
        grams.sort_unstable();
        grams.dedup_by_key(|one| one.0);
        let found = |(gram, at)| Some((at, self.0.get(gram)?.as_slice()));
        grams.into_iter().filter_map(found)
    }
}

/// 一段里少见的几个字。
struct Clue<'n> {
    /// 从对面的哪些地方起。
    places: &'n [u32],
    /// 离这一段的末尾有几个字。
    back: usize,
    weight: u32,
}

/// 每一段里少见的字。最少见的在前，够说明问题就行。`range` 是第几段只在对面哪一片里找。
fn telling<'n>(
    old: &Strip,
    new: &Strip,
    (two, many): &'n (Grams<2>, Grams<COURSE_CHARS>),
    range: &dyn Fn(usize) -> Range<usize>,
) -> Vec<Vec<Clue<'n>>> {
    // 半数以上的段都有的字说明不了什么；每少见一半，分量加一。全书少见，或者这一片里少见，都算。
    let typical = old.text.len().div_ceil(old.len()).max(1);
    let rare = |chars: usize, list: &[u32]| (chars / typical / list.len()).max(1).ilog2();
    let own = |(at, item): (usize, &&Item)| {
        if item.wordless {
            return Vec::new();
        }
        let range = range(at);
        let weigh = |(start, list): (usize, &'n [u32])| {
            let place = |at: usize| list.partition_point(|&other| (other as usize) < at);
            let close = &list[place(range.start)..place(range.end)];
            (!close.is_empty()).then(|| Clue {
                places: close,
                back: item.key().len() - start,
                weight: rare(new.text.len(), list).max(rare(range.len(), close)),
            })
        };
        let both = two.of(item.key()).chain(many.of(item.key()));
        let mut clues: Vec<_> = both.filter_map(weigh).collect();
        clues.sort_by_key(|clue| (Reverse(clue.weight), clue.places.len()));
        let mut enough = 0;
        clues.retain(|clue| {
            let useful = clue.weight > 0 && enough < COURSE_WEIGHT;
            enough += clue.weight;
            useful
        });
        clues
    };
    old.items.iter().enumerate().map(own).collect()
}

/// 连着的几段，整串认得准在对面哪里。
struct Run {
    lines: Range<usize>,
    /// 整串的末尾大约在对面第几个字，最多可能偏开几个字。
    end: usize,
    wide: usize,
}

/// 查的次数有上限，不够每段都看，就隔这么多段看一串。
fn apart(lists: &[Vec<Clue>], chars: usize) -> usize {
    let lookups: usize = lists.iter().flatten().map(|clue| clue.places.len()).sum();
    let most = chars * COURSE_LOOKUPS_PER_CHAR + 1;
    (lookups * 2 * COURSE_RUN).div_ceil(most).max(1)
}

/// 旧段可能从对面哪里起的线索，按旧段、新段的先后排好。`lists` 见 [`telling`]。
fn clues(lists: &[Vec<Clue>], old: &Strip, new: &Strip) -> (Vec<Link>, Vec<Run>) {
    let mut found: Vec<(usize, usize, u32)> = Vec::new();
    let mut runs = Vec::new();
    let mut votes = Votes::default();
    let all = 0..new.text.len() + old.text.len() + 1;
    // 一段自己的字错开一点也算同一处。
    let wide = |at: usize| (old.length(at) / 2).max(2);
    for start in (0..lists.len()).step_by(apart(lists, old.text.len())) {
        let single = lists[start].iter().map(|clue| (clue, 0));
        votes.count(single, wide(start), &all);
        let best = votes.top(COURSE_RIVALS);
        found.extend(best.into_iter().map(|one| (start, one.end, one.weight)));

        let lines = start..lists.len().min(start + COURSE_RUN);
        let last = old.edges[lines.end];
        let broad = ((last - old.edges[start]) * 2 / lines.len()).max(2);
        let whole = lines.clone().flat_map(|at| {
            let behind = last - old.edges[at + 1];
            lists[at].iter().map(move |clue| (clue, behind))
        });
        votes.count(whole, broad, &all);
        let most = votes.most();
        let places = votes.top(COURSE_RIVALS);
        for place in &places {
            // 整串的分量，各段平分。这一段自己的字在那附近最像在哪里，就算在哪里。
            let share = place.weight.div_ceil(COURSE_RUN as u32);
            for at in lines.clone() {
                let end = (place.end + old.edges[at + 1]).saturating_sub(last);
                let near = end.saturating_sub(broad)..end + broad;
                votes.count(lists[at].iter().map(|clue| (clue, 0)), wide(at), &near);
                let best = votes.closest(end);
                found.extend(best.map(|end| (at, end, share)));
            }
        }
        let mut weights: Vec<_> = places.iter().map(|place| place.weight).collect();
        weights.sort_unstable();
        let first = weights.pop().unwrap_or(0);
        let lead = first - weights.pop().unwrap_or(0);
        if lead as usize >= COURSE_MARGIN && lead * 100 >= most * COURSE_LEAD_PERCENT {
            let best = places.iter().find(|place| place.weight == first);
            runs.extend(best.map(|best| Run {
                lines,
                end: best.end,
                wide: broad,
            }));
        }
    }
    found.sort_unstable_by_key(|&(at, end, weight)| (at, end, Reverse(weight)));
    found.dedup_by_key(|one| (one.0, one.1));
    let clue = |(at, end, weight): (usize, usize, u32)| {
        // 只占中间一半：前后添了字、少了字，挨着的两段也不会撞上。
        let (length, all) = (old.length(at), new.text.len());
        let start = (end.saturating_sub(length) + length / 4).min(all - 1);
        let stop = (start + (length / 2).max(1)).min(all);
        Link::clue(at, start..stop, weight)
    };
    let mut links: Vec<_> = found.into_iter().map(clue).collect();
    links.sort_by_key(|link| link.starts());
    (links, runs)
}

/// 一段（或一串）的末尾在对面第几个字，比别处多出多少分量。
struct Found {
    end: usize,
    weight: u32,
}

/// 各条线索指着对面的哪里，一格一格地计票。每格和前后两格各叠一半，正好落在格子边上的也合得到一起。用完清零。
#[derive(Default)]
struct Votes {
    /// 分量，和头一条线索准确指着哪里。
    all: Vec<(u32, u32)>,
    touched: Vec<u32>,
}

impl Votes {
    /// 每条线索连同它那一段后面还有几个字；末尾落在 `range` 里的才算。每格宽 `wide` 个字。
    fn count<'c, 'n: 'c>(
        &mut self,
        clues: impl Iterator<Item = (&'c Clue<'n>, usize)>,
        wide: usize,
        range: &Range<usize>,
    ) {
        let slots = range.end * 2 / wide + 3;
        if self.all.len() < slots {
            self.all.resize(slots, (0, 0));
        }
        for (clue, behind) in clues {
            let back = clue.back + behind;
            let first = clue
                .places
                .partition_point(|&at| (at as usize + back) < range.start);
            let mut done = 0;
            for &at in &clue.places[first..] {
                let end = at as usize + back;
                if end >= range.end {
                    break;
                }
                count_work(1);
                let slot = end * 2 / wide;
                for slot in slot.max(done)..slot + 2 {
                    let (weight, place) = &mut self.all[slot];
                    if *weight == 0 {
                        self.touched.push(slot as u32);
                        *place = end as u32;
                    }
                    *weight += clue.weight;
                }
                done = slot + 2;
            }
        }
    }

    fn most(&self) -> u32 {
        let weights = self.touched.iter().map(|&slot| self.all[slot as usize].0);
        weights.max().unwrap_or(0)
    }

    /// 分量最多的 `count` 处，按先后排好。分量只算比再下一处多出来的：到处都有的说明不了在哪里。
    fn top(&mut self, count: usize) -> Vec<Found> {
        let all = &self.all;
        let score = |slot: u32| all[slot as usize].0;
        let mut rest = 0;
        if self.touched.len() > 2 * count {
            let by = |slot: &u32| Reverse(score(*slot));
            rest = score(*self.touched.select_nth_unstable_by_key(2 * count, by).1);
            self.touched[..2 * count].sort_unstable();
        } else {
            self.touched.sort_unstable();
        }
        let mut top: Vec<Found> = Vec::new();
        let mut last = None;
        for &slot in self.touched.iter().take(2 * count) {
            let (weight, end) = (score(slot) - rest, all[slot as usize].1 as usize);
            if weight == 0 {
                continue;
            }
            // 挨着的两格多半是同一处。
            match top.last_mut() {
                Some(before) if last == Some(slot - 1) => {
                    if weight > before.weight {
                        *before = Found { end, weight };
                    }
                    last = None;
                }
                _ => {
                    top.push(Found { end, weight });
                    last = Some(slot);
                }
            }
        }
        self.clear();
        top
    }

    /// 分量最多的一处；一样多的取离 `end` 最近的。
    fn closest(&mut self, end: usize) -> Option<usize> {
        let found = self.touched.iter().map(|&slot| self.all[slot as usize]);
        let by = |&(weight, place): &(u32, u32)| {
            (
                weight,
                Reverse(end.abs_diff(place as usize)),
                Reverse(place),
            )
        };
        let best = found.max_by_key(by).map(|one| one.1 as usize);
        self.clear();
        best
    }

    fn clear(&mut self) {
        for slot in self.touched.drain(..) {
            self.all[slot as usize] = (0, 0);
        }
    }
}

/// 线上的一步：第几段在对面第几个字。
struct Step {
    own: usize,
    other: usize,
    weight: usize,
    /// 照差不多好的别的线，这一段最前、最后可能在对面哪里（都算在内）。
    range: Range<usize>,
}

/// 分量最多的一条线。`links` 是线索。
fn line(links: &[Link], old: &Strip, new: &Strip) -> Vec<Step> {
    let lines = Lines::new(links, old.len(), new.text.len());
    // 比最好的差不了多少的都算站得住。一条线走到哪里，后面的就不会比那里更靠前，前面的不会更靠后。
    let sound = |at: &usize| lines.through(*at) + COURSE_MARGIN >= lines.most;
    let (mut first, mut last) = (vec![new.text.len(); old.len()], vec![0; old.len()]);
    for (old, new) in (0..links.len()).filter(sound).map(|at| links[at].starts()) {
        first[old] = first[old].min(new);
        last[old] = last[old].max(new);
    }
    (1..last.len()).for_each(|at| last[at] = last[at].max(last[at - 1]));
    let turned = (1..first.len()).rev();
    turned.for_each(|at| first[at - 1] = first[at].min(first[at - 1]));
    let step = |at: usize| {
        let (own, other) = links[at].starts();
        Step {
            own,
            other,
            weight: links[at].weight as usize,
            range: first[own]..last[own],
        }
    };
    lines.best().into_iter().map(step).collect()
}

/// 一段大约在对面第几个字，最前、最后可能到哪里。
struct Place {
    at: usize,
    from: usize,
    to: usize,
    scale: usize,
}

impl Place {
    fn home(&self, new: &Strip) -> Home {
        let (from, to) = (new.number(self.from), new.number(self.to));
        Home {
            spots: vec![Spot {
                at: new.number(self.at),
                range: from.saturating_sub(SWAP_REACH)..new.len().min(to + SWAP_REACH + 1),
            }],
            scale: self.scale,
        }
    }
}

/// 每一段照这条线该在对面的哪里。不在线上的按字数匀开。
///
/// 前后各去掉一共 [`COURSE_MARGIN`] 分量的线索，剩下的还说得通的范围，就是可能偏开的范围。
fn homes(steps: &[Step], old: &Strip, new: &Strip) -> Vec<Place> {
    let (count, last) = (old.len(), new.text.len());
    let mut sums = vec![0];
    sums.extend(steps.iter().scan(0, |sum, step| {
        *sum += step.weight;
        Some(*sum)
    }));
    let middle = |at: usize| old.edges[at] + old.length(at) / 4;
    // 到这一段为止走过了几步。
    let mut passed = 0;
    let home = |at: usize| {
        while passed < steps.len() && steps[passed].own <= at {
            passed += 1;
        }
        let exact = passed > 0 && steps[passed - 1].own == at;
        // 前面从 `first` 步起、后面到 `next` 步前为止，分量各自够了。
        let ahead = passed - usize::from(exact);
        let first = sums[..=passed].partition_point(|&sum| sum + COURSE_MARGIN <= sums[passed]);
        let next = ahead + sums[ahead..].partition_point(|&sum| sum < sums[ahead] + COURSE_MARGIN);
        let (start, from) = match first.checked_sub(1) {
            Some(step) => (
                (steps[step].own, steps[step].other),
                steps[step].range.start,
            ),
            None => ((0, 0), 0),
        };
        let (end, to) = match steps.get(next - 1) {
            Some(step) if next < sums.len() => ((step.own, step.other), step.range.end),
            _ => ((count, last), last),
        };
        let before = passed.checked_sub(1).map(|step| &steps[step]);
        let place = match before {
            Some(step) if exact => step.other,
            _ => {
                let from = before.map_or((0, 0), |step| (middle(step.own), step.other));
                let to = steps.get(passed).map_or((old.text.len(), last), |step| {
                    (middle(step.own), step.other)
                });
                let (mine, their) = (to.0 - from.0, to.1 - from.1);
                from.1 + (middle(at) - from.0) * their / mine.max(1)
            }
        };
        let mine = old.edges[end.0] - old.edges[start.0];
        let their = end.1 - start.1;
        Place {
            at: place,
            from: from.min(place),
            to: to.max(place),
            scale: ((mine + their) / (2 * mine).max(1)).max(1),
        }
    };
    (0..count).map(home).collect()
}

/// 换过来，每一个新段照这条线大约在旧稿的第几段。
fn back(steps: &[Step], old: &Strip, new: &Strip) -> Vec<usize> {
    let mut passed = 0;
    let home = |at: usize| {
        let place = new.edges[at] + new.length(at) / 2;
        while passed < steps.len() && steps[passed].other <= place {
            passed += 1;
        }
        let before = passed.checked_sub(1).map(|step| &steps[step]);
        let from = before.map_or((0, 0), |step| (old.edges[step.own], step.other));
        let to = steps.get(passed);
        let to = to.map_or((old.text.len(), new.text.len()), |step| {
            (old.edges[step.own], step.other)
        });
        let (mine, their) = (to.0 - from.0, to.1 - from.1);
        old.number(from.0 + (place - from.1) * mine / their.max(1))
    };
    (0..new.len()).map(home).collect()
}
