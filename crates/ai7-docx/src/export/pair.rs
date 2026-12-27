//! 谁是谁：现稿里的锚点、作者的批注和修订，各是原件里的哪一个。
//!
//! 批注和修订只认导入时的编号。锚点没有编号，长得一样的（两个公式，同一张图大小不同的两处）看它周围
//! 的字：自己那一段的，并进来的别的段的，哪一种来历对上的字最多。并过来、挪过来、拆开都要扣分。每样东西
//! 只有一个，几段都像的要凑在一起看，加起来分最高的才是。换一种认法也差不多的不猜，不导出，说是哪一段。
//!
//! 看的是稿子现在的样子，不是编辑做过哪几步，所以有认不出的，段再长也一样：公式单独成段，旁边没有字
//! 可认，两种改法会留下一模一样的稿子，这时当作改得少的那一种。比如“甲[公式一]”后面单独一段“[公式二]”，
//! 把公式一拆出去删掉、公式二并进来，和只删掉公式二留下的一样，当作后一种。只有几个字的段接连改了几步，
//! 也会这样。

use std::{
    cell::RefCell,
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap, HashSet, hash_map::Entry},
    rc::Rc,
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
    /// 说不出是哪一个的，这一回当作就是它。
    This(u32),
    /// 原件里有一个字，可这样来的不会带着它。
    Never,
}

