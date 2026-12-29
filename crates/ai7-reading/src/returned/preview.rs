//! 每轮问题只对生成它的预览有效。只改对应关系，永不在原件上改字。
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
    rc::Rc,
};

use super::draft::BodySource;
use ai7_protocol::ids::{MarkId, ParagraphId, ReplyId};
use ai7_text::{Pairing, TextRange, pair};

use super::{
    Answer, At, CommentFate, Draft, Input, Place, Report, RevisionFate, RevisionOrigin, originals,
    reconcile,
};

const LIMIT: usize = 10;
/// 消失的旧段够这么多，而且不少于有字旧段的五分之一，才算大段删稿。短稿删几段一眼就能看完，不另推荐。
const CUT: usize = 10;
const CUT_SHARE: usize = 5;

/// 推荐另存的原因，两项可以同时成立。页面要对编辑说明是哪一种。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct VersionReasons {
    /// 已确认的和还没确认的合计超过十次。
    pub questions: bool,
    /// 旧稿大段不见了。疑问再少，也不说明剩下的都认对了。
    pub removed: bool,
}

/// 序号指向本次对回结果中的原项，不另抄一份原文。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Impact {
    Response(usize),
    Held(usize),
    Basis { held: usize, basis: usize },
}

/// 每次要回答的一个问题。正文、批注身份和段落去向分开问。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Issue {
    Body(usize),
    Origin {
        old: Vec<usize>,
        new: Vec<usize>,
    },
    /// 仅有两处连续抄本。可整列选一处，也可单独确定一段。
    Copies {
        old: Range<usize>,
        alternatives: [Range<usize>; 2],
    },
    Comment(usize),
    Revision(usize),
    Check(Impact),
}

/// 编辑核对后认定的回应。另改的实际文字仍从返稿中取，不接受另一份正文。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManualAnswer {
    Pending,
    Done,
    Kept,
    Other(At),
    Gone,
}

/// 留给接库方归档的编辑决定。另行搁置的旧记录仍为未核。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Body(usize, RevisionOrigin),
    Match {
        old: Vec<usize>,
        new: Vec<usize>,
    },
    Copies {
        old: Range<usize>,
        new: Range<usize>,
    },
    /// 编辑认定为原批注。原文和自动识别的理由仍可在返稿与报告中核对。
    Comment {
        comment: usize,
        mark: MarkId,
        reply: Option<ReplyId>,
    },
    Response {
        mark: MarkId,
        answer: ManualAnswer,
    },
    Located(Vec<usize>, At),
    Unchecked {
        issue: Issue,
        affected: Vec<Impact>,
    },
}

/// 问题可以交给页面再带回来。不能拿另一次预览的下标拼成一次答复。
#[derive(Debug, Clone)]
pub struct Question {
    round: Rc<()>,
    issue: Issue,
    affected: Vec<Impact>,
}

impl Question {
    pub fn issue(&self) -> &Issue {
        &self.issue
    }
    /// 这些项将随段落重算。引文、依据或回应仍对不上的会重新列出。
    pub fn affected(&self) -> &[Impact] {
        &self.affected
    }
}

/// 错误码不包含书稿内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewError {
    /// 旧稿段号重复或章节有重叠、越界，请重新读入对应版本。
    InvalidBook,
    /// 预览或存版回执已换，请取回最新一份。
    Stale,
    /// 原字是否删除还没确定，请先处理待定修订。
    BodyPending,
    /// 选择不完整或相互矛盾，请按当前候选重选。
    InvalidChoice,
    /// 新旧版本或保存回执不符，请核实版本与保存结果。
    WrongVersion,
    /// 范围为空、重复、冲突或不属于本版，请重选。
    InvalidScope,
}

pub struct Preview<'a> {
    pub(super) input: Input<'a>,
    pub(super) draft: &'a Draft<'a>,
    pub(super) pairing: Pairing<'a>,
    pub(super) report: Report,
    round: Rc<()>,
    questions: Vec<Question>,
    decisions: Vec<Decision>,
    unchecked: Vec<Issue>,
    superseded: bool,
}

