//! 章的改动分档和每件旧结果能否用于新稿是两个问题。
//! 前者交给档案，后者还要逐项实证去向、文字、语境、审阅依据及依赖。
use std::collections::{HashMap, HashSet, VecDeque};

use ai7_archive::{self as archive, Chapter, ConclusionKind, Fate};
use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    work::{
        inputs::{Seen, Weight},
        keys::Digest,
        order::Target,
    },
};
use ai7_runtime::gate::{Para, Question, Via, text_digest};
use ai7_text::{LinkKind, TextRange};

use super::{
    HeldId, Place, Preview, ReviewError,
    versions::{Edition, Product, Proof, Reason, Reviewed, Status, VersionInput},
};

/// 用当前排稿逐段验号。不能把另一版章表、歧义段的旧号或预览时的文字拿来分档。
fn check_book(p: &Preview<'_>, e: Edition<'_>, old: bool) -> Result<(), ReviewError> {
    let (layout, length) = if old {
        (p.input.old_chapters, p.input.old.len())
    } else {
        (p.input.new_chapters, p.draft.laid().len())
    };
    if layout.len() != e.chapters.len() {
        return Err(ReviewError::InvalidBook);
    }
    let mut chapter = HashSet::new();
    let mut seen = HashSet::new();
    let previous: HashMap<_, _> = p
        .input
        .old
        .iter()
        .enumerate()
        .map(|(i, v)| (v.id, i))
        .collect();
    let mut at = 0;
    for (range, c) in layout.iter().zip(e.chapters) {
        if !chapter.insert(c.id)
            || range.paragraphs.start != at
            || range.paragraphs.len() != c.paragraphs.len()
        {
            return Err(ReviewError::InvalidBook);
        }
        for para in &c.paragraphs {
            let matches = if old {
                let row = p.input.old[at];
                row.id == para.id && row.text == para.text
            } else {
                para.text == p.draft.laid()[at].text
                    && previous
                        .get(&para.id)
                        .is_none_or(|&i| p.pairing.heir(i) == Some(at))
            };
            if !matches || !seen.insert(para.id) {
                return Err(ReviewError::InvalidBook);
            }
            at += 1;
        }
    }
    if at != length {
        return Err(ReviewError::InvalidBook);
    }
    Ok(())
}

/// 不以相同的摘要寻找位置。先确定段号确实从原处过来，再核对整段和两边相邻段。
struct Positions<'a> {
    before: OrderDraft<'a>,
    after: OrderDraft<'a>,
    good: HashMap<ParagraphId, (usize, &'a str, Digest, ChapterId)>,
    chapters: HashSet<ChapterId>,
    marks: HashMap<ai7_protocol::ids::MarkId, Vec<ParagraphId>>,
    facts_unchanged: bool,
    whole: bool,
}

