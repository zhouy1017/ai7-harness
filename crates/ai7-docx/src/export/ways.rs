//! 两串字对起来，改动最少的对法可以有好几种：有相同的字的时候，删掉的是这一个还是旁边那一个，光看字分不出来。
//! 这里算新的一串里每一个字，在所有这样的对法里是不是都是旧的同一个。不知道批注，也不知道标记：写的一方和自检
//! 各拿自己读出来的字来问。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

/// 新的一串里的一个字是旧的哪一个。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Way {
    /// 哪种对法都是旧的这一个。
    Same(usize),
    /// 哪种对法里都是新写的。
    New,
    /// 说不准：可以是旧的这几个，`true` 是也可以是新写的。
    Open(Vec<usize>, bool),
    /// 只可能是旧的这一个，可它在别的段里、又只对上孤零零这一个字：多半是它（拆段剩下的一个字），也可能只是
    /// 碰巧一样。不拿它硬要求什么，也不因为它说圈的头尾不准。
    Lone(usize),
}

impl Way {
    /// 可以是旧的哪几个。
    pub(super) fn olds(&self) -> &[usize] {
        match self {
            Self::Same(one) | Self::Lone(one) => std::slice::from_ref(one),
            Self::New => &[],
            Self::Open(all, _) => all,
        }
    }

    /// 可以是新写的。
    pub(super) fn fresh(&self) -> bool {
        matches!(self, Self::New | Self::Open(_, true) | Self::Lone(_))
    }
}

/// 一段认自己原来那一段的字，算这么多分；别的来历算一分。先比认回自己的字多不多，一样多再比别的。
const OWN: u64 = 1 << 32;

/// 中间要逐格算的那一块最多这么大。再大的不算，当说不准。
const CELLS: usize = 1 << 20;

/// `new` 的每一个字。太长算不了的没有。
pub(super) fn ways<T: PartialEq>(old: &[T], new: &[T]) -> Option<Vec<Way>> {
    ways_with(
        old.len(),
        new.len(),
        |one, two| u64::from(old[one] == new[two]),
        1,
    )
}

/// 旧的有 `olds` 个、新的有 `news` 个。`weight` 说旧的第几个和新的第几个配上算几分：配不上的零分，来历更说得通的
/// 分高，最高 `top` 分。总分最高的对法才算数。
pub(super) fn ways_with(
    olds: usize,
    news: usize,
    weight: impl Fn(usize, usize) -> u64,
    top: u64,
) -> Option<Vec<Way>> {
    // 两头一样、又是最说得通的那种配法的，先放一边。
    let same = |one: usize, two: usize| weight(one, two) == top;
    let room = olds.min(news);
    let head = (0..room).take_while(|&at| same(at, at)).count();
    let tail = (0..room - head)
        .take_while(|&at| same(olds - 1 - at, news - 1 - at))
        .count();
    if head == olds && head == news {
        return Some((0..head).map(Way::Same).collect());
    }
    // 两头一样的字多半就是原来那几个，可挨着改动的那几个不一定：删掉的是“乙乙”里的哪一个，往两头多看几个字才知道。
    // 多看的那几个里最外头的都认准了，再往外就不会变；不然再多看一倍。
    let mut pad = (olds - head - tail).max(news - head - tail) + 2;
    loop {
        let (left, right) = (pad.min(head), pad.min(tail));
        let from = head - left;
        let (n, m) = (olds - tail + right - from, news - tail + right - from);
        if (n + 1).saturating_mul(m + 1) > CELLS {
            return None;
        }
        let found = inner(n, m, |one, two| weight(one + from, two + from));
        let firm = |at: usize, with: usize| found[at] == Way::Same(with);
        let guard = 2;
        let front = left == head || (0..guard.min(left)).all(|at| firm(at, at));
        let back = right == tail || (0..guard.min(right)).all(|at| firm(m - 1 - at, n - 1 - at));
        if !(front && back) {
            pad *= 2;
            continue;
        }
        let mut out: Vec<Way> = (0..from).map(Way::Same).collect();
        out.extend(found.into_iter().map(|one| match one {
            Way::Same(at) => Way::Same(at + from),
            Way::Lone(at) => Way::Lone(at + from),
            Way::New => Way::New,
            Way::Open(all, fresh) => {
                Way::Open(all.into_iter().map(|at| at + from).collect(), fresh)
            }
        }));
        let rest = news - out.len();
        out.extend((0..rest).map(|at| Way::Same(olds - rest + at)));
        return Some(out);
    }
}

