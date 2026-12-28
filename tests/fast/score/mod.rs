//! 审稿报告里只算的那一半。

mod again;
mod gates;
mod lists;
mod random;
mod rewrite;
mod scale;
mod struck;
mod text;

use std::collections::BTreeSet;

use ai7_documents::calc::{
    Answer, CrucialNo, Fine, ItemAnswer, Method, Note, RiskAnswer, Scored, score,
};
use ai7_protocol::{
    ids::ParagraphId,
    ops::documents::{Grade, RiskLevel, ScoreEvidence, ScoreItem},
    position::Position,
    work::standard::Quoted,
};

pub(super) const KEYS: [&str; 5] = [
    "literary-quality",
    "theme-and-context",
    "structure-and-coherence",
    "chinese-language",
    "readers-and-market",
];

pub(super) fn paragraph(n: u32) -> ParagraphId {
    format!("00000000-0000-4000-8000-{n:012}").parse().unwrap()
}

/// 一条依据。原话按号编，号不同原话就不同。
pub(super) fn evidence(number: u32, good: bool) -> ScoreEvidence {
    ScoreEvidence {
        number,
        good,
        says: format!("第 {number} 条"),
        seen: vec![Quoted {
            at: Position {
                paragraph: paragraph(number),
                start: 0,
                end: 4,
            },
            quote: format!("原话{number}号"),
        }],
        overruled: false,
    }
}

/// 一处原话：第几段，从哪个字起，写的什么。
pub(super) type Words<'a> = (u32, u32, &'a str);

/// 一条扣分依据，说法和引的原话都写明。
pub(super) fn said(number: u32, says: &str, quotes: &[Words<'_>]) -> ScoreEvidence {
    let mut one = evidence(number, false);
    one.says = says.to_owned();
    one.seen = quotes
        .iter()
        .map(|&(at, start, quote)| Quoted {
            at: Position {
                paragraph: paragraph(at),
                start,
                end: start + quote.encode_utf16().count() as u32,
            },
            quote: quote.to_owned(),
        })
        .collect();
    one
}

pub(super) fn item(key: &str, grade: Grade, fine: Fine) -> ItemAnswer {
    ItemAnswer {
        key: key.to_owned(),
        grade: Some(grade),
        fine,
        comment: "评语".to_owned(),
        evidence: vec![evidence(1, true), evidence(2, false)],
        stale: BTreeSet::new(),
        unverified: BTreeSet::new(),
        crucial: Vec::new(),
    }
}

pub(super) fn crucial(question: &str, numbers: &[u32]) -> CrucialNo {
    CrucialNo {
        question: question.to_owned(),
        whole_book: true,
        evidence: numbers.to_vec(),
    }
}

pub(super) fn risk(key: &str, level: RiskLevel) -> RiskAnswer {
    RiskAnswer {
        key: key.to_owned(),
        level,
        note: "说明".to_owned(),
    }
}

/// E-4 的五项：五档各取低位。
pub(super) fn e4() -> Answer {
    let grades = [
        Grade::Outstanding,
        Grade::Good,
        Grade::Adequate,
        Grade::Weak,
        Grade::Unfit,
    ];
    Answer {
        items: KEYS
            .iter()
            .zip(grades)
            .map(|(key, grade)| item(key, grade, Fine::Low))
            .collect(),
        risks: vec![
            risk("facts-and-sources", RiskLevel::Low),
            risk("law-rights-ethics-policy", RiskLevel::Low),
        ],
        conclusion: None,
    }
}

pub(super) fn fresh(answer: &Answer) -> Scored {
    score(&Method::builtin(), answer, None)
}

pub(super) fn of<'a>(scored: &'a Scored, key: &str) -> &'a ScoreItem {
    scored
        .sheet
        .items
        .iter()
        .find(|one| one.key == key)
        .unwrap()
}

pub(super) fn needs_rejudge(scored: &Scored, key: &str) -> bool {
    scored
        .notes
        .iter()
        .any(|note| matches!(note, Note::NeedsRejudge { item, .. } if item == key))
}
