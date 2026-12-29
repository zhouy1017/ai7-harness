//! 起手式配方：一串只向前引用的步骤。头尾焊死的几步由程序补，这里只写中段和交稿。

use std::collections::BTreeSet;

use ai7_protocol::work::{
    keys::Digest,
    order::{Need, WorkKind},
    terms::{Artifact, Mount, Operator, Tag, Tags},
};

use super::{
    Accepts, Gives, Library, Operators, Output, Problem, Skill, When,
    declare::{Declared, FORGED, Report, check_id, code_of, list, named, version_of},
};

const FIELDS: [&str; 5] = ["format", "id", "name", "work", "needs"];

/// 一张校验过的配方。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recipe {
    pub id: String,
    pub name: String,
    pub work: WorkKind,
    pub needs: Vec<Need>,
    pub steps: Vec<RecipeStep>,
    /// 整个文件的摘要。
    pub version: Digest,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecipeStep {
    pub id: String,
    pub op: Operator,
    pub takes: Vec<String>,
    /// 锁定的技能和版本。
    pub skill: Option<(String, Digest)>,
}

impl RecipeStep {
    /// 条件步还不知道会走哪一支，按所有候选材料计算出口标签。
    /// 选一支不会把原文变成转述，不能直接用模型改写后的标签。
    pub fn branch_tags(choices: &[&Tags]) -> Tags {
        Tags::of(Tag::ALL.into_iter().filter(|&tag| match tag {
            Tag::InternalOnly
            | Tag::NoSpoiler
            | Tag::TasteExperience
            | Tag::Untrusted
            | Tag::DerivedSummary => choices.iter().any(|one| one.has(tag)),
            Tag::ManuscriptExact | Tag::ExternalSafe => {
                !choices.is_empty() && choices.iter().all(|one| one.has(tag))
            }
        }))
    }
}

/// 步骤之间传的一样材料。
#[derive(Debug, Clone)]
struct Material {
    kind: Artifact,
    tags: Tags,
    ranked: bool,
    fact_scanned: bool,
}

/// 读一张配方，过校验。步骤一行一个：`step: 名字 | 算子 | takes=甲,乙 | skill=id@版本`。
pub fn check_recipe(
    at: &str,
    text: &str,
    skills: &Library,
    ops: &dyn Operators,
) -> Result<Recipe, Vec<Problem>> {
    let mut report = Report::new(at);
    let Some(declared) = Declared::read(text, &FIELDS, &mut report) else {
        return Err(report.problems);
    };
    let id = check_id(&declared, &mut report);
    let name = declared.required("name", &mut report);
    let work_name = declared.required("work", &mut report);
    let work = named(&WorkKind::ALL, &work_name);
    if work.is_none() && !work_name.is_empty() {
        report.add(
            "E_UNAUTHORIZED_MOUNT",
            format!("没有 {work_name} 这一类工作"),
            "照工单的工作类别写",
        );
    }
    let mut needs = Vec::new();
    for one in list(declared.get("needs").unwrap_or_default()) {
        match named(&[Need::ToolLoop, Need::WebSearch], one) {
            Some(need) => needs.push(need),
            None => report.add(
                "E_CAPABILITY_MISMATCH",
                format!("认不得的能力要求 {one}"),
                "只有 ToolLoop 和 WebSearch",
            ),
        }
    }
    let steps: Vec<RecipeStep> = declared
        .body
        .lines()
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| step(line.trim(), &mut report))
        .collect();

    if let Some(work) = work {
        flow(work, &needs, &steps, skills, ops, &mut report);
    }
    match work {
        Some(work) if report.problems.is_empty() => Ok(Recipe {
            id,
            name,
            work,
            needs,
            steps,
            version: version_of(text),
        }),
        _ => Err(report.problems),
    }
}

