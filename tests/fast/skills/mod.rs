//! 内置技能过校验；越权的技能和配方挡在外面。算子表用 `ai7_runtime` 的那一份。

use std::path::PathBuf;

use ai7_protocol::work::{
    order::WorkKind,
    terms::{Mount, Operator},
};
use ai7_runtime::ops::{self, Give, Place, Take};
use ai7_skills::core::{
    Accepts, Fit, Gives, Library, Loaded, MAX_DECLARATION_BYTES, Operators, Output, Ports, Problem,
    Recipe, Role, Skill, When, check_batches, check_recipe, check_skill, load,
};

/// 把运行层的算子签名原样递给校验。哪一边多出一种，这里编不过。
pub(crate) struct Signatures;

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
    use Mount::*;
    // 这几项一项不能少。清单由目录生成，往里加新技能不用改这里。
    for (id, mount) in [
        ("article.author-bio", DerivedDoc),
        ("article.press", DerivedDoc),
        ("article.recommendation", DerivedDoc),
        ("article.select", DerivedDoc),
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
    ] {
        let found = skills.iter().find(|skill| skill.id() == id);
        assert_eq!(found.map(Skill::mount), Some(mount), "{id}");
    }
    let trials = trial_records();
    for skill in &skills {
        let basis = skill.basis().unwrap_or_default();
        assert_eq!(basis_problem(basis, &trials), None, "{}", skill.id());
        // 只有当代标准那一档按现行规范审，别处提“现行”就是把规范写死了。
        for line in skill.body().lines().filter(|line| line.contains("现行")) {
            let line = line.trim_start_matches("- ");
            assert!(line.starts_with("当代标准："), "{}：{line}", skill.id());
        }
    }
}

/// 仓库里现有的试验记录的文件名。
fn trial_records() -> Vec<String> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../docs/0.9/trials");
    std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect()
}

/// 写法出处要么是“初值”，要么是 T-304，要么是仓库里真有的试验记录。写了记录名却没有那个文件的要报。
fn basis_problem(basis: &str, trials: &[String]) -> Option<String> {
    let part = |one: char| one.is_ascii_alphanumeric() || "._-".contains(one);
    let named: Vec<&str> = basis
        .split(|one| !part(one))
        .filter_map(|token| {
            let token = token.trim_end_matches('.');
            token.ends_with(".md").then_some(token)
        })
        .collect();
    if let Some(missing) = named
        .iter()
        .find(|name| !trials.iter().any(|one| one == *name))
    {
        return Some(format!("docs/0.9/trials/ 里没有 {missing}"));
    }
    let grounded = basis.contains("初值") || basis.contains("T-304") || !named.is_empty();
    (!grounded).then(|| "没写写法出处".to_owned())
}

