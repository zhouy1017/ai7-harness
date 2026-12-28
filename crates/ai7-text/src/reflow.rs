//! 只改变换行的特例。逐字节复核全文，按共同段界切块，不受模糊搜索的段数上限约束。
//! 把分段位置和不能直接切开的字存一次，避免每定位一条引文都重读整本书。

use crate::{
    Link, LinkKind, PositionError, TextRange,
    align::{Group, Ties},
    clusters,
    like::Item,
    tuning::{MOVED_PERCENT, SIMILAR_PERCENT},
};

pub(crate) fn exact(old: &[&str], new: &[&str]) -> Option<Vec<Link>> {
    if old.is_empty() || new.is_empty() || old == new {
        return None;
    }
    let content = |s: &&str| !s.trim().is_empty();
    let mut a = old.iter().copied().enumerate().filter(|(_, p)| content(p));
    let mut b = new.iter().copied().enumerate().filter(|(_, p)| content(p));
    let mut links = Vec::new();
    while let Some((i, from)) = a.next() {
        let (j, to) = b.next()?;
        let (mut left, mut right) = (vec![i], vec![j]);

        // 一直读到两边再次同到段尾，每个字节只比一次。没有共同段界的多对多
        // 不能用几个互斥的拆并组表达，保留这整个区间，等人确定段落来源。
        let (mut x, mut y) = (from.as_bytes(), to.as_bytes());
        loop {
            let n = x.len().min(y.len());
            if x[..n] != y[..n] {
                return None;
            }
            x = &x[n..];
            y = &y[n..];
            if x.is_empty() && y.is_empty() {
                break;
            }
            if x.is_empty() {
                let (k, s) = a.next()?;
                x = s.as_bytes();
                left.push(k);
            } else {
                let (k, s) = b.next()?;
                y = s.as_bytes();
                right.push(k);
            }
        }
        let kind = match (left.len(), right.len()) {
            (1, 1) => LinkKind::Same,
            (1, _) => LinkKind::Split,
            (_, 1) => LinkKind::Merged,
            _ => LinkKind::Unclear,
        };
        links.push(Link {
            kind,
            old: left,
            new: right,
            moved: false,
        });
    }
    if b.next().is_some() || links.iter().all(|l| l.kind == LinkKind::Same) {
        return None;
    }
    // 两稿连写相同也可能是整段挪走，例如 [甲乙、甲、乙] 变为 [甲、乙、甲乙]。
    // 保留拆并解释与各处整段同文的并集，不能只信段界。
    alternatives(old, new, &mut links);
    Some(links)
}

fn alternatives(old: &[&str], new: &[&str], links: &mut Vec<Link>) {
    let mut changed = crate::quick::QuickMap::<&str, (Vec<usize>, Vec<usize>)>::default();
    for link in links.iter().filter(|l| l.kind != LinkKind::Same) {
        // 同字流中原位不动的整段不参加拆并竞争。否则一句简短的对白
        // 同邻段合并，会把其他章节所有相同的对白都卷进来。
        for &i in &link.old {
            changed.entry(old[i]).or_default().0.push(i);
        }
        for &j in &link.new {
            changed.entry(new[j]).or_default().1.push(j);
        }
    }
    let mut ties = Ties::new(old.len(), new.len());
    let mut contested = false;
    for (a, b) in changed.into_values() {
        if !a.is_empty() && !b.is_empty() {
            ties.tie(a, b);
            contested = true;
        }
    }
    if !contested {
        return;
    }
    links.retain(|l| {
        if l.old.iter().any(|&i| ties.has_old(i)) || l.new.iter().any(|&j| ties.has_new(j)) {
            ties.tie(l.old.iter().copied(), l.new.iter().copied());
            false
        } else {
            true
        }
    });
    let (_, both) = ties.settle(Vec::new());
    links.extend(both.into_iter().map(|(old, new)| Link {
        kind: LinkKind::Unclear,
        old,
        new,
        moved: false,
    }));
}

#[derive(Debug, Clone)]
struct Edges {
    end: Vec<u64>,
    halves: Vec<u64>,
    groups: Vec<(u64, u64)>,
}

