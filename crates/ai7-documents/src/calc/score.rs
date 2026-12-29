//! 固定算分。模型只交档位、细位和依据，分由这里照表算。
//!
//! 一份评分由两样组成：给人看的 [`ScoreSheet`]，和每一项的打分记录 [`ItemState`]。两样要一起存；
//! 改分、推翻依据、撤回推翻都从记录重算，不需要再问模型。
//!
//! 规则：
//!
//! - 依据没变：上一版这一项算出了分，那一版现在站得住的依据和这次的一样，就照那一版的档。
//!   按集合比，重复的不算。上一版没算出分的（要重判、缺档位、缺依据）按这次给的重新定。
//!   照这次的档和要害答案会得到的档，和沿用的不一样，记一条。
//! - 编辑定的分带到每一次重写。换了评估方案、放不回去的（没有这一项，或者超过了新的满分）
//!   列进 `unmatched` 等编辑看。
//! - 编辑推翻过的依据也带到每一次重写。新方案里没有这一项的，打分记录里留着推翻过的那些：
//!   在别的项下面又列出来的要提示，换回来还是推翻的。
//! - 打分方法的名字或格式号对不上，或者没有打分记录的项（旧版带来的），算出来的分一个也不动。
//! - 怎么认依据、怎么提示见 [`super::evidence`]，怎么定档见 [`super::judge`]。

use std::collections::BTreeSet;

use ai7_protocol::{
    ops::documents::{
        Conclusion, Grade, Risk, RiskLevel, ScoreChange, ScoreEvidence, ScoreItem, ScoreSheet,
        UnmatchedScore,
    },
    work::standard::SetBy,
};
use serde::{Deserialize, Serialize};

