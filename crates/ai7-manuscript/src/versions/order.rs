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
