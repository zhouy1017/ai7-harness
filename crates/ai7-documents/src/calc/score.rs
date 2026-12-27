//! 固定算分。模型只交档位、细位和依据，分由这里照表算。
//!
//! 一份评分由两样组成：给人看的 [`ScoreSheet`]，和每一项的打分记录 [`ItemState`]。两样要一起存；
//! 改分、推翻依据、撤回推翻都从记录重算，不需要再问模型。
//!
//! 规则：
//!
//! - 要害：影响全书的要害问题答“否”，一道封顶合格，两道封顶薄弱。答案没有站得住的依据的不算。
//! - 依据没变：站得住的依据和上一次一条不差，就照上一次的档。原话相同就是同一条，编号和说法可以不同。
//! - 站得住：没有被编辑推翻，不是只来自“沿用旧稿未复核”，引文核得上。
//! - 有扣分依据但没有一条站得住，而档又不是最高的，标“要重判”，不给分。
//! - 推翻了打分时靠着的扣分依据：封顶解开的照模型原来的档；封顶还在、或者本来就是最高的照旧；
//!   其余标“要重判”，不猜着涨分。
//! - 打分方法的名字或格式号对不上，或者没有打分记录的项（旧版带来的），算出来的分一个也不动。

use std::collections::BTreeSet;

use ai7_protocol::{
    ids::ParagraphId,
    ops::documents::{
        Conclusion, Grade, Risk, RiskLevel, ScoreChange, ScoreEvidence, ScoreItem, ScoreSheet,
        UnmatchedScore,
    },
    work::standard::SetBy,
};
use serde::{Deserialize, Serialize};

use super::{
    scale::{Fine, Tenths, calibrated, from_sheet, grade_of, points, to_sheet},
    tuning::CRUCIAL_FOR_WEAK,
};