/// 整块逐格算。
fn inner(n: usize, m: usize, weight: impl Fn(usize, usize) -> u64) -> Vec<Way> {
    let wide = m + 1;
    // 前 i 个和前 j 个最多得几分；从第 i 个起和从第 j 个起最多得几分。
    let mut front = vec![0_u64; (n + 1) * wide];
    for i in 0..n {
        for j in 0..m {
            let skip = front[i * wide + j + 1].max(front[(i + 1) * wide + j]);
            front[(i + 1) * wide + j + 1] = match weight(i, j) {
                0 => skip,
                gain => skip.max(front[i * wide + j] + gain),
            };
        }
    }
    let mut back = vec![0_u64; (n + 1) * wide];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let skip = back[(i + 1) * wide + j].max(back[i * wide + j + 1]);
            back[i * wide + j] = match weight(i, j) {
                0 => skip,
                gain => skip.max(back[(i + 1) * wide + j + 1] + gain),
            };
        }
    }
    let most = front[n * wide + m];
    (0..m)
        .map(|j| {
            let with = |i: &usize| match weight(*i, j) {
                0 => false,
                gain => front[i * wide + j] + gain + back[(i + 1) * wide + j + 1] == most,
            };
            let olds: Vec<usize> = (0..n).filter(with).collect();
            // 不配这一个，别的照样得那么多分。
            let fresh = (0..=n).any(|i| front[i * wide + j] + back[i * wide + j + 1] == most);
            match (&olds[..], fresh) {
                ([], _) => Way::New,
                ([one], false) => Way::Same(*one),
                _ => Way::Open(olds, fresh),
            }
        })
        .collect()
}

/// 采纳了的插入字落在稿面的哪里，只认最硬的一种：那条建议的位置是认准的，紧挨在它前面的正是那几个字，这几个字
/// 又都可以是新来的（`fresh`），也没有另一笔采纳了的来争。`marks`：各在现稿第几段、到第几个字以前为止、是哪几个字。
/// 返回现稿第几段的第几个字。
pub(super) fn landed(
    new: &[&str],
    marks: &[(usize, usize, &str)],
    fresh: impl Fn(usize, usize) -> bool,
) -> HashSet<(usize, usize)> {
    let mut claims: HashMap<(usize, usize), usize> = HashMap::new();
    let mut found: Vec<Vec<(usize, usize)>> = Vec::new();
    for &(current, end, words) in marks {
        let text: Vec<char> = new
            .get(current)
            .map_or_else(Vec::new, |one| one.chars().collect());
        let words: Vec<char> = words.chars().collect();
        let from = end
            .checked_sub(words.len())
            .filter(|_| end <= text.len() && !words.is_empty());
        let all = from.filter(|from| text[*from..end] == words[..]);
        let all = all.filter(|from| (*from..end).all(|at| fresh(current, at)));
        let all: Vec<(usize, usize)> = all.map_or_else(Vec::new, |from| {
            (from..end).map(|at| (current, at)).collect()
        });
        for one in &all {
            *claims.entry(*one).or_default() += 1;
        }
        found.push(all);
    }
    let alone = |all: &&Vec<(usize, usize)>| all.iter().all(|one| claims[one] == 1);
    found.iter().filter(alone).flatten().copied().collect()
}

/// 现稿的每个字是原件稿面的哪一个字，光照段号的来历和字来认，不看谁排了什么。
///
/// 没改的段不用比。改过的段只和自己原来那一段比，再加上旁边没了着落的段（并进来的、删掉的）；新段（拆出来的、
/// 新写的）和左右都比。挪过地方的段单独和自己原来那一段比。
pub(super) struct Kin {
    /// 原件稿面的每一段从第几个字起，连着数。
    pub starts: Vec<usize>,
    /// 现稿每一段的每个字；所在的那一组太长、算不了的没有。
    pub ways: Vec<Option<Vec<Way>>>,
    /// 不偏向“一段先认自己原来那一段的字”时的对法，只拿来看圈的头尾说不说得准：拆段、并段的接口上有相同的字，
    /// 留在这一段的是哪一个、去了那一段的是哪一个分不出来。和 `ways` 一样的那些段没有。
    even: Vec<Option<Vec<Way>>>,
}

