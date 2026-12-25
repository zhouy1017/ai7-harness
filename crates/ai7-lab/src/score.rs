//! 把发现配到埋错和陷阱上。落在错处或任一条依据上的都是候选；有裁判结论的按“发现 × 埋错”定。
//!
//! 没经裁判时：盖住错处的算配上；只落在依据上、而这条依据只属于一条埋错的也算；
//! 几条埋错共用的依据分不出说的是哪条，不记命中，等裁判。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::materials::{Item, Place};

/// 引文已经在原稿上核到位置的一条发现。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Finding {
    /// 由书、版本、位置、类别算出，同一处同一类跨运行不变。
    pub id: String,
    pub book: String,
    pub variant: String,
    pub paragraph: usize,
    pub start: u32,
    pub end: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other: Option<(usize, u32, u32)>,
    pub category: String,
    /// 要求改；否则只是提醒。
    pub must_fix: bool,
    #[serde(default)]
    pub unsure: bool,
    /// 模型自报的把握：高、中、低，别的写法当没报。
    #[serde(default)]
    pub confidence: String,
    /// 原稿上的真实文字。只留在工作目录里。
    pub quote: String,
    /// 模型建议改成什么，没提就空着。只留在工作目录里，不进编号。
    #[serde(default)]
    pub replacement: String,
    /// 拿不准是当时的写法还是错字，要对底本。不当成说它错。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub check_source: bool,
}

impl Finding {
    pub fn make_id(&mut self) {
        let what = format!(
            "{}/{}/{}/{}/{}/{}/{:?}",
            self.book,
            self.variant,
            self.paragraph,
            self.start,
            self.end,
            self.category,
            self.other
        );
        self.id = crate::digest(&what)[..16].to_owned();
    }
}

fn overlaps(finding: &Finding, place: Place) -> bool {
    let hit = |paragraph: usize, start: u32, end: u32| {
        paragraph == place.paragraph
            && if place.start == place.end {
                // 漏字类：改文是空的，发现盖住那个点就算。
                start <= place.start && place.start <= end
            } else {
                start < place.end && place.start < end
            }
    };
    hit(finding.paragraph, finding.start, finding.end)
        || finding.other.is_some_and(|(p, s, e)| hit(p, s, e))
}

/// 裁判的结论。“是不是这处错”的键是 [`candidate`]，待判归类的键是 `pool:发现编号`。
pub type Judgments = BTreeMap<String, String>;

/// 一条发现对一条埋错。编号里不许有 `~`，不会混。
pub fn candidate(finding: &str, item: &str) -> String {
    format!("{finding}~{item}")
}

#[derive(Debug, Default, Clone)]
pub struct Scored {
    /// 找到的埋错编号。
    pub hits: BTreeSet<String>,
    /// 跨章埋错里，错处和至少一条依据都引到的。
    pub strict: BTreeSet<String>,
    /// 被要求改的陷阱。
    pub traps: BTreeSet<String>,
    /// 说中了埋错的发现、报了陷阱的发现。
    pub right: BTreeSet<String>,
    pub wrong: BTreeSet<String>,
    /// 同一处重复报的次数。
    pub duplicates: u64,
    /// 只落在几条埋错共用的依据上、还没裁判的发现条数。
    pub unresolved: u64,
    /// 没埋但报出来的，等人判。不直接算误报。
    pub pending: Vec<Finding>,
    /// 每一对（发现, 埋错）候选，给裁判。
    pub candidates: BTreeSet<(String, String)>,
}

/// 一次运行的发现，对一份清单。
pub fn score(items: &[Item], findings: &[Finding], judgments: &Judgments) -> Scored {
    let mut scored = Scored::default();
    let mut seen: Vec<&Finding> = Vec::new();
    for finding in findings {
        let here: Vec<&Item> = items
            .iter()
            .filter(|item| item.book == finding.book && item.variant == finding.variant)
            .collect();
        let at_evidence = |item: &Item| item.evidence.iter().any(|one| overlaps(finding, *one));
        let mut on_place = Vec::new();
        let mut on_evidence = Vec::new();
        let mut trapped = false;
        let mut new_hit = false;
        for item in here {
            let placed = overlaps(finding, item.place);
            if item.trap {
                // 陷阱只看它自己的区间。
                if placed {
                    trapped = true;
                    if finding.must_fix {
                        new_hit |= scored.traps.insert(item.id.clone());
                        scored.wrong.insert(finding.id.clone());
                    }
                }
            } else if placed {
                on_place.push(item);
            } else if at_evidence(item) {
                on_evidence.push(item);
            }
        }
        let said = |item: &Item| {
            judgments
                .get(&candidate(&finding.id, &item.id))
                .map(String::as_str)
        };
        let only_one = on_place.is_empty() && on_evidence.len() == 1;
        let unresolved = on_place.is_empty()
            && on_evidence.len() > 1
            && on_evidence.iter().any(|item| said(item).is_none())
            && on_evidence.iter().all(|item| said(item) != Some("是"));
        let mut matched = trapped;
        for item in on_place.iter().chain(&on_evidence) {
            scored
                .candidates
                .insert((finding.id.clone(), item.id.clone()));
            let placed = overlaps(finding, item.place);
            // 裁判判过的，只有“是”才算配上；“说不准”不当命中。
            let accepted = match said(item) {
                Some(verdict) => verdict == "是",
                None => placed || only_one,
            };
            if !accepted {
                continue;
            }
            matched = true;
            scored.right.insert(finding.id.clone());
            new_hit |= scored.hits.insert(item.id.clone());
            if item.cross && placed && at_evidence(item) {
                scored.strict.insert(item.id.clone());
            }
        }
        let repeated = seen.iter().any(|one| {
            one.book == finding.book
                && one.variant == finding.variant
                && one.category == finding.category
                && one.paragraph == finding.paragraph
                && one.start < finding.end
                && finding.start < one.end
        });
        if unresolved && !matched {
            scored.unresolved += 1;
        } else if (matched && !new_hit) || (!matched && repeated) {
            scored.duplicates += 1;
        } else if !matched {
            scored.pending.push(finding.clone());
        }
        seen.push(finding);
    }
    scored
}