impl<'a> Positions<'a> {
    fn new(p: &'a Preview<'_>, v: &VersionInput<'a>) -> Self {
        let before = v.previous.chapters;
        let after = v.current.chapters;
        let previous = p.input.old;
        let current: Vec<_> = after.iter().flat_map(|c| &c.paragraphs).collect();
        let mut same = vec![None; previous.len()];
        let mut paired = vec![false; before.len()];
        for c in &p.report.chapters {
            if let (Some(i), Some(j)) = (c.old, c.new) {
                let a = &p.input.old_chapters[i];
                let b = &p.input.new_chapters[j];
                paired[i] = i == j
                    && !c.moved
                    && before[i].id == after[j].id
                    && before[i].level == after[j].level
                    && a.volume == b.volume
                    && a.number == b.number;
            }
        }
        let owner = super::chapters::owners(p.input.old_chapters, previous.len());
        let home = super::chapters::owners(p.input.new_chapters, current.len());
        for l in p.pairing.links() {
            if l.kind != LinkKind::Same || l.moved {
                continue;
            }
            let (i, j) = (l.old[0], l.new[0]);
            if let Some(ch) = owner[i]
                && paired[ch]
                && home[j] == Some(ch)
                && previous[i].id == current[j].id
                && previous[i].text == current[j].text
            {
                same[i] = Some(j);
            }
        }
        let mut good = HashMap::new();
        for (i, &to) in same.iter().enumerate() {
            let Some(j) = to else { continue };
            let left = match i.checked_sub(1) {
                Some(k) => j > 0 && same[k] == Some(j - 1),
                None => j == 0,
            };
            let right = match same.get(i + 1) {
                Some(next) => *next == Some(j + 1),
                None => j + 1 == current.len(),
            };
            if left && right {
                let para = previous[i];
                if let Some(ch) = owner[i] {
                    good.insert(
                        para.id,
                        (i, para.text, text_digest(para.text), before[ch].id),
                    );
                }
            }
        }
        let chapters: HashSet<_> = before
            .iter()
            .enumerate()
            .filter_map(|(i, c)| {
                (paired[i]
                    && *c == after[i]
                    && c.paragraphs.iter().all(|para| good.contains_key(&para.id)))
                .then_some(c.id)
            })
            .collect();
        // 能定位旧引文，不等于和它关联的批注、作者回应或豁免已核实。
        // 手动暂存的疑问保留原始证据，不以问题是否还显示来判断。
        let mut unsettled = HashSet::new();
        for note in &p.report.comments {
            if let super::CommentFate::Unsettled { candidates, .. } = note {
                unsettled.extend(candidates.iter().map(|&(mark, _)| mark));
            }
        }
        for reply in &p.report.responses {
            if reply.answer == super::Answer::Unsure {
                unsettled.insert(reply.mark);
            }
        }
        let mut seen = HashSet::new();
        for item in p.input.held {
            if let HeldId::Mark(mark) = item.id
                && !seen.insert(mark)
            {
                unsettled.insert(mark);
            }
        }
        let marks = p
            .input
            .held
            .iter()
            .zip(&p.report.held)
            .filter_map(|(item, answer)| {
                let HeldId::Mark(mark) = item.id else {
                    return None;
                };
                (!unsettled.contains(&mark)
                    && matches!(answer.place, Place::Kept(_))
                    && answer.lost.is_empty()
                    && item.basis.iter().all(|s| good.contains_key(&s.paragraph)))
                .then(|| {
                    (
                        mark,
                        std::iter::once(item.at.paragraph)
                            .chain(item.basis.iter().map(|s| s.paragraph))
                            .collect(),
                    )
                })
            })
            .collect();
        let whole = before.len() == after.len() && before.len() == chapters.len();
        Self {
            before: OrderDraft::new(v.previous),
            after: OrderDraft::new(v.current),
            good,
            chapters,
            marks,
            facts_unchanged: !v.facts.0.is_empty() && v.facts.0 == v.facts.1,
            whole,
        }
    }
}

/// 有的章条目和全书结论依据不同的历史稿。每件产物照自己的起点核对。
struct Baseline {
    paragraphs: HashSet<ParagraphId>,
    chapters: HashSet<ChapterId>,
    entire: bool,
}
impl Baseline {
    fn new(book: &[Chapter<'_>], old: &[Chapter<'_>]) -> Self {
        fn sequence<'a>(
            book: &'a [Chapter<'_>],
        ) -> Vec<(usize, ChapterId, u8, archive::Paragraph<'a>)> {
            book.iter()
                .enumerate()
                .flat_map(|(i, c)| c.paragraphs.iter().map(move |&p| (i, c.id, c.level, p)))
                .collect()
        }
        let chapters = book
            .iter()
            .zip(old)
            .filter_map(|(a, b)| (a == b).then_some(a.id))
            .collect();
        let left = sequence(book);
        let right = sequence(old);
        let mut paragraphs = HashSet::new();
        for (i, (a, b)) in left.iter().zip(&right).enumerate() {
            if a == b
                && (i == 0 || left[i - 1] == right[i - 1])
                && left.get(i + 1) == right.get(i + 1)
            {
                paragraphs.insert(a.3.id);
            }
        }
        Self {
            paragraphs,
            chapters,
            entire: book == old,
        }
    }
}