impl Kin {
    /// `base_of`：现稿的每一段原来是原件稿面的第几段。
    pub(super) fn new(old: &[&str], new: &[&str], base_of: &[Option<usize>]) -> Self {
        Self::with(old, new, base_of, &|_| false)
    }

    /// `stirred`：现稿的这一段里知道有字动过（采纳过作者插的字），字和原来一样也不算没改，照样和旁边的段一起比。
    pub(super) fn with(
        old: &[&str],
        new: &[&str],
        base_of: &[Option<usize>],
        stirred: &dyn Fn(usize) -> bool,
    ) -> Self {
        let letters = |all: &[&str]| -> Vec<Vec<char>> {
            all.iter().map(|one| one.chars().collect()).collect()
        };
        let (old, new) = (letters(old), letters(new));
        let mut starts = Vec::with_capacity(old.len() + 1);
        let mut count = 0;
        for one in &old {
            starts.push(count);
            count += one.len();
        }
        starts.push(count);
        let mut ways: Vec<Option<Vec<Way>>> = vec![None; new.len()];
        let mut even: Vec<Option<Vec<Way>>> = vec![None; new.len()];
        let whole = |laid: usize| (starts[laid]..starts[laid + 1]).map(Way::Same).collect();
        // 先后没乱的那些段。
        let owned: Vec<(usize, usize)> = (base_of.iter().enumerate())
            .filter_map(|(current, laid)| Some((current, (*laid)?)))
            .collect();
        let steady = rising(&owned);
        let loose = loose(&owned);
        let mut taken = vec![false; old.len()];
        let mut moved = vec![false; new.len()];
        for (nth, &(current, laid)) in owned.iter().enumerate() {
            taken[laid] = true;
            moved[current] = !steady[nth];
            if old[laid] == new[current] && !stirred(current) {
                ways[current] = Some(whole(laid));
            } else if !steady[nth] {
                // 挪过地方又改过字的。
                let found = super::ways::ways(&old[laid], &new[current]);
                ways[current] = found.map(|all| shifted(all, |at| starts[laid] + at));
            }
        }
        // 剩下的照先后一组一组比：前后两段都各有着落、又正好挨着的，中间断开。
        let steady: Vec<(usize, usize)> = (owned.iter().copied().enumerate())
            .filter(|(nth, _)| steady[*nth])
            .map(|one| one.1)
            .collect();
        let settled: Vec<bool> = ways.iter().map(Option::is_some).collect();
        let mut group = |currents: Range<usize>, laids: Range<usize>| {
            let news: Vec<usize> = currents.filter(|at| !settled[*at] && !moved[*at]).collect();
            if news.is_empty() {
                return;
            }
            let free =
                |laid: &usize| !taken[*laid] || news.iter().any(|at| base_of[*at] == Some(*laid));
            let olds: Vec<usize> = laids.filter(free).collect();
            let spread = |all: &[usize], texts: &[Vec<char>]| -> Vec<(usize, usize)> {
                let each = all
                    .iter()
                    .flat_map(|&at| (0..texts[at].len()).map(move |nth| (at, nth)));
                each.collect()
            };
            let (a, b) = (spread(&olds, &old), spread(&news, &new));
            // 一段先认自己原来那一段的字；没了着落的段里的字谁都可以认，新段里的字哪里来的都行，都排在后面；
            // 别的段自己的字不许来认。
            let weight = |one: usize, two: usize| {
                let ((laid, at), (current, nth)) = (a[one], b[two]);
                match (old[laid][at] == new[current][nth], base_of[current]) {
                    (false, _) => 0,
                    (true, Some(own)) if own == laid => OWN,
                    (true, Some(_)) if taken[laid] => 0,
                    (true, _) => 1,
                }
            };
            let found = ways_with(a.len(), b.len(), weight, OWN);
            let place = |at: usize| starts[a[at].0] + a[at].1;
            let Some(mut found) = found else {
                return;
            };
            // 不是自己那一段的字，孤零零一个对上的可能只是碰巧一样：原件的一段在现稿的一段里对上两个以上的才认准。
            let mut pairs: HashMap<(usize, usize), usize> = HashMap::new();
            let cross = |nth: usize, way: &Way| match way {
                Way::Same(one) if weight(*one, nth) < OWN => Some((a[*one].0, b[nth].0)),
                _ => None,
            };
            for (nth, way) in found.iter().enumerate() {
                if let Some(pair) = cross(nth, way) {
                    *pairs.entry(pair).or_default() += 1;
                }
            }
            let lone: Vec<usize> = (0..found.len())
                .filter(|&nth| cross(nth, &found[nth]).is_some_and(|pair| pairs[&pair] < 2))
                .collect();
            for nth in lone {
                if let Way::Same(one) = found[nth] {
                    found[nth] = Way::Lone(one);
                }
            }
            // 同样是孤零零一个字，只是那边有两个一样的、说不出对的是哪一个：也可能只是碰巧一样，是新写的。
            for nth in 0..found.len() {
                let chance = match &found[nth] {
                    Way::Open(all, false) => all.iter().all(|one| {
                        let pair = (a[*one].0, b[nth].0);
                        weight(*one, nth) < OWN && pairs.get(&pair).copied().unwrap_or_default() < 2
                    }),
                    _ => false,
                };
                if let (true, Way::Open(_, fresh)) = (chance, &mut found[nth]) {
                    *fresh = true;
                }
            }
            let mut found = shifted(found, place);
            for &current in news.iter().rev() {
                let size = new[current].len();
                ways[current] = Some(found.split_off(found.len() - size));
            }
            // 只有一段对一段的，没有别的段的字可认，两种算法一样。
            if olds.len() < 2 && news.len() < 2 {
                return;
            }
            let plain = |one: usize, two: usize| u64::from(weight(one, two) > 0);
            let Some(found) = ways_with(a.len(), b.len(), plain, 1) else {
                return;
            };
            let mut found = shifted(found, place);
            for &current in news.iter().rev() {
                let size = new[current].len();
                even[current] = Some(found.split_off(found.len() - size));
            }
        };
        let (mut current, mut laid) = (0, 0);
        for (nth, &(next, with)) in steady.iter().enumerate() {
            // 这一段已经认完了（没改），或者前面紧挨着的那一段也有着落：到这里为止是一组。
            let apart = settled[next]
                || nth > 0 && steady[nth - 1] == (next.wrapping_sub(1), with.wrapping_sub(1));
            if !apart {
                continue;
            }
            group(current..next, laid..with);
            (current, laid) = (next, with);
        }
        group(current..new.len(), laid..old.len());
        // 几段换过先后、说不出挪的是哪一段的（挪这一段也行、挪那一段也行）：算它没挪的那一段要是又改过字，旁边新段里
        // 的字是不是它的就说不准。单拿它和自己原来那一段比一遍，圈的头尾照这一遍也说得准才算准。
        // 这样一段单比时说不准的那几个旧字，是哪一段的。
        let mut shaky: Vec<(usize, usize)> = Vec::new();
        for (nth, &(current, laid)) in owned.iter().enumerate() {
            if loose[nth] && !moved[current] && old[laid] != new[current] {
                let found = super::ways::ways(&old[laid], &new[current]);
                even[current] = found.map(|all| shifted(all, |at| starts[laid] + at));
                let unsure = even[current].iter().flatten();
                let unsure = unsure.filter(|one| matches!(one, Way::Open(..)));
                shaky.extend(unsure.flat_map(|one| one.olds().iter().map(|old| (current, *old))));
                // 两遍说的不是同一个字的，哪一遍也不算数。
                if let (Some(group), Some(alone)) = (ways[current].as_mut(), even[current].as_ref())
                {
                    for (one, two) in group.iter_mut().zip(alone) {
                        if one != two {
                            let mut olds: Vec<usize> = one.olds().to_vec();
                            olds.extend(two.olds());
                            olds.sort_unstable();
                            olds.dedup();
                            *one = Way::Open(olds, true);
                        }
                    }
                }
            }
        }
        // 别的段认了这样一段的字的，也跟着说不准：照另一种挪法，那几个字还在它自己那一段里。
        for (current, all) in ways.iter_mut().enumerate() {
            let Some(all) = all else { continue };
            for one in all.iter_mut() {
                let theirs = |old: &usize| {
                    shaky
                        .iter()
                        .any(|(owner, one)| *owner != current && one == old)
                };
                if let Way::Same(old) | Way::Lone(old) = one
                    && theirs(old)
                {
                    *one = Way::Open(vec![*old], true);
                }
            }
        }
        Self { starts, ways, even }
    }

