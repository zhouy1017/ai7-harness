//! 推翻、撤回和重写来回几次以后，分和依据还对不对。

use ai7_documents::calc::{Answer, Fine, Method, Note, Scored, change, score};
use ai7_protocol::{
    ops::documents::{Conclusion, Grade, RiskLevel, ScoreChange, ScoreEvidence},
    work::standard::SetBy,
};

use super::{KEYS, crucial, e4, evidence, fresh, item, needs_rejudge, of, risk};

const FIRST: &str = KEYS[0];

/// E-4 的答复，第一项换成这一档和这几条依据。
fn answer(grade: Grade, fine: Fine, cited: Vec<ScoreEvidence>) -> Answer {
    let mut answer = e4();
    answer.items[0] = item(FIRST, grade, fine);
    answer.items[0].evidence = cited;
    answer
}

/// 一条好的 1 号，几条扣分的。
fn cited(numbers: &[u32]) -> Vec<ScoreEvidence> {
    std::iter::once(evidence(1, true))
        .chain(numbers.iter().map(|&number| evidence(number, false)))
        .collect()
}

/// 和 `of` 引同一句、说另一件事的扣分依据。
fn sibling(number: u32, of: u32) -> ScoreEvidence {
    let mut one = evidence(of, false);
    one.number = number;
    one.says = format!("另一件事{number}");
    one
}

fn overrule(scored: &Scored, numbers: &[u32], overruled: bool) -> Scored {
    let changes: Vec<_> = numbers
        .iter()
        .map(|&number| ScoreChange::Evidence {
            item: FIRST.to_owned(),
            number,
            overruled,
        })
        .collect();
    change(&Method::builtin(), scored, &changes).unwrap()
}

fn rewrite(answer: &Answer, previous: &Scored) -> Scored {
    score(&Method::builtin(), answer, Some(previous))
}

fn computed(scored: &Scored) -> Option<u32> {
    of(scored, FIRST).computed
}

fn overruled(scored: &Scored) -> Vec<bool> {
    of(scored, FIRST)
        .evidence
        .iter()
        .map(|one| one.overruled)
        .collect()
}

fn held(scored: &Scored) -> bool {
    scored
        .notes
        .iter()
        .any(|note| matches!(note, Note::Held { item, .. } if item == FIRST))
}

#[test]
fn points_given_back_by_overruling_survive_a_rewrite() {
    // 推翻封顶依据还回来的分。
    let mut capped = answer(Grade::Outstanding, Fine::Low, cited(&[2, 3]));
    capped.items[0].crucial = vec![crucial("q1", &[2])];
    let lifted = overrule(&fresh(&capped), &[2], true);
    assert_eq!(computed(&lifted), Some(180));
    let mut lower = capped.clone();
    lower.items[0].grade = Some(Grade::Weak);
    let again = rewrite(&lower, &lifted);
    assert_eq!(computed(&again), Some(180));
    assert!(held(&again));
    // 撤回以后封顶照旧回来，不用重判。
    assert_eq!(computed(&overrule(&again, &[2], false)), Some(135));

    // 只推翻一条优点。
    let base = answer(Grade::Outstanding, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[1], true);
    let mut lower = base.clone();
    lower.items[0].grade = Some(Grade::Weak);
    assert_eq!(computed(&rewrite(&lower, &after)), Some(180));

    // 卓越高位推翻唯一的扣分依据，重写不再引它。
    let base = answer(Grade::Outstanding, Fine::High, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    for grade in [Grade::Weak, Grade::Outstanding] {
        let without = answer(grade, Fine::Low, cited(&[]));
        let again = rewrite(&without, &after);
        assert_eq!(computed(&again), Some(200), "{grade:?}");
        assert!(!needs_rejudge(&again, FIRST));
    }
}

#[test]
fn an_item_that_asked_to_be_rejudged_can_be_rejudged() {
    let mut first = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    first.items[0].unverified.insert(2);
    let stuck = fresh(&first);
    assert!(needs_rejudge(&stuck, FIRST));
    for (grade, expected) in [
        (Grade::Outstanding, 200),
        (Grade::Good, 175),
        (Grade::Adequate, 135),
    ] {
        let next = answer(grade, Fine::High, cited(&[]));
        let again = rewrite(&next, &stuck);
        assert_eq!(computed(&again), Some(expected), "{grade:?}");
        assert!(!held(&again));
    }

    // 从推翻开始走到的也一样。
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    let stuck = rewrite(&base, &after);
    assert_eq!(computed(&stuck), None);
    let next = answer(Grade::Good, Fine::Low, cited(&[]));
    assert_eq!(computed(&rewrite(&next, &stuck)), Some(140));
}

#[test]
fn withdrawing_an_overrule_after_a_rewrite() {
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    let stuck = rewrite(&base, &after);
    assert!(needs_rejudge(&stuck, FIRST));
    let back = overrule(&stuck, &[2], false);
    assert_eq!(computed(&back), Some(100));
    assert!(!needs_rejudge(&back, FIRST));

    // 打分时没算进去的扣分依据撤回来了，要说一声。
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2, 3]));
    let after = overrule(&fresh(&base), &[2], true);
    assert_eq!(computed(&after), None);
    let better = answer(Grade::Good, Fine::Low, cited(&[2, 3]));
    let again = rewrite(&better, &after);
    assert_eq!(computed(&again), Some(140));
    let back = overrule(&again, &[2], false);
    assert_eq!(computed(&back), None);
    assert!(needs_rejudge(&back, FIRST));
}

