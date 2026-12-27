//! 谁是谁：现稿里的锚点、作者的批注和修订，各是原件里的哪一个。
//!
//! 批注和修订只认导入时的编号。锚点没有编号，长得一样的（两个公式）看它周围的字：自己那一段的，
//! 并进来的别的段的，哪一种来历对上的字最多。分不清的不猜，那一段不导出。
//!
//! 稿子里看不出来的认不出：“甲[公式一]”后面单独一段“[公式二]”，把公式一拆出去删掉、公式二并进来，
//! 和只删掉公式二留下的稿子一模一样，当作后一种。每段只有几个字、又接连拆、并、挪了三步以上的，
//! 也可能认错；段长一些的，字就够认了。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
};

use ai7_protocol::{
    ids::ParagraphId,
    ops::{
        manuscript::Part,
        marks::{MarkKind, MarkSource},
    },
};
use ai7_text::{TextRange, clusters, fingerprint};

use super::{Blocked, BlockedWhy, Failed, Imported, Mark, Origin, Request, Which, marks::signed};
use crate::import::{Manuscript, Suggestion};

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

/// 原件这一边，认锚点用的。
pub(super) struct Olds<'a> {
    pub known: &'a Anchors,
    /// 每个锚点里面写了什么、长什么样，见 [`Stream::looks`](super::check::Stream::looks)。
    pub looks: &'a [u128],
    /// 原件稿件每一段在哪个部件、写着什么。
    pub texts: Vec<(u8, &'a str)>,
    /// 哪几段上的作者的标记还在。
    pub marked: HashSet<usize>,
}

/// 现稿的一段，认锚点用的。
pub(super) struct Now<'a> {
    pub base: Option<usize>,
    pub part: u8,
    pub text: &'a str,
    /// 每个锚点在第几个 UTF-16 码元以前、叫什么。
    pub anchors: Vec<(u32, String)>,
    /// 这一段上的作者的标记，原来是哪几段的。
    pub brought: HashSet<usize>,
}

/// 一段里的一样东西：一个字，一个说得出是哪一个的锚点，一个叫这个名字的有好几个、说不出是哪一个的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Sign {
    Letter(char),
    Known(u32),
    Alike(u32),
}

/// 原件的一段，可能是现稿这一段的来处。
#[derive(Clone, Copy)]
struct Source {
    from: usize,
    to: usize,
    /// 就是这一段自己。别的段要并进来才算，先扣几分。
    own: bool,
    price: i32,
    /// 不从头起、不到尾就停的，剩下的字不知道哪里去了，两头各扣多少。
    torn: (i32, i32),
    /// 和自己这一段挨着：并进来的话，先后和原件里一样。
    near: bool,
    /// 它的字和自己这一段的照原件的先后连起来，还要扣多少。
    joint: i32,
}

/// 从别的段并来一截，扣这么多：对上的字要比自己那一段多出这么些，才算是并来的。
const NEAR: i32 = 2;
/// 中间还隔着没动的段，或者它的批注不在这里：更不像。先后倒过来的也扣这么多。
const FAR: i32 = 4;
const BACK: i32 = 3;
/// 差得不比这个多的，两段里的哪一个就算分不清。
const DOUBT: i32 = 1;
const NONE: i32 = i32::MIN / 4;
/// 自己这一段的够用时，远处的最多比这么几段。
const MANY: usize = 8;
/// 两边的长度乘起来超过这个数的不比。
const MOST: usize = 1 << 27;

fn worth(sign: Sign, own: bool) -> i32 {
    match sign {
        Sign::Letter(_) => 1,
        Sign::Known(_) => 4,
        Sign::Alike(_) => i32::from(own),
    }
}

/// 从头往后对：现稿里每个说不出是哪一个的锚点，是 `old` 里的第几样时，连同前面的最多对上几分。
///
/// 现稿的一段由几截拼成，每截出自一个来处，挨着的排在前面、照原件的先后。自己那一段的字随便怎么改，
/// 先后没乱的都算；别的段的要连着才多得分：不相干的两句话里总有几个一样的字。说不出是哪一个的，
/// 每个都要有着落。
fn forward(now: &[Sign], old: &[Sign], sources: &[Source]) -> Vec<Vec<i32>> {
    let alike = |at: usize| matches!(old[at], Sign::Alike(_));
    // 两头剩下的只有锚点、没有字，不扣。
    let (mut into, mut out_of) = (vec![0; old.len()], vec![0; old.len()]);
    for one in sources {
        let all = one.from..one.to;
        for at in all.clone().skip_while(|&at| alike(at)).skip(1) {
            into[at] = one.torn.0;
        }
        for at in all.rev().skip_while(|&at| alike(at)).skip(1) {
            out_of[at] = one.torn.1;
        }
    }
    let mut out = Vec::new();
    // 最后对上的是第几样：不管在哪里对上的，和刚刚对上的。
    let mut last = vec![NONE; old.len()];
    let mut run = last.clone();
    let mut fresh = last.clone();
    // 一截收了尾，手上有几分：还没开始的和远处的，挨着的。
    let (mut outside, mut beside) = (0, NONE);
    let mut most = vec![NONE; sources.len()];
    for &sign in now {
        // 排在前面的来处里收了尾的：别的段的，自己的。
        let (mut before, mut before_own) = (NONE, NONE);
        for (one, back) in sources.iter().zip(&mut most) {
            let enter = match (one.near, one.own) {
                (true, true) => outside.max(before).max(beside - BACK),
                (true, false) => {
                    let ahead = before.max(before_own - one.joint);
                    outside.max(ahead).max(beside - BACK)
                }
                _ => outside.max(beside),
            };
            // 还是这一段里的，不用再扣一遍。
            let enter = (enter - one.price).max(*back - BACK);
            let mut gap = NONE;
            for at in one.from..one.to {
                fresh[at] = NONE;
                if old[at] == sign {
                    let mut best = (enter - into[at]).max(gap - i32::from(!one.own));
                    for back in (one.from..at).rev() {
                        best = best.max(run[back]);
                        if !alike(back) {
                            break;
                        }
                    }
                    fresh[at] = (best + worth(sign, one.own)).max(NONE);
                }
                gap = gap.max(last[at]);
                match one.own {
                    true => before_own = before_own.max(last[at]),
                    false => before = before.max(last[at] - out_of[at] - one.joint),
                }
            }
        }
        if let Sign::Alike(_) = sign {
            out.push(fresh.clone());
            last.fill(NONE);
            (outside, beside) = (NONE, NONE);
            most.fill(NONE);
        }
        for (one, most) in sources.iter().zip(&mut most) {
            let left = if one.near { &mut beside } else { &mut outside };
            for at in one.from..one.to {
                last[at] = last[at].max(fresh[at]);
                *left = (*left).max(fresh[at] - out_of[at]);
                *most = (*most).max(fresh[at] - out_of[at]);
            }
        }
        std::mem::swap(&mut run, &mut fresh);
    }
    out
}

