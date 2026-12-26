//! 两串先后之间谁挪过、缺的补在哪里、哪几个要算成一处。都是一遍过，不拿每一个去比每一个。

use std::{
    collections::{HashMap, HashSet},
    hash::Hash,
};

/// 两边都有、先后变了的。挪得最少的那种说法：没挪的，在两边的先后一样。
pub(super) fn moved<K: Copy + Eq + Hash>(old: &[K], new: &[K]) -> HashSet<K> {
    let places: HashMap<K, usize> = old
        .iter()
        .enumerate()
        .map(|(nth, key)| (*key, nth))
        .collect();
    let both: Vec<(K, usize)> = new
        .iter()
        .filter_map(|key| Some((*key, *places.get(key)?)))
        .collect();
    // 最长的一串递增，就是没有挪的。`tails[n]` 是长 n + 1 的那几串里，末尾最靠前的一串的末尾。
    let mut tails: Vec<usize> = Vec::new();
    let mut before: Vec<Option<usize>> = Vec::with_capacity(both.len());
    for (nth, (_, place)) in both.iter().enumerate() {
        let length = tails.partition_point(|tail| both[*tail].1 < *place);
        before.push(length.checked_sub(1).map(|last| tails[last]));
        if length == tails.len() {
            tails.push(nth);
        } else {
            tails[length] = nth;
        }
    }
    let mut moved: HashSet<K> = both.iter().map(|(key, _)| *key).collect();
    let mut last = tails.last().copied();
    while let Some(nth) = last {
        moved.remove(&both[nth].0);
        last = before[nth];
    }
    moved
}

/// `base` 里缺的，照 `wanted` 的先后补上：每一个紧跟在它在 `wanted` 里的前一个后面。
pub(super) fn woven<K: Copy + Eq + Hash>(base: &[K], wanted: &[K]) -> Vec<K> {
    let there: HashSet<K> = base.iter().copied().collect();
    let mut behind: HashMap<Option<K>, Vec<K>> = HashMap::new();
    let mut previous = None;
    for key in wanted {
        if there.contains(key) {
            previous = Some(*key);
        } else {
            behind.entry(previous).or_default().push(*key);
        }
    }
    let mut all = behind.remove(&None).unwrap_or_default();
    for key in base {
        all.push(*key);
        all.extend(behind.remove(&Some(*key)).unwrap_or_default());
    }
    all
}

/// 现在的一段，和恢复以前的几段曾经拆过、并过。
pub(super) struct Held<K> {
    /// 它的字在恢复以前的哪几段里。
    pub by: Vec<K>,
    /// 几段里都有，或者有几个字不知去向，认不准是哪一段。
    pub vague: bool,
}

/// 返回时要排的三种先后，和排的时候要知道的几件事。
pub(super) struct Arranging<'a, K> {
    /// 恢复以前、恢复刚做完、现在。
    pub before: &'a [K],
    pub after: &'a [K],
    pub now: &'a [K],
    /// 返回以后还有没有。
    pub stays: &'a dyn Fn(K) -> bool,
    /// 返回以后是不是一章的开头。
    pub opens: &'a dyn Fn(K) -> bool,
    /// 恢复以后拆过并过、又不跟着恢复退回去的，是哪一伙。
    pub pieces: &'a dyn Fn(K) -> Option<K>,
    /// 哪几伙里有并没了的，它的字现在在哪一段里说不清。
    pub merged: &'a HashSet<K>,
    /// 现在的哪几段，恢复把它们拆开过、并过。返回以后没有了的也在里面。
    pub held: &'a HashMap<K, Held<K>>,
    /// 恢复把一段的字挪到了另一段里的，是哪两段。
    pub shared: &'a HashSet<(K, K)>,
}

/// 一伙拆过并过的，在排好的里面占着哪一片。
struct Span<K> {
    /// 恢复以后才有的那几截，最前和最后的在哪里。
    new: Option<(usize, usize)>,
    /// 全部还在的。
    all: Option<(usize, usize)>,
    there: Vec<K>,
}