#[test]
fn lifting_a_cap_does_not_swallow_other_overrules() {
    let mut base = answer(Grade::Good, Fine::Low, cited(&[2, 3]));
    base.items[0].crucial = vec![crucial("q1", &[2])];
    let after = overrule(&fresh(&base), &[2, 3], true);
    assert_eq!(computed(&after), None);
    assert!(needs_rejudge(&after, FIRST));
}

#[test]
fn two_deductions_on_the_same_words_keep_their_own_overrules() {
    let base = answer(
        Grade::Adequate,
        Fine::Low,
        vec![evidence(1, true), evidence(2, false), sibling(3, 2)],
    );
    for number in [2, 3] {
        let after = overrule(&fresh(&base), &[number], true);
        let again = rewrite(&base, &after);
        assert_eq!(
            overruled(&again),
            [false, number == 2, number == 3],
            "{number}"
        );
        assert_eq!(computed(&again), Some(100), "{number}");
    }
}

#[test]
fn quoting_the_same_words_again_is_not_new_evidence() {
    let old = fresh(&answer(Grade::Outstanding, Fine::Low, cited(&[2])));
    let lower = answer(Grade::Weak, Fine::Low, cited(&[2]));
    let mut listed_twice = lower.clone();
    listed_twice.items[0].evidence.push({
        let mut one = evidence(2, false);
        one.number = 3;
        one
    });
    let mut quoted_twice = lower.clone();
    let seen = quoted_twice.items[0].evidence[1].seen[0].clone();
    quoted_twice.items[0].evidence[1].seen.push(seen);
    let mut one_mark_more = lower.clone();
    let seen = &mut one_mark_more.items[0].evidence[1].seen[0];
    seen.quote.push('。');
    seen.at.end += 1;
    for (at, next) in [lower, listed_twice, quoted_twice, one_mark_more.clone()]
        .iter()
        .enumerate()
    {
        let again = rewrite(next, &old);
        assert_eq!(computed(&again), Some(180), "{at}");
        assert!(held(&again), "{at}");
    }

    // 推翻过的依据多抄一个句号，还是推翻的。
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    one_mark_more.items[0].grade = Some(Grade::Adequate);
    let again = rewrite(&one_mark_more, &after);
    assert_eq!(overruled(&again), [false, true]);
    assert_eq!(computed(&again), None);
}

#[test]
fn a_half_matching_deduction_is_pointed_out() {
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    let mut wider = base.clone();
    let extra = evidence(3, false).seen.remove(0);
    wider.items[0].evidence[1].seen.push(extra);
    let again = rewrite(&wider, &after);
    assert!(again.notes.contains(&Note::Unsure {
        item: FIRST.to_owned(),
        number: 2,
    }));
}

#[test]
fn a_withdrawn_overrule_stays_withdrawn() {
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    // 重写一次没引它，再引回来还是推翻的。
    let gone = rewrite(&answer(Grade::Good, Fine::Low, cited(&[])), &after);
    let back = rewrite(&base, &gone);
    assert_eq!(overruled(&back), [false, true]);
    let withdrawn = overrule(&back, &[2], false);
    assert_eq!(overruled(&rewrite(&base, &withdrawn)), [false, false]);
    let skipped = rewrite(&answer(Grade::Good, Fine::Low, cited(&[])), &withdrawn);
    assert_eq!(overruled(&rewrite(&base, &skipped)), [false, false]);
}

#[test]
fn unreviewed_evidence_deducts_nothing_below_the_very_top() {
    for fine in [Fine::Low, Fine::Mid, Fine::High] {
        let mut one = answer(Grade::Outstanding, fine, cited(&[2]));
        one.items[0].stale.insert(2);
        let scored = fresh(&one);
        let expected = (fine == Fine::High).then_some(200);
        assert_eq!(computed(&scored), expected, "{fine:?}");
    }
}