/// 段序和段内位置。
pub(super) type Point = (usize, u32);

/// 左闭右开。跨段时段尾起点和段首终点不占正文，挪到真正读到的段上。空段本身算读到。
/// 两头挪过以后起点落在终点后面，就是一个字也没读。
pub(super) fn trim(mut start: Point, mut end: Point, len: impl Fn(usize) -> u32) -> (Point, Point) {
    if start.0 < end.0 {
        if start.1 != 0 && start.1 == len(start.0) {
            start = (start.0 + 1, 0);
        }
        if end.1 == 0 && len(end.0) != 0 {
            end = (end.0 - 1, len(end.0 - 1));
        }
    }
    (start, end)
}

// 只把经当前正文和章表核过的段落交给工单。每版建一次索引，单次按实际窗口取连续切片。
struct OrderDraft<'a> {
    text: Vec<&'a str>,
    paragraphs: Vec<Para>,
    at: HashMap<ParagraphId, usize>,
}

impl<'a> OrderDraft<'a> {
    fn new(edition: Edition<'a>) -> Self {
        let paragraphs: Vec<_> = edition
            .chapters
            .iter()
            .flat_map(|c| &c.paragraphs)
            .map(|p| Para {
                id: p.id,
                text: text_digest(p.text),
                len: ai7_text::utf16_len(p.text),
            })
            .collect();
        let at = paragraphs
            .iter()
            .enumerate()
            .map(|(i, p)| (p.id, i))
            .collect();
        let text = edition
            .chapters
            .iter()
            .flat_map(|c| c.paragraphs.iter().map(|p| p.text))
            .collect();
        Self {
            paragraphs,
            at,
            text,
        }
    }

    // 实际读过的每一处都必须在工单指定的范围内。只查首尾会把两段范围之间的空隙漏掉。
    fn covered(
        &self,
        granted: &[ai7_protocol::work::order::Span],
        windows: &[ai7_protocol::work::order::Span],
    ) -> Option<std::ops::RangeInclusive<usize>> {
        if granted.is_empty() || windows.is_empty() {
            return None;
        }
        let point = |spot: ai7_protocol::work::order::Spot| {
            let &i = self.at.get(&spot.paragraph)?;
            let cut = TextRange::new(spot.offset, spot.offset);
            (cut.expand(self.text[i]).ok()? == cut).then_some((i, spot.offset))
        };
        let span = |s: &ai7_protocol::work::order::Span| {
            let (start, end) = (point(s.from)?, point(s.to)?);
            if start > end {
                return None;
            }
            // 真正的空段仍须有权限。
            let (start, end) = trim(start, end, |i| self.paragraphs[i].len);
            (start < end || (start == end && self.paragraphs[start.0].len == 0))
                .then_some((start, end))
        };
        let mut listed = granted.iter().map(span).collect::<Option<Vec<_>>>()?;
        listed.sort_unstable();
        let mut union: Vec<(Point, Point)> = Vec::new();
        for (start, end) in listed {
            if let Some((_, last)) = union.last_mut()
                && (start <= *last
                    || (last.0 + 1 == start.0
                        && last.1 == self.paragraphs[last.0].len
                        && start.1 == 0))
            {
                *last = (*last).max(end);
            } else {
                union.push((start, end));
            }
        }
        let mut first = self.paragraphs.len();
        let mut last = 0;
        for window in windows {
            let (start, end) = span(window)?;
            let at = union
                .partition_point(|(from, _)| *from <= start)
                .checked_sub(1)?;
            if end > union[at].1 {
                return None;
            }
            // 算键仍要能找到原始端点，哪怕该端在相邻段里不占字。
            first = first.min(self.at[&window.from.paragraph]);
            last = last.max(self.at[&window.to.paragraph]);
        }
        (first <= last).then_some(first..=last)
    }

