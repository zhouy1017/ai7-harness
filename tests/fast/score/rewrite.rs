//! 局部重写改哪几节；按改动更新时哪些旧结论没更新。

use std::collections::{BTreeMap, BTreeSet};

use ai7_documents::calc::{
    Method, Relies, Update, affected, change, changed, recomment, splice, updated,
};
use ai7_protocol::{
    ops::documents::{Block, DocumentBody, ScoreChange, Section},
    work::standard::SetBy,
};

use super::{KEYS, e4, fresh};

fn section(key: &str, text: &str, set_by: SetBy) -> Section {
    Section {
        key: key.to_owned(),
        title: None,
        set_by,
        blocks: vec![Block::Paragraph {
            text: text.to_owned(),
        }],
    }
}

fn body() -> DocumentBody {
    DocumentBody {
        sections: ["overall", "strengths", "problems", "advice", "verdict"]
            .iter()
            .map(|key| section(key, "旧的", SetBy::Ai7))
            .collect(),
    }
}

fn relies(items: &[&str], total: bool) -> Relies {
    Relies {
        items: items.iter().map(|one| (*one).to_owned()).collect(),
        total,
        ..Relies::default()
    }
}

#[test]
fn only_the_sections_that_rest_on_a_change_are_rewritten() {
    let before = fresh(&e4());
    let after = change(
        &Method::builtin(),
        &before,
        &[ScoreChange::Score {
            item: KEYS[1].to_owned(),
            score: Some(165),
        }],
    )
    .unwrap();
    let what = changed(&before.sheet, &after.sheet);
    assert_eq!(what.items, BTreeSet::from([KEYS[1].to_owned()]));
    assert!(what.total && !what.conclusion && what.risks.is_empty());

    let map = BTreeMap::from([
        ("overall".to_owned(), relies(&[], true)),
        ("strengths".to_owned(), relies(&[KEYS[0]], false)),
        ("problems".to_owned(), relies(&[KEYS[1]], false)),
        ("verdict".to_owned(), relies(&[], false)),
    ]);
    let mut old = body();
    old.sections[2].set_by = SetBy::Editor;
    let wanted = affected(&old, &map, &what);
    // 没写明依据什么的按受牵连算；编辑改定的不动。
    assert_eq!(
        wanted,
        BTreeSet::from(["overall".to_owned(), "advice".to_owned()])
    );
    assert!(affected(&old, &map, &changed(&before.sheet, &before.sheet)).is_empty());

    let reply = vec![
        section("overall", "新的", SetBy::Editor),
        section("strengths", "不该动", SetBy::Ai7),
        section("nowhere", "编的", SetBy::Ai7),
    ];
    let done = splice(&old, &wanted, &reply);
    assert_eq!(
        done.body.sections[0],
        section("overall", "新的", SetBy::Ai7)
    );
    for at in 1..5 {
        assert_eq!(
            serde_json::to_vec(&done.body.sections[at]).unwrap(),
            serde_json::to_vec(&old.sections[at]).unwrap()
        );
    }
    assert_eq!(done.rewritten, ["overall"]);
    assert_eq!(done.missing, ["advice"]);
    assert_eq!(done.ignored, ["nowhere", "strengths"]);

    // 一节答了两次，不知道算哪个，留旧的。
    let double = vec![
        section("overall", "甲", SetBy::Ai7),
        section("overall", "乙", SetBy::Ai7),
    ];
    let done = splice(&old, &wanted, &double);
    assert_eq!(done.body, old);
    assert_eq!(done.missing, ["advice", "overall"]);
}

#[test]
fn comments_are_replaced_only_for_changed_items() {
    let scored = fresh(&e4());
    let wanted = BTreeSet::from([KEYS[0].to_owned(), KEYS[1].to_owned()]);
    let reply = [
        (KEYS[0].to_owned(), "新评语".to_owned()),
        (KEYS[2].to_owned(), "不该动".to_owned()),
    ];
    let (sheet, missing) = recomment(&scored.sheet, &wanted, &reply);
    assert_eq!(sheet.items[0].comment, "新评语");
    assert_eq!(sheet.items[2].comment, "评语");
    assert_eq!(missing, [KEYS[1]]);
    assert_eq!(sheet.total, scored.sheet.total);
}

#[test]
fn an_unanswered_old_conclusion_is_not_kept() {
    let answers = [
        (1, Update::Keep),
        (2, Update::Revise),
        (3, Update::Withdraw),
        (4, Update::Insufficient),
        (6, Update::Keep),
        (6, Update::Withdraw),
        (99, Update::Keep),
    ];
    let done = updated(&[1, 2, 3, 4, 5, 6], &answers);
    assert_eq!(done.kept, [1]);
    assert_eq!(done.revised, [2]);
    assert_eq!(done.withdrawn, [3]);
    assert_eq!(done.insufficient, [4]);
    assert_eq!(done.not_updated, [5, 6]);
}