    /// 同 [`Kin::new`]，只是现稿里 `skip` 说的那几个字（第几段的第几个）知道是后来落进稿面的（采纳了的插入字），
    /// 不拿去认原件的字：别的字认完了，它们照新写的算。相同的字里夹着这样一个，剩下的才认得准。
    pub(super) fn skipping(
        old: &[&str],
        new: &[&str],
        base_of: &[Option<usize>],
        skip: impl Fn(usize, usize) -> bool,
    ) -> Self {
        let kept: Vec<String> = (new.iter().enumerate())
            .map(|(current, text)| {
                let all = text.chars().enumerate();
                all.filter(|one| !skip(current, one.0))
                    .map(|one| one.1)
                    .collect()
            })
            .collect();
        let texts: Vec<&str> = kept.iter().map(|one| &**one).collect();
        let mut kin = Self::new(old, &texts, base_of);
        let spread = |all: &mut Vec<Option<Vec<Way>>>| {
            for (current, ways) in all.iter_mut().enumerate() {
                let Some(found) = ways.take() else { continue };
                let mut found = found.into_iter();
                let count = new[current].chars().count();
                let each = (0..count).map(|at| match skip(current, at) {
                    true => Way::New,
                    false => found.next().unwrap_or(Way::New),
                });
                *ways = Some(each.collect());
            }
        };
        spread(&mut kin.ways);
        spread(&mut kin.even);
        kin
    }