impl<K: Copy + Eq + Hash> Arranging<'_, K> {
    /// 返回以后的先后，和放得没有把握的那几个。
    ///
    /// 恢复没有挪过的照现在；恢复挪过的、去掉的回到恢复以前的先后；恢复以后新写的跟着写的时候前面
    /// 那一段走。前一段后来拆开过的，排在拆出来的最后一截后面；前一段返回以后又成了几截的，也一样。
    pub(super) fn arranged(&self) -> (Vec<K>, HashSet<K>) {
        let old: HashMap<K, usize> = self.after.iter().copied().zip(0..).collect();
        let was: HashSet<K> = self.before.iter().copied().collect();
        let new = |key: &K| !old.contains_key(key) && !was.contains(key);
        let mut displaced = moved(self.after, self.before);
        let now: Vec<K> = (self.now.iter().copied())
            .filter(|key| (self.stays)(*key))
            .collect();
        let there: HashSet<K> = now.iter().copied().collect();

        let base: Vec<K> = (now.iter().copied())
            .filter(|key| !new(key) && !displaced.contains(key))
            .collect();
        let mut wanted = self.before.to_vec();
        wanted.retain(|key| (self.stays)(*key));
        displaced.extend(wanted.iter().filter(|key| !there.contains(key)));
        let woven = woven(&base, &wanted);
        let (mut written, mut unsure) = self.follows(&woven, &there, &new);

        // 新写的接在前一段后面。里头开了新的一章的，从那里起让到补回来的后面，不把它们收进新的一章。
        let mut all = Vec::with_capacity(now.len() + wanted.len());
        let mut late: Vec<K> = Vec::new();
        // 补回来的一截，字现在在后面的段里的，本来就在新的一章里。
        let holding: HashSet<K> = self
            .held
            .values()
            .flat_map(|held| held.by.iter().copied())
            .collect();
        let mut follow = |all: &mut Vec<K>, late: &mut Vec<K>, key: Option<K>| {
            let mut run = written.remove(&key).unwrap_or_default();
            let whole = key.and_then(self.pieces);
            let piece = |one: &K| whole.is_some() && (self.pieces)(*one) == whole;
            let last = run.iter().rposition(piece).map_or(0, |at| at + 1);
            let opens = run[last..].iter().position(|one| (self.opens)(*one));
            if let Some(opens) = opens {
                late.extend(run.split_off(last + opens));
            }
            all.extend(run);
        };
        follow(&mut all, &mut late, None);
        for key in woven {
            if !displaced.contains(&key) || holding.contains(&key) {
                all.append(&mut late);
            }
            all.push(key);
            follow(&mut all, &mut late, Some(key));
        }
        all.append(&mut late);
        unsure.extend(self.unsure(&all, &old, &displaced, &now, &new));
        (all, unsure)
    }

    /// 新写的各接在 `woven` 的哪一段后面，和其中说不准的。
    ///
    /// 写的时候前面那一段，返回以后可能成了几截，也可能并进了别的段：接在有它的字的最后一段后面。
    /// 写在两截中间、返回又把两截并起来的，只能放到整段的一头，算说不准。
    fn follows(
        &self,
        woven: &[K],
        there: &HashSet<K>,
        new: &dyn Fn(&K) -> bool,
    ) -> (HashMap<Option<K>, Vec<K>>, HashSet<K>) {
        let at: HashMap<K, usize> = woven.iter().copied().zip(0..).collect();
        // 这一段的字返回以后在哪几处。
        let places = |key: K| {
            let by = self.held.get(&key).map_or(&[][..], |held| &held.by);
            let places = by
                .iter()
                .chain([&key])
                .filter_map(|one| at.get(one).copied());
            let mut places: Vec<usize> = places.collect();
            places.sort_unstable();
            places
        };
        let vague = |key: K| self.held.get(&key).is_some_and(|held| held.vague);
        let mut written: HashMap<Option<K>, Vec<K>> = HashMap::new();
        let mut unsure = HashSet::new();
        // 前面那一段，它的字到哪里为止，新写的接在那里准不准。
        let mut front: Option<(K, usize, bool)> = None;
        // 前面最近的、返回以后还在的那一段，它的字到哪里为止。
        let mut stayed = 0;
        let mut walked: HashSet<K> = HashSet::new();
        let mut run: Vec<K> = Vec::new();
        // 返回以后没有了、字也不知去向的那几段，各在新写的第几个前面。
        let mut lost: Vec<(K, usize)> = Vec::new();
        let shared = |one: K, other: K| self.shared.contains(&(one, other));
        for key in self.now.iter().copied().map(Some).chain([None]) {
            if let Some(key) = key
                && new(&key)
                && there.contains(&key)
            {
                run.push(key);
                continue;
            }
            let places = key.map(places).unwrap_or_default();
            if let Some(key) = key.filter(|_| places.is_empty()) {
                // 它的字回到了前一段，写在它前面的就越过了那几个字。回到后一段的，下面看。
                if front.is_some_and(|(front, ..)| shared(front, key)) {
                    unsure.extend(run.iter().copied());
                }
                lost.push((key, run.len()));
                continue;
            }
            for (gone, nth) in std::mem::take(&mut lost) {
                if key.is_some_and(|key| shared(gone, key)) {
                    unsure.extend(run[nth..].iter().copied());
                }
            }
            let mut behind = front.map(|(_, at, _)| woven[at]);
            if let Some((front, end, sure)) = front {
                // 要接的那一段现在排在后头，它前面那几个字的号又没有了：放在它前面，和现在的先后一样。
                let ahead = there.contains(&woven[end]) && !walked.contains(&woven[end]);
                if ahead {
                    behind = end.checked_sub(1).map(|at| woven[at]);
                }
                // 后面那一段，返回以后倒在前面，或者和前面那一段并成一段了。它开着新的一章的不算：
                // 新写的跟着前面那一段，本来就在前一章里。
                let turned = key.is_some_and(|key| end >= places[0] && !(self.opens)(key));
                // 接在它后面的字，恢复以前在后一段里，或者在正好补回到后面的一段里。
                let mut behind = key.into_iter().chain(woven.get(end + 1).copied());
                let moved = behind.any(|next| shared(woven[end], next));
                if !sure || ahead || turned || moved || vague(front) || key.is_some_and(vague) {
                    unsure.extend(run.iter().copied());
                }
            }
            written.entry(behind).or_default().append(&mut run);
            let (Some(key), Some(first), Some(last)) = (key, places.first(), places.last()) else {
                continue;
            };
            walked.insert(key);
            // 从它自己的地方起往后接；几截中间隔着现在就有的段，就不越过去。
            let from = *at.get(&key).unwrap_or(first);
            let next = (from + 1..=*last).find(|at| there.contains(&woven[*at]));
            let near = places
                .iter()
                .rfind(|at| next.is_none_or(|next| **at < next));
            let mut end = from.max(*near.unwrap_or(&from));
            // 这一段的号没有了、字又在前头的，新写的不越到更前面几段的前面去。
            match at.get(&key) {
                Some(_) => stayed = end,
                None => end = end.max(stayed),
            }
            front = Some((key, end, end >= *last));
        }
        (written, unsure)
    }

    fn unsure(
        &self,
        all: &[K],
        old: &HashMap<K, usize>,
        displaced: &HashSet<K>,
        now: &[K],
        new: &dyn Fn(&K) -> bool,
    ) -> HashSet<K> {
        let at: HashMap<K, usize> = all.iter().copied().zip(0..).collect();
        let mut spans: HashMap<K, Span<K>> = HashMap::new();
        let wider = |span: Option<(usize, usize)>, at: usize| {
            Some(span.map_or((at, at), |(from, to)| (from.min(at), to.max(at))))
        };
        for (nth, key) in all.iter().enumerate() {
            let Some(whole) = (self.pieces)(*key) else {
                continue;
            };
            let span = spans.entry(whole).or_insert(Span {
                new: None,
                all: None,
                there: Vec::new(),
            });
            span.all = wider(span.all, nth);
            if new(key) {
                span.new = wider(span.new, nth);
            } else {
                span.there.push(*key);
            }
        }

        let mut unsure = HashSet::new();
        // 恢复以前挨着的两段，字现在各在哪一片。并进别的段的，看它并进去的那一伙。
        let place = |key: K| {
            let whole = (self.pieces)(key);
            let span = whole.and_then(|whole| spans.get(&whole));
            let mixed = |span: &Span<K>| {
                span.there.len() > 1 && whole.is_some_and(|whole| self.merged.contains(&whole))
            };
            let range = match (at.get(&key), span) {
                (Some(_), Some(span)) if mixed(span) => span.all,
                (Some(at), Some(span)) => wider(span.new, *at),
                (Some(at), None) => Some((*at, *at)),
                (None, Some(span)) => span.all,
                (None, None) => None,
            }?;
            // 并过的一伙里有一段挪了，并进去的字都跟着挪了。
            let there = span.map_or(&[][..], |span| &span.there);
            let shifted =
                displaced.contains(&key) || there.iter().any(|one| displaced.contains(one));
            Some((key, whole, range, shifted))
        };
        let mut placed = self.before.iter().filter_map(|key| place(*key));
        let mut last = placed.next();
        for next in placed {
            let (one, whole, range, shifted) = last.expect("刚取过");
            let within = whole.is_some()
                && whole == next.1
                && old
                    .get(&one)
                    .zip(old.get(&next.0))
                    .is_some_and(|(one, next)| one < next);
            if (shifted || next.3) && !within && range.1 >= next.2.0 {
                for (key, whole, _, shifted) in [(one, whole, range, shifted), next] {
                    if !shifted {
                        continue;
                    }
                    if at.contains_key(&key) && displaced.contains(&key) {
                        unsure.insert(key);
                    } else if let Some(span) = whole.and_then(|whole| spans.get(&whole)) {
                        unsure.extend(span.there.iter().copied());
                    }
                }
            }
            last = Some(next);
        }

        // 新写的一段，前后两段现在分开了，它跟哪一段就说不准。后面那段开着新的一章的，它本来就在前一章里。
        let there: HashSet<K> = now.iter().copied().collect();
        let mut behind: HashMap<K, Option<K>> = HashMap::new();
        for order in [now, all] {
            let mut next = None;
            for key in order.iter().rev().filter(|key| there.contains(key)) {
                if !new(key) {
                    next = Some(*key);
                } else if let Some(was) = behind.insert(*key, next)
                    && let Some(was) = was
                    && Some(was) != next
                    && !(self.opens)(was)
                    && (self.pieces)(*key).is_none()
                {
                    unsure.insert(*key);
                }
            }
        }
        unsure
    }
}

