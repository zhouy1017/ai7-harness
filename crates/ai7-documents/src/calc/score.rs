//! 固定算分。模型只交档位、细位和依据，分由这里照表算。
//!
//! 一份评分由两样组成：给人看的 [`ScoreSheet`]，和每一项的打分记录 [`ItemState`]。两样要一起存；
//! 改分、推翻依据、撤回推翻都从记录重算，不需要再问模型。
//!
//! 规则：
//!
//! - 要害：影响全书的要害问题答“否”，一道封顶合格，两道封顶薄弱。答案没有站得住的依据的不算。
//! - 依据没变：上一版这一项算出了分，那一版现在站得住的依据和这次的一样，就照那一版的档。
//!   按集合比，重复的不算。引的原话在同一段里互相包含，或者位置重叠、重叠那一截字也一样
//!   （标点不计），就是同一处，编号和说法可以不同；没引原话的比说法，标点和空白不计。
//!   上一版没算出分的（要重判、缺档位、缺依据）按这次给的重新定。
//!   照这次的档和要害答案会得到的档，和沿用的不一样，记一条。
//! - 站得住：没有被编辑推翻，不是只来自“沿用旧稿未复核”，引文核得上。
//! - 有扣分依据但打分时没有一条站得住，现在也没有，而档又不是卓越高位的，标“要重判”，不给分。
//! - 打分时没算进去的扣分依据后来又算数了（撤回推翻），标“要重判”。卓越高位也一样：
//!   只有打分时算进去了的扣分依据，才算模型给满分时知道的。
//! - 推翻了打分时靠着的扣分依据：推翻的全是解开的那道封顶所用的，照模型原来的档；
//!   封顶没动，或者本来就是最高的照旧；其余标“要重判”，不猜着涨分。
//! - 编辑推翻过的依据，重写时先按原话加说法认，认不出再只按原话认，一条只认一条。
//!   没认到旧依据的另一条，说法和原话都对得上推翻过的，才算那一条又列了一遍，跟着推翻。
//!   认不准的记一条：只靠重叠或包含认上而说法不同的；另一条的原话碰着推翻过的；
//!   算数的这一条，说法和这次没被认走的某条推翻过的相同；没引原话、又认不到推翻过的那一条上的。
//! - 照旧档时，打分记录里的依据换成认上的这一次的说法和引文，打分时不再另认一遍。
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

/// 认一条依据：好坏、说法和引的原话。编号不算。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Cited {
    pub good: bool,
    pub says: String,
    pub seen: Vec<Seen>,
}

/// 引的一处原话。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Seen {
    pub paragraph: ParagraphId,
    pub quote: String,
    pub start: u32,
    pub end: u32,
}

impl Seen {
    /// 同一段里位置重叠，或者一句包着另一句：多抄漏抄一个标点不算换了一处。
    fn alike(&self, other: &Self) -> bool {
        self.paragraph == other.paragraph
            && (self.same_overlap(other)
                || self.quote.contains(&other.quote)
                || other.quote.contains(&self.quote))
    }

    /// 位置有重叠，重叠那一截的字也一样。位置相同字不同，是稿子改过了。
    fn same_overlap(&self, other: &Self) -> bool {
        let (from, to) = (self.start.max(other.start), self.end.min(other.end));
        let cut = |one: &Self| {
            let units: Vec<u16> = one
                .quote
                .encode_utf16()
                .skip((from - one.start) as usize)
                .take((to - from) as usize)
                .collect();
            bare(&String::from_utf16_lossy(&units))
        };
        from < to && {
            let mine = cut(self);
            !mine.is_empty() && mine == cut(other)
        }
    }
}

/// 只留字和数，比的时候标点和空白不算。
fn bare(text: &str) -> String {
    text.chars().filter(|one| one.is_alphanumeric()).collect()
}

impl Cited {
    fn of(evidence: &ScoreEvidence) -> Self {
        let mut seen: Vec<_> = evidence
            .seen
            .iter()
            .map(|one| Seen {
                paragraph: one.at.paragraph,
                quote: one.quote.clone(),
                start: one.at.start,
                end: one.at.end,
            })
            .collect();
        seen.sort();
        seen.dedup();
        Self {
            good: evidence.good,
            says: evidence.says.clone(),
            seen,
        }
    }

