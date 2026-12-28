//! 三层规则里字面的那几种。
//!
//! 生效的规则照 [`crate::in_force`] 给的用。`yields_to` 里管得更窄的下层规则，在它管得到、
//! 又说到同一个写法的地方接手；范围写的话程序认不出来的，两条都照出，交复审的看。
//! 检查和取规则用同一个判断，见 [`Precedence`]。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use ai7_protocol::ids::RuleId;

use super::{Basis, Raw, Strength, View, check_of};
use crate::{
    Condition, InForce, Kind, Layer, Rule, Rules,
    context::{Paragraph, Spans},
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
    /// 本社和书系的词表条目和术语。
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

/// 两条规则说到同一处时谁让谁。
pub(crate) struct Precedence<'a> {
    by_id: HashMap<RuleId, &'a Rule>,
    pub conflicts: Vec<(RuleId, RuleId)>,
    /// 同一层打架的两条争的写法，两条都不用它。
    disputed: HashSet<(RuleId, &'a str)>,
}

impl<'a> Precedence<'a> {
    pub fn new(rules: &'a Rules) -> Self {
        let literal: Vec<&InForce> = rules
            .in_force
            .iter()
            .filter(|one| one.rule.kind.is_literal())
            .collect();
        let (conflicts, disputed) = conflicting(&literal);
        Self {
            by_id: rules
                .in_force
                .iter()
                .map(|one| (one.rule.id, &one.rule))
                .collect(),
            conflicts,
            disputed,
        }
    }

    pub fn disputes(&self, rule: RuleId, writing: &str) -> bool {
        self.disputed.contains(&(rule, writing))
    }

    /// `one` 让给哪几条管得更窄的下层规则。范围认不出来的不让。
    pub fn narrower(&self, one: &InForce) -> Vec<&'a Rule> {
        one.yields_to
            .iter()
            .filter_map(|id| self.by_id.get(id).copied())
            .filter(|lower| lower.kind.is_literal() == one.rule.kind.is_literal())
            .filter(|lower| lower.scope.as_deref().map(Scope::read) != Some(Scope::Unknown))
            .collect()
    }
}

/// `narrower` 里有没有一条在这一处接手 `writing`。
pub(crate) fn taken(
    narrower: &[&Rule],
    writing: &str,
    paragraph: &Paragraph,
    spans: &Spans,
    present: &[Condition],
    start: usize,
) -> bool {
    narrower.iter().any(|lower| {
        writings(lower).any(|said| said == writing)
            && reaches(lower, paragraph, present, spans.at(start))
    })
}

pub(super) fn scan(
    views: &[View<'_>],
    rules: &Rules,
    cancelled: &dyn Fn() -> bool,
) -> Option<Ruled> {
    let mut found = Ruled::default();
    let precedence = Precedence::new(rules);
    found.conflicts = precedence.conflicts.clone();
    for one in rules
        .in_force
        .iter()
        .filter(|one| one.rule.kind.is_literal())
    {
        let rule = &one.rule;
        if rule.kind != Kind::Keep && rule.layer != Layer::Book {
            found.above_book.push(rule.id);
        }
        // 下层的保留用法不接手：上层的那一处照样列出来，再由它收起。
        let mut narrower = precedence.narrower(one);
        narrower.retain(|lower| lower.kind != Kind::Keep);
        for (nth, view) in views.iter().enumerate() {
            if cancelled() {
                return None;
            }
            let text = view.paragraph.text.as_str();
            for writing in writings(rule) {
                for (start, matched) in text.match_indices(writing) {
                    if !reaches(rule, view.paragraph, &view.conditions, view.spans.at(start))
                        || taken(
                            &narrower,
                            writing,
                            view.paragraph,
                            &view.spans,
                            &view.conditions,
                            start,
                        )
                    {
                        continue;
                    }
                    let bytes = start..start + matched.len();
                    let recommended = writing == rule.text;
                    if rule.kind == Kind::Keep {
                        found.keeps.entry(nth).or_default().push((bytes, rule.id));
                        continue;
                    }
                    if precedence.disputes(rule.id, writing) {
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

type Conflicts<'a> = (Vec<(RuleId, RuleId)>, HashSet<(RuleId, &'a str)>);

/// 同一层、同样范围和条件的两条，一条要改掉的正是另一条要留的。
fn conflicting<'a>(literal: &[&'a InForce]) -> Conflicts<'a> {
    let mut held: HashMap<(Layer, &str), Vec<&Rule>> = HashMap::new();
    for one in literal {
        held.entry((one.rule.layer, one.rule.text.as_str()))
            .or_default()
            .push(&one.rule);
    }
    let mut pairs = Vec::new();
    let mut disputed = HashSet::new();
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
                disputed.insert((rule.id, avoided.as_str()));
                disputed.insert((other.id, avoided.as_str()));
            }
        }
    }
    (pairs, disputed)
}
