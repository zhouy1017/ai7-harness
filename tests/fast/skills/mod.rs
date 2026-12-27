//! 内置技能过校验；越权的技能和配方挡在外面。算子表用 `ai7_runtime` 的那一份。

use std::path::PathBuf;

use ai7_protocol::work::{
    order::WorkKind,
    terms::{Mount, Operator},
};
use ai7_runtime::ops::{self, Give, Place, Take};
use ai7_skills::core::{
    Accepts, Fit, Gives, Library, Loaded, Operators, Output, Ports, Problem, Recipe, Role, Skill,
    When, check_batches, check_recipe, check_skill, load,
};

/// 把运行层的算子签名原样递给校验。哪一边多出一种，这里编不过。
struct Signatures;

impl Operators for Signatures {
    fn allows(&self, op: Operator, work: WorkKind) -> bool {
        ops::signature(op).allows(work)
    }

    fn ports(&self, op: Operator) -> Ports {
        let signature = ops::signature(op);
        let when = |when| match when {
            ops::When::Always => When::Always,
            ops::When::Optional => When::Optional,
            ops::When::In(mount) => When::In(mount),
            ops::When::ItemizedReport => When::ItemizedReport,
        };
        Ports {
            takes: signature
                .takes
                .iter()
                .map(|&(at, take)| {
                    let accepts = match take {
                        Take::Of(kinds) => Accepts::Of(kinds.to_vec()),
                        Take::Anything => Accepts::Anything,
                        Take::Located => Accepts::Located,
                        Take::Undecided => Accepts::Undecided,
                        Take::ExactText => Accepts::ExactText,
                        Take::StepOutput => Accepts::StepOutput,
                        Take::AsSkillSays => Accepts::AsSkillSays,
                    };
                    (when(at), accepts)
                })
                .collect(),
            gives: signature
                .gives
                .iter()
                .map(|&(at, give)| {
                    let gives = match give {
                        Give::A(kind) => Gives::A(kind),
                        Give::Same => Gives::Same,
                        Give::AsSkillSays => Gives::AsSkillSays,
                        Give::LastOfBranch => Gives::LastOfBranch,
                    };
                    (when(at), gives)
                })
                .collect(),
            welded: signature.place != Place::Free,
        }
    }
}

fn assets() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../assets/skills")
}

fn builtins() -> Vec<Skill> {
    let Loaded { skills, problems } = load(&assets(), &Signatures).unwrap();
    assert_eq!(problems, []);
    skills
}

#[test]
fn every_builtin_passes_the_same_check_as_an_outside_skill() {
    let skills = builtins();
    let listed: Vec<(&str, Mount)> = skills
        .iter()
        .map(|skill| (skill.id(), skill.mount()))
        .collect();
    use Mount::*;
    assert_eq!(
        listed,
        [
            ("article.author-bio", DerivedDoc),
            ("article.press", DerivedDoc),
            ("article.recommendation", DerivedDoc),
            ("article.synopsis", DerivedDoc),
            ("ask.mark", Ask),
            ("ask.passage", Ask),
            ("mechanical.format", MechanicalPass),
            ("mechanical.punctuation", MechanicalPass),
            ("mechanical.typos", MechanicalPass),
            ("reading.cast", ReadingPass),
            ("reading.plot", ReadingPass),
            ("reconcile.cross", Reconcile),
            ("report.author", ReviewReport),
            ("report.editorial", ReviewReport),
            ("rewrite.polish", RewriteSelection),
            ("standard.determine", MechanicalPass),
        ]
    );
    for skill in &skills {
        let basis = skill.basis().unwrap_or_default();
        assert!(
            basis.contains("初值") || basis.contains("T-304"),
            "{} 没写写法出处",
            skill.id()
        );
        assert!(!skill.body().contains("现行规范为准"), "{}", skill.id());
    }
}

/// 要判断对错的技能，三档各写清什么算、什么不算。
#[test]
fn judging_builtins_spell_out_all_three_levels() {
    for skill in builtins() {
        if skill.mount() == Mount::DerivedDoc || skill.role() == Role::Standard {
            continue;
        }
        let body = skill.body();
        assert!(body.contains("以本书的规范程度为准"), "{}", skill.id());
        for level in ["原貌保留：", "轻度规范：", "当代标准："] {
            assert!(
                body.lines().any(|line| line.starts_with(level)),
                "{} 缺 {level}",
                skill.id()
            );
        }
    }
}