/// 现稿里每个说不出是哪一个的锚点，是 `old` 里的第几样时，整段最多对上几分。对不上的很小。
fn scores(now: &[Sign], old: &[Sign], sources: &[Source]) -> Vec<Vec<i32>> {
    let mut all = forward(now, old, sources);
    let turned = |all: &[Sign]| all.iter().rev().copied().collect::<Vec<_>>();
    let back = sources.iter().rev().map(|one| Source {
        from: old.len() - one.to,
        to: old.len() - one.from,
        torn: (one.torn.1, one.torn.0),
        ..*one
    });
    let back = forward(&turned(now), &turned(old), &back.collect::<Vec<_>>());
    for (row, other) in all.iter_mut().zip(back.iter().rev()) {
        for one in sources {
            for at in one.from..one.to {
                // 它自己和它那一截的扣分，两头各算了一遍。
                let twice = if one.own { -1 } else { one.price };
                row[at] = (row[at] + other[old.len() - 1 - at] + twice).max(NONE);
            }
        }
    }
    all
}

/// 认不出的锚点在现稿第几段，怎么回事。
pub(super) type Unknown = (usize, &'static str);
const MISSING: &str = "原件里没有这一个，或者已经用过了";
const UNCLEAR: &str = "原件里有几个长得一样的，分不清是哪一个";

/// 认到一半的样子。
struct Finding<'a> {
    olds: &'a Olds<'a>,
    now: &'a [Now<'a>],
    /// 叫这个名字的是哪几个。
    named: HashMap<&'a str, Vec<u32>>,
    /// 原件稿件第几段，现在是第几段。
    still: Vec<Option<usize>>,
    found: Vec<Vec<Option<u32>>>,
    taken: HashSet<u32>,
    /// 连着的三个字在原件稿件的哪几段里有。只记还有锚点没着落的段。
    threes: HashMap<[char; 3], Vec<usize>>,
}

fn threes(text: &str) -> HashSet<[char; 3]> {
    let letters: Vec<char> = text.chars().collect();
    letters
        .windows(3)
        .map(|one| [one[0], one[1], one[2]])
        .collect()
}

/// 现稿每一段的锚点各是全书第几个。
///
/// 名字全书只有一个的直接认。长得一样的，先看周围的字，再看它那一段的批注还在不在，最后看远近；
/// 几个里面随便哪个都一样的照先后。真分不清的不猜，说出在哪一段。
pub(super) fn anchors(olds: &Olds<'_>, now: &[Now<'_>]) -> Result<Vec<Vec<u32>>, Unknown> {
    let mut named: HashMap<&str, Vec<u32>> = HashMap::new();
    for (id, key) in (0..).zip(&olds.known.keys) {
        named.entry(key).or_default().push(id);
    }
    let mut still = vec![None; olds.texts.len()];
    for (at, one) in now.iter().enumerate() {
        if let Some(base) = one.base {
            still[base] = Some(at);
        }
    }
    let mut all = Finding {
        olds,
        now,
        named,
        still,
        found: now
            .iter()
            .map(|one| vec![None; one.anchors.len()])
            .collect(),
        taken: HashSet::new(),
        threes: HashMap::new(),
    };
    all.plain()?;
    if (0..now.len()).any(|at| all.pending(at).next().is_some()) {
        for (laid, (_, text)) in olds.texts.iter().enumerate() {
            if olds.known.of(laid).any(|id| all.free(id)) {
                for one in threes(text) {
                    all.threes.entry(one).or_default().push(laid);
                }
            }
        }
    }
    loop {
        let loose = all.loose();
        let open: Vec<usize> = (0..now.len())
            .filter(|&at| all.pending(at).next().is_some())
            .collect();
        let mut stuck = None;
        let mut picks = Vec::new();
        for &at in &open {
            let (mine, why) = all.look(at, &loose);
            stuck = stuck.or(why.map(|why| (at, why)));
            picks.extend(mine.into_iter().map(|(nth, id)| (at, nth, id)));
        }
        if picks.is_empty() {
            return match stuck {
                Some(stuck) => Err(stuck),
                None => Ok(all
                    .found
                    .into_iter()
                    .map(|one| one.into_iter().flatten().collect())
                    .collect()),
            };
        }
        // 认准了的先定下来，剩下的少几个可选的，再看一遍。
        for (at, nth, id) in picks {
            if all.free(id) {
                all.settle(at, nth, id);
            } else if !all.named[all.key(id)]
                .iter()
                .any(|&one| all.free(one) && olds.looks[one as usize] == olds.looks[id as usize])
            {
                // 两段都像是它的来处，哪一段都不能信。
                return Err((at, UNCLEAR));
            }
        }
    }
}

