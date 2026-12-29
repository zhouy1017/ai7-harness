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
    let previous = started
        .from()
        .map(|id| read_score(write, id))
        .transpose()?
        .flatten();
    if channel == Channel::Author {
        let names: Vec<_> = match &delivery.rating {
            Rating::Rate { method, .. } => method.items.iter().map(|i| i.name.as_str()).collect(),
            Rating::Keep => previous
                .iter()
                .flat_map(|s| s.sheet.items.iter().map(|i| i.name.as_str()))
                .collect(),
        };
        if author_scores(prepared, &names, &mut notices) {
            return Ok(Published::RewriteNeeded(notices));
        }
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
                let valid = normalize_relies(&mut on, score);
                if !valid {
                    notices.push(Notice::new(
                        &section.key,
                        "",
                        "评分项或风险项对不上，请核对项名",
                    ));
                    retry |= section.set_by != ai7_protocol::work::standard::SetBy::Editor;
                } else if on == Default::default() {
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
                } else if let Some(line) = unclear(passage.text, score.sheet.conclusion) {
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
fn digit(c: char) -> bool {
    c.is_ascii_digit() || ('０'..='９').contains(&c)
}

fn number(c: char) -> bool {
    digit(c) || "零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰".contains(c)
}

fn score_number(tail: &str) -> Option<(&str, &str)> {
    let tail = tail.trim_start_matches([
        ':', '：', '为', '是', '约', '达', '到', '在', '=', '给', '了', '有', '共', '“', '「', '‘',
        '"',
    ]);
    if !tail.starts_with(number) {
        return None;
    }
    let mut rest = tail.trim_start_matches(number);
    if let Some(part) = rest.strip_prefix(['.', '．', '点'])
        && part.starts_with(number)
    {
        rest = part.trim_start_matches(number);
    }
    if rest.starts_with("分之") || rest.starts_with("分钟") {
        return None;
    }
    Some((
        &tail[..tail.len() - rest.len()],
        rest.trim_start_matches(['”', '」', '’', '"']),
    ))
}

fn at_end(rest: &str) -> bool {
    rest.trim_matches(['。', '！', '？', '!', '?', '.', '…', '”', '」', '’', '"'])
        .is_empty()
}

fn has_score(line: &str, names: &[&str]) -> bool {
    score_phrase(line, names).is_some()
}

fn score_phrase(line: &str, names: &[&str]) -> Option<String> {
    let compact = line.split_whitespace().collect::<String>();
    let follows = |label: &str, accept: fn(&str, &str) -> bool| {
        compact.match_indices(label).find_map(|(i, _)| {
            let (value, rest) = score_number(&compact[i + label.len()..])?;
            if !accept(value, rest) {
                return None;
            }
            let after = rest.strip_prefix('分').unwrap_or(rest);
            Some(compact[i..compact.len() - after.len()].to_owned())
        })
    };
    for label in ["总分", "得分", "评分", "打分", "分数"] {
        if let Some(found) = follows(label, |value, rest| {
            value.starts_with(digit) || rest.starts_with('分') || at_end(rest)
        }) {
            return Some(found);
        }
    }
    for verb in ["得", "给", "打", "扣"] {
        if let Some(found) = follows(verb, |value, rest| {
            rest.strip_prefix('分')
                .is_some_and(|after| !matches!(value, "十" | "万") || at_end(after))
        }) {
            return Some(found);
        }
    }
    for (i, mark) in compact.match_indices(['/', '／']) {
        let denominator = &compact[i + mark.len()..];
        if compact[..i].ends_with(number)
            && let Some(after) = ["100", "10", "１００", "１０"].iter().find_map(|d| {
                denominator
                    .strip_prefix(d)
                    .filter(|rest| !rest.starts_with(number))
            })
        {
            let before = compact[..i].trim_end_matches(number);
            let before = before
                .strip_suffix(['.', '．', '点'])
                .filter(|s| s.ends_with(number))
                .map_or(before, |s| s.trim_end_matches(number));
            return Some(compact[before.len()..compact.len() - after.len()].to_owned());
        }
    }
    // 复合项也可能只写其中一个名称，例如“文学品质与作者声音”中的“文学品质”。
    names
        .iter()
        .flat_map(|name| std::iter::once(*name).chain(name.split(['与', '、'])))
        .filter(|name| !name.is_empty())
        .find_map(|name| follows(name, |_, rest| rest.strip_prefix('分').is_some_and(at_end)))
}

pub(super) fn author_scores(
    prepared: &PreparedDraft,
    names: &[&str],
    notices: &mut Vec<Notice>,
) -> bool {
    use ai7_protocol::work::standard::SetBy;
    let mut retry = false;
    let mut inspect =
        |key: &str, text: &str, editor: bool, seen: &[ai7_protocol::work::standard::Quoted]| {
            // 保持 UTF-16 长度不变，提示仍然指向原句。只遮住整段原话，不因引过一个数字就略过分数。
            let mut own = std::borrow::Cow::Borrowed(text);
            for quote in prepared
                .verified_literals
                .iter()
                .chain(seen.iter().map(|q| &q.quote))
            {
                if own.contains(quote) && has_score(quote, names) {
                    own = std::borrow::Cow::Owned(
                        own.replace(quote, &"#".repeat(quote.encode_utf16().count())),
                    );
                }
            }
            for sentence in ai7_text::sentences(text) {
                let Ok(line) = sentence.slice(text) else {
                    continue;
                };
                let Some(phrase) = score_phrase(sentence.slice(&own).unwrap_or(line), names) else {
                    continue;
                };
                notices.push(Notice::new(
                    key,
                    line,
                    &format!("给作者的稿件不写分数，“{phrase}”被当成了分数，请核对"),
                ));
                retry |= !editor;
            }
        };
    inspect(
        "标题",
        &prepared.draft.title,
        prepared.title_by == SetBy::Editor,
        &[],
    );
    for section in &prepared.draft.body.sections {
        let mut pending = vec![section];
        while let Some(part) = pending.pop() {
            let seen = part
                .entry
                .as_ref()
                .map(|entry| {
                    pending.extend(entry.merged.iter().rev());
                    entry.seen.as_slice()
                })
                .unwrap_or_default();
            for p in super::writing::visible_words(part) {
                inspect(&section.key, p.text, section.set_by == SetBy::Editor, seen);
            }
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

/// 两组都核完，保留仍然有效的依据。编辑的节只需提示，AI 的节要重写。
pub(super) fn normalize_relies(on: &mut crate::calc::Relies, score: &crate::calc::Scored) -> bool {
    let items = normalize(
        &mut on.items,
        score.sheet.items.iter().map(|i| (&i.key, &i.name)),
    );
    let risks = normalize(
        &mut on.risks,
        score.sheet.risks.iter().map(|i| (&i.key, &i.name)),
    );
    items && risks
}

fn normalize<'a>(
    keys: &mut BTreeSet<String>,
    allowed: impl Iterator<Item = (&'a String, &'a String)> + Clone,
) -> bool {
    let mut valid = true;
    *keys = keys
        .iter()
        .filter_map(|key| {
            let mut matches = allowed
                .clone()
                .filter(|(id, name)| key == *id || key == *name);
            if let (Some((id, _)), None) = (matches.next(), matches.next()) {
                Some(id.clone())
            } else {
                valid = false;
                None
            }
        })
        .collect();
    valid
}

pub(super) fn contradiction(text: &str, expected: Option<Conclusion>) -> Option<&str> {
    ai7_text::sentences(text)
        .into_iter()
        .filter_map(|r| r.slice(text).ok())
        .find(|line| {
            let s = line.split_whitespace().collect::<String>();
            // 明列的四种结论要逐一对上。普通否定句只说明目前不能推荐。
            let statement = s.trim_end_matches(['。', '！', '!', '.', '”', '」']);
            let explicit = ["结论为", "结论是", "结论：", "结论:"]
                .iter()
                .find_map(|prefix| statement.strip_prefix(prefix));
            let stated = explicit.map_or(statement, |tail| {
                tail.trim_start_matches(['：', ':', '“', '「'])
                    .split(['，', ',', '；', ';', '”', '」'])
                    .next()
                    .unwrap_or_default()
            });
            let choice = match stated {
                "暂缓" => Some(Conclusion::Postpone),
                "不推荐" => Some(Conclusion::Decline),
                "修改后再议" => Some(Conclusion::ReviseFirst),
                "推荐出版" => Some(Conclusion::Recommend),
                "暂缓出版" if explicit.is_some() => Some(Conclusion::Postpone),
                "同意出版" if explicit.is_some() => Some(Conclusion::Recommend),
                "不推荐出版" if explicit.is_some() => Some(Conclusion::Decline),
                _ => None,
            };
            if let Some(choice) = choice {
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

fn unclear(text: &str, expected: Option<Conclusion>) -> Option<&str> {
    ai7_text::sentences(text)
        .into_iter()
        .filter_map(|r| r.slice(text).ok())
        .find(|line| {
            let s = line.split_whitespace().collect::<String>();
            if s.contains("不推荐") {
                return expected != Some(Conclusion::Decline);
            }
            [
                ("暂缓出版", Conclusion::Postpone),
                ("修改后再议", Conclusion::ReviseFirst),
                ("同意出版", Conclusion::Recommend),
                ("推荐出版", Conclusion::Recommend),
            ]
            .iter()
            .any(|(word, choice)| s.contains(word) && expected != Some(*choice))
                || (s.contains("出版")
                    && (s.contains("建议") || s.contains("推荐"))
                    && (!recommends(&s) || conditional(&s)))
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
    fn fifth_fractions_are_not_a_rating() {
        for line in [
            "给三分之一的读者。",
            "给十分钟。",
            "总分两部分展开。",
            "得分一栏空白。",
            "打分两次。",
            "满分一百分。",
            "给百分之十的篇幅。",
            "文学品质85分以上可以参评。",
            "当天8/1000。",
        ] {
            assert!(!super::has_score(line, &["文学品质"]), "{}", line);
        }
        for line in [
            "本项得了八分。",
            "打分八十。",
            "总分“85”。",
            "专业水准18分。",
            "8.5/10。",
        ] {
            assert!(super::has_score(line, &["专业水准"]), "{}", line);
        }
    }

    #[test]
    fn fifth_statements_and_uncertain_choices() {
        for (line, expected) in [
            ("结论为暂缓出版。", Postpone),
            ("结论是同意出版。", Recommend),
            ("结论：不推荐出版。", Decline),
            ("结论为修改后再议，原因见后。", ReviseFirst),
        ] {
            for actual in [Recommend, ReviseFirst, Decline, Postpone] {
                assert_eq!(
                    contradiction(line, Some(actual)).is_some(),
                    actual != expected,
                    "{line}"
                );
            }
        }
        for line in [
            "目前暂缓出版。",
            "我看修改后再议。",
            "可以同意出版。",
            "不推荐这本书。",
            "不宜推荐出版。",
        ] {
            assert!(super::unclear(line, None).is_some(), "{line}");
        }
    }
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
