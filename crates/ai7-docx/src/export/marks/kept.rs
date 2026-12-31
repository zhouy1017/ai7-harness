//! 编辑改写过作者的一条建议，换上的字里哪几个还是原来的：批注只圈着其中一部分的，照它圈。

use std::collections::HashMap;

/// 两串字对到一起要看的格子最多这么多，再长的不认。
const MOST: usize = 4_000_000;

/// 改写以后的一个字可能是什么，几样都可能的说不准。
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Fate {
    /// 原来圈着的哪一个。
    pub mine: bool,
    /// 原来没圈着的哪一个。
    pub other: bool,
    /// 新写的。
    pub fresh: bool,
}

impl Fate {
    pub(super) fn unsure(self) -> bool {
        self.mine && (self.other || self.fresh)
    }
}

/// `old` 改成了 `new`：留下来的字最多的每一种对法里，`new` 的每个字各可能是什么。`circled` 是 `old` 的每个字圈着
/// 没有。太长的没有。
///
/// 光照先后不变来对，名单调换先后（“张三、李四”改成“李四、张三”）以后挪了地方的字会当成新写的：两边都只出现一次的
/// 字不照先后，直接认。
pub(super) fn fates(old: &[char], new: &[char], circled: &[bool]) -> Option<Vec<Fate>> {
    let width = new.len() + 1;
    let size = (old.len() + 1) * width;
    if size > MOST {
        return None;
    }
    // 前面的几个对前面的几个，后面的对后面的，最多各留下几个。
    let mut before = vec![0_u32; size];
    let mut after = vec![0_u32; size];
    for (one, was) in old.iter().enumerate() {
        for (two, now) in new.iter().enumerate() {
            let at = (one + 1) * width + two + 1;
            before[at] = match was == now {
                true => before[at - width - 1] + 1,
                false => before[at - 1].max(before[at - width]),
            };
        }
    }
    for one in (0..old.len()).rev() {
        for two in (0..new.len()).rev() {
            let at = one * width + two;
            after[at] = match old[one] == new[two] {
                true => after[at + width + 1] + 1,
                false => after[at + 1].max(after[at + width]),
            };
        }
    }
    let most = after[0];
    // 调换了先后的：一个字两边都只有一个，就是它，排到哪里去了都认得。
    let count = |all: &[char]| {
        let mut out: HashMap<char, (usize, usize)> = HashMap::new();
        for (at, one) in all.iter().enumerate() {
            let one = out.entry(*one).or_default();
            *one = (one.0 + 1, at);
        }
        out
    };
    let (was, now) = (count(old), count(new));
    let moved = |two: usize| {
        let once = |all: &HashMap<char, (usize, usize)>| {
            all.get(&new[two]).copied().filter(|one| one.0 == 1)
        };
        once(&now).and(once(&was)).map(|one| one.1)
    };
    let each = (0..new.len()).map(|two| {
        if let Some(one) = moved(two) {
            return Fate {
                mine: circled[one],
                other: !circled[one],
                fresh: false,
            };
        }
        let mut fate = Fate::default();
        for one in 0..=old.len() {
            let at = one * width + two;
            fate.fresh |= before[at] + after[at + 1] == most;
            if one < old.len()
                && old[one] == new[two]
                && before[at] + 1 + after[at + width + 1] == most
            {
                match circled[one] {
                    true => fate.mine = true,
                    false => fate.other = true,
                }
            }
        }
        fate
    });
    Some(each.collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_letter_is_told_apart_only_when_there_is_one_way_to_read_it() {
        // 圈着的写成大写。`+` 一定是圈着的那几个，`-` 是没圈着的，`*` 是新写的，`?` 说不准。
        for (old, new, wanted) in [
            ("aB", "b", "+"),
            ("aB", "abc", "-+*"),
            ("aB", "cb", "*+"),
            ("aB", "bab", "*-+"),
            ("aB", "abb", "-??"),
            ("Bb", "b", "?"),
            ("aB", "ba", "+-"),
            ("abCd", "cabd", "+---"),
            ("aBab", "bbaa", "??--"),
            ("aB", "cd", "**"),
            ("abC", "", ""),
        ] {
            let circled: Vec<bool> = old.chars().map(char::is_uppercase).collect();
            let old: Vec<char> = old.to_lowercase().chars().collect();
            let new: Vec<char> = new.chars().collect();
            let all = fates(&old, &new, &circled).unwrap();
            let all = all.into_iter().map(|one| match one {
                one if one.unsure() => '?',
                one if one.mine => '+',
                one if one.other => '-',
                _ => '*',
            });
            assert_eq!(all.collect::<String>(), wanted, "{old:?} {new:?}");
        }
        let long = vec!['a'; 3000];
        assert!(fates(&long, &long, &vec![true; 3000]).is_none());
    }
}