impl<'a> Finding<'a> {
    fn key(&self, id: u32) -> &'a str {
        &self.olds.known.keys[id as usize]
    }

    /// 图认得出是哪一张，可以又抄一份；公式这些分不清，一条注也不能有两个注号。
    fn copied(&self, id: u32) -> bool {
        self.key(id).starts_with("i:")
    }

    /// 还能用。
    fn free(&self, id: u32) -> bool {
        self.copied(id) || !self.taken.contains(&id)
    }

    fn settle(&mut self, at: usize, nth: usize, id: u32) {
        self.found[at][nth] = Some(id);
        self.taken.insert(id);
    }

    /// 现稿这一段里还没认出来的。
    fn pending(&self, at: usize) -> impl Iterator<Item = usize> + '_ {
        let all = self.found[at].iter().enumerate();
        all.filter(|one| one.1.is_none()).map(|one| one.0)
    }

    /// 不用比的：全书只有一个的；整段没有动过、也没有带来别处的批注的。
    fn plain(&mut self) -> Result<(), Unknown> {
        for (at, one) in self.now.iter().enumerate() {
            let same = one.base.filter(|&base| {
                let mine = self.olds.known.of(base);
                self.olds.texts[base].1 == one.text
                    && mine.len() == one.anchors.len()
                    && mine.zip(&one.anchors).all(|(id, two)| {
                        (self.olds.known.at[id as usize], self.key(id)) == (two.0, &*two.1)
                    })
                    && one.brought.iter().all(|&from| from == base)
            });
            if let Some(base) = same {
                for (nth, id) in self.olds.known.of(base).enumerate() {
                    self.settle(at, nth, id);
                }
            }
        }
        for (at, one) in self.now.iter().enumerate() {
            for (nth, (_, key)) in one.anchors.iter().enumerate() {
                if self.found[at][nth].is_some() {
                    continue;
                }
                match self.named.get(&**key).map(|all| &all[..]) {
                    Some(&[id]) if self.free(id) => self.settle(at, nth, id),
                    None | Some(&[_]) => return Err((at, MISSING)),
                    _ => {}
                }
            }
        }
        Ok(())
    }

    /// 看现稿的这一段：认准了的，第几个锚点是全书第几个；认不准的，为什么。
    fn look(
        &self,
        at: usize,
        loose: &HashSet<(&str, u8)>,
    ) -> (Vec<(usize, u32)>, Option<&'static str>) {
        let one = &self.now[at];
        // 每一种要认几个。
        let mut wanted: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for nth in self.pending(at) {
            wanted.entry(&one.anchors[nth].1).or_default().push(nth);
        }
        let own = |key: &str| -> Vec<u32> {
            let all = one.base.map_or(0..0, |base| self.olds.known.of(base));
            all.filter(|&id| self.key(id) == key && self.free(id))
                .collect()
        };
        // 哪一段都没有少，别处的也就没有来。
        let settled = |(key, all): (&&str, &Vec<usize>)| {
            own(key).len() == all.len() && !loose.contains(&(*key, one.part))
        };
        if wanted.iter().all(settled) {
            let pairs = wanted
                .iter()
                .flat_map(|(key, all)| all.iter().copied().zip(own(key)));
            return (pairs.collect(), None);
        }

        let group = |key: &str| Sign::Alike(self.named[key][0]);
        let now = one.anchors.iter().zip(&self.found[at]);
        let now = now.map(|(two, found)| (two.0, found.map_or(group(&two.1), Sign::Known)));
        let now = signs(one.text, now);
        let [before, after] = self.homes(at);
        let homes: Vec<usize> = before.into_iter().chain(after).collect();
        let near = self.near(&homes);
        let worded = |laid: usize| !self.olds.texts[laid].1.is_empty();
        // 一段没有了，它的批注还在，却不在这里：它的字是并到别处去的。
        let elsewhere =
            |laid: usize| self.still[laid].is_none() && self.olds.marked.contains(&laid);
        let enough = wanted.iter().all(|one| own(one.0).len() >= one.1.len());
        // 还有没着落的，都可能是来处。挨着的排在前面，照原件的先后。
        let open = |laid: usize| {
            let mut all = self.olds.known.of(laid);
            self.olds.texts[laid].0 == one.part
                && all.any(|id| self.free(id) && wanted.contains_key(self.key(id)))
        };
        let beside = near.iter().chain(&homes).copied();
        let beside: BTreeSet<usize> = beside.filter(|&laid| open(laid)).chain(one.base).collect();
        let away: Vec<usize> = match enough {
            // 自己这一段的够用，远处的要么批注在这里，要么有几个字是这里有、挨着的几段都没有的，
            // 才可能是它。
            true => {
                let here = beside.iter().map(|&laid| threes(self.olds.texts[laid].1));
                let here: HashSet<[char; 3]> = here.flatten().collect();
                let brought = one.brought.iter().filter(|laid| !beside.contains(laid));
                let mut count: BTreeMap<usize, usize> =
                    brought.map(|&laid| (laid, one.text.len())).collect();
                for new in threes(one.text).difference(&here) {
                    for &laid in self.threes.get(new).into_iter().flatten() {
                        *count.entry(laid).or_default() += 1;
                    }
                }
                let mut all: Vec<_> = count.into_iter().filter(|one| open(one.0)).collect();
                all.sort_by_key(|one| Reverse(one.1));
                all.into_iter().map(|one| one.0).take(MANY).collect()
            }
            false => {
                let all = wanted.keys().flat_map(|key| &self.named[*key]);
                let all = all.map(|&id| self.olds.known.laid[id as usize]);
                let all: BTreeSet<usize> = all.filter(|&laid| open(laid)).collect();
                all.difference(&beside).copied().collect()
            }
        };
        let (mut old, mut ids, mut sources) = (Vec::new(), Vec::new(), Vec::new());
        for (laid, near) in beside
            .into_iter()
            .map(|laid| (laid, true))
            .chain(away.into_iter().map(|laid| (laid, false)))
        {
            let mut anchors = self.olds.known.of(laid);
            let text = anchors.clone().map(|id| {
                let sign = match wanted.contains_key(self.key(id)) && self.free(id) {
                    true => group(self.key(id)),
                    false => Sign::Known(id),
                };
                (self.olds.known.at[id as usize], sign)
            });
            let text = signs(self.olds.texts[laid].1, text);
            let own = one.base == Some(laid);
            let price = match one.base {
                _ if own => 0,
                _ if one.brought.contains(&laid) => 0,
                _ if !near || elsewhere(laid) => FAR,
                // 新的一段，多半就是从挨着的拆出来的。
                None if homes.contains(&laid) => 0,
                _ => NEAR,
            };
            // 并起来留前一段的号，前一段没有字才留后一段的：前面有字的并进来，自己这一段就不在了。
            let ahead = one
                .base
                .is_some_and(|base| laid < base && (worded(laid) || !worded(base)));
            let from = old.len();
            ids.extend(text.iter().map(|sign| match sign {
                Sign::Letter(_) => None,
                _ => anchors.next(),
            }));
            old.extend(text);
            sources.push(Source {
                from,
                to: old.len(),
                own,
                price,
                // 拆出来的，剩下的就在前后那一段。
                torn: match own {
                    true => (0, 0),
                    false => (
                        i32::from(before != Some(laid)),
                        i32::from(after != Some(laid)),
                    ),
                },
                near,
                joint: if ahead { FAR } else { 0 },
            });
        }
        if now.len().saturating_mul(old.len()) > MOST {
            return (Vec::new(), Some(UNCLEAR));
        }

        let look = |id: u32| self.olds.looks[id as usize];
        let laid = |id: u32| self.olds.known.laid[id as usize];
        let mut picks: Vec<(usize, u32)> = Vec::new();
        let mut why = None;
        // 哪一个有几处都说是它，是哪几处。
        let mut claims: Option<(u32, Vec<usize>)> = None;
        for (nth, row) in self.pending(at).zip(scores(&now, &old, &sources)) {
            let sign = group(&one.anchors[nth].1);
            let all = row.into_iter().enumerate();
            let all = all.filter(|&(at, score)| old[at] == sign && score > NONE / 2);
            let mut all: Vec<(i32, u32)> = all
                .filter_map(|(at, score)| Some((score, ids[at]?)))
                .collect();
            all.sort_by_key(|one| (Reverse(one.0), one.1));
            let Some(&(most, best)) = all.first() else {
                why = why.or(Some(MISSING));
                continue;
            };
            let unclear = all.iter().any(|&(score, id)| {
                let doubt = if laid(id) == laid(best) { 0 } else { DOUBT };
                look(id) != look(best) && most - score <= doubt
            });
            if unclear {
                why = why.or(Some(UNCLEAR));
                continue;
            }
            // 随便哪个都一样的照先后。
            let used = |id: u32| picks.iter().any(|two| two.1 == id) && !self.copied(id);
            let mut same = all.iter().map(|two| two.1);
            match same.find(|&id| look(id) == look(best) && !used(id)) {
                Some(id) => picks.push((nth, id)),
                None => {
                    let first = || picks.iter().filter(|two| two.1 == best).map(|two| two.0);
                    let claims = claims.get_or_insert_with(|| (best, first().collect()));
                    if claims.0 == best {
                        claims.1.push(nth);
                    }
                }
            }
        }
        let Some((id, claims)) = claims else {
            return (picks, why);
        };
        // 各当一回它，看哪一处当它时整段对得上的最多。别的等这一个定了再看。
        let only = Sign::Alike(u32::MAX);
        let anchors: Vec<usize> = (0..now.len())
            .filter(|&at| !matches!(now[at], Sign::Letter(_)))
            .collect();
        let place = ids.iter().position(|two| *two == Some(id));
        let mut all: Vec<(i32, usize)> = Vec::new();
        for (&nth, place) in claims.iter().zip(place.iter().cycle()) {
            let (mut now, mut old) = (now.clone(), old.clone());
            (now[anchors[nth]], old[*place]) = (only, only);
            let row = self.pending(at).take_while(|&two| two < nth).count();
            all.push((scores(&now, &old, &sources)[row][*place], nth));
        }
        all.sort_by_key(|one| Reverse(one.0));
        match all[..] {
            [one, two, ..] if one.0 - two.0 > DOUBT => (vec![(one.1, id)], None),
            _ => (Vec::new(), Some(UNCLEAR)),
        }
    }

    /// 现稿的这一段自己是原件的哪一段。新的一段多半是从挨着的拆出来的，看前后两段。
    fn homes(&self, at: usize) -> [Option<usize>; 2] {
        let one = &self.now[at];
        if let Some(base) = one.base {
            return [Some(base), None];
        }
        let part = |two: &&Now<'_>| two.part == one.part;
        let before = self.now[..at]
            .iter()
            .rev()
            .take_while(part)
            .find_map(|two| two.base);
        let after = self.now[at..]
            .iter()
            .take_while(part)
            .find_map(|two| two.base);
        [before, after]
    }

    /// 离这几段最近的：没了的一路看过去，看到头一个还在的为止。
    fn near(&self, homes: &[usize]) -> HashSet<usize> {
        let texts = &self.olds.texts;
        let mut out = HashSet::new();
        for &home in homes {
            let same = |laid: &usize| texts[*laid].0 == texts[home].0;
            let mut walk = |all: &mut dyn Iterator<Item = usize>| {
                for laid in all.take_while(same) {
                    out.insert(laid);
                    if self.still[laid].is_some() {
                        break;
                    }
                }
            };
            walk(&mut (0..home).rev());
            walk(&mut (home + 1..texts.len()));
        }
        out
    }

    /// 哪些名字、在哪个部件里，有一段没有了，或者比原来少了。
    fn loose(&self) -> HashSet<(&'a str, u8)> {
        let mut count: HashMap<(&str, usize), i32> = HashMap::new();
        for (id, &laid) in (0..).zip(&self.olds.known.laid) {
            if !self.taken.contains(&id) {
                *count.entry((self.key(id), laid)).or_default() += 1;
            }
        }
        for (at, one) in self.now.iter().enumerate() {
            for (nth, base) in self.pending(at).filter_map(|nth| Some((nth, one.base?))) {
                if let Some(count) = count.get_mut(&(&*one.anchors[nth].1, base)) {
                    *count -= 1;
                }
            }
        }
        let count = count.into_iter().filter(|one| one.1 > 0);
        count
            .map(|((key, laid), _)| (key, self.olds.texts[laid].0))
            .collect()
    }
}

