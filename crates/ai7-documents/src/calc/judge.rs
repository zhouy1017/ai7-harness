//! 定一项的档和分：封顶、沿用旧档、推翻以后还算不算得出。
//!
//! - 要害：影响全书的要害问题答“否”，一道封顶合格，两道封顶薄弱。答案没有站得住的依据的不算。
//! - 站得住：没有被编辑推翻，不是只来自“沿用旧稿未复核”，引文核得上。
//! - 有扣分依据但打分时没有一条站得住，现在也没有，而档又不是卓越高位的，标“要重判”，不给分。
//! - 打分时没算进去的扣分依据后来又算数了（撤回推翻），标“要重判”。卓越高位也一样：
//!   只有打分时算进去了的扣分依据，才算模型给满分时知道的。
//! - 推翻了打分时靠着的扣分依据：推翻的全是解开的那道封顶所用的，照模型原来的档；
//!   封顶没动，或者本来就是最高的照旧；其余标“要重判”，不猜着涨分。
//! - 一字不差列了几遍的，有一遍算数就算数。
//! - 照旧档时，打分记录里的依据换成认上的这一次的说法和引文，打分时不再另认一遍。

use std::collections::BTreeSet;

use ai7_protocol::ops::documents::{Grade, ScoreEvidence, ScoreItem};
use serde::{Deserialize, Serialize};

use super::{
    evidence::{Cited, PriorEvidence},
    scale::{Fine, Tenths, calibrated, points},
    score::MethodItem,
    tuning::CRUCIAL_FOR_WEAK,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeptCrucial {
    pub question: String,
    pub whole_book: bool,
    pub evidence: Vec<Cited>,
}

/// 一项的打分记录，和评分一起存。现在的评估方案里没有的项，只留 `rejected` 和 `former`。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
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
    /// 编辑推翻过、后来换了说法或者改了引文的依据，原来的样子。只用来提示，不拿来认。
    pub former: BTreeSet<Cited>,
    /// 不再原样列在表里的旧依据编号。
    #[serde(default)]
    pub retired: Vec<PriorEvidence>,
}

