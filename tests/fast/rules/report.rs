//! 检查结果里除了原字以外要交代清楚的：依据、强度、用了哪些表、没用上和被盖住的规则。

use ai7_protocol::{ids::RuleId, work::standard::Level};
use ai7_rules::{Basis, Check, Collapsed, Context, Covered, Kind, Layer, Strength, tables};

use super::*;

#[test]
fn unreadable_and_covered_rules_come_through_with_what_covers_them() {
    let by = RuleId::random();
    let lost = rule(Layer::House, Kind::Word, "账本", &["帐本"]).rule;
    let id = lost.id;
    let mut all = rules(Vec::new());
    all.unreadable.push("坏掉的一条".to_owned());
    all.covered.push(Covered { rule: lost, by });
    let report = check_with(
        &paragraphs(&["天晚了。"]),
        &standard(Level::Light),
        &all,
        &usual_tables(),
        &[],
    );
    assert_eq!(report.unreadable, ["坏掉的一条"]);
    assert_eq!(report.covered, [(id, by)]);
    let versions: Vec<_> = report
        .tables
        .iter()
        .map(|(table, version)| (table.clone(), version.clone()))
        .collect();
    let wanted: Vec<_> = usual_tables()
        .into_iter()
        .map(|one| (one.id, one.version))
        .collect();
    assert_eq!(versions, wanted);
    assert!(versions.iter().all(|(_, version)| !version.is_empty()));
}

#[test]
fn a_table_candidate_says_which_entry_of_which_version_and_how_firm_it_is() {
    let mut words = table(
        tables::WORD_FORMS,
        vec![entry("账本", &["帐本"]), entry("笔画", &["笔划"])],
    );
    words.entries[1]
        .detail
        .insert("strength".to_owned(), "national".into());
    let check = |words: &Table| {
        check_with(
            &paragraphs(&["笔划。"]),
            &standard(Level::Light),
            &rules(Vec::new()),
            std::slice::from_ref(words),
            &[],
        )
        .candidates
        .remove(0)
    };
    let found = check(&words);
    assert_eq!(
        found.basis,
        Basis::Table {
            table: words.id.clone(),
            version: "1".to_owned(),
            entry: Some(2)
        }
    );
    assert_eq!(found.strength, Some(Strength::National));
    // 第一批异形词整理表是试行的推荐性规范。
    words.builtin = Some("gf-1001-2001".to_owned());
    assert_eq!(check(&words).strength, Some(Strength::Recommended));
}

#[test]
fn a_match_that_cuts_through_a_word_is_marked_weak() {
    let words = [table(tables::WORD_FORMS, vec![entry("发奋", &["发愤"])])];
    let weak = |text: &str| {
        check_with(
            &paragraphs(&[text]),
            &standard(Level::Light),
            &rules(Vec::new()),
            &words,
            &[],
        )
        .candidates[0]
            .weak
    };
    assert!(!weak("他发愤。"));
    assert!(weak("头发愤然竖起。"));
}

#[test]
fn a_rule_speaks_once_for_its_place_and_its_preferred_writing_stands() {
    let all = rules(vec![rule(Layer::Book, Kind::Word, "账本", &["帐本"])]);
    let report = check_with(
        &paragraphs(&["帐本。"]),
        &standard(Level::Light),
        &all,
        &usual_tables(),
        &[],
    );
    assert_eq!(report.candidates.len(), 1, "字表不再重复说");
    assert_eq!(
        report.candidates[0].basis,
        Basis::Rule(all.in_force[0].rule.id)
    );

    let preferring = rules(vec![rule(Layer::Book, Kind::Word, "帐本", &[])]);
    let report = check_with(
        &paragraphs(&["帐本。"]),
        &standard(Level::Light),
        &preferring,
        &usual_tables(),
        &[],
    );
    assert_eq!(
        report.candidates[0].collapsed,
        Some(Collapsed::Preferred(preferring.in_force[0].rule.id))
    );
}

#[test]
fn a_name_is_grouped_apart_and_corner_quotes_keep_their_order() {
    let report = check_with(
        &paragraphs(&["帐本生来了。帐本呢？"]),
        &standard(Level::Light),
        &rules(Vec::new()),
        &usual_tables(),
        &["帐本生"],
    );
    let groups = ai7_rules::group(&report.candidates);
    let contexts: Vec<_> = groups.iter().map(|one| one.context).collect();
    assert_eq!(contexts, [Context::Name, Context::Narration]);

    let found = check(
        &["他说“好”，又说“好”，再念「甲说『乙』了」。"],
        Level::Contemporary,
    );
    let suggested: Vec<_> = found
        .iter()
        .filter(|one| one.check == Check::CornerQuotes)
        .map(|one| (one.original.as_str(), one.suggestion.as_deref()))
        .collect();
    assert_eq!(suggested, [("「", Some("“")), ("『", Some("‘"))]);
}