/// 打分方法。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Method {
    pub name: String,
    pub format: u32,
    pub items: Vec<MethodItem>,
    pub risks: Vec<MethodRisk>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MethodItem {
    pub key: String,
    pub name: String,
    pub full: Tenths,
    /// 本社的校准偏移，编辑在评估方案里确认过的。没有确认是 0。
    pub offset: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MethodRisk {
    pub key: String,
    pub name: String,
}

impl Method {
    /// 内置的评估方案（FR-DOC-051）。
    pub fn builtin() -> Self {
        let item = |key: &str, name: &str| MethodItem {
            key: key.to_owned(),
            name: name.to_owned(),
            full: 200,
            offset: 0,
        };
        let risk = |key: &str, name: &str| MethodRisk {
            key: key.to_owned(),
            name: name.to_owned(),
        };
        Self {
            name: "EVALUATION_PROFILE_V1".to_owned(),
            format: 1,
            items: vec![
                item("literary-quality", "文学品质与作者声音"),
                item("theme-and-context", "主题、价值与社会文化语境"),
                item("structure-and-coherence", "结构、叙事逻辑与连贯"),
                item("chinese-language", "中文语言与表达"),
                item("readers-and-market", "读者与市场潜力"),
            ],
            risks: vec![
                risk("facts-and-sources", "事实与来源"),
                risk("law-rights-ethics-policy", "法律、权利、伦理与出版政策"),
            ],
        }
    }
}

/// 模型这一次交的。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Answer {
    pub items: Vec<ItemAnswer>,
    pub risks: Vec<RiskAnswer>,
    pub conclusion: Option<Conclusion>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemAnswer {
    pub key: String,
    pub grade: Option<Grade>,
    pub fine: Fine,
    pub comment: String,
    /// 里面的 `overruled` 不看，推翻与否只认编辑的。
    pub evidence: Vec<ScoreEvidence>,
    /// 只来自“沿用旧稿未复核”的依据，按编号。
    pub stale: BTreeSet<u32>,
    /// 引文核不上的依据，按编号。
    pub unverified: BTreeSet<u32>,
    /// 要害问题里答“否”的。
    pub crucial: Vec<CrucialNo>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrucialNo {
    pub question: String,
    pub whole_book: bool,
    /// 凭哪几条依据，按编号。
    pub evidence: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RiskAnswer {
    pub key: String,
    pub level: RiskLevel,
    pub note: String,
}

/// 认一条依据：好坏和引的原话。没有引文的认它的说法。编号不算。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Cited {
    pub good: bool,
    pub says: String,
    pub seen: Vec<(ParagraphId, String)>,
}

impl Cited {
    fn of(evidence: &ScoreEvidence) -> Self {
        let mut seen: Vec<_> = evidence
            .seen
            .iter()
            .map(|one| (one.at.paragraph, one.quote.clone()))
            .collect();
        seen.sort();
        let says = if seen.is_empty() {
            evidence.says.clone()
        } else {
            String::new()
        };
        Self {
            good: evidence.good,
            says,
            seen,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeptCrucial {
    pub question: String,
    pub whole_book: bool,
    pub evidence: Vec<Cited>,
}

/// 一项的打分记录，和评分一起存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ItemState {
    pub key: String,
    /// 这一项现在用的、封顶以前的档和细位。模型没给档的没有。
    pub judged: Option<(Grade, Fine)>,
    pub crucial: Vec<KeptCrucial>,
    /// 这份评分里不能算数的依据（沿用旧稿未复核、引文核不上），按编号。
    pub unusable: BTreeSet<u32>,
    /// 定这个档的时候站得住的依据。
    pub basis: Vec<Cited>,
    /// 打分那一次有扣分依据，但没有一条站得住。
    pub unfounded: bool,
    /// 编辑推翻过的依据。模型再引出来，还是推翻的。
    pub rejected: BTreeSet<Cited>,
}

/// 要告诉编辑或记下来的事。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Note {
    /// 依据没变，照上一次的档；`offered` 是模型这次给的。
    Held { item: String, offered: Grade },
    /// 要害问题封了顶。
    Capped {
        item: String,
        from: Grade,
        to: Grade,
    },
    /// 编辑定的分和程序算的不一样，以编辑的为准。
    EditorKept { item: String },
    /// 要重判，`missing` 说缺什么。
    NeedsRejudge { item: String, missing: String },
    /// 没有档位。
    MissingGrade { item: String },
    /// 没有站得住的依据。
    MissingEvidence { item: String },
    /// 打分方法里没有这一项。
    UnknownItem { item: String },
    /// 高风险或风险没标全，撤掉了“推荐出版”。
    RecommendWithdrawn,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scored {
    pub sheet: ScoreSheet,
    pub states: Vec<ItemState>,
    pub notes: Vec<Note>,
}

/// 改分被拒。整批都没有生效。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    UnknownItem(String),
    UnknownEvidence { item: String, number: u32 },
    UnknownRisk(String),
    ScoreTooHigh { item: String, full: Tenths },
    HighRiskUnreviewed(Vec<String>),
}

impl Refusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnknownItem(_) => "UNKNOWN_ITEM",
            Self::UnknownEvidence { .. } => "UNKNOWN_EVIDENCE",
            Self::UnknownRisk(_) => "UNKNOWN_RISK",
            Self::ScoreTooHigh { .. } => "SCORE_TOO_HIGH",
            Self::HighRiskUnreviewed(_) => "HIGH_RISK_UNREVIEWED",
        }
    }

    pub fn reason(&self) -> String {
        match self {
            Self::UnknownItem(_) => "这份评分里没有这一项。".to_owned(),
            Self::UnknownEvidence { number, .. } => format!("这一项里没有第 {number} 条依据。"),
            Self::UnknownRisk(_) => "这份评分里没有这一类风险。".to_owned(),
            Self::ScoreTooHigh { full, .. } => {
                format!("分数超过了这一项的满分 {}。", show(*full))
            }
            Self::HighRiskUnreviewed(names) if names.is_empty() => {
                "还有风险没有标高低，不能定为推荐出版。".to_owned()
            }
            Self::HighRiskUnreviewed(names) => format!(
                "{}是高风险，还没有人工复核，不能定为推荐出版。",
                names.join("、")
            ),
        }
    }

    pub fn next_step(&self) -> &'static str {
        match self {
            Self::UnknownItem(_) | Self::UnknownEvidence { .. } | Self::UnknownRisk(_) => {
                "重新打开这份报告再改。"
            }
            Self::ScoreTooHigh { .. } => "填一个不超过满分的分数。",
            Self::HighRiskUnreviewed(_) => "先复核高风险，或者换一个结论。",
        }
    }
}

fn show(score: Tenths) -> String {
    match score % 10 {
        0 => (score / 10).to_string(),
        rest => format!("{}.{rest}", score / 10),
    }
}