    /// 是不是同一条：好坏一样，引的几处两边都找得到。没有引文的认它的说法。
    fn alike(&self, other: &Self) -> bool {
        let covered = |a: &[Seen], b: &[Seen]| a.iter().all(|x| b.iter().any(|y| x.alike(y)));
        self.good == other.good
            && if self.seen.is_empty() || other.seen.is_empty() {
                self.seen.is_empty() && other.seen.is_empty() && self.same_says(other)
            } else {
                covered(&self.seen, &other.seen) && covered(&other.seen, &self.seen)
            }
    }

    fn same_says(&self, other: &Self) -> bool {
        bare(&self.says) == bare(&other.says)
    }

    /// 原话一字不差。
    fn same_words(&self, other: &Self) -> bool {
        let words = |one: &Self| -> BTreeSet<(ParagraphId, String)> {
            one.seen
                .iter()
                .map(|seen| (seen.paragraph, seen.quote.clone()))
                .collect()
        };
        !self.seen.is_empty() && self.good == other.good && words(self) == words(other)
    }

    /// 有一处原话碰得上，但不一定是同一条。
    fn touches(&self, other: &Self) -> bool {
        self.good == other.good
            && self
                .seen
                .iter()
                .any(|x| other.seen.iter().any(|y| x.alike(y)))
    }
}

/// `from` 里每一条认到 `to` 里的哪一条。一条只认一条：
/// 先认说法和原话都对得上的，剩下的再只按原话认。第二样是只按原话认上的。
fn align(from: &[Cited], to: &[Cited]) -> Vec<Option<(usize, bool)>> {
    let passes: [fn(&Cited, &Cited) -> bool; 4] = [
        |a, b| a == b,
        |a, b| a.same_says(b) && a.alike(b),
        Cited::same_words,
        Cited::alike,
    ];
    let mut found = vec![None; from.len()];
    let mut used = vec![false; to.len()];
    for (pass, matches) in passes.iter().enumerate() {
        for (at, one) in from.iter().enumerate() {
            if found[at].is_some() {
                continue;
            }
            if let Some(hit) = (0..to.len()).find(|&hit| !used[hit] && matches(one, &to[hit])) {
                used[hit] = true;
                found[at] = Some((hit, pass >= 2));
            }
        }
    }
    found
}

/// 两份站得住的依据是不是一回事，按集合比。
fn same(a: &[Cited], b: &[Cited]) -> bool {
    let covered = |a: &[Cited], b: &[Cited]| a.iter().all(|x| b.iter().any(|y| x.alike(y)));
    covered(a, b) && covered(b, a)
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
    /// 定这个档的时候因为编辑推翻过而没算进去的依据。
    pub set_aside: Vec<Cited>,
    /// 定这个档的时候模型交了扣分依据（算不算数都算交了）。
    pub deducted: bool,
    /// 编辑推翻过、眼下评分里没有列着的依据。模型再引出来，还是推翻的。
    pub rejected: BTreeSet<Cited>,
}

