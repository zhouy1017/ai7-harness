//! 认依据：两条是不是同一条，编辑推翻过的那些重写以后到了哪一条上。
//!
//! - 同一处：引的原话在同一段里互相包含，或者位置重叠、重叠那一截字也一样，标点不计。
//! - 同一条：好坏一样，引的几处两边都找得到；没引原话的比说法，标点和空白不计。编号不算。
//! - 一条只认一条：先认说法和原话都对得上的，再只按原话认，每一遍都先认重叠最多的。
//!   两条一样像的，先认上一版列着的，里面先认推翻过的。
//! - 认到推翻过的，还是推翻的。哪一条旧的都没认到，说法和原话却都对得上推翻过的，
//!   是那一条又列了一遍，也跟着推翻；和没推翻的也都对得上的除外。
//! - 上面几条都只在同一项里认。模型重写时把一条换到别的项下面，不替编辑在那一项里也推翻，只提示。
//! - 要不要请编辑看一眼只有一条规矩：说法和原话都对得上这一项里一条旧依据的不用；其余的，
//!   说法或者原话碰得上推翻过的就要，不管是在哪一项里推翻的，也不管这次算数还是跟着推翻。
//!   推翻过的后来换了说法、改了引文，原来的样子也拿来比。
//!   哪一条旧的都没认到、又有一边没引原话比不了的，这一项里推翻过的那条这次没照原样列着，
//!   也算碰得上；别的项里推翻过的不这样算，不然没引原话的条条都要看。
//! - 原话碰得上比同一处宽：稿子改过，位置和段号会变，所以只看字，有够长的一截连着一样就算。

use std::{cmp::Reverse, collections::BTreeSet};

use ai7_protocol::{
    ids::ParagraphId,
    ops::documents::{ScoreEvidence, ScoreItem},
};
use serde::{Deserialize, Serialize};

use super::{
    judge::ItemState,
    score::Scored,
    tuning::{MEETS_ELSEWHERE, MEETS_IN_PARAGRAPH},
};

/// 认一条依据：好坏、说法和引的原话。编号不算。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Cited {
    pub good: bool,
    pub says: String,
    pub seen: Vec<Seen>,
}

/// 引的一处原话。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Seen {
    pub paragraph: ParagraphId,
    pub quote: String,
    pub start: u32,
    pub end: u32,
}

/// 只留字和数，比的时候标点和空白不算。
fn bare(text: &str) -> String {
    text.chars().filter(|one| one.is_alphanumeric()).collect()
}

impl Seen {
    /// 是同一处的话，重合了几个字。一句包着另一句的，多抄漏抄一个标点不算换了一处；
    /// 位置重叠而那一截字不同，是稿子改过了，不是同一处。
    fn shared(&self, other: &Self) -> Option<usize> {
        if self.paragraph != other.paragraph {
            return None;
        }
        let count = |text: &str| bare(text).chars().count();
        if self.quote.contains(&other.quote) {
            return Some(count(&other.quote));
        }
        if other.quote.contains(&self.quote) {
            return Some(count(&self.quote));
        }
        let (from, to) = (self.start.max(other.start), self.end.min(other.end));
        if from >= to {
            return None;
        }
        let cut = |one: &Self| {
            let units: Vec<u16> = one
                .quote
                .encode_utf16()
                .skip((from - one.start) as usize)
                .take((to - from) as usize)
                .collect();
            bare(&String::from_utf16_lossy(&units))
        };
        let mine = cut(self);
        (!mine.is_empty() && mine == cut(other)).then(|| mine.chars().count())
    }

    /// 碰不碰得上，只用来提示。不是同一处的只看字，标点不计：同一段里短的那一处整个在另一处里面，
    /// 或者有一截连着一样；段号不同的，连着一样的要更长，免得碰巧。
    fn meets(&self, other: &Self) -> bool {
        let letters = |one: &Self| bare(&one.quote).chars().collect::<Vec<_>>();
        let (mine, its) = (letters(self), letters(other));
        let enough = if self.paragraph == other.paragraph {
            MEETS_IN_PARAGRAPH.min(mine.len()).min(its.len())
        } else {
            MEETS_ELSEWHERE
        };
        self.shared(other).is_some()
            || enough > 0
                && mine
                    .windows(enough)
                    .any(|run| its.windows(enough).any(|one| run == one))
    }
}

impl Cited {
    pub fn of(evidence: &ScoreEvidence) -> Self {
        let mut seen: Vec<_> = evidence
            .seen
            .iter()
            .map(|one| Seen {
                paragraph: one.at.paragraph,
                quote: one.quote.clone(),
                start: one.at.start,
                end: one.at.end,
            })
            .collect();
        seen.sort();
        seen.dedup();
        Self {
            good: evidence.good,
            says: evidence.says.clone(),
            seen,
        }
    }