/// 照模型这一次交的算一份评分。有上一份的，编辑定的分、推翻的依据、复核过的风险都带过来。
pub fn score(method: &Method, answer: &Answer, previous: Option<&Scored>) -> Scored {
    let comparable =
        previous.filter(|one| one.sheet.method == method.name && one.sheet.format == method.format);
    let mut notes = Vec::new();
    let mut items = Vec::new();
    let mut states = Vec::new();

    for spec in &method.items {
        let mut given = answer.items.iter().filter(|one| one.key == spec.key);
        // 同一项答了两次，不知道算哪个，当没答。
        let given = given.next().filter(|_| given.next().is_none());
        let before = previous.and_then(|one| {
            let item = one.sheet.items.iter().find(|item| item.key == spec.key)?;
            let state = one.states.iter().find(|state| state.key == spec.key);
            Some((item, state))
        });

        let mut rejected = BTreeSet::new();
        if let Some((item, state)) = before {
            rejected = state.map(|one| one.rejected.clone()).unwrap_or_default();
            for one in &item.evidence {
                if one.overruled {
                    rejected.insert(Cited::of(one));
                } else {
                    rejected.remove(&Cited::of(one));
                }
            }
        }
        let mut evidence = given.map(|one| one.evidence.clone()).unwrap_or_default();
        for one in &mut evidence {
            one.overruled = rejected.contains(&Cited::of(one));
        }
        let unusable: BTreeSet<u32> = given
            .map(|one| one.stale.union(&one.unverified).copied().collect())
            .unwrap_or_default();
        let standing = standing(&evidence, &unusable);

        let offered = given.and_then(|one| Some((one.grade?, one.fine)));
        let held = comparable
            .and(before)
            .and_then(|(_, state)| state)
            .filter(|old| old.judged.is_some() && old.basis == standing);
        let state = match (held, offered) {
            (Some(old), Some((grade, fine))) => {
                let kept = old.judged.expect("上面筛过");
                if kept.0 != grade {
                    notes.push(Note::Held {
                        item: spec.key.clone(),
                        offered: grade,
                    });
                }
                ItemState {
                    judged: Some(if kept.0 == grade { (grade, fine) } else { kept }),
                    unusable,
                    rejected,
                    ..old.clone()
                }
            }
            _ => {
                let crucial = given.map(|one| {
                    one.crucial
                        .iter()
                        .map(|no| KeptCrucial {
                            question: no.question.clone(),
                            whole_book: no.whole_book,
                            evidence: evidence
                                .iter()
                                .filter(|one| no.evidence.contains(&one.number))
                                .map(Cited::of)
                                .collect(),
                        })
                        .collect()
                });
                let unfounded = evidence.iter().any(|one| !one.good)
                    && !standing.iter().any(|one| !one.good)
                    && offered.is_some_and(|(grade, _)| grade != Grade::Outstanding);
                ItemState {
                    key: spec.key.clone(),
                    judged: offered,
                    crucial: crucial.unwrap_or_default(),
                    unusable,
                    basis: standing,
                    unfounded,
                    rejected,
                }
            }
        };

        items.push(ScoreItem {
            key: spec.key.clone(),
            name: spec.name.clone(),
            full: to_sheet(spec.full),
            grade: None,
            computed: None,
            edited: before.and_then(|(item, _)| item.edited),
            comment: given.map(|one| one.comment.clone()).unwrap_or_default(),
            evidence,
        });
        states.push(state);
    }

    for one in &answer.items {
        if !method.items.iter().any(|spec| spec.key == one.key) {
            notes.push(Note::UnknownItem {
                item: one.key.clone(),
            });
        }
    }

    let risks = method
        .risks
        .iter()
        .filter_map(|spec| {
            // 同一类标了两次，按高的算。
            let given = answer
                .risks
                .iter()
                .filter(|one| one.key == spec.key)
                .max_by(|a, b| (a.level, &a.note).cmp(&(b.level, &b.note)))?;
            let reviewed = previous.is_some_and(|one| {
                one.sheet.risks.iter().any(|old| {
                    old.key == spec.key
                        && old.reviewed
                        && old.level == given.level
                        && old.note == given.note
                })
            });
            Some(Risk {
                key: spec.key.clone(),
                name: spec.name.clone(),
                level: given.level,
                note: given.note.clone(),
                reviewed,
            })
        })
        .collect();

    let mut unmatched = Vec::new();
    if let Some(old) = previous {
        unmatched.clone_from(&old.sheet.unmatched);
        unmatched.extend(
            old.sheet
                .items
                .iter()
                .filter(|item| !method.items.iter().any(|spec| spec.key == item.key))
                .filter_map(|item| {
                    Some(UnmatchedScore {
                        name: item.name.clone(),
                        score: Some(show(from_sheet(item.edited?))),
                        comment: Some(item.comment.clone()),
                    })
                }),
        );
    }

    let (conclusion, concluded_by) = match previous {
        Some(old) if old.sheet.concluded_by == SetBy::Editor => {
            (old.sheet.conclusion, SetBy::Editor)
        }
        _ => (answer.conclusion, SetBy::Ai7),
    };
    let sheet = ScoreSheet {
        method: method.name.clone(),
        format: method.format,
        items,
        risks,
        total: None,
        grade: None,
        conclusion,
        concluded_by,
        unmatched,
    };
    let mut scored = Scored {
        sheet,
        states,
        notes,
    };
    settle(method, &mut scored);
    scored
}

