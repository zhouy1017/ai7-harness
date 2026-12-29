//! 归并以后每条发现去了哪里；专项报告的统计。

use ai7_documents::calc::{Point, itemize, merge};
use ai7_protocol::{
    ids::{FindingId, RoundId, TaskId},
    ops::findings::{Finding, FindingCategory, FindingFate, Recheck, Sureness},
};

fn point(title: &str, ids: &[u32]) -> Point<u32> {
    Point {
        title: title.to_owned(),
        ids: ids.to_vec(),
    }
}

#[test]
fn every_group_lands_exactly_once() {
    let answer = [
        point("时间", &[3, 1, 3]),
        point("孤证", &[4]),
        point("编的", &[99]),
    ];
    let merged = merge(&[1, 2, 3, 4, 5], &answer).unwrap();
    assert_eq!(merged.points, [point("时间", &[1, 3]), point("孤证", &[4])]);
    assert_eq!(merged.other, [2, 5]);
    assert_eq!(merged.unknown, [99]);
    let placed: usize = merged.points.iter().map(|one| one.ids.len()).sum();
    assert_eq!(placed + merged.other.len(), 5);
}

#[test]
fn a_group_placed_twice_sends_the_answer_back() {
    let answer = [point("甲", &[1, 2]), point("乙", &[2, 1])];
    let back = merge(&[1, 2, 3], &answer).unwrap_err();
    assert_eq!(back.twice, [1, 2]);
    assert_eq!(back.code(), "MERGE_PLACED_TWICE");
}

fn finding(category: FindingCategory, fate: FindingFate) -> Finding {
    Finding {
        id: FindingId::random(),
        task: TaskId::random(),
        category,
        views: Vec::new(),
        chapter: None,
        seen: None,
        related: Vec::new(),
        reason: "理由".to_owned(),
        fix: None,
        basis: Some("规则".to_owned()),
        standard: None,
        sureness: Sureness::Likely,
        low: false,
        batch: false,
        recheck: None,
        fate,
        mark: None,
        mark_state: None,
        merged_into: None,
        fate_reason: None,
        standing: None,
        model: None,
        round: RoundId::random(),
        found_at: 0,
    }
}

#[test]
fn the_numbers_of_an_itemized_report_add_up_to_its_list() {
    let mut low = finding(FindingCategory::Typo, FindingFate::Listed);
    low.low = true;
    let mut rechecked = finding(FindingCategory::Fact, FindingFate::Landed);
    rechecked.low = true;
    rechecked.recheck = Some(Recheck::Change);
    let mut unsourced = finding(FindingCategory::Typo, FindingFate::Open);
    unsourced.basis = None;
    let list = vec![
        low.clone(),
        rechecked,
        unsourced,
        finding(FindingCategory::Typo, FindingFate::Collate),
        finding(FindingCategory::Plot, FindingFate::Merged),
        finding(FindingCategory::Plot, FindingFate::Dropped),
        finding(FindingCategory::Plot, FindingFate::Withdrawn),
        // 同一条给了两次只算一次。
        low,
    ];
    let report = itemize(&list);
    let (draft, stats) = ai7_documents::core::itemized_report("专项", &list);
    assert_eq!(stats, report);
    let ids: Vec<_> = draft
        .body
        .sections
        .iter()
        .filter_map(|one| one.entry.as_ref())
        .flat_map(|one| &one.findings)
        .copied()
        .collect();
    assert_eq!(ids, report.items);
    assert!(
        matches!(&draft.body.sections[0].blocks[0],ai7_protocol::ops::documents::Block::Table{rows,..} if rows.contains(&vec!["列出的条目".to_owned(),ids.len().to_string()]))
    );
    assert_eq!(report.total, 7);
    assert_eq!(report.items.len(), 4);
    assert_eq!(
        report.items.len() as u32 + report.merged + report.dropped + report.withdrawn,
        report.total
    );
    let by_category: u32 = report.categories.iter().map(|one| one.count).sum();
    assert_eq!(by_category as usize, report.items.len());
    assert_eq!(report.categories[0].category, FindingCategory::Typo);
    assert_eq!(report.categories[0].count, 3);
    assert_eq!((report.unverified, report.low, report.collate), (1, 1, 1));
    assert_eq!((report.merged, report.dropped, report.withdrawn), (1, 1, 1));
    // 条目先按类，类里照给的先后。
    assert_eq!(report.items[0], list[0].id);
    assert_eq!(report.items[3], list[1].id);
}
