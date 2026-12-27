//! 必要度：模型在四样上各选一档，分数由程序查表相加（ADR 0021 第 3 条）。

use serde::{Deserialize, Serialize};

use super::tables;

/// 断言的类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClaimKind {
    PersonTitle,
    Date,
    Number,
    Quote,
    Regulation,
    Geography,
    Work,
    Science,
    Other,
}

/// 说错了后果有多重。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Consequence {
    High,
    Medium,
    Low,
}

/// 能不能查证。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Checkability {
    Yes,
    Partial,
    No,
}

/// 这句话是谁说的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Attribution {
    /// 作者的陈述。
    Author,
    /// 人物说的话。
    Character,
    /// 虚构世界里的设定。
    Fiction,
    Opinion,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grades {
    pub kind: ClaimKind,
    pub consequence: Consequence,
    pub checkability: Checkability,
    pub common_knowledge: bool,
    pub attribution: Attribution,
}

impl Grades {
    /// 必要度 0 到 100。人物说的话、虚构设定和观点不入队，没有分。
    pub fn necessity(&self) -> Option<u8> {
        if self.attribution != Attribution::Author {
            return None;
        }
        let kind = match self.kind {
            ClaimKind::Number | ClaimKind::Quote | ClaimKind::Regulation => {
                tables::EXACT_KIND_POINTS
            }
            ClaimKind::Date | ClaimKind::PersonTitle => tables::NAMED_KIND_POINTS,
            ClaimKind::Geography | ClaimKind::Work | ClaimKind::Science | ClaimKind::Other => {
                tables::OTHER_KIND_POINTS
            }
        };
        let [high, medium, low] = tables::CONSEQUENCE_POINTS;
        let consequence = match self.consequence {
            Consequence::High => high,
            Consequence::Medium => medium,
            Consequence::Low => low,
        };
        let [yes, partial, no] = tables::CHECKABILITY_POINTS;
        let checkability = match self.checkability {
            Checkability::Yes => yes,
            Checkability::Partial => partial,
            Checkability::No => no,
        };
        let sum = consequence + checkability + kind;
        Some(if self.common_knowledge {
            sum.min(tables::COMMON_KNOWLEDGE_CAP)
        } else {
            sum
        })
    }
}

/// 两条分数线，编辑可以调。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lines {
    pub high: u8,
    pub medium: u8,
}

impl Default for Lines {
    fn default() -> Self {
        Self {
            high: tables::HIGH_LINE,
            medium: tables::MEDIUM_LINE,
        }
    }
}