use super::{
    evidence::{Cited, PriorEvidence, carry, same, struck_elsewhere},
    judge::{ItemState, KeptCrucial, Outcome, hold, judge, standing},
    scale::{Fine, Tenths, from_sheet, grade_of, to_sheet},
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

/// 要告诉编辑或记下来的事。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Note {
    /// 依据没变，照上一次的档；`offered` 是照模型这次给的档和要害答案会得到的。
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
    /// 打分方法里没有这一类风险。高风险照样列着，没复核不能推荐出版。
    UnknownRisk { risk: String },
    /// 这条依据的说法或原话碰得上编辑推翻过的，是不是同一条认不准，请看一眼。
    Unsure {
        item: String,
        number: u32,
        current: Cited,
        prior: Vec<PriorEvidence>,
    },
    /// 起草时自报的来历和认法不同，只作记录，不凭模型自报改动推翻状态。
    OriginMismatch {
        item: String,
        number: u32,
        claimed: Option<u32>,
        recognized: Option<u32>,
    },
    /// 依据里用了未在稿件找到的短引号。
    QuoteReview { item: String, number: u32 },
    /// 旧版未复核的高风险，这次没再报为高风险。
    PriorHighRisk { key: String, name: String },
    /// 高风险或风险没标全，撤掉了“推荐出版”。
    RecommendWithdrawn,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Scored {
    pub sheet: ScoreSheet,
    /// 先是评分里的每一项，后面是方案里已经没有、编辑在里面推翻过依据的项。
    pub states: Vec<ItemState>,
    pub notes: Vec<Note>,
    /// 还没处置的“看一眼”。另存，重写时不拿旧的当新提醒。
    #[serde(default)]
    pub pending: Vec<Note>,
    /// 本次编号和程序认到的上次编号，按项取。
    #[serde(default)]
    pub origins: Vec<(String, u32, Option<u32>)>,
    /// 报告每节所依据的项，跟整份评分一起写入 scores.body。
    #[serde(default)]
    pub relies: std::collections::BTreeMap<String, super::Relies>,
}

impl Scored {
    /// 旧评分只有给人看的评分表。
    pub fn from_sheet(sheet: ScoreSheet) -> Self {
        Self {
            sheet,
            states: Vec::new(),
            notes: Vec::new(),
            pending: Vec::new(),
            origins: Vec::new(),
            relies: Default::default(),
        }
    }

    pub fn acknowledge(&mut self, note: &Note) {
        self.pending.retain(|one| one != note);
    }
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
    let old_item = |key: &str| {
        let mut items = previous.into_iter().flat_map(|one| &one.sheet.items);
        items.find(|one| one.key == key)
    };
    let old_state = |key: &str| {
        let mut states = previous.into_iter().flat_map(|one| &one.states);
        states.find(|one| one.key == key)
    };
    let mut notes = Vec::new();
    let mut items = Vec::new();
    let mut states = Vec::new();
    let mut origins = Vec::new();

    for spec in &method.items {
        let mut given = answer.items.iter().filter(|one| one.key == spec.key);
        // 同一项答了两次，不知道算哪个，当没答。
        let given = given.next().filter(|_| given.next().is_none());
        let (before, record) = (old_item(&spec.key), old_state(&spec.key));

        let mut evidence = given.map(|one| one.evidence.clone()).unwrap_or_default();
        let elsewhere = previous.map(|one| struck_elsewhere(one, &spec.key));
        let elsewhere = elsewhere.unwrap_or_default();
        let carried = carry(&spec.key, &mut evidence, before, record, &elsewhere);
        origins.extend(
            carried
                .recognized
                .into_iter()
                .map(|(number, from)| (spec.key.clone(), number, from)),
        );
        notes.extend(carried.unsure.into_iter().map(|one| Note::Unsure {
            item: spec.key.clone(),
            number: one.number,
            current: one.current,
            prior: one.prior,
        }));
        let unusable: BTreeSet<u32> = given
            .map(|one| one.stale.union(&one.unverified).copied().collect())
            .unwrap_or_default();
        let item = ScoreItem {
            key: spec.key.clone(),
            name: spec.name.clone(),
            full: to_sheet(spec.full),
            grade: None,
            computed: None,
            edited: before.and_then(|item| item.edited.filter(|_| fits(item, spec))),
            comment: given.map(|one| one.comment.clone()).unwrap_or_default(),
            evidence,
        };
        let cited = |wanted: &dyn Fn(&ScoreEvidence) -> bool| -> Vec<Cited> {
            let evidence = item.evidence.iter();
            evidence.filter(|one| wanted(one)).map(Cited::of).collect()
        };
        // 不看上一版、只照这次交的定的记录。
        let anew = ItemState {
            key: spec.key.clone(),
            judged: given.and_then(|one| Some((one.grade?, one.fine))),
            crucial: given
                .iter()
                .flat_map(|one| &one.crucial)
                .map(|no| KeptCrucial {
                    question: no.question.clone(),
                    whole_book: no.whole_book,
                    evidence: cited(&|one| no.evidence.contains(&one.number)),
                })
                .collect(),
            basis: standing(&item.evidence, &unusable),
            set_aside: cited(&|one| one.overruled && !unusable.contains(&one.number)),
            deducted: item.evidence.iter().any(|one| !one.good),
            unusable,
            rejected: carried.rejected,
            former: carried.former,
            retired: carried.retired,
        };
        let held = comparable
            .and(before)
            .filter(|item| item.computed.is_some())
            .and_then(|item| record.map(|old| (standing(&item.evidence, &old.unusable), old)))
            .filter(|(basis, _)| same(basis, &anew.basis));
        let state = match held {
            Some((_, old)) => {
                let (state, offered) = hold(spec, &item, old.recited(&carried.moved), anew);
                notes.extend(offered.map(|offered| Note::Held {
                    item: spec.key.clone(),
                    offered,
                }));
                state
            }
            None => anew,
        };

        items.push(item);
        states.push(state);
    }

    // 新方案里没有的项，编辑在里面推翻过的依据留着往后带。
    let known = |key: &str| method.items.iter().any(|spec| spec.key == key);
    let gone: BTreeSet<&str> = previous
        .into_iter()
        .flat_map(|one| {
            let items = one.sheet.items.iter().map(|one| one.key.as_str());
            items.chain(one.states.iter().map(|one| one.key.as_str()))
        })
        .filter(|key| !known(key))
        .collect();
    for key in gone {
        let carried = carry(key, &mut [], old_item(key), old_state(key), &[]);
        if !carried.rejected.is_empty() || !carried.former.is_empty() {
            states.push(ItemState {
                key: key.to_owned(),
                rejected: carried.rejected,
                former: carried.former,
                retired: carried.retired,
                ..ItemState::default()
            });
        }
    }

    for one in &answer.items {
        if !known(&one.key) {
            notes.push(Note::UnknownItem {
                item: one.key.clone(),
            });
        }
    }

    let mut risks: Vec<Risk> = method
        .risks
        .iter()
        .filter_map(|spec| rated(answer, &spec.key, &spec.name, previous))
        .collect();
    let unknown: BTreeSet<&str> = answer
        .risks
        .iter()
        .map(|one| one.key.as_str())
        .filter(|key| !method.risks.iter().any(|spec| spec.key == *key))
        .collect();
    for key in unknown {
        notes.push(Note::UnknownRisk {
            risk: key.to_owned(),
        });
        let name = format!("另报的风险（{key}）");
        risks
            .extend(rated(answer, key, &name, previous).filter(|one| one.level == RiskLevel::High));
    }
    if let Some(old) = previous {
        let gone = old.sheet.risks.iter().filter(|one| {
            one.level == RiskLevel::High
                && !one.reviewed
                && !risks
                    .iter()
                    .any(|risk| risk.key == one.key && risk.level == RiskLevel::High)
        });
        notes.extend(gone.map(|one| Note::PriorHighRisk {
            key: one.key.clone(),
            name: one.name.clone(),
        }));
    }

    let mut unmatched = Vec::new();
    if let Some(old) = previous {
        unmatched.clone_from(&old.sheet.unmatched);
        let placed = |item: &ScoreItem| {
            let mut specs = method.items.iter().filter(|spec| spec.key == item.key);
            specs.any(|spec| fits(item, spec))
        };
        let items = old.sheet.items.iter();
        unmatched.extend(items.filter(|item| !placed(item)).filter_map(|item| {
            Some(UnmatchedScore {
                name: item.name.clone(),
                score: Some(show(from_sheet(item.edited?))),
                comment: Some(item.comment.clone()),
            })
        }));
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
    let mut pending = previous.map(|one| one.pending.clone()).unwrap_or_default();
    for note in notes
        .iter()
        .filter(|note| matches!(note, Note::Unsure { .. }))
    {
        if !pending.contains(note) {
            pending.push(note.clone());
        }
    }
    let mut scored = Scored {
        sheet,
        states,
        notes,
        pending,
        origins,
        relies: Default::default(),
    };
    settle(method, &mut scored);
    scored
}

/// 编辑给旧的这一项定的分，没有超过这个方案里的满分。
fn fits(old: &ScoreItem, spec: &MethodItem) -> bool {
    old.edited
        .is_none_or(|edited| from_sheet(edited) <= spec.full)
}

/// 一类风险的这一次。标了几条的按最高的算，最高的几条说明都留下；
/// 每一条上次都复核过、高低也没变，才算复核过。
fn rated(answer: &Answer, key: &str, name: &str, previous: Option<&Scored>) -> Option<Risk> {
    let given = || answer.risks.iter().filter(|one| one.key == key);
    let level = given().map(|one| one.level).max()?;
    // 一条说明占一行。
    let notes: BTreeSet<String> = given()
        .filter(|one| one.level == level)
        .map(|one| one.note.replace(['\r', '\n'], " "))
        .collect();
    let reviewed = previous.is_some_and(|one| {
        one.sheet.risks.iter().any(|old| {
            old.key == key
                && old.reviewed
                && old.level == level
                && notes
                    .iter()
                    .all(|note| old.note.split('\n').any(|seen| seen == note))
        })
    });
    Some(Risk {
        key: key.to_owned(),
        name: name.to_owned(),
        level,
        note: notes.into_iter().collect::<Vec<_>>().join("\n"),
        reviewed,
    })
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
                let mut affected = Vec::new();
                for evidence in &mut found.evidence {
                    if evidence.number == *number {
                        evidence.overruled = *overruled;
                        affected.push(Cited::of(evidence));
                    }
                }
                if affected.is_empty() {
                    return Err(Refusal::UnknownEvidence {
                        item: item.clone(),
                        number: *number,
                    });
                }
                if !overruled
                    && let Some(state) = next.states.iter_mut().find(|one| one.key == *item)
                {
                    for cited in &affected {
                        clear_rejected(state, cited);
                    }
                }
                next.pending.retain(|note| {
                    !matches!(note, Note::Unsure { item: key, number: at, current, .. }
                        if key == item && at == number && affected.contains(current))
                });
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

/// 撤回当前评分里已不列出的那一条推翻。
pub fn withdraw_rejected(
    method: &Method,
    current: &Scored,
    key: &str,
    cited: &Cited,
) -> Option<Scored> {
    let mut next = current.clone();
    let state = next
        .states
        .iter_mut()
        .find(|one| one.key == key && one.rejected.contains(cited))?;
    clear_rejected(state, cited);
    change(method, &next, &[]).ok()
}

fn clear_rejected(state: &mut ItemState, cited: &Cited) {
    state.rejected.remove(cited);
    state.former.remove(cited);
    state.retired.retain(|one| one.cited != *cited);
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

/// 重算每一项、总分和结论。
fn settle(method: &Method, scored: &mut Scored) {
    let Scored {
        sheet,
        states,
        notes,
        ..
    } = scored;
    let frozen = sheet.method != method.name || sheet.format != method.format;
    for item in &mut sheet.items {
        let spec = method.items.iter().find(|one| one.key == item.key);
        let state = states.iter().find(|one| one.key == item.key);
        if let (false, Some(spec), Some(state)) = (frozen, spec, state) {
            (item.grade, item.computed) = (None, None);
            let key = item.key.clone();
            match judge(spec, item, state) {
                Outcome::Points {
                    from,
                    grade,
                    computed,
                } => {
                    (item.grade, item.computed) = (Some(grade), Some(to_sheet(computed)));
                    if from != grade {
                        notes.push(Note::Capped {
                            item: key,
                            from,
                            to: grade,
                        });
                    }
                }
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
