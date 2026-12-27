//! 谁是谁：现稿里的锚点、作者的批注和修订，各是原件里的哪一个。
//!
//! 批注和修订只认导入时的编号。锚点没有编号，长得一样的（两个公式）看它周围的字：自己那一段的，
//! 并进来的别的段的，哪一种来历对上的字最多。差不多的不猜，那一段不导出。
//!
//! 看的是稿子现在的样子，不是编辑做过哪几步，所以有认不出的，段再长也一样：公式单独成段，旁边没有字
//! 可认，两种改法会留下一模一样的稿子，这时当作改得少的那一种。比如“甲[公式一]”后面单独一段“[公式二]”，
//! 把公式一拆出去删掉、公式二并进来，和只删掉公式二留下的一样，当作后一种。只有几个字的段接连改了几步，
//! 也会这样。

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

use super::{
    Blocked, BlockedWhy, Failed, Imported, Mark, Origin, Request, Which, marks::signed,
    plan::in_order,
};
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

    /// 去掉这几个，剩下的照原来的先后重排；连同剩下的各是原来的第几个。
    pub(super) fn without(&self, gone: &BTreeSet<u32>) -> (Self, Vec<u32>) {
        let all = 0..self.keys.len() as u32;
        let ids: Vec<u32> = all.filter(|id| !gone.contains(id)).collect();
        let left = Self {
            keys: ids
                .iter()
                .map(|&id| self.keys[id as usize].clone())
                .collect(),
            laid: ids.iter().map(|&id| self.laid[id as usize]).collect(),
            at: ids.iter().map(|&id| self.at[id as usize]).collect(),
            first: self
                .first
                .iter()
                .map(|&id| ids.partition_point(|&one| one < id) as u32)
                .collect(),
        };
        (left, ids)
    }
}

/// 原件这一边，认锚点用的。
pub(super) struct Olds<'a> {
    /// 只有稿件里看得见的。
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
    /// 原件里有一个字，可这样来的不会带着它。
    Never,
}

/// 来处和自己这一段的先后。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    /// 并在自己前面。并起来留前一段的号，前一段没有字才留后一段的：在前面的只会是没有字的段。
    Ahead,
    /// 就是这一段自己。
    Own,
    /// 并在自己后面。不知道自己是哪一段的，各段都算在这里。
    Behind,
}

/// 原件的一段，可能是现稿这一段的来处。
#[derive(Clone, Copy)]
struct Source {
    from: usize,
    to: usize,
    role: Role,
    /// 别的段要并进来才算，先扣几分。
    price: i32,
    /// 不从头起、不到尾就停的，剩下的字不知道哪里去了，两头各扣这么多。
    torn: (i32, i32),
    /// 挨着的，几段一起并进来的话，先后和原件里一样。
    near: bool,
}

/// 从别的段并来一截，扣这么多：对上的字要比自己那一段多出这么些，才算是并来的。
const NEAR: i32 = 2;
/// 中间还隔着没动的段，或者它的批注不在这里：更不像。
const FAR: i32 = 4;
/// 先后倒过来了。
const BACK: i32 = 2;
/// 接上了别的段的字，后面又是自己的：要把自己拆开，别的段挪到中间，再两头并起来。
const APART: i32 = 4;
/// 差得不比这个多的，两段里的哪一个就算分不清。
const DOUBT: i32 = 1;
const NONE: i32 = i32::MIN / 4;
/// 自己这一段的够用时，远处的最多比这么几段。
const MANY: usize = 8;
/// 不比这个长的，算没几个字。
const SHORT: usize = 8;
/// 两边的长度乘起来超过这个数的不比。
const MOST: usize = 1 << 27;

fn worth(sign: Sign, own: bool) -> i32 {
    match sign {
        Sign::Letter(_) => 1,
        Sign::Known(_) => 4,
        Sign::Alike(_) => i32::from(own),
        Sign::Never => 0,
    }
}

/// 对到这里最多有几分。自己那一段的字用过没有，分开记：没用过的，后面从哪里接都行；用过的，
/// 记着用到第几样为止，后面只能接着往后对，一个字不能当两回用。
#[derive(Clone, Copy)]
struct Way {
    /// 自己那一段还没用过。
    whole: i32,
    /// 用过了，和用到哪里。
    part: i32,
    used: usize,
}

impl Way {
    const NO: Self = Self {
        whole: NONE,
        part: NONE,
        used: 0,
    };
    const START: Self = Self {
        whole: 0,
        ..Self::NO
    };

    fn or(self, other: Self) -> Self {
        let rank = |one: Self| (one.part, Reverse(one.used));
        let best = if rank(other) > rank(self) {
            other
        } else {
            self
        };
        Self {
            whole: self.whole.max(other.whole),
            ..best
        }
    }