/// 重复运行不当成独立样本：一条过半的运行里找到，才记一次命中（3 次里至少 2 次）。
pub fn majority(runs: &[BTreeSet<String>]) -> BTreeSet<String> {
    let mut counts: BTreeMap<&String, usize> = BTreeMap::new();
    for run in runs {
        for id in run {
            *counts.entry(id).or_default() += 1;
        }
    }
    counts
        .into_iter()
        .filter(|(_, count)| count * 2 > runs.len())
        .map(|(id, _)| id.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::materials::Place;

    /// 第 0 段有两条埋错共用的依据；两条错处在第 1、2 段；第 3 段是陷阱。
    fn items() -> Vec<Item> {
        let at = |paragraph| Place {
            paragraph,
            start: 0,
            end: 2,
        };
        let item = |id: &str, paragraph: usize| {
            let mut item = Item::conclusion(id);
            item.book = "b".into();
            item.variant = "v".into();
            item.place = at(paragraph);
            item
        };
        let mut items = vec![item("E1", 1), item("E2", 2), item("T1", 3)];
        for one in &mut items[..2] {
            one.cross = true;
            one.evidence = vec![at(0), at(4)];
        }
        items[2].trap = true;
        items
    }

    fn finding(paragraph: usize, start: u32, other: Option<usize>) -> Finding {
        let mut finding = Finding {
            id: String::new(),
            book: "b".into(),
            variant: "v".into(),
            paragraph,
            start,
            end: start + 1,
            other: other.map(|p| (p, 0, 1)),
            category: "数目".into(),
            must_fix: true,
            unsure: false,
            confidence: String::new(),
            quote: "甲".into(),
            replacement: String::new(),
            check_source: false,
        };
        finding.make_id();
        finding
    }

    fn set(ids: &[&str]) -> BTreeSet<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn extras_wait_duplicates_are_separate_and_traps_are_listed() {
        let found = [
            finding(1, 0, None),
            finding(1, 1, None),
            finding(3, 0, None),
            finding(5, 0, None),
            finding(5, 0, None),
        ];
        let scored = score(&items(), &found, &Judgments::new());
        assert_eq!(
            (scored.hits.clone(), scored.traps.clone()),
            (set(&["E1"]), set(&["T1"]))
        );
        assert_eq!((scored.duplicates, scored.pending.len()), (2, 1));
        // 只是提醒的不算陷阱误报。
        let mut mild = finding(3, 0, None);
        mild.must_fix = false;
        let scored = score(&items(), &[mild], &Judgments::new());
        assert!(scored.traps.is_empty() && scored.pending.is_empty());
    }

    #[test]
    fn strict_needs_the_error_and_any_one_evidence() {
        let scored = score(&items(), &[finding(1, 0, Some(4))], &Judgments::new());
        assert_eq!(scored.strict, set(&["E1"]));
        let scored = score(&items(), &[finding(1, 0, None)], &Judgments::new());
        assert!(scored.strict.is_empty());
    }

    #[test]
    fn a_shared_evidence_is_judged_per_error() {
        let one = finding(0, 0, None);
        // 没裁判时分不出是哪条，两条都不记。
        let scored = score(&items(), std::slice::from_ref(&one), &Judgments::new());
        assert!(scored.hits.is_empty() && scored.pending.is_empty());
        assert_eq!((scored.unresolved, scored.candidates.len()), (1, 2));
        // 对 E2 判“是”，只算 E2。
        let said = Judgments::from([
            (candidate(&one.id, "E1"), "否".to_owned()),
            (candidate(&one.id, "E2"), "是".to_owned()),
        ]);
        assert_eq!(
            score(&items(), std::slice::from_ref(&one), &said).hits,
            set(&["E2"])
        );
        // 两条都判“否”，回到待判。
        let said = Judgments::from([
            (candidate(&one.id, "E1"), "否".to_owned()),
            (candidate(&one.id, "E2"), "否".to_owned()),
        ]);
        assert_eq!(score(&items(), &[one], &said).pending.len(), 1);
    }

    #[test]
    fn two_of_three_runs_make_a_hit() {
        let out = majority(&[set(&["a", "b"]), set(&["a"]), set(&["c"])]);
        assert_eq!(out, set(&["a"]));
    }
}