fn step(line: &str, report: &mut Report) -> Option<RecipeStep> {
    let mut parts = line.strip_prefix("step:").unwrap_or("").split('|');
    let id = parts.next().unwrap_or_default().trim();
    let op_name = parts.next().unwrap_or_default().trim();
    if id.is_empty() || op_name.is_empty() {
        report.add(
            "E_UNKNOWN_FIELD",
            format!("这一行不是步骤：{line}"),
            "写成“step: 名字 | 算子”",
        );
        return None;
    }
    let op = Operator::ALL.into_iter().find(|op| op.name() == op_name);
    if op.is_none() {
        report.add(
            "E_UNKNOWN_OP",
            format!("{id} 用了算子表里没有的 {op_name}"),
            "只能用算子表里的",
        );
    }
    let (mut takes, mut skill) = (Vec::new(), None);
    let mut written = BTreeSet::new();
    for part in parts {
        let (key, value) = part.split_once('=').unwrap_or((part, ""));
        let key = key.trim();
        if matches!(key, "takes" | "skill") && !written.insert(key) {
            report.add(
                "E_UNKNOWN_FIELD",
                format!("{id} 里 {key} 写了两次"),
                "只留一处",
            );
        }
        match key {
            "takes" => takes = list(value).map(str::to_owned).collect(),
            "skill" => {
                let pinned = value.trim().split_once('@').and_then(|(skill, version)| {
                    Some((skill.to_owned(), Digest::try_from(version.to_owned()).ok()?))
                });
                if pinned.is_none() {
                    report.add(
                        "E_SKILL_PIN_MISSING",
                        format!("{id} 的技能没有锁版本"),
                        "写成 skill=id@版本摘要",
                    );
                }
                skill = pinned;
            }
            key if FORGED.contains(&key) => report.add(
                "E_FORGED_LABEL",
                format!("{id} 自己写了 {key}，标签和验讫章只由程序贴"),
                "删掉这一截",
            ),
            key => report.add(
                "E_UNKNOWN_FIELD",
                format!("{id} 里有认不得的 {key}"),
                "删掉这一截",
            ),
        }
    }
    Some(RecipeStep {
        id: id.to_owned(),
        op: op?,
        takes,
        skill,
    })
}

