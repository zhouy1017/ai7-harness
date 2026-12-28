//! 纯文本只给候选。这里才用导出账、可见批注、章位置和相邻正文核实原件。
use std::collections::{HashMap, HashSet};

use ai7_protocol::ids::ParagraphId;
use ai7_text::{LinkKind, QuoteMatch, find_quote};

use super::{By, Chapter, CommentFate, HeldId, Issue, Preview, chapters, comments, reconcile};

/// 同号章在本稿内必须唯一。不能用有缺口的章表替移段作证。
struct Index {
    owner: Vec<Option<usize>>,
    unique: Vec<Option<(u32, u32)>>,
}

impl Index {
    fn new(chapters: &[Chapter], len: usize) -> Self {
        let keys: Vec<_> = chapters
            .iter()
            .map(|c| c.number.map(|n| (c.volume, n)))
            .collect();
        let mut seen = HashSet::new();
        let duplicate: HashSet<_> = keys
            .iter()
            .flatten()
            .copied()
            .filter(|k| !seen.insert(*k))
            .collect();
        Self {
            owner: chapters::owners(chapters, len),
            unique: keys
                .into_iter()
                .map(|k| k.filter(|v| !duplicate.contains(v)))
                .collect(),
        }
    }
    fn key(&self, i: usize) -> Option<(u32, u32)> {
        self.unique[self.owner[i]?]
    }
}

/// 一条旧段只有所有独立证据同向时才有可信的批注去向。None 表示相互冲突或不完整。
fn anchors(p: &Preview<'_>) -> HashMap<ParagraphId, Option<usize>> {
    let mut known = HashMap::new();
    let mut last = HashMap::new();
    let mut quotes = HashMap::new();
    let mut codes = HashMap::new();
    for row in p.draft.ledger {
        if let (Some(mark), None) = (row.mark, row.reply) {
            last.insert(mark, row);
        }
    }
    for held in p.input.held {
        if let HeldId::Mark(mark) = held.id {
            quotes.insert(mark, &held.at);
        }
    }
    let old: HashMap<_, _> = p
        .input
        .old
        .iter()
        .map(|item| (item.id, item.text))
        .collect();
    for c in &p.draft.document.comments {
        if let Some(code) = comments::code(&c.text) {
            *codes.entry(code).or_insert(0usize) += 1;
        }
    }
    for (i, fate) in p.report.comments.iter().enumerate() {
        let (mark, by) = match fate {
            CommentFate::Own {
                mark,
                reply: None,
                by,
            } => (*mark, *by),
            CommentFate::Unsettled { candidates, .. } => {
                for (m, _) in candidates {
                    if let Some(row) = last.get(m) {
                        known.insert(row.paragraph, None);
                    }
                }
                continue;
            }
            _ => continue,
        };
        let Some(row) = last.get(&mark) else { continue };
        let proof = || {
            let at = p.draft.anchors[i]?;
            let sent = row.comment.as_ref()?;
            let c = &p.draft.document.comments[i];
            let code = comments::code(&c.text)?;
            if !matches!(by, By::IdAndText | By::CodeAndText)
                || !p.draft.bounded[i]
                || at.range.is_empty()
                || code != sent.code
                || codes.get(code) != Some(&1)
                || sent.written.digest.is_empty()
                || (p.input.digest)(&c.text) != sent.written.digest
            {
                return None;
            }
            let text = *old.get(&row.paragraph)?;
            let now = &p.draft.laid()[at.paragraph].text;
            let word = at.range.slice(now).ok()?;
            let QuoteMatch::Once(range) = find_quote(text, word) else {
                return None;
            };
            if find_quote(now, word) != QuoteMatch::Once(at.range)
                || (!row.quote.is_empty() && word != row.quote)
            {
                return None;
            }
            if let Some(span) = quotes.get(&mark) {
                if span.paragraph != row.paragraph || span.range != range || span.quote != word {
                    return None;
                }
            } else if row.quote.is_empty() {
                return None;
            }
            Some(at.paragraph)
        };
        let claim = proof();
        let value = known.entry(row.paragraph).or_insert(claim);
        if *value != claim {
            *value = None;
        }
    }
    known
}

fn steady(p: &Preview<'_>) -> Vec<Option<usize>> {
    let mut stable = vec![None; p.input.old.len()];
    for link in p.pairing.links() {
        if link.kind == LinkKind::Same && !link.moved {
            stable[link.old[0]] = Some(link.new[0]);
        }
    }
    stable
}

