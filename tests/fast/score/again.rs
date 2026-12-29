//! 推翻、撤回和重写来回几次以后，分和依据还对不对。

use ai7_documents::calc::{Answer, Fine, Method, Note, Scored, change, score};
use ai7_protocol::{
    ops::documents::{Conclusion, Grade, RiskLevel, ScoreChange, ScoreEvidence, UnmatchedScore},
    work::standard::SetBy,
};

use super::{KEYS, crucial, e4, evidence, fresh, item, needs_rejudge, of, risk, said};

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
    assert!(unsure(&again, 2));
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

fn unsure(scored: &Scored, number: u32) -> bool {
    scored.notes.iter().any(|note| {
        matches!(note, Note::Unsure { item, number: at, .. } if item == FIRST && *at == number)
    })
}

/// 一条好的 1 号加这一条扣分的。
fn with(grade: Grade, fine: Fine, deduction: ScoreEvidence) -> Answer {
    answer(grade, fine, vec![evidence(1, true), deduction])
}

#[test]
fn full_marks_do_not_swallow_a_deduction_that_comes_back() {
    let weak = answer(Grade::Weak, Fine::Low, cited(&[2]));
    let stuck = overrule(&fresh(&weak), &[2], true);
    assert!(needs_rejudge(&stuck, FIRST));
    let top = answer(Grade::Outstanding, Fine::High, cited(&[2]));
    let without = answer(Grade::Outstanding, Fine::High, cited(&[]));
    // 直接重写成满分；中间一次没引、下一次又引回来，也一样。
    let direct = rewrite(&top, &stuck);
    let around = rewrite(&top, &rewrite(&without, &stuck));
    for full in [direct, around] {
        assert_eq!(computed(&full), Some(200));
        let back = overrule(&full, &[2], false);
        assert_eq!(computed(&back), None);
        assert!(needs_rejudge(&back, FIRST));
        // 之后照现有依据重判，按新给的算。
        assert_eq!(computed(&rewrite(&weak, &back)), Some(60));
    }
}

#[test]
fn unchanged_evidence_never_turns_full_marks_into_nothing() {
    let mut first = answer(Grade::Outstanding, Fine::High, cited(&[2]));
    first.items[0].stale.insert(2);
    let old = fresh(&first);
    assert_eq!(computed(&old), Some(200));
    for (grade, fine) in [(Grade::Outstanding, Fine::Low), (Grade::Weak, Fine::Low)] {
        let mut next = first.clone();
        next.items[0].grade = Some(grade);
        next.items[0].fine = fine;
        let again = rewrite(&next, &old);
        assert_eq!(computed(&again), Some(200), "{grade:?}");
        assert!(!needs_rejudge(&again, FIRST));
    }
}

#[test]
fn an_overruled_deduction_without_a_quote_is_not_quietly_charged_again() {
    let base = with(
        Grade::Adequate,
        Fine::Low,
        said(2, "全书没交代凶器去向", &[]),
    );
    let after = overrule(&fresh(&base), &[2], true);
    for says in ["全书没交代凶器去向。", "全书没交代，凶器去向 "] {
        let again = rewrite(
            &with(Grade::Adequate, Fine::Low, said(2, says, &[])),
            &after,
        );
        assert_eq!(overruled(&again), [false, true], "{says}");
        assert_eq!(computed(&again), None, "{says}");
    }
    // 换了说法认不出，请编辑看一眼。
    let reworded = said(2, "凶器去向，全书没有交代。", &[]);
    let again = rewrite(&with(Grade::Adequate, Fine::Low, reworded), &after);
    assert!(unsure(&again, 2));
    // 这次带上了原话，说法不同，也要看一眼。
    let quoted = said(2, "凶器没有下落", &[(2, 0, "他把刀扔了")]);
    let again = rewrite(&with(Grade::Adequate, Fine::Low, quoted), &after);
    assert!(unsure(&again, 2));

    let base = with(
        Grade::Adequate,
        Fine::Low,
        said(2, "凶器没有下落", &[(2, 0, "他把刀扔了")]),
    );
    let after = overrule(&fresh(&base), &[2], true);
    for quotes in [&[][..], &[(5, 0, "天亮了")][..]] {
        let next = with(
            Grade::Adequate,
            Fine::Low,
            said(2, "凶器没有下落。", quotes),
        );
        let again = rewrite(&next, &after);
        assert!(unsure(&again, 2), "{quotes:?}");
    }
}