/// 照步骤的先后走一遍，查引用、挂载点、材料类型、标签和验讫章。
fn flow(
    work: WorkKind,
    needs: &[Need],
    steps: &[RecipeStep],
    skills: &Library,
    ops: &dyn Operators,
    report: &mut Report,
) {
    let mount = work.mount();
    let code = code_of(mount);
    let names: BTreeSet<&str> = steps.iter().map(|step| step.id.as_str()).collect();
    let mut done: Vec<(&str, Vec<Material>)> = Vec::new();
    let mut repairs = 0;
    for step in steps {
        let at = &step.id;
        if done.iter().any(|(id, _)| id == at) {
            report.add("E_DUP_STEP_ID", format!("有两步都叫 {at}"), "换个名字");
        }
        let ports = ops.ports(step.op);
        let op = step.op.name();
        if ports.welded {
            report.add(
                "E_WRITE_SCOPE_VIOLATION",
                format!("{at}：{op} 焊死在头尾，由程序补"),
                "删掉这一步",
            );
        }
        if !ops.allows(step.op, work) {
            report.add(
                "E_UNAUTHORIZED_MOUNT",
                format!("{at}：{code} 的这类工作不能用 {op}"),
                "删掉这一步，或换工作类别",
            );
        }
        if step.op == Operator::ControlRepairOnce {
            repairs += 1;
            if repairs == 2 {
                report.add("E_MULTIPLE_REPAIR", "整张只能修错一次", "只留一步修错");
            }
        }

        let mut inputs: Vec<&Material> = Vec::new();
        let mut sources: Vec<&[Material]> = Vec::new();
        for taken in &step.takes {
            match done.iter().find(|(id, _)| id == taken) {
                Some((_, materials)) => {
                    // 稿子只有一份：几步都带着的，认写在前面那一步的。
                    let drafted = inputs.iter().any(|one| one.kind == Artifact::DraftDoc);
                    inputs.extend(
                        materials
                            .iter()
                            .filter(|one| !(drafted && one.kind == Artifact::DraftDoc)),
                    );
                    sources.push(materials);
                }
                None if names.contains(taken.as_str()) => report.add(
                    "E_CYCLE_OR_RECURSION",
                    format!("{at} 收了自己或后面的 {taken}，成了环"),
                    "步骤只能收排在它前面的",
                ),
                None => report.add(
                    "E_CYCLE_OR_RECURSION",
                    format!("{at} 要收的 {taken} 没有这一步"),
                    "改成前面某一步的名字",
                ),
            }
        }

        let skill = pinned(step, mount, needs, skills, report);
        let itemized = matches_ports(&ports.takes, When::ItemizedReport, &inputs)
            && (mount == Mount::MechanicalPass
                || !inputs.iter().any(|one| one.kind == Artifact::DraftDoc));
        let mut used: Vec<&Material> = Vec::new();
        if itemized {
            used.extend(inputs.iter().copied().filter(|one| {
                ports.takes.iter().any(|(when, accepts)| {
                    *when == When::ItemizedReport && accepts_one(accepts, one)
                })
            }));
        }
        for (when, accepts) in &ports.takes {
            let required = match when {
                When::Always => !itemized,
                When::In(only) if *only != mount => continue,
                When::In(_) => !itemized,
                When::Optional => false,
                When::ItemizedReport => continue,
            };
            // 单轮专项只能写条目式报告。
            if step.op == Operator::EmitDocument && mount == Mount::MechanicalPass && required {
                report.add(
                    "E_WRITE_SCOPE_VIOLATION",
                    format!("{at}：单轮专项只能拿发现清单写条目式报告"),
                    "让这一步收发现清单",
                );
                continue;
            }
            if let Accepts::AsSkillSays = accepts {
                for take in skill.map(Skill::takes).unwrap_or_default() {
                    let found: Vec<_> = inputs.iter().filter(|one| one.kind == take.kind).collect();
                    // 编辑这次的要求是任务带来的，没有算子交它。
                    let brought = take.kind == Artifact::EditorBrief;
                    if found.is_empty() && !take.optional && !brought {
                        report.add(
                            "E_TYPE_MISMATCH",
                            format!("{at}：技能要收 {:?}，前面没有给", take.kind),
                            "补上交这一样的步骤",
                        );
                    }
                    used.extend(found.into_iter().copied());
                }
                continue;
            }
            let found: Vec<&Material> = inputs
                .iter()
                .copied()
                .filter(|one| accepts_one(accepts, one))
                .collect();
            if found.is_empty() && required {
                if matches!(accepts, Accepts::ExactText)
                    && inputs.iter().any(|one| one.tags.has(Tag::DerivedSummary))
                {
                    report.add(
                        "E_DERIVED_AS_EXACT",
                        format!("{at}：要的是稿件原文，给的是转述"),
                        "用按位置取原文的步骤",
                    );
                } else {
                    report.add(
                        "E_TYPE_MISMATCH",
                        format!("{at}：{op} 要的材料前面没有给"),
                        "照算子表接上游",
                    );
                }
            }
            used.extend(found);
        }
        if step.op != Operator::ControlWhen {
            for (taken, materials) in step.takes.iter().zip(&sources) {
                let wanted = materials
                    .iter()
                    .any(|one| used.iter().any(|other| std::ptr::eq(one, *other)));
                if !wanted {
                    report.add(
                        "E_TYPE_MISMATCH",
                        format!("{at}：{taken} 交的东西 {op} 收不了"),
                        "从 takes 里去掉，或换一步",
                    );
                }
            }
        }

        // 逐窗这一步的端口是算子定的，锁的技能还得对得上。
        if step.op == Operator::LlmMapWindows
            && let Some(skill) = skill
        {
            let required = |kind| {
                ports.takes.iter().any(|(when, accepts)| {
                    *when == When::Always
                        && matches!(accepts, Accepts::Of(kinds) if kinds.contains(&kind))
                })
            };
            let lacking = skill.takes().iter().any(|take| {
                !take.optional
                    && take.kind != Artifact::EditorBrief
                    && !required(take.kind)
                    && !inputs.iter().any(|one| one.kind == take.kind)
            });
            let foreign = skill.gives().iter().any(|output| {
                !ports.gives.iter().any(|(when, give)| {
                    !matches!(when, When::In(only) if *only != mount)
                        && matches!(give, Gives::A(kind) if *output == Output::A(*kind))
                })
            });
            if lacking || foreign {
                report.add(
                    "E_TYPE_MISMATCH",
                    format!("{at}：这项技能收的或交的和逐窗这一步对不上"),
                    "换一项技能，或改用 llm.run_skill",
                );
            }
        }

        let judging = match skill {
            Some(skill) => {
                matches!(
                    mount,
                    Mount::MechanicalPass | Mount::ReadingPass | Mount::Reconcile
                ) || skill.role() == super::Role::Check
                    || skill.judges_score()
            }
            // 修错等模型步骤不挂技能，要看实际交给模型的材料。
            None => {
                mount == Mount::ReviewReport
                    && is_model(step.op)
                    && used.iter().any(|one| one.kind == Artifact::ScoreEvidence)
            }
        };
        if judging && used.iter().any(|one| one.tags.has(Tag::TasteExperience)) {
            report.add(
                "E_TASTE_IN_ERROR_PASS",
                format!("{at}：个人口味流进了找错或判定"),
                "不要让这一步收经验材料",
            );
        }
        if let Some(skill) = skill
            && skill.needs().contains(&Need::WebSearch)
            && used.iter().any(|one| one.tags.has(Tag::Untrusted))
        {
            report.add(
                "E_TAINT_LEAK",
                format!("{at}：收了外来材料的步骤不能联网"),
                "把联网的步骤和读资料的步骤分开",
            );
        }

        // 交稿要的验讫章。引文核对和算分焊在尾上，不用查。
        if step.op == Operator::EmitMarks
            && used
                .iter()
                .any(|one| one.kind == Artifact::FindingList && !one.ranked)
        {
            report.add(
                "E_SEAL_MISSING",
                format!("{at}：发现交出去以前要先排过序"),
                "前面加 check.risk_rank",
            );
        }
        if step.op == Operator::EmitDocument
            && matches!(mount, Mount::ReviewReport | Mount::DerivedDoc)
            && used
                .iter()
                .any(|one| one.kind == Artifact::DraftDoc && !one.fact_scanned)
        {
            report.add(
                "E_SEAL_MISSING",
                format!("{at}：稿子改写以后没有扫过硬事实"),
                "交稿前加 check.fact_scan",
            );
        }

        let gives = outputs(step, mount, &ports.gives, &used, &sources, skill);
        done.push((at, gives));
    }
    // 提问没有交稿的算子：最后一步模型步交出答复或发现清单，就算交了稿。
    // 写稿、写标记、外发的算子在提问上一律用不了，上面已经按算子表挡掉。
    if mount == Mount::Ask {
        let answered = steps.last().is_some_and(|step| is_model(step.op))
            && done.last().is_some_and(|(_, gives)| {
                gives
                    .iter()
                    .any(|one| matches!(one.kind, Artifact::DraftDoc | Artifact::FindingList))
            });
        if !answered {
            report.add(
                "E_MISSING_FIELD",
                "最后一步没有交出答复或发现清单",
                "让最后一步是交答复或发现清单的模型步",
            );
        }
        if steps.iter().any(|step| step.op.name().starts_with("emit.")) {
            report.add(
                "E_WRITE_SCOPE_VIOLATION",
                "提问只回话，不能写稿、写标记或外发",
                "删掉 emit 步骤",
            );
        }
    } else if !steps.iter().any(|step| step.op.name().starts_with("emit.")) {
        report.add("E_MISSING_FIELD", "没有交稿的一步", "末尾加 emit 步骤");
    }
}

