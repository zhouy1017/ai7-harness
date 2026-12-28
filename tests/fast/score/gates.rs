//! 两道闸、推翻依据、沿用旧稿的依据。

use ai7_documents::calc::{Fine, Method, Note, Scored, change, score};
use ai7_protocol::ops::documents::{Grade, ScoreChange};

use super::{KEYS, crucial, e4, evidence, fresh, item, needs_rejudge, of};

const FIRST: &str = KEYS[0];

fn overrule(number: u32, overruled: bool) -> ScoreChange {
    ScoreChange::Evidence {
        item: FIRST.to_owned(),
        number,
        overruled,
    }
}

fn apply(scored: &Scored, changes: &[ScoreChange]) -> Scored {
    change(&Method::builtin(), scored, changes).unwrap()
}

#[test]
fn a_crucial_no_caps_the_item_one_at_adequate_two_at_weak() {
    let mut answer = e4();
    answer.items[0].crucial = vec![crucial("q1", &[2])];
    let one = fresh(&answer);
    assert_eq!(of(&one, FIRST).grade, Some(Grade::Adequate));
    assert_eq!(of(&one, FIRST).computed, Some(135));

    // 同一道题说两遍还是一道。
    answer.items[0].crucial = vec![crucial("q1", &[2]), crucial("q1", &[2])];
    assert_eq!(of(&fresh(&answer), FIRST).computed, Some(135));

    answer.items[0].crucial = vec![crucial("q1", &[2]), crucial("q2", &[1])];
    let two = fresh(&answer);
    assert_eq!(of(&two, FIRST).grade, Some(Grade::Weak));
    assert_eq!(of(&two, FIRST).computed, Some(95));
    assert!(
        two.notes
            .iter()
            .any(|note| matches!(note, Note::Capped { .. }))
    );
}

#[test]
fn only_a_whole_book_no_with_standing_evidence_caps() {
    let mut answer = e4();
    let mut local = crucial("q1", &[2]);
    local.whole_book = false;
    answer.items[0].crucial = vec![local, crucial("q2", &[]), crucial("q3", &[7])];
    assert_eq!(of(&fresh(&answer), FIRST).computed, Some(180));

    // 已经低于封顶的不受影响，也不被抬上去。
    answer.items[3].crucial = vec![crucial("q1", &[2])];
    assert_eq!(of(&fresh(&answer), KEYS[3]).computed, Some(60));

    // 偏移也顶不过封顶。
    answer.items[0].crucial = vec![crucial("q1", &[2])];
    let mut method = Method::builtin();
    method.items[0].offset = 40;
    assert_eq!(
        of(&score(&method, &answer, None), FIRST).computed,
        Some(135)
    );
}

#[test]
fn unchanged_evidence_keeps_the_old_grade_and_says_so() {
    let method = Method::builtin();
    let old = fresh(&e4());
    let mut answer = e4();
    answer.items[0] = item(FIRST, Grade::Weak, Fine::High);
    // 换了编号、换了说法，原话一样，就是没变。
    answer.items[0].evidence.reverse();
    answer.items[0].evidence[0].number = 8;
    answer.items[0].evidence[0].says = "换个说法".to_owned();
    let new = score(&method, &answer, Some(&old));
    assert_eq!(of(&new, FIRST).grade, Some(Grade::Outstanding));
    assert_eq!(of(&new, FIRST).computed, Some(180));
    assert!(new.notes.contains(&Note::Held {
        item: FIRST.to_owned(),
        offered: Grade::Weak,
    }));

    // 多一条依据就可以换档。
    answer.items[0].evidence.push(evidence(3, false));
    let moved = score(&method, &answer, Some(&old));
    assert_eq!(of(&moved, FIRST).grade, Some(Grade::Weak));
    assert_eq!(of(&moved, FIRST).computed, Some(95));
}

#[test]
fn unchanged_evidence_cannot_change_grade_through_crucial_answers_either() {
    let method = Method::builtin();
    let mut answer = e4();
    answer.items[0].crucial = vec![crucial("q1", &[2])];
    let capped = fresh(&answer);
    answer.items[0].crucial.clear();
    let again = score(&method, &answer, Some(&capped));
    assert_eq!(of(&again, FIRST).computed, Some(135));

    let mut answer = e4();
    let open = fresh(&answer);
    answer.items[0].crucial = vec![crucial("q1", &[2])];
    assert_eq!(
        of(&score(&method, &answer, Some(&open)), FIRST).computed,
        Some(180)
    );
}

