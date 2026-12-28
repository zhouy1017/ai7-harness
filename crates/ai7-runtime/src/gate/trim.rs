//! 裁剪：核过的地方不再发。

use std::collections::BTreeMap;

use ai7_protocol::{
    ids::ParagraphId,
    work::{
        keys::Digest,
        order::{GapWhy, Span, WorkKind},
    },
};

use super::{
    Items, Keys, Question, limits,
    places::{Para, Ranges, expand, join, minus, size, tidy},
};

/// 同一个目的下核过的地方。
///
/// 按段落永久编号加段内位置记，连同当时那一段的文字：段落改过，以前核的就不算；改回去，又算。
/// 所以该更新而没有更新的，混不成核过的。
///
/// 它认得出哪几段改过，认不出结果作废，也认不出正文以外凭的东西变了：来源过期、技能退版、要重做的，
/// 它们核过的地方不要放进来，放哪些见 [`Kept::still_counts`](super::Kept::still_counts)。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Checked {
    purpose: String,
    done: BTreeMap<(ParagraphId, Digest), Ranges>,
}

/// 这一次还要发哪些。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cut {
    /// 全都核过了：不发，直接用旧结果。
    Nothing,
    /// 只发这几处。范围变了，键要照它重算；前后文另带，只作参考。
    Only(Vec<Span>),
    /// 照发。
    Whole,
}

impl Checked {
    /// `purpose` 是 [`Keys::purpose`]。目的不同的分开记，裁剪时混不到一起。
    ///
    /// 数进展用另一本账，不分标准和措辞，只分工作类别和目标：用 [`Checked::default`]，拿它裁不动任何东西。
    pub fn of(purpose: String) -> Self {
        Self {
            purpose,
            ..Self::default()
        }
    }

    /// 记下这几处核过了，查完没有发现的也记。`draft` 是核的时候的那一稿，不是现在的。
    ///
    /// 交回其中有几个字是以前没有核过的，给 [`Batch::newly_checked`](super::Batch) 用：换个切法再核一遍是 0。
    pub fn add(&mut self, draft: &[Para], spans: &[Span]) -> Result<u64, GapWhy> {
        let mut newly = 0;
        for (at, ranges) in expand(draft, spans)? {
            let Para { id, text, .. } = draft[at];
            let done = self.done.entry((id, text)).or_default();
            newly += size(&minus(&ranges, done));
            done.extend(ranges);
            *done = tidy(std::mem::take(done));
        }
        Ok(newly)
    }

    /// 这几处里还没有核的是哪几处，一处不漏，剩得再多也只列缺的。写到上限以后只补缺的、回单和缺口里写哪里
    /// 没有核，都用它；[`cut`](Self::cut) 剩得多时会整份发，拿来补缺就重发了核过的。
    pub fn left(&self, draft: &[Para], spans: &[Span]) -> Result<Vec<Span>, GapWhy> {
        let mut asked = expand(draft, spans)?;
        self.take_away(draft, &mut asked);
        asked.retain(|(_, ranges)| size(ranges) > 0);
        Ok(join(draft, &asked))
    }

    fn take_away(&self, draft: &[Para], asked: &mut [(usize, Ranges)]) {
        for (at, ranges) in asked {
            if let Some(done) = self.done.get(&(draft[*at].id, draft[*at].text)) {
                *ranges = minus(ranges, done);
            }
        }
    }

    /// 从这一次要问的里减去核过的。`whole` 照 [`Verdict::Send`](super::Verdict::Send) 里的那一项给。
    ///
    /// 只有逐段独立的检查能裁；目的不同的不裁；一处都没有读的没有什么可裁。照改动更新的也不裁：
    /// 它问的是旧结论还站不站得住，不是哪几段还没有核。一批批答的也一样，问的是那几条。
    pub fn cut(&self, question: &Question<'_>, keys: &Keys, whole: bool) -> Result<Cut, GapWhy> {
        let draft = question.draft;
        let mut asked = expand(draft, question.spans)?;
        let trims = by_paragraph(question.order.work.kind())
            && question.update.is_none()
            && !matches!(keys.items, Items::Batch(_));
        if whole || !trims || self.purpose != keys.purpose {
            return Ok(Cut::Whole);
        }
        let total = asked_for(&asked);
        self.take_away(draft, &mut asked);
        let new = asked_for(&asked);
        Ok(match new {
            _ if total == 0 => Cut::Whole,
            0 => Cut::Nothing,
            _ if new * 100 < total * limits::SMALL_PART_PERCENT => {
                asked.retain(|(_, ranges)| size(ranges) > 0);
                Cut::Only(join(draft, &asked))
            }
            _ => Cut::Whole,
        })
    }
}

fn asked_for(pieces: &[(usize, Ranges)]) -> u64 {
    pieces.iter().map(|(_, ranges)| size(ranges)).sum()
}

/// 一段一段分开查、少给几段也不影响别的段的，才能裁。
///
/// 连贯深读和报告少了哪一段都读不通；复审核的是一条条候选，不是一段段正文；别的都要看全了才答得了。
pub(crate) const fn by_paragraph(work: WorkKind) -> bool {
    match work {
        WorkKind::LocalCheck | WorkKind::CloseCheck | WorkKind::Scan => true,
        WorkKind::Recheck
        | WorkKind::DeepRead
        | WorkKind::Reconcile
        | WorkKind::Report
        | WorkKind::RewriteSelection
        | WorkKind::Ask
        | WorkKind::SetStandard
        | WorkKind::BuildArchive
        | WorkKind::RewriteComments
        | WorkKind::DerivedDocument
        | WorkKind::Plan
        | WorkKind::FactCheck
        | WorkKind::CompareDocument
        | WorkKind::CompareVolumes
        | WorkKind::SampleReview
        | WorkKind::SeriesArchive
        | WorkKind::Translate
        | WorkKind::ArrangeWords
        | WorkKind::DraftSkill
        | WorkKind::Learn
        | WorkKind::Converse => false,
    }
}
