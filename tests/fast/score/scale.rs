//! E-4 手算样例，逐分一致。分按十分之一分记。

use ai7_documents::calc::{Fine, Method, change, median_offset, points, score};
use ai7_protocol::ops::documents::{Conclusion, Grade, RiskLevel, ScoreChange, ScoreSheet};

use super::{KEYS, e4, fresh, item, of, risk};

fn set(item: &str, score: Option<u32>) -> ScoreChange {
    ScoreChange::Score {
        item: item.to_owned(),
        score,
    }
}

#[test]
fn e4_the_whole_table() {
    let table = [
        (Grade::Outstanding, [180, 190, 200]),
        (Grade::Good, [140, 155, 175]),
        (Grade::Adequate, [100, 115, 135]),
        (Grade::Weak, [60, 75, 95]),
        (Grade::Unfit, [0, 25, 55]),
    ];
    for (grade, expected) in table {
        let got = [Fine::Low, Fine::Mid, Fine::High].map(|fine| points(200, grade, fine));
        assert_eq!(got, expected, "{grade:?}");
    }
}

#[test]
fn e4_the_worked_example() {
    let method = Method::builtin();
    let first = fresh(&e4());
    let computed: Vec<_> = first.sheet.items.iter().map(|one| one.computed).collect();
    assert_eq!(computed, [180, 140, 100, 60, 0].map(Some));
    assert_eq!(first.sheet.total, Some(480));

    let mut answer = e4();
    answer.items[0] = item(KEYS[0], Grade::Outstanding, Fine::Mid);
    let second = fresh(&answer);
    assert_eq!(of(&second, KEYS[0]).computed, Some(190));
    assert_eq!(second.sheet.total, Some(490));

    let edited = change(&method, &second, &[set(KEYS[1], Some(165))]).unwrap();
    assert_eq!(edited.sheet.total, Some(515));

    // 重写以后仍是 16.5，哪怕模型换了档。
    answer.items[1] = item(KEYS[1], Grade::Weak, Fine::Low);
    answer.items[1].evidence.push(super::evidence(3, false));
    let again = score(&method, &answer, Some(&edited));
    assert_eq!(of(&again, KEYS[1]).edited, Some(165));
    assert_eq!(of(&again, KEYS[1]).computed, Some(60));
    assert_eq!(again.sheet.total, Some(515));

    // 退回程序算的。
    let back = change(&method, &again, &[set(KEYS[1], None)]).unwrap();
    assert_eq!(of(&back, KEYS[1]).edited, None);
    assert_eq!(back.sheet.total, Some(410));
}

#[test]
fn e4_full_marks_do_not_bypass_an_unreviewed_high_risk() {
    let method = Method::builtin();
    let mut answer = e4();
    answer.items = KEYS
        .iter()
        .map(|key| item(key, Grade::Outstanding, Fine::High))
        .collect();
    answer.risks[1] = risk("law-rights-ethics-policy", RiskLevel::High);
    answer.conclusion = Some(Conclusion::Recommend);
    let scored = fresh(&answer);
    assert_eq!(scored.sheet.total, Some(1000));
    assert_eq!(scored.sheet.grade, Some(Grade::Outstanding));
    assert_eq!(scored.sheet.conclusion, None);

    let recommend = ScoreChange::Conclude {
        conclusion: Conclusion::Recommend,
    };
    let refused = change(&method, &scored, std::slice::from_ref(&recommend)).unwrap_err();
    assert_eq!(refused.code(), "HIGH_RISK_UNREVIEWED");
    assert!(!refused.reason().is_empty() && !refused.next_step().is_empty());
    // 改分也绕不过，整批都不生效。
    let both = [set(KEYS[0], Some(200)), recommend.clone()];
    assert!(change(&method, &scored, &both).is_err());

    let review = ScoreChange::Risk {
        risk: "law-rights-ethics-policy".to_owned(),
        reviewed: true,
    };
    // 同一批里先写结论后写复核，结果一样。
    let done = change(&method, &scored, &[recommend, review]).unwrap();
    assert_eq!(done.sheet.conclusion, Some(Conclusion::Recommend));

    // 复核撤回，结论跟着撤。
    let unreview = ScoreChange::Risk {
        risk: "law-rights-ethics-policy".to_owned(),
        reviewed: false,
    };
    let withdrawn = change(&method, &done, &[unreview]).unwrap();
    assert_eq!(withdrawn.sheet.conclusion, None);

    // 其他结论不受限。
    let other = ScoreChange::Conclude {
        conclusion: Conclusion::Postpone,
    };
    assert!(change(&method, &scored, &[other]).is_ok());
}

