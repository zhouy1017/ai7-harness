//! 段界也是证据。检查“挪来了同文”和“在原处改过”的竞争解释，
//! 以及一个短段被误算进邻段的情形。证据冲突时只添候选，不发段号。

use crate::{
    align::{Group, Ties},
    diff::matching,
    like::{Item, most_in_common, same_in_order},
    tuning::{
        COINCIDENCE_CHARS, EXACT_DIFF_WORK, MOVED_LEAD_PERCENT, MOVED_PERCENT, SHORT_GAP,
        STREAM_LIMIT,
    },
};

/// 在连续文字里逐字比。None 是一个段界，与正文中的任意字符都不同。
/// 只在可疑位置开小窗，避免全书相似度低时做平方次比较。
pub(crate) fn in_order(left: [&Item; 2], right: [&Item; 2]) -> Option<[usize; 2]> {
    let stream = |[a, b]: [&Item; 2]| {
        a.key()[a.key().len().saturating_sub(STREAM_LIMIT)..]
            .iter()
            .copied()
            .map(Some)
            .chain([None])
            .chain(b.key().iter().take(STREAM_LIMIT).copied().map(Some))
            .collect::<Vec<_>>()
    };
    crate::like::count_work(1);
    let (a, b) = (stream(left), stream(right));
    let mut kept = [0, 0];
    let mut seam = false;
    for (i, j, n) in matching(&a, &b) {
        for t in i..i + n {
            if a[t].is_none() {
                seam = true;
            } else if (t < left[0].words().min(STREAM_LIMIT))
                == (j + t - i < right[0].words().min(STREAM_LIMIT))
            {
                kept[usize::from(t > left[0].words().min(STREAM_LIMIT))] += 1;
            }
        }
    }
    seam.then_some(kept)
}

struct Index {
    old: Vec<Option<usize>>,
    occupied_old: Vec<bool>,
    occupied_new: Vec<bool>,
}
impl Index {
    fn new(groups: &[Group], old: usize, new: usize) -> Self {
        let mut index = Self {
            old: vec![None; old],
            occupied_old: vec![false; old],
            occupied_new: vec![false; new],
        };
        for g in groups {
            index.occupied_old[g.old.clone()].fill(true);
            index.occupied_new[g.new.clone()].fill(true);
            if g.old.len() == 1 && g.new.len() == 1 {
                index.old[g.old.start] = Some(g.new.start);
            }
        }
        index
    }
}

/// 从两边各自的邻段估候选，中间可能另有增删，两个估计不能共用一个位移量。
fn proposals(places: &[Option<usize>], at: usize, target: usize) -> [Option<usize>; 4] {
    let mut guesses = [
        at.checked_sub(1).and_then(|k| places[k]).map(|k| k + 1),
        places
            .get(at + 1)
            .copied()
            .flatten()
            .and_then(|p| p.checked_sub(1)),
        Some(at),
        target.checked_sub(places.len() - at),
    ];
    for p in 1..guesses.len() {
        if guesses[..p].contains(&guesses[p]) {
            guesses[p] = None;
        }
    }
    guesses
}

fn common(size: usize) -> usize {
    (MOVED_PERCENT * size)
        .div_ceil(100)
        .min(size.saturating_sub(1))
        .max(1)
}

/// 用较长一侧作分母。除了一个连续改动，也保留分散换字的解释。
fn close(a: &Item, b: &Item) -> bool {
    let needed = common(a.words().max(b.words()));
    if a.words().min(b.words()) < needed
        || a.most_shared(b) < needed
        || most_in_common(a, b) < needed
    {
        return false;
    }
    // 只用于排除原处改字的可能性。极长的段即使没法在预算内逐字比完，
    // 只要不能排除就留下这种解释，不能把没查完当作排除证据。
    a.words().saturating_mul(b.words()) > EXACT_DIFF_WORK
        || same_in_order(&mut None, a, b, needed).is_some()
}

fn witnessed(
    old: &[Item],
    new: &[Item],
    i: usize,
    j: usize,
    h: usize,
    sites: &[Option<usize>],
) -> bool {
    [i.checked_sub(1), Some(i + 1)]
        .into_iter()
        .flatten()
        .any(|p| {
            if p >= old.len() {
                return false;
            }
            let Some(q) = sites[p] else { return false };
            let local = if p < i { h.checked_sub(1) } else { Some(h + 1) };
            q + i == j + p
                && old[p].key() == new[q].key()
                && !close(&old[i], &old[p])
                && !local
                    .and_then(|r| new.get(r))
                    .is_some_and(|here| close(&old[p], here))
        })
}