/// 照编辑的改动重算。先改分、依据和复核，最后定结论，和这一批里的先后无关。
pub fn change(
    method: &Method,
    current: &Scored,
    changes: &[ScoreChange],
) -> Result<Scored, Refusal> {
    let mut next = current.clone();
    next.notes.clear();
    let mut concluded = None;
    for one in changes {
        match one {
            ScoreChange::Score { item, score } => {
                let found = find(&mut next.sheet, item)?;
                if score.is_some_and(|score| score > found.full) {
                    return Err(Refusal::ScoreTooHigh {
                        item: item.clone(),
                        full: from_sheet(found.full),
                    });
                }
                found.edited = *score;
            }
            ScoreChange::Evidence {
                item,
                number,
                overruled,
            } => {
                let found = find(&mut next.sheet, item)?;
                let mut hit = false;
                for evidence in &mut found.evidence {
                    if evidence.number == *number {
                        evidence.overruled = *overruled;
                        hit = true;
                    }
                }
                if !hit {
                    return Err(Refusal::UnknownEvidence {
                        item: item.clone(),
                        number: *number,
                    });
                }
            }
            ScoreChange::Risk { risk, reviewed } => {
                next.sheet
                    .risks
                    .iter_mut()
                    .find(|one| one.key == *risk)
                    .ok_or_else(|| Refusal::UnknownRisk(risk.clone()))?
                    .reviewed = *reviewed;
            }
            ScoreChange::Conclude { conclusion } => concluded = Some(*conclusion),
        }
    }
    if let Some(conclusion) = concluded {
        if conclusion == Conclusion::Recommend
            && let Some(names) = blocked(method, &next.sheet)
        {
            return Err(Refusal::HighRiskUnreviewed(names));
        }
        next.sheet.conclusion = Some(conclusion);
        next.sheet.concluded_by = SetBy::Editor;
    }
    settle(method, &mut next);
    Ok(next)
}

fn find<'a>(sheet: &'a mut ScoreSheet, key: &str) -> Result<&'a mut ScoreItem, Refusal> {
    sheet
        .items
        .iter_mut()
        .find(|one| one.key == key)
        .ok_or_else(|| Refusal::UnknownItem(key.to_owned()))
}

/// 不能推荐出版的话，是哪几项高风险没复核。空清单是风险没有标全。
fn blocked(method: &Method, sheet: &ScoreSheet) -> Option<Vec<String>> {
    let names: Vec<String> = sheet
        .risks
        .iter()
        .filter(|one| one.level == RiskLevel::High && !one.reviewed)
        .map(|one| one.name.clone())
        .collect();
    let unmarked = sheet.method == method.name
        && method
            .risks
            .iter()
            .any(|spec| !sheet.risks.iter().any(|one| one.key == spec.key));
    (!names.is_empty() || unmarked).then_some(names)
}

fn standing(evidence: &[ScoreEvidence], unusable: &BTreeSet<u32>) -> Vec<Cited> {
    let mut found: Vec<_> = evidence
        .iter()
        .filter(|one| !one.overruled && !unusable.contains(&one.number))
        .map(Cited::of)
        .collect();
    found.sort();
    found
}

/// 照站得住的依据封顶以后的档和细位。
fn capped(state: &ItemState, judged: (Grade, Fine), standing: &[Cited]) -> (Grade, Fine) {
    let questions: BTreeSet<&str> = state
        .crucial
        .iter()
        .filter(|no| no.whole_book && no.evidence.iter().any(|one| standing.contains(one)))
        .map(|no| no.question.as_str())
        .collect();
    let cap = match questions.len() {
        0 => return judged,
        count if count < CRUCIAL_FOR_WEAK => Grade::Adequate,
        _ => Grade::Weak,
    };
    if judged.0 > cap {
        (cap, Fine::High)
    } else {
        judged
    }
}