#[test]
fn overruling_a_deduction_never_guesses_a_higher_score() {
    let mut answer = e4();
    answer.items[0] = item(FIRST, Grade::Adequate, Fine::Low);
    answer.items[0].evidence.push(evidence(3, false));
    let old = fresh(&answer);
    let after = apply(&old, &[overrule(2, true)]);
    assert_eq!(of(&after, FIRST).computed, None);
    assert_eq!(of(&after, FIRST).grade, None);
    assert_eq!(after.sheet.total, None);
    assert!(needs_rejudge(&after, FIRST));
    let missing = after.notes.iter().find_map(|note| match note {
        Note::NeedsRejudge { missing, .. } => Some(missing.clone()),
        _ => None,
    });
    assert!(missing.unwrap().contains("第 2 条"));

    // 撤回推翻，原来的分回来。
    let back = apply(&after, &[overrule(2, false)]);
    assert_eq!(of(&back, FIRST).computed, Some(100));
    assert!(!needs_rejudge(&back, FIRST));

    // 编辑自己定分，这一项就齐了。
    let own = apply(
        &after,
        &[ScoreChange::Score {
            item: FIRST.to_owned(),
            score: Some(150),
        }],
    );
    assert_eq!(own.sheet.total, Some(450));
}

#[test]
fn overruling_the_evidence_of_a_cap_gives_back_the_models_own_grade() {
    let mut answer = e4();
    answer.items[0].evidence.push(evidence(3, false));
    answer.items[0].crucial = vec![crucial("q1", &[2])];
    let capped = fresh(&answer);
    assert_eq!(of(&capped, FIRST).computed, Some(135));
    let lifted = apply(&capped, &[overrule(2, true)]);
    assert_eq!(of(&lifted, FIRST).grade, Some(Grade::Outstanding));
    assert_eq!(of(&lifted, FIRST).computed, Some(180));

    // 推翻一条和封顶无关的，封顶还在，分就是定得出的。
    let still = apply(&capped, &[overrule(3, true)]);
    assert_eq!(of(&still, FIRST).computed, Some(135));
}

#[test]
fn overruling_at_the_top_or_a_strength_changes_nothing() {
    let mut answer = e4();
    answer.items[0] = item(FIRST, Grade::Outstanding, Fine::High);
    let top = apply(&fresh(&answer), &[overrule(2, true)]);
    assert_eq!(of(&top, FIRST).computed, Some(200));

    let strength = apply(&fresh(&e4()), &[overrule(1, true)]);
    assert_eq!(of(&strength, FIRST).computed, Some(180));
}

#[test]
fn an_overruled_deduction_stays_overruled_in_later_judgements() {
    let method = Method::builtin();
    let mut answer = e4();
    answer.items[0] = item(FIRST, Grade::Adequate, Fine::Low);
    let after = apply(&fresh(&answer), &[overrule(2, true)]);

    // 重判没再提它：照新的给。
    let mut without = answer.clone();
    without.items[0] = item(FIRST, Grade::Good, Fine::Low);
    without.items[0].evidence.truncate(1);
    let gone = score(&method, &without, Some(&after));
    assert_eq!(of(&gone, FIRST).computed, Some(140));

    // 过了一次又被翻出来，还是推翻的。站得住的依据没变，照上一次的档。
    let again = score(&method, &answer, Some(&gone));
    assert!(of(&again, FIRST).evidence[1].overruled);
    assert_eq!(of(&again, FIRST).computed, Some(140));

    // 直接重判还是引它：只靠推翻过的依据扣分，不算数。
    let direct = score(&method, &answer, Some(&after));
    assert_eq!(of(&direct, FIRST).computed, None);
    assert!(needs_rejudge(&direct, FIRST));
}

#[test]
fn deductions_resting_only_on_unreviewed_or_unverified_evidence_do_not_count() {
    for unverified in [false, true] {
        let mut answer = e4();
        answer.items[0] = item(FIRST, Grade::Adequate, Fine::Low);
        let set = if unverified {
            &mut answer.items[0].unverified
        } else {
            &mut answer.items[0].stale
        };
        set.insert(2);
        let scored = fresh(&answer);
        assert_eq!(of(&scored, FIRST).computed, None);
        assert!(needs_rejudge(&scored, FIRST));

        // 还有一条站得住的扣分，就照给。
        answer.items[0].evidence.push(evidence(3, false));
        assert_eq!(of(&fresh(&answer), FIRST).computed, Some(100));
    }

    // 沿用旧稿的要害问题不封顶。
    let mut answer = e4();
    answer.items[0].evidence.push(evidence(3, false));
    answer.items[0].stale.insert(2);
    answer.items[0].crucial = vec![crucial("q1", &[2])];
    assert_eq!(of(&fresh(&answer), FIRST).computed, Some(180));
}

#[test]
fn the_editors_score_survives_and_the_difference_is_noted() {
    let method = Method::builtin();
    let edited = apply(
        &fresh(&e4()),
        &[ScoreChange::Score {
            item: FIRST.to_owned(),
            score: Some(120),
        }],
    );
    let new = score(&method, &e4(), Some(&edited));
    assert_eq!(of(&new, FIRST).edited, Some(120));
    assert!(new.notes.contains(&Note::EditorKept {
        item: FIRST.to_owned(),
    }));
}

#[test]
fn the_same_input_gives_the_same_output() {
    let mut answer = e4();
    let first = fresh(&answer);
    answer.items.reverse();
    answer.risks.reverse();
    assert_eq!(fresh(&answer), first);
}
