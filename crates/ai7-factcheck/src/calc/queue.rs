//! 核查队列：同一条断言合成一条，按必要度挑出要查的。

use std::{cmp::Reverse, collections::HashMap};

use ai7_protocol::work::order::Span;
use serde::{Deserialize, Serialize};

use super::{ClaimKey, Grades, Lines};

/// 事实会不会变。先后就是从稳到快。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Volatility {
    Stable,
    Slow,
    Fast,
}

/// 断言出现的一处。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Occurrence {
    /// 在全书里的先后，调用方给。
    pub order: u64,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claim {
    pub key: ClaimKey,
    /// 脱离上下文也看得懂的断言。
    pub text: String,
    pub volatility: Volatility,
    /// 每处抽取时选的档。存分类不存分，改口径不用重跑模型。
    pub grades: Vec<Grades>,
    pub occurrences: Vec<Occurrence>,
}

impl Claim {
    /// 各处里最高的必要度。没有一处该入队的就没有分。
    pub fn necessity(&self) -> Option<u8> {
        self.grades.iter().filter_map(Grades::necessity).max()
    }

    fn first(&self) -> u64 {
        self.occurrences
            .iter()
            .map(|one| one.order)
            .min()
            .unwrap_or(u64::MAX)
    }
}

/// 同一条断言合成一条，各处出处都留；不该入队的去掉。结果按第一处出现的先后排。
pub fn merge(claims: Vec<Claim>) -> Vec<Claim> {
    let mut merged: Vec<Claim> = Vec::new();
    let mut seen = HashMap::new();
    for mut claim in claims {
        claim.grades.retain(|one| one.necessity().is_some());
        let Some(score) = claim.necessity() else {
            continue;
        };
        let at = if claim.key.identified() {
            *seen.entry(claim.key.normalized()).or_insert(merged.len())
        } else {
            merged.len()
        };
        let Some(kept) = merged.get_mut(at) else {
            merged.push(claim);
            continue;
        };
        if Some(score) > kept.necessity() {
            kept.text = claim.text;
        }
        kept.volatility = kept.volatility.max(claim.volatility);
        kept.grades.append(&mut claim.grades);
        kept.occurrences.append(&mut claim.occurrences);
    }
    for one in &mut merged {
        one.occurrences.sort_by_key(|at| at.order);
        one.occurrences.dedup();
    }
    merged.sort_by_key(Claim::first);
    merged
}

/// 编辑选的四档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Coverage {
    /// 不查。
    Off,
    /// 仅高必要。
    High,
    /// 中高必要。
    MediumHigh,
    /// 全部必核。
    All,
}

/// 要查哪几条，按查的先后给出下标：分数从高到低，同分按出处先后。
pub fn select(claims: &[Claim], coverage: Coverage, lines: Lines) -> Vec<usize> {
    let line = match coverage {
        Coverage::Off => return Vec::new(),
        Coverage::High => lines.high,
        Coverage::MediumHigh => lines.medium,
        Coverage::All => 0,
    };
    let mut picked: Vec<_> = claims
        .iter()
        .enumerate()
        .filter_map(|(at, claim)| {
            let score = claim.necessity().filter(|score| *score >= line)?;
            Some((Reverse(score), claim.first(), at))
        })
        .collect();
    picked.sort_unstable();
    picked.into_iter().map(|(.., at)| at).collect()
}