#[test]
fn a_rewritten_sentence_at_the_same_place_is_not_the_same_evidence() {
    let old = said(2, "年龄写错", &[(2, 0, "他今年三十岁了")]);
    let new = said(2, "把两个人的名字弄混", &[(2, 0, "张三其实就是李四")]);
    // 推翻不带到改稿后的新问题上。
    let after = overrule(
        &fresh(&with(Grade::Adequate, Fine::Low, old.clone())),
        &[2],
        true,
    );
    let again = rewrite(&with(Grade::Adequate, Fine::Low, new.clone()), &after);
    assert_eq!(overruled(&again), [false, false]);
    assert_eq!(computed(&again), Some(100));
    // 依据变了，分可以动。
    let first = fresh(&with(Grade::Outstanding, Fine::Low, old));
    let moved = rewrite(&with(Grade::Weak, Fine::Low, new), &first);
    assert_eq!(computed(&moved), Some(60));
    assert!(!held(&moved));
}

#[test]
fn an_overrule_matched_only_by_overlap_is_pointed_out() {
    let whole = said(2, "这一段太长", &[(2, 0, "他走了很久。他才三岁。")]);
    let after = overrule(&fresh(&with(Grade::Adequate, Fine::Low, whole)), &[2], true);
    let part = said(2, "年龄前后矛盾", &[(2, 6, "他才三岁。")]);
    let again = rewrite(&with(Grade::Adequate, Fine::Low, part), &after);
    assert_eq!(overruled(&again), [false, true]);
    assert!(unsure(&again, 2));
    // 部分重叠、重叠那一截一样的也认。
    let shifted = said(2, "这一段太长", &[(2, 6, "他才三岁。后来呢")]);
    let again = rewrite(&with(Grade::Adequate, Fine::Low, shifted), &after);
    assert_eq!(overruled(&again), [false, true]);
}

#[test]
fn unchanged_evidence_notes_a_crucial_answer_it_does_not_follow() {
    let open = answer(Grade::Outstanding, Fine::Low, cited(&[2]));
    let mut closed = open.clone();
    closed.items[0].crucial = vec![crucial("q1", &[2])];
    let again = rewrite(&closed, &fresh(&open));
    assert_eq!(computed(&again), Some(180));
    assert!(held(&again));
    let again = rewrite(&open, &fresh(&closed));
    assert_eq!(computed(&again), Some(135));
    assert!(held(&again));
    assert!(!held(&rewrite(&closed, &fresh(&closed))));
}

#[test]
fn a_report_of_another_method_or_format_is_not_leaned_on() {
    let method = Method::builtin();
    let first = answer(Grade::Outstanding, Fine::Low, cited(&[2]));
    let lower = answer(Grade::Weak, Fine::Low, cited(&[2]));
    for format in [false, true] {
        let mut old = fresh(&first);
        if format {
            old.sheet.format = 2;
        } else {
            old.sheet.method = "本社方案".to_owned();
        }
        old.sheet.items[0].computed = Some(177);
        // 旧格式的分一个也不按现在的刻度重算。
        let kept = change(&method, &old, &[]).unwrap();
        assert_eq!(computed(&kept), Some(177), "{format}");
        // 换了方案就不照旧档。
        assert_eq!(computed(&rewrite(&lower, &old)), Some(60), "{format}");
    }
}

#[test]
fn an_unusable_entry_in_the_old_version_does_not_free_the_grade() {
    let mut first = answer(Grade::Outstanding, Fine::Low, cited(&[2, 3]));
    first.items[0].unverified.insert(3);
    let old = fresh(&first);
    let mut lower = first.clone();
    lower.items[0].grade = Some(Grade::Weak);
    let again = rewrite(&lower, &old);
    assert_eq!(computed(&again), Some(180));
    assert!(held(&again));
}