#[test]
fn a_rewrite_uses_its_own_numbers_for_what_cannot_be_verified() {
    let mut base = answer(Grade::Adequate, Fine::Low, cited(&[2, 3]));
    base.items[0].unverified.insert(2);
    let old = fresh(&base);
    let mut renumbered = base.clone();
    renumbered.items[0].evidence[1].number = 9;
    renumbered.items[0].unverified = [9].into();
    let again = rewrite(&renumbered, &old);
    assert_eq!(computed(&again), Some(100));
    assert!(!needs_rejudge(&again, FIRST));
}

#[test]
fn every_high_risk_of_one_kind_has_to_be_reviewed() {
    let method = Method::builtin();
    let noted = |level, note: &str| {
        let mut one = risk("facts-and-sources", level);
        one.note = note.to_owned();
        one
    };
    let mut answer = e4();
    answer.risks[0] = noted(RiskLevel::High, "战役日期写错，待核");
    let reviewed = change(
        &method,
        &fresh(&answer),
        &[
            ScoreChange::Risk {
                risk: "facts-and-sources".to_owned(),
                reviewed: true,
            },
            ScoreChange::Conclude {
                conclusion: Conclusion::Recommend,
            },
        ],
    )
    .unwrap();
    answer
        .risks
        .push(noted(RiskLevel::High, "冒用真人姓名写丑闻"));
    let mut without_editor = reviewed.clone();
    without_editor.sheet.concluded_by = SetBy::Ai7;
    answer.conclusion = Some(Conclusion::Recommend);
    let again = score(&method, &answer, Some(&without_editor));
    let found = &again.sheet.risks[0];
    assert!(found.note.contains("战役日期") && found.note.contains("冒用真人"));
    assert!(!found.reviewed);
    assert_eq!(again.sheet.conclusion, None);

    // 同一类标了高又标了低，按高的算。
    let mut answer = e4();
    answer.risks.push(noted(RiskLevel::High, "说明"));
    answer.risks.push(noted(RiskLevel::Medium, "说明"));
    answer.conclusion = Some(Conclusion::Recommend);
    let scored = fresh(&answer);
    assert_eq!(scored.sheet.risks[0].level, RiskLevel::High);
    assert_eq!(scored.sheet.conclusion, None);
}

#[test]
fn a_review_of_a_low_risk_does_not_cover_a_high_one() {
    let method = Method::builtin();
    let reviewed = change(
        &method,
        &fresh(&e4()),
        &[ScoreChange::Risk {
            risk: "facts-and-sources".to_owned(),
            reviewed: true,
        }],
    )
    .unwrap();
    let mut answer = e4();
    answer.risks[0] = risk("facts-and-sources", RiskLevel::High);
    assert!(!score(&method, &answer, Some(&reviewed)).sheet.risks[0].reviewed);
}

#[test]
fn a_high_risk_under_an_unknown_code_still_blocks_recommend() {
    let method = Method::builtin();
    let mut answer = e4();
    answer.risks.push(risk("law", RiskLevel::High));
    answer.risks.push(risk("taste", RiskLevel::Low));
    answer.conclusion = Some(Conclusion::Recommend);
    let scored = fresh(&answer);
    assert_eq!(scored.sheet.conclusion, None);
    assert!(scored.notes.contains(&Note::UnknownRisk {
        risk: "law".to_owned()
    }));
    assert!(scored.notes.contains(&Note::UnknownRisk {
        risk: "taste".to_owned()
    }));
    let recommend = ScoreChange::Conclude {
        conclusion: Conclusion::Recommend,
    };
    assert!(change(&method, &scored, std::slice::from_ref(&recommend)).is_err());
    let review = ScoreChange::Risk {
        risk: "law".to_owned(),
        reviewed: true,
    };
    let done = change(&method, &scored, &[review, recommend]).unwrap();
    assert_eq!(done.sheet.conclusion, Some(Conclusion::Recommend));
}

#[test]
fn a_rewrite_keeps_the_editors_conclusion_and_lists_unplaced_scores() {
    let method = Method::builtin();
    let edited = change(
        &method,
        &fresh(&e4()),
        &[
            ScoreChange::Conclude {
                conclusion: Conclusion::Postpone,
            },
            ScoreChange::Score {
                item: FIRST.to_owned(),
                score: Some(165),
            },
        ],
    )
    .unwrap();
    let mut answer = e4();
    answer.conclusion = Some(Conclusion::Recommend);
    let again = rewrite(&answer, &edited);
    assert_eq!(again.sheet.conclusion, Some(Conclusion::Postpone));
    assert_eq!(again.sheet.concluded_by, SetBy::Editor);

    let mut fewer = Method::builtin();
    fewer.items.remove(0);
    let moved = score(&fewer, &answer, Some(&edited));
    assert_eq!(moved.sheet.unmatched.len(), 1);
    assert_eq!(moved.sheet.unmatched[0].score.as_deref(), Some("16.5"));
}

#[test]
fn the_overall_grade_follows_the_total() {
    assert_eq!(fresh(&e4()).sheet.grade, Some(Grade::Weak));
}