impl Edges {
    fn of(texts: &[&str]) -> Self {
        let mut result = Self {
            end: vec![0],
            halves: Vec::new(),
            groups: Vec::new(),
        };
        let mut base = 0u64;
        for &text in texts {
            if !text.trim().is_empty() {
                let mut at = base;
                for c in text.chars() {
                    if c.len_utf16() == 2 {
                        result.halves.push(at + 1);
                    }
                    at += c.len_utf16() as u64;
                }
                for r in clusters(text) {
                    if r.end - r.start > 1 {
                        result
                            .groups
                            .push((base + u64::from(r.start), base + u64::from(r.end)));
                    }
                }
                base = at;
            }
            result.end.push(base);
        }
        result
    }

    fn inside(&self, at: u64) -> Option<(u64, u64)> {
        let i = self.groups.partition_point(|&(_, end)| end <= at);
        self.groups.get(i).copied().filter(|&(start, _)| start < at)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Flow {
    old: Edges,
    new: Edges,
}

impl Flow {
    pub(crate) fn new(old: &[&str], new: &[&str]) -> Self {
        Self {
            old: Edges::of(old),
            new: Edges::of(new),
        }
    }

    /// 与 TextRange::expand 的起止规则相同。新段界切入引文或新组合字时不能继承。
    pub(crate) fn locate(
        &self,
        i: usize,
        range: TextRange,
        targets: &[usize],
    ) -> Result<Option<(usize, TextRange)>, PositionError> {
        let offset = self.old.end[i];
        let mut start = offset + u64::from(range.start);
        let mut end = offset + u64::from(range.end);
        if start > end {
            return Err(PositionError::Reversed);
        }
        if end > self.old.end[i + 1] {
            return Err(PositionError::OutOfBounds);
        }
        if [start, end]
            .iter()
            .any(|v| self.old.halves.binary_search(v).is_ok())
        {
            return Err(PositionError::SplitsSurrogate);
        }
        if let Some((a, _)) = self.old.inside(start) {
            start = a;
        }
        if let Some((_, b)) = self.old.inside(end) {
            end = b;
        }
        if range.is_empty() {
            start = end;
        }
        let k = targets.partition_point(|&j| {
            self.new.end[j + 1] < start || (start < end && self.new.end[j + 1] == start)
        });
        let Some(&j) = targets.get(k) else {
            return Ok(None);
        };
        let base = self.new.end[j];
        if start < base
            || end > self.new.end[j + 1]
            || self.new.inside(start).is_some()
            || self.new.inside(end).is_some()
        {
            return Ok(None);
        }
        Ok(Some((
            j,
            TextRange::new((start - base) as u32, (end - base) as u32),
        )))
    }
}

/// 两段文字先拆又并，合并处可能只拿走上一段的尾巴。分别配两边时，
/// 原来的一段会少掉一个真去向。以两处已认出的段为界，按连续文字核实。
pub(crate) fn crossings(
    old: &[Item],
    new: &[Item],
    groups: &[Group],
    runs: &[Option<usize>],
    ties: &mut Ties,
) {
    let mut anchors = runs.to_vec();
    for g in groups {
        if g.old.len() == 1 && g.new.len() == 1 && old[g.old.start].key() == new[g.new.start].key()
        {
            anchors[g.old.start] = Some(g.new.start);
        }
    }
    let mut taken = vec![false; new.len()];
    for &j in anchors.iter().flatten() {
        taken[j] = true;
    }
    let (mut a, mut b) = (0, 0);
    anchors.push(Some(new.len()));
    for (i, place) in anchors.into_iter().enumerate() {
        let Some(j) = place else { continue };
        if i > a && j > b && multiple(i - a, j - b) && !taken[b..j].contains(&true) {
            // 按总长选择线性扫描或有界逐字比较。
            let length = |s: &[Item]| s.iter().map(|x| x.key().len()).sum::<usize>();
            let (x, y) = (length(&old[a..i]), length(&new[b..j]));
            if x == y {
                sections(old, new, a..i, b..j, ties);
            }
            // 相同的总长也可能是前面删了一个字，后面又加回一个。
            if x.min(y) * 100 >= x.max(y) * SIMILAR_PERCENT {
                shifted(old, new, a..i, b..j, ties);
            }
        }
        (a, b) = (i + 1, j + 1);
    }
}
fn sections(
    old: &[Item],
    new: &[Item],
    left: std::ops::Range<usize>,
    right: std::ops::Range<usize>,
    ties: &mut Ties,
) {
    let (mut start, mut next) = (left.start, right.start);
    let (mut i, mut j) = (start, next);
    let (mut x, mut y) = (0, 0);
    let mut supported = true;
    let (mut kept, mut total) = (0, 0);
    while i < left.end && j < right.end {
        let (a, b) = (&old[i].key()[x..], &new[j].key()[y..]);
        let n = a.len().min(b.len());
        let same = a[..n].iter().zip(&b[..n]).filter(|(c, d)| c == d).count();
        supported &= same * 100 >= n * SIMILAR_PERCENT;
        kept += same;
        total += n;
        x += n;
        y += n;
        if n == a.len() {
            i += 1;
            x = 0;
        }
        if n == b.len() {
            j += 1;
            y = 0;
        }
        if x == 0 && y == 0 {
            if supported && kept * 100 >= total * MOVED_PERCENT && multiple(i - start, j - next) {
                ties.tie(start..i, next..j);
            }
            (start, next) = (i, j);
            supported = true;
            (kept, total) = (0, 0);
        }
    }
}

/// 段界变了，别处又有少量增删，旧稿的长度不能直接用作新稿的坐标。
/// 分窗看真正跨界的连续同文，不拿改动处附近的相似字凑去向。
fn shifted(
    old: &[Item],
    new: &[Item],
    left: std::ops::Range<usize>,
    right: std::ops::Range<usize>,
    ties: &mut Ties,
) {
    let sequence = |items: &[Item]| {
        let mut chars = Vec::new();
        let mut at = Vec::new();
        for (row, item) in items.iter().enumerate() {
            chars.extend_from_slice(item.key());
            at.resize(chars.len(), row);
        }
        (chars, at)
    };
    let (a, from) = sequence(&old[left.clone()]);
    let (b, to) = sequence(&new[right.clone()]);
    let same = crate::diff::bounded_matches(&a, &b);
    let kept: usize = same.iter().map(|t| t.2).sum();
    // 跨界两侧都能增删。要求两稿较短的一侧至少保留八成、较长一侧
    // 至少保留六成。此处只补可能的去向，不据此认定段号。
    if kept * 100 < a.len().max(b.len()) * SIMILAR_PERCENT
        || kept * 100 < a.len().min(b.len()) * MOVED_PERCENT
    {
        return;
    }
    // 一段拆成两个、两段并成一个已有对应关系。只有一边拆开后又同别段
    // 接上（多对多），或一端已经超出一次拆并的上限，才要把整组放回待核。
    let mut edges = Vec::new();
    for (i, j, len) in same {
        let mut p = 0;
        while p < len {
            let edge = (from[i + p], to[j + p]);
            let start = p;
            p += 1;
            while p < len && (from[i + p], to[j + p]) == edge {
                p += 1;
            }
            // diff 可以把段尾新增的一个字对到下一段未动的首字。
            // 仅靠这个字跨界，须有两侧连续的同文作证。
            if (p - start >= 2
                || start > 0 && p < len
                || old[left.start + edge.0].words() == 1
                || new[right.start + edge.1].words() == 1)
                && edges.last() != Some(&edge)
            {
                edges.push(edge);
            }
        }
    }
    for block in edges.chunk_by(|a, b| a.0 == b.0 || a.1 == b.1) {
        // 一段可跨过刚刚删掉的邻段，与再后面的段合并。按实有的边补
        // 候选，不让下标夹在中间、却未贡献同文的整段也变成原件。
        let rows = 1 + block.windows(2).filter(|w| w[0].0 != w[1].0).count();
        let cols = 1 + block.windows(2).filter(|w| w[0].1 != w[1].1).count();
        if multiple(rows, cols) {
            ties.tie(
                block.iter().map(|(i, _)| left.start + i),
                block.iter().map(|(_, j)| right.start + j),
            );
        }
    }
}

fn multiple(rows: usize, cols: usize) -> bool {
    (rows > 1 && cols > 1) || rows.max(cols) > crate::tuning::MAX_PIECES
}