    fn confirms(&self, proof: &Proof) -> bool {
        if proof.skills.is_empty() {
            return false;
        }
        let Some(range) = self.covered(&proof.order.spans, &proof.window) else {
            return false;
        };
        // 不从混合后的键猜技能、规则或隐藏输入。缺原始更新依据时，不认增量键。
        let q = Question {
            order: &proof.order,
            draft: &self.paragraphs[range],
            spans: &proof.window,
            read: &proof.inputs,
            update: None,
            versions: &proof.skills,
            rules: &proof.rules,
            vote: proof.vote,
        };
        let sent = &proof.keys.send;
        let via = Via {
            provider: &sent.provider,
            line: &sent.line,
            model: &sent.model,
        };
        let rebuilt = if proof.batch {
            q.batch_keys(&via)
        } else {
            q.keys(&via)
        };
        rebuilt.is_ok_and(|keys| keys == proof.keys)
    }
}
impl Positions<'_> {
    fn verify(
        &self,
        v: &VersionInput<'_>,
        item: &Product<'_>,
        baseline: &Baseline,
    ) -> Result<(), Reason> {
        let a = item.previous.as_ref().ok_or(Reason::Missing)?;
        let b = item.current.as_ref().ok_or(Reason::Missing)?;
        let (old, new) = (v.previous, v.current);
        if &a.order.grant != old.grant
            || &b.order.grant != new.grant
            || !b.order.grant.scope.0.contains(&new.book)
            || a.order.grant.scope != b.order.grant.scope
            || a.order.grant.epoch != b.order.grant.epoch
            || a.order.grant.revocation != b.order.grant.revocation
            || b.keys.result.scope != b.order.grant.scope
        {
            return Err(Reason::Permission);
        }
        let x = &a.keys;
        let y = &b.keys;
        if y.read.is_empty()
            || y.result.decisive.is_empty()
            || y.result.versions.is_empty()
            || y.grounds.is_empty()
            || y.purpose.is_empty()
            || y.series.is_empty()
        {
            return Err(Reason::Missing);
        }
        // 结果键本身没有参考输入，单比它会漏掉简报、邻句和本章底账。
        if x.result != y.result
            || x.read != y.read
            || x.items != y.items
            || x.purpose != y.purpose
            || x.series != y.series
            || x.grounds != y.grounds
            || x.send.spans != y.send.spans
            || x.send.inputs != y.send.inputs
            || a.skills != b.skills
            || a.rules != b.rules
            || a.batch != b.batch
        {
            return Err(Reason::Basis);
        }
        let c = item.conclusion;
        let chapter_ok =
            |id: &ChapterId| self.chapters.contains(id) && baseline.chapters.contains(id);
        let same =
            |id: &ParagraphId| self.good.contains_key(id) && baseline.paragraphs.contains(id);
        let mark_ok = |mark| self.marks.get(mark).is_some_and(|ids| ids.iter().all(same));
        if !c.paragraphs.iter().all(same) || !c.chapters.iter().all(chapter_ok) {
            return Err(Reason::Context);
        }
        // 章条目描述整章，不能拿没改过的一处引文替整章作证。
        if c.kind == ConclusionKind::ChapterEntry
            && (c.chapters.is_empty() && c.paragraphs.is_empty()
                || c.paragraphs.iter().any(|id| !chapter_ok(&self.good[id].3)))
        {
            return Err(Reason::Context);
        }
        if matches!(c.kind, ConclusionKind::Judgment | ConclusionKind::BookLayer)
            && !(self.whole && baseline.entire)
        {
            return Err(Reason::Context);
        }
        match y.result.target {
            Target::Manuscript { manuscript }
                if manuscript == old.manuscript
                    && manuscript == new.manuscript
                    && (!c.paragraphs.is_empty()
                        || !c.chapters.is_empty()
                        || (self.whole && baseline.entire)) => {}
            Target::Chapter { chapter }
                if !c.paragraphs.is_empty()
                    && c.paragraphs.iter().all(|id| self.good[id].3 == chapter) => {}
            Target::Chapter { chapter }
                if c.chapters.contains(&chapter) && chapter_ok(&chapter) => {}
            Target::Mark { mark } if mark_ok(&mark) => {}
            // 没有文档快照和确切目标位置的跨版结果只留历史。
            _ => return Err(Reason::Context),
        }
        // 正文或相邻段已变时先告知语境变化，保留可定位的原因。
        if !self.before.confirms(a) || !self.after.confirms(b) {
            return Err(Reason::Basis);
        }
        let mut read = HashSet::new();
        let mut positions = std::collections::BTreeSet::new();
        for input in &y.read {
            match &input.read {
                Seen::Paragraph { paragraph, digest } => {
                    if !same(paragraph) || self.good[paragraph].2 != *digest {
                        return Err(Reason::Context);
                    }
                    if input.weight == Weight::Decisive {
                        read.insert(*paragraph);
                        positions.insert(self.good[paragraph].0);
                    }
                }
                Seen::Exemption { mark, .. } if !mark_ok(mark) => return Err(Reason::Context),
                Seen::ChapterList { .. }
                    if !self.whole
                        || !baseline.entire
                        || archive::chapter_list_input(v.current.chapters).read != input.read =>
                {
                    return Err(Reason::Context);
                }
                // 词和全书事实依赖整份底稿。没有新检索或新抽取的实证，不能信沿抄的旧摘要。
                Seen::Word { word, .. }
                    if word.trim().is_empty() || !self.whole || !baseline.entire =>
                {
                    return Err(Reason::Context);
                }
                Seen::Person { .. } | Seen::Fact { .. }
                    if !self.facts_unchanged || !self.whole || !baseline.entire =>
                {
                    return Err(Reason::Context);
                }
                Seen::NotFound { word } if word.trim().is_empty() => return Err(Reason::Missing),
                _ => {}
            }
        }
        if read.is_empty() || y.send.spans.is_empty() {
            return Err(Reason::Missing);
        }
        for span in &y.send.spans {
            let point = |spot: ai7_protocol::work::order::Spot| {
                let &(i, text, _, _) = self.good.get(&spot.paragraph)?;
                let at = TextRange::new(spot.offset, spot.offset);
                (read.contains(&spot.paragraph) && at.expand(text).ok()? == at)
                    .then_some((i, spot.offset))
            };
            let start = point(span.from).ok_or(Reason::Context)?;
            let end = point(span.to).ok_or(Reason::Context)?;
            if start > end || positions.range(start.0..=end.0).count() != end.0 - start.0 + 1 {
                return Err(Reason::Context);
            }
        }
        Ok(())
    }
}