    fn less(self, cost: i32) -> Self {
        Self {
            whole: (self.whole - cost).max(NONE),
            part: (self.part - cost).max(NONE),
            ..self
        }
    }

    /// 接下来对自己那一段的第 `at` 样。
    fn own(self, at: usize) -> Self {
        let part = if self.used <= at { self.part } else { NONE };
        Self {
            whole: NONE,
            part: self.whole.max(part),
            used: at + 1,
        }
    }
}

/// 从头往后对：现稿里每个说不出是哪一个的锚点，是 `old` 里的第几样时，连同前面的最多对上几分。
/// `turned` 是两边都倒过来，从尾往前对。
///
/// 现稿的一段由几截拼成，每截出自一个来处，挨着的排在前面、照原件的先后。自己那一段的字随便怎么改，
/// 先后没乱的都算；别的段的要连着才多得分：不相干的两句话里总有几个一样的字。说不出是哪一个的，
/// 每个都要有着落。
fn forward(now: &[Sign], old: &[Sign], sources: &[Source], turned: bool) -> Vec<Vec<Way>> {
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
    // 最后对上的是第几样：刚刚对上的，和更早对上的。隔着没有着落的字，算另外加的，扣一分。
    let mut run = vec![Way::NO; old.len()];
    let mut past = run.clone();
    let mut fresh = run.clone();
    // 还一截都没有。
    let mut start = Way::START;
    for &sign in now {
        // 一截收了尾：自己的，并在前面的，并在后面的；后两种分远处的和挨着的。
        let mut own = Way::NO;
        let mut ends = [[Way::NO; 2]; 2];
        for one in sources {
            let end = match one.role {
                Role::Own => &mut own,
                role => &mut ends[usize::from(role == Role::Behind)][usize::from(one.near)],
            };
            for at in one.from..one.to {
                *end = end.or(run[at].or(past[at]).less(out_of[at]));
            }
        }
        // 排在前面、挨着的来处里收了尾的。
        let mut before = [Way::NO; 2];
        for one in sources {
            let side = usize::from(one.role == Role::Behind);
            let mine = one.role == Role::Own;
            // 从哪里接过来。前面的后面只能是自己，后面的再接上自己要拆开；倒着对就反过来。
            let enter = if mine {
                let [ahead, behind] = ends.map(|[far, near]| far.or(near));
                match turned {
                    true => start.or(behind),
                    false => start.or(ahead).or(behind.less(APART)),
                }
            } else {
                let [far, near] = ends[side];
                let near = match one.near {
                    true => near.less(BACK).or(before[side]),
                    false => near,
                };
                let enter = far.or(near);
                match (one.role, turned) {
                    (Role::Ahead, false) => enter.or(start),
                    (Role::Ahead, true) => enter.or(own),
                    (_, false) => enter.or(start).or(own),
                    (_, true) => enter.or(start).or(own.less(APART)),
                }
            };
            let enter = enter.less(one.price);
            let mut gap = Way::NO;
            for at in one.from..one.to {
                fresh[at] = Way::NO;
                if old[at] == sign {
                    // 用过的字先剔掉，再比哪一种办法好。
                    let take = |way: Way| if mine { way.own(at) } else { way };
                    let mut best = take(enter.less(into[at])).or(take(gap));
                    for back in (one.from..at).rev() {
                        best = best.or(take(run[back]));
                        if !alike(back) {
                            break;
                        }
                    }
                    fresh[at] = best.less(-worth(sign, mine));
                }
                gap = gap.or(run[at].less(1)).or(past[at]);
                if one.near {
                    before[side] = before[side].or(run[at].or(past[at]).less(out_of[at]));
                }
            }
        }
        if let Sign::Alike(_) = sign {
            out.push(fresh.clone());
            past.fill(Way::NO);
            start = Way::NO;
        } else {
            for (past, run) in past.iter_mut().zip(&run) {
                *past = past.or(run.less(1));
            }
            start = Way {
                whole: start.whole.min(-1),
                ..start
            };
        }
        std::mem::swap(&mut run, &mut fresh);
    }
    out
}