/// 要告诉编辑或记下来的事。
#[derive(Debug, Clone, PartialEq, Eq)]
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
    /// 认不准这条依据是不是编辑推翻过的那一条，请看一眼。
    Unsure { item: String, number: u32 },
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

        let mut evidence = given.map(|one| one.evidence.clone()).unwrap_or_default();
        let Carried { rejected, moved } =
            carry_overrules(&spec.key, &mut evidence, before, &mut notes);
        let unusable: BTreeSet<u32> = given
            .map(|one| one.stale.union(&one.unverified).copied().collect())
            .unwrap_or_default();
        let now = standing(&evidence, &unusable);

        let offered = given.and_then(|one| Some((one.grade?, one.fine)));
        let held = comparable
            .and(before)
            .filter(|(item, _)| item.computed.is_some())
            .and_then(|(item, state)| Some((item, state?)))
            .filter(|(item, old)| same(&standing(&item.evidence, &old.unusable), &now))
            .and_then(|(_, old)| Some((old.recited(&moved), old.judged?)));
        let item = ScoreItem {
            key: spec.key.clone(),
            name: spec.name.clone(),
            full: to_sheet(spec.full),
            grade: None,
            computed: None,
            edited: before.and_then(|(item, _)| item.edited),
            comment: given.map(|one| one.comment.clone()).unwrap_or_default(),
            evidence,
        };
        // 不看上一版、只照这次交的定的记录。
        let crucial = given.map(|one| {
            one.crucial
                .iter()
                .map(|no| KeptCrucial {
                    question: no.question.clone(),
                    whole_book: no.whole_book,
                    evidence: item
                        .evidence
                        .iter()
                        .filter(|one| no.evidence.contains(&one.number))
                        .map(Cited::of)
                        .collect(),
                })
                .collect()
        });
        let anew = ItemState {
            key: spec.key.clone(),
            judged: offered,
            crucial: crucial.unwrap_or_default(),
            set_aside: item
                .evidence
                .iter()
                .filter(|one| one.overruled && !unusable.contains(&one.number))
                .map(Cited::of)
                .collect(),
            deducted: item.evidence.iter().any(|one| !one.good),
            unusable,
            basis: now,
            rejected,
        };
        let state = match (held, offered) {
            (Some((old, kept)), Some((grade, fine))) => {
                let listed: Vec<Cited> = item.evidence.iter().map(Cited::of).collect();
                // 旧记录里的这一条，这一次还算不算数。
                let stands = |one: &Cited| {
                    if listed.contains(one) {
                        anew.basis.contains(one)
                    } else {
                        !anew.rejected.contains(one)
                            && anew.basis.iter().any(|other| one.alike(other))
                    }
                };
                // 拿封顶以后的档比：这次该得的和沿用的不一样，就要说一声。
                let would = capped(
                    &capping(&anew, &|one| anew.basis.contains(one)),
                    (grade, fine),
                );
                let does = capped(&capping(&old, &stands), kept);
                if would.0 != does.0 {
                    notes.push(Note::Held {
                        item: spec.key.clone(),
                        offered: would.0,
                    });
                }
                // 靠着的扣分依据推翻过的，细位也照旧：分是按原来那一档一位定下的。
                let intact = old
                    .basis
                    .iter()
                    .chain(&old.set_aside)
                    .filter(|one| !one.good)
                    .all(stands);
                let carried = ItemState {
                    unusable: anew.unusable,
                    rejected: anew.rejected,
                    ..old
                };
                let refined = ItemState {
                    judged: Some((grade, fine)),
                    ..carried.clone()
                };
                // 换了细位反倒算不出分的（满分才用得着的豁免没了），沿用旧细位。
                let scores = || {
                    matches!(
                        judge(spec, &item, &refined, &mut Vec::new()),
                        Outcome::Points(..)
                    )
                };
                if kept.0 == grade && intact && scores() {
                    refined
                } else {
                    carried
                }
            }
            _ => anew,
        };

        items.push(item);
        states.push(state);
    }

    for one in &answer.items {
        if !method.items.iter().any(|spec| spec.key == one.key) {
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

/// 上一版的依据带到这一次以后剩下的。
struct Carried {
    /// 编辑推翻过、这一次没有引出来、还得记着的。
    rejected: BTreeSet<Cited>,
    /// 认上了的：旧的一条，这一次写成了什么样。
    moved: Vec<(Cited, Cited)>,
}

impl ItemState {
    /// 打分记录里的依据换成这一次的说法和引文。这一次没认到的原样留着。
    fn recited(&self, moved: &[(Cited, Cited)]) -> Self {
        let now = |entries: &[Cited]| {
            let mut found: Vec<Cited> = entries
                .iter()
                .flat_map(|old| {
                    let mut new: Vec<Cited> = moved
                        .iter()
                        .filter(|pair| pair.0 == *old)
                        .map(|pair| pair.1.clone())
                        .collect();
                    if new.is_empty() {
                        new.push(old.clone());
                    }
                    new
                })
                .collect();
            found.sort();
            found.dedup();
            found
        };
        Self {
            basis: now(&self.basis),
            set_aside: now(&self.set_aside),
            crucial: self
                .crucial
                .iter()
                .map(|no| KeptCrucial {
                    evidence: now(&no.evidence),
                    ..no.clone()
                })
                .collect(),
            ..self.clone()
        }
    }
}

/// 把编辑推翻过的依据标到这一次的依据上，顺带记下新旧依据怎么对应。
fn carry_overrules(
    key: &str,
    evidence: &mut [ScoreEvidence],
    before: Option<(&ScoreItem, Option<&ItemState>)>,
    notes: &mut Vec<Note>,
) -> Carried {
    let mut known: Vec<(Cited, bool)> = Vec::new();
    if let Some((item, state)) = before {
        known.extend(
            item.evidence
                .iter()
                .map(|one| (Cited::of(one), one.overruled)),
        );
        if let Some(state) = state {
            known.extend(state.rejected.iter().map(|one| (one.clone(), true)));
        }
    }
    // 两条都像的时候先认推翻过的：宁可请编辑看一眼，不能悄悄又扣分。
    known.sort_by_key(|one| !one.1);
    let olds: Vec<Cited> = known.iter().map(|one| one.0.clone()).collect();
    let cited: Vec<Cited> = evidence.iter().map(Cited::of).collect();
    let found = align(&cited, &olds);
    let claimed = |at: usize| found.iter().flatten().any(|hit| hit.0 == at);
    for ((one, new), hit) in evidence.iter_mut().zip(&cited).zip(&found) {
        let any = |overruled: bool, like: &dyn Fn(&Cited) -> bool| {
            known.iter().any(|old| old.1 == overruled && like(&old.0))
        };
        let alike = |old: &Cited| new.alike(old);
        // 推翻过、这一次没被哪一条认走的。
        let lost = |like: &dyn Fn(&Cited) -> bool| {
            known
                .iter()
                .enumerate()
                .any(|(at, old)| old.1 && !claimed(at) && old.0.good == new.good && like(&old.0))
        };
        let doubtful = match *hit {
            Some((at, words_only)) => {
                one.overruled = known[at].1;
                let old = &known[at].0;
                words_only && any(!known[at].1, &alike)
                    || one.overruled && !new.same_says(old) && !new.same_words(old)
            }
            // 没认到旧依据：说法也相同的才是同一条又列了一遍，不然是另一条。
            None => {
                let again = |old: &Cited| new.alike(old) && new.same_says(old);
                let (yes, no) = (any(true, &again), any(false, &again));
                one.overruled = yes && !no;
                yes && no
                    || !yes && any(true, &|old| new.touches(old))
                    || !any(true, &alike)
                        && !any(false, &alike)
                        && lost(&|old| new.seen.is_empty() || old.seen.is_empty())
            }
        };
        if doubtful || !one.overruled && lost(&|old| new.same_says(old)) {
            notes.push(Note::Unsure {
                item: key.to_owned(),
                number: one.number,
            });
        }
    }
    let moved = found
        .iter()
        .zip(&cited)
        .filter_map(|(hit, new)| Some((olds[(*hit)?.0].clone(), new.clone())))
        .collect();
    let rejected = known
        .into_iter()
        .enumerate()
        .filter(|(at, one)| one.1 && !claimed(*at))
        .map(|(_, one)| one.0)
        .collect();
    Carried { rejected, moved }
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
    found.dedup();
    found
}

/// 照这些依据算得上数的要害题。
fn capping<'a>(state: &'a ItemState, stands: &dyn Fn(&Cited) -> bool) -> Vec<&'a KeptCrucial> {
    state
        .crucial
        .iter()
        .filter(|no| no.whole_book && no.evidence.iter().any(stands))
        .collect()
}