/// 要算成一处的几个。
pub(super) struct Groups<K>(HashMap<K, K>);

impl<K: Copy + Eq + Hash> Groups<K> {
    pub(super) fn new() -> Self {
        Self(HashMap::new())
    }

    /// 这一处的代表。没有连过的就是自己。
    pub(super) fn of(&mut self, key: K) -> K {
        let mut root = key;
        while let Some(up) = self.0.get(&root) {
            root = *up;
        }
        let mut at = key;
        while at != root {
            at = self.0.insert(at, root).expect("刚走过");
        }
        root
    }

    pub(super) fn join(&mut self, one: K, other: K) {
        let (one, other) = (self.of(one), self.of(other));
        if one != other {
            self.0.insert(one, other);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fewest_are_said_to_have_moved() {
        assert_eq!(moved(&[1, 2, 3, 4], &[1, 2, 3, 4]), HashSet::new());
        assert_eq!(moved(&[1, 2, 3, 4], &[4, 1, 2, 3]), HashSet::from([4]));
        assert_eq!(moved(&[1, 2, 3], &[3, 9, 2, 1]).len(), 2);
        assert_eq!(moved(&[1, 2], &[7, 8]), HashSet::new());
    }

    #[test]
    fn missing_ones_go_behind_their_neighbour() {
        assert_eq!(
            woven(&[1, 9, 4], &[0, 1, 2, 3, 4, 5]),
            [0, 1, 2, 3, 9, 4, 5]
        );
        assert_eq!(woven(&[], &[1, 2]), [1, 2]);
        assert_eq!(woven(&[1, 2], &[]), [1, 2]);
    }

    /// 十位以上的是恢复以后写的；`pieces` 里同一行的是拆过并过的一伙。
    fn arranged(
        [before, after, now]: [&[u32]; 3],
        opens: &[u32],
        pieces: &[&[u32]],
    ) -> (Vec<u32>, Vec<u32>) {
        let (all, unsure) = Arranging {
            before,
            after,
            now,
            stays: &|key| before.contains(&key) || key > 9,
            opens: &|key| opens.contains(&key),
            pieces: &|key| {
                pieces
                    .iter()
                    .find(|one| one.contains(&key))
                    .map(|one| one[0])
            },
            merged: &HashSet::new(),
            held: &HashMap::new(),
            shared: &HashSet::new(),
        }
        .arranged();
        let mut unsure: Vec<_> = unsure.into_iter().collect();
        unsure.sort();
        (all, unsure)
    }

    #[test]
    fn what_comes_back_goes_behind_every_piece() {
        // 拆成三截，中间又另写了一段。
        let split = [&[1, 2, 3][..], &[1, 3], &[1, 10, 11, 12, 3]];
        assert_eq!(
            arranged(split, &[], &[&[1, 10, 12]]),
            (vec![1, 10, 11, 12, 2, 3], vec![])
        );
        // 拆出来的一截开了新的一章，也还是在它后面。
        assert_eq!(
            arranged(split, &[1, 12], &[&[1, 10, 12]]),
            (vec![1, 10, 11, 12, 2, 3], vec![])
        );
        // 有一截挪到了别处。
        let apart = [&[1, 2, 3][..], &[1, 3], &[1, 3, 10]];
        assert_eq!(
            arranged(apart, &[], &[&[1, 10]]),
            (vec![1, 2, 3, 10], vec![2])
        );
        // 前后两段并成了一段。
        for now in [[1], [3]] {
            let merged = [&[1, 2, 3][..], &[1, 3], &now];
            let stays = |key: u32| key == 2 || now.contains(&key);
            let (_, unsure) = Arranging {
                before: merged[0],
                after: merged[1],
                now: merged[2],
                stays: &stays,
                opens: &|_| false,
                pieces: &|key| (key != 2).then_some(1),
                merged: &HashSet::from([1]),
                held: &HashMap::new(),
                shared: &HashSet::new(),
            }
            .arranged();
            assert_eq!(unsure, HashSet::from([2]));
        }
    }

    #[test]
    fn what_was_written_since_follows_the_one_before_it() {
        // 恢复把 3、4 从最前面挪到了最后。4 后面写的跟着 4 走。
        let shifted = [&[3, 4, 1, 2][..], &[1, 2, 3, 4], &[1, 2, 3, 4, 10]];
        assert_eq!(
            arranged(shifted, &[1, 3], &[]),
            (vec![3, 4, 10, 1, 2], vec![])
        );
        // 写在 2 和 3 中间的：3 开着一章，那就是 2 那一章的；不然说不准。
        let between = [&[3, 4, 1, 2][..], &[1, 2, 3, 4], &[1, 2, 10, 3, 4]];
        assert_eq!(
            arranged(between, &[1, 3], &[]),
            (vec![3, 4, 1, 2, 10], vec![])
        );
        assert_eq!(arranged(between, &[], &[]).1, [10]);
        // 新开的一章不把补回来的段收进去。
        let chapter = [&[1, 2, 3][..], &[1, 3], &[1, 10, 11, 12, 3]];
        assert_eq!(
            arranged(chapter, &[1, 11], &[]),
            (vec![1, 10, 2, 11, 12, 3], vec![])
        );
    }

    /// `held` 里是现在的哪一段、它的字在恢复以前的哪几段里。
    fn arranged_around(
        [before, after, now]: [&[u32]; 3],
        held: &[(u32, &[u32])],
        vague: bool,
    ) -> (Vec<u32>, Vec<u32>) {
        let held = held.iter().map(|(key, by)| {
            let by = by.to_vec();
            (*key, Held { by, vague })
        });
        let (all, unsure) = Arranging {
            before,
            after,
            now,
            stays: &|key| before.contains(&key) || key > 9,
            opens: &|_| false,
            pieces: &|_| None,
            merged: &HashSet::new(),
            held: &held.collect(),
            shared: &HashSet::new(),
        }
        .arranged();
        let mut unsure: Vec<_> = unsure.into_iter().collect();
        unsure.sort();
        (all, unsure)
    }

    #[test]
    fn what_was_written_since_stays_outside_a_divided_whole() {
        // 1 返回以后是 1、2 两截，新写的在后一截后面。
        let split = [&[1, 2, 3][..], &[1, 3], &[1, 10, 3]];
        let whole: &[(u32, &[u32])] = &[(1, &[1, 2])];
        let sure = false;
        assert_eq!(
            arranged_around(split, whole, sure),
            (vec![1, 2, 10, 3], vec![])
        );
        assert_eq!(
            arranged_around(split, whole, true),
            (vec![1, 2, 10, 3], vec![10])
        );
        // 1、2 返回以后并成 1，或者并成 2。写在中间的到了一头，写在后面的不用挪。
        for (whole, all) in [(1, [1, 10, 3]), (2, [10, 2, 3])] {
            let held: &[(u32, &[u32])] = &[(1, &[whole]), (2, &[whole])];
            let before = [whole, 3];
            let joined = [&before[..], &[1, 2, 3], &[1, 10, 2, 3]];
            assert_eq!(
                arranged_around(joined, held, sure),
                (all.to_vec(), vec![10])
            );
            let behind = [&before[..], &[1, 2, 3], &[1, 2, 10, 3]];
            assert_eq!(
                arranged_around(behind, held, sure),
                (vec![whole, 10, 3], vec![])
            );
        }
    }

    #[test]
    fn joined_ones_share_a_group() {
        let mut groups = Groups::new();
        groups.join(1, 2);
        groups.join(3, 4);
        groups.join(2, 4);
        assert_eq!(groups.of(1), groups.of(3));
        assert_ne!(groups.of(1), groups.of(5));
    }
}