/// 现稿里每个说不出是哪一个的锚点，是 `old` 里的第几样时，整段最多对上几分：至少有这么多，
/// 至多有这么多。对不上的很小。
fn scores(now: &[Sign], old: &[Sign], sources: &[Source]) -> Vec<Vec<(i32, i32)>> {
    let turn = |all: &[Sign]| all.iter().rev().copied().collect::<Vec<_>>();
    let back = sources.iter().rev().map(|one| Source {
        from: old.len() - one.to,
        to: old.len() - one.from,
        torn: (one.torn.1, one.torn.0),
        ..*one
    });
    let back = forward(&turn(now), &turn(old), &back.collect::<Vec<_>>(), true);
    let all = forward(now, old, sources, false);
    let both = all.iter().zip(back.iter().rev()).map(|(row, other)| {
        let mut out = vec![(NONE, NONE); old.len()];
        for one in sources {
            for at in one.from..one.to {
                let (front, rear) = (row[at], other[old.len() - 1 - at]);
                // 它自己和它那一截的扣分，两头各算了一遍。
                out[at] = if one.role == Role::Own {
                    let all = (front.part + rear.part - 1).max(NONE);
                    (all, all)
                } else {
                    let sure =
                        (front.whole + rear.whole.max(rear.part)).max(front.part + rear.whole);
                    // 前后两半都用了自己那一段的，用重了的只能算一回。
                    let from = (old.len() - rear.used).min(front.used);
                    let twice = old[from..front.used].iter();
                    let twice: i32 = twice.map(|&sign| worth(sign, true)).sum();
                    let most = front.part + rear.part;
                    let all = [sure.max(most - twice), sure.max(most)];
                    let [least, most] = all.map(|all| (all + one.price).max(NONE));
                    (least, most)
                };
            }
        }
        out
    });
    both.collect()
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
    /// 原件稿件的哪几段还在，先后也没有乱。别的不是没了就是挪过。
    steady: HashSet<usize>,
    /// 哪几段没了，或者字不是原来的了：少了的字可能并到了别处。
    shed: HashSet<usize>,
    found: Vec<Vec<Option<u32>>>,
    taken: HashSet<u32>,
    /// 连着的三个字在原件稿件的哪几段里有。只记可能是来处的段：还有锚点没着落的，字少了的。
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
    let mut shed: HashSet<usize> = (0..olds.texts.len()).collect();
    for (at, one) in now.iter().enumerate() {
        if let Some(base) = one.base {
            still[base] = Some(at);
            if olds.texts[base].1 == one.text {
                shed.remove(&base);
            }
        }
    }
    let left: Vec<(usize, u64)> = now.iter().filter_map(|one| Some((one.base?, 1))).collect();
    let steady = in_order(&left);
    let steady = steady.into_iter().map(|nth| left[nth].0).collect();
    let mut all = Finding {
        olds,
        now,
        named,
        still,
        steady,
        shed,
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
            if all.shed.contains(&laid) || olds.known.of(laid).any(|id| all.free(id)) {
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
        let looks: Vec<(usize, Look)> = open
            .into_iter()
            .map(|at| (at, all.look(at, &loose, &HashSet::new())))
            .collect();
        let mut stuck = looks.iter().find_map(|(at, one)| Some((*at, one.why?)));
        // 认准了的先定下来，剩下的少几个可选的，再看一遍。
        let mut settled = false;
        for (at, claims) in all.agreed(&looks, &loose) {
            let Some(claims) = claims else {
                stuck = stuck.or(Some((at, UNCLEAR)));
                continue;
            };
            for (nth, id) in claims {
                if all.free(id) {
                    all.settle(at, nth, id);
                    settled = true;
                }
            }
        }
        if !settled {
            return match stuck {
                Some(stuck) => Err(stuck),
                None => Ok(all
                    .found
                    .into_iter()
                    .map(|one| one.into_iter().flatten().collect())
                    .collect()),
            };
        }
    }
}

/// 认准了的：第几个锚点是全书第几个。
type Claims = Vec<(usize, u32)>;

/// 看过现稿的一段：它的锚点像是谁。
#[derive(Default)]
struct Look {
    claims: Claims,
    /// 对得上的最多的，都有哪几个；分不清的也在里面。
    tops: HashSet<u32>,
    /// 整段对上几分。不用比的不记，别的段也就不会来争。
    total: Option<i32>,
    /// 有认不准的，为什么。
    why: Option<&'static str>,
}

/// 现稿的一段和它可能的来处，各排成一串。
struct Field {
    now: Vec<Sign>,
    old: Vec<Sign>,
    /// `old` 的每一样是全书第几个锚点。
    ids: Vec<Option<u32>>,
    sources: Vec<Source>,
}

impl<'a> Finding<'a> {
    fn key(&self, id: u32) -> &'a str {
        &self.olds.known.keys[id as usize]
    }

    /// 叫这个名字、说不出是哪一个的。
    fn group(&self, key: &str) -> Sign {
        Sign::Alike(self.named[key][0])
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

    /// 各段认准了的，凑在一起行不行。一样东西几段都像是它的来处，要看给了哪一段，几段加起来
    /// 对上的最多；差不多的，哪一段都不能信，给空的。
    fn agreed(
        &self,
        looks: &[(usize, Look)],
        loose: &HashSet<(&str, u8)>,
    ) -> Vec<(usize, Option<Claims>)> {
        let mut wanted: HashMap<u32, Vec<usize>> = HashMap::new();
        for (nth, (_, one)) in looks.iter().enumerate() {
            for &id in &one.tops {
                wanted.entry(id).or_default().push(nth);
            }
        }
        // 有一模一样的可以替，就不用争。
        let spare = |id: u32| {
            let look = |id: u32| self.olds.looks[id as usize];
            let mut same = self.named[self.key(id)].iter().filter(|&&one| one != id);
            self.copied(id) || same.any(|&one| self.free(one) && look(one) == look(id))
        };
        let total =
            |at: usize, barred: &HashSet<u32>| self.look(at, loose, barred).total.unwrap_or(NONE);
        let mut out = Vec::new();
        for (nth, (at, one)) in looks.iter().enumerate() {
            if one.claims.is_empty() {
                continue;
            }
            let ids = one.claims.iter().map(|two| two.1);
            let mine: HashSet<u32> = ids.filter(|&id| !spare(id)).collect();
            let rivals = mine
                .iter()
                .flat_map(|id| wanted.get(id).into_iter().flatten());
            let rivals: BTreeSet<usize> = rivals.copied().filter(|&two| two != nth).collect();
            let mut claims = Some(one.claims.clone());
            for (other, two) in rivals.into_iter().map(|two| &looks[two]) {
                let (Some(here), Some(there)) = (one.total, two.total) else {
                    continue;
                };
                let kept = here + total(*other, &mine);
                // 先给别的那一段，这一段用剩下的。
                let both = mine.iter().filter(|id| two.tops.contains(id));
                let given = both.map(|&id| {
                    let taken = two.claims.iter().map(|one| one.1);
                    let taken = taken.filter(|&id| !spare(id)).chain([id]).collect();
                    (there + total(*at, &taken), id, taken)
                });
                let Some((given, _, taken)) = given.max_by_key(|one| (one.0, one.1)) else {
                    continue;
                };
                if given - kept > DOUBT {
                    claims = Some(self.look(*at, loose, &taken).claims);
                    break;
                }
                if kept - given <= DOUBT {
                    claims = None;
                    break;
                }
            }
            out.push((*at, claims));
        }
        out
    }

    /// 自己这一段的，叫这个名字、还能用的。`barred` 里的当作已经用过了。
    fn own(&self, at: usize, key: &str, barred: &HashSet<u32>) -> Vec<u32> {
        let all = self.now[at]
            .base
            .map_or(0..0, |base| self.olds.known.of(base));
        let free = |id: u32| self.free(id) && !barred.contains(&id);
        all.filter(|&id| self.key(id) == key && free(id)).collect()
    }

    /// 看现稿的这一段。`barred` 里的当作已经用过了。
    fn look(&self, at: usize, loose: &HashSet<(&str, u8)>, barred: &HashSet<u32>) -> Look {
        let one = &self.now[at];
        // 每一种要认几个。
        let mut wanted: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for nth in self.pending(at) {
            wanted.entry(&one.anchors[nth].1).or_default().push(nth);
        }
        // 只有一个，哪一段又都没有少，别处的也就没有来。
        let settled = |(&key, all): (&&str, &Vec<usize>)| {
            let sure = all.len() == 1 && !loose.contains(&(key, one.part));
            match self.own(at, key, barred)[..] {
                [id] if sure => Some((all[0], id)),
                _ => None,
            }
        };
        if let Some(claims) = wanted.iter().map(settled).collect() {
            return Look {
                claims,
                ..Look::default()
            };
        }
        let Some(field) = self.field(at, &wanted, barred) else {
            return Look {
                why: Some(UNCLEAR),
                ..Look::default()
            };
        };
        self.judge(at, field)
    }

    /// 现稿的这一段可能是哪几段来的，排成两串来比。太长的不比。
    fn field(
        &self,
        at: usize,
        wanted: &BTreeMap<&str, Vec<usize>>,
        barred: &HashSet<u32>,
    ) -> Option<Field> {
        let one = &self.now[at];
        let free = |id: u32| self.free(id) && !barred.contains(&id);
        let now = one.anchors.iter().zip(&self.found[at]);
        let now = now.map(|(two, found)| (two.0, found.map_or(self.group(&two.1), Sign::Known)));
        let now = signs(one.text, now);
        // 新的一段多半是从挨着的拆出来的。
        let [before, after] = match one.base {
            Some(_) => [None, None],
            None => self.beside(at, |_| true),
        };
        let near = self.near(at);
        let worded = |laid: usize| !self.olds.texts[laid].1.is_empty();
        // 一段没有了，它的批注还在，却不在这里：它的字是并到别处去的。
        let elsewhere =
            |laid: usize| self.still[laid].is_none() && self.olds.marked.contains(&laid);
        let enough =
            |(key, all): (&&str, &Vec<usize>)| self.own(at, key, barred).len() >= all.len();
        // 还有没着落的，都可能是来处。锚点不在这里、字可能在这里的也算：认得出哪些字是它的，
        // 才说得清挨着那些字的锚点是谁的。
        let open = |laid: usize| {
            let mut all = self.olds.known.of(laid);
            self.olds.texts[laid].0 == one.part
                && all.any(|id| free(id) && wanted.contains_key(self.key(id)))
        };
        let words = |laid: usize| {
            self.olds.texts[laid].0 == one.part && worded(laid) && self.shed.contains(&laid)
        };
        let beside: BTreeSet<usize> = near
            .keys()
            .copied()
            .filter(|&laid| open(laid) || words(laid))
            .chain(one.base)
            .collect();
        // 远处的，要么批注在这里，要么有几个字是这里有、挨着的几段都没有的，才可能是它。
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
        let mut away: Vec<_> = count
            .into_iter()
            .filter(|two| open(two.0) || words(two.0))
            .collect();
        away.sort_by_key(|one| Reverse(one.1));
        let mut away: BTreeSet<usize> = away.into_iter().map(|one| one.0).take(MANY).collect();
        let alike: HashSet<usize> = beside.iter().chain(&away).copied().collect();
        if !wanted.iter().all(enough) {
            // 自己这一段的不够，哪一段都可能是。
            let all = wanted.keys().flat_map(|key| &self.named[*key]);
            let all = all.map(|&id| self.olds.known.laid[id as usize]);
            away.extend(all.filter(|&laid| open(laid) && !beside.contains(&laid)));
        }
        // 排成自己前面的、自己、自己后面的。没有字的一截两边都可能。
        let mut ways: Vec<(Role, usize, i32, bool)> = Vec::new();
        for role in [Role::Ahead, Role::Own, Role::Behind] {
            if role == Role::Own {
                ways.extend(one.base.map(|base| (role, base, 0, false)));
                continue;
            }
            let from = ways.len();
            for &laid in beside.iter().chain(&away) {
                let ahead = one.base.is_some() && !one.text.is_empty() && open(laid);
                if role == Role::Ahead && !ahead || one.base == Some(laid) && !open(laid) {
                    continue;
                }
                // 原来在自己后面的，现在在前面：挪过了，和别的几段的先后也就说不准了。
                let side = near.get(&laid);
                let turned = side.is_some_and(|side| side.is_some_and(|side| side != role));
                let price = match (one.base, side) {
                    // 自己的一截，拆下来挪到了另一头。
                    (Some(base), _) if base == laid => FAR + NEAR,
                    _ if one.brought.contains(&laid) => 0,
                    (_, None) => FAR,
                    _ if elsewhere(laid) => FAR,
                    _ if [before, after].contains(&Some(laid)) => 0,
                    _ if turned => NEAR + BACK,
                    _ => NEAR,
                };
                let extra = match one.base {
                    // 自己原来没有字的，得先加上字，别的才并得到前面来。
                    Some(base) => role == Role::Ahead && !worded(base),
                    // 本来就没有字的一段，挪到哪里都还是它，不会是新的一段。
                    None => one.text.is_empty() && !worded(laid),
                };
                let price = price + if extra { BACK } else { 0 };
                ways.push((role, laid, price, side.is_some() && !turned));
            }
            // 原来就挨着的先并，贴着自己；挪过来以后才挨着的在外面。
            ways[from..].sort_by_key(|one| {
                let old = near.get(&one.1).copied().flatten().is_some();
                (old == (role == Role::Ahead), one.1)
            });
        }
        let (mut old, mut ids, mut sources) = (Vec::new(), Vec::new(), Vec::new());
        for (role, laid, price, near) in ways {
            let mut anchors = self.olds.known.of(laid);
            let text = anchors.clone().map(|id| {
                let sign = match wanted.contains_key(self.key(id)) && free(id) {
                    true => self.group(self.key(id)),
                    false => Sign::Known(id),
                };
                (self.olds.known.at[id as usize], sign)
            });
            let mut text = signs(self.olds.texts[laid].1, text);
            // 远处的，连着三个字都没有和这里一样的，字对上了也是碰巧。本来就没几个字的还是比。
            let far = !alike.contains(&laid) && text.len() > SHORT;
            if role == Role::Ahead || role == Role::Behind && one.base == Some(laid) || far {
                for sign in &mut text {
                    if let Sign::Letter(_) = sign {
                        *sign = Sign::Never;
                    }
                }
                text.dedup_by(|one, two| (*one, *two) == (Sign::Never, Sign::Never));
            }
            let from = old.len();
            ids.extend(text.iter().map(|sign| match sign {
                Sign::Letter(_) | Sign::Never => None,
                _ => anchors.next(),
            }));
            old.extend(text);
            sources.push(Source {
                from,
                to: old.len(),
                role,
                price,
                // 那一段还在，剩下的就在那里。紧跟着它的，是它的后半截；紧挨在它前面的，是前半截。
                torn: match self.still[laid] {
                    Some(_) if before == Some(laid) => (0, 1),
                    Some(_) if after == Some(laid) => (1, 0),
                    Some(_) => (0, 0),
                    None => (1, 1),
                },
                near,
            });
        }
        (now.len().saturating_mul(old.len()) <= MOST).then_some(Field {
            now,
            old,
            ids,
            sources,
        })
    }

    /// 比出来，每个锚点像是谁。
    fn judge(&self, at: usize, field: Field) -> Look {
        let one = &self.now[at];
        let Field {
            now,
            old,
            ids,
            sources,
        } = field;
        let look = |id: u32| self.olds.looks[id as usize];
        let laid = |id: u32| self.olds.known.laid[id as usize];
        // 同一个锚点排在自己前面、后面各有一处，算对得上的那一处。
        let best = |row: Vec<(i32, i32)>, sign: Sign| -> Vec<(i32, i32, u32)> {
            let mut all: BTreeMap<u32, (i32, i32)> = BTreeMap::new();
            for (at, (least, most)) in row.into_iter().enumerate() {
                if let Some(id) = ids[at].filter(|_| old[at] == sign && most > NONE / 2) {
                    let one = all.entry(id).or_insert((NONE, NONE));
                    *one = (one.0.max(least), one.1.max(most));
                }
            }
            all.into_iter()
                .map(|(id, one)| (one.0, one.1, id))
                .collect()
        };
        let mut out = Look::default();
        // 哪一个有几处都说是它，是哪几处。
        let mut claims: Option<(u32, Vec<usize>)> = None;
        for (nth, row) in self.pending(at).zip(scores(&now, &old, &sources)) {
            let mut all = best(row, self.group(&one.anchors[nth].1));
            all.sort_by_key(|one| (Reverse(one.0), one.2));
            let Some(&(score, _, best)) = all.first() else {
                out.why = out.why.or(Some(MISSING));
                out.total = Some(NONE);
                continue;
            };
            out.total = Some(out.total.map_or(score, |total| total.min(score)));
            out.tops
                .extend(all.iter().filter(|one| one.1 >= score).map(|one| one.2));
            let unclear = all.iter().any(|&(_, most, id)| {
                let doubt = if laid(id) == laid(best) { 0 } else { DOUBT };
                look(id) != look(best) && score - most <= doubt
            });
            if unclear {
                out.why = out.why.or(Some(UNCLEAR));
                continue;
            }
            // 随便哪个都一样的照先后。
            let mine = |id: u32| {
                let mut mine = out.claims.iter().filter(|_| !self.copied(id));
                mine.find(|two| two.1 == id).map(|two| two.0)
            };
            let mut same = all.iter().map(|two| two.2);
            match same.find(|&id| look(id) == look(best) && mine(id).is_none()) {
                Some(id) => out.claims.push((nth, id)),
                None => {
                    let claims =
                        claims.get_or_insert_with(|| (best, mine(best).into_iter().collect()));
                    if claims.0 == best {
                        claims.1.push(nth);
                    }
                }
            }
        }
        let Some((id, claims)) = claims else {
            return out;
        };
        // 各当一回它，看哪一处当它时整段对得上的最多。别的等这一个定了再看。
        let only = Sign::Alike(u32::MAX);
        let anchors: Vec<usize> = (0..now.len())
            .filter(|&at| !matches!(now[at], Sign::Letter(_)))
            .collect();
        let places: Vec<usize> = (0..ids.len()).filter(|&at| ids[at] == Some(id)).collect();
        let mut all: Vec<(i32, usize)> = Vec::new();
        for &nth in &claims {
            let (mut now, mut old) = (now.clone(), old.clone());
            now[anchors[nth]] = only;
            for &place in &places {
                old[place] = only;
            }
            let row = self.pending(at).take_while(|&two| two < nth).count();
            let row = &scores(&now, &old, &sources)[row];
            let score = places.iter().map(|&place| row[place].0).max();
            all.extend(score.map(|score| (score, nth)));
        }
        all.sort_by_key(|one| Reverse(one.0));
        out.total = all.first().map(|one| one.0);
        match all[..] {
            [one, two, ..] if one.0 - two.0 > DOUBT => {
                out.claims = vec![(one.1, id)];
                out.why = None;
            }
            _ => {
                out.claims.clear();
                out.why = Some(UNCLEAR);
            }
        }
        out
    }

    /// 现稿的这一段前后，头一个说得出是哪一段、又合得上的。
    fn beside(&self, at: usize, fits: impl Fn(usize) -> bool) -> [Option<usize>; 2] {
        let base = |two: &Now<'_>| two.base.filter(|&base| fits(base));
        let part = |two: &&Now<'_>| two.part == self.now[at].part;
        let before = self.now[..at].iter().rev();
        let after = self.now[at + 1..].iter();
        [
            before.take_while(part).find_map(base),
            after.take_while(part).find_map(base),
        ]
    }

    /// 离现稿这一段近的有哪些：原来就挨着的，说得出原来在它前面还是后面；现在挨着它的那两段旁边的，
    /// 说不出。没了的、挪走了的跳过去，看到头一个没有动过地方的为止。
    fn near(&self, at: usize) -> BTreeMap<usize, Option<Role>> {
        let texts = &self.olds.texts;
        let steady = |laid: usize| self.steady.contains(&laid);
        let mut out = BTreeMap::new();
        // 从哪一段往前或者往后看。
        let mut walks = Vec::new();
        if let Some(base) = self.now[at].base {
            walks.extend([(base, Role::Ahead, true), (base, Role::Behind, true)]);
            if !steady(base) {
                let [before, after] = self.beside(at, steady);
                walks.extend(before.map(|home| (home, Role::Behind, false)));
                walks.extend(after.map(|home| (home, Role::Ahead, false)));
            }
        } else {
            let [before, after] = self.beside(at, |_| true);
            out.extend(before.into_iter().chain(after).map(|home| (home, None)));
            walks.extend(before.map(|home| (home, Role::Behind, false)));
            walks.extend(after.map(|home| (home, Role::Ahead, false)));
        }
        for (home, side, known) in walks {
            let same = |laid: &usize| texts[*laid].0 == texts[home].0;
            let mut look = |all: &mut dyn Iterator<Item = usize>| {
                for laid in all.take_while(same) {
                    // 还在的，看它现在在哪一边。
                    let kept = self.still[laid].is_none_or(|now| (now < at) == (laid < home));
                    out.entry(laid).or_insert((known && kept).then_some(side));
                    if steady(laid) {
                        break;
                    }
                }
            };
            match side {
                Role::Ahead => look(&mut (0..home).rev()),
                _ => look(&mut (home + 1..texts.len())),
            }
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

    fn blank(signs: &[Result<char, u32>]) -> bool {
        signs.iter().all(|one| one.is_err())
    }

    /// 和后一段并起来：留前一段的号，前一段没有字、后一段有的留后一段的。
    fn merge(now: &mut Vec<One>, at: usize) {
        let (other, rear) = now.remove(at + 1);
        let (base, signs) = &mut now[at];
        if blank(signs) && !blank(&rear) {
            *base = other;
        }
        signs.extend(rear);
    }

    /// 从第几样那里拆开：前一半留着号，前一半没有字、后一半有的给后一半。
    fn split(now: &mut Vec<One>, at: usize, place: usize) {
        let (base, signs) = &mut now[at];
        let tail = signs.split_off(place);
        let other = match blank(signs) && !blank(&tail) {
            true => base.take(),
            false => None,
        };
        now.insert(at + 1, (other, tail));
    }

    fn shift(now: &mut Vec<One>, at: usize, to: usize) {
        let one = now.remove(at);
        now.insert(to, one);
    }

    /// 固定种子的小随机数：给几就从几个里挑一个。
    fn dice(mut seed: u64) -> impl FnMut(usize) -> usize {
        move |below| {
            seed = seed
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) as usize % below
        }
    }

    /// 编辑器做得出的改法各做一步：删一段，并一段，拆一段，加一个字，删一个字，挪一段。
    fn steps(now: &[One]) -> Vec<Vec<One>> {
        let mut out = Vec::new();
        for at in 0..now.len() {
            let mut with = |change: &dyn Fn(&mut Vec<One>)| {
                let mut all = now.to_vec();
                change(&mut all);
                out.push(all);
            };
            let signs = &now[at].1;
            with(&|all| drop(all.remove(at)));
            if at + 1 < now.len() {
                with(&|all| merge(all, at));
            }
            for place in 0..=signs.len() {
                let (head, tail) = signs.split_at(place);
                if !head.is_empty() && !tail.is_empty() {
                    with(&|all| split(all, at, place));
                }
                with(&|all| all[at].1.insert(place, Ok('添')));
                if let Some(Ok(_)) = tail.first() {
                    with(&|all| _ = all[at].1.remove(place));
                }
            }
            for to in (0..now.len()).filter(|&to| to != at) {
                with(&|all| shift(all, at, to));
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
    /// 不在里面：`a[0]`、`b[1]`、`[2]`，前两段并起来又从 `b` 后面拆开，会把两个框认反。
    #[test]
    fn whatever_two_steps_do_nothing_is_taken_for_another() {
        let docs: [(&[&str], usize); 9] = [
            (&["甲段的字", "[0]乙段的话", "丙段[1]的句", "丁段收尾"], 0),
            (&["甲段的字", "[0]b乙段的话", "丙段[1]c的句", "丁段收尾"], 0),
            (&["天地[0]玄黄", "宇宙[1]洪荒", "日月[2]盈昃"], 0),
            (&["甲[0]乙[1]丙", "丁[2]戊", "己"], 0),
            // 几个字的短段，还有只有一个公式的段：字不够认，拦下的多一些。
            (&["甲a[0]", "乙b[1]", "丙"], 1),
            (&["设[0]为", "[1]", "[2]", "得证"], 5),
            (&["解：[0]", "解：[1]", "解：[2]"], 5),
            (&["解：[0]", "解b[1]", "解：[2]"], 1),
            (&["由此得到[0]", "移项", "再除以三，得", "[1]", "证毕"], 0),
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

    /// 几个字拼成的一句。
    fn line(next: &mut impl FnMut(usize) -> usize, count: usize) -> String {
        let all: Vec<char> = "潮水记得每一条船灯塔建于光绪年间雾散很慢的是了，。"
            .chars()
            .collect();
        (0..count).map(|_| all[next(all.len())]).collect()
    }

    /// 中间一段挪走，前后几段连着并起来：各段多少字都不许把两个对调，三个字以上的都要认得出。
    #[test]
    fn words_merged_in_between_keep_two_formulas_in_order() {
        for seed in 0..600 {
            let mut next = dice(seed);
            let least = [1, 3][seed as usize % 2];
            let [first, away, words, last, more] = [(); 5].map(|()| {
                let count = least + next(30);
                line(&mut next, count)
            });
            for old in [
                [&format!("{first}[0]"), &away, &words, "[1]", &last],
                [
                    &format!("{more}[0]，{first}[1]"),
                    &away,
                    &words,
                    "[2]",
                    &last,
                ],
                [
                    &format!("{first}[0]"),
                    &away,
                    &words,
                    &format!("[1]{more}"),
                    &last,
                ],
            ] {
                let old = original(&old);
                for to in [0, 4] {
                    let mut now = old.clone();
                    shift(&mut now, 1, to);
                    let at = usize::from(to == 0);
                    merge(&mut now, at);
                    merge(&mut now, at);
                    match told(&old, &now) {
                        Ok(ids) => assert_eq!(ids, truth(&now), "{:?}", shown(&now)),
                        Err(_) => assert!(least < 3, "拦下了 {:?}", shown(&now)),
                    }
                }
            }
        }
    }

    /// 自己那一段的字只能用一回：用过了的，后面的锚点不能再说是跟着那几个字来的。
    #[test]
    fn letters_already_used_do_not_vouch_for_a_second_formula() {
        let old = original(&["子哭一回，看一回，总不肯死[0]心", "[1]", "间慢[2][3]"]);
        let mut now = old.clone();
        shift(&mut now, 1, 2);
        merge(&mut now, 1);
        assert_eq!(told(&old, &now), Ok(truth(&now)));
    }

    /// 两段都像是从同一处得来的：看给了哪一段，两段加起来对上的多。
    #[test]
    fn two_paragraphs_do_not_claim_the_same_formula() {
        let old = original(&[
            "的[0]怨恨，从此完全消灭了。[1]",
            "叫[2]喊。第二天[3]",
            "[4]",
            "瓶，都放在枕头旁边[5]想",
        ]);
        let mut now = old.clone();
        split(&mut now, 0, 12);
        shift(&mut now, 3, 2);
        merge(&mut now, 2);
        assert_eq!(told(&old, &now), Ok(truth(&now)));
    }

    /// 段段都有字的，随便删、并、拆、挪三步，都认得出。
    #[test]
    fn paragraphs_with_words_survive_three_steps() {
        for seed in 0..1500 {
            let mut next = dice(seed);
            let mut ids = 0..;
            let old: Vec<One> = (0..5 + next(3))
                .map(|at| {
                    let count = 4 + next(20);
                    let mut signs: Vec<_> = line(&mut next, count).chars().map(Ok).collect();
                    for _ in 0..next(3) {
                        signs.insert(next(signs.len() + 1), Err(0));
                    }
                    let signs = signs.into_iter();
                    let signs = signs.map(|one| one.map_err(|_| ids.next().unwrap()));
                    (Some(at), signs.collect())
                })
                .collect();
            let mut now = old.clone();
            for _ in 0..3 {
                let at = next(now.len());
                match next(4) {
                    0 => drop(now.remove(at)),
                    1 if at + 1 < now.len() => merge(&mut now, at),
                    2 if now[at].1.len() > 1 => {
                        let place = 1 + next(now[at].1.len() - 1);
                        // 两个挨着的锚点中间拆不开。
                        if now[at].1[place - 1..=place].iter().any(|one| one.is_ok()) {
                            split(&mut now, at, place);
                        }
                    }
                    _ => {
                        let to = next(now.len());
                        shift(&mut now, at, to);
                    }
                }
            }
            let wanted = truth(&now);
            assert_eq!(
                told(&old, &now),
                Ok(wanted),
                "{:?} {:?}",
                shown(&old),
                shown(&now)
            );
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
        let mut next = dice(7);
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
