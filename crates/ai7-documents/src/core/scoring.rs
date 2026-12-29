//! 打分请求的材料独立于起草请求。程序来认原文、挡失效的依据和换算分数。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::ParagraphId,
    ops::documents::{Conclusion, Grade, RiskLevel, ScoreEvidence},
    work::standard::Quoted,
};
use ai7_runtime::ops::shown::Shown;
use ai7_text::TextRange;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::calc::{self, Answer, CrucialNo, Fine, ItemAnswer, Method, RiskAnswer, Scored};

/// 评分仅使用这三种材料。重写另给上次已核的编号依据，来历由打分步骤回答。
pub struct ScoreInput<'a> {
    pub notes: &'a [&'a str],
    pub synopsis: &'a str,
    pub samples: &'a [Shown],
}

pub fn score_material(input: ScoreInput<'_>) -> Value {
    let samples: Vec<_> = input
        .samples
        .iter()
        .map(|one| json!({"paragraph": one.paragraph(), "text": one.text()}))
        .collect();
    json!({"notes": input.notes, "synopsis": input.synopsis, "samples": samples})
}

/// 直接判档的初稿规则。【待验】
pub const SCORE_INSTRUCTIONS: &str = include_str!("score-direct.md");

/// 模型交的结构没有分数、验讫、原文位置或编辑处置字段。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScoreReply {
    pub links: Vec<EvidenceLink>,
    pub items: Vec<GradeReply>,
    pub risks: Vec<RiskReply>,
    pub conclusion: Option<Conclusion>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GradeReply {
    pub key: String,
    pub grade: Option<Grade>,
    pub fine: Fine,
    pub comment: String,
    pub evidence: Vec<EvidenceReply>,
    pub crucial: Vec<CrucialReply>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvidenceReply {
    pub number: u32,
    pub good: bool,
    pub says: String,
    /// 每条恰好一个占位。
    pub quotes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CrucialReply {
    pub question: String,
    pub whole_book: bool,
    pub evidence: Vec<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RiskReply {
    pub key: String,
    pub level: RiskLevel,
    pub note: String,
}

pub(super) struct Source<'a> {
    pub shown: BTreeMap<ParagraphId, &'a Shown>,
    texts: BTreeMap<ParagraphId, String>,
}

impl<'a> Source<'a> {
    pub fn new(shown: &'a [Shown]) -> Self {
        Self {
            shown: shown.iter().map(|one| (one.paragraph(), one)).collect(),
            texts: shown
                .iter()
                .map(|one| (one.paragraph(), one.text().into()))
                .collect(),
        }
    }

    pub fn assembled(&self, text: &str) -> calc::Filled {
        calc::assembled(text, &self.texts)
    }
    pub fn fill(&self, text: &str) -> calc::Filled {
        let mut filled = calc::placeholders(text, &self.texts);
        let before = filled.quotes.len();
        filled.quotes.retain_mut(|quote| {
            let at = quote.at;
            let Some(position) = self
                .shown
                .get(&at.paragraph)
                .and_then(|one| one.place(TextRange::new(at.start, at.end)).ok())
            else {
                return false;
            };
            quote.at = position;
            true
        });
        filled.dropped += (before - filled.quotes.len()) as u32;
        filled
    }

    pub fn resolve(&self, token: &str) -> Option<Quoted> {
        let token = token.trim();
        if !token.starts_with("{{quote:") || !token.ends_with("}}") {
            return None;
        }
        let mut filled = self.fill(token);
        if filled.dropped == 0 && filled.quotes.len() == 1 && filled.text == filled.quotes[0].quote
        {
            filled.quotes.pop()
        } else {
            None
        }
    }
}

/// 模型给档的方法和程序的算分分开。替换判档方法时仍可复用人工处置和算分接口。
pub fn calculate(
    method: &Method,
    reply: ScoreReply,
    paragraphs: &[Shown],
    stale: &BTreeSet<ParagraphId>,
    previous: Option<&Scored>,
) -> Scored {
    assess(method, reply, paragraphs, stale, previous).0
}

pub(super) fn assess(
    method: &Method,
    reply: ScoreReply,
    paragraphs: &[Shown],
    stale: &BTreeSet<ParagraphId>,
    previous: Option<&Scored>,
) -> (Scored, Vec<super::Notice>, Vec<super::Notice>) {
    let mut notices = Vec::new();
    let mut corrections = Vec::new();
    let source = Source::new(paragraphs);
    let mut reviews = Vec::new();
    let items = reply
        .items
        .into_iter()
        .map(|item| {
            let mut unverified = BTreeSet::new();
            let mut outdated = BTreeSet::new();
            let mut seen = BTreeSet::new();
            let evidence = item
                .evidence
                .into_iter()
                .filter_map(|one| {
                    if !seen.insert(one.number) {
                        unverified.insert(one.number);
                        return None;
                    }
                    let quotes: Vec<_> = one
                        .quotes
                        .iter()
                        .filter_map(|token| source.resolve(token))
                        .collect();
                    if quotes.len() != one.quotes.len() || quotes.is_empty() {
                        unverified.insert(one.number);
                    }
                    if !quotes.is_empty()
                        && quotes
                            .iter()
                            .all(|quote| stale.contains(&quote.at.paragraph))
                    {
                        outdated.insert(one.number);
                    }
                    let says = source.fill(&one.says);
                    if !says.review.is_empty() {
                        reviews.push(calc::Note::QuoteReview {
                            item: item.key.clone(),
                            number: one.number,
                        });
                    }
                    let issue =
                        super::writing::quote_issue(&item.key, &one.says, &says, &mut notices);
                    if let Some((line, reason)) = issue {
                        corrections.push(super::Notice::new(&item.key, line, reason));
                    }
                    let safe = issue.is_none();
                    if !safe {
                        unverified.insert(one.number);
                    }
                    Some(ScoreEvidence {
                        number: one.number,
                        good: one.good,
                        says: if safe {
                            says.text
                        } else {
                            "引文未核实".into()
                        },
                        seen: quotes,
                        overruled: false,
                    })
                })
                .collect();
            let comment = source.fill(&item.comment);
            if let Some((line, reason)) =
                super::writing::quote_issue(&item.key, &item.comment, &comment, &mut notices)
            {
                corrections.push(super::Notice::new(&item.key, line, reason));
            }
            ItemAnswer {
                key: item.key,
                grade: item.grade,
                fine: item.fine,
                comment: if comment.dropped == 0 && comment.unverified.is_empty() {
                    comment.text
                } else {
                    String::new()
                },
                evidence,
                stale: outdated,
                unverified,
                crucial: item
                    .crucial
                    .into_iter()
                    .map(|one| CrucialNo {
                        question: one.question,
                        whole_book: one.whole_book,
                        evidence: one.evidence,
                    })
                    .collect(),
            }
        })
        .collect();
    let answer = Answer {
        items,
        risks: reply
            .risks
            .into_iter()
            .map(|one| RiskAnswer {
                level: one.level,
                note: {
                    let note = source.fill(&one.note);
                    if let Some((line, reason)) =
                        super::writing::quote_issue(&one.key, &one.note, &note, &mut notices)
                    {
                        corrections.push(super::Notice::new(&one.key, line, reason));
                    }
                    if note.dropped == 0 && note.unverified.is_empty() {
                        note.text
                    } else {
                        String::new()
                    }
                },
                key: one.key,
            })
            .collect(),
        conclusion: reply.conclusion,
    };
    let mut scored = calc::score(method, &answer, previous);
    scored.notes.extend(reviews);
    if !reconcile(&mut scored, &reply.links) || !corrections.is_empty() {
        scored.sheet.total = None;
        scored.sheet.grade = None;
    }
    (scored, notices, corrections)
}

/// 任何被当成评语交出的文字都得过同一道覆盖检查。
pub(super) fn complete(score: &Scored, read_through: bool) -> bool {
    let sheet = &score.sheet;
    let ok =
        |text: &str| !text.trim().is_empty() && calc::absence_claims(text, read_through).is_empty();
    sheet.total.is_some()
        && sheet.conclusion.is_some()
        && sheet
            .items
            .iter()
            .all(|item| ok(&item.comment) && item.evidence.iter().all(|one| ok(&one.says)))
        && sheet.risks.iter().all(|risk| ok(&risk.note))
        && !(sheet.conclusion == Some(Conclusion::Recommend)
            && sheet
                .risks
                .iter()
                .any(|one| one.level == RiskLevel::High && !one.reviewed))
}

/// 模板可以换。评分请求仅带方案、三种材料和旧依据，不带起草请求。
pub fn score_request(
    instructions: &str,
    method: &Method,
    input: ScoreInput<'_>,
    old: Option<&Scored>,
) -> Value {
    let items: Vec<_> = method
        .items
        .iter()
        .map(|one| json!({"key":one.key,"name":one.name}))
        .collect();
    let risks: Vec<_> = method
        .risks
        .iter()
        .map(|one| json!({"key":one.key,"name":one.name}))
        .collect();
    // 只取上轮已核对的可见原话，排除编辑处置、内部理由和分数。
    let previous: Vec<_> = old.into_iter().flat_map(|s| &s.sheet.items)
        .flat_map(|item| {
            item.evidence.iter().map(|one| {
                json!({"item":item.key,"number":one.number,"says":one.says,"good":one.good,"quotes":one.seen})
            })
        }).collect();
    json!({"instructions":instructions,"items":items,"risks":risks,"material":score_material(input),"previous_evidence":previous,
        "grades":{"outstanding":"卓越，可作标杆","good":"优秀，少量修改即可","adequate":"合格，需常规修改","weak":"薄弱，需较大修改","unfit":"不宜，在这一项上不宜出版"},
        "fine":{"low":"低","mid":"中","high":"高"}})
}

/// 判档自报的来历。“新增”也要明说，不能把漏答当成新增。
#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Origin {
    New,
    Previous(u32),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvidenceLink {
    pub item: String,
    pub number: u32,
    pub origin: Origin,
}

pub(super) fn reconcile(score: &mut Scored, links: &[EvidenceLink]) -> bool {
    if score.origins.len() != links.len() {
        return false;
    }
    for (item, number, recognized) in &score.origins {
        let mut answers = links
            .iter()
            .filter(|one| one.item == *item && one.number == *number);
        let Some(one) = answers.next() else {
            return false;
        };
        if answers.next().is_some() {
            return false;
        }
        let claimed = match one.origin {
            Origin::New => None,
            Origin::Previous(old) => Some(old),
        };
        if claimed != *recognized {
            score.notes.push(calc::Note::OriginMismatch {
                item: item.clone(),
                number: *number,
                claimed,
                recognized: *recognized,
            });
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use ai7_protocol::{
        ids::ParagraphId,
        ops::{
            import::HiddenWhy,
            manuscript::{Anchor, Anchored, Paragraph},
        },
    };
    use ai7_runtime::ops::shown::Shown;
    use serde_json::json;

    use super::{ScoreInput, score_material};

    #[test]
    fn score_request_has_only_notes_synopsis_and_visible_samples() {
        let id = ParagraphId::random();
        let paragraph = Paragraph {
            id,
            text: "甲藏乙".into(),
            level: 0,
            chapter: None,
            anchors: vec![Anchor {
                at: 1,
                what: Anchored::Hidden {
                    end: 2,
                    why: HiddenWhy::Hidden,
                },
            }],
            cell: None,
        };
        let shown = [Shown::of(&paragraph)];
        let material = score_material(ScoreInput {
            notes: &["评估笔记"],
            synopsis: "全书梗概",
            samples: &shown,
        });
        assert_eq!(
            material,
            json!({
                "notes": ["评估笔记"],
                "synopsis": "全书梗概",
                "samples": [{"paragraph": id, "text": "甲乙"}]
            })
        );
    }
}
