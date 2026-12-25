//! 谁是谁：现稿里的锚点、作者的批注和修订，各是原件里的哪一个。
//!
//! 长得一样的（两个公式、两条“请核实”）按所在的段和位置认：原来的位置随着改动会挪到哪里，
//! 就认那里的那一个；段落并走、拆走了的，认离得最近的。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap},
};

use ai7_text::{Pairing, TextRange, pair};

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

/// 原件自带的一处：在原件稿件的第几段、起止（UTF-16），和导进来时带着哪几条回复。
pub(super) struct Had<'a> {
    pub laid: usize,
    pub range: TextRange,
    pub replies: Vec<(&'a str, &'a str)>,
}

/// 现稿里的一条。没有认准位置的，`place` 是空的。
pub(super) struct Has<'a> {
    pub place: Option<(usize, TextRange)>,
    pub replies: Vec<(&'a str, &'a str)>,
}

/// 现稿的一条是原来的哪一条。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Found {
    Sure(usize),
    /// 哪一条都不是。
    New,
    /// 有几条都像，说不准。
    Unsure,
}

/// 原件稿件的位置现在在哪里。只有所指的字原样还在、说得清是哪一处时才有。
struct Homes<'a> {
    base: &'a [&'a str],
    sides: &'a [Side<'a>],
    current_of: Vec<Option<usize>>,
    known: HashMap<usize, (Pairing<'a>, usize, usize)>,
}

impl<'a> Homes<'a> {
    fn new(base: &'a [&'a str], sides: &'a [Side<'a>]) -> Self {
        let mut current_of = vec![None; base.len()];
        for (current, side) in sides.iter().enumerate() {
            if let Some(laid) = side.base {
                current_of[laid] = Some(current);
            }
        }
        Self {
            base,
            sides,
            current_of,
            known: HashMap::new(),
        }
    }

    /// 段号还在的一段，连着它后面并进来的几段；对着现在的这一段和它前后没有来历的几段。
    fn locate(&mut self, one: &Had<'_>) -> Option<(usize, TextRange)> {
        let still = |laid: &usize| self.current_of[*laid].is_some();
        let first = (0..=one.laid).rev().find(still);
        let first = first.or_else(|| (one.laid..self.base.len()).find(still))?;
        let from = first.min(one.laid);
        if !self.known.contains_key(&from) {
            let after = first.max(one.laid) + 1;
            let last = (after..self.base.len()).find(still);
            let last = last.unwrap_or(self.base.len());
            let home = self.current_of[first]?;
            let fresh = |at: &usize| self.sides[*at].base.is_none();
            let start = (0..home).rev().take_while(fresh).last().unwrap_or(home);
            let end = (home + 1..self.sides.len()).take_while(fresh).last();
            let new: Vec<&str> = self.sides[start..end.unwrap_or(home) + 1]
                .iter()
                .map(|one| one.new)
                .collect();
            let found = pair(&self.base[from..last], &new);
            self.known.insert(from, (found, from, start));
        }
        let (found, from, start) = &self.known[&from];
        let place = found.locate(one.laid - from, one.range).ok()??;
        Some((start + place.0, place.1))
    }
}

/// 同一个人、同样内容的几条：现稿的每一条各是原来的第几条。只在说得清时才认：
/// 位置正好在原来那一处现在的地方，或者带着的回复只有一条对得上。
pub(super) fn twins(
    base: &[&str],
    sides: &[Side<'_>],
    olds: &[Had<'_>],
    news: &[Has<'_>],
) -> Vec<Found> {
    let mut homes = Homes::new(base, sides);
    let places: Vec<_> = olds.iter().map(|one| homes.locate(one)).collect();
    // 回复只会添，不会改、不会删。
    let holds = |new: &Has<'_>, old: &Had<'_>| {
        let mut left = new.replies.clone();
        old.replies.iter().all(|one| {
            let found = left.iter().position(|two| two == one);
            found.map(|at| left.swap_remove(at)).is_some()
        })
    };
    let mut found = vec![None; news.len()];
    let mut used = vec![false; olds.len()];
    for (nth, new) in news.iter().enumerate() {
        let here = |at: &usize| {
            !used[*at] && new.place.is_some() && places[*at] == new.place && holds(new, &olds[*at])
        };
        // 一处有两条的，认回复对得最多的；一样多就是一模一样的两条，认哪条都行。
        let best = (0..olds.len()).filter(here);
        if let Some(at) = best.max_by_key(|&at| (olds[at].replies.len(), Reverse(at))) {
            used[at] = true;
            found[nth] = Some(Found::Sure(at));
        }
    }
    loop {
        let maybe = |nth: usize| -> Vec<usize> {
            let new = &news[nth];
            let fits = |&at: &usize| {
                let elsewhere = new.place.is_some() && places[at].is_some();
                !used[at] && !elsewhere && holds(new, &olds[at])
            };
            let all: Vec<usize> = (0..olds.len()).filter(fits).collect();
            let most = all.iter().map(|&at| olds[at].replies.len()).max();
            let most = |at: &usize| Some(olds[*at].replies.len()) == most;
            all.into_iter().filter(most).collect()
        };
        let left: Vec<(usize, Vec<usize>)> = (0..news.len())
            .filter(|&nth| found[nth].is_none())
            .map(|nth| (nth, maybe(nth)))
            .collect();
        let sure = left.iter().find_map(|(nth, all)| {
            let [at] = all[..] else { return None };
            let mut others = left.iter().filter(|one| one.0 != *nth);
            others.all(|one| !one.1.contains(&at)).then_some((*nth, at))
        });
        let Some((nth, at)) = sure else {
            for (nth, all) in left {
                found[nth] = Some(if all.is_empty() {
                    Found::New
                } else {
                    Found::Unsure
                });
            }
            break;
        };
        used[at] = true;
        found[nth] = Some(Found::Sure(at));
    }
    found
        .into_iter()
        .map(|one| one.unwrap_or(Found::New))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 一段里两条一样的批注，圈着“潮水”和“一条”，各带着回复。
    fn two(replies: [&'static str; 2]) -> [Had<'static>; 2] {
        let had = |start, reply: &'static str| Had {
            laid: 0,
            range: TextRange::new(start, start + 2),
            replies: (!reply.is_empty())
                .then_some(("乙", reply))
                .into_iter()
                .collect(),
        };
        [had(0, replies[0]), had(4, replies[1])]
    }

    fn one(new: &str, place: Option<u32>, reply: Option<&'static str>, olds: &[Had<'_>]) -> Found {
        let base = "潮水记得一条船。";
        let side = Side {
            base: Some(0),
            old: base,
            new,
        };
        let has = Has {
            place: place.map(|at| (0, TextRange::new(at, at + 2))),
            replies: reply.map(|one| ("乙", one)).into_iter().collect(),
        };
        twins(&[base], &[side], olds, &[has])[0]
    }

    #[test]
    fn the_same_words_twice_are_told_apart_or_left_unsure() {
        // 紧贴着后一条前面打了一个字：位置跟着后面的字走。
        let text = "潮水记得新一条船。";
        assert_eq!(one(text, Some(5), None, &two(["", ""])), Found::Sure(1));
        // 位置没有了，靠回复认。
        assert_eq!(
            one(text, None, Some("后一条的"), &two(["前一条的", "后一条的"])),
            Found::Sure(1)
        );
        // 位置没有了，回复也一样：两条都像，不认。
        assert_eq!(one(text, None, None, &two(["", ""])), Found::Unsure);
        // 回复对不上的，哪一条都不是。
        assert_eq!(one(text, None, None, &two(["甲", "乙"])), Found::New);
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
