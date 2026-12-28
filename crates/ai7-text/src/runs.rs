//! 同一底句反复出现时，找连续段落各自独有的文字。即使它们在全书里的先后
//! 改变，也能看见结伴挪走的去向。单独一处相同绝不因此发号。

use crate::{
    align::Ties,
    evidence::in_order,
    like::Item,
    quick::QuickMap,
    tuning::{
        COINCIDENCE_CHARS, COURSE_CHARS, COURSE_RUN, MAX_WITNESS_CHARS, MOVED_PERCENT, STREAM_LIMIT,
    },
};

#[derive(Default, Clone, Copy)]
enum Vote {
    #[default]
    Missing,
    One(usize),
    Many,
}
impl Vote {
    fn add(&mut self, i: usize) {
        match *self {
            Self::Missing => *self = Self::One(i),
            Self::One(j) if j != i => *self = Self::Many,
            _ => {}
        }
    }
}

/// 只在确实成片近似的段落里加证据。辨认同一模板只作筛选，不参与分配段号。
fn templates(side: &[Item]) -> Vec<bool> {
    let mut take = vec![false; side.len()];
    let mut first = 0;
    for end in 1..=side.len() {
        if end < side.len() {
            let (a, b) = (&side[end - 1], &side[end]);
            if (COINCIDENCE_CHARS..=STREAM_LIMIT).contains(&a.words())
                && a.words() == b.words()
                && a.key().iter().zip(b.key()).filter(|(c, d)| c == d).count() * 100
                    >= a.words() * MOVED_PERCENT
            {
                continue;
            }
        }
        if end - first >= COURSE_RUN {
            take[first..end].fill(true);
        }
        first = end;
    }
    take
}

fn one_edit(p: &Item, q: &Item) -> bool {
    (COINCIDENCE_CHARS..=STREAM_LIMIT).contains(&p.words())
        && p.words() == q.words()
        && p.key()
            .iter()
            .zip(q.key())
            .filter(|(c, d)| c != d)
            .take(2)
            .count()
            <= 1
}

fn vote<const N: usize>(
    old: &[Item],
    new: &[Item],
    a: &[bool],
    b: &[bool],
    forward: &mut [Vote],
    backward: &mut [Vote],
) {
    let mut grams: QuickMap<[char; N], [Vote; 2]> = QuickMap::default();
    // 先只收候选段的片段，再以两份全稿逐段计次，防止漏掉块外的另一份。
    for (row, &take) in old.iter().zip(a).chain(new.iter().zip(b)) {
        if take {
            for word in row.key().array_windows::<N>() {
                if grams.len() >= MAX_WITNESS_CHARS {
                    return;
                }
                grams.entry(*word).or_default();
            }
        }
    }
    for (side, rows) in [old, new].into_iter().enumerate() {
        for (i, row) in rows.iter().enumerate() {
            for word in row.key().array_windows::<N>() {
                if let Some(v) = grams.get_mut(word) {
                    v[side].add(i);
                }
            }
        }
    }
    for [x, y] in grams.into_values() {
        if let (Vote::One(i), Vote::One(j)) = (x, y)
            // 独有片段可能被挪出整片模板，另一处插字或变长也要留下线索。
            && (a[i] || b[j])
            && old[i].words().max(new[j].words())<=STREAM_LIMIT
            && old[i].words().min(new[j].words())*100 >= old[i].words().max(new[j].words())*MOVED_PERCENT
        {
            forward[i].add(j);
            backward[j].add(i);
        }
    }
}