impl ItemState {
    /// 打分记录里的依据换成这一次的说法和引文。这一次没认到的原样留着。
    pub(super) fn recited(&self, moved: &[(Cited, Cited)]) -> Self {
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

/// 评分里现在列着的依据，和每一条算不算数。
struct Listed {
    cited: Vec<Cited>,
    counts: Vec<bool>,
}

impl Listed {
    fn of(item: &ScoreItem, unusable: &BTreeSet<u32>) -> Self {
        Self {
            cited: item.evidence.iter().map(Cited::of).collect(),
            counts: item
                .evidence
                .iter()
                .map(|one| counts(one, unusable))
                .collect(),
        }
    }

    /// 打分记录里的这一条，现在还算不算数。没有列着的，看有没有算数的同一条替它；
    /// 推翻过、没列出来的，不借别条还魂。
    fn stands(&self, one: &Cited, rejected: &BTreeSet<Cited>) -> bool {
        let counted = |test: &dyn Fn(&Cited) -> bool| {
            let mut listed = self.cited.iter().zip(&self.counts);
            listed.any(|(other, counts)| *counts && test(other))
        };
        if self.cited.contains(one) {
            counted(&|other| other == one)
        } else {
            !rejected.contains(one) && counted(&|other| one.alike(other))
        }
    }
}

fn counts(one: &ScoreEvidence, unusable: &BTreeSet<u32>) -> bool {
    !one.overruled && !unusable.contains(&one.number)
}

/// 站得住的依据，去掉重复的。
pub(super) fn standing(evidence: &[ScoreEvidence], unusable: &BTreeSet<u32>) -> Vec<Cited> {
    let mut found: Vec<_> = evidence
        .iter()
        .filter(|one| counts(one, unusable))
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

/// 依据没变：照旧记录的档，推翻和算不算数照这一次的。
/// 第二样是照这次给的档和要害答案会得到的档，和沿用的一样就没有。
pub(super) fn hold(
    spec: &MethodItem,
    item: &ScoreItem,
    old: ItemState,
    anew: ItemState,
) -> (ItemState, Option<Grade>) {
    let (Some(kept), Some(offered)) = (old.judged, anew.judged) else {
        return (anew, None);
    };
    let now = Listed::of(item, &anew.unusable);
    let stands = |one: &Cited| now.stands(one, &anew.rejected);
    // 拿封顶以后的档比。
    let would = capped(&capping(&anew, &stands), offered).0;
    let does = capped(&capping(&old, &stands), kept).0;
    // 靠着的扣分依据推翻过的，细位也照旧：分是按原来那一档一位定下的。
    let relied = old.basis.iter().chain(&old.set_aside);
    let intact = relied.filter(|one| !one.good).all(stands);
    let carried = ItemState {
        unusable: anew.unusable.clone(),
        rejected: anew.rejected.clone(),
        former: anew.former.clone(),
        retired: anew.retired.clone(),
        ..old
    };
    let refined = ItemState {
        judged: Some(offered),
        ..carried.clone()
    };
    let scores = |state| matches!(judge(spec, item, state), Outcome::Points { .. });
    // 换了细位反倒算不出分的（满分才用得着的豁免没了），沿用旧细位。
    let state = if kept.0 == offered.0 && intact && scores(&refined) {
        refined
    } else if scores(&carried) {
        carried
    } else {
        // 几条引文互相重叠、边界又都改过，对不上哪条是哪条的，档照旧，靠着的换成现在这几条。
        ItemState {
            judged: carried.judged,
            crucial: carried.crucial,
            ..anew
        }
    };
    (state, (would != does).then_some(would))
}

pub(super) enum Outcome {
    /// `from` 是封顶以前的档。
    Points {
        from: Grade,
        grade: Grade,
        computed: Tenths,
    },
    MissingGrade,
    MissingEvidence,
    Rejudge(String),
}

pub(super) fn judge(spec: &MethodItem, item: &ScoreItem, state: &ItemState) -> Outcome {
    let Some(judged) = state.judged else {
        return Outcome::MissingGrade;
    };
    let now = Listed::of(item, &state.unusable);
    let stands = |one: &Cited| now.stands(one, &state.rejected);
    let deducting = |at: usize| now.counts[at] && !now.cited[at].good;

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
    // 打分时没算进去、现在又算数的扣分依据。
    let left_out = |one: &Cited| {
        state.set_aside.contains(one) || state.crucial.iter().any(|no| no.evidence.contains(one))
    };
    let extra = |at: usize| {
        let one = &now.cited[at];
        deducting(at)
            && !relied.contains(&one)
            && (left_out(one) || !relied.iter().any(|old| old.alike(one)))
    };
    let all = 0..now.cited.len();
    let numbers = |wanted: Vec<usize>| {
        let named = wanted
            .iter()
            .map(|&at| format!("第 {} 条", item.evidence[at].number));
        named.collect::<Vec<_>>().join("、")
    };

    if !founded && !all.clone().any(deducting) && !top {
        return Outcome::Rejudge(
            "扣分依据都被推翻、没有复核或引文核不上，缺一条站得住的扣分依据。".to_owned(),
        );
    }
    let extra: Vec<usize> = all.clone().filter(|&at| extra(at)).collect();
    if !extra.is_empty() {
        return Outcome::Rejudge(format!(
            "{}扣分依据打分时没有算进去，现在又算数了，缺一次照现有依据的重新判定。",
            numbers(extra)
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
        if !settled || !now.counts.contains(&true) {
            let gone = all.filter(|&at| lost.contains(&&now.cited[at])).collect();
            return Outcome::Rejudge(format!(
                "打分时靠着的扣分依据（{}）已经推翻，缺一次照现有依据的重新判定。",
                numbers(gone)
            ));
        }
    } else if !now.counts.contains(&true) {
        return Outcome::MissingEvidence;
    }

    let mut computed = calibrated(spec.full, points(spec.full, grade, fine), spec.offset);
    if grade != judged.0 {
        // 偏移也顶不过封顶。
        computed = computed.min(points(spec.full, grade, Fine::High));
    }
    Outcome::Points {
        from: judged.0,
        grade,
        computed,
    }
}