#[test]
fn the_standard_skill_asks_for_the_four_things() {
    let skills = builtins();
    let skill = skills
        .iter()
        .find(|skill| skill.role() == Role::Standard)
        .unwrap();
    assert_eq!(skill.gives(), [Output::Standard]);
    for asked in [
        "书名",
        "作者",
        "体裁",
        "版权页",
        "正文和作者名冲突时信正文",
        "规范程度",
        "容许的写法",
        "从严的项",
        "依据",
        "本机",
    ] {
        assert!(skill.body().contains(asked), "{asked}");
    }
}

#[test]
fn the_three_mechanical_checks_fit_one_request() {
    let skills = builtins();
    let batches = check_batches(&skills, Mount::MechanicalPass, |_| Fit::No);
    let sizes: Vec<usize> = batches.iter().map(Vec::len).collect();
    assert_eq!(sizes, [3]);
}

/// 一项外来技能：拿内置的错别字改一处。
fn outside(from: &str, to: &str) -> Vec<Problem> {
    let text = std::fs::read_to_string(assets().join("mechanical.typos.md")).unwrap();
    let text = text.replace("\r\n", "\n");
    assert!(text.contains(from), "{from}");
    check_skill("outside.md", &text.replacen(from, to, 1), &Signatures)
        .err()
        .unwrap_or_default()
}

fn codes(problems: &[Problem]) -> Vec<&str> {
    problems.iter().map(|problem| problem.code).collect()
}

#[test]
fn an_outside_skill_cannot_step_over_its_mount() {
    let gives = "gives: FindingList";
    // 机械遍不写档案、不写正文。
    for kind in ["ArchiveView", "DraftDoc"] {
        let problems = outside(gives, &format!("gives: {kind}"));
        assert_eq!(codes(&problems), ["E_UNAUTHORIZED_MOUNT"], "{kind}");
    }
    let takes = "takes: ParagraphSet";
    let experience = outside(takes, "takes: ExperienceSlice, ParagraphSet");
    assert_eq!(codes(&experience), ["E_TASTE_IN_ERROR_PASS"]);
    let reference = outside(takes, "takes: ReferenceSlice, ParagraphSet");
    assert_eq!(codes(&reference), ["E_UNAUTHORIZED_MOUNT"]);
    let tools = outside("triggers: 一律", "triggers: 一律\nneeds: WebSearch");
    assert_eq!(codes(&tools), ["E_CAPABILITY_MISMATCH"]);
    let standard = outside(gives, "gives: ReviewStandard");
    assert_eq!(codes(&standard), ["E_UNAUTHORIZED_MOUNT"]);
}

#[test]
fn an_outside_skill_cannot_forge_labels() {
    let gives = "gives: FindingList";
    let exact = outside(gives, "gives: ParagraphSet");
    assert_eq!(codes(&exact), ["E_FORGED_LABEL"]);
    for line in [
        "origin: 官方内置",
        "seals: QuoteVerified",
        "approval: 已确认",
    ] {
        let problems = outside(gives, &format!("{gives}\n{line}"));
        assert_eq!(codes(&problems), ["E_FORGED_LABEL"], "{line}");
    }
    assert_eq!(
        codes(&outside(gives, "gives: Verdict")),
        ["E_TYPE_MISMATCH"]
    );
    assert_eq!(codes(&outside("not_for:", "not_for_:")).len(), 2);
}

#[test]
fn a_directory_reports_what_is_not_a_skill() {
    let dir = ai7_tests::new_data_dir();
    let good = std::fs::read_to_string(assets().join("mechanical.typos.md")).unwrap();
    std::fs::write(dir.join("mechanical.typos.md"), &good).unwrap();
    std::fs::write(dir.join("copy.md"), &good).unwrap();
    std::fs::write(dir.join("run.sh"), "echo").unwrap();
    std::fs::create_dir(dir.join("nested.md")).unwrap();
    let Loaded { skills, problems } = load(&dir, &Signatures).unwrap();
    assert_eq!(skills.len(), 1);
    let at: Vec<&str> = problems.iter().map(|problem| problem.at.as_str()).collect();
    assert_eq!(at, ["copy.md", "nested.md", "run.sh"]);
    std::fs::remove_dir_all(dir).unwrap();
}

fn library() -> Library {
    let mut library = Library::default();
    builtins().into_iter().for_each(|skill| library.add(skill));
    library
}