#[test]
fn a_missing_risk_mark_also_blocks_recommend() {
    let mut answer = e4();
    answer.risks.pop();
    answer.conclusion = Some(Conclusion::Recommend);
    assert_eq!(fresh(&answer).sheet.conclusion, None);
}

#[test]
fn a_review_carries_over_only_while_the_risk_reads_the_same() {
    let method = Method::builtin();
    let mut answer = e4();
    answer.risks[0] = risk("facts-and-sources", RiskLevel::High);
    let reviewed = change(
        &method,
        &fresh(&answer),
        &[ScoreChange::Risk {
            risk: "facts-and-sources".to_owned(),
            reviewed: true,
        }],
    )
    .unwrap();
    assert!(score(&method, &answer, Some(&reviewed)).sheet.risks[0].reviewed);
    answer.risks[0].note = "另一件事".to_owned();
    assert!(!score(&method, &answer, Some(&reviewed)).sheet.risks[0].reviewed);
}

#[test]
fn one_item_without_grade_or_evidence_leaves_the_total_empty() {
    for break_it in [0, 1, 2] {
        let mut answer = e4();
        match break_it {
            0 => answer.items[2].grade = None,
            1 => answer.items[2].evidence.clear(),
            _ => {
                answer.items.remove(2);
            }
        }
        let scored = fresh(&answer);
        assert_eq!(scored.sheet.total, None, "{break_it}");
        assert_eq!(scored.sheet.grade, None);
        assert_eq!(scored.sheet.items.len(), 5);
        // 编辑给了分就齐了。
        let edited = change(&Method::builtin(), &scored, &[set(KEYS[2], Some(100))]).unwrap();
        assert_eq!(edited.sheet.total, Some(480));
    }
}

#[test]
fn a_house_offset_moves_the_computed_points_and_stays_inside_the_item() {
    let mut method = Method::builtin();
    method.items[0].offset = 30;
    method.items[1].offset = -15;
    method.items[4].offset = -15;
    let scored = score(&method, &e4(), None);
    let computed: Vec<_> = scored.sheet.items.iter().map(|one| one.computed).collect();
    assert_eq!(computed, [200, 125, 100, 60, 0].map(Some));
    assert_eq!(scored.sheet.total, Some(485));
}

#[test]
fn the_offset_is_the_median_of_edits_against_the_uncalibrated_base() {
    assert_eq!(median_offset(&[]), 0);
    assert_eq!(median_offset(&[(165, 140)]), 25);
    assert_eq!(median_offset(&[(100, 140), (165, 140), (150, 140)]), 10);
    // 偶数个取中间两个的平均，向下取到半分。
    assert_eq!(median_offset(&[(150, 140), (165, 140)]), 15);
    assert_eq!(median_offset(&[(130, 140), (115, 140)]), -20);
}

#[test]
fn an_old_sheet_is_never_recomputed_from_the_builtin_table() {
    let method = Method::builtin();
    let mut old = fresh(&e4());
    old.sheet.method = "本社方案".to_owned();
    old.sheet.items[0].computed = Some(177);
    old.sheet.total = Some(477);
    let edited = change(&method, &old, &[set(KEYS[1], Some(150))]).unwrap();
    assert_eq!(edited.sheet.items[0].computed, Some(177));
    assert_eq!(edited.sheet.total, Some(487));
    // 推翻了依据也不动分，只说要重新打分。
    let overruled = change(
        &method,
        &old,
        &[ScoreChange::Evidence {
            item: KEYS[0].to_owned(),
            number: 2,
            overruled: true,
        }],
    )
    .unwrap();
    assert_eq!(overruled.sheet.items[0].computed, Some(177));
    assert!(super::needs_rejudge(&overruled, KEYS[0]));

    // 旧版带来的没有打分记录，同样一分不动。
    let mut legacy = fresh(&e4());
    legacy.states.clear();
    legacy.sheet.items[0].computed = Some(177);
    let again = change(&method, &legacy, &[]).unwrap();
    let ScoreSheet { items, .. } = again.sheet;
    assert_eq!(items[0].computed, Some(177));
}

#[test]
fn changes_that_point_at_nothing_are_refused() {
    let method = Method::builtin();
    let scored = fresh(&e4());
    let cases = [
        (set("no-such", Some(1)), "UNKNOWN_ITEM"),
        (set(KEYS[0], Some(201)), "SCORE_TOO_HIGH"),
        (
            ScoreChange::Evidence {
                item: KEYS[0].to_owned(),
                number: 9,
                overruled: true,
            },
            "UNKNOWN_EVIDENCE",
        ),
        (
            ScoreChange::Risk {
                risk: "no-such".to_owned(),
                reviewed: true,
            },
            "UNKNOWN_RISK",
        ),
    ];
    for (one, code) in cases {
        assert_eq!(change(&method, &scored, &[one]).unwrap_err().code(), code);
    }
}