    /// 现稿第几段的第几个字可以是新来的：照哪一种对法看可以，都算。
    pub(super) fn fresh(&self, (current, at): (usize, usize)) -> bool {
        let even = self.even.get(current).and_then(Option::as_ref);
        self.way((current, at)).is_none_or(Way::fresh)
            || even.and_then(|all| all.get(at)).is_some_and(Way::fresh)
    }

    /// 现稿第几段的第几个字。
    pub(super) fn way(&self, (current, at): (usize, usize)) -> Option<&Way> {
        self.ways.get(current)?.as_ref()?.get(at)
    }

    /// 原件稿面上连着数的第 `circle` 那几个字里，现在还在、又认得准的：各在现稿第几段的第几个。
    pub(super) fn homes(&self, circle: &Range<usize>) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        for (current, ways) in self.ways.iter().enumerate() {
            let Some(ways) = ways else { continue };
            let apart = |way: Option<&Way>, before: bool| match way {
                Some(Way::Same(at)) if before => *at < circle.start,
                Some(Way::Same(at)) => *at >= circle.end,
                _ => false,
            };
            let unchanged = (ways.first().zip(ways.last())).is_some_and(|(one, two)| {
                matches!((one, two), (Way::Same(one), Way::Same(two)) if two - one + 1 == ways.len())
            });
            if unchanged && (apart(ways.last(), true) || apart(ways.first(), false)) {
                continue;
            }
            let mine = |way: &Way| matches!(way, Way::Same(at) if circle.contains(at));
            out.extend(
                (0..ways.len())
                    .filter(|at| mine(&ways[*at]))
                    .map(|at| (current, at)),
            );
        }
        out
    }

    /// 原件稿面上连着数的第 `circle` 那几个字，现在头一个、末一个落在哪里，是不是哪种对法都一样。有相同的字、删掉的
    /// 是圈里的还是圈外的分不出来，就不一样。`base_of` 同 [`Kin::new`]：算不了的那几段，原来的字在这里面的也算说不准。
    pub(super) fn steady(&self, circle: &Range<usize>, base_of: &[Option<usize>]) -> bool {
        // 两种对法各自说得准，说的还得是同一处：一种说圈着的字留在这一段，另一种说去了旁边的新段，也是说不准。
        match (
            self.steady_by(circle, base_of, false),
            self.steady_by(circle, base_of, true),
        ) {
            (Some(one), Some(two)) => one == two,
            _ => false,
        }
    }

    /// `even`：照不偏向自己那一段的对法看。说得准的，返回圈着的字现在头一个、末一个在现稿的哪里（一个也不在的没有）。
    fn steady_by(
        &self,
        circle: &Range<usize>,
        base_of: &[Option<usize>],
        even: bool,
    ) -> Option<Option<[(usize, usize); 2]>> {
        let (mut first, mut last) = (None, None);
        let mut ends: Option<[(usize, usize); 2]> = None;
        for (current, ways) in self.ways.iter().enumerate() {
            let ways = match self.even[current].as_ref().filter(|_| even) {
                Some(even) => Some(even),
                None => ways.as_ref(),
            };
            let Some(ways) = ways else {
                let Some(laid) = base_of[current] else {
                    continue;
                };
                if self.starts[laid] < circle.end && circle.start < self.starts[laid + 1] {
                    return None;
                }
                continue;
            };
            // 整段没改、没挪的最多，先看头尾。
            let apart = |way: Option<&Way>, before: bool| match way {
                Some(Way::Same(at)) if before => *at < circle.start,
                Some(Way::Same(at)) => *at >= circle.end,
                _ => false,
            };
            let unchanged = (ways.first().zip(ways.last())).is_some_and(|(one, two)| {
                matches!((one, two), (Way::Same(one), Way::Same(two)) if two - one + 1 == ways.len())
            });
            if unchanged && (apart(ways.last(), true) || apart(ways.first(), false)) {
                continue;
            }
            for (at, way) in ways.iter().enumerate() {
                if way.olds().iter().any(|at| circle.contains(at)) {
                    let known = matches!(way, Way::Lone(_)) || !way.fresh();
                    let sure = known && way.olds().iter().all(|at| circle.contains(at));
                    first.get_or_insert(sure);
                    last = Some(sure);
                    ends = Some([ends.map_or((current, at), |one| one[0]), (current, at)]);
                }
            }
        }
        (first.unwrap_or(true) && last.unwrap_or(true)).then_some(ends)
    }
}