#[test]
fn a_skill_basis_may_name_only_a_trial_that_exists() {
    let trials = trial_records();
    assert!(basis_problem("r2-word-wps.md 里比过两种写法", &trials).is_none());
    for bad in ["r9-nothing.md", "初值，另见 r9-nothing.md", "随手写的", ""] {
        assert!(basis_problem(bad, &trials).is_some(), "{bad}");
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
        // 改这段说的是改不改，其余说的是算不算。
        let (yes, no) = match skill.role() {
            Role::Rewrite => ("可改", "。不改"),
            _ => ("算", "。不算"),
        };
        // “算错：”“算矛盾：”这样的开头，后面得有字。
        let said = |half: &str| {
            half.split_once('：')
                .is_some_and(|(_, text)| !text.trim_end_matches('。').is_empty())
        };
        for level in ["原貌保留：", "轻度规范：", "当代标准："] {
            let halves = body
                .lines()
                .find_map(|line| line.strip_prefix(level))
                .and_then(|line| line.split_once(no));
            let spelled = halves.is_some_and(|(wrong, fine)| {
                wrong.split_once(yes).is_some_and(|(_, wrong)| said(wrong)) && said(fine)
            });
            assert!(spelled, "{} 的 {level} 没有两半都写", skill.id());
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
        "本机",
    ] {
        assert!(skill.body().contains(asked), "{asked}");
    }
    // 要交的东西看交稿格式那一行，不看正文里有没有提到。
    let line = skill.body().lines().find(|line| line.starts_with('{'));
    let format: serde_json::Value = serde_json::from_str(line.expect("交稿格式")).unwrap();
    for key in ["规范程度", "写作年代", "故事年代"] {
        assert!(format[key].is_string(), "{key}");
    }
    for key in ["容许的写法", "从严的项"] {
        assert!(format[key][0].is_string(), "{key}");
    }
    assert!(format["分部分"][0]["部分"].is_string());
    assert!(format["分部分"][0]["规范程度"].is_string());
    assert!(format["依据"][0]["段"].is_u64());
    assert!(format["依据"][0]["引文"].is_string());
}

#[test]
fn the_three_mechanical_checks_fit_one_request() {
    let skills = builtins();
    let ids = [
        "mechanical.format",
        "mechanical.punctuation",
        "mechanical.typos",
    ];
    let three = skills.iter().filter(|skill| ids.contains(&skill.id()));
    let batches = check_batches(three, Mount::MechanicalPass, |_| Fit::No);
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

/// 只写逗号、顿号，拆开来什么都没有，和没写一样。
#[test]
fn a_list_of_only_separators_is_missing() {
    for (line, key) in [
        ("takes: ParagraphSet, RuleSlice, ArchiveView?", "takes"),
        ("gives: FindingList", "gives"),
        ("triggers: 一律", "triggers"),
    ] {
        for empty in ["、", ",", "、，", " , "] {
            let problems = outside(line, &format!("{key}: {empty}"));
            assert_eq!(codes(&problems), ["E_MISSING_FIELD"], "{key}: {empty}");
            assert!(problems[0].why.contains(key), "{}", problems[0].why);
        }
    }
}

/// 一项外来的写稿技能。
fn writer(mount: &str, takes: &str, gives: &str, needs: &str) -> String {
    format!(
        "---\nformat: 1\nid: outside\nname: 名\nsummary: 简介\nmount: {mount}\nrole: Write\n\
         output: 稿\ntakes: {takes}\ngives: {gives}\ntriggers: 一律\nnot_for: 不适用\n\
         needs: {needs}\n---\n正文\n"
    )
}

fn checked(text: &str) -> Result<Skill, Vec<&'static str>> {
    check_skill("outside.md", text, &Signatures)
        .map_err(|problems| problems.iter().map(|problem| problem.code).collect())
}

#[test]
fn only_the_review_report_gives_scores() {
    for mount in ["M1", "M2", "M3", "M5", "M6", "M7", "M8"] {
        for gives in ["ScoreEvidence", "DraftDoc, ScoreEvidence"] {
            let problems = checked(&writer(mount, "ArchiveView", gives, "")).expect_err(mount);
            assert!(
                problems.contains(&"E_UNAUTHORIZED_MOUNT"),
                "{mount} {gives}"
            );
        }
    }
    checked(&writer("M4", "ArchiveView", "DraftDoc, ScoreEvidence", "")).unwrap();
}

/// 提纲是起草以前的中间产物：能交稿子的地方才交得了它。
#[test]
fn outlines_are_given_where_a_draft_can_follow() {
    for mount in ["M4", "M5", "M8"] {
        checked(&writer(mount, "ArchiveView", "Outline", "")).expect(mount);
    }
    for mount in ["M1", "M2", "M3", "M6", "M7"] {
        let problems = checked(&writer(mount, "ArchiveView", "Outline", "")).expect_err(mount);
        assert_eq!(problems, ["E_UNAUTHORIZED_MOUNT"], "{mount}");
    }
}

/// 先选材，按提纲取原段，再带着原段和表达偏好起草。四种内置文章都走得通。
#[test]
fn an_article_can_be_picked_then_drafted() {
    for article in ["author-bio", "press", "recommendation", "synopsis"] {
        let steps = format!(
            "step: archive | fetch.archive
             step: pick | llm.run_skill | takes=archive | {{article.select}}
             step: quotes | fetch.paragraphs | takes=pick
             step: taste | fetch.experience
             step: write | llm.run_skill | takes=archive,pick,quotes,taste | {{article.{article}}}
             step: scan | check.fact_scan | takes=write,archive
             step: doc | emit.document | takes=scan"
        );
        recipe("DerivedDocument", &steps).expect(article);
    }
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
    let untriggered = good.replace("\r\n", "\n").replace("triggers: 一律\n", "");
    std::fs::write(dir.join("bad.md"), untriggered).unwrap();
    std::fs::write(dir.join("latin.md"), [0xff, 0xfe]).unwrap();
    std::fs::write(dir.join("run.sh"), "echo").unwrap();
    std::fs::create_dir(dir.join("nested.md")).unwrap();
    let Loaded { skills, problems } = load(&dir, &Signatures).unwrap();
    assert_eq!(skills.len(), 1);
    let at: Vec<&str> = problems.iter().map(|problem| problem.at.as_str()).collect();
    assert_eq!(at, ["bad.md", "copy.md", "latin.md", "nested.md", "run.sh"]);
    assert_eq!(problems[0].code, "E_MISSING_FIELD");
    assert!(problems[0].why.contains("triggers"), "{}", problems[0].why);
    assert_eq!(problems[2].code, "E_SCHEMA_VERSION");
    std::fs::remove_dir_all(dir).unwrap();
}

fn library() -> Library {
    let mut library = Library::default();
    builtins().into_iter().for_each(|skill| library.add(skill));
    library
}

/// 把 `{id}` 换成锁了版本的写法。
fn recipe(work: &str, steps: &str) -> Result<Recipe, Vec<Problem>> {
    recipe_from(&library(), work, steps)
}

/// `head` 是工作类别，后面可以另起一行接声明。
fn recipe_from(library: &Library, head: &str, steps: &str) -> Result<Recipe, Vec<Problem>> {
    let mut steps = steps.to_owned();
    for skill in library.iter() {
        let pinned = format!("skill={}@{}", skill.id(), skill.version());
        steps = steps.replace(&format!("{{{}}}", skill.id()), &pinned);
    }
    let text = format!("---\nformat: 1\nid: r\nname: 起手式\nwork: {head}\n---\n{steps}\n");
    check_recipe("r.md", &text, library, &Signatures)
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

fn report_library() -> Library {
    let mut report_skills = library();
    report_skills.add(
        checked(&writer(
            "M4",
            "ArchiveView, ParagraphSet",
            "ScoreEvidence",
            "",
        ))
        .unwrap(),
    );
    report_skills
}

#[test]
fn report_taste_declaration_checks_both_score_ports() {
    for evidence in ["ScoreEvidence", "ScoreEvidence?"] {
        let takes = format!("ArchiveView, {evidence}, ExperienceSlice?");
        assert_eq!(
            checked(&writer("M4", &takes, "DraftDoc", "")).unwrap_err(),
            ["E_TASTE_IN_ERROR_PASS"]
        );
        checked(&writer("M5", &takes, "DraftDoc", "")).unwrap();
    }
    assert_eq!(
        checked(&writer(
            "M4",
            "ArchiveView, ExperienceSlice",
            "ScoreEvidence",
            ""
        ))
        .unwrap_err(),
        ["E_TASTE_IN_ERROR_PASS"]
    );
}

#[test]
fn report_taste_request_checks_the_skill_mount() {
    use ai7_protocol::work::terms::{Tag, Tags};
    use ai7_runtime::gate::taste_allowed;
    let taste = Tags::after_model(&[&Tags::of([Tag::TasteExperience])]);
    let clean = Tags::of([Tag::DerivedSummary]);
    for evidence in ["ScoreEvidence", "ScoreEvidence?"] {
        let report = checked(&writer("M4", evidence, "DraftDoc", "")).unwrap();
        let article = checked(&writer("M5", evidence, "DraftDoc", "")).unwrap();
        let allowed = |work, skill: &Skill, tags: &Tags| {
            taste_allowed(work, Operator::LlmRunSkill, &[skill], &[tags]).is_ok()
        };
        assert!(!allowed(WorkKind::Report, &report, &taste));
        assert!(!allowed(WorkKind::DerivedDocument, &report, &taste));
        assert!(allowed(WorkKind::Report, &report, &clean));
        assert!(allowed(WorkKind::DerivedDocument, &article, &taste));
    }
}

#[test]
fn report_taste_recipe_blocks_an_outline_carrying_taste() {
    let mut skills = report_library();
    let pick = writer("M4", "ArchiveView, ExperienceSlice?", "Outline", "");
    let write = writer("M4", "Outline, ScoreEvidence?", "DraftDoc", "");
    skills.add(checked(&pick.replace("id: outside", "id: pick")).unwrap());
    skills.add(checked(&write.replace("id: outside", "id: write")).unwrap());
    let steps = "step: archive | fetch.archive
        step: sample | fetch.paragraphs
        step: rate | llm.run_skill | takes=archive,sample | {outside}
        step: taste | fetch.experience
        step: pick | llm.run_skill | takes=archive,taste | {pick}
        step: write | llm.run_skill | takes=pick,rate | {write}
        step: scan | check.fact_scan | takes=write,archive
        step: doc | emit.document | takes=scan,rate";
    recipe_from(
        &skills,
        "Report",
        &steps.replace("archive,taste", "archive"),
    )
    .unwrap();
    for variant in [
        steps.to_owned(),
        steps.replace("takes=pick,rate", "takes=pick"),
    ] {
        let problems = recipe_from(&skills, "Report", &variant).unwrap_err();
        assert_eq!(codes(&problems), ["E_TASTE_IN_ERROR_PASS"]);
        assert!(problems[0].why.contains("write"));
    }
}

#[test]
fn report_taste_cannot_reach_score_repair_without_a_skill() {
    let mut skills = report_library();
    let write = writer("M4", "ArchiveView, ExperienceSlice?", "DraftDoc", "");
    skills.add(checked(&write.replace("id: outside", "id: write")).unwrap());
    let steps = "step: archive | fetch.archive
        step: sample | fetch.paragraphs
        step: rate | llm.run_skill | takes=archive,sample | {outside}
        step: taste | fetch.experience
        step: write | llm.run_skill | takes=archive,taste | {write}
        step: look | check.fact_scan | takes=write,archive
        step: fix | control.repair_once | takes=rate,look
        step: scan | check.fact_scan | takes=write,archive
        step: doc | emit.document | takes=scan,fix";
    recipe_from(
        &skills,
        "Report",
        &steps.replace("archive,taste", "archive"),
    )
    .unwrap();
    // 只修稿、不碰打分依据的步骤照常通过。
    let draft_only = steps
        .replace("takes=rate,look", "takes=look")
        .replace(
            "scan | check.fact_scan | takes=write",
            "scan | check.fact_scan | takes=fix",
        )
        .replace("takes=scan,fix", "takes=scan,rate");
    recipe_from(&skills, "Report", &draft_only).unwrap();
    let problems = recipe_from(&skills, "Report", steps).unwrap_err();
    assert_eq!(codes(&problems), ["E_TASTE_IN_ERROR_PASS"]);
    assert!(problems[0].why.contains("fix"));
}

#[test]
fn report_taste_follows_selection_into_fetched_material() {
    for (material, fetch) in [
        (
            "ParagraphSet",
            "step: source | fetch.paragraphs | takes=pick",
        ),
        (
            "ReferenceSlice",
            "step: source | fetch.reference | takes=pick",
        ),
        (
            "ParagraphSet",
            "step: text | fetch.paragraphs | takes=pick
            step: rules | fetch.rules | takes=text
            step: source | fetch.sentence_scan | takes=rules",
        ),
    ] {
        let mut skills = Library::default();
        let pick = writer("M4", "ArchiveView, ExperienceSlice?", "Outline", "");
        skills.add(checked(&pick.replace("id: outside", "id: pick")).unwrap());
        skills.add(checked(&writer("M4", material, "ScoreEvidence", "")).unwrap());
        let steps = format!(
            "step: archive | fetch.archive
            step: taste | fetch.experience
            step: pick | llm.run_skill | takes=archive,taste | {{pick}}
            {fetch}
            step: rate | llm.run_skill | takes=source | {{outside}}
            step: score | emit.score_evidence | takes=rate"
        );
        recipe_from(
            &skills,
            "Report",
            &steps.replace("archive,taste", "archive"),
        )
        .unwrap();
        let problems = recipe_from(&skills, "Report", &steps).unwrap_err();
        assert_eq!(codes(&problems), ["E_TASTE_IN_ERROR_PASS"], "{fetch}");
        assert!(problems[0].why.contains("rate"));
    }
}

#[test]
fn conditional_score_checks_both_outlines_and_selected_paragraphs() {
    for (kind, select) in [
        ("Outline", "step: c | control.when | takes=one,two"),
        (
            "ParagraphSet",
            "step: a | fetch.paragraphs | takes=one
            step: b | fetch.paragraphs | takes=two
            step: c | control.when | takes=a,b",
        ),
    ] {
        let mut skills = Library::default();
        let pick = writer("M4", "ArchiveView, ExperienceSlice?", "Outline", "");
        skills.add(checked(&pick.replace("id: outside", "id: pick")).unwrap());
        skills.add(
            checked(&writer(
                "M4",
                &format!("ArchiveView, {kind}"),
                "ScoreEvidence",
                "",
            ))
            .unwrap(),
        );
        let steps = format!(
            "step: archive | fetch.archive
            step: taste | fetch.experience
            step: one | llm.run_skill | takes=archive,taste | {{pick}}
            step: two | llm.run_skill | takes=archive | {{pick}}
            {select}
            step: rate | llm.run_skill | takes=archive,c | {{outside}}
            step: score | emit.score_evidence | takes=rate"
        );
        assert_conditional_taste(&skills, &steps, "rate");
    }
}

fn assert_conditional_taste(skills: &Library, steps: &str, at: &str) {
    for variant in [
        steps.to_owned(),
        steps
            .replace("takes=one,two", "takes=two,one")
            .replace("takes=a,b", "takes=b,a"),
    ] {
        recipe_from(
            skills,
            "Report",
            &variant.replace("archive,taste", "archive"),
        )
        .unwrap();
        let problems = recipe_from(skills, "Report", &variant).expect_err("条件步漏掉了口味");
        assert_eq!(codes(&problems), ["E_TASTE_IN_ERROR_PASS"]);
        assert!(problems[0].why.starts_with(at));
    }
}

#[test]
fn conditional_reviews_keep_taste_out_of_score_repair() {
    let mut skills = report_library();
    let write = writer("M4", "ArchiveView, ExperienceSlice?", "DraftDoc", "");
    skills.add(checked(&write.replace("id: outside", "id: write")).unwrap());
    let steps = "step: archive | fetch.archive
        step: sample | fetch.paragraphs
        step: rate | llm.run_skill | takes=archive,sample | {outside}
        step: taste | fetch.experience
        step: first | llm.run_skill | takes=archive,taste | {write}
        step: second | llm.run_skill | takes=archive | {write}
        step: one | check.fact_scan | takes=first,archive
        step: two | check.fact_scan | takes=second,archive
        step: c | control.when | takes=one,two
        step: fix | control.repair_once | takes=rate,c
        step: doc | emit.document | takes=c,fix";
    assert_conditional_taste(&skills, steps, "fix");
}

#[test]
fn conditional_tags_protect_the_external_channel_and_exact_text() {
    use ai7_protocol::work::terms::{Channel, Tag, Tags};
    use ai7_runtime::gate::channel_allowed;
    use ai7_skills::core::RecipeStep;

    let clean = Tags::of([Tag::ExternalSafe, Tag::ManuscriptExact]);
    let public = RecipeStep::branch_tags(&[&clean, &clean]);
    assert!(channel_allowed(Channel::External, &[&public]).is_ok());
    assert!(public.has(Tag::ManuscriptExact));
    assert!(!public.has(Tag::DerivedSummary));
    for blocked in [Tag::InternalOnly, Tag::NoSpoiler] {
        let restricted = clean.clone().with(blocked);
        for branches in [[&restricted, &clean], [&clean, &restricted]] {
            let tags = RecipeStep::branch_tags(&branches);
            assert!(channel_allowed(Channel::External, &[&tags]).is_err());
            assert!(channel_allowed(Channel::Internal, &[&tags]).is_ok());
        }
    }
    let retold = Tags::of([Tag::DerivedSummary, Tag::Untrusted, Tag::TasteExperience]);
    for branches in [[&retold, &clean], [&clean, &retold]] {
        let tags = RecipeStep::branch_tags(&branches);
        assert!(tags.has(Tag::DerivedSummary));
        assert!(tags.has(Tag::Untrusted));
        assert!(tags.has(Tag::TasteExperience));
        assert!(!tags.has(Tag::ManuscriptExact));
        assert!(!tags.has(Tag::ExternalSafe));
    }
}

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
    let report_skills = report_library();
    recipe_from(
        &report_skills,
        "Report",
        "step: archive | fetch.archive
         step: marks | fetch.marks
         step: sample | fetch.paragraphs
         step: rate | llm.run_skill | takes=archive,sample | {outside}
         step: write | llm.run_skill | takes=archive,marks,rate | {report.author}
         step: scan | check.fact_scan | takes=write,archive
         step: fix | control.repair_once | takes=scan
         step: again | check.fact_scan | takes=fix,archive
         step: score | emit.score_evidence | takes=rate
         step: doc | emit.document | takes=again,rate",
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
fn report_scoring_step_rejects_findings_and_experience() {
    let report_skills = report_library();
    for extra in ["marks", "taste"] {
        let steps = format!(
            "step: archive | fetch.archive
             step: marks | fetch.marks
             step: taste | fetch.experience
             step: sample | fetch.paragraphs
             step: rate | llm.run_skill | takes=archive,sample,{extra} | {{outside}}
             step: score | emit.score_evidence | takes=rate"
        );
        let problems = recipe_from(&report_skills, "Report", &steps).unwrap_err();
        assert!(
            problems
                .iter()
                .any(|one| one.code == "E_TYPE_MISMATCH" && one.why.contains(extra))
        );
    }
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
    // 排过序的清单再交给模型判一遍，章就没了。
    let judged = CLOSE.replace(
        "step: out | emit.marks | takes=rank",
        "step: judge | llm.judge_batch | takes=rank,text
         step: out | emit.marks | takes=judge",
    );
    assert_eq!(refused("CloseCheck", &judged), ["E_SEAL_MISSING"]);
    // 重新做出来的清单也没有章。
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

#[test]
fn a_changed_recipe_is_a_new_version() {
    let version = |steps: &str| recipe("CloseCheck", steps).unwrap().version;
    assert_eq!(version(CLOSE), version(CLOSE));
    let shorter = CLOSE
        .replace("step: seam | check.seam_splice | takes=find,rules\n", "")
        .replace("takes=seam", "takes=find");
    assert_ne!(version(CLOSE), version(&shorter));
}

/// 逐窗这一步的必收里没有档案视图；技能必收它，前面就得给。
#[test]
fn a_window_step_gets_what_its_skill_must_take() {
    let cast = std::fs::read_to_string(assets().join("reading.cast.md"))
        .unwrap()
        .replace("id: reading.cast", "id: outside")
        .replace("ArchiveView?", "ArchiveView");
    let mut library = Library::default();
    library.add(check_skill("outside.md", &cast, &Signatures).unwrap());
    let skill = library.iter().next().unwrap();
    let pinned = format!("skill=outside@{}", skill.version());
    let without = format!(
        "step: text | fetch.paragraphs
         step: rules | fetch.rules
         step: find | llm.map_windows | takes=text,rules | {pinned}
         step: rank | check.risk_rank | takes=find
         step: out | emit.marks | takes=rank"
    );
    let problems = recipe_from(&library, "DeepRead", &without).unwrap_err();
    assert_eq!(codes(&problems), ["E_TYPE_MISMATCH"]);
    let with = without
        .replace("takes=text,rules", "takes=text,rules,archive")
        .replace("step: find", "step: archive | fetch.archive\n step: find");
    recipe_from(&library, "DeepRead", &with).unwrap();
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

#[test]
fn a_step_gets_what_its_skill_takes_and_nothing_it_does_not() {
    let nothing = "\
step: archive | fetch.archive
step: write | llm.run_skill | {article.synopsis}
step: scan | check.fact_scan | takes=write,archive
step: doc | emit.document | takes=scan";
    assert_eq!(refused("DerivedDocument", nothing), ["E_TYPE_MISMATCH"]);
    let extra = "\
step: archive | fetch.archive
step: marks | fetch.marks
step: taste | fetch.experience
step: sample | fetch.paragraphs
step: rate | llm.run_skill | takes=archive,sample | {outside}
step: write | llm.run_skill | takes=archive,marks,rate,taste | {report.author}
step: scan | check.fact_scan | takes=write,archive
step: doc | emit.document | takes=scan,rate";
    let problems = recipe_from(&report_library(), "Report", extra).unwrap_err();
    assert_eq!(
        problems.iter().map(|one| one.code).collect::<Vec<_>>(),
        ["E_TYPE_MISMATCH"]
    );
}

#[test]
fn a_step_that_goes_online_declares_it_and_reads_nothing_foreign() {
    let mut library = library();
    let web = checked(&writer("M8", "ReferenceSlice", "DraftDoc", "WebSearch")).unwrap();
    let steps = "\
step: ref | fetch.reference
step: archive | fetch.archive
step: write | llm.run_skill | takes=ref | {outside}
step: scan | check.fact_scan | takes=write,archive
step: doc | emit.document | takes=scan"
        .replace("{outside}", &format!("skill=outside@{}", web.version()));
    library.add(web);
    let check = |head: &str| {
        recipe_from(&library, head, &steps)
            .map(drop)
            .map_err(|problems| problems.iter().map(|one| one.code).collect::<Vec<_>>())
    };
    // 资料是外来的，读了它的步骤不能联网。
    assert_eq!(check("Plan\nneeds: WebSearch"), Err(vec!["E_TAINT_LEAK"]));
    assert_eq!(
        check("Plan"),
        Err(vec!["E_CAPABILITY_MISMATCH", "E_TAINT_LEAK"])
    );
}

/// 一项写得对的外来技能，下面的坏样子都从它改一处。
const SOUND: &str = "---\nformat: 1\nid: outside\nname: 名\nsummary: 简介\nmount: M1\n\
    role: Check\noutput: 错字\ntakes: ParagraphSet\ngives: FindingList\ntriggers: 一律\n\
    not_for: 不适用\n---\n正文\n";

#[test]
fn bad_skills_one_per_row() {
    checked(SOUND).unwrap();
    let id = |new: &str| SOUND.replace("id: outside", &format!("id: {new}"));
    let large = format!("{SOUND}{}", "字".repeat(MAX_DECLARATION_BYTES / 3));
    let role = |role: &str| SOUND.replace("role: Check", &format!("role: {role}"));
    let rows: [(&str, String, &str); 14] = [
        ("超过单件上限", large, "E_SCHEMA_VERSION"),
        ("id 是一个点", id("."), "E_UNKNOWN_FIELD"),
        ("id 是两个点", id(".."), "E_UNKNOWN_FIELD"),
        ("id 是保留名", id("con"), "E_UNKNOWN_FIELD"),
        ("id 是带扩展名的保留名", id("lpt1.x"), "E_UNKNOWN_FIELD"),
        ("id 以点结尾", id("a."), "E_UNKNOWN_FIELD"),
        (
            "名字只有标点",
            SOUND.replace("name: 名", "name: ——。"),
            "E_MISSING_FIELD",
        ),
        (
            "简介只有零宽字符",
            SOUND.replace("summary: 简介", "summary: \u{200b}\u{feff}\u{200d}"),
            "E_MISSING_FIELD",
        ),
        (
            "不适用只有占位空字",
            SOUND.replace("not_for: 不适用", "not_for: \u{3164}\u{115f}"),
            "E_MISSING_FIELD",
        ),
        (
            "正文只有标点和零宽字符",
            SOUND.replace("\n正文\n", "\n。\u{200b}…\n"),
            "E_MISSING_FIELD",
        ),
        ("记录的角色交发现", role("Record"), "E_TYPE_MISMATCH"),
        ("写稿的角色交发现", role("Write"), "E_TYPE_MISMATCH"),
        ("定标准的角色交发现", role("Standard"), "E_TYPE_MISMATCH"),
        (
            "takes 写两次",
            SOUND.replace("gives:", "takes: ParagraphSet\ngives:"),
            "E_UNKNOWN_FIELD",
        ),
    ];
    for (case, text, code) in rows {
        let problems = checked(&text).expect_err(case);
        assert_eq!(problems, [code], "{case}");
    }
}

#[test]
fn bad_recipes_one_per_row() {
    let rows = [
        (
            "takes 写两次",
            CLOSE.replace("takes=rank", "takes=rank | takes=rank"),
            "E_UNKNOWN_FIELD",
        ),
        (
            "skill 写两次",
            CLOSE.replace(
                "{mechanical.typos}",
                "{mechanical.typos} | {mechanical.typos}",
            ),
            "E_UNKNOWN_FIELD",
        ),
    ];
    for (case, steps, code) in rows {
        assert_eq!(refused("CloseCheck", &steps), [code], "{case}");
    }
    let library = library();
    for id in ["..", "nul", "。"] {
        let text = format!("---\nformat: 1\nid: {id}\nname: 名\nwork: CloseCheck\n---\n");
        let problems = check_recipe("r.md", &text, &library, &Signatures).unwrap_err();
        assert!(
            codes(&problems).contains(&"E_UNKNOWN_FIELD") || id == "。",
            "{id}"
        );
        assert!(problems.iter().any(|one| one.why.contains("id")), "{id}");
    }
}

/// 编辑这次的要求是任务带来的，没有哪个算子交它。
#[test]
fn a_skill_may_insist_on_the_editor_brief() {
    let text = std::fs::read_to_string(assets().join("article.synopsis.md"))
        .unwrap()
        .replace("id: article.synopsis", "id: outside")
        .replace("EditorBrief?", "EditorBrief");
    let mut library = Library::default();
    library.add(check_skill("outside.md", &text, &Signatures).unwrap());
    let skill = library.iter().next().unwrap();
    let steps = format!(
        "step: archive | fetch.archive
         step: write | llm.run_skill | takes=archive | skill=outside@{}
         step: scan | check.fact_scan | takes=write,archive
         step: doc | emit.document | takes=scan",
        skill.version()
    );
    recipe_from(&library, "DerivedDocument", &steps).unwrap();
}

/// 提问没有交稿的算子：最后一步模型步交出答复或发现清单就算交了稿。
#[test]
fn a_question_recipe_ends_with_a_model_step() {
    let answered = "\
step: marks | fetch.marks
step: text | fetch.paragraphs | takes=marks
step: rules | fetch.rules | takes=text
step: answer | llm.run_skill | takes=marks,text,rules | {ask.mark}";
    recipe("Ask", answered).unwrap();
    recipe(
        "Ask",
        "step: text | fetch.paragraphs
         step: answer | llm.run_skill | takes=text | {ask.passage}",
    )
    .unwrap();
    // 交发现清单的也算。
    let findings = checked_skill_on_ask();
    let mut library = library();
    let pinned = format!("skill=outside@{}", findings.version());
    library.add(findings);
    recipe_from(
        &library,
        "Ask",
        &format!(
            "step: text | fetch.paragraphs\nstep: find | llm.run_skill | takes=text | {pinned}"
        ),
    )
    .unwrap();

    // 该拒的：最后一步不是模型步；写标记；写文档。
    let ends_fetching = format!("{answered}\nstep: more | fetch.archive");
    assert_eq!(refused("Ask", &ends_fetching), ["E_MISSING_FIELD"]);
    assert_eq!(
        refused("Ask", "step: text | fetch.paragraphs"),
        ["E_MISSING_FIELD"]
    );
    // 交得出发现清单或文稿的算子步，也不能顶替模型步。
    assert_eq!(
        refused("Ask", "step: marks | fetch.marks"),
        ["E_MISSING_FIELD"]
    );
    for after in [
        "step: more | fetch.marks",
        "step: scan | check.fact_scan | takes=answer",
    ] {
        let codes = refused("Ask", &format!("{answered}\n{after}"));
        assert!(codes.contains(&"E_MISSING_FIELD"), "{after} {codes:?}");
    }
    // 最后一步是模型步，改的却是取来的原文：交的不是答复。
    let repairs_the_text = "\
step: text | fetch.paragraphs
step: archive | fetch.archive
step: answer | llm.run_skill | takes=text | {ask.passage}
step: scan | check.fact_scan | takes=answer,archive
step: fix | control.repair_once | takes=text,scan";
    assert_eq!(refused("Ask", repairs_the_text), ["E_MISSING_FIELD"]);
    for emit in [
        "step: out | emit.marks | takes=answer",
        "step: out | emit.document | takes=answer",
    ] {
        let codes = refused("Ask", &format!("{answered}\n{emit}"));
        assert!(codes.contains(&"E_WRITE_SCOPE_VIOLATION"), "{codes:?}");
        assert!(codes.contains(&"E_UNAUTHORIZED_MOUNT"), "{codes:?}");
    }
    // 别的挂载点规矩不变。
    let no_emit = CLOSE.replace("\nstep: out | emit.marks | takes=rank", "");
    assert_eq!(refused("CloseCheck", &no_emit), ["E_MISSING_FIELD"]);
}

fn checked_skill_on_ask() -> Skill {
    checked(
        "---\nformat: 1\nid: outside\nname: 名\nsummary: 简介\nmount: M7\nrole: Answer\n\
         output: 回答\ntakes: ParagraphSet\ngives: FindingList\ntriggers: 一律\nnot_for: 无\n\
         ---\n正文\n",
    )
    .unwrap()
}