enum Outcome {
    Points(Grade, Tenths),
    MissingGrade,
    MissingEvidence,
    Rejudge(String),
}

fn judge(spec: &MethodItem, item: &ScoreItem, state: &ItemState, notes: &mut Vec<Note>) -> Outcome {
    let Some(judged) = state.judged else {
        return Outcome::MissingGrade;
    };
    let standing = standing(&item.evidence, &state.unusable);
    let lost: Vec<&Cited> = state
        .basis
        .iter()
        .filter(|one| !one.good && !standing.contains(one))
        .collect();
    let (grade, fine) = capped(state, judged, &standing);

    if !lost.is_empty() {
        let before = capped(state, judged, &state.basis);
        let lifted = points(spec.full, grade, fine) > points(spec.full, before.0, before.1);
        let settled =
            lifted || grade < judged.0 || (grade, fine) == (Grade::Outstanding, Fine::High);
        if !settled || standing.is_empty() {
            let numbers: Vec<String> = item
                .evidence
                .iter()
                .filter(|one| lost.contains(&&Cited::of(one)))
                .map(|one| format!("第 {} 条", one.number))
                .collect();
            return Outcome::Rejudge(format!(
                "打分时靠着的扣分依据（{}）已经推翻，缺一次照现有依据的重新判定。",
                numbers.join("、")
            ));
        }
    } else if state.unfounded {
        return Outcome::Rejudge(
            "扣分依据都被推翻、没有复核或引文核不上，缺一条站得住的扣分依据。".to_owned(),
        );
    } else if standing.is_empty() {
        return Outcome::MissingEvidence;
    }

    if grade != judged.0 {
        notes.push(Note::Capped {
            item: spec.key.clone(),
            from: judged.0,
            to: grade,
        });
    }
    let mut computed = calibrated(spec.full, points(spec.full, grade, fine), spec.offset);
    if grade != judged.0 {
        // 偏移也顶不过封顶。
        computed = computed.min(points(spec.full, grade, Fine::High));
    }
    Outcome::Points(grade, computed)
}

/// 重算每一项、总分和结论。
fn settle(method: &Method, scored: &mut Scored) {
    let Scored {
        sheet,
        states,
        notes,
    } = scored;
    let frozen = sheet.method != method.name || sheet.format != method.format;
    for item in &mut sheet.items {
        let spec = method.items.iter().find(|one| one.key == item.key);
        let state = states.iter().find(|one| one.key == item.key);
        if let (false, Some(spec), Some(state)) = (frozen, spec, state) {
            let outcome = judge(spec, item, state, notes);
            (item.grade, item.computed) = match outcome {
                Outcome::Points(grade, computed) => (Some(grade), Some(to_sheet(computed))),
                _ => (None, None),
            };
            let key = item.key.clone();
            match outcome {
                Outcome::Points(..) => {}
                Outcome::MissingGrade => notes.push(Note::MissingGrade { item: key }),
                Outcome::MissingEvidence => notes.push(Note::MissingEvidence { item: key }),
                Outcome::Rejudge(missing) => {
                    notes.push(Note::NeedsRejudge { item: key, missing });
                }
            }
        } else if item.evidence.iter().any(|one| one.overruled && !one.good) {
            notes.push(Note::NeedsRejudge {
                item: item.key.clone(),
                missing: "这份评分不能照现在的打分方法重算，原来的分没有动，缺一次重新打分。"
                    .to_owned(),
            });
        }
        if item.edited.is_some() && item.edited != item.computed {
            notes.push(Note::EditorKept {
                item: item.key.clone(),
            });
        }
    }

    let total = sheet.items.iter().try_fold(0_u32, |sum, item| {
        Some(sum.saturating_add(from_sheet(item.edited.or(item.computed)?)))
    });
    let total = total.filter(|_| !sheet.items.is_empty());
    let full = sheet
        .items
        .iter()
        .fold(0_u32, |sum, item| sum.saturating_add(from_sheet(item.full)));
    sheet.total = total.map(to_sheet);
    sheet.grade = total.map(|total| grade_of(total, full));

    if sheet.conclusion == Some(Conclusion::Recommend) && blocked(method, sheet).is_some() {
        sheet.conclusion = None;
        sheet.concluded_by = SetBy::Ai7;
        notes.push(Note::RecommendWithdrawn);
    }
}