impl<'a> Preview<'a> {
    /// 以这一份排稿为准。先做纯文本配对，再用导出账和章、段、批注位置消歧。
    pub fn new(input: Input<'a>, draft: &'a Draft<'a>) -> Result<Self, ReviewError> {
        let decisions = match &draft.source {
            BodySource::Fresh => vec![],
            BodySource::Checked { old, choices }
                if old
                    .iter()
                    .map(|p| (p.id, p.text))
                    .eq(input.old.iter().map(|p| (p.id, p.text))) =>
            {
                choices.iter().map(|&(i, d)| Decision::Body(i, d)).collect()
            }
            _ => return Err(ReviewError::Stale),
        };
        let mut ids = HashSet::new();
        let old: Vec<_> = input.old.iter().map(|p| p.text).collect();
        let new = draft.texts();
        if input.old.iter().any(|p| !ids.insert(p.id)) {
            return Err(ReviewError::InvalidBook);
        }
        for (chapters, len) in [
            (input.old_chapters, old.len()),
            (input.new_chapters, new.len()),
        ] {
            let mut end = 0;
            for c in chapters {
                if c.paragraphs.start < end
                    || c.paragraphs.start > c.paragraphs.end
                    || c.paragraphs.end > len
                {
                    return Err(ReviewError::InvalidBook);
                }
                end = c.paragraphs.end;
            }
        }
        let pairing = pair(&old, &new);
        let report = reconcile(&input, draft, &pairing);
        let mut this = Self {
            input,
            draft,
            pairing,
            report,
            round: Rc::new(()),
            questions: vec![],
            decisions,
            unchecked: vec![],
            superseded: false,
        };
        originals::verify(&mut this);
        this.ask();
        Ok(this)
    }

