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
    record_score, screen_draft, spoiler_questions, version_for_task, versions::finish,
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
    /// 序号照本次 spoiler_questions 的结果。true 表示已核实会泄底。
    pub spoiler_answers: &'a [(usize, bool)],
    pub made: &'a Made<'a>,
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
    if prepared.retry_title || !prepared.retry.is_empty() {
        return Ok(Published::RewriteNeeded);
    }
    let report = screen_draft(
        &prepared.draft,
        check::Article {
            channel,
            ..delivery.context
        },
    );
    if !report.blocks.is_empty() {
        return Ok(Published::Blocked(report));
    }
    let questions = spoiler_questions(&report);
    if delivery
        .spoiler_answers
        .iter()
        .any(|(id, yes)| *id < questions.len() && *yes)
    {
        return Ok(Published::Blocked(report));
    }
    if (0..questions.len()).any(|id| {
        delivery
            .spoiler_answers
            .iter()
            .filter(|answer| answer.0 == id)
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
        } => Some(calculate(
            method,
            reply,
            paragraphs,
            stale,
            previous.as_ref(),
        )),
    };
    if matches!(
        kind,
        DocumentKind::EditorialReport | DocumentKind::AuthorReport
    ) && score.is_none()
    {
        return Ok(Published::ScoreNeeded);
    }
    let outcome = finish(write, started, &prepared.draft, Some(delivery.made), now)?;
    if matches!(outcome, Written::Saved { .. })
        && let Some(score) = score
        && let Some(version) = version_for_task(write, started.document(), started.task())?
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