fn witnesses(old: &[Item], new: &[Item], isolated: &mut Vec<(usize, usize)>) -> Vec<Option<usize>> {
    let mut found = vec![None; old.len()];
    if old.len().min(new.len()) < COURSE_RUN {
        return found;
    }
    let a = templates(old);
    let b = templates(new);
    if !a.contains(&true) && !b.contains(&true) {
        return found;
    }
    let mut forward = vec![Vote::Missing; old.len()];
    let mut backward = vec![Vote::Missing; new.len()];
    vote::<COURSE_CHARS>(old, new, &a, &b, &mut forward, &mut backward);
    // 三位和四位编号并存时，短片段可能同时是一个编号的头、另一个的尾。
    // 再以更长的片段核实。两个长度给出的去向矛盾就不自动认。
    if forward
        .iter()
        .zip(&a)
        .any(|(v, &take)| take && matches!(v, Vote::Missing))
        || backward
            .iter()
            .zip(&b)
            .any(|(v, &take)| take && matches!(v, Vote::Missing))
    {
        vote::<COINCIDENCE_CHARS>(old, new, &a, &b, &mut forward, &mut backward);
    }
    // 两段各有独立线索指向彼此，并且保留了先后、绝大部分文字和中间的段界。
    for (i, two) in forward.windows(2).enumerate() {
        let &[Vote::One(j), Vote::One(k)] = two else {
            continue;
        };
        // 固定成片去向的要求比保留线索严格。缺一侧的成片证据，
        // 还须两边等长，最多一字不同。
        let trusted = |p: usize, q: usize| (a[p] && b[q]) || one_edit(&old[p], &new[q]);
        if k != j + 1
            || !trusted(i, j)
            || !trusted(i + 1, k)
            || !matches!(backward[j],Vote::One(p) if p==i)
            || !matches!(backward[k],Vote::One(p) if p==i+1)
        {
            continue;
        }
        let Some(kept) = in_order([&old[i], &old[i + 1]], [&new[j], &new[k]]) else {
            continue;
        };
        if (0..2)
            .all(|t| kept[t] * 100 >= old[i + t].words().max(new[j + t].words()) * MOVED_PERCENT)
        {
            found[i] = Some(j);
            found[i + 1] = Some(k);
        }
    }
    // 只有这一段有独立线索，同行的邻段都不在。保留双向唯一且仍足够像
    // 的线索，后面补空位时要让它参与竞争。
    for (i, v) in forward.into_iter().enumerate() {
        if let Vote::One(j) = v
            && found[i].is_none()
            && matches!(backward[j],Vote::One(k) if k==i)
            && old[i].words().max(new[j].words()) <= STREAM_LIMIT
            && crate::like::same_in_order(
                &mut None,
                &old[i],
                &new[j],
                (old[i].words().max(new[j].words()) * MOVED_PERCENT).div_ceil(100),
            )
            .is_some()
        {
            isolated.push((i, j));
        }
    }
    found
}

pub(crate) fn add(
    old: &[Item],
    new: &[Item],
    anchors: &mut Vec<(usize, usize)>,
    ties: &mut Ties,
) -> Vec<Option<usize>> {
    let mut isolated = Vec::new();
    let mut runs = witnesses(old, new, &mut isolated);
    if runs.iter().all(Option::is_none) {
        return runs;
    }
    let mut taken = vec![false; new.len()];
    for &j in runs.iter().flatten() {
        taken[j] = true;
    }
    gaps(old, new, &mut runs, &mut taken, ties);
    for (i, j) in isolated {
        if (ties.has_old(i) || ties.has_new(j)) && runs[i] != Some(j) {
            ties.tie([i], [j]);
        }
    }
    anchors.retain(|&(i, j)| {
        if runs[i] == Some(j) {
            return false;
        }
        if runs[i].is_some() || taken[j] {
            ties.tie([i], [j]);
            return false;
        }
        true
    });
    anchors.extend(runs.iter().enumerate().filter_map(|(i, &j)| Some((i, j?))));
    runs
}

/// 独有四字可能被改掉。从有旁证的段往两边找，遇到不连续就停。
/// 一个方向或两个方向的证据都只指向同一处时，用它限制重排范围。仍然只作候选。
fn gaps(
    old: &[Item],
    new: &[Item],
    runs: &mut [Option<usize>],
    taken: &mut [bool],
    ties: &mut Ties,
) {
    let mut guesses = vec![Vote::Missing; old.len()];
    let mut sources = vec![Vote::Missing; new.len()];
    for (i, &j) in runs.iter().enumerate() {
        let Some(j) = j else { continue };
        for step in [-1isize, 1] {
            let (mut x, mut y) = (i, j);
            for _ in 0..COURSE_RUN {
                let (Some(a), Some(b)) = (x.checked_add_signed(step), y.checked_add_signed(step))
                else {
                    break;
                };
                if a >= old.len() || b >= new.len() || runs[a].is_some() || taken[b] {
                    break;
                }
                let (p, q) = (&old[a], &new[b]);
                if !one_edit(p, q) {
                    break;
                }
                if p.key() != q.key() {
                    ties.tie([a], [b]);
                }
                guesses[a].add(b);
                sources[b].add(a);
                (x, y) = (a, b);
            }
        }
    }
    for (i, g) in guesses.into_iter().enumerate() {
        if let Vote::One(j) = g
            && matches!(sources[j],Vote::One(k) if k==i)
            && old[i].key() != new[j].key()
        {
            runs[i] = Some(j);
            taken[j] = true;
        }
    }
}
