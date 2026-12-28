//! 局部重写改哪几节；按改动更新时哪些旧结论没更新。

use std::collections::{BTreeMap, BTreeSet};

use ai7_documents::calc::{
    Fine, Method, Relies, Update, affected, change, changed, recomment, splice, updated,
};
use ai7_protocol::{
    ops::documents::{Block, Conclusion, DocumentBody, RiskLevel, ScoreChange, Section},
    work::standard::SetBy,
};

use super::{KEYS, e4, fresh, risk};

fn section(key: &str, text: &str, set_by: SetBy) -> Section {
    Section {
        key: key.to_owned(),
        title: None,
        entry: None,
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
    // 照改了的那一项写的、照总分写的、没写明照什么写的，三节。
    let wanted = affected(&body(), &map, &what);
    let three = ["overall", "problems", "advice"].map(str::to_owned);
    assert_eq!(wanted, BTreeSet::from(three));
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

#[test]
fn an_empty_answer_does_not_wipe_a_section() {
    let mut old = body();
    old.sections[0].title = Some("标题".to_owned());
    let wanted = BTreeSet::from(["overall".to_owned()]);
    for blocks in [
        Vec::new(),
        vec![Block::Paragraph {
            text: "  ".to_owned(),
        }],
        vec![Block::List { items: Vec::new() }],
        vec![Block::List {
            items: vec![" ".to_owned()],
        }],
        vec![Block::Table {
            columns: vec!["章".to_owned()],
            rows: vec![vec![" ".to_owned()]],
        }],
    ] {
        let mut reply = section("overall", "", SetBy::Ai7);
        reply.blocks = blocks;
        let done = splice(&old, &wanted, &[reply]);
        assert_eq!(done.body, old);
        assert_eq!(done.missing, ["overall"]);
        assert!(done.rewritten.is_empty());
    }
    let done = splice(&old, &wanted, &[section("overall", "新的", SetBy::Ai7)]);
    assert_eq!(done.body.sections[0].title.as_deref(), Some("标题"));
    assert_eq!(done.rewritten, ["overall"]);
}

#[test]
fn each_kind_of_change_touches_its_own_sections() {
    let method = Method::builtin();
    let before = fresh(&e4());
    let one = |change_: ScoreChange| {
        let after = change(&method, &before, &[change_]).unwrap();
        changed(&before.sheet, &after.sheet)
    };

    // 只推翻一条优点，分不动，这一项也算改了。
    let what = one(ScoreChange::Evidence {
        item: KEYS[0].to_owned(),
        number: 1,
        overruled: true,
    });
    assert_eq!(what.items, BTreeSet::from([KEYS[0].to_owned()]));
    assert!(!what.total);

    let reviewed = one(ScoreChange::Risk {
        risk: "facts-and-sources".to_owned(),
        reviewed: true,
    });
    assert_eq!(
        reviewed.risks,
        BTreeSet::from(["facts-and-sources".to_owned()])
    );
    assert!(reviewed.items.is_empty() && !reviewed.conclusion);

    let concluded = one(ScoreChange::Conclude {
        conclusion: Conclusion::Postpone,
    });
    assert!(concluded.conclusion && concluded.items.is_empty() && concluded.risks.is_empty());

    let mut on_risk = Relies::default();
    on_risk.risks.insert("facts-and-sources".to_owned());
    let on_conclusion = Relies {
        conclusion: true,
        ..Relies::default()
    };
    let map = BTreeMap::from([
        ("overall".to_owned(), on_risk),
        ("strengths".to_owned(), on_conclusion),
        ("problems".to_owned(), Relies::default()),
        ("advice".to_owned(), Relies::default()),
        ("verdict".to_owned(), Relies::default()),
    ]);
    assert_eq!(
        affected(&body(), &map, &reviewed),
        BTreeSet::from(["overall".to_owned()])
    );
    assert_eq!(
        affected(&body(), &map, &concluded),
        BTreeSet::from(["strengths".to_owned()])
    );
}

#[test]
fn an_edited_section_is_never_spliced_and_blank_comments_do_not_count() {
    let mut old = body();
    old.sections[0].set_by = SetBy::Editor;
    let wanted = BTreeSet::from(["overall".to_owned()]);
    let done = splice(&old, &wanted, &[section("overall", "新的", SetBy::Ai7)]);
    assert_eq!(done.body, old);

    let scored = fresh(&e4());
    let wanted = BTreeSet::from([KEYS[0].to_owned(), KEYS[1].to_owned()]);
    let reply = [
        (KEYS[0].to_owned(), " ".to_owned()),
        (KEYS[1].to_owned(), "甲".to_owned()),
        (KEYS[1].to_owned(), "乙".to_owned()),
    ];
    let (sheet, missing) = recomment(&scored.sheet, &wanted, &reply);
    assert_eq!(sheet, scored.sheet);
    assert_eq!(missing, [KEYS[0], KEYS[1]]);
}

#[test]
fn a_change_inside_one_grade_still_counts() {
    let method = Method::builtin();
    let before = fresh(&e4());
    // 180 改成 185：总分变了，总档没变。
    let after = change(
        &method,
        &before,
        &[ScoreChange::Score {
            item: KEYS[0].to_owned(),
            score: Some(185),
        }],
    )
    .unwrap();
    assert_eq!(after.sheet.grade, before.sheet.grade);
    assert!(changed(&before.sheet, &after.sheet).total);

    // 程序算的分在同一档里变了，这一项也算改了。
    let mut answer = e4();
    answer.items[2].fine = Fine::Mid;
    let moved = fresh(&answer);
    assert_eq!(moved.sheet.items[2].grade, before.sheet.items[2].grade);
    assert_eq!(
        changed(&before.sheet, &moved.sheet).items,
        BTreeSet::from([KEYS[2].to_owned()])
    );

    // 风险从低变高，复核与否都没变。
    let mut answer = e4();
    answer.risks[0] = risk("facts-and-sources", RiskLevel::High);
    let risky = fresh(&answer);
    assert_eq!(
        changed(&before.sheet, &risky.sheet).risks,
        BTreeSet::from(["facts-and-sources".to_owned()])
    );

    // 旧评分里没有的项也算改了。
    let mut fewer = before.sheet.clone();
    fewer.items.remove(0);
    assert_eq!(
        changed(&fewer, &before.sheet).items,
        BTreeSet::from([KEYS[0].to_owned()])
    );
}