/// 自动缩小到一个去向，要有另一份跨章的原样副本、两侧未动的邻段、
/// 章号及导出批注圈定的旧引文同时吻合。只确定归属，不替编辑判断改字。
pub(super) fn verify(p: &mut Preview<'_>) {
    if p.input.old_chapters.is_empty() || p.input.new_chapters.is_empty() || !p.ready() {
        return;
    }
    let old = Index::new(p.input.old_chapters, p.input.old.len());
    let new = Index::new(p.input.new_chapters, p.draft.laid().len());
    let proof = anchors(p);
    let stable = steady(p);
    let mut choices = Vec::new();
    for l in p.pairing.links() {
        if l.kind != LinkKind::Unclear {
            continue;
        }
        let ([i], [a, b]) = (&l.old[..], &l.new[..]) else {
            continue;
        };
        let i = *i;
        let Some(&Some(j)) = proof.get(&p.input.old[i].id) else {
            continue;
        };
        let k = if j == *a {
            *b
        } else if j == *b {
            *a
        } else {
            continue;
        };
        if i > 0
            && j > 0
            && stable[i - 1] == Some(j - 1)
            && stable.get(i + 1) == Some(&Some(j + 1))
            && old.key(i).is_some()
            && old.key(i) == new.key(j)
            && new.key(k).is_some()
            && new.key(k) != old.key(i)
            && p.draft.laid()[k].text == p.input.old[i].text
        {
            choices.push((i, j));
        }
    }
    if !choices.is_empty() {
        let refs: Vec<_> = choices
            .iter()
            .map(|(i, j)| (std::slice::from_ref(i), std::slice::from_ref(j)))
            .collect();
        if let Some(next) = p.pairing.confirm(&refs) {
            p.pairing = next;
            p.report = reconcile(&p.input, p.draft, &p.pairing);
        }
    }
    protect(p);
}

/// 原来的相邻正文已经贴合，另一章只剩孤立的同文。看不出是搬走还是抄走后删了原件。
pub(super) fn protect(p: &mut Preview<'_>) {
    if p.input.old_chapters.is_empty() || p.input.new_chapters.is_empty() {
        return;
    }
    let old = Index::new(p.input.old_chapters, p.input.old.len());
    let new = Index::new(p.input.new_chapters, p.draft.laid().len());
    let stable = steady(p);
    let proof = anchors(p);
    let mut doubtful = Vec::new();
    for l in p.pairing.links() {
        if l.kind != LinkKind::Same {
            continue;
        }
        let i = l.old[0];
        let j = l.new[0];
        if p.pairing.confirmed(i) || i == 0 || i + 1 == stable.len() {
            continue;
        }
        if let (Some(x), Some(y)) = (stable[i - 1], stable[i + 1])
            && y == x + 1
            && old.key(i).is_some()
            && old.key(i) == new.key(x)
            && old.key(i) == new.key(y)
            && new.owner[j] != new.owner[x]
            && proof.get(&p.input.old[i].id) != Some(&Some(j))
        {
            doubtful.push(i);
        }
    }
    if !doubtful.is_empty()
        && let Some(next) = p.pairing.question_isolated(&doubtful)
    {
        p.pairing = next;
        p.report = reconcile(&p.input, p.draft, &p.pairing);
    }
}

/// 多个独立的待核段只有在两列逐段连续、其中一列逐字相同，另一列在原章
/// 保留原序且两端都有旁证时，才可以由编辑选择整列。只要有批注争议就单问。
pub(super) fn groups(p: &Preview<'_>) -> Vec<Issue> {
    let groups: Vec<_> = p
        .pairing
        .links()
        .iter()
        .filter(|l| l.kind == LinkKind::Unclear)
        .collect();
    if groups.is_empty() {
        return Vec::new();
    }
    let mut stable = steady(p);
    // 在一列中间只确认了原来位置上的一段，也可给两侧各自的连续列作边界。
    for link in p.pairing.links() {
        if link.kind == LinkKind::Edited && p.pairing.confirmed(link.old[0]) {
            stable[link.old[0]] = Some(link.new[0]);
        }
    }
    let old = Index::new(p.input.old_chapters, p.input.old.len());
    let new = Index::new(p.input.new_chapters, p.draft.laid().len());
    let proof = anchors(p);
    let row = |idx: usize| {
        let l = groups.get(idx)?;
        let ([i], [x, y]) = (&l.old[..], &l.new[..]) else {
            return None;
        };
        let key = old.key(*i)?;
        let original = &p.input.old[*i];

        let [a, b] = [*x, *y];
        let (here, copy) = if new.key(a) == Some(key) {
            (a, b)
        } else {
            (b, a)
        };
        if proof.get(&original.id).is_some_and(|at| *at != Some(here))
            || new.key(here) != Some(key)
            || new.key(copy)? == key
            || p.draft.laid()[copy].text != original.text
            || original.text.trim().is_empty()
        {
            return None;
        }
        Some((*i, here, copy, key, new.key(copy)?))
    };
    let mut answer = Vec::new();
    let mut k = 0;
    while k < groups.len() {
        let start = k;
        k += 1;
        if let Some((i, j, t, key, dest)) = row(start) {
            while row(k) == Some((i + (k - start), j + (k - start), t + (k - start), key, dest)) {
                k += 1;
            }
            let n = k - start;
            if n >= 2
                && i > 0
                && j > 0
                && stable[i - 1] == Some(j - 1)
                && stable.get(i + n) == Some(&Some(j + n))
            {
                answer.push(Issue::Copies {
                    old: i..i + n,
                    alternatives: [j..j + n, t..t + n],
                });
                continue;
            }
        }
        for l in &groups[start..k] {
            answer.push(Issue::Origin {
                old: l.old.clone(),
                new: l.new.clone(),
            });
        }
    }
    answer
}
