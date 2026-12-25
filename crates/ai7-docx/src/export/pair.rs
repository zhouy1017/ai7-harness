//! 谁是谁：现稿里的锚点、作者的批注和修订，各是原件里的哪一个。
//!
//! 长得一样的（两个公式、两条“请核实”）按所在的段和位置认：原来的位置随着改动会挪到哪里，
//! 就认那里的那一个；段落并走、拆走了的，认离得最近的。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::plan::carried;

/// 先后不乱地配：位置正好相同的先配，剩下的夹在中间按先后配。两边都从小到大。
fn align(olds: &[u64], news: &[u64]) -> Vec<(usize, usize)> {
    if olds.len() == news.len() {
        return (0..olds.len()).map(|at| (at, at)).collect();
    }
    let mut exact = Vec::new();
    let (mut one, mut two) = (0, 0);
    while one < olds.len() && two < news.len() {
        match olds[one].cmp(&news[two]) {
            std::cmp::Ordering::Equal => {
                exact.push((one, two));
                (one, two) = (one + 1, two + 1);
            }
            std::cmp::Ordering::Less => one += 1,
            std::cmp::Ordering::Greater => two += 1,
        }
    }
    let mut all = Vec::new();
    let (mut one, mut two) = (0, 0);
    for (to_old, to_new) in exact.into_iter().chain([(olds.len(), news.len())]) {
        while one < to_old && two < to_new {
            all.push((one, two));
            (one, two) = (one + 1, two + 1);
        }
        if to_old < olds.len() {
            all.push((to_old, to_new));
        }
        (one, two) = (to_old + 1, to_new + 1);
    }
    all
}

/// 原件里的全部锚点，按先后。
#[derive(Default)]
pub(super) struct Anchors {
    pub keys: Vec<String>,
    /// 在原件稿件的第几段、第几个 UTF-16 码元以前。
    pub laid: Vec<usize>,
    pub at: Vec<u32>,
    /// 原件稿件第几段的头一个锚点是第几个；多一格收尾。
    pub first: Vec<u32>,
}

impl Anchors {
    pub(super) fn of(&self, laid: usize) -> std::ops::Range<u32> {
        self.first[laid]..self.first[laid + 1]
    }
}

/// 现稿的一段：原来是哪一段，两边的文字。
#[derive(Clone, Copy)]
pub(super) struct Side<'a> {
    pub base: Option<usize>,
    pub old: &'a str,
    pub new: &'a str,
}