#[test]
fn a_deduction_dropped_and_quoted_again_still_needs_rejudging_when_restored() {
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    let gone = rewrite(&answer(Grade::Good, Fine::Low, cited(&[])), &after);
    let back = rewrite(&base, &gone);
    assert_eq!(computed(&back), Some(140));
    let restored = overrule(&back, &[2], false);
    assert_eq!(computed(&restored), None);
    assert!(needs_rejudge(&restored, FIRST));
}

#[test]
fn an_overruled_deduction_listed_twice_is_overruled_both_times() {
    let base = answer(Grade::Adequate, Fine::Low, cited(&[2]));
    let after = overrule(&fresh(&base), &[2], true);
    let mut twice = base.clone();
    let mut copy = evidence(2, false);
    copy.number = 3;
    twice.items[0].evidence.push(copy);
    let again = rewrite(&twice, &after);
    assert_eq!(overruled(&again), [false, true, true]);
    assert_eq!(computed(&again), None);
}

#[test]
fn nothing_left_standing_gives_no_score_even_at_the_top() {
    let only = answer(Grade::Outstanding, Fine::High, vec![evidence(2, false)]);
    let after = overrule(&fresh(&only), &[2], true);
    assert_eq!(computed(&after), None);
}

#[test]
fn one_overrule_covers_one_of_two_deductions_on_the_same_words() {
    let base = answer(
        Grade::Adequate,
        Fine::Low,
        vec![evidence(1, true), evidence(2, false), sibling(3, 2)],
    );
    let after = overrule(&fresh(&base), &[2], true);
    let mut reworded = base.clone();
    reworded.items[0].evidence[1].says = "甲说法".to_owned();
    reworded.items[0].evidence[2].says = "乙说法".to_owned();
    let again = rewrite(&reworded, &after);
    assert_eq!(overruled(&again).iter().filter(|one| **one).count(), 1);
    assert!(unsure(&again, 2) || unsure(&again, 3));
}

#[test]
fn an_item_answered_twice_counts_as_not_answered() {
    let mut answer = e4();
    answer.items.push(item(FIRST, Grade::Weak, Fine::Low));
    let scored = fresh(&answer);
    assert_eq!(computed(&scored), None);
    assert!(scored.notes.contains(&Note::MissingGrade {
        item: FIRST.to_owned()
    }));
}

#[test]
fn a_new_deduction_next_to_the_overruled_one_is_another_deduction() {
    let long = || said(2, "这一段太长", &[(2, 0, "他走了很久。他才三岁。")]);
    let rest = || said(3, "结尾仓促", &[]);
    let base = answer(
        Grade::Adequate,
        Fine::Low,
        vec![evidence(1, true), long(), rest()],
    );
    let after = overrule(&fresh(&base), &[2], true);
    let good = answer(Grade::Good, Fine::Low, base.items[0].evidence.clone());
    let rejudged = rewrite(&good, &after);
    assert_eq!(computed(&rejudged), Some(140));
    let added = said(4, "年龄前后矛盾", &[(2, 6, "他才三岁。")]);
    let more = answer(
        Grade::Weak,
        Fine::Low,
        vec![evidence(1, true), long(), rest(), added],
    );
    let again = rewrite(&more, &rejudged);
    assert_eq!(overruled(&again), [false, true, false, false]);
    assert_eq!(computed(&again), Some(60));
    assert!(unsure(&again, 4));

    // 引同一句、说另一件事的也一样。
    let age = said(2, "年龄矛盾", &[(2, 0, "张三今年三岁。")]);
    let base = with(Grade::Adequate, Fine::Low, age.clone());
    let after = overrule(&fresh(&base), &[2], true);
    let mut two = base.clone();
    two.items[0]
        .evidence
        .push(said(3, "人名写错", &[(2, 0, "张三今年三岁。")]));
    let again = rewrite(&two, &after);
    assert_eq!(overruled(&again), [false, true, false]);
    assert_eq!(computed(&again), Some(100));
    assert!(unsure(&again, 3));
}

