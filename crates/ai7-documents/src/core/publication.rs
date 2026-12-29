//! 完稿在写库之前重新对稿件检查。需要程序和模型共同判断的结果留给调用者续跑。

use std::collections::BTreeSet;

use ai7_protocol::{
    error::ServiceError,
    ids::ParagraphId,
    ops::{documents::DocumentSource, findings::Finding},
    work::terms::{Channel, DocumentKind},
};
use ai7_runtime::ops::shown::Shown;
use ai7_store::queue::Write;

use crate::{
    calc::{Itemized, Method},
    check,
};

use super::{
    Made, PreparedDraft, ScoreReply, Started, Written, calculate, itemized_report, read_score,
    record_score, result_version, screen_draft, spoiler_questions, versions::finish,
};

pub enum Rating<'a> {
    Keep,
    Rate {
        method: &'a Method,
        reply: ScoreReply,
        paragraphs: &'a [Shown],
        stale: &'a BTreeSet<ParagraphId>,
    },
}

pub struct Delivery<'a> {
    pub prepared: &'a PreparedDraft,
    pub context: check::Article<'a>,
    /// 问题号照本次 spoiler_questions 的结果。true 表示已核实会泄底。
    pub spoiler_answers: &'a [(String, bool)],
    pub made: &'a Made<'a>,
    pub links: &'a [super::EvidenceLink],
    pub rating: Rating<'a>,
}

pub enum Published {
    RewriteNeeded,
    ScoreNeeded,
    ReviewNeeded(check::Report),
    Blocked(check::Report),
    Written {
        outcome: Written,
        checked: check::Report,
    },
}

/// 本地复核和真正写进去是同一个调用，结果与评分一起交，失败由写事务退回。
pub fn publish(
    write: &mut Write<'_>,
    started: &Started,
    delivery: Delivery<'_>,
    now: i64,
) -> Result<Published, ServiceError> {
    let (kind, channel) = started.destination(write)?;
    let prepared = delivery.prepared;
    if prepared.draft.body.sections.is_empty() || prepared.retry_title || !prepared.retry.is_empty()
    {
        return Ok(Published::RewriteNeeded);
    }
    if kind == DocumentKind::ItemizedReport || delivery.made.used.task != started.task() {
        return Err(ai7_manuscript::record::refused(
            "请核对文档种类和这次写稿任务",
        ));
    }
    let context = check::Article {
        channel,
        ..delivery.context
    };
    let report = screen_draft(&prepared.draft, context);
    let questions = spoiler_questions(&prepared.draft, context, &report);
    // 确凿的拦截不允许凭模型答复放行。疑点必须逐条拿到这一稿的复核结果。
    if !report.blocks.is_empty()
        || questions.iter().any(|q| {
            delivery
                .spoiler_answers
                .iter()
                .any(|(id, yes)| id == &q.id && *yes)
        })
    {
        return Ok(Published::Blocked(report));
    }
    if questions.iter().any(|q| {
        delivery
            .spoiler_answers
            .iter()
            .filter(|(id, _)| id == &q.id)
            .count()
            != 1
    }) {
        return Ok(Published::ReviewNeeded(report));
    }
    let previous = started
        .from()
        .map(|id| read_score(write, id))
        .transpose()?
        .flatten();
    let score = match delivery.rating {
        Rating::Keep => previous,
        Rating::Rate {
            method,
            reply,
            paragraphs,
            stale,
        } => {
            let mut scored = calculate(method, reply, paragraphs, stale, previous.as_ref());
            if !super::scoring::reconcile(&mut scored, delivery.links)
                || method.risks.iter().any(|spec| {
                    !scored
                        .sheet
                        .risks
                        .iter()
                        .any(|r| r.key == spec.key && !r.note.trim().is_empty())
                })
            {
                return Ok(Published::ScoreNeeded);
            }
            Some(scored)
        }
    };
    if matches!(
        kind,
        DocumentKind::EditorialReport | DocumentKind::AuthorReport
    ) {
        let Some(score) = &score else {
            return Ok(Published::ScoreNeeded);
        };
        let sheet = &score.sheet;
        if !super::scoring::complete(score, prepared.read_through) {
            return Ok(Published::ScoreNeeded);
        }
        if sheet.conclusion != Some(ai7_protocol::ops::documents::Conclusion::Recommend)
            && super::writing::passages(&prepared.draft).iter().any(|one| {
                one.text
                    .split_whitespace()
                    .collect::<String>()
                    .replace("不推荐出版", "")
                    .contains("推荐出版")
            })
        {
            return Ok(Published::RewriteNeeded);
        }
    }
    let outcome = finish(write, started, &prepared.draft, Some(delivery.made), now)?;
    if !matches!(outcome, Written::Closed)
        && let Some(score) = score
        && let Some(version) = result_version(write, started)?
        && read_score(write, version.id)?.is_none()
    {
        record_score(
            write,
            started.book(),
            started.document(),
            version.id,
            DocumentSource::Ai7,
            &score,
            now,
        )?;
    }
    Ok(Published::Written {
        outcome,
        checked: report,
    })
}

/// 条目式专项报告只能给编辑，直接用同一清单生成正文和统计。
pub fn publish_itemized(
    write: &mut Write<'_>,
    started: &Started,
    title: &str,
    findings: &[Finding],
    now: i64,
) -> Result<(Written, Itemized), ServiceError> {
    if started.destination(write)? != (DocumentKind::ItemizedReport, Channel::Internal) {
        return Err(ai7_manuscript::record::refused("专项报告只交给编辑"));
    }
    let (draft, stats) = itemized_report(title, findings);
    Ok((finish(write, started, &draft, None, now)?, stats))
}