    /// 是不是同一条：好坏一样，引的几处两边都找得到。没有引文的认它的说法。
    pub(super) fn alike(&self, other: &Self) -> bool {
        let covered =
            |a: &[Seen], b: &[Seen]| a.iter().all(|x| b.iter().any(|y| x.shared(y).is_some()));
        self.good == other.good
            && if self.seen.is_empty() || other.seen.is_empty() {
                self.seen.is_empty() && other.seen.is_empty() && self.same_says(other)
            } else {
                covered(&self.seen, &other.seen) && covered(&other.seen, &self.seen)
            }
    }

    fn same_says(&self, other: &Self) -> bool {
        bare(&self.says) == bare(&other.says)
    }

    /// 原话一字不差。
    fn same_words(&self, other: &Self) -> bool {
        let words = |one: &Self| -> BTreeSet<(ParagraphId, String)> {
            one.seen
                .iter()
                .map(|seen| (seen.paragraph, seen.quote.clone()))
                .collect()
        };
        !self.seen.is_empty() && self.good == other.good && words(self) == words(other)
    }

    /// 碰得上的几处原话一共重合了几个字。一处也碰不上的是空的。
    fn shared(&self, other: &Self) -> Option<usize> {
        self.seen
            .iter()
            .flat_map(|x| other.seen.iter().filter_map(|y| x.shared(y)))
            .reduce(|sum, one| sum + one)
    }

    /// 有一处原话碰得上。
    fn meets(&self, other: &Self) -> bool {
        self.seen
            .iter()
            .any(|x| other.seen.iter().any(|y| x.meets(y)))
    }
}

/// `from` 里每一条认到 `to` 里的哪一条。一样像的，两边都照先后。
fn align(from: &[Cited], to: &[Cited]) -> Vec<Option<usize>> {
    let passes: [fn(&Cited, &Cited) -> bool; 4] = [
        |a, b| a == b,
        |a, b| a.same_says(b) && a.alike(b),
        Cited::same_words,
        Cited::alike,
    ];
    let mut pairs = Vec::new();
    for (at, one) in from.iter().enumerate() {
        for (hit, other) in to.iter().enumerate() {
            if let Some(pass) = passes.iter().position(|matches| matches(one, other)) {
                pairs.push((pass, Reverse(one.shared(other)), at, hit));
            }
        }
    }
    pairs.sort_unstable();
    let mut found = vec![None; from.len()];
    for (_, _, at, hit) in pairs {
        if found[at].is_none() && !found.contains(&Some(hit)) {
            found[at] = Some(hit);
        }
    }
    found
}

/// 两份站得住的依据是不是一回事，按集合比。
pub(super) fn same(a: &[Cited], b: &[Cited]) -> bool {
    let covered = |a: &[Cited], b: &[Cited]| a.iter().all(|x| b.iter().any(|y| x.alike(y)));
    covered(a, b) && covered(b, a)
}

/// 上一版的依据带到这一次以后的样子。
pub(super) struct Carried {
    /// 见 [`ItemState::rejected`]。
    pub rejected: BTreeSet<Cited>,
    /// 见 [`ItemState::former`]。
    pub former: BTreeSet<Cited>,
    pub retired: Vec<PriorEvidence>,
    /// 认上了的：旧的一条，这一次写成了什么样。
    pub moved: Vec<(Cited, Cited)>,
    pub recognized: Vec<(u32, Option<u32>)>,
    /// 要请编辑看一眼的，按编号。
    pub unsure: Vec<Uncertain>,
}

/// 一条碰上的旧依据。旧评分里没存编号时，用这一份原样依据来认。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PriorEvidence {
    pub item: String,
    pub number: Option<u32>,
    pub cited: Cited,
}

pub(super) struct Uncertain {
    pub number: u32,
    pub current: Cited,
    pub prior: Vec<PriorEvidence>,
}

fn prior(state: &ItemState, cited: &Cited) -> PriorEvidence {
    PriorEvidence {
        item: state.key.clone(),
        number: state
            .retired
            .iter()
            .find(|one| one.cited == *cited)
            .and_then(|one| one.number),
        cited: cited.clone(),
    }
}

/// 编辑在别的项里推翻过的依据：上一版列着的、没列着的，和它们原来的样子。
pub(super) fn struck_elsewhere(previous: &Scored, key: &str) -> Vec<PriorEvidence> {
    let items = previous.sheet.items.iter().filter(|one| one.key != key);
    let listed = items.flat_map(|item| {
        item.evidence
            .iter()
            .filter(|one| one.overruled)
            .map(|one| PriorEvidence {
                item: item.key.clone(),
                number: Some(one.number),
                cited: Cited::of(one),
            })
    });
    let states = previous.states.iter().filter(|one| one.key != key);
    listed
        .chain(states.flat_map(|one| {
            one.rejected
                .iter()
                .chain(&one.former)
                .map(|cited| prior(one, cited))
        }))
        .collect()
}

