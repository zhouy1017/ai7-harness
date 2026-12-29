//! 完稿在写库之前重新对稿件检查。需要程序和模型共同判断的结果留给调用者续跑。

use std::collections::BTreeSet;

use ai7_protocol::{
    error::ServiceError,
    ids::ParagraphId,
    ops::{
        documents::{Conclusion, DocumentSource},
        findings::Finding,
    },
    work::terms::{Channel, DocumentKind},
};
use ai7_runtime::ops::shown::Shown;
use ai7_store::queue::Write;

use crate::{
    calc::{Itemized, Method},
    check,
};

use super::{
    Made, Notice, PreparedDraft, ScoreReply, Started, Written, itemized_report, read_score,
    record_score, result_version, spoiler_questions,
    versions::{finish, prior_receipt},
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
    pub context: super::ReviewContext<'a>,
    /// 问题号照本次 spoiler_questions 的结果。true 表示已核实会泄底。
    pub spoiler_answers: &'a [(String, bool)],
    pub made: &'a Made<'a>,
    pub rating: Rating<'a>,
}

pub enum Published {
    RewriteNeeded(Vec<Notice>),
    Missing(Vec<&'static str>),
    ScoreNeeded,
    /// 只退回评分步骤，不能把依据说法送给写作者。
    ScoreCorrection(Vec<Notice>),
    FactsNeeded(Vec<check::SentenceAt>),
    ReviewNeeded(check::Report),
    Blocked(check::Report),
    Written {
        outcome: Written,
        /// 重投只给原回执，原核查说明由 read_checks 读取。
        checked: Option<check::Report>,
        notices: Vec<Notice>,
        /// 只供编辑和评分步骤查看。
        internal_notices: Vec<Notice>,
    },
}

/// 本地复核和真正写进去是同一个调用，结果与评分一起交，失败由写事务退回。
pub fn publish(
    write: &mut Write<'_>,
    started: &Started,
    delivery: Delivery<'_>,
    now: i64,
) -> Result<Published, ServiceError> {
    if let Some(outcome) = prior_receipt(write, started)? {
        return Ok(Published::Written {
            outcome,
            checked: None,
            internal_notices: vec![],
            notices: vec![],
        });
    }
    let (kind, channel) = started.destination(write)?;
    let prepared = delivery.prepared;
    let mut notices = prepared.notices.clone();
    let mut internal_notices = Vec::new();
    if prepared.draft.body.sections.is_empty() || prepared.retry_title || !prepared.retry.is_empty()
    {
        return Ok(Published::RewriteNeeded(notices));
    }
    if kind == DocumentKind::ItemizedReport || delivery.made.used.task != started.task() {
        return Err(ai7_manuscript::record::refused(
            "请核对文档种类和这次写稿任务",
        ));
    }
    let context = super::ReviewContext {
        channel,
        ..delivery.context
    };
    if channel == Channel::Author && author_scores(prepared, &mut notices) {
        return Ok(Published::RewriteNeeded(notices));
    }
    if channel == Channel::Author && context.materials.is_none() {
        return Ok(Published::Missing(vec!["对内材料清单"]));
    }
    if channel == Channel::External {
        let mut missing = Vec::new();
        if context.manuscript.is_none() {
            missing.push("核对引文用的稿件");
        }
        if context.sources.is_none() {
            missing.push("逐句事实依据");
        }
        if context.secrets.is_none() {
            missing.push("谜底清单");
        }
        if context.materials.is_none() {
            missing.push("对内材料清单");
        }
        if delivery.made.manuscript.is_none() && started.from().is_none() {
            missing.push("依据稿版本");
        }
        if !missing.is_empty() {
            return Ok(Published::Missing(missing));
        }
    }
    let (report, reviewable) = super::writing::screened(&prepared.draft, context);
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
    if channel == Channel::External
        && let Some(sources) = context.sources
    {
        let missing = unanswered(&prepared.draft, sources);
        if !missing.is_empty() {
            return Ok(Published::FactsNeeded(missing));
        }
    }
    let previous = started
        .from()
        .map(|id| read_score(write, id))
        .transpose()?
        .flatten();
    let old_relies = previous
        .as_ref()
        .map(|s| s.relies.clone())
        .unwrap_or_default();
    let mut score = match delivery.rating {
        Rating::Keep => previous,
        Rating::Rate {
            method,
            reply,
            paragraphs,
            stale,
        } => {
            let (scored, reviews, corrections) =
                super::scoring::assess(method, reply, paragraphs, stale, previous.as_ref());
            if !corrections.is_empty() {
                return Ok(Published::ScoreCorrection(corrections));
            }
            internal_notices.extend(reviews);
            if scored.sheet.total.is_none()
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
        let Some(score) = &mut score else {
            return Ok(Published::ScoreNeeded);
        };
        if let Some(changed) = &prepared.changed_items {
            let mut comments = prepared.comments.clone();
            for (key, _) in &mut comments {
                let mut matches = score
                    .sheet
                    .items
                    .iter()
                    .filter(|one| one.key == *key || one.name == *key);
                if let Some(item) = matches.next()
                    && matches.next().is_none()
                {
                    *key = item.key.clone();
                }
            }
            let (sheet, missing) = crate::calc::recomment(&score.sheet, changed, &comments);
            if !missing.is_empty() {
                return Ok(Published::RewriteNeeded(
                    missing
                        .iter()
                        .map(|key| Notice::new(key, "", "缺少本项的新评语"))
                        .collect(),
                ));
            }
            score.sheet = sheet;
        }
        if !super::scoring::complete(score, prepared.read_through) {
            return Ok(Published::ScoreNeeded);
        }
        let mut retry = false;
        let mut relies = std::collections::BTreeMap::new();
        for section in &prepared.draft.body.sections {
            if let Some(mut on) = prepared.relies.get(&section.key).cloned().or_else(|| {
                old_relies
                    .get(&section.key)
                    .filter(|_| prepared.retained.contains(&section.key))
                    .cloned()
            }) {
                let valid = normalize(
                    &mut on.items,
                    score.sheet.items.iter().map(|i| (&i.key, &i.name)),
                ) && normalize(
                    &mut on.risks,
                    score.sheet.risks.iter().map(|r| (&r.key, &r.name)),
                );
                if !valid {
                    notices.push(Notice::new(
                        &section.key,
                        "",
                        "评分项或风险项对不上，请核对项名",
                    ));
                    retry = true;
                }
                if on == Default::default() {
                    notices.push(Notice::new(
                        &section.key,
                        "",
                        "没有列明这一节的评分依据，请看一眼",
                    ));
                }
                relies.insert(section.key.clone(), on);
            } else if section.set_by != ai7_protocol::work::standard::SetBy::Editor
                && !prepared.retained.contains(&section.key)
                && !super::scan::is_other(section)
            {
                notices.push(Notice::new(
                    &section.key,
                    "",
                    "请写明这一节所依据的评分项和风险项",
                ));
                retry = true;
            }
            for passage in super::writing::visible_words(section) {
                if let Some(line) = contradiction(passage.text, score.sheet.conclusion) {
                    notices.push(Notice::new(
                        &section.key,
                        line,
                        "正文和评估结论不一致，请核对",
                    ));
                    retry |= section.set_by != ai7_protocol::work::standard::SetBy::Editor;
                } else if let Some(line) = unclear(passage.text) {
                    notices.push(Notice::new(
                        &section.key,
                        line,
                        "请看一眼这句话是否和评估结论一致",
                    ));
                }
            }
        }
        if retry {
            return Ok(Published::RewriteNeeded(notices));
        }
        score.relies = relies;
    }
    let outcome = finish(write, started, &prepared.draft, Some(delivery.made), now)?;
    if !matches!(outcome, Written::Closed) {
        let version =
            result_version(write, started)?.ok_or_else(ai7_manuscript::record::corrupt)?;
        let basis = version.version.manuscript_version;
        if basis.is_none() && channel == Channel::External {
            return Err(ai7_manuscript::record::refused(
                "缺少依据稿版本，请重新选择稿件",
            ));
        }
        let mut lines = report.lines();
        if matches!(
            report.items.get(&check::Check::Meaning),
            Some(check::State::NotDone)
        ) {
            lines.push("意思没有查".into());
        }
        let saved = super::SavedChecks {
            lines,
            internal_notices: internal_notices.clone(),
            notices: notices.clone(),
            spoiler_reviews: questions.len(),
        };
        let mut passed = report.clone();
        // spoiler_questions 只略过揭底前已明说的，其余每条在上面都确认恰有一个“不泄底”答复。
        if reviewable {
            passed.items.insert(
                check::Check::Spoilers,
                check::State::Done("每条谜底都已复核".into()),
            );
        }
        super::checks::stamp(write, version.id, basis, &passed, &saved)?;
        if let Some(score) = score {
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
    }
    Ok(Published::Written {
        outcome,
        checked: Some(report),
        internal_notices,
        notices,
    })
}

/// 给作者的意见不报分。只认有打分语境或写明分母的数字，时长和钟点不是分数。
fn has_score(line: &str) -> bool {
    let compact = line.split_whitespace().collect::<String>();
    let number = |c: char| {
        c.is_ascii_digit()
            || "０１２３４５６７８９零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰"
                .contains(c)
    };
    for label in ["总分", "得分", "评分", "打分", "满分"] {
        for (i, _) in compact.match_indices(label) {
            let tail = compact[i + label.len()..].trim_start_matches([
                ':', '：', '为', '是', '约', '达', '到', '在', '=', '给', '了', '有', '共',
            ]);
            if tail.starts_with(number) {
                return true;
            }
        }
    }
    for mark in ["分之", "/", "／"] {
        for (at, _) in compact.match_indices(mark) {
            if !compact[..at].ends_with(number) {
                continue;
            }
            let denominator = &compact[at + mark.len()..];
            if mark == "分之" && denominator.starts_with(number) {
                return true;
            }
            if ["100", "１００", "一百"].iter().any(|hundred| {
                denominator
                    .strip_prefix(hundred)
                    .is_some_and(|rest| !rest.starts_with(number))
            }) {
                return true;
            }
        }
    }
    false
}

fn author_scores(prepared: &PreparedDraft, notices: &mut Vec<Notice>) -> bool {
    use ai7_protocol::work::standard::SetBy;
    let mut retry = false;
    let mut inspect = |key: &str, text: &str, editor: bool| {
        for line in ai7_text::sentences(text)
            .into_iter()
            .filter_map(|s| s.slice(text).ok())
            .filter(|s| has_score(s))
        {
            notices.push(Notice::new(key, line, "给作者的稿件不写分数，请核对这一句"));
            retry |= !editor;
        }
    };
    inspect(
        "标题",
        &prepared.draft.title,
        prepared.title_by == SetBy::Editor,
    );
    for section in &prepared.draft.body.sections {
        for p in super::writing::section_passages(section) {
            inspect(&section.key, p.text, section.set_by == SetBy::Editor);
        }
    }
    retry
}

fn unanswered(draft: &super::Draft, sources: check::Sources<'_>) -> Vec<check::SentenceAt> {
    check::factual_sentences(&super::writing::passages(draft))
        .into_iter()
        .map(|(at, _)| at)
        .filter(|at| {
            let mut claims = sources.claims.iter().filter(|c| c.at == *at);
            if claims
                .clone()
                .any(|c| matches!(c.basis, check::Basis::Opinion))
                && !claims.any(|c| matches!(c.basis,check::Basis::Grounds(ids) if !ids.is_empty()))
            {
                return false;
            }
            let mut answers = sources
                .answers
                .unwrap_or_default()
                .iter()
                .filter(|a| a.at == *at)
                .map(|a| a.said.trim());
            let Some(first) = answers.next() else {
                return true;
            };
            !matches!(first, "支持" | "部分" | "不支持") || answers.any(|a| a != first)
        })
        .collect()
}

fn normalize<'a>(
    keys: &mut BTreeSet<String>,
    allowed: impl Iterator<Item = (&'a String, &'a String)> + Clone,
) -> bool {
    let mut normalized = BTreeSet::new();
    for key in keys.iter() {
        let mut matches = allowed
            .clone()
            .filter(|(id, name)| key == *id || key == *name);
        let Some((id, _)) = matches.next() else {
            return false;
        };
        if matches.next().is_some() {
            return false;
        }
        normalized.insert(id.clone());
    }
    *keys = normalized;
    true
}

pub(super) fn contradiction(text: &str, expected: Option<Conclusion>) -> Option<&str> {
    ai7_text::sentences(text)
        .into_iter()
        .filter_map(|r| r.slice(text).ok())
        .find(|line| {
            let s = line.split_whitespace().collect::<String>();
            // 明列的四种结论要逐一对上。普通否定句只说明目前不能推荐。
            let statement = s.trim_end_matches(['。', '！', '!', '.', '”', '」']);
            let stated = statement.split_once("结论").map_or(statement, |(_, tail)| {
                tail.trim_start_matches(['为', '是', '：', ':', '“', '「'])
            });
            if let Some(choice) = match stated {
                "暂缓" => Some(Conclusion::Postpone),
                "不推荐" => Some(Conclusion::Decline),
                "修改后再议" => Some(Conclusion::ReviseFirst),
                "推荐出版" if !conditional(&s) => Some(Conclusion::Recommend),
                _ => None,
            } {
                return expected != Some(choice);
            }
            if conditional(&s) {
                return false;
            }
            expected != Some(Conclusion::Recommend) && recommends(&s)
        })
}

fn conditional(s: &str) -> bool {
    s.contains('不')
        || s.contains("修改后再")
        || s.split_once('待')
            .is_some_and(|(_, tail)| tail.contains('再'))
}

fn recommends(sentence: &str) -> bool {
    ["推荐", "建议"].iter().any(|verb| {
        sentence.match_indices(verb).any(|(at, _)| {
            let tail = &sentence[at + verb.len()..];
            ["出版", "本书出版", "该书出版", "此书出版"]
                .iter()
                .any(|phrase| {
                    tail.strip_prefix(phrase).is_some_and(|rest| {
                        rest.is_empty()
                            || rest.starts_with(|c: char| {
                                c.is_ascii_punctuation()
                                    || "。！？；，、：……—）】》」』”’".contains(c)
                            })
                    })
                })
        })
    })
}

fn unclear(text: &str) -> Option<&str> {
    ai7_text::sentences(text)
        .into_iter()
        .filter_map(|r| r.slice(text).ok())
        .find(|line| {
            let s = line.split_whitespace().collect::<String>();
            s.contains("出版")
                && (s.contains("建议") || s.contains("推荐"))
                && (!recommends(&s) || conditional(&s))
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

#[cfg(test)]
mod tests {
    use super::{Conclusion::*, contradiction};

    #[test]
    fn fourth_recommendations_exclude_advice_and_conditions() {
        for line in [
            "建议核对出版年份。",
            "建议作者修改后再出版。",
            "建议补上原出版信息。",
            "推荐语里的出版年份写错了。",
            "不建议现阶段出版。",
            "待核查后再推荐出版。",
            "暂不建议此书出版。",
            "建议出版前先改好。",
        ] {
            assert!(contradiction(line, Some(Decline)).is_none(), "{line}");
        }
        for line in [
            "推荐出版。",
            "建议出版",
            "建议本书出版，另附修改建议。",
            "推荐该书出版。",
            "推荐此书出版！",
            "推荐本书出版。",
        ] {
            assert!(contradiction(line, Some(ReviseFirst)).is_some(), "{line}");
        }
    }

    #[test]
    fn review_distinguishes_stated_conclusions_from_negation() {
        for text in ["建议出版社核对地名。", "不建议推荐出版。"] {
            assert!(contradiction(text, Some(ReviseFirst)).is_none());
        }
        for (text, expected) in [
            ("结论为推荐本书出版。", Recommend),
            ("结论为修改后再议。", ReviseFirst),
            ("结论为暂缓。", Postpone),
            ("结论为不推荐。", Decline),
        ] {
            for actual in [Recommend, ReviseFirst, Postpone, Decline] {
                assert_eq!(
                    contradiction(text, Some(actual)).is_some(),
                    actual != expected
                );
            }
        }
        assert!(contradiction("目前不能推荐出版。", Some(ReviseFirst)).is_none());
    }
}