    pub fn pairing(&self) -> &Pairing<'a> {
        &self.pairing
    }
    /// 程序重算出的报告。人工判定的批注来历和回应单列在 decisions，不能冒充自动证据。
    pub fn report(&self) -> &Report {
        &self.report
    }
    pub fn questions(&self) -> &[Question] {
        &self.questions
    }
    pub fn decisions(&self) -> &[Decision] {
        &self.decisions
    }
    pub fn unchecked(&self) -> &[Issue] {
        &self.unchecked
    }
    pub fn operations(&self) -> usize {
        self.decisions.len()
    }
    /// 已经操作过的也算在内。只推荐，不改变路径或旧记录。
    pub fn recommend_version(&self) -> bool {
        let why = self.version_reasons();
        why.questions || why.removed
    }
    pub fn version_reasons(&self) -> VersionReasons {
        let written = |i: usize| !self.input.old[i].text.trim().is_empty();
        let total = (0..self.input.old.len()).filter(|&i| written(i)).count();
        // 待核、挪动和拆并的都还有去向，不在此列。编辑确认已删的也是删稿。
        let gone = self
            .pairing
            .links()
            .iter()
            .filter(|l| l.kind == ai7_text::LinkKind::Removed)
            .flat_map(|l| &l.old)
            .filter(|&&i| written(i))
            .count();
        VersionReasons {
            questions: self.operations() + self.questions.len() > LIMIT,
            removed: gone >= CUT && gone * CUT_SHARE >= total,
        }
    }
    /// 仅表示正文已经能定稿，和标记是否对回、模型产物是否能沿用无关。
    pub fn ready(&self) -> bool {
        !self.superseded && self.report.pending_revisions.is_empty()
    }

    fn validate(&self, q: &Question) -> Result<(), ReviewError> {
        if self.superseded || !Rc::ptr_eq(&q.round, &self.round) {
            return Err(ReviewError::Stale);
        }
        Ok(())
    }

    /// 一次提交各处单独的正文取舍。成功后原预览失效，须按新段界重新划章和预览。
    pub fn decide_body(
        &mut self,
        answers: &[(&Question, RevisionOrigin)],
    ) -> Result<Draft<'a>, ReviewError> {
        let mut choices = HashMap::new();
        if answers.is_empty() || answers.len() != self.report.pending_revisions.len() {
            return Err(ReviewError::InvalidChoice);
        }
        for &(q, origin) in answers {
            self.validate(q)?;
            let Issue::Body(i) = q.issue else {
                return Err(ReviewError::InvalidChoice);
            };
            if choices.insert(i, origin).is_some() {
                return Err(ReviewError::InvalidChoice);
            }
        }
        let d = self.draft;
        let mut next =
            Draft::with_confirmed(d.document, self.input.old, d.ledger, d.signers, &choices);
        if !next.pending_revisions().is_empty() {
            return Err(ReviewError::BodyPending);
        }
        next.source = BodySource::Checked {
            old: self.input.old,
            choices: self
                .report
                .pending_revisions
                .iter()
                .map(|&i| (i, choices[&i]))
                .collect(),
        };
        self.superseded = true;
        Ok(next)
    }

    fn current(&self, q: &Question) -> Result<(), ReviewError> {
        self.validate(q)?;
        if !self.ready() {
            return Err(ReviewError::BodyPending);
        }
        Ok(())
    }

    /// 新侧传空明确表示原段已删。可选一对一、拆段或并段。
    pub fn match_paragraphs(
        &mut self,
        q: &Question,
        old: &[usize],
        new: &[usize],
    ) -> Result<(), ReviewError> {
        self.current(q)?;
        let Some(&i) = old.first() else {
            return Err(ReviewError::InvalidChoice);
        };
        match &q.issue {
            Issue::Origin { old, .. } if old.contains(&i) => {}
            Issue::Copies { old, .. } if old.contains(&i) => {}
            _ => return Err(ReviewError::InvalidChoice),
        }
        self.apply(
            &[(old, new)],
            Decision::Match {
                old: old.to_vec(),
                new: new.to_vec(),
            },
        )
    }

    pub fn choose_copy(&mut self, q: &Question, which: usize) -> Result<(), ReviewError> {
        self.current(q)?;
        let Issue::Copies { old, alternatives } = &q.issue else {
            return Err(ReviewError::InvalidChoice);
        };
        let new = alternatives.get(which).ok_or(ReviewError::InvalidChoice)?;
        let pairs: Vec<_> = old.clone().zip(new.clone()).collect();
        let choices: Vec<_> = pairs
            .iter()
            .map(|(i, j)| (std::slice::from_ref(i), std::slice::from_ref(j)))
            .collect();
        self.apply(
            &choices,
            Decision::Copies {
                old: old.clone(),
                new: new.clone(),
            },
        )
    }

    fn apply(
        &mut self,
        choices: &[(&[usize], &[usize])],
        decision: Decision,
    ) -> Result<(), ReviewError> {
        let next = self
            .pairing
            .confirm(choices)
            .ok_or(ReviewError::InvalidChoice)?;
        self.report = reconcile(&self.input, self.draft, &next);
        self.pairing = next;
        self.decisions.push(decision);
        originals::protect(self);
        self.ask();
        Ok(())
    }

    fn original(&self, source: ParagraphId, to: usize) -> Option<&str> {
        let link = self
            .pairing
            .links()
            .iter()
            .find(|link| link.new.contains(&to))?;
        if matches!(
            link.kind,
            ai7_text::LinkKind::Unclear | ai7_text::LinkKind::Removed
        ) {
            return None;
        }
        link.old
            .iter()
            .map(|&i| self.input.old[i])
            .find(|p| p.id == source)
            .map(|p| p.text)
    }

    /// 对仍说不清位置的标记，编辑只能选回同一处完整引文。不会替编辑改引文或改处置。
    pub fn locate(&mut self, q: &Question, at: At) -> Result<(), ReviewError> {
        self.current(q)?;
        let Issue::Check(Impact::Held(i)) = q.issue else {
            return Err(ReviewError::InvalidChoice);
        };
        let source = &self.input.held[i].at;
        let quote = &source.quote;
        let text = &self
            .draft
            .laid()
            .get(at.paragraph)
            .ok_or(ReviewError::InvalidChoice)?
            .text;
        if self.original(source.paragraph, at.paragraph).is_none()
            || quote.is_empty()
            || at.range.slice(text).ok() != Some(quote)
            || at.range.expand(text).ok() != Some(at.range)
        {
            return Err(ReviewError::InvalidChoice);
        }
        let mut indices = Vec::new();
        for &impact in &q.affected {
            let Impact::Held(index) = impact else {
                return Err(ReviewError::InvalidChoice);
            };
            indices.push(index);
        }
        for &index in &indices {
            self.report.held[index].place = Place::Kept(at);
        }
        self.decisions.push(Decision::Located(indices, at));
        self.retire(q);
        Ok(())
    }

    /// 对同号异文或有多个可能来历的批注，编辑可以指定导出记录。
    /// 不改写自动识别结果，不把人工认领反过来用作正文、建议或其他批注的证据。
    pub fn confirm_comment(
        &mut self,
        q: &Question,
        mark: MarkId,
        reply: Option<ReplyId>,
    ) -> Result<(), ReviewError> {
        self.current(q)?;
        let Issue::Comment(comment) = q.issue else {
            return Err(ReviewError::InvalidChoice);
        };
        let CommentFate::Unsettled {
            why: super::Why::TextChanged | super::Why::Ambiguous,
            candidates,
            ..
        } = &self.report.comments[comment]
        else {
            return Err(ReviewError::InvalidChoice);
        };
        // 段落改变后“在哪一段”的证据还会重算，不能预先据此认领。
        if self
            .questions
            .iter()
            .any(|q| matches!(q.issue, Issue::Origin { .. } | Issue::Copies { .. }))
            || !candidates.contains(&(mark, reply))
            || self.report.comments.iter().any(
                |c| matches!(c, CommentFate::Own { mark:m,reply:r,.. } if (*m,*r)==(mark,reply)),
            )
            || self
                .decisions
                .iter()
                .any(|d| matches!(d,Decision::Comment {mark:m,reply:r,..} if (*m,*r)==(mark,reply)))
        {
            return Err(ReviewError::InvalidChoice);
        }
        self.decisions.push(Decision::Comment {
            comment,
            mark,
            reply,
        });
        self.retire(q);
        Ok(())
    }

    // 手选另改也必须能从末次导出账找到原处。允许一侧旁改，但不能越过仍在的原文。
    fn actual_change(&self, mark: MarkId, at: At) -> Option<()> {
        let row = self.draft.ledger.iter().rev().find(|r| {
            r.mark == Some(mark)
                && r.reply.is_none()
                && (r.removed.is_some() || r.inserted.is_some())
        })?;
        let old = self.original(row.paragraph, at.paragraph)?;
        let text = &self.draft.laid().get(at.paragraph)?.text;
        let was = row.removed.as_deref().unwrap_or_default();
        let suggested = row.inserted.as_deref().unwrap_or_default();
        let now = at.range.slice(text).ok()?;
        if at.range.expand(text).ok()? != at.range || now == was || now == suggested {
            return None;
        }
        let before = &row.before;
        let after = &row.after;
        let full = format!("{before}{was}{after}");
        if full.is_empty()
            || !matches!(
                ai7_text::find_quote(old, &full),
                ai7_text::QuoteMatch::Once(_)
            )
            || (before.is_empty() && !old.starts_with(&full))
            || (after.is_empty() && !old.ends_with(&full))
        {
            return None;
        }
        let left = TextRange::new(0, at.range.start).slice(text).ok()?;
        let right = &text[left.len() + now.len()..];
        let first = if before.is_empty() {
            left.is_empty()
        } else {
            left.ends_with(before)
        };
        let last = if after.is_empty() {
            right.is_empty()
        } else {
            right.starts_with(after)
        };
        // 前后无字只可作段界。若一侧文本已变，至少保留紧挨所选范围的原字。
        if (!first
            && (text.contains(before) || before.chars().next_back() != left.chars().next_back()))
            || (!last && (text.contains(after) || after.chars().next() != right.chars().next()))
        {
            return None;
        }
        ((first && !before.is_empty()) || (last && !after.is_empty()) || (first && last))
            .then_some(())
    }

    /// 记录编辑对单条回应的判断。只对当前问题有效，不改正文或标记处置。
    pub fn confirm_response(
        &mut self,
        q: &Question,
        answer: ManualAnswer,
    ) -> Result<(), ReviewError> {
        self.current(q)?;
        let Issue::Check(Impact::Response(i)) = q.issue else {
            return Err(ReviewError::InvalidChoice);
        };
        let row = &self.report.responses[i];
        if row.answer != Answer::Unsure
            || self
                .questions
                .iter()
                .any(|q| matches!(q.issue, Issue::Origin { .. } | Issue::Copies { .. }))
        {
            return Err(ReviewError::InvalidChoice);
        }
        if let ManualAnswer::Other(at) = answer {
            self.actual_change(row.mark, at)
                .ok_or(ReviewError::InvalidChoice)?;
        }
        self.decisions.push(Decision::Response {
            mark: row.mark,
            answer,
        });
        self.retire(q);
        Ok(())
    }

    /// 独立疑问可以留待以后，不把它标成已认准。正文和归属不能借此跳过。
    pub fn leave_unchecked(&mut self, q: &Question) -> Result<(), ReviewError> {
        self.current(q)?;
        if !matches!(
            q.issue,
            Issue::Check(_) | Issue::Comment(_) | Issue::Revision(_)
        ) {
            return Err(ReviewError::InvalidChoice);
        }
        self.decisions.push(Decision::Unchecked {
            issue: q.issue.clone(),
            affected: q.affected.clone(),
        });
        self.unchecked.push(q.issue.clone());
        self.retire(q);
        Ok(())
    }

    fn retire(&mut self, q: &Question) {
        self.round = Rc::new(());
        self.questions.retain(|item| item.issue != q.issue);
        for item in &mut self.questions {
            item.round = self.round.clone();
        }
    }

    fn ask(&mut self) {
        // 同轮已人工定位的引文不随另一个组的重算退回。正文始终没有变化。
        for decision in &self.decisions {
            if let Decision::Located(indices, at) = decision {
                for &i in indices {
                    self.report.held[i].place = Place::Kept(*at);
                }
            }
        }
        self.round = Rc::new(());
        let mut questions = Vec::new();
        let mut add = |issue| {
            let i = questions.len();
            questions.push(Question {
                round: self.round.clone(),
                issue,
                affected: vec![],
            });
            i
        };
        let body = &self.report.pending_revisions;
        for &i in body {
            add(Issue::Body(i));
        }
        let mut by_paragraph = HashMap::new();
        for issue in originals::groups(self) {
            let slot = add(issue.clone());
            match issue {
                Issue::Origin { old, .. } => {
                    for i in old {
                        by_paragraph.insert(self.input.old[i].id, slot);
                    }
                }
                Issue::Copies { old, .. } => {
                    for i in old {
                        by_paragraph.insert(self.input.old[i].id, slot);
                    }
                }
                _ => unreachable!(),
            }
        }
        for (i, c) in self.report.comments.iter().enumerate() {
            if matches!(c, CommentFate::Unsettled { .. }) {
                add(Issue::Comment(i));
            }
        }
        for (i, r) in self.report.revisions.iter().enumerate() {
            if matches!(r, RevisionFate::Unsettled { .. }) && body.binary_search(&i).is_err() {
                add(Issue::Revision(i));
            }
        }
        let mut quotes = HashMap::new();
        let mut linked = |paragraph, impact: Impact, pending: bool| {
            if let Some(&slot) = by_paragraph.get(&paragraph) {
                questions[slot].affected.push(impact);
            } else if pending {
                // 同段、同一段内位置、同一引文才是同一个定位问题。意见的依据和回应另问。
                if let Impact::Held(i) = impact {
                    let span = &self.input.held[i].at;
                    let key = (
                        paragraph,
                        span.range.start,
                        span.range.end,
                        span.quote.as_str(),
                    );
                    let slot = *quotes.entry(key).or_insert(questions.len());
                    if slot < questions.len() {
                        questions[slot].affected.push(impact);
                        return;
                    }
                }
                questions.push(Question {
                    round: self.round.clone(),
                    issue: Issue::Check(impact),
                    affected: vec![impact],
                });
            }
        };
        let pending: HashSet<_> = self
            .draft
            .hunks
            .iter()
            .filter(|h| h.revisions.iter().any(|i| body.binary_search(i).is_ok()))
            .flat_map(|h| h.half.iter().copied())
            .collect();
        let proposals: HashMap<_, _> = self
            .draft
            .ledger
            .iter()
            .filter_map(|r| {
                r.mark
                    .filter(|_| r.reply.is_none() && (r.removed.is_some() || r.inserted.is_some()))
                    .map(|m| (m, r.paragraph))
            })
            .collect();
        for (i, r) in self.report.responses.iter().enumerate() {
            if !pending.contains(&r.mark) {
                linked(
                    proposals[&r.mark],
                    Impact::Response(i),
                    r.answer == Answer::Unsure,
                );
            }
        }
        for (i, (held, item)) in self.input.held.iter().zip(&self.report.held).enumerate() {
            linked(
                held.at.paragraph,
                Impact::Held(i),
                matches!(item.place, Place::Relocate { .. }),
            );
            for (basis, span) in held.basis.iter().enumerate() {
                linked(
                    span.paragraph,
                    Impact::Basis { held: i, basis },
                    // 前提已删、已改的并排展示，不代替编辑撤销，也不另要求确认。
                    item.lost.iter().any(|l| {
                        l.basis == basis && matches!(l.place, Place::Relocate { near: None })
                    }),
                );
            }
        }
        questions.retain(|q| !self.unchecked.contains(&q.issue));
        self.questions = questions;
    }
}