pub(super) fn assess(
    p: &Preview<'_>,
    v: &VersionInput<'_>,
) -> Result<(archive::Report, Vec<Reviewed>), ReviewError> {
    check_book(p, v.previous, true)?;
    check_book(p, v.current, false)?;
    let conclusions: Vec<_> = v
        .products
        .iter()
        .map(|item| {
            let mut c = item.conclusion.clone();
            // 把先前搜不到的词也交给档案，按现稿全文重查，参考输入也不例外。
            if let Some(record) = &item.previous {
                for input in &record.keys.read {
                    if let Seen::NotFound { word } = &input.read
                        && !word.trim().is_empty()
                    {
                        c.not_found.push(word.clone());
                    }
                }
            }
            c
        })
        .collect();
    let archive = archive::assess(
        &v.baselines,
        v.current.chapters,
        v.lexicon,
        v.harmless,
        v.largest_returns,
        v.facts,
        &conclusions,
        false,
    );
    let places = Positions::new(p, v);
    let index: HashMap<_, _> = v
        .products
        .iter()
        .enumerate()
        .map(|(i, item)| (&item.result, i))
        .collect();
    let n = v.products.len();
    let mut count = vec![0usize; n];
    let mut successors = vec![vec![]; n];
    let mut ready = VecDeque::new();
    let mut review = Vec::with_capacity(n);
    let mut bases: [Option<Baseline>; 3] = [None, None, None];
    for (i, item) in v.products.iter().enumerate() {
        let (which, book) = match item.conclusion.kind {
            ConclusionKind::Finding | ConclusionKind::ChapterEntry => (0, v.baselines.updated),
            ConclusionKind::BookLayer => (1, v.baselines.layer_updated),
            ConclusionKind::Judgment => (2, v.baselines.judgment_updated),
        };
        let baseline = bases[which].get_or_insert_with(|| Baseline::new(book, v.previous.chapters));
        let reason = places
            .verify(v, item, baseline)
            .err()
            .or_else(|| (archive.conclusions[i].fate != Fate::Keep).then_some(Reason::Archive));
        if reason.is_none()
            && let Some(current) = &item.current
        {
            for input in &current.keys.read {
                if let Seen::Result { result, digest } = &input.read {
                    count[i] += 1;
                    if let Some(&parent) = index.get(result)
                        && v.products[parent].digest == *digest
                    {
                        successors[parent].push(i);
                    }
                }
            }
            if count[i] == 0 {
                ready.push_back(i);
            }
        }
        review.push(Reviewed {
            result: item.result.clone(),
            status: Status::Unchecked(reason.unwrap_or(Reason::Dependency)),
        });
    }
    // 只从已经验明的叶子逐项放行。缺项、摘要不符、上游失效和循环都不会落入可复用清单。
    while let Some(i) = ready.pop_front() {
        review[i].status = Status::Reusable;
        for &j in &successors[i] {
            count[j] -= 1;
            if count[j] == 0 {
                ready.push_back(j);
            }
        }
    }
    Ok((archive, review))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai7_protocol::work::order::{Span, Spot};

    #[test]
    fn an_empty_book_and_empty_window_give_no_permission() {
        let draft = OrderDraft {
            paragraphs: vec![],
            at: HashMap::new(),
            text: vec![],
        };
        assert!(draft.covered(&[], &[]).is_none());
    }

    #[test]
    fn coverage_keeps_empty_paragraphs_and_never_splits_a_character() {
        let text = vec!["😀天地", "", "远e\u{301}山"];
        let paragraphs = text
            .iter()
            .map(|t| Para {
                id: ParagraphId::random(),
                text: text_digest(t),
                len: ai7_text::utf16_len(t),
            })
            .collect::<Vec<_>>();
        let at = paragraphs
            .iter()
            .enumerate()
            .map(|(i, p)| (p.id, i))
            .collect();
        let draft = OrderDraft {
            text,
            paragraphs,
            at,
        };
        let cut = |i: usize, offset| Spot {
            paragraph: draft.paragraphs[i].id,
            offset,
        };
        let span = |i, j| Span {
            from: cut(i, 0),
            to: cut(j, draft.paragraphs[j].len),
        };
        let empty = span(1, 1);
        assert!(draft.covered(&[span(0, 0), span(2, 2)], &[empty]).is_none());
        assert!(draft.covered(&[empty], &[empty]).is_some());
        assert!(draft.covered(&[span(0, 2)], &[empty]).is_some());
        assert!(
            draft
                .covered(&[span(0, 0), empty, span(2, 2)], &[span(0, 2)])
                .is_some()
        );
        for split in [cut(0, 1), cut(2, 2)] {
            let bad = Span {
                from: cut(0, 0),
                to: split,
            };
            assert!(draft.covered(&[span(0, 2)], &[bad]).is_none());
            assert!(draft.covered(&[bad, span(0, 2)], &[span(2, 2)]).is_none());
        }
    }
}
