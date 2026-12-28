//! 按这一窗正文取规则。
//!
//! 字面的（保留用法、词表条目、术语）带上命中的位置，不分批，已经让给下层或两条打架的
//! 那几处不带；偏好看适用范围和触发条件，
//! 按本书、书系、本社和编号排好，每批最多 [`PREFERENCES_PER_BATCH`] 条，超出另起一批。

use ai7_protocol::{ids::RuleId, position::Position};

use crate::{
    InForce, Rules,
    check::{Precedence, taken},
    context::{Paragraph, Spans, spans},
    matching::{Text, conditions, reaches, writings},
    tuning::PREFERENCES_PER_BATCH,
};

/// 在这一窗里命中的字面规则。
#[derive(Debug)]
pub struct Matched<'a> {
    pub rule: &'a InForce,
    pub hits: Vec<Position>,
}

#[derive(Debug)]
pub struct Selection<'a> {
    pub literal: Vec<Matched<'a>>,
    /// 偏好，分好批。
    pub batches: Vec<Vec<&'a InForce>>,
    /// 被盖住、没有进来的，和盖住它的那一条。
    pub covered: Vec<(RuleId, RuleId)>,
    /// 同一层里互相打架的两条规则，它们争的写法这次没有带。
    pub conflicts: Vec<(RuleId, RuleId)>,
    /// 启用着但读不出来、没有用上的。
    pub unreadable: &'a [String],
}

pub fn select<'a>(rules: &'a Rules, window: &[Paragraph]) -> Selection<'a> {
    let texts: Vec<Text> = window.iter().map(Text::new).collect();
    let quoted: Vec<Spans> = window.iter().map(spans).collect();
    let conditions: Vec<_> = window
        .iter()
        .zip(&quoted)
        .map(|(one, spans)| conditions(one, spans))
        .collect();

    let contexts: Vec<_> = window
        .iter()
        .zip(&quoted)
        .map(|(one, spans)| spans.contexts(&one.text))
        .collect();
    let mut covered: Vec<_> = rules
        .covered
        .iter()
        .map(|one| (one.rule.id, one.by))
        .collect();
    let precedence = Precedence::new(rules);
    let mut literal = Vec::new();
    let mut preferences = Vec::new();
    for one in &rules.in_force {
        let narrower = precedence.narrower(one);
        if one.rule.kind.is_literal() {
            let mut hits = Vec::new();
            for (nth, paragraph) in window.iter().enumerate() {
                let (spans, present) = (&quoted[nth], &conditions[nth]);
                for writing in writings(&one.rule) {
                    if precedence.disputes(one.rule.id, writing) {
                        continue;
                    }
                    for (start, _) in paragraph.text.match_indices(writing) {
                        if reaches(&one.rule, paragraph, present, spans.at(start))
                            && !taken(&narrower, writing, paragraph, spans, present, start)
                        {
                            hits.push(texts[nth].position(start..start + writing.len()));
                        }
                    }
                }
            }
            if !hits.is_empty() {
                literal.push(Matched { rule: one, hits });
            }
        } else {
            // 混合窗口里，哪怕只剩一种语境没有让给下层，也还要带上这条偏好。
            let mut by = Vec::new();
            let needed = window.iter().enumerate().any(|(nth, paragraph)| {
                contexts[nth].iter().any(|&context| {
                    let applies = |rule| reaches(rule, paragraph, &conditions[nth], context);
                    if !applies(&one.rule) {
                        return false;
                    }
                    let Some(lower) = narrower.iter().find(|lower| applies(lower)) else {
                        return true;
                    };
                    if !by.contains(&lower.id) {
                        by.push(lower.id);
                    }
                    false
                })
            });
            if needed {
                preferences.push(one);
            } else {
                covered.extend(by.into_iter().map(|id| (one.rule.id, id)));
            }
        }
    }
    Selection {
        literal,
        batches: preferences
            .chunks(PREFERENCES_PER_BATCH)
            .map(<[_]>::to_vec)
            .collect(),
        covered,
        conflicts: precedence.conflicts,
        unreadable: &rules.unreadable,
    }
}