/// 一段排成一串：字，和插在第几个 UTF-16 码元以前的锚点。
fn signs(text: &str, anchors: impl Iterator<Item = (u32, Sign)>) -> Vec<Sign> {
    let mut anchors = anchors.peekable();
    let mut out = Vec::new();
    let mut at = 0;
    for letter in text.chars() {
        while let Some((_, sign)) = anchors.next_if(|one| one.0 <= at) {
            out.push(sign);
        }
        out.push(Sign::Letter(letter));
        at += letter.len_utf16() as u32;
    }
    out.extend(anchors.map(|one| one.1));
    out
}

/// 一条标记刚导入时是什么：种类、在哪里、谁写的、写了什么、带着哪几条回复。
struct Born<'a> {
    suggestion: bool,
    /// 段落的部分、第几段、第几截。
    place: (Part, u32, u32),
    range: (u32, u32),
    author: &'a str,
    words: &'a str,
    replies: Vec<(&'a str, &'a str)>,
}

impl Born<'_> {
    fn digest(&self) -> [u8; 16] {
        // 摘要存在书库里，这里的写法一个字都不能改，改了旧稿就导不出来。
        let kind = if self.suggestion {
            "suggestion"
        } else {
            "comment"
        };
        let part = match self.place.0 {
            Part::Body => "body",
            Part::Footnote => "footnote",
            Part::Endnote => "endnote",
        };
        let ((_, number, piece), (start, end)) = (self.place, self.range);
        let mut all = format!("1 {kind} {part} {number} {piece} {start} {end}");
        let replies = self.replies.iter().flat_map(|one| [signed(one.0), one.1]);
        for one in [signed(self.author), self.words].into_iter().chain(replies) {
            // 写上长度，挨着的两样不会串成一样的。
            all += &format!(" {}:{one}", one.len());
        }
        fingerprint(&all).to_be_bytes()
    }
}