/// 换成连着数的。
fn shifted(all: Vec<Way>, to: impl Fn(usize) -> usize) -> Vec<Way> {
    let each = all.into_iter().map(|one| match one {
        Way::Same(at) => Way::Same(to(at)),
        Way::Lone(at) => Way::Lone(to(at)),
        Way::New => Way::New,
        Way::Open(all, fresh) => Way::Open(all.into_iter().map(&to).collect(), fresh),
    });
    each.collect()
}

/// 一串对子照前一个数已经排好，后一个数里挑最长的一串越来越大的：挑上的是真。
fn rising(all: &[(usize, usize)]) -> Vec<bool> {
    // 长度是几的一串，末一个最小的是第几个对子；每个对子前面接的是哪一个。
    let mut tails: Vec<usize> = Vec::new();
    let mut before: Vec<Option<usize>> = vec![None; all.len()];
    for (nth, one) in all.iter().enumerate() {
        let at = tails.partition_point(|&tail| all[tail].1 < one.1);
        before[nth] = at.checked_sub(1).map(|at| tails[at]);
        match tails.get_mut(at) {
            Some(tail) => *tail = nth,
            None => tails.push(nth),
        }
    }
    let mut kept = vec![false; all.len()];
    let mut next = tails.last().copied();
    while let Some(nth) = next {
        kept[nth] = true;
        next = before[nth];
    }
    kept
}