/// 如果两行高度相似，改动也都发生在同一批字段里，
/// 围绕编号的稀有四字就不能独自证明挪动。字段变长时同样如此。
fn same_fields(a: &Item, b: &Item, c: &Item, d: &Item) -> bool {
    if a.words() != c.words()
        || b.words() != d.words()
        || a.words().min(b.words()) < COINCIDENCE_CHARS
        || !close(a, b)
        || !close(c, d)
    {
        return false;
    }

    // 模板里还可能有东、西两种文字隔行出现。要核对改动的布局，
    // 不能要求两行中未改过的文字也一字不差。
    // 只看改动的形状会让相差两成的两段真换位也被拦住。
    if a.words().max(b.words()) > STREAM_LIMIT {
        return true;
    }
    let layout = matching(a.key(), b.key());
    if layout != matching(c.key(), d.key()) {
        return false;
    }
    let differing = a.key().iter().zip(c.key()).filter(|(x, y)| x != y).count();
    if differing <= 2 || differing * 100 <= a.words() * MOVED_LEAD_PERCENT {
        return true;
    }
    // 若照原位改字反而更少，同一编号不能证明原文挪来了。
    let kept = |segments: &[(usize, usize, usize)]| segments.iter().map(|t| t.2).sum::<usize>();
    kept(&layout) >= kept(&matching(a.key(), d.key()))
}

/// 一段只有这一处字字相同，也可能由另一处改来。原处的文字、段界与挪动的
/// 线索都能说通时，两种去向都留下。同一模板改了三行，不能让其中两行互证。
pub(crate) fn alternatives(old: &[Item], new: &[Item], pairs: &[Option<usize>], ties: &mut Ties) {
    let mut reverse = vec![None; new.len()];
    for (i, &p) in pairs.iter().enumerate() {
        if let Some(j) = p {
            reverse[j] = Some(i);
        }
    }
    for (i, &place) in pairs.iter().enumerate() {
        let Some(j) = place else { continue };
        if old[i].words() < 2 || new[j].words() < 2 {
            continue;
        }
        let hs = proposals(pairs, i, new.len());
        let ks = proposals(&reverse, j, old.len());
        let other = |x| i.checked_add(j)?.checked_sub(x);
        let guesses = hs
            .into_iter()
            .flatten()
            .flat_map(|h| {
                ks.into_iter()
                    .chain([other(h).filter(|k| !ks.contains(&Some(*k)))])
                    .flatten()
                    .map(move |k| (h, k))
            })
            .chain(
                ks.into_iter()
                    .flatten()
                    .filter_map(|k| Some((other(k).filter(|h| !hs.contains(&Some(*h)))?, k))),
            );
        for (h, k) in guesses {
            if h == j
                || k == i
                || h >= new.len()
                || k >= old.len()
                || (i < k) != (h < j)
                || old[k].words() < 2
                || new[h].words() < 2
                || old[i].key() == new[h].key()
                || old[k].key() == new[j].key()
                || !(if old[i].key() == new[j].key() {
                    close(&old[i], &new[h]) && close(&old[k], &new[j])
                } else {
                    same_fields(&old[i], &new[h], &old[k], &new[j])
                })
            {
                continue;
            }
            // 邻段自己的原位解释也说得通时，两段不能互作旁证。
            if witnessed(old, new, i, j, h, pairs) {
                continue;
            }
            let left = [&old[i.min(k)], &old[i.max(k)]];
            let right = [&new[h.min(j)], &new[h.max(j)]];
            // 超长段只作线性的首尾核对，不把整段交给最坏为平方级的比对。
            if left.iter().chain(&right).all(|x| x.words() <= STREAM_LIMIT)
                && !in_order(left, right).is_some_and(|counts| {
                    (0..2).all(|p| counts[p] >= common(left[p].words().max(right[p].words())))
                })
            {
                continue;
            }
            ties.tie([i, k], [h, j]);
            break;
        }
    }
}
fn short(a: &Item, b: &Item) -> bool {
    !a.wordless && !b.wordless && a.words().max(b.words()) < COINCIDENCE_CHARS
}

