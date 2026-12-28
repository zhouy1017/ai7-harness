//! 版本和分批。挂载点和算子的围栏要照真的算子表查，在 `tests/fast/skills`。

use ai7_protocol::work::{
    order::WorkKind,
    terms::{Artifact, Mount, Operator},
};

use super::*;

/// 够这里用的假算子表：什么都能用，什么都能收能交。
struct Open;

impl Operators for Open {
    fn allows(&self, _: Operator, _: WorkKind) -> bool {
        true
    }

    fn ports(&self, _: Operator) -> Ports {
        Ports {
            takes: vec![(When::Always, Accepts::Of(Artifact::ALL.to_vec()))],
            gives: Artifact::ALL
                .map(|kind| (When::Always, Gives::A(kind)))
                .to_vec(),
            welded: false,
        }
    }
}

fn text(id: &str, role: &str, triggers: &str, body: &str) -> String {
    format!(
        "---\nformat: 1\nid: {id}\nname: 名\nsummary: 简介\nmount: M1\nrole: {role}\n\
         output: 错字\ntakes: ParagraphSet\ngives: FindingList\ntriggers: {triggers}\n\
         not_for: 不适用\n---\n{body}\n"
    )
}

fn skill(id: &str, role: &str, triggers: &str) -> Skill {
    check_skill(id, &text(id, role, triggers, "正文"), &Open).unwrap()
}

#[test]
fn version_is_the_content_digest() {
    let one = text("a", "Check", "一律", "正文");
    assert_eq!(version_of(&one), version_of(&one.replace('\n', "\r\n")));
    assert_eq!(version_of(&one), version_of(&format!("\u{feff}{one}")));
    for changed in [
        one.replace("正文", "正文。"),
        one.replace("一律", "诗词"),
        one.replace("不适用", "不适用。"),
    ] {
        assert_ne!(version_of(&one), version_of(&changed));
    }
}

#[test]
fn an_old_version_is_never_replaced() {
    let old = skill("a", "Check", "一律");
    let new = check_skill("a", &text("a", "Check", "一律", "改过的正文"), &Open).unwrap();
    let mut library = Library::default();
    for one in [old.clone(), new.clone(), old.clone()] {
        library.add(one);
    }
    assert_eq!(library.iter().count(), 2);
    assert_eq!(library.get("a", old.version()), Some(&old));
    assert_eq!(
        library.get("a", new.version()).unwrap().body(),
        "改过的正文"
    );
    assert_eq!(old.instruction(1), old.instruction(1));
    assert!(old.instruction(1).text.ends_with("不适用的情形：不适用"));
}

/// 只改声明不改正文，读出来也是另一版，两版都留着。
#[test]
fn a_change_to_any_declared_line_is_a_new_version() {
    let one = text("a", "Check", "一律", "正文");
    let mut library = Library::default();
    let changes = [
        ("", ""),
        ("name: 名", "name: 新名"),
        ("summary: 简介", "summary: 新简介"),
        ("role: Check", "role: Rewrite"),
        ("output: 错字", "output: 标点"),
        ("takes: ParagraphSet", "takes: ParagraphSet, RuleSlice?"),
        ("gives: FindingList", "gives: CheckReport"),
        ("triggers: 一律", "triggers: 诗词"),
        ("not_for: 不适用", "not_for: 另一种情形"),
        ("not_for: 不适用", "not_for: 不适用\nbasis: 初值"),
    ];
    for (from, to) in changes {
        assert!(one.contains(from), "{from}");
        library.add(check_skill("a", &one.replacen(from, to, 1), &Open).unwrap());
    }
    assert_eq!(library.iter().count(), changes.len());
}

#[test]
fn checks_go_three_at_a_time_and_unsure_ones_stay() {
    let skills = [
        skill("g", "Check", "一律"),
        skill("a", "Check", "一律"),
        skill("b", "Check", "诗词"),
        skill("c", "Check", "外文"),
        skill("d", "Check", "表格"),
        skill("e", "Check", "表格、诗词"),
        skill("f", "Check", "一律"),
        skill("h", "Check", "一律"),
        skill("w", "Rewrite", "一律"),
    ];
    let fits = |trigger| match trigger {
        Trigger::Verse => Fit::Unsure,
        Trigger::Foreign => Fit::Yes,
        _ => Fit::No,
    };
    let batches = check_batches(&skills, Mount::MechanicalPass, fits);
    let ids: Vec<Vec<&str>> = batches
        .iter()
        .map(|batch| batch.iter().map(|one| one.id()).collect())
        .collect();
    assert_eq!(ids, [vec!["a", "b", "c"], vec!["e", "f", "g"], vec!["h"]]);
    assert!(check_batches(&skills, Mount::ReadingPass, fits).is_empty());
}

#[test]
fn every_fault_is_reported_at_once() {
    let bad = "---\nformat: 2\nid: 坏\nmount: M9\nrole: Check\nrole: Check\noutput: 错字\n\
               takes: Nothing\ngives: FindingList\ntriggers: 下雨天\ntags: ManuscriptExact\n\
               run: rm\n---\n";
    let problems = check_skill("bad.md", bad, &Open).unwrap_err();
    let has = |code: &str, about: &str| {
        problems
            .iter()
            .any(|one| one.code == code && one.why.contains(about))
    };
    assert!(has("E_SCHEMA_VERSION", "format"));
    assert!(has("E_UNKNOWN_FIELD", "id"));
    assert!(has("E_UNKNOWN_FIELD", "role 写了两次"));
    assert!(has("E_UNKNOWN_FIELD", "run"));
    assert!(has("E_FORGED_LABEL", "tags"));
    assert!(has("E_UNAUTHORIZED_MOUNT", "M9"));
    assert!(has("E_TYPE_MISMATCH", "Nothing"));
    assert!(has("E_UNKNOWN_FIELD", "下雨天"));
    for missing in ["name", "summary", "not_for", "正文"] {
        assert!(has("E_MISSING_FIELD", missing), "{missing}");
    }
    let shown = problems[0].to_string();
    assert!(shown.contains("bad.md") && shown.contains(problems[0].next));
}

#[test]
fn a_skill_without_triggers_is_refused() {
    let no_triggers = text("a", "Check", "", "正文");
    let problems = check_skill("a", &no_triggers, &Open).unwrap_err();
    assert!(problems.iter().any(|one| one.why == "缺少 triggers"));
    let both = text("a", "Check", "一律、诗词", "正文");
    assert!(check_skill("a", &both, &Open).is_err());
}