impl Imported {
    /// `mark` 是刚导入、编辑还没动过的样子，`from` 是它所在那一段的来处。
    pub fn new(which: Which, mark: &Mark, from: &Origin) -> Self {
        let author = match &mark.source {
            MarkSource::Author { name } => name,
            _ => "",
        };
        let born = Born {
            suggestion: mark.kind == MarkKind::Suggestion,
            place: (from.part, from.number, from.piece),
            range: (mark.start, mark.end),
            author,
            words: words(mark),
            replies: mark
                .replies
                .iter()
                .map(|one| (&*one.author, &*one.body))
                .collect(),
        };
        Self {
            which,
            digest: born.digest(),
        }
    }
}

/// 建议换上的字，或者批注的话。
fn words(mark: &Mark) -> &str {
    let words = match mark.kind {
        MarkKind::Suggestion => &mark.replacement,
        _ => &mark.body,
    };
    words.as_deref().unwrap_or_default()
}

/// 作者的每一条标记是原件里的第几条建议或者批注，只认导入编号，对不上就不导。
/// 编辑改写过的，编号照样对得上，可已经不是原件里那一条了，给空的。
pub(super) fn originals(
    request: &Request<'_>,
    base: &Manuscript,
    index: &HashMap<ParagraphId, usize>,
) -> Result<Vec<Option<usize>>, Failed> {
    let mut taken = HashSet::new();
    let mut all = Vec::with_capacity(request.marks.len());
    for mark in request.marks {
        let refuse = |detail| {
            Err(Failed::Blocked(Blocked {
                why: BlockedWhy::Imported,
                paragraph: index.get(&mark.paragraph).map(|_| mark.paragraph),
                detail,
                mark: Some(mark.id),
            }))
        };
        let MarkSource::Author { name } = &mark.source else {
            if mark.imported.is_some() {
                return refuse("不是作者的标记却有导入编号");
            }
            all.push(None);
            continue;
        };
        let Some(imported) = mark.imported else {
            return refuse("作者的标记没有导入编号");
        };
        let born = |suggestion, paragraph: usize, range| {
            let laid = &base.paragraphs[paragraph];
            Born {
                suggestion,
                place: (laid.part, laid.place.number, laid.place.piece),
                range,
                author: "",
                words: "",
                replies: Vec::new(),
            }
        };
        let found = match imported.which {
            Which::Suggestion(at) => base.suggestions.get(at as usize).map(|one| {
                let born = Born {
                    author: &one.author,
                    words: &one.replacement,
                    ..born(true, one.paragraph, (one.start, one.end))
                };
                (at as usize, born)
            }),
            Which::Comment(at) => base.comments.get(at as usize).map(|one| {
                let replies = one.replies.iter();
                let born = Born {
                    author: &one.author,
                    words: &one.body,
                    replies: replies.map(|one| (&*one.author, &*one.body)).collect(),
                    ..born(false, one.paragraph, (one.start, one.end))
                };
                (at as usize, born)
            }),
        };
        let Some((at, born)) = found else {
            return refuse("导入编号超出了原件里的条数");
        };
        if !taken.insert(imported.which) {
            return refuse("两条标记用了同一个导入编号");
        }
        if signed(name) != signed(born.author) {
            return refuse("署名和导入编号指着的那一条不一样");
        }
        if imported.digest != born.digest() {
            return refuse("导入时的种类、位置或内容和导入编号指着的那一条不一样");
        }
        let kind = match born.suggestion {
            true => MarkKind::Suggestion,
            false => MarkKind::Comment,
        };
        all.push((mark.kind == kind && words(mark) == born.words).then_some(at));
    }
    Ok(all)
}