/// 现稿每一段的锚点（位置和叫什么）各是全书第几个。找不到的返回它在第几段。
pub(super) fn anchors(
    known: &Anchors,
    sides: &[Side<'_>],
    now: &[Vec<(u32, String)>],
) -> Result<Vec<Vec<u32>>, usize> {
    let mut found: Vec<Vec<Option<u32>>> = now.iter().map(|one| vec![None; one.len()]).collect();
    let mut left: HashMap<&str, BTreeSet<u32>> = HashMap::new();
    for (at, key) in known.keys.iter().enumerate() {
        left.entry(key).or_default().insert(at as u32);
    }
    for (at, side) in sides.iter().enumerate() {
        let Some(base) = side.base.filter(|_| !now[at].is_empty()) else {
            continue;
        };
        let mine = known.of(base);
        let same = mine.len() == now[at].len()
            && mine
                .clone()
                .zip(&now[at])
                .all(|(id, one)| known.keys[id as usize] == one.1);
        if same {
            for (nth, id) in mine.enumerate() {
                found[at][nth] = Some(id);
            }
        } else {
            let places: Vec<u32> = mine.clone().map(|id| known.at[id as usize]).collect();
            let places = carried(side.old, side.new, &places);
            let mut groups: BTreeMap<&str, (Vec<u32>, Vec<usize>)> = BTreeMap::new();
            for id in mine.clone() {
                groups
                    .entry(&known.keys[id as usize])
                    .or_default()
                    .0
                    .push(id);
            }
            for (nth, one) in now[at].iter().enumerate() {
                if let Some(group) = groups.get_mut(&*one.1) {
                    group.1.push(nth);
                }
            }
            for (ids, ones) in groups.values() {
                let place = |id: &u32| u64::from(places[(id - mine.start) as usize]);
                let olds: Vec<u64> = ids.iter().map(place).collect();
                let news: Vec<u64> = ones.iter().map(|&nth| u64::from(now[at][nth].0)).collect();
                for (one, two) in align(&olds, &news) {
                    found[at][ones[two]] = Some(ids[one]);
                }
            }
        }
        for id in found[at].iter().flatten() {
            if let Some(set) = left.get_mut(&*known.keys[*id as usize]) {
                set.remove(id);
            }
        }
    }
    // 跟着拆段、并段到了别的段里的：在前后两个认得的段之间找，没有再找最近的。
    let mut before = 0;
    for (at, one) in now.iter().enumerate() {
        before = sides[at].base.unwrap_or(before);
        for (nth, (_, key)) in one.iter().enumerate() {
            if found[at][nth].is_some() {
                continue;
            }
            let from = known.first[before.min(known.first.len() - 1)];
            let set = left.get_mut(&**key);
            let pick = set.as_ref().and_then(|set| {
                let next = set.range(from..).next();
                next.or_else(|| set.range(..from).next_back()).copied()
            });
            found[at][nth] = match pick {
                Some(id) => {
                    set.into_iter().for_each(|set| {
                        set.remove(&id);
                    });
                    Some(id)
                }
                // 用过了又来一个：注号和图认得出是哪一个，照抄；公式这些分不清。
                None if !key.starts_with("o:") => {
                    let same = known.keys.iter().position(|one| one == key);
                    Some(same.ok_or(at)? as u32)
                }
                None => return Err(at),
            };
        }
    }
    Ok(found
        .into_iter()
        .map(|one| one.into_iter().flatten().collect())
        .collect())
}

/// 原件自带的一处：在原件稿件的第几段、起止（UTF-16）。
#[derive(Clone, Copy)]
pub(super) struct Had {
    pub laid: usize,
    pub start: u32,
    pub end: u32,
}

/// 现稿里的一条。段落已经不在的，`paragraph` 是空的。
#[derive(Clone, Copy)]
pub(super) struct Has {
    pub paragraph: Option<usize>,
    pub start: u32,
    pub end: u32,
}

/// 同一个人、同样内容的几条：现稿的每一条各是原来的第几条。
pub(super) fn same_words(sides: &[Side<'_>], olds: &[Had], news: &[Has]) -> Vec<Option<usize>> {
    let mut found = vec![None; news.len()];
    let mut used = vec![false; olds.len()];
    // 段还是那一段的，看原来的位置挪到了哪里。
    let mut groups: BTreeMap<usize, (Vec<usize>, Vec<usize>)> = BTreeMap::new();
    for (nth, one) in news.iter().enumerate() {
        if let Some(paragraph) = one.paragraph
            && sides[paragraph].base.is_some()
        {
            groups.entry(paragraph).or_default().1.push(nth);
        }
    }
    let mut of_laid: HashMap<usize, Vec<usize>> = HashMap::new();
    for (nth, one) in olds.iter().enumerate() {
        of_laid.entry(one.laid).or_default().push(nth);
    }
    for (&paragraph, (mine, ones)) in &mut groups {
        let side = sides[paragraph];
        let Some(all) = side.base.and_then(|base| of_laid.get(&base)) else {
            continue;
        };
        mine.extend(all.iter().filter(|&&nth| !used[nth]));
        mine.sort_by_key(|&nth| (olds[nth].start, olds[nth].end, nth));
        ones.sort_by_key(|&nth| (news[nth].start, news[nth].end, nth));
        let starts: Vec<u32> = mine.iter().map(|&nth| olds[nth].start).collect();
        let starts = carried(side.old, side.new, &starts);
        let olds: Vec<u64> = starts.into_iter().map(u64::from).collect();
        let news: Vec<u64> = ones.iter().map(|&nth| u64::from(news[nth].start)).collect();
        for (one, two) in align(&olds, &news) {
            found[ones[two]] = Some(mine[one]);
            used[mine[one]] = true;
        }
    }
    // 段落并走、拆走、删掉了的：认离得最近的。
    let mut left: BTreeSet<(usize, usize)> = olds
        .iter()
        .enumerate()
        .filter(|one| !used[one.0])
        .map(|(nth, one)| (one.laid, nth))
        .collect();
    for nth in 0..news.len() {
        if found[nth].is_some() {
            continue;
        }
        let near = news[nth].paragraph.map_or(0, |paragraph| {
            let before = sides[..=paragraph].iter().rev().find_map(|one| one.base);
            before.unwrap_or(0)
        });
        let after = left.range((near, 0)..).next().copied();
        let before = left.range(..(near, 0)).next_back().copied();
        let pick = match (before, after) {
            (Some(one), Some(two)) if near - one.0 < two.0 - near => Some(one),
            (one, two) => two.or(one),
        };
        if let Some(pick) = pick {
            left.remove(&pick);
            found[nth] = Some(pick.1);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_words_twice_are_told_apart_by_where_they_are() {
        let sides = [Side {
            base: Some(0),
            old: "潮水记得每一条船。",
            new: "潮水都记得每一条船。",
        }];
        let had = |start, end| Had {
            laid: 0,
            start,
            end,
        };
        let has = Has {
            paragraph: Some(0),
            start: 5,
            end: 7,
        };
        let found = same_words(&sides, &[had(0, 2), had(4, 6)], &[has]);
        assert_eq!(found, [Some(1)]);
    }

    #[test]
    fn a_formula_that_stayed_is_not_taken_for_the_one_that_left() {
        let known = Anchors {
            keys: vec!["o:math".into(); 2],
            laid: vec![0, 1],
            at: vec![1, 1],
            first: vec![0, 1, 2],
        };
        let side = Side {
            base: Some(1),
            old: "乙",
            new: "乙乙",
        };
        let found = anchors(&known, &[side], &[vec![(1, "o:math".into())]]);
        assert_eq!(found, Ok(vec![vec![1]]));
    }
}