/// 这一端两段并给对面一段，旁边却空着一个等长的短段。保留段界能独立解释
/// 正文时，不因为标题的两个字碰巧也在正文开头，就把标题当成并进去了。
fn separate(
    a: &[Item],
    b: &[Item],
    two: &mut std::ops::Range<usize>,
    one: usize,
    occupied: &[bool],
) -> Option<(usize, usize)> {
    for head in [true, false] {
        let (title, body, other) = if head {
            (two.start, two.start + 1, one.checked_sub(1))
        } else {
            (two.start + 1, two.start, Some(one + 1))
        };
        let Some(other) = other.filter(|&p| p < b.len() && !occupied[p]) else {
            continue;
        };
        if !short(&a[title], &b[other]) || a[body].words().min(b[one].words()) < COINCIDENCE_CHARS {
            continue;
        }
        let (l, r) = (two.start, one.min(other));
        let Some(m) = in_order([&a[l], &a[l + 1]], [&b[r], &b[r + 1]]) else {
            continue;
        };
        let (from, to) = (a[body].key(), b[one].key());
        if m[body - l] * 100 < from.len().max(to.len()).min(STREAM_LIMIT) * MOVED_PERCENT {
            continue;
        }
        // 只有拿掉标题后正文的接缝更吻合，才有依据保留并段。
        // 正文中部插几个字导致净长度增长，不能作为标题在开头的证据。
        let title_text = a[title].key();
        let follows = |s: &[char]| {
            if head {
                s.iter().zip(from).take_while(|(x, y)| x == y).count()
            } else {
                s.iter()
                    .rev()
                    .zip(from.iter().rev())
                    .take_while(|(x, y)| x == y)
                    .count()
            }
        };
        let cut = if head {
            to.strip_prefix(title_text)
        } else {
            to.strip_suffix(title_text)
        };
        if cut.is_some_and(|s| follows(s) > follows(to)) {
            continue;
        }
        *two = body..body + 1;
        return Some((title, other));
    }
    None
}

pub(crate) fn check(old: &[Item], new: &[Item], groups: &mut [Group], ties: &mut Ties) {
    let mut index = Index::new(groups, old.len(), new.len());
    alternatives(old, new, &index.old, ties);
    for g in groups.iter_mut() {
        let (split, backwards) = match (g.old.len(), g.new.len()) {
            (2, 1) => (
                separate(old, new, &mut g.old, g.new.start, &index.occupied_new),
                false,
            ),
            (1, 2) => (
                separate(new, old, &mut g.new, g.old.start, &index.occupied_old),
                true,
            ),
            _ => continue,
        };
        if let Some((p, q)) = split {
            let (a, b) = if backwards { (q, p) } else { (p, q) };
            index.old[g.old.start] = Some(g.new.start);
            index.occupied_old[a] = true;
            index.occupied_new[b] = true;
            ties.tie([a], [b]);
        }
    }
    // 稳定的拆并组也能界定一个空档。文首或文末拿稿件边界作另一端，
    // 但至少需要一侧有已经配上的实体段。
    groups.sort_by_key(|g| g.old.start);
    let end = Group {
        old: old.len()..old.len(),
        new: new.len()..new.len(),
    };
    let mut previous = None;
    for g in groups.iter().chain([&end]) {
        if g.old.clone().any(|i| ties.has_old(i)) || g.new.clone().any(|j| ties.has_new(j)) {
            continue;
        }
        let (i, j) = (g.old.start, g.new.start);
        let (a, b) = previous.unwrap_or((0, 0));
        if (previous.is_some() || i < old.len())
            && i > a
            && i - a <= SHORT_GAP
            && j > b
            && j - b == i - a
            && !(a..i).any(|p| index.occupied_old[p])
            && !(b..j).any(|p| index.occupied_new[p])
        {
            let free = (a..i).filter(|&p| !ties.has_old(p)).collect::<Vec<_>>();
            let other = (b..j).filter(|&p| !ties.has_new(p)).collect::<Vec<_>>();
            if !free.is_empty()
                && free.len() == other.len()
                && free
                    .iter()
                    .zip(&other)
                    .all(|(&k, &h)| k - a == h - b && short(&old[k], &new[h]))
            {
                ties.tie(free, other);
            }
        }
        previous = Some((g.old.end, g.new.end));
    }
}
