//! 检查结果里除了原字以外要交代清楚的：依据、强度、用了哪些表、没用上和被盖住的规则。

use ai7_protocol::{ids::RuleId, work::standard::Level};
use ai7_rules::{
    Basis, Check, Collapsed, Condition, Context, Covered, Kind, Layer, Repeat, Strength, tables,
};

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

#[test]
fn a_literal_rule_waits_for_its_condition_and_what_is_covered_is_listed() {
    let mut narrow = rule(Layer::Book, Kind::Word, "账本", &["帐本"]);
    narrow.rule.applies_when = Some(Condition::HasNumber);
    let mut all = rules(vec![narrow]);
    let lost = rule(Layer::House, Kind::Word, "账薄", &["帐本"]).rule;
    let (id, by) = (lost.id, all.in_force[0].rule.id);
    all.covered.push(Covered { rule: lost, by });
    for (text, found) in [("帐本在此。", 0), ("3本帐本在此。", 1)] {
        let texts = paragraphs(&[text]);
        let report = check_with(&texts, &standard(Level::Light), &all, &[], &[]);
        assert_eq!(report.candidates.len(), found, "{text}");
        let picked = ai7_rules::select(&all, &texts);
        assert_eq!(picked.literal.len(), found, "{text}");
        assert_eq!(picked.covered, [(id, by)]);
    }
}

#[test]
fn a_table_entry_hands_its_condition_to_the_reviewer() {
    let mut words = table(tables::WORD_FORMS, vec![entry("账本", &["帐本"])]);
    words.entries[0]
        .detail
        .insert("condition_note".to_owned(), "只在记账义上改".into());
    let found = check_with(
        &paragraphs(&["帐本。"]),
        &standard(Level::Light),
        &rules(Vec::new()),
        std::slice::from_ref(&words),
        &[],
    );
    assert_eq!(found.candidates[0].note.as_deref(), Some("只在记账义上改"));
}

#[test]
fn a_formula_repeated_is_listed_as_a_formula() {
    let long = "话说天下大势，且听下回分解，欲知后事如何，要知后事如何，版权所有翻印必究。";
    let report = check_with(
        &paragraphs(&[long, "中间另有一段。", long]),
        &standard(Level::Original),
        &rules(Vec::new()),
        &[],
        &[],
    );
    let kinds: Vec<_> = report.duplicates.iter().map(|one| one.kind).collect();
    assert_eq!(kinds, [Repeat::Formula]);
}

#[test]
fn a_name_slip_is_rare_up_to_a_twentieth_of_the_main_writing() {
    let main = "申子平来了。".repeat(100);
    for (times, found) in [(5, 5), (6, 0)] {
        let slips = "申子萍来。".repeat(times);
        let report = check_with(
            &paragraphs(&[&main, &slips]),
            &standard(Level::Original),
            &rules(Vec::new()),
            &[],
            &["申子平"],
        );
        assert_eq!(report.candidates.len(), found, "{times}");
        for one in &report.candidates {
            assert_eq!(one.suggestion.as_deref(), Some("申子平"));
            assert_eq!(one.basis, Basis::Name("申子平".to_owned()));
        }
    }
}

#[test]
fn a_writing_is_inconsistent_only_when_the_other_holds_four_in_five() {
    for (times, found) in [(4, 1), (3, 0)] {
        let text = format!("{}帐本。", "账本。".repeat(times));
        let candidates = check(&[&text], Level::Original);
        assert_eq!(candidates.len(), found, "{times}");
    }
}