/// 作者只动了半个字的建议，确认导入时补成了整个字：同一个字里他动的另外几处也并在里面，
/// 编号记的是头一处。`mark` 要是原件第 `nth` 条建议这样补来的，给出它换掉哪里、换成什么。
pub(super) fn widened(base: &Manuscript, mark: &Mark, nth: usize) -> Option<(TextRange, String)> {
    let which = mark.imported.map(|one| one.which);
    if which != Some(Which::Suggestion(nth as u32)) {
        return None;
    }
    let first = &base.suggestions[nth];
    let text = &base.paragraphs[first.paragraph].text;
    let whole = |one: &Suggestion| {
        let mut range = TextRange::new(one.start, one.end);
        for letter in clusters(text) {
            let inside = |at: u32| letter.start < at && at < letter.end;
            if inside(one.start) {
                range.start = letter.start;
            }
            if inside(one.end) {
                range.end = letter.end;
            }
        }
        range
    };
    let mut range = whole(first);
    let mut words = String::new();
    let mut from = range.start;
    for (more, one) in base.suggestions[nth..].iter().enumerate() {
        let near = (one.paragraph, &one.author) == (first.paragraph, &first.author);
        if more > 0 && !(near && (from..range.end).contains(&one.start)) {
            break;
        }
        range.end = whole(one).end;
        words += TextRange::new(from, one.start).slice(text).ok()?;
        words += &one.replacement;
        from = one.end;
    }
    words += TextRange::new(from, range.end).slice(text).ok()?;
    (mark.replacement.as_deref() == Some(&*words)).then_some((range, words))
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::*;

    /// 原件的第几段，里面的字和框。框记着自己其实是第几个；小写字母是带着批注的字，
    /// `a` 是第 0 段的，`b` 是第 1 段的。
    type One = (Option<usize>, Vec<Result<char, u32>>);

    /// 一段段写出来：`[0]` 是第 0 个框，别的是字。
    fn written(all: &[(Option<usize>, &str)]) -> Vec<One> {
        let signs = |text: &str| {
            let mut out = Vec::new();
            for piece in text.split_inclusive(']') {
                let (letters, id) = match piece.strip_suffix(']') {
                    Some(piece) => piece.split_once('[').unwrap(),
                    None => (piece, ""),
                };
                out.extend(letters.chars().map(Ok));
                out.extend(id.parse().ok().map(Err));
            }
            out
        };
        all.iter().map(|one| (one.0, signs(one.1))).collect()
    }

    fn original(all: &[&str]) -> Vec<One> {
        let all: Vec<_> = all
            .iter()
            .enumerate()
            .map(|(at, text)| (Some(at), *text))
            .collect();
        written(&all)
    }

    fn shown(all: &[One]) -> Vec<String> {
        let sign = |one: &Result<char, u32>| one.map_or_else(|id| format!("[{id}]"), String::from);
        all.iter()
            .map(|one| format!("{:?} {}", one.0, one.1.iter().map(sign).collect::<String>()))
            .collect()
    }

    /// 认的时候看得见的：字、第几个字以前有框、有哪几段的批注。
    fn seen(one: &One) -> (String, Vec<(u32, String)>, HashSet<usize>) {
        let (mut text, mut boxes, mut notes) = (String::new(), Vec::new(), HashSet::new());
        for sign in &one.1 {
            match sign {
                Ok(letter @ 'a'..='z') => {
                    text.push('注');
                    notes.insert((*letter as u8 - b'a') as usize);
                }
                Ok(letter) => text.push(*letter),
                Err(_) => boxes.push((text.chars().count() as u32, "o:textbox".to_string())),
            }
        }
        (text, boxes, notes)
    }

    /// 认出来各是第几个。`looks` 是每个框的长相。
    fn found(old: &[One], now: &[One], looks: impl Fn(u32) -> u128) -> Result<Vec<u32>, Unknown> {
        let old: Vec<_> = old.iter().map(seen).collect();
        let now: Vec<_> = now.iter().map(|one| (one.0, seen(one))).collect();
        let mut known = Anchors {
            first: vec![0],
            ..Default::default()
        };
        for (laid, one) in old.iter().enumerate() {
            for (at, key) in &one.1 {
                known.keys.push(key.clone());
                known.laid.push(laid);
                known.at.push(*at);
            }
            known.first.push(known.keys.len() as u32);
        }
        let looks: Vec<u128> = (0..known.keys.len() as u32).map(looks).collect();
        let olds = Olds {
            known: &known,
            looks: &looks,
            texts: old.iter().map(|one| (0, &*one.0)).collect(),
            marked: now.iter().flat_map(|one| one.1.2.clone()).collect(),
        };
        let now: Vec<Now<'_>> = now
            .iter()
            .map(|(base, (text, boxes, notes))| Now {
                base: *base,
                part: 0,
                text,
                anchors: boxes.clone(),
                brought: notes.clone(),
            })
            .collect();
        anchors(&olds, &now).map(|all| all.concat())
    }

    /// 每个框都不一样，认出来各是第几个。
    fn told(old: &[One], now: &[One]) -> Result<Vec<u32>, Unknown> {
        found(old, now, u128::from)
    }

    fn truth(now: &[One]) -> Vec<u32> {
        let signs = now.iter().flat_map(|one| &one.1);
        signs.filter_map(|one| one.err()).collect()
    }

    /// 编辑器做得出的改法各做一步：删一段，并一段，拆一段，加一个字，删一个字，挪一段。
    fn steps(now: &[One]) -> Vec<Vec<One>> {
        let mut out = Vec::new();
        let blank = |signs: &[Result<char, u32>]| signs.iter().all(|one| one.is_err());
        for at in 0..now.len() {
            let mut put = |with: Vec<One>, count: usize| {
                let mut all = now.to_vec();
                all.splice(at..at + count, with);
                out.push(all);
            };
            let (base, signs) = &now[at];
            put(Vec::new(), 1);
            if let Some((other, rear)) = now.get(at + 1) {
                let kept = match blank(signs) && !blank(rear) {
                    true => other,
                    false => base,
                };
                put(vec![(*kept, [&signs[..], rear].concat())], 2);
            }
            for place in 0..=signs.len() {
                let (head, tail) = signs.split_at(place);
                if place > 0 && place < signs.len() {
                    let (one, two) = match blank(head) && !blank(tail) {
                        true => (None, *base),
                        false => (*base, None),
                    };
                    put(vec![(one, head.to_vec()), (two, tail.to_vec())], 1);
                }
                put(vec![(*base, [head, &[Ok('添')], tail].concat())], 1);
                if let [Ok(_), rest @ ..] = tail {
                    put(vec![(*base, [head, rest].concat())], 1);
                }
            }
            for to in (0..now.len()).filter(|&to| to != at) {
                let mut all = now.to_vec();
                let one = all.remove(at);
                all.insert(to, one);
                out.push(all);
            }
        }
        out
    }

    #[test]
    fn a_formula_that_stayed_is_not_taken_for_the_one_that_left() {
        let known = Anchors {
            keys: vec!["o:math".into(); 2],
            laid: vec![0, 1],
            at: vec![1, 1],
            first: vec![0, 1, 2],
        };
        let olds = Olds {
            known: &known,
            looks: &[1, 2],
            texts: vec![(0, "甲"), (0, "乙")],
            marked: HashSet::new(),
        };
        let now = Now {
            base: Some(1),
            part: 0,
            text: "乙乙",
            anchors: vec![(1, "o:math".into())],
            brought: HashSet::new(),
        };
        assert_eq!(anchors(&olds, &[now]), Ok(vec![vec![1]]));
    }

    /// 看上去一样的稿子：最少几步做得出来，各是哪几个框，其中一种怎么写。
    type Reached = (usize, BTreeSet<Vec<u32>>, Vec<One>);

    /// 两步以内，原稿怎么改都不许认错；分不清而拦下的，只有写明的这么几种。全书每段最多一个字的
    /// 不在里面：`a[0]`、`b[1]`、`[2]`，把 `[2]` 挪到 `b` 前面并起来，会把两个框认反。
    #[test]
    fn whatever_two_steps_do_nothing_is_taken_for_another() {
        let docs: [(&[&str], usize); 8] = [
            (&["甲段的字", "[0]乙段的话", "丙段[1]的句", "丁段收尾"], 0),
            (&["甲段的字", "[0]b乙段的话", "丙段[1]c的句", "丁段收尾"], 0),
            (&["天地[0]玄黄", "宇宙[1]洪荒", "日月[2]盈昃"], 0),
            (&["甲[0]乙[1]丙", "丁[2]戊", "己"], 1),
            // 几个字的短段，还有只有一个公式的段：字不够认，拦下的多一些。
            (&["甲a[0]", "乙b[1]", "丙"], 2),
            (&["设[0]为", "[1]", "[2]", "得证"], 14),
            (&["解：[0]", "解：[1]", "解：[2]"], 14),
            (&["解：[0]", "解b[1]", "解：[2]"], 9),
        ];
        for (doc, most) in docs {
            let old = original(doc);
            let mut refused = 0;
            let mut all: HashMap<_, Reached> = HashMap::new();
            let mut done = HashSet::from([old.clone()]);
            let mut edge = vec![old.clone()];
            for depth in 0..=2 {
                for now in std::mem::take(&mut edge) {
                    let looks = now.iter().map(|one| {
                        let signs = one.1.iter().map(|one| one.map_err(|_| ()));
                        (one.0, signs.collect::<Vec<_>>())
                    });
                    let one = all
                        .entry(looks.collect::<Vec<_>>())
                        .or_insert_with(|| (depth, BTreeSet::new(), now.clone()));
                    if one.0 == depth {
                        one.1.insert(truth(&now));
                    }
                    edge.extend(steps(&now).into_iter().filter(|_| depth < 2));
                }
                edge.retain(|one| done.insert(one.clone()));
            }
            for (depth, truths, now) in all.values() {
                match told(&old, now) {
                    // 两种来历一样近，说哪一个都是猜。
                    Ok(ids) => assert!(
                        truths.len() == 1 && truths.contains(&ids),
                        "{depth} 步 {:?} 认成了 {ids:?}",
                        shown(now)
                    ),
                    Err(_) => {
                        assert!(*depth == 2, "一步就拦下了 {:?}", shown(now));
                        refused += 1;
                    }
                }
            }
            assert!(refused <= most, "{doc:?} 拦下了 {refused} 种");
        }
    }

    /// 从 `[0]` 和 `[1]` 两段里各看得出一半：哪一个都不选，说出在哪一段。
    #[test]
    fn two_that_cannot_be_told_apart_are_not_guessed() {
        let old = original(&["甲乙", "[0]", "[1]", "丙丁"]);
        let now = written(&[(Some(0), "甲乙[1]"), (Some(3), "丙丁")]);
        assert_eq!(told(&old, &now), Err((0, UNCLEAR)));
        // 两个一模一样，用哪个都对。
        assert_eq!(found(&old, &now, |_| 7), Ok(vec![0]));
        // 没有那么多个。
        let now = written(&[(Some(0), "甲乙[0][1][1]"), (Some(3), "丙丁")]);
        assert!(told(&old, &now).is_err());
    }

    /// 满书的公式，隔几段动一处：各改各的，一处都不拦，一处都不错。
    #[test]
    fn edits_in_different_places_do_not_disturb_each_other() {
        let mut seed = 7_u64;
        let mut next = |below: usize| {
            seed = seed
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) as usize % below
        };
        let styles: Vec<One> = original(&[
            "解：[0]",
            "[0]",
            "由此得[0]，所以",
            "甲乙丙丁戊己",
            "设[0]为正数，则[0]也是",
            "即[0]",
            "得证",
            "[0]，[0]",
        ]);
        for gap in [2, 3, 4] {
            for _ in 0..200 {
                let mut ids = 0..;
                let old: Vec<One> = (0..48)
                    .map(|at| {
                        let signs = styles[next(styles.len())].1.iter();
                        let signs = signs.map(|one| one.map_err(|_| ids.next().unwrap()));
                        (Some(at), signs.collect())
                    })
                    .collect();
                let mut now = Vec::new();
                for piece in old.chunks(gap) {
                    // 每一截的最后一段不动。
                    let (last, head) = piece.split_last().unwrap();
                    let mut all = steps(head);
                    all.push(head.to_vec());
                    now.extend(all.swap_remove(next(all.len())));
                    now.push(last.clone());
                }
                assert_eq!(told(&old, &now), Ok(truth(&now)), "{:?}", shown(&now));
            }
        }
    }

    /// 长得一样的公式上千个，每一段都改过，又删了一段：照段数花时间。
    #[test]
    fn a_book_full_of_formulas_costs_no_more_than_its_length() {
        let old: Vec<String> = (0..2000)
            .map(|at| format!("第{at}个式子写作[{at}]，后面再说几句别的话，凑够一段的长短。"))
            .collect();
        let old = original(&old.iter().map(|one| &**one).collect::<Vec<_>>());
        let mut now = old.clone();
        for one in &mut now {
            one.1.insert(0, Ok('添'));
        }
        now.remove(1000);
        let start = Instant::now();
        assert_eq!(told(&old, &now), Ok(truth(&now)));
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "{:?}",
            start.elapsed()
        );
    }
}