/// 这一步锁的技能。要技能的算子必须有，别的不许带。
fn pinned<'a>(
    step: &RecipeStep,
    mount: Mount,
    needs: &[Need],
    skills: &'a Library,
    report: &mut Report,
) -> Option<&'a Skill> {
    let at = &step.id;
    let takes_skill = matches!(step.op, Operator::LlmRunSkill | Operator::LlmMapWindows);
    let Some((id, version)) = &step.skill else {
        if takes_skill {
            report.add(
                "E_SKILL_PIN_MISSING",
                format!("{at} 没有写用哪项技能"),
                "加上 skill=id@版本摘要",
            );
        }
        return None;
    };
    if !takes_skill {
        report.add(
            "E_UNKNOWN_FIELD",
            format!("{at}：{} 不用技能", step.op.name()),
            "去掉 skill",
        );
        return None;
    }
    let Some(skill) = skills.get(id, *version) else {
        report.add(
            "E_SKILL_PIN_MISSING",
            format!("{at}：手头没有锁定的那一版 {id}"),
            "装上那一版，或改锁现有的版本",
        );
        return None;
    };
    if skill.mount() != mount {
        report.add(
            "E_UNAUTHORIZED_MOUNT",
            format!(
                "{at}：{id} 挂在 {}，这张配方在 {}",
                code_of(skill.mount()),
                code_of(mount)
            ),
            "换一项同一挂载点的技能",
        );
    }
    if skill.gives().contains(&Output::Standard) {
        report.add(
            "E_TYPE_MISMATCH",
            format!("{at}：定标准先于配方，不能当一步"),
            "去掉这一步",
        );
    }
    if let Some(need) = skill.needs().iter().find(|need| !needs.contains(need)) {
        report.add(
            "E_CAPABILITY_MISMATCH",
            format!("{at}：{id} 要 {need:?}，配方没有声明"),
            "在 needs 里写上",
        );
    }
    Some(skill)
}

fn matches_ports(ports: &[(When, Accepts)], when: When, inputs: &[&Material]) -> bool {
    ports.iter().any(|(one, accepts)| {
        *one == when && inputs.iter().any(|input| accepts_one(accepts, input))
    })
}