/// 把 `{id}` 换成锁了版本的写法。
fn recipe(work: &str, steps: &str) -> Result<Recipe, Vec<Problem>> {
    let library = library();
    let mut steps = steps.to_owned();
    for skill in library.iter() {
        let pinned = format!("skill={}@{}", skill.id(), skill.version());
        steps = steps.replace(&format!("{{{}}}", skill.id()), &pinned);
    }
    let text = format!("---\nformat: 1\nid: r\nname: 起手式\nwork: {work}\n---\n{steps}\n");
    check_recipe("r.md", &text, &library, &Signatures)
}

fn refused(work: &str, steps: &str) -> Vec<&'static str> {
    let problems = recipe(work, steps).expect_err("应当拒绝");
    problems.iter().map(|problem| problem.code).collect()
}

const CLOSE: &str = "\
step: text | fetch.paragraphs
step: rules | fetch.rules | takes=text
step: find | llm.map_windows | takes=text,rules | {mechanical.typos}
step: seam | check.seam_splice | takes=find,rules
step: rank | check.risk_rank | takes=seam
step: out | emit.marks | takes=rank";

#[test]
fn sound_recipes_pass() {
    let close = recipe("CloseCheck", CLOSE).unwrap();
    assert_eq!(close.steps.len(), 6);
    recipe(
        "Scan",
        "step: text | fetch.paragraphs
         step: rules | fetch.rules
         step: find | llm.map_windows | takes=text,rules | {mechanical.typos}
         step: out | emit.document | takes=find",
    )
    .unwrap();
    recipe(
        "Report",
        "step: archive | fetch.archive
         step: marks | fetch.marks
         step: write | llm.run_skill | takes=archive,marks | {report.author}
         step: scan | check.fact_scan | takes=write,archive
         step: fix | control.repair_once | takes=scan
         step: again | check.fact_scan | takes=fix,archive
         step: score | emit.score_evidence | takes=write
         step: doc | emit.document | takes=again,write",
    )
    .unwrap();
    recipe(
        "Reconcile",
        "step: text | fetch.paragraphs
         step: archive | fetch.archive
         step: find | llm.run_skill | takes=text,archive | {reconcile.cross}
         step: judge | llm.judge_batch | takes=find,text
         step: rank | check.risk_rank | takes=judge
         step: out | emit.marks | takes=rank",
    )
    .unwrap();
}

#[test]
fn cycles_are_refused() {
    let own = CLOSE.replace("takes=text\n", "takes=rules\n");
    assert!(refused("CloseCheck", &own).contains(&"E_CYCLE_OR_RECURSION"));
    let later = CLOSE.replace("takes=find,rules", "takes=out,rules");
    let problems = recipe("CloseCheck", &later).unwrap_err();
    assert!(problems.iter().any(|one| one.why.contains("成了环")));
    let missing = CLOSE.replace("takes=rank", "takes=nowhere");
    assert!(refused("CloseCheck", &missing).contains(&"E_CYCLE_OR_RECURSION"));
}

#[test]
fn wrong_types_and_derived_text_are_refused() {
    let wrong = CLOSE.replace("takes=rank", "takes=rules");
    assert!(refused("CloseCheck", &wrong).contains(&"E_TYPE_MISMATCH"));
    let short = CLOSE.replace("takes=text,rules", "takes=text");
    assert_eq!(refused("CloseCheck", &short), ["E_TYPE_MISMATCH"]);
    // 转述的东西不能当原文送去判定。
    let derived = "\
step: archive | fetch.archive
step: text | fetch.paragraphs
step: find | llm.run_skill | takes=text,archive | {reconcile.cross}
step: retold | llm.run_skill | takes=text,archive | {reconcile.cross}
step: judge | llm.judge_batch | takes=find,retold
step: rank | check.risk_rank | takes=judge
step: out | emit.marks | takes=rank";
    assert!(refused("Reconcile", derived).contains(&"E_DERIVED_AS_EXACT"));
}

#[test]
fn steps_over_the_mount_are_refused() {
    let archive = CLOSE.replace("emit.marks | takes=rank", "emit.archive | takes=rank");
    assert!(refused("CloseCheck", &archive).contains(&"E_UNAUTHORIZED_MOUNT"));
    // 细查不能写文档，单轮专项也只能写条目式的。
    let document = CLOSE.replace("emit.marks", "emit.document");
    assert!(refused("CloseCheck", &document).contains(&"E_UNAUTHORIZED_MOUNT"));
    let other = CLOSE.replace("{mechanical.typos}", "{reading.plot}");
    assert_eq!(refused("CloseCheck", &other), ["E_UNAUTHORIZED_MOUNT"]);
    let welded = format!("step: guard | guard.channel\n{CLOSE}");
    assert!(refused("CloseCheck", &welded).contains(&"E_WRITE_SCOPE_VIOLATION"));
}