/// 按这些要害题封顶以后的档和细位。
fn capped(caps: &[&KeptCrucial], judged: (Grade, Fine)) -> (Grade, Fine) {
    let questions: BTreeSet<&str> = caps.iter().map(|no| no.question.as_str()).collect();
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
    // 评分里现在列着的每一条，和它算不算数。
    let listed: Vec<Cited> = item.evidence.iter().map(Cited::of).collect();
    let counts: Vec<bool> = item
        .evidence
        .iter()
        .map(|one| !one.overruled && !state.unusable.contains(&one.number))
        .collect();
    let mut known: Vec<Cited> = state
        .basis
        .iter()
        .chain(&state.set_aside)
        .chain(state.crucial.iter().flat_map(|no| &no.evidence))
        .cloned()
        .collect();
    known.sort();
    known.dedup();
    let found = align(&known, &listed);
    let stands = |one: &Cited| match known.binary_search(one).ok().and_then(|at| found[at]) {
        Some((at, _)) => counts[at],
        // 推翻过、这次没列出来的那一条，不借别条还魂。
        None => {
            !state.rejected.contains(one)
                && listed
                    .iter()
                    .zip(&counts)
                    .any(|(other, counts)| *counts && one.alike(other))
        }
    };
    let deducting = |at: usize| counts[at] && !listed[at].good;
    let any_deduction = (0..listed.len()).any(deducting);

    // 打分那一次有没有站得住的扣分依据（或者根本没有扣分依据）。
    let founded = !state.deducted || state.basis.iter().any(|one| !one.good);
    let top = judged == (Grade::Outstanding, Fine::High);
    // 这个档是照哪些依据给的。打分时一条扣分都不站得住的，推翻过的撤回来就算上；
    // 满分除外，扣分依据撤回来了，满分就说不通。
    let mut relied: Vec<&Cited> = state.basis.iter().collect();
    if !founded && !top {
        relied.extend(&state.set_aside);
    }
    let was = capping(state, &|one| relied.contains(&one));
    let caps = capping(state, &stands);
    let (grade, fine) = capped(&caps, judged);
    let lost: Vec<&Cited> = relied
        .iter()
        .copied()
        .filter(|one| !one.good && !stands(one))
        .collect();
    let numbers = |wanted: &dyn Fn(usize) -> bool| {
        (0..listed.len())
            .filter(|&at| wanted(at))
            .map(|at| format!("第 {} 条", item.evidence[at].number))
            .collect::<Vec<_>>()
            .join("、")
    };
    // 打分时没算进去、现在又算数的扣分依据。
    let extra = |at: usize| {
        deducting(at)
            && match found
                .iter()
                .position(|hit| hit.is_some_and(|hit| hit.0 == at))
            {
                Some(owner) => !relied.contains(&&known[owner]),
                None => !relied.iter().any(|one| one.alike(&listed[at])),
            }
    };

    if !founded && !any_deduction && !top {
        return Outcome::Rejudge(
            "扣分依据都被推翻、没有复核或引文核不上，缺一条站得住的扣分依据。".to_owned(),
        );
    }
    if (0..listed.len()).any(extra) {
        return Outcome::Rejudge(format!(
            "{}扣分依据打分时没有算进去，现在又算数了，缺一次照现有依据的重新判定。",
            numbers(&extra)
        ));
    }
    if !lost.is_empty() {
        let before = capped(&was, judged);
        let lifted = points(spec.full, grade, fine) > points(spec.full, before.0, before.1);
        let settled = top
            || if lifted {
                // 只有推翻的全是解开的那道封顶所用的，才照模型原来的档。
                lost.iter().all(|one| {
                    was.iter()
                        .any(|no| !caps.contains(no) && no.evidence.contains(one))
                })
            } else {
                grade < judged.0
            };
        if !settled || !counts.contains(&true) {
            let gone = |at: usize| {
                !counts[at]
                    && found.iter().enumerate().any(|(owner, hit)| {
                        hit.is_some_and(|hit| hit.0 == at) && lost.contains(&&known[owner])
                    })
            };
            return Outcome::Rejudge(format!(
                "打分时靠着的扣分依据（{}）已经推翻，缺一次照现有依据的重新判定。",
                numbers(&gone)
            ));
        }
    } else if !counts.contains(&true) {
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