/// 把编辑推翻过的依据标到这一次的依据上，顺带记下新旧依据怎么对应。
/// `item` 和 `state` 是上一版的这一项，`elsewhere` 是别的项里推翻过的，只用来提示。
pub(super) fn carry(
    key: &str,
    evidence: &mut [ScoreEvidence],
    item: Option<&ScoreItem>,
    state: Option<&ItemState>,
    elsewhere: &[PriorEvidence],
) -> Carried {
    // 每条旧依据，和它推翻了没有。排在前面的先认：宁可请编辑看一眼，不能悄悄又扣分。
    let listed = item.into_iter().flat_map(|one| &one.evidence);
    let mut known: Vec<(PriorEvidence, bool)> = listed
        .map(|one| {
            (
                PriorEvidence {
                    item: key.into(),
                    number: Some(one.number),
                    cited: Cited::of(one),
                },
                one.overruled,
            )
        })
        .collect();
    known.sort_by_key(|one| !one.1);
    let mut former = BTreeSet::new();
    if let Some(state) = state {
        known.extend(state.rejected.iter().map(|one| (prior(state, one), true)));
        former.clone_from(&state.former);
    }
    let olds: Vec<Cited> = known.iter().map(|one| one.0.cited.clone()).collect();
    let cited: Vec<Cited> = evidence.iter().map(Cited::of).collect();
    let found = align(&cited, &olds);
    // 其中说法也对得上的。
    let exact: Vec<Option<usize>> = found
        .iter()
        .zip(&cited)
        .map(|(hit, new)| hit.filter(|&at| new.same_says(&olds[at])))
        .collect();

    let mut unsure = Vec::new();
    for (index, (one, new)) in evidence.iter_mut().zip(&cited).enumerate() {
        let again = |overruled: bool| {
            known.iter().any(|(old, was)| {
                *was == overruled && new.same_says(&old.cited) && new.alike(&old.cited)
            })
        };
        let hit = found[index];
        one.overruled = hit.map_or_else(|| again(true) && !again(false), |at| known[at].1);
        let certain = exact[index].is_some() || hit.is_none() && one.overruled;
        let meets = |old: &Cited, incomparable: bool| {
            old.good == new.good
                && (new.same_says(old)
                    || new.meets(old)
                    || incomparable && (new.seen.is_empty() || old.seen.is_empty()))
        };
        if !certain {
            let mut matches = Vec::new();
            let local = known.iter().enumerate().filter(|(at, (old, was))| {
                *was && meets(&old.cited, hit.is_none() && !exact.contains(&Some(*at)))
            });
            matches.extend(local.map(|(_, (old, _))| old.clone()));
            if let Some(state) = state {
                matches.extend(
                    former
                        .iter()
                        .filter(|old| meets(old, false))
                        .map(|old| prior(state, old)),
                );
            }
            matches.extend(
                elsewhere
                    .iter()
                    .filter(|old| meets(&old.cited, false))
                    .cloned(),
            );
            let mut seen = BTreeSet::new();
            matches.retain(|one| seen.insert((one.item.clone(), one.cited.clone())));
            if !matches.is_empty() {
                unsure.push(Uncertain {
                    number: one.number,
                    current: new.clone(),
                    prior: matches,
                });
            }
        }
    }

    let recognized = evidence
        .iter()
        .zip(&found)
        .map(|(one, hit)| (one.number, hit.and_then(|at| known[at].0.number)))
        .collect();
    let moved = found
        .iter()
        .zip(&cited)
        .filter_map(|(hit, new)| Some((olds[(*hit)?].clone(), new.clone())))
        .collect();
    let mut rejected = BTreeSet::new();
    let mut retired = state.map(|one| one.retired.clone()).unwrap_or_default();
    for (at, (old, was)) in known.into_iter().enumerate() {
        let now = found.iter().position(|hit| *hit == Some(at));
        match now.map(|index| &cited[index]) {
            _ if !was => {}
            None => {
                rejected.insert(old.cited.clone());
                if !retired.contains(&old) {
                    retired.push(old);
                }
            }
            // 有一点不同就记下：少引的那一截下次可能换个说法回来。
            Some(new) if *new != old.cited => {
                former.insert(old.cited.clone());
                if !retired.contains(&old) {
                    retired.push(old);
                }
            }
            Some(_) => {}
        }
    }
    Carried {
        rejected,
        former,
        moved,
        recognized,
        unsure,
        retired,
    }
}