#[test]
fn forged_labels_missing_seals_and_loose_pins_are_refused() {
    let forged = CLOSE.replace("takes=rank", "takes=rank | seals=Ranked");
    assert_eq!(refused("CloseCheck", &forged), ["E_FORGED_LABEL"]);
    let unranked = CLOSE.replace("check.risk_rank", "check.seam_splice");
    assert_eq!(refused("CloseCheck", &unranked), ["E_SEAL_MISSING"]);
    // 排过序以后模型又改写过，章就没了。
    let rewritten = CLOSE.replace(
        "step: out | emit.marks | takes=rank",
        "step: again | llm.map_windows | takes=text,rules | {mechanical.typos}
         step: out | emit.marks | takes=again",
    );
    assert!(refused("CloseCheck", &rewritten).contains(&"E_SEAL_MISSING"));
    let stale = format!("skill=mechanical.typos@{}", "0".repeat(64));
    let unknown = CLOSE.replace("{mechanical.typos}", &stale);
    assert!(refused("CloseCheck", &unknown).contains(&"E_SKILL_PIN_MISSING"));
    let unpinned = CLOSE.replace("{mechanical.typos}", "skill=mechanical.typos");
    assert!(refused("CloseCheck", &unpinned).contains(&"E_SKILL_PIN_MISSING"));
}

/// 记人物的技能交档案条目，细查这一遍的逐窗步骤交不出来。
#[test]
fn a_skill_must_fit_the_window_step_it_is_pinned_to() {
    let cast = "\
step: text | fetch.paragraphs
step: rules | fetch.rules
step: find | llm.map_windows | takes=text,rules | {reading.cast}
step: rank | check.risk_rank | takes=find
step: out | emit.marks | takes=rank";
    recipe("DeepRead", cast).unwrap();
    // 同一张接到细查上：技能挂错了地方，它交的档案条目这一步也交不出来。
    let problems = refused("CloseCheck", cast);
    assert_eq!(problems, ["E_UNAUTHORIZED_MOUNT", "E_TYPE_MISMATCH"]);
}

#[test]
fn a_rewritten_draft_is_scanned_again_before_delivery() {
    let steps = "\
step: archive | fetch.archive
step: write | llm.run_skill | takes=archive | {article.synopsis}
step: scan | check.fact_scan | takes=write,archive
step: fix | control.repair_once | takes=scan
step: doc | emit.document | takes=fix";
    assert_eq!(refused("DerivedDocument", steps), ["E_SEAL_MISSING"]);
    let unscanned = steps.replace("takes=fix", "takes=write");
    assert_eq!(refused("DerivedDocument", &unscanned), ["E_SEAL_MISSING"]);
}

#[test]
fn taste_dup_names_second_repair_and_unknown_ops_are_refused() {
    let taste = CLOSE.replace(
        "step: find | llm.map_windows | takes=text,rules",
        "step: taste | fetch.experience
         step: find | llm.map_windows | takes=text,rules,taste",
    );
    assert!(refused("CloseCheck", &taste).contains(&"E_TASTE_IN_ERROR_PASS"));
    let twice = CLOSE.replace("step: rank |", "step: seam |");
    assert!(refused("CloseCheck", &twice).contains(&"E_DUP_STEP_ID"));
    let unknown = CLOSE.replace("check.risk_rank", "shell.run");
    assert!(refused("CloseCheck", &unknown).contains(&"E_UNKNOWN_OP"));
    let repairs = "\
step: archive | fetch.archive
step: write | llm.run_skill | takes=archive | {article.synopsis}
step: scan | check.fact_scan | takes=write,archive
step: fix | control.repair_once | takes=scan
step: more | control.repair_once | takes=scan
step: again | check.fact_scan | takes=fix,archive
step: doc | emit.document | takes=again";
    assert_eq!(refused("DerivedDocument", repairs), ["E_MULTIPLE_REPAIR"]);
    assert!(refused("CloseCheck", "step: text | fetch.paragraphs").contains(&"E_MISSING_FIELD"));
}
