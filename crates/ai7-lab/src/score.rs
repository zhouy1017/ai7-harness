//! 把发现配到埋错和陷阱上。配对看位置重叠；有裁判结论的按结论。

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
    /// 原稿上的真实文字。只留在工作目录里。
    pub quote: String,
}

impl Finding {
    pub fn make_id(&mut self) {
        let what = format!(
            "{}/{}/{}/{}/{}/{}",
            self.book, self.variant, self.paragraph, self.start, self.end, self.category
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

/// 裁判的结论：发现编号到“是/否/说不准”或“真问题/误报/可改可不改”。
pub type Judgments = BTreeMap<String, String>;

#[derive(Debug, Default, Clone)]
pub struct Scored {
    /// 找到的埋错编号。
    pub hits: BTreeSet<String>,
    /// 跨章埋错两端都引到的。
    pub strict: BTreeSet<String>,
    /// 被要求改的陷阱。
    pub traps: BTreeSet<String>,
    /// 同一处重复报的次数。
    pub duplicates: u64,
    /// 没埋但报出来的，等人判。不直接算误报。
    pub pending: Vec<Finding>,
}

/// 一次运行的发现，对一份清单。
pub fn score(items: &[Item], findings: &[Finding], judgments: &Judgments) -> Scored {
    let mut scored = Scored::default();
    let mut seen: Vec<&Finding> = Vec::new();
    for finding in findings {
        let mut matched = false;
        let mut new_hit = false;
        for item in items.iter().filter(|item| {
            item.book == finding.book
                && item.variant == finding.variant
                && (overlaps(finding, item.place)
                    || item.other_end.is_some_and(|other| overlaps(finding, other)))
        }) {
            // 裁判判过的，只有“是”才算配上；“说不准”不当命中。
            if judgments.get(&finding.id).is_some_and(|said| said != "是") {
                continue;
            }
            matched = true;
            if item.trap {
                if finding.must_fix {
                    new_hit |= scored.traps.insert(item.id.clone());
                }
                continue;
            }
            new_hit |= scored.hits.insert(item.id.clone());
            if item
                .other_end
                .is_some_and(|other| overlaps(finding, item.place) && overlaps(finding, other))
            {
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
        if (matched && !new_hit) || (!matched && repeated) {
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
    use crate::materials::parse_list;

    fn items() -> Vec<Item> {
        parse_list(concat!(
            r#"{"id":"P1","book":"b","variant":"v","paragraph":1,"start":0,"end":2,"original":"a","changed":"b","category":"A","expected":"改","tenth":1,"set":"dev","source":"synthetic","kind":"planted"}"#,
            "\n",
            r#"{"id":"T1","book":"b","variant":"v","paragraph":2,"start":0,"end":2,"original":"a","changed":"a","category":"陷阱","expected":"不改","tenth":2,"set":"dev","source":"synthetic","kind":"trap"}"#,
        ))
        .unwrap()
    }

    fn finding(paragraph: usize, start: u32, category: &str, must_fix: bool) -> Finding {
        let mut finding = Finding {
            id: String::new(),
            book: "b".into(),
            variant: "v".into(),
            paragraph,
            start,
            end: start + 1,
            other: None,
            category: category.into(),
            must_fix,
            unsure: false,
            quote: "甲".into(),
        };
        finding.make_id();
        finding
    }

    #[test]
    fn extras_wait_duplicates_are_separate_and_traps_are_listed() {
        let found = [
            finding(0, 0, "A", true),
            finding(0, 1, "A", true),
            finding(1, 0, "A", true),
            finding(2, 0, "A", true),
            finding(2, 0, "A", true),
        ];
        let scored = score(&items(), &found, &Judgments::new());
        assert_eq!(scored.hits.len(), 1);
        assert_eq!(scored.traps.len(), 1);
        assert_eq!(scored.duplicates, 2);
        assert_eq!(scored.pending.len(), 1);
        // 只是提醒的不算陷阱误报。
        let scored = score(&items(), &[finding(1, 0, "A", false)], &Judgments::new());
        assert!(scored.traps.is_empty() && scored.pending.is_empty());
        // 裁判说不是这处错，就回到待判。
        let one = finding(0, 0, "A", true);
        let said = Judgments::from([(one.id.clone(), "否".to_owned())]);
        let scored = score(&items(), &[one], &said);
        assert!(scored.hits.is_empty() && scored.pending.len() == 1);
    }

    #[test]
    fn two_of_three_runs_make_a_hit() {
        let set = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<BTreeSet<_>>();
        let out = majority(&[set(&["a", "b"]), set(&["a"]), set(&["c"])]);
        assert_eq!(out, set(&["a"]));
    }
}