/// 同样一串对子里，可以算挪过、也可以算没挪过的那些：在某一串最长的里面，又不是每一串最长的里面都有它。
fn loose(all: &[(usize, usize)]) -> Vec<bool> {
    // 到每一个为止最长是几。
    fn lengths(values: impl Iterator<Item = isize>) -> Vec<usize> {
        let mut tails: Vec<isize> = Vec::new();
        let mut out = Vec::new();
        for one in values {
            let at = tails.partition_point(|&tail| tail < one);
            match tails.get_mut(at) {
                Some(tail) => *tail = one,
                None => tails.push(one),
            }
            out.push(at + 1);
        }
        out
    }
    let ends = lengths(all.iter().map(|one| one.1 as isize));
    let mut starts = lengths(all.iter().rev().map(|one| -(one.1 as isize)));
    starts.reverse();
    let most = ends.iter().copied().max().unwrap_or_default();
    let some = |nth: usize| ends[nth] + starts[nth] - 1 == most;
    let mut count = vec![0_usize; most + 1];
    for nth in (0..all.len()).filter(|nth| some(*nth)) {
        count[ends[nth]] += 1;
    }
    (0..all.len())
        .map(|nth| some(nth) && count[ends[nth]] > 1)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{Kin, Way, ways};

    fn of(old: &str, new: &str) -> Vec<Way> {
        let letters = |one: &str| one.chars().collect::<Vec<_>>();
        ways(&letters(old), &letters(new)).unwrap()
    }

    /// 没有相同的字的，添、删、换都认得准。
    #[test]
    fn distinct_letters_are_always_told_apart() {
        assert_eq!(of("甲乙丙", "甲乙丙"), [0, 1, 2].map(Way::Same));
        assert_eq!(
            of("甲乙丙丁", "甲子丙"),
            [Way::Same(0), Way::New, Way::Same(2)]
        );
        assert_eq!(of("甲乙", "丙丁"), [Way::New, Way::New]);
    }

    /// 两个一样的字删掉一个，留下的是哪一个说不准；离得远的字不受牵连。
    #[test]
    fn one_of_two_twins_gone_leaves_the_other_open() {
        let found = of("子丑甲乙乙丙寅卯", "子丑甲乙丙寅卯");
        assert_eq!(found[2], Way::Same(2));
        assert_eq!(found[3], Way::Open(vec![3, 4], false));
        assert_eq!(found[4], Way::Same(5));
        assert_eq!(found[0], Way::Same(0));
        assert_eq!(found[6], Way::Same(7));
    }

    /// 旁边添了一个一样的字，哪一个是新写的说不准。
    #[test]
    fn a_twin_typed_beside_is_open_too() {
        let found = of("甲乙丙", "甲乙乙丙");
        assert_eq!(found[1], Way::Open(vec![1], true));
        assert_eq!(found[2], Way::Open(vec![1], true));
        assert_eq!(found[3], Way::Same(2));
    }

    /// 一长串一样的字里删掉一个，整串都说不准，串外头的照样认得准。
    #[test]
    fn a_long_run_of_twins_is_open_to_its_very_ends() {
        let old = format!("首{}尾", "甲".repeat(40));
        let new = format!("首{}尾", "甲".repeat(39));
        let found = of(&old, &new);
        assert_eq!(found[0], Way::Same(0));
        assert_eq!(found[40], Way::Same(41));
        assert!((1..40).all(|at| matches!(found[at], Way::Open(..))));
    }

    /// 没改的段整段认得；并进来的段里的字认得；别的段里碰巧一样的字不认。
    #[test]
    fn paragraphs_are_told_by_where_they_came_from() {
        // 第 1 段删了“乙”，第 2 段开头添了“乙”：不是搬过去的。第 3 段并到了第 2 段后面。
        let old = ["首段", "甲乙", "丙丁", "戊己", "末段"];
        let new = ["首段", "甲", "乙丙丁戊己", "末段"];
        let kin = Kin::new(&old, &new, &[Some(0), Some(1), Some(2), Some(4)]);
        assert_eq!(kin.way((0, 1)), Some(&Way::Same(1)));
        assert_eq!(kin.way((1, 0)), Some(&Way::Same(2)));
        assert_eq!(kin.way((2, 0)), Some(&Way::New));
        assert_eq!(kin.way((2, 1)), Some(&Way::Same(4)));
        assert_eq!(kin.way((2, 3)), Some(&Way::Same(6)));
        assert_eq!(kin.way((2, 4)), Some(&Way::Same(7)));
        assert_eq!(kin.way((3, 0)), Some(&Way::Same(8)));
    }

    /// 拆出来的新段里的字是原来那一段的；挪了地方又改了字的段和自己原来那一段比。
    #[test]
    fn a_split_or_moved_paragraph_keeps_its_letters() {
        let old = ["甲乙丙丁", "子丑寅", "末段"];
        let new = ["子寅", "甲乙", "丙丁", "末段"];
        let kin = Kin::new(&old, &new, &[Some(1), Some(0), None, Some(2)]);
        assert_eq!(kin.way((0, 1)), Some(&Way::Same(6)));
        assert_eq!(kin.way((1, 1)), Some(&Way::Same(1)));
        assert_eq!(kin.way((2, 0)), Some(&Way::Same(2)));
        assert_eq!(kin.way((2, 1)), Some(&Way::Same(3)));
    }

    /// 圈着“甲乙”、后面还有一个“乙”，删掉一个“乙”：圈的末一个字落在哪里说不准。删的是别处的字就说得准。
    #[test]
    fn a_circle_is_steady_unless_a_twin_sits_on_its_edge() {
        let old = ["首段", "前甲乙乙丙", "末段"];
        let base = [Some(0), Some(1), Some(2)];
        let circle = 3..5;
        let after =
            |text: &str| Kin::new(&old, &["首段", text, "末段"], &base).steady(&circle, &base);
        assert!(after("前甲乙乙丙"));
        assert!(!after("前甲乙丙"));
        assert!(after("甲乙乙丙"));
        assert!(after("前甲乙乙"));
        assert!(!after("前甲乙乙乙丙"));
        assert!(after("前甲子乙乙丙"));
        // 圈着的字全没了的，没有说不准的。
        assert!(after("前丙"));
    }

    /// 两段并成一段，后一段里有和前一段末尾一样的字：前一段自己的字照样认得准，不给后面一样的字带成说不准。
    #[test]
    fn a_merged_paragraph_keeps_its_own_letters_sure() {
        let old = ["首", "是于得年的水水", "雾间水了，", "尾"];
        let new = ["首", "是于得年的水水雾间水雾，", "尾"];
        for base in [[Some(0), Some(1), Some(3)], [Some(0), Some(2), Some(3)]] {
            let kin = Kin::new(&old, &new, &base);
            let found = kin.ways[1].as_ref().unwrap();
            let wanted: Vec<Way> = (1..11)
                .map(Way::Same)
                .chain([Way::New, Way::Same(12)])
                .collect();
            assert_eq!(*found, wanted, "{base:?}");
        }
    }

    /// 一段抄了一份贴在前面，原段又改了一个字：原段的字还是原段的，抄的那一份都是新写的。
    #[test]
    fn a_pasted_copy_does_not_take_the_letters_of_its_source() {
        let kin = Kin::new(
            &["首", "潮水。", "尾"],
            &["首", "潮水。", "潮汐。", "尾"],
            &[Some(0), None, Some(1), Some(2)],
        );
        assert_eq!(
            kin.ways[2],
            Some(vec![Way::Same(1), Way::New, Way::Same(3)])
        );
        assert_eq!(kin.ways[1], Some(vec![Way::New; 3]));
    }

    /// 圈着的末一个字拆到新的一段里去了，新段只有这一个字：多半就是它，不硬要求，也不因此说圈的头尾不准。
    #[test]
    fn a_single_letter_split_off_is_likely_but_not_demanded() {
        let base = [Some(0), Some(1), None, Some(2)];
        let kin = Kin::new(&["首", "甲乙丙", "尾"], &["首", "甲乙", "丙", "尾"], &base);
        assert_eq!(kin.ways[2], Some(vec![Way::Lone(3)]));
        assert!(kin.steady(&(2..4), &base));
        assert_eq!(kin.homes(&(2..4)), [(1, 1)]);
    }

    /// 重复的一截删掉一份（甲乙甲乙 → 甲乙），哪一份都可能。
    #[test]
    fn a_repeated_piece_is_open_as_a_whole() {
        let found = of("首甲乙甲乙尾", "首甲乙尾");
        assert_eq!(found[1], Way::Open(vec![1, 3], false));
        assert_eq!(found[2], Way::Open(vec![2, 4], false));
        assert_eq!(found[3], Way::Same(5));
    }
}