/// 引同一句的两条扣分依据。
fn crossing(second: &str, third: &str, swapped: bool) -> Vec<ScoreEvidence> {
    let one = |number, says| said(number, says, &[(2, 0, "他三岁那年独自渡河。")]);
    let mut pair = vec![one(2, second), one(3, third)];
    if swapped {
        pair.reverse();
    }
    pair.insert(0, evidence(1, true));
    pair
}

const RIVER: &str = "这么小的孩子独自渡河说不通";
const YEAR: &str = "年份和前一章对不上";

#[test]
fn rewording_two_deductions_on_the_same_words_moves_no_points() {
    for (grade, capped_at, lifted_at) in [(Grade::Good, 135, 155), (Grade::Outstanding, 135, 180)] {
        let fine = if grade == Grade::Good {
            Fine::Mid
        } else {
            Fine::Low
        };
        let mut base = answer(grade, fine, crossing(RIVER, YEAR, false));
        base.items[0].crucial = vec![crucial("q1", &[2])];
        let first = fresh(&base);
        assert_eq!(computed(&first), Some(capped_at));
        let after = overrule(&first, &[2], true);
        assert_eq!(computed(&after), Some(lifted_at));

        // 一字不差重写，没有什么要记“沿用”的。
        let same = rewrite(&base, &after);
        assert_eq!(computed(&same), Some(lifted_at));
        assert!(!held(&same));

        for swapped in [false, true] {
            let mut reworded = base.clone();
            reworded.items[0].evidence = crossing(
                "三岁的孩子一个人过河，不可信",
                "和上文写的年份矛盾",
                swapped,
            );
            let again = rewrite(&reworded, &after);
            assert_eq!(computed(&again), Some(lifted_at), "{grade:?} {swapped}");
            assert_eq!(overruled(&again).iter().filter(|one| **one).count(), 1);
            let twice = rewrite(&reworded, &again);
            assert_eq!(computed(&twice), Some(lifted_at), "{grade:?} {swapped}");
        }

        // 推翻的那一条这次不列了，留下的那条不替它封顶。
        let mut alone = base.clone();
        alone.items[0].evidence.remove(1);
        let again = rewrite(&alone, &after);
        assert_eq!(computed(&again), Some(lifted_at), "{grade:?}");
        assert!(!held(&again));
    }
}

#[test]
fn rewording_after_a_rejudge_keeps_the_points() {
    let base = answer(Grade::Adequate, Fine::Low, crossing(RIVER, YEAR, false));
    let after = overrule(&fresh(&base), &[2], true);
    let good = answer(Grade::Good, Fine::Low, crossing(RIVER, YEAR, false));
    let rejudged = rewrite(&good, &after);
    assert_eq!(computed(&rejudged), Some(140));
    for swapped in [false, true] {
        let lower = answer(
            Grade::Weak,
            Fine::Low,
            crossing(
                "三岁的孩子一个人过河，不可信",
                "和上文写的年份矛盾",
                swapped,
            ),
        );
        let again = rewrite(&lower, &rejudged);
        assert_eq!(computed(&again), Some(140), "{swapped}");
        assert!(!needs_rejudge(&again, FIRST));
    }
}

#[test]
fn a_quote_that_grows_and_then_shrinks_moves_no_points() {
    let quoting = |start, quote| {
        with(
            Grade::Good,
            Fine::Mid,
            said(2, "这一段太长", &[(2, start, quote)]),
        )
    };
    let mut scored = fresh(&quoting(0, "他走了很久。"));
    for next in [
        quoting(0, "他走了很久。他才三岁。"),
        quoting(6, "他才三岁。"),
    ] {
        scored = rewrite(&next, &scored);
        assert_eq!(computed(&scored), Some(155));
        assert!(!needs_rejudge(&scored, FIRST));
    }
}

