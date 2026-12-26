//! 三层规则里字面的那几种。
//!
//! 生效的规则照 [`crate::in_force`] 给的用。`yields_to` 里管得更窄的下层规则，在它管得到、
//! 又说到同一个写法的地方接手；范围写的话程序认不出来的，两条都照出，交复审的看。

use std::{collections::HashMap, ops::Range};

use ai7_protocol::ids::RuleId;

use super::{Basis, Raw, Strength, View, check_of};
use crate::{
    InForce, Kind, Layer, Rule, Rules,
    matching::{Scope, reaches, writings},
};

type Places = HashMap<usize, Vec<(Range<usize>, RuleId)>>;

#[derive(Default)]
pub(super) struct Ruled {
    pub raw: Vec<Raw>,
    /// 保留用法占的地方，按第几段。
    keeps: Places,
    /// 词表条目和术语推荐写法出现的地方。
    recommended: Places,
    /// 本社和书系的词表条目。
    above_book: Vec<RuleId>,
    pub conflicts: Vec<(RuleId, RuleId)>,
}

impl Ruled {
    /// 和这一处有重叠的保留用法。
    pub fn kept(&self, nth: usize, bytes: &Range<usize>) -> Option<RuleId> {
        self.keeps
            .get(&nth)?
            .iter()
            .find(|(range, _)| range.start < bytes.end && bytes.start < range.end)
            .map(|(_, id)| *id)
    }

    /// 整个包住这一处的推荐写法。
    pub fn preferred(&self, nth: usize, bytes: &Range<usize>) -> Option<RuleId> {
        self.recommended
            .get(&nth)?
            .iter()
            .find(|(range, _)| range.start <= bytes.start && bytes.end <= range.end)
            .map(|(_, id)| *id)
    }

    pub fn is_above_book(&self, basis: &Basis) -> bool {
        matches!(basis, Basis::Rule(id) if self.above_book.contains(id))
    }
}

pub(super) fn scan(
    views: &[View<'_>],
    rules: &Rules,
    cancelled: &dyn Fn() -> bool,
) -> Option<Ruled> {
    let mut found = Ruled::default();
    let literal: Vec<&InForce> = rules
        .in_force
        .iter()
        .filter(|one| one.rule.kind.is_literal())
        .collect();
    let by_id: HashMap<RuleId, &Rule> =
        literal.iter().map(|one| (one.rule.id, &one.rule)).collect();
    let (conflicts, disputed) = conflicting(&literal);
    found.conflicts = conflicts;
    for one in &literal {
        let rule = &one.rule;
        if rule.kind == Kind::Word && rule.layer != Layer::Book {
            found.above_book.push(rule.id);
        }
        let narrower: Vec<&Rule> = one
            .yields_to
            .iter()
            .filter_map(|id| by_id.get(id).copied())
            .filter(|lower| {
                lower.kind != Kind::Keep
                    && lower.scope.as_deref().map(Scope::read) != Some(Scope::Unknown)
            })
            .collect();
        for (nth, view) in views.iter().enumerate() {
            if cancelled() {
                return None;
            }
            let text = view.paragraph.text.as_str();
            for writing in writings(rule) {
                for (start, matched) in text.match_indices(writing) {
                    if !reaches(rule, view.paragraph, &view.spans, &view.conditions, start) {
                        continue;
                    }
                    let bytes = start..start + matched.len();
                    let recommended = writing == rule.text;
                    if rule.kind == Kind::Keep {
                        found.keeps.entry(nth).or_default().push((bytes, rule.id));
                        continue;
                    }
                    if disputed.contains(&(rule.id, writing)) {
                        continue;
                    }
                    let taken = narrower.iter().any(|lower| {
                        writings(lower).any(|said| said == writing)
                            && reaches(lower, view.paragraph, &view.spans, &view.conditions, start)
                    });
                    if taken {
                        continue;
                    }
                    if recommended {
                        found
                            .recommended
                            .entry(nth)
                            .or_default()
                            .push((bytes, rule.id));
                        continue;
                    }
                    // 不用的写法是推荐写法的一部分时，写对了的地方不算。
                    if within_recommended(text, &bytes, writing, &rule.text) {
                        continue;
                    }
                    let mut raw = Raw::new(nth, bytes, check_of(rule.kind));
                    raw.suggestion = Some(rule.text.clone());
                    raw.basis = Basis::Rule(rule.id);
                    raw.strength = (rule.layer == Layer::House).then_some(Strength::House);
                    raw.note = note(rule);
                    found.raw.push(raw);
                }
            }
        }
    }
    Some(found)
}

fn note(rule: &Rule) -> Option<String> {
    let scope = rule
        .scope
        .as_deref()
        .filter(|one| Scope::read(one) == Scope::Unknown)
        .map(|one| format!("只用于：{one}"));
    let both: Vec<String> = rule.note.iter().cloned().chain(scope).collect();
    (!both.is_empty()).then(|| both.join("；"))
}

/// `bytes` 处的 `writing` 是不是一个写对了的 `preferred` 的一部分。
pub(super) fn within_recommended(
    text: &str,
    bytes: &Range<usize>,
    writing: &str,
    preferred: &str,
) -> bool {
    preferred.match_indices(writing).any(|(offset, _)| {
        bytes
            .start
            .checked_sub(offset)
            .and_then(|start| text.get(start..))
            .is_some_and(|rest| rest.starts_with(preferred))
    })
}

type Conflicts<'a> = (Vec<(RuleId, RuleId)>, Vec<(RuleId, &'a str)>);

/// 同一层、同样范围和条件的两条，一条要改掉的正是另一条要留的。
fn conflicting<'a>(literal: &[&'a InForce]) -> Conflicts<'a> {
    let mut held: HashMap<(Layer, &str), Vec<&Rule>> = HashMap::new();
    for one in literal {
        held.entry((one.rule.layer, one.rule.text.as_str()))
            .or_default()
            .push(&one.rule);
    }
    let mut pairs = Vec::new();
    let mut disputed = Vec::new();
    for one in literal {
        let rule: &'a Rule = &one.rule;
        if rule.kind == Kind::Keep {
            continue;
        }
        for avoided in &rule.avoid {
            for other in held
                .get(&(rule.layer, avoided.as_str()))
                .into_iter()
                .flatten()
            {
                let opposed = other.kind == Kind::Keep || other.avoid.contains(&rule.text);
                if other.id == rule.id
                    || !opposed
                    || other.scope != rule.scope
                    || other.applies_when != rule.applies_when
                {
                    continue;
                }
                let pair = (rule.id.min(other.id), rule.id.max(other.id));
                if !pairs.contains(&pair) {
                    pairs.push(pair);
                }
                disputed.push((rule.id, avoided.as_str()));
            }
        }
    }
    (pairs, disputed)
}
