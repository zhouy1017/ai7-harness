//! 三层合起来，哪些规则生效。
//!
//! 本书优先于书系，书系优先于本社。只在说的是同一件事时才盖住：
//!
//! - 偏好看主题。没有写明主题的，不知道和谁是同一件事，照常生效。
//! - 保留用法、词表条目和术语看写法：下层保留或推荐了上层不让用的，或者给同一个写法另立了一条。
//! - 适用范围要相同。上层没有写明范围、下层只管一处的，上层照常生效，记下在那一处让给谁。
//!   两边写明的范围不同，或者下层没有写明、上层写明了，算两件事，都生效。
//! - 触发条件也一样：下层只在某种情况下才用，别的情况还得靠上层，所以上层不拿掉。
//!
//! 停用的不生效，也盖不住别人。同一层里互相打架的不在这里管，都会给出来。

use std::collections::HashMap;

use ai7_protocol::{
    error::ServiceError,
    ids::{RuleId, SeriesId},
    message::{Area, DataVersion},
};
use ai7_store::{queue::version, unreadable};
use rusqlite::Connection;

use crate::{Kind, Layer, Rule, store::enabled};

/// 一本书的规则，三层合起来。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rules {
    /// 生效的，本书、书系、本社依次排，同一层按编号。
    pub in_force: Vec<InForce>,
    /// 被盖住的，不要发给模型。
    pub covered: Vec<Covered>,
    /// 启用着、但是读不出来的，只有编号。要告诉编辑这几条没有用上。
    pub unreadable: Vec<String>,
    /// 本社库和书库的“规则”分区版本。两个都没变，结果就不变。
    pub versions: (DataVersion, DataVersion),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InForce {
    pub rule: Rule,
    /// 下层还有这几条管同一件事，但管得更窄。碰上它们管的地方，以它们为准。都在 [`Rules::in_force`] 里。
    pub yields_to: Vec<RuleId>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Covered {
    pub rule: Rule,
    /// 被哪一条盖住。它自己是生效的。
    pub by: RuleId,
}

/// 这本书现在用哪些规则。`series` 是它所属的书系，书目里有。
pub fn in_force(
    library: &mut Connection,
    book: &mut Connection,
    series: Option<SeriesId>,
) -> Result<Rules, ServiceError> {
    let library = library.transaction().map_err(unreadable)?;
    let book = book.transaction().map_err(unreadable)?;
    let versions = (
        version(&library, None, Area::Rules)?,
        version(&book, None, Area::Rules)?,
    );
    let mut layers = vec![enabled(&book, Layer::Book)?];
    if let Some(series) = series {
        layers.push(enabled(&library, Layer::Series(series))?);
    }
    layers.push(enabled(&library, Layer::House)?);

    let mut unreadable = Vec::new();
    let mut merged = Merged::default();
    for (rules, broken) in layers {
        unreadable.extend(broken);
        merged.add_layer(rules);
    }
    Ok(Rules {
        in_force: merged.in_force,
        covered: merged.covered,
        unreadable,
        versions,
    })
}

#[derive(Default)]
struct Merged {
    in_force: Vec<InForce>,
    covered: Vec<Covered>,
    /// 说到这个主题的偏好、说到这个写法的条目，在 `in_force` 里排第几。
    topics: HashMap<String, Vec<usize>>,
    writings: HashMap<String, Vec<usize>>,
}

impl Merged {
    /// 再加上一层。从最下层加起。
    fn add_layer(&mut self, rules: Vec<Rule>) {
        let lower = self.in_force.len();
        for rule in rules {
            let mut whole = None;
            let mut yields_to = Vec::new();
            for nth in self.about_the_same(&rule) {
                let other = &self.in_force[nth].rule;
                match reach(other, &rule) {
                    Some(Reach::Whole) => {
                        whole = Some(other.id);
                        break;
                    }
                    Some(Reach::Part) => yields_to.push(other.id),
                    None => {}
                }
            }
            match whole {
                Some(by) => self.covered.push(Covered { rule, by }),
                None => self.in_force.push(InForce { rule, yields_to }),
            }
        }
        // 整层都比完才登记：同一层的互相不盖。
        for (nth, one) in self.in_force.iter().enumerate().skip(lower) {
            let index = if one.rule.kind.is_literal() {
                &mut self.writings
            } else {
                &mut self.topics
            };
            for key in keys(&one.rule) {
                index.entry(key.to_owned()).or_default().push(nth);
            }
        }
    }

    /// 下面几层里可能说同一件事的，最下层的在前。
    fn about_the_same(&self, rule: &Rule) -> Vec<usize> {
        let index = if rule.kind.is_literal() {
            &self.writings
        } else {
            &self.topics
        };
        let mut found: Vec<_> = keys(rule)
            .filter_map(|key| index.get(key))
            .flatten()
            .copied()
            .collect();
        found.sort_unstable();
        found.dedup();
        found
    }
}

/// 靠什么认出两条说的可能是同一件事。
fn keys(rule: &Rule) -> impl Iterator<Item = &str> {
    let literal = rule.kind.is_literal();
    let topic = rule.topic.as_deref().filter(|_| !literal);
    let writings = std::iter::once(&rule.text).chain(&rule.avoid);
    topic
        .into_iter()
        .chain(writings.filter(move |_| literal).map(String::as_str))
}

enum Reach {
    Whole,
    /// 只在一部分地方管同一件事。
    Part,
}

/// 下层这一条盖得住上层那一条多少。
fn reach(lower: &Rule, upper: &Rule) -> Option<Reach> {
    if upper.scope.is_some() && lower.scope != upper.scope {
        return None;
    }
    let everywhere = lower.scope == upper.scope;
    let always = lower.applies_when.is_none() || lower.applies_when == upper.applies_when;
    let everything = !upper.kind.is_literal() || {
        let says = |word: &String| *word == lower.text || lower.avoid.contains(word);
        // 保留“账号”，和上层“‘帐号’改成‘账号’”不冲突；保留的是上层要改掉的，才冲突。
        let same_entry =
            says(&upper.text) && (lower.kind != Kind::Keep || upper.kind == Kind::Keep);
        let denied = upper.avoid.iter().filter(|word| says(word)).count();
        if !same_entry && denied == 0 {
            return None;
        }
        same_entry || denied == upper.avoid.len()
    };
    Some(if everywhere && always && everything {
        Reach::Whole
    } else {
        Reach::Part
    })
}