#[test]
fn an_overruled_reason_that_returns_on_someone_elses_words_is_pointed_out() {
    let gone = |quotes: &[(u32, u32, &str)]| said(2, "全书没交代凶器去向", quotes);
    let rushed = said(3, "结尾仓促", &[(4, 0, "天亮了")]);
    let base = answer(
        Grade::Adequate,
        Fine::Low,
        vec![evidence(1, true), gone(&[]), rushed.clone()],
    );
    let after = overrule(&fresh(&base), &[2], true);
    let back = gone(&[(4, 0, "天亮了")]);
    for cited in [
        vec![evidence(1, true), back.clone(), rushed],
        vec![evidence(1, true), back],
    ] {
        let again = rewrite(&answer(Grade::Adequate, Fine::Low, cited), &after);
        assert!(!overruled(&again)[1]);
        assert!(unsure(&again, 2));
    }
}

#[test]
fn quoting_only_part_of_an_overruled_deduction_is_pointed_out() {
    let both = said(
        2,
        "两处对不上",
        &[(2, 0, "他才三岁。"), (3, 0, "他已成年。")],
    );
    let after = overrule(&fresh(&with(Grade::Adequate, Fine::Low, both)), &[2], true);
    let one = said(2, "年龄写错", &[(2, 0, "他才三岁。")]);
    let again = rewrite(&with(Grade::Adequate, Fine::Low, one), &after);
    assert_eq!(overruled(&again), [false, false]);
    assert!(unsure(&again, 2));
}

#[test]
fn a_third_listing_between_an_overruled_and_a_standing_twin_is_pointed_out() {
    let base = answer(
        Grade::Adequate,
        Fine::Low,
        vec![evidence(1, true), evidence(2, false), {
            let mut twin = evidence(2, false);
            twin.number = 3;
            twin
        }],
    );
    let after = overrule(&fresh(&base), &[2], true);
    let mut more = base.clone();
    let mut third = evidence(2, false);
    third.number = 4;
    more.items[0].evidence.push(third);
    let again = rewrite(&more, &after);
    assert_eq!(overruled(&again), [false, true, false, false]);
    assert!(unsure(&again, 4));
}

#[test]
fn the_editors_score_survives_a_change_of_format() {
    let method = Method::builtin();
    let edited = change(
        &method,
        &fresh(&e4()),
        &[ScoreChange::Score {
            item: FIRST.to_owned(),
            score: Some(165),
        }],
    )
    .unwrap();
    let mut newer = method.clone();
    newer.format += 1;
    let again = score(&newer, &e4(), Some(&edited));
    assert_eq!(of(&again, FIRST).edited, Some(165));
}

#[test]
fn an_unplaced_score_stays_listed_through_later_rewrites() {
    let mut old = fresh(&e4());
    old.sheet.unmatched = vec![UnmatchedScore {
        name: "旧版的一项".to_owned(),
        score: Some("8".to_owned()),
        comment: None,
    }];
    let again = rewrite(&e4(), &rewrite(&e4(), &old));
    assert_eq!(again.sheet.unmatched, old.sheet.unmatched);
}

#[test]
fn a_withdrawn_recommendation_leaves_the_conclusion_open_again() {
    let method = Method::builtin();
    let mut answer = e4();
    answer.risks[0] = risk("facts-and-sources", RiskLevel::High);
    let review = |reviewed| ScoreChange::Risk {
        risk: "facts-and-sources".to_owned(),
        reviewed,
    };
    let recommend = ScoreChange::Conclude {
        conclusion: Conclusion::Recommend,
    };
    let done = change(&method, &fresh(&answer), &[review(true), recommend]).unwrap();
    assert_eq!(done.sheet.concluded_by, SetBy::Editor);
    let withdrawn = change(&method, &done, &[review(false)]).unwrap();
    assert!(withdrawn.notes.contains(&Note::RecommendWithdrawn));
    // 编辑的结论已经撤了，下一次重写照模型的给。
    answer.conclusion = Some(Conclusion::Postpone);
    let again = rewrite(&answer, &withdrawn);
    assert_eq!(again.sheet.conclusion, Some(Conclusion::Postpone));
    assert_eq!(again.sheet.concluded_by, SetBy::Ai7);
}

