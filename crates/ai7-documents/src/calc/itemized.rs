//! 条目式专项报告：条目和统计出自同一份发现清单。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::FindingId,
    ops::findings::{CategoryCount, Finding, FindingFate},
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Itemized {
    /// 正文列出的条目，先按类，类里照给的先后。
    pub items: Vec<FindingId>,
    /// 列出的各类几条，没有的不列。加起来等于条目数。
    pub categories: Vec<CategoryCount>,
    /// 清单里一共几条，等于条目数加合并、舍弃、撤销。
    pub total: u32,
    pub merged: u32,
    pub dropped: u32,
    /// 稿件改动以后不成立的。
    pub withdrawn: u32,
    /// 条目里待对底本的。
    pub collate: u32,
    /// 条目里没有来源、要标“未核实”的。
    pub unverified: u32,
    /// 条目里没有复核过的低把握。
    pub low: u32,
}

/// 同一条给了多次只算一次。
pub fn itemize(findings: &[Finding]) -> Itemized {
    let mut seen = BTreeSet::new();
    let mut listed = Vec::new();
    let (mut total, mut merged, mut dropped, mut withdrawn) = (0, 0, 0, 0);
    for one in findings {
        if !seen.insert(one.id) {
            continue;
        }
        total += 1;
        match one.fate {
            FindingFate::Merged => merged += 1,
            FindingFate::Dropped => dropped += 1,
            FindingFate::Withdrawn => withdrawn += 1,
            FindingFate::Open
            | FindingFate::Landed
            | FindingFate::Listed
            | FindingFate::Collate => listed.push(one),
        }
    }
    listed.sort_by_key(|one| one.category);
    let mut categories = BTreeMap::new();
    for one in &listed {
        *categories.entry(one.category).or_insert(0) += 1;
    }
    let count = |test: fn(&Finding) -> bool| listed.iter().map(|one| u32::from(test(one))).sum();
    Itemized {
        items: listed.iter().map(|one| one.id).collect(),
        categories: categories
            .into_iter()
            .map(|(category, count)| CategoryCount { category, count })
            .collect(),
        total,
        merged,
        dropped,
        withdrawn,
        collate: count(|one| one.fate == FindingFate::Collate),
        unverified: count(|one| one.basis.is_none()),
        low: count(|one| one.low && one.recheck.is_none()),
    }
}