fn accepts_one(accepts: &Accepts, material: &Material) -> bool {
    use Artifact::*;
    let kind = material.kind;
    match accepts {
        Accepts::Of(kinds) => kinds.contains(&kind),
        Accepts::Anything | Accepts::StepOutput => true,
        Accepts::Located => !matches!(
            kind,
            RuleSlice | ReferenceSlice | ExperienceSlice | EditorBrief
        ),
        Accepts::Undecided => kind == FindingList,
        Accepts::ExactText => {
            matches!(kind, ParagraphSet | ChapterSample) && material.tags.has(Tag::ManuscriptExact)
        }
        Accepts::AsSkillSays => false,
    }
}

/// 要调模型的算子。
fn is_model(op: Operator) -> bool {
    matches!(
        op,
        Operator::LlmRunSkill
            | Operator::LlmMapWindows
            | Operator::LlmJudgeBatch
            | Operator::ControlRepairOnce
    )
}

/// 这一步交出来的材料和它们的标签。
fn outputs(
    step: &RecipeStep,
    mount: Mount,
    gives: &[(When, Gives)],
    used: &[&Material],
    sources: &[&[Material]],
    skill: Option<&Skill>,
) -> Vec<Material> {
    let model = is_model(step.op);
    let tags: Vec<&Tags> = used.iter().map(|one| &one.tags).collect();
    // 按上游材料挑出的原段或资料仍受选材口味影响，取材本身的标签也要保留。
    let fetched = |tag| {
        let fresh = Tags::of([tag]);
        if tags.iter().any(|one| one.has(Tag::TasteExperience)) {
            fresh.with(Tag::TasteExperience)
        } else {
            fresh
        }
    };
    let inherited = match step.op {
        Operator::FetchParagraphs | Operator::FetchChapterSample | Operator::FetchSentenceScan => {
            fetched(Tag::ManuscriptExact)
        }
        Operator::FetchArchive => fetched(Tag::DerivedSummary),
        Operator::FetchMarks => fetched(Tag::InternalOnly),
        Operator::FetchExperience => Tags::of([Tag::TasteExperience]),
        Operator::FetchReference => fetched(Tag::Untrusted),
        Operator::ControlWhen => {
            // 条件步没有普通输入端口。逐支读原始产出，不能从已去重的稿子里取标签。
            let empty = Tags::of([]);
            let mut choices = Vec::new();
            for branch in sources {
                if branch.is_empty() {
                    choices.push(&empty);
                }
                choices.extend(branch.iter().map(|one| &one.tags));
            }
            RecipeStep::branch_tags(&choices)
        }
        _ if model => Tags::after_model(&tags),
        _ => Tags::of(
            Tag::ALL
                .into_iter()
                .filter(|&tag| tags.iter().any(|one| one.has(tag))),
        ),
    };
    let fresh = |kind| Material {
        kind,
        tags: inherited.clone(),
        ranked: step.op == Operator::CheckRiskRank,
        fact_scanned: step.op == Operator::CheckFactScan,
    };
    // 本机的核对不改字，章照带；模型改写过就全清。
    let carried = |one: &Material| Material {
        kind: one.kind,
        tags: inherited.clone(),
        ranked: !model && (one.ranked || step.op == Operator::CheckRiskRank),
        fact_scanned: !model && (one.fact_scanned || step.op == Operator::CheckFactScan),
    };
    let mut out = Vec::new();
    for (when, give) in gives {
        if matches!(when, When::In(only) if *only != mount) {
            continue;
        }
        match give {
            Gives::A(kind) => match used.iter().find(|one| one.kind == *kind) {
                Some(one) => out.push(carried(one)),
                None => out.push(fresh(*kind)),
            },
            // 修错收两样，交回的是被修的那一样，不是核对报告。
            Gives::Same => out.extend(
                used.iter()
                    .find(|one| {
                        step.op != Operator::ControlRepairOnce || one.kind != Artifact::CheckReport
                    })
                    .map(|one| carried(one)),
            ),
            Gives::AsSkillSays => {
                for output in skill.map(Skill::gives).unwrap_or_default() {
                    if let Output::A(kind) = output {
                        out.push(fresh(*kind));
                    }
                }
            }
            Gives::LastOfBranch => {
                // 沿用原来的输出端口，每份产物都带上各支合并后的标签。
                if let Some(last) = sources.last() {
                    out.extend(last.iter().map(carried));
                }
            }
        }
    }
    out
}