/// 来处里的一样东西。
#[derive(Clone, Copy)]
struct Thing {
    sign: Sign,
    /// 是全书第几个锚点。
    id: Option<u32>,
    /// 说不出是哪一个的，当它是这一个，要扣几分。
    dear: i32,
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
    /// 不从头起、不到尾就停的，剩下的不知道哪里去了，两头各扣这么多。自己这一段的，只看和别的段接着的
    /// 那一头剩没剩下字：那是另外删掉的。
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
/// 图又抄了一份：编辑贴进来的只有字，图多出来是少有的事。
const COPY: i32 = 8;
/// 差得不比这个多的，两段里的哪一个就算分不清。
const DOUBT: i32 = 1;
/// 那一段还在，叫这个名字的也没有少：它的还在它那里，要换过才会到别处来。
const STAYS: i32 = 2;
const NONE: i32 = i32::MIN / 4;
/// 自己这一段的够用时，远处的最多比这么几段。
const MANY: usize = 8;
/// 不比这个长的，算没几个字。
const SHORT: usize = 8;
/// 几段凑在一起认，对不拢的挨个试，最多试这么多回。
const TURNS: usize = 300;
/// 两边的长度乘起来超过这个数的不比。
const MOST: usize = 1 << 27;

fn worth(sign: Sign, own: bool) -> i32 {
    match sign {
        Sign::Letter(_) => 1,
        Sign::Known(_) => 4,
        Sign::Alike(_) | Sign::This(_) => i32::from(own),
        Sign::Never => 0,
    }
}

/// 现稿里的这一样是不是来处里的这一样：不是的没有，是的扣几分。
fn fits(now: Sign, old: &Thing) -> Option<i32> {
    match now {
        Sign::Known(id) => (old.id == Some(id)).then_some(0),
        Sign::This(id) => (old.id == Some(id)).then_some(old.dear),
        Sign::Alike(_) => (old.sign == now).then_some(old.dear),
        _ => (old.sign == now).then_some(0),
    }
}

/// 说不出是哪一个的。
fn alike(sign: Sign) -> bool {
    matches!(sign, Sign::Alike(_) | Sign::This(_))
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
///
/// `not` 说现稿的第几样不许是哪一个。
fn forward(
    now: &[Sign],
    old: &[Thing],
    sources: &[Source],
    turned: bool,
    not: &impl Fn(usize, u32) -> bool,
) -> Vec<Vec<Way>> {
    // 从第几样接上、到第几样停，各要扣几分。
    let (mut into, mut out_of) = (vec![0; old.len()], vec![0; old.len()]);
    for one in sources {
        let counts = |at: usize| one.role != Role::Own || matches!(old[at].sign, Sign::Letter(_));
        let all = one.from..one.to;
        for at in all.clone().skip_while(|&at| !counts(at)).skip(1) {
            into[at] = one.torn.0;
        }
        for at in all.rev().skip_while(|&at| !counts(at)).skip(1) {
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
    for (here, &sign) in now.iter().enumerate() {
        // 每个来处的一截收了尾。
        let ends = sources.iter().map(|one| {
            let all = one.from..one.to;
            all.fold(Way::NO, |end, at| {
                end.or(run[at].or(past[at]).less(out_of[at]))
            })
        });
        let ends: Vec<Way> = ends.collect();
        // 并在前面的、并在后面的，各分远处的和挨着的：排在这一个前面的，后面的。
        let class = |one: &Source| (usize::from(one.role == Role::Behind), usize::from(one.near));
        let mut own = Way::NO;
        let mut after = vec![[Way::NO; 2]; sources.len()];
        let mut seen = [[Way::NO; 2]; 2];
        for (nth, one) in sources.iter().enumerate().rev() {
            let (side, near) = class(one);
            if one.role == Role::Own {
                own = ends[nth];
                continue;
            }
            after[nth] = seen[side];
            seen[side][near] = seen[side][near].or(ends[nth]);
        }
        let all = seen;
        let mut before = [[Way::NO; 2]; 2];
        for (nth, one) in sources.iter().enumerate() {
            let (side, near) = class(one);
            let mine = one.role == Role::Own;
            // 从哪里接过来。前面的后面只能是自己，后面的再接上自己要拆开；倒着对就反过来。
            let enter = if mine {
                let [ahead, behind] = all.map(|[far, near]| far.or(near));
                match turned {
                    true => behind,
                    false => ahead.or(behind.less(APART)),
                }
            } else {
                let [far, late] = after[nth];
                let late = late.less(if one.near { BACK } else { 0 });
                let [first, close] = before[side];
                // 同一段拆成两截，倒过来再接上。
                let twice = ends[nth].less(APART);
                let enter = far.or(late).or(first).or(close).or(twice);
                before[side][near] = before[side][near].or(ends[nth]);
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
                let barred = alike(sign) && old[at].id.is_some_and(|id| not(here, id));
                if let Some(cost) = fits(sign, &old[at]).filter(|_| !barred) {
                    // 用过的字先剔掉，再比哪一种办法好。
                    let take = |way: Way| if mine { way.own(at) } else { way };
                    let mut best = take(enter.less(into[at])).or(take(gap));
                    if mine {
                        best = best.or(take(start));
                    }
                    if at > one.from {
                        best = best.or(take(run[at - 1]));
                    }
                    fresh[at] = best.less(cost - worth(sign, mine));
                }
                gap = gap.or(run[at].less(1)).or(past[at]);
            }
        }
        if alike(sign) {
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
fn scores(
    now: &[Sign],
    old: &[Thing],
    sources: &[Source],
    not: impl Fn(usize, u32) -> bool,
) -> Vec<Vec<(i32, i32)>> {
    fn turn<T: Copy>(all: &[T]) -> Vec<T> {
        all.iter().rev().copied().collect()
    }
    let back = sources.iter().rev().map(|one| Source {
        from: old.len() - one.to,
        to: old.len() - one.from,
        torn: (one.torn.1, one.torn.0),
        ..*one
    });
    let turned = |here: usize, id: u32| not(now.len() - 1 - here, id);
    let back: Vec<Source> = back.collect();
    let back = forward(&turn(now), &turn(old), &back, true, &turned);
    let all = forward(now, old, sources, false, &not);
    let pending = now.iter().filter(|&&sign| alike(sign));
    let both = all
        .iter()
        .zip(back.iter().rev())
        .zip(pending)
        .map(|((row, other), &sign)| {
            let mut out = vec![(NONE, NONE); old.len()];
            for one in sources {
                for at in one.from..one.to {
                    let Some(cost) = fits(sign, &old[at]) else {
                        continue;
                    };
                    let (front, rear) = (row[at], other[old.len() - 1 - at]);
                    // 它自己和它那一截的扣分，两头各算了一遍。
                    out[at] = if one.role == Role::Own {
                        let all = (front.part + rear.part + cost - 1).max(NONE);
                        (all, all)
                    } else {
                        let sure =
                            (front.whole + rear.whole.max(rear.part)).max(front.part + rear.whole);
                        // 前后两半都用了自己那一段的，用重了的只能算一回。
                        let from = (old.len() - rear.used).min(front.used);
                        let twice = old[from..front.used].iter();
                        let twice: i32 = twice.map(|one| worth(one.sign, true)).sum();
                        let most = front.part + rear.part;
                        let all = [sure.max(most - twice), sure.max(most)];
                        let [least, most] = all.map(|all| (all + cost + one.price).max(NONE));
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

/// 只有空格的也算没有字，和拆段、并段时看的一样，见 [`ai7_text::Seam`]。
fn blank(text: &str) -> bool {
    text.trim().is_empty()
}

/// 现稿里还没认出来的一处：第几个 [`Look`]，那里面的第几个。
type Spot = (usize, usize);
/// 一段里的第几处，不许是哪一个。空的是哪一处都不许。
type Bars = BTreeSet<(Option<usize>, u32)>;
/// 一段的每一处像是哪几个，照先后。
type Rows = Rc<Vec<Vec<Like>>>;

/// 各段凑在一起认：一样东西认给了这一段，别的段就要认别的。几段加起来对上的最多的，就是那一种认法。
struct Joint<'a> {
    all: &'a Finding<'a>,
    looks: Vec<Look>,
    /// 比过的留着：第几段，不许是哪几个。
    rows: RefCell<HashMap<(usize, Bars), Rows>>,
}

/// 凑在一起对不拢的。
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Clash {
    /// 两处认了同一个。
    Same(Spot, Spot),
    /// 两段各有一个，单看都不用挪，先后却倒过来了：有一段多挪过一回，不管里面有几个。
    Turned(usize, usize),
}

/// 对不拢的是什么、在哪两处，照样算要扣几分。不能照样算的没有分。
type Found = (Clash, [Spot; 2], Option<i32>);

/// 认法的一种，可能还有对不拢的。
#[derive(Clone)]
struct Guess {
    /// 各段的各处不许是哪几个。
    bars: BTreeMap<usize, Bars>,
    /// 对不拢、扣了分照样算的。
    borne: BTreeSet<Clash>,
    /// 各段的各处是哪一个，各段几分。
    picks: Vec<Vec<u32>>,
    values: Vec<i32>,
    /// 加起来几分。
    total: i32,
}

impl<'a> Joint<'a> {
    fn new(all: &'a Finding<'a>, looks: Vec<Look>) -> Self {
        Self {
            all,
            looks,
            rows: RefCell::default(),
        }
    }

    /// 每一处是哪一个：现稿第几段、第几个锚点、是谁。换一种认法也差不多的，就是分不清。
    fn settled(&self) -> Result<Vec<(usize, usize, u32)>, Unknown> {
        let look = |id: u32| self.all.olds.looks[id as usize];
        let laid = |id: u32| self.all.olds.known.laid[id as usize];
        // 单看各段，至多几分。
        let mut each = Vec::new();
        for (this, one) in self.looks.iter().enumerate() {
            let pick = |most| self.pick(this, &Bars::new(), &HashSet::new(), most);
            let (Some(_), Some((most, _))) = (pick(false), pick(true)) else {
                return Err((one.at, MISSING));
            };
            each.push(most);
        }
        if self.looks.is_empty() {
            return Ok(Vec::new());
        }
        let most: i32 = each.iter().sum();
        let best = match self.best(BTreeMap::new(), false, NONE) {
            Ok(Some(best)) => best,
            // 凑不拢的，说头一处争起来的那一段。
            other => {
                let first = self.first(BTreeMap::new(), false);
                let clash = first.and_then(|one| self.clash(&one).0);
                let this = clash.map_or(0, |(_, [_, one], _)| one.0);
                let why = other.map_or(UNCLEAR, |_| MISSING);
                return Err((self.looks[this].at, why));
            }
        };
        // 每一段让出一个自己认的、去认别的，至少少几分。
        let lost = |this: usize| {
            let rows = self.rows(this, &Bars::new(), &[]);
            let others = rows.iter().flatten();
            let others = others.filter(|one| !best.picks[this].contains(&one.id));
            each[this] - others.map(|one| one.most).max().unwrap_or(NONE)
        };
        let lost: Vec<i32> = (0..self.looks.len()).map(lost).collect();
        let mut out = Vec::new();
        for (this, one) in self.looks.iter().enumerate() {
            let rows = self.rows(this, &Bars::new(), &[]);
            // 要认别的段认了的，那一段得让出来，或者图抄了一份，至多这么多。都不要，就只看剩下的。
            let others = lost.iter().enumerate().filter(|two| two.0 != this);
            let taken = most - others.map(|two| *two.1).fold(COPY, i32::min);
            let picks = best.picks.iter().enumerate().filter(|two| two.0 != this);
            let picks = picks.flat_map(|two| two.1).copied();
            let theirs = picks.filter(|&id| self.all.free(id) && !best.picks[this].contains(&id));
            let left = self.rows(this, &theirs.map(|id| (None, id)).collect(), &[]);
            let picks = self.all.pending(one.at).zip(&best.picks[this]);
            for (nth, (spot, &id)) in picks.enumerate() {
                // 这一处不是 `same` 里的，几段加起来还有没有这么多。
                let other = |least: i32, same: &dyn Fn(u32) -> bool| {
                    let few = |rows: &Rows| {
                        let others = rows[nth].iter().filter(|one| !same(one.id));
                        let others = others.map(|one| one.most).max();
                        others.is_none_or(|other| most - each[this] + other < least)
                    };
                    if few(&rows) || taken < least && few(&left) {
                        return false;
                    }
                    let mine = rows[nth].iter().filter(|one| same(one.id));
                    let bars = mine.map(|one| (Some(nth), one.id)).collect();
                    let other = self.best(BTreeMap::from([(this, bars)]), true, least);
                    !matches!(other, Ok(None))
                };
                // 长得一样的，是哪一个都对。同一段里的两个，旁边是一样的那些字，差一分也算分得清。
                let same = |one: u32| look(one) == look(id);
                if other(best.total, &same)
                    || other(best.total - DOUBT, &|one| {
                        same(one) || laid(one) == laid(id)
                    })
                {
                    return Err((one.at, UNCLEAR));
                }
                out.push((one.at, spot, id));
            }
        }
        Ok(out)
    }

    /// 各段先各认各的，一样多的让着前面的段。
    fn first(&self, mut bars: BTreeMap<usize, Bars>, most: bool) -> Option<Guess> {
        let (mut picks, mut values) = (Vec::new(), Vec::new());
        let mut taken = HashSet::new();
        for this in 0..self.looks.len() {
            let (value, mine) = self.pick(this, bars.entry(this).or_default(), &taken, most)?;
            taken.extend(&mine);
            picks.push(mine);
            values.push(value);
        }
        Some(Guess {
            bars,
            borne: BTreeSet::new(),
            total: values.iter().sum(),
            picks,
            values,
        })
    }

    /// 加起来对上的最多的一种认法。不到 `least` 分的不算，没有就是空的。`most` 是照至多几分算。
    fn best(
        &self,
        bars: BTreeMap<usize, Bars>,
        most: bool,
        least: i32,
    ) -> Result<Option<Guess>, TooMany> {
        // 先看加起来最多的，一样多的先看对不拢的少的。
        let mut next: Vec<Guess> = self.first(bars, most).into_iter().collect();
        let mut heap = BinaryHeap::new();
        let mut all: Vec<(Guess, Option<Found>)> = Vec::new();
        for _ in 0..TURNS {
            for one in next.drain(..).filter(|one| one.total >= least) {
                let (found, count) = self.clash(&one);
                heap.push((one.total, Reverse(count), Reverse(all.len())));
                all.push((one, found));
            }
            let Some((.., Reverse(nth))) = heap.pop() else {
                return Ok(None);
            };
            let (one, found) = &all[nth];
            let Some((clash, spots, cost)) = found else {
                return Ok(Some(one.clone()));
            };
            // 扣了分照样算，或者两处里有一处认别的。不在同一段的，那一段就整个不用它。
            if let Some(cost) = cost {
                let mut one = one.clone();
                one.borne.insert(*clash);
                one.total -= cost;
                next.push(one);
            }
            let inside = spots[0].0 == spots[1].0;
            for &(this, nth) in spots {
                let mut one = one.clone();
                let bars = one.bars.entry(this).or_default();
                bars.insert((inside.then_some(nth), one.picks[this][nth]));
                let others = one.picks.iter().enumerate().filter(|two| two.0 != this);
                let taken = others.flat_map(|two| two.1).copied().collect();
                if let Some((value, picks)) = self.pick(this, bars, &taken, most) {
                    one.total += value - one.values[this];
                    (one.values[this], one.picks[this]) = (value, picks);
                    next.push(one);
                }
            }
        }
        Err(TooMany)
    }

    /// 头一对对不拢的，和一共有几对。
    fn clash(&self, one: &Guess) -> (Option<Found>, usize) {
        let mut first = None;
        let mut seen = one.borne.clone();
        let mut add = |clash: Clash, spots: [Spot; 2], cost: Option<i32>| {
            if seen.insert(clash) {
                first = first.or(Some((clash, spots, cost)));
            }
        };
        let mut owner: HashMap<u32, Spot> = HashMap::new();
        let mut fits: Vec<(Spot, u32)> = Vec::new();
        for (this, picks) in one.picks.iter().enumerate() {
            for (nth, &id) in picks.iter().enumerate() {
                let spot = (this, nth);
                match owner.entry(id) {
                    Entry::Vacant(one) => _ = one.insert(spot),
                    // 别处早就认定了的，来处里已经扣过分。
                    Entry::Occupied(_) if !self.all.free(id) => {}
                    Entry::Occupied(one) => {
                        let copied = self.all.image(id).then_some(COPY);
                        add(Clash::Same(*one.get(), spot), [*one.get(), spot], copied);
                    }
                }
                if self.all.fits(self.looks[this].at, id) {
                    fits.push((spot, id));
                }
            }
        }
        for (nth, &(one, id)) in fits.iter().enumerate() {
            for &(two, other) in &fits[nth + 1..] {
                if one.0 != two.0 && id > other {
                    add(Clash::Turned(one.0, two.0), [one, two], Some(BACK));
                }
            }
        }
        (first, seen.len() - one.borne.len())
    }

    /// 只看这一段，对上的最多的一种认法和它几分。一样多的，先用 `taken` 里没有的。
    fn pick(
        &self,
        this: usize,
        bars: &Bars,
        taken: &HashSet<u32>,
        most: bool,
    ) -> Option<(i32, Vec<u32>)> {
        let value = |one: &Like| if most { one.most } else { one.least };
        let mut total = i32::MAX;
        let mut out: Vec<u32> = Vec::new();
        let mut rows = self.rows(this, bars, &[]);
        for nth in 0..rows.len() {
            let best = rows[nth].iter().map(value).max();
            let best = best.filter(|&best| best > NONE / 2)?;
            total = total.min(best);
            let same = rows[nth].iter().filter(|one| value(one) == best);
            let same: Vec<u32> = same.map(|one| one.id).collect();
            let new = |id: &&u32| !taken.contains(id) && !out.contains(id);
            out.push(*same.iter().find(new).unwrap_or(&same[0]));
            // 挑过一回，后面的要照挑定的重新比。
            if same.len() > 1 {
                rows = self.rows(this, bars, &out);
            }
        }
        Some((total, out))
    }

    /// 这一段的每一处像是哪几个，各几分。`pins` 是前几处已经定下来的。
    fn rows(&self, this: usize, bars: &Bars, pins: &[u32]) -> Rows {
        let key = (this, bars.clone());
        let known = self.rows.borrow().get(&key).cloned();
        if let Some(rows) = known.filter(|_| pins.is_empty()) {
            return rows;
        }
        let Field {
            now,
            open,
            old,
            sources,
        } = &self.looks[this].field;
        let mut now = now.clone();
        for (&at, &id) in open.iter().zip(pins) {
            now[at] = Sign::This(id);
        }
        let not = |here: usize, id: u32| {
            let nth = open.partition_point(|&at| at < here);
            bars.contains(&(Some(nth), id)) || bars.contains(&(None, id))
        };
        // 同一个锚点排在自己前面、后面各有一处，算对得上的那一处。
        let row = |row: &Vec<(i32, i32)>| {
            let mut all: BTreeMap<u32, Like> = BTreeMap::new();
            for (at, &(least, most)) in row.iter().enumerate() {
                if let Some(id) = old[at].id.filter(|_| most > NONE / 2) {
                    let one = all.entry(id).or_insert(Like { id, least, most });
                    (one.least, one.most) = (one.least.max(least), one.most.max(most));
                }
            }
            all.into_values().collect()
        };
        let rows: Rows = Rc::new(scores(&now, old, sources, not).iter().map(row).collect());
        if pins.is_empty() {
            self.rows.borrow_mut().insert(key, rows.clone());
        }
        rows
    }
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
/// 名字全书只有一个的直接认，没有动过的段里是它自己的。长得一样的，看周围的字、它那一段的批注还在
/// 不在、远近，各段凑在一起认，见 [`Joint`]。真分不清的不猜，说出在哪一段。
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
    let steady: HashSet<usize> = steady.into_iter().map(|nth| left[nth].0).collect();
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
            if all.shed.contains(&laid) || olds.known.of(laid).any(|id| all.usable(id)) {
                for one in threes(text) {
                    all.threes.entry(one).or_default().push(laid);
                }
            }
        }
    }
    all.alone();
    let mut looks = Vec::new();
    for at in 0..now.len() {
        if all.pending(at).next().is_some() {
            looks.push(Look {
                at,
                field: all.field(at).ok_or((at, UNCLEAR))?,
            });
        }
    }
    let picks = Joint::new(&all, looks).settled()?;
    for (at, nth, id) in picks {
        all.settle(at, nth, id);
    }
    let found = all.found.into_iter();
    Ok(found
        .map(|one| one.into_iter().flatten().collect())
        .collect())
}

/// 试了 [`TURNS`] 回还没有凑拢。
struct TooMany;

/// 像原件里的这一个：当它就是，整段至少对上几分，至多对上几分。
#[derive(Debug, Clone, Copy)]
struct Like {
    id: u32,
    least: i32,
    most: i32,
}

/// 现稿里还有锚点没认出来的一段。
struct Look {
    at: usize,
    field: Field,
}

/// 现稿的一段和它可能的来处，各排成一串。
struct Field {
    now: Vec<Sign>,
    /// 还没认出来的各是 `now` 里的第几样。
    open: Vec<usize>,
    old: Vec<Thing>,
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

    /// 还没有认给哪一处。
    fn free(&self, id: u32) -> bool {
        !self.taken.contains(&id)
    }

    /// 还能用。图认得出是哪一张，可以又抄一份；公式这些分不清，一条注也不能有两个注号。
    fn usable(&self, id: u32) -> bool {
        self.image(id) || self.free(id)
    }

    /// 原件的这一段还在，叫这个名字的也没有少。
    fn full(&self, laid: usize, key: &str) -> bool {
        self.still[laid].is_some_and(|at| {
            let now = self.now[at].anchors.iter().filter(|one| one.1 == key);
            let old = self.olds.known.of(laid).filter(|&id| self.key(id) == key);
            now.count() >= old.count()
        })
    }

    fn image(&self, id: u32) -> bool {
        self.key(id).starts_with("i:")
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
                    Some(&[id]) if self.usable(id) => self.settle(at, nth, id),
                    None | Some(&[_]) => return Err((at, MISSING)),
                    _ => {}
                }
            }
        }
        Ok(())
    }

    /// 现稿的这一段里有原件的这一个，用不着挪：夹在没动过地方的两段中间。自己那一段的不算。
    fn fits(&self, at: usize, id: u32) -> bool {
        let laid = self.olds.known.laid[id as usize];
        let [before, after] = self.beside(at, |laid| self.steady.contains(&laid));
        self.now[at].base != Some(laid)
            && before.is_none_or(|before| before <= laid)
            && after.is_none_or(|after| laid <= after)
    }

    /// 自己这一段的，叫这个名字、还没有认给哪一处的。
    fn own(&self, at: usize, key: &str) -> Vec<u32> {
        let mine = self.now[at]
            .base
            .map_or(0..0, |base| self.olds.known.of(base));
        mine.filter(|&id| self.key(id) == key && self.free(id))
            .collect()
    }

    /// 还没认出来的，每一种各在哪几处。
    fn wanted(&self, at: usize) -> BTreeMap<&'a str, Vec<usize>> {
        let mut out: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for nth in self.pending(at) {
            out.entry(&self.now[at].anchors[nth].1)
                .or_default()
                .push(nth);
        }
        out
    }

    /// 每一种都只有一个，哪一段又都没有少，别处的也就没有来：都是自己的。
    fn alone(&mut self) {
        let loose = self.loose();
        for at in 0..self.now.len() {
            let own = |(key, all): (&str, Vec<usize>)| match self.own(at, key)[..] {
                [id] if all.len() == 1 && !loose.contains(&(key, self.now[at].part)) => {
                    Some((all[0], id))
                }
                _ => None,
            };
            let all: Option<Vec<_>> = self.wanted(at).into_iter().map(own).collect();
            for (nth, id) in all.into_iter().flatten() {
                self.settle(at, nth, id);
            }
        }
    }

    /// 现稿的这一段可能是哪几段来的，排成两串来比。太长的不比。
    fn field(&self, at: usize) -> Option<Field> {
        let wanted = self.wanted(at);
        let one = &self.now[at];
        let now = one.anchors.iter().zip(&self.found[at]);
        let now = now.map(|(two, found)| (two.0, found.map_or(self.group(&two.1), Sign::Known)));
        let now = signs(one.text, now);
        let open = (0..now.len()).filter(|&at| alike(now[at])).collect();
        // 新的一段多半是从挨着的拆出来的。
        let [before, after] = match one.base {
            Some(_) => [None, None],
            None => self.beside(at, |_| true),
        };
        let near = self.near(at);
        let worded = |laid: usize| !blank(self.olds.texts[laid].1);
        // 拆开的一段，号留给前一半；前一半没有字、后一半有的，留给后一半。挨着的那一段还在，
        // 照这样拆得出这一段来，才算是从它拆出来的。
        let rest = |laid: usize| self.still[laid].is_some_and(|at| !blank(self.now[at].text));
        let before = before.filter(|&laid| blank(one.text) || rest(laid));
        let after = after.filter(|&laid| blank(one.text) && rest(laid));
        // 一段没有了，它的批注还在，却不在这里，也不在挨着的段里：它的字是并到别处去的。
        let beside = self.now[at.saturating_sub(1)..].iter().take(at.min(1) + 2);
        let beside: HashSet<usize> = beside.flat_map(|one| &one.brought).copied().collect();
        let elsewhere = |laid: usize| {
            self.still[laid].is_none()
                && self.olds.marked.contains(&laid)
                && !beside.contains(&laid)
        };
        let enough = |(key, all): (&&str, &Vec<usize>)| self.own(at, key).len() >= all.len();
        // 还有没着落的，都可能是来处。锚点不在这里、字可能在这里的也算：认得出哪些字是它的，
        // 才说得清挨着那些字的锚点是谁的。
        let has = |laid: usize| {
            let mut all = self.olds.known.of(laid);
            let wanted = |id: u32| self.usable(id) && wanted.contains_key(self.key(id));
            self.olds.texts[laid].0 == one.part
                && all.any(|id| wanted(id) || self.found[at].contains(&Some(id)))
        };
        let words = |laid: usize| {
            self.olds.texts[laid].0 == one.part && worded(laid) && self.shed.contains(&laid)
        };
        let beside: BTreeSet<usize> = near
            .keys()
            .copied()
            .filter(|&laid| has(laid) || words(laid))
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
            .filter(|two| has(two.0) || words(two.0))
            .collect();
        away.sort_by_key(|one| Reverse(one.1));
        let mut away: BTreeSet<usize> = away.into_iter().map(|one| one.0).take(MANY).collect();
        let alike: HashSet<usize> = beside.iter().chain(&away).copied().collect();
        if !wanted.iter().all(enough) {
            // 自己这一段的不够，哪一段都可能是。
            let all = wanted.keys().flat_map(|key| &self.named[*key]);
            let all = all.map(|&id| self.olds.known.laid[id as usize]);
            away.extend(all.filter(|&laid| has(laid) && !beside.contains(&laid)));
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
                let ahead = one
                    .base
                    .is_some_and(|base| !blank(one.text) || worded(base))
                    && has(laid);
                if role == Role::Ahead && !ahead || one.base == Some(laid) && !has(laid) {
                    continue;
                }
                // 原来在自己后面的，现在在前面：挪过了，和别的几段的先后也就说不准了。
                let side = near.get(&laid);
                let turned = side.is_some_and(|side| side.is_some_and(|side| side != role));
                let price = match (one.base, side) {
                    // 自己的一截，拆下来挪到了另一头。
                    (Some(base), _) if base == laid => FAR + NEAR,
                    _ if one.brought.contains(&laid) => i32::from(turned) * BACK,
                    (_, None) => FAR,
                    _ if elsewhere(laid) => FAR,
                    _ if [before, after].contains(&Some(laid)) => 0,
                    _ if turned => NEAR + BACK,
                    _ => NEAR,
                };
                // 自己原来没有字的，得先加上字，别的才并得到前面来。
                let typed = role == Role::Ahead && !one.base.is_some_and(worded);
                let price = price + i32::from(typed);
                ways.push((role, laid, price, side.is_some() && !turned));
            }
            // 原来就挨着的先并，贴着自己；挪过来以后才挨着的在外面。从前一段拆出来的一截打头，
            // 从后一段拆出来的收尾。
            ways[from..].sort_by_key(|one| {
                let old = near.get(&one.1).copied().flatten().is_some();
                let turn = match Some(one.1) {
                    laid if laid == before => 0,
                    laid if laid == after => 3,
                    _ if old == (role == Role::Ahead) => 2,
                    _ => 1,
                };
                (turn, one.1)
            });
        }
        let (mut old, mut sources) = (Vec::new(), Vec::new());
        for (role, laid, price, near) in ways {
            let mut anchors = self.olds.known.of(laid);
            let mine = anchors.clone().map(|id| {
                let sign = match wanted.contains_key(self.key(id)) && self.usable(id) {
                    true => self.group(self.key(id)),
                    false => Sign::Known(id),
                };
                (self.olds.known.at[id as usize], sign)
            });
            let mut text = signs(self.olds.texts[laid].1, mine);
            // 远处的，连着三个字都没有和这里一样的，字对上了也是碰巧。本来就没几个字的还是比。
            let far = !alike.contains(&laid) && text.len() > SHORT;
            let turned = role == Role::Behind && one.base == Some(laid);
            // 并在前面的是没有字的一截，带着的字只会是空格。
            let ahead = role == Role::Ahead;
            if ahead || turned || far {
                for sign in &mut text {
                    if let Sign::Letter(letter) = sign
                        && (!ahead || far || !letter.is_whitespace())
                    {
                        *sign = Sign::Never;
                    }
                }
                text.dedup_by(|one, two| (*one, *two) == (Sign::Never, Sign::Never));
            }
            let from = old.len();
            old.extend(text.into_iter().map(|sign| {
                let id = match sign {
                    Sign::Letter(_) | Sign::Never => None,
                    _ => anchors.next(),
                };
                let dear = id.map_or(0, |id| match self.free(id) {
                    true if one.base != Some(laid) && self.full(laid, self.key(id)) => STAYS,
                    true => 0,
                    false => COPY,
                });
                Thing { sign, id, dear }
            }));
            sources.push(Source {
                from,
                to: old.len(),
                role,
                price,
                // 那一段还在，剩下的就在那里。紧跟着它的，是它的后半截；紧挨在它前面的，是前半截。
                torn: match self.still[laid] {
                    _ if role == Role::Own => (1, 1),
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
            open,
            old,
            sources,
        })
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
        let part = |laid: &usize| self.olds.texts[*laid].0 == self.now[at].part;
        let steady = |laid: usize| self.steady.contains(&laid);
        let mut out = BTreeMap::new();
        // 从哪里往前或者往后看。
        let mut walks = Vec::new();
        let base = self.now[at].base;
        if let Some(base) = base {
            walks.extend([(base, Role::Ahead, true), (base + 1, Role::Behind, true)]);
        }
        if !base.is_some_and(steady) {
            let [before, after] = self.beside(at, |laid| base.is_none() || steady(laid));
            if base.is_none() {
                out.extend(before.into_iter().chain(after).map(|home| (home, None)));
            }
            // 前面没有的，挨着开头；后面没有的，挨着收尾。
            let mut all = 0..self.olds.texts.len();
            let first = before
                .map(|home| home + 1)
                .or_else(|| all.clone().find(part));
            let last = after.or_else(|| all.rfind(part).map(|last| last + 1));
            walks.extend(first.map(|from| (from, Role::Behind, false)));
            walks.extend(last.map(|from| (from, Role::Ahead, false)));
        }
        for (from, side, known) in walks {
            let ahead = side == Role::Ahead;
            let mut look = |all: &mut dyn Iterator<Item = usize>| {
                for laid in all.take_while(part) {
                    // 还在的，看它现在在哪一边。
                    let kept = self.still[laid].is_none_or(|now| (now < at) == ahead);
                    out.entry(laid).or_insert((known && kept).then_some(side));
                    if steady(laid) {
                        break;
                    }
                }
            };
            match ahead {
                true => look(&mut (0..from).rev()),
                false => look(&mut (from..self.olds.texts.len())),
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
                Err(_) => boxes.push((text.chars().count() as u32, String::new())),
            }
        }
        (text, boxes, notes)
    }

    /// 认出来各是第几个。`key` 是这些框叫什么，`looks` 是每个框的长相。
    fn found(
        old: &[One],
        now: &[One],
        key: &str,
        looks: impl Fn(u32) -> u128,
    ) -> Result<Vec<u32>, Unknown> {
        let seen = |one: &One| {
            let (text, mut boxes, notes) = seen(one);
            boxes.iter_mut().for_each(|one| one.1 = key.into());
            (text, boxes, notes)
        };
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

    const BOX: &str = "o:textbox";
    /// 同一张图用在几处，大小各不相同。图认得出是哪一张，稿件里可以多出来。
    const IMAGE: &str = "i:rI7";

    /// 每个框都不一样，认出来各是第几个。
    fn told(old: &[One], now: &[One]) -> Result<Vec<u32>, Unknown> {
        found(old, now, BOX, u128::from)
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
        for ((doc, most), key) in docs.iter().flat_map(|one| [(*one, BOX), (*one, IMAGE)]) {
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
                match found(&old, now, key, u128::from) {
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
            assert!(refused <= most, "{doc:?} {key} 拦下了 {refused} 种");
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
        assert_eq!(found(&old, &now, BOX, |_| 7), Ok(vec![0]));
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

    /// 一段里两百个公式，一个字也没有，从中间拆开：两半各认各的，不挨个试。
    #[test]
    fn a_long_row_of_formulas_without_a_word_can_be_split() {
        let row: String = (0..200).map(|at| format!("[{at}]")).collect();
        let old = original(&[&row, "末段"]);
        let mut now = old.clone();
        split(&mut now, 0, 100);
        let start = Instant::now();
        assert_eq!(told(&old, &now), Ok(truth(&now)));
        assert!(start.elapsed() < Duration::from_secs(20));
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