#[test]
fn a_score_above_the_new_full_marks_waits_for_the_editor() {
    let set = |item: &str, score| ScoreChange::Score {
        item: item.to_owned(),
        score: Some(score),
    };
    let changes = [set(FIRST, 165), set(KEYS[1], 100)];
    let edited = change(&Method::builtin(), &fresh(&e4()), &changes).unwrap();
    let mut smaller = Method::builtin();
    smaller.format += 1;
    smaller.items[0].full = 100;
    smaller.items[1].full = 100;
    let first = score(&smaller, &e4(), Some(&edited));
    // 再重写一次，等着看的还是那一条。
    for again in [&first, &score(&smaller, &e4(), Some(&first))] {
        assert_eq!(of(again, FIRST).edited, None);
        assert_eq!(of(again, FIRST).computed, Some(90));
        let waiting = UnmatchedScore {
            name: "文学品质与作者声音".to_owned(),
            score: Some("16.5".to_owned()),
            comment: Some("评语".to_owned()),
        };
        assert_eq!(again.sheet.unmatched, [waiting]);
        // 正好是新满分的，放得下。
        assert_eq!(of(again, KEYS[1]).edited, Some(100));
        assert_eq!(again.sheet.total, Some(90 + 100 + 100 + 60));
    }
}

#[test]
fn a_missing_previous_high_risk_is_explained() {
    let mut with_risk = e4();
    with_risk.risks[0].level = RiskLevel::High;
    let old = fresh(&with_risk);
    let next = rewrite(&e4(), &old);
    assert!(next.notes.iter().any(|one| matches!(one,Note::PriorHighRisk{key,name} if key==&old.sheet.risks[0].key && name==&old.sheet.risks[0].name)));
}

#[test]
fn withdrawal_also_clears_the_same_unlisted_deduction() {
    let mut twins = cited(&[2]);
    let mut twin = twins[1].clone();
    twin.number = 3;
    twins.push(twin);
    let old = overrule(
        &fresh(&answer(Grade::Good, Fine::Mid, twins)),
        &[2, 3],
        true,
    );
    let single = answer(Grade::Good, Fine::Mid, cited(&[2]));
    let next = rewrite(&single, &old);
    let exact = ai7_documents::calc::Cited::of(&evidence(2, false));
    assert!(next.states[0].rejected.contains(&exact));
    let withdrawn = overrule(&next, &[2], false);
    assert!(!withdrawn.states[0].rejected.contains(&exact));
    let absent = rewrite(&answer(Grade::Good, Fine::Mid, cited(&[])), &withdrawn);
    assert!(!of(&rewrite(&single, &absent), FIRST).evidence[1].overruled);
}

#[test]
fn review_withdrawing_unlisted_recalculates_immediately() {
    let base = answer(Grade::Good, Fine::Mid, cited(&[2]));
    let mut old = fresh(&base);
    let denied = ai7_documents::calc::Cited::of(&old.sheet.items[0].evidence[1]);
    old.states[0].rejected.insert(denied.clone());
    old.sheet.items[0].evidence[1] = sibling(7, 2);
    let method = Method::builtin();
    let prior = change(&method, &old, &[]).unwrap();
    let next = ai7_documents::calc::withdraw_rejected(&method, &prior, FIRST, &denied).unwrap();
    let settled = change(&method, &next, &[]).unwrap();
    assert_ne!(prior.sheet.total, settled.sheet.total);
    assert_eq!(next.sheet.total, settled.sheet.total);
}

#[test]
fn review_reused_number_does_not_clear_an_older_notice() {
    let mut now = fresh(&answer(Grade::Good, Fine::Mid, cited(&[2])));
    let old = Note::Unsure {
        item: FIRST.into(),
        number: 2,
        current: ai7_documents::calc::Cited::of(&sibling(2, 2)),
        prior: vec![],
    };
    now.pending.push(old.clone());
    let changed = overrule(&now, &[2], true);
    assert_eq!(changed.pending, [old]);
}
