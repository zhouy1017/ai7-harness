//! 技能：声明、校验、版本、清单和分批。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

use ai7_protocol::work::{
    keys::Digest,
    order::{Instruction, Need},
    terms::{Artifact, Mount, Operator},
};

use super::{
    Gives, Operators, Problem, When,
    declare::{
        Declared, MAX_DECLARATION_BYTES, Report, check_id, code_of, has_words, list, mount_of,
        named, version_of,
    },
    on_mount,
};

/// 一次请求最多带几项检查技能。初值：T-304 的 B6 一次没跑。
pub const CHECK_SKILLS_PER_REQUEST: usize = 3;

const FIELDS: [&str; 13] = [
    "format", "id", "name", "summary", "mount", "role", "output", "takes", "gives", "triggers",
    "not_for", "needs", "basis",
];

/// 这个技能做什么事。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// 找错、判对错。
    Check,
    /// 只记，不挑错。
    Record,
    /// 写一篇文档。
    Write,
    /// 改选中的文字。
    Rewrite,
    /// 回答问题。
    Answer,
    /// 定审阅标准。
    Standard,
}

/// 什么时候带上。只能从这几种里选。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Trigger {
    Always,
    Verse,
    Foreign,
    Table,
    Footnote,
    Image,
    Dialogue,
    Number,
    Date,
    Quotation,
    BookTitle,
}

impl Trigger {
    pub const ALL: [Self; 11] = [
        Self::Always,
        Self::Verse,
        Self::Foreign,
        Self::Table,
        Self::Footnote,
        Self::Image,
        Self::Dialogue,
        Self::Number,
        Self::Date,
        Self::Quotation,
        Self::BookTitle,
    ];

    /// 声明里写的名字。
    pub const fn name(self) -> &'static str {
        match self {
            Self::Always => "一律",
            Self::Verse => "诗词",
            Self::Foreign => "外文",
            Self::Table => "表格",
            Self::Footnote => "脚注",
            Self::Image => "图片",
            Self::Dialogue => "对话",
            Self::Number => "数字",
            Self::Date => "日期",
            Self::Quotation => "引文",
            Self::BookTitle => "书名号",
        }
    }
}

/// 程序对一个触发条件的判断。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit {
    Yes,
    No,
    Unsure,
}

/// 收一样材料。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Take {
    pub kind: Artifact,
    pub optional: bool,
}

/// 交什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Output {
    A(Artifact),
    /// 审阅标准。它先于一切工单，不在 12 种步骤材料里。
    Standard,
}

/// 一项读进来、校验过的技能。读进来以后改不了；改文件就是另一版。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skill {
    id: String,
    name: String,
    summary: String,
    mount: Mount,
    role: Role,
    category: String,
    takes: Vec<Take>,
    gives: Vec<Output>,
    triggers: BTreeSet<Trigger>,
    not_for: String,
    needs: Vec<Need>,
    basis: Option<String>,
    body: String,
    version: Digest,
}

impl Skill {
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn name(&self) -> &str {
        &self.name
    }
    pub fn summary(&self) -> &str {
        &self.summary
    }
    pub fn mount(&self) -> Mount {
        self.mount
    }
    pub fn role(&self) -> Role {
        self.role
    }
    /// 产出归类：哪一类发现或文档。
    pub fn category(&self) -> &str {
        &self.category
    }
    pub fn takes(&self) -> &[Take] {
        &self.takes
    }
    pub fn gives(&self) -> &[Output] {
        &self.gives
    }
    /// 配方校验和发请求前都按技能声明隔开个人口味。
    pub fn judges_score(&self) -> bool {
        judges_score(self.mount, &self.takes, &self.gives)
    }
    pub fn triggers(&self) -> &BTreeSet<Trigger> {
        &self.triggers
    }
    pub fn not_for(&self) -> &str {
        &self.not_for
    }
    pub fn needs(&self) -> &[Need] {
        &self.needs
    }
    /// 写法出处：哪次试验，或“初值”。
    pub fn basis(&self) -> Option<&str> {
        self.basis.as_deref()
    }
    pub fn body(&self) -> &str {
        &self.body
    }
    pub fn version(&self) -> Digest {
        self.version
    }

    /// 给模型的全文，同一版逐字相同。`version` 是给编辑看的序号，由存版本的一方给。
    pub fn instruction(&self, version: u32) -> Instruction {
        Instruction {
            name: self.name.clone(),
            version,
            text: format!("{}\n\n不适用的情形：{}", self.body, self.not_for),
        }
    }
}

/// 读一项技能，过校验。内置的和外来的走同一个入口。`at` 是报错时说的文件名。
pub fn check_skill(at: &str, text: &str, ops: &dyn Operators) -> Result<Skill, Vec<Problem>> {
    let mut report = Report::new(at);
    let Some(declared) = Declared::read(text, &FIELDS, &mut report) else {
        return Err(report.problems);
    };

    let id = check_id(&declared, &mut report);
    let name = declared.required("name", &mut report);
    let summary = declared.required("summary", &mut report);
    let category = declared.required("output", &mut report);
    let not_for = declared.required("not_for", &mut report);
    if !has_words(&declared.body) {
        report.add("E_MISSING_FIELD", "没有正文", "写明要求和什么不算");
    }

    let mount_code = declared.required("mount", &mut report);
    let mount = mount_of(&mount_code);
    if mount.is_none() && !mount_code.is_empty() {
        report.add(
            "E_UNAUTHORIZED_MOUNT",
            format!("没有 {mount_code} 这个挂载点"),
            "从 M1 到 M8 里选",
        );
    }
    let role_name = declared.required("role", &mut report);
    let roles = [
        Role::Check,
        Role::Record,
        Role::Write,
        Role::Rewrite,
        Role::Answer,
        Role::Standard,
    ];
    let role = named(&roles, &role_name);
    if role.is_none() && !role_name.is_empty() {
        report.add(
            "E_UNKNOWN_FIELD",
            format!("认不得的角色 {role_name}"),
            "从 Check、Record、Write、Rewrite、Answer、Standard 里选",
        );
    }

    let mut takes = Vec::new();
    for one in declared.required_list("takes", &mut report) {
        let kind = one.strip_suffix('?');
        match named(&Artifact::ALL, kind.unwrap_or(one)) {
            Some(found) => takes.push(Take {
                kind: found,
                optional: kind.is_some(),
            }),
            None => report.add(
                "E_TYPE_MISMATCH",
                format!("takes 里的 {one} 不是一种材料"),
                "从 12 种材料类型里选",
            ),
        }
    }
    let mut gives = Vec::new();
    for one in declared.required_list("gives", &mut report) {
        match named(&Artifact::ALL, one) {
            Some(found) => gives.push(Output::A(found)),
            None if one == "ReviewStandard" => gives.push(Output::Standard),
            None => report.add(
                "E_TYPE_MISMATCH",
                format!("gives 里的 {one} 不是一种材料"),
                "从 12 种材料类型里选",
            ),
        }
    }

    let mut triggers = BTreeSet::new();
    for one in declared.required_list("triggers", &mut report) {
        match Trigger::ALL.into_iter().find(|known| known.name() == one) {
            Some(found) => {
                triggers.insert(found);
            }
            None => report.add(
                "E_UNKNOWN_FIELD",
                format!("认不得的触发条件 {one}"),
                "从固定的几种里选：一律、诗词、外文、表格、脚注、图片、对话、数字、日期、引文、书名号",
            ),
        }
    }
    if triggers.contains(&Trigger::Always) && triggers.len() > 1 {
        report.add(
            "E_UNKNOWN_FIELD",
            "“一律”不能和别的触发条件一起写",
            "只留一样说法",
        );
    }

    let mut needs = Vec::new();
    for one in list(declared.get("needs").unwrap_or_default()) {
        match named(&[Need::ToolLoop, Need::WebSearch], one) {
            Some(need) if needs.contains(&need) => {}
            Some(need) => needs.push(need),
            None => report.add(
                "E_CAPABILITY_MISMATCH",
                format!("认不得的能力要求 {one}"),
                "只有 ToolLoop 和 WebSearch",
            ),
        }
    }

    if let (Some(mount), Some(role)) = (mount, role) {
        fences(mount, role, &takes, &gives, &needs, ops, &mut report);
    }

    match (mount, role) {
        (Some(mount), Some(role)) if report.problems.is_empty() => Ok(Skill {
            id,
            name,
            summary,
            mount,
            role,
            category,
            takes,
            gives,
            triggers,
            not_for,
            needs,
            basis: declared.get("basis").map(str::to_owned),
            body: declared.body,
            version: version_of(text),
        }),
        _ => Err(report.problems),
    }
}

/// 交打分依据的技能参与判定。审稿报告收依据也参与判定，可选收的也算。
fn judges_score(mount: Mount, takes: &[Take], gives: &[Output]) -> bool {
    gives.contains(&Output::A(Artifact::ScoreEvidence))
        || (mount == Mount::ReviewReport
            && takes
                .iter()
                .any(|take| take.kind == Artifact::ScoreEvidence))
}

/// 这项技能有没有越出挂载点的围栏，有没有冒充程序才交得出的东西。
fn fences(
    mount: Mount,
    role: Role,
    takes: &[Take],
    gives: &[Output],
    needs: &[Need],
    ops: &dyn Operators,
    report: &mut Report,
) {
    let code = code_of(mount);
    // 单轮有界的挂载点用不了要多轮和联网的能力。
    if !needs.is_empty() && !matches!(mount, Mount::Ask | Mount::AgentWorkspace) {
        report.add(
            "E_CAPABILITY_MISMATCH",
            format!("{code} 只做一问一答，不能要求多轮工具或联网"),
            "去掉 needs，或挂到提问、Agent 工作区",
        );
    }

    let judges = matches!(role, Role::Check | Role::Record | Role::Standard)
        || matches!(
            mount,
            Mount::MechanicalPass | Mount::ReadingPass | Mount::Reconcile
        )
        || judges_score(mount, takes, gives);
    for take in takes {
        if take.kind == Artifact::ExperienceSlice && judges {
            report.add(
                "E_TASTE_IN_ERROR_PASS",
                "找错和判定不能收个人口味经验",
                "从 takes 里去掉 ExperienceSlice",
            );
        }
        // 编辑这次填的要求是任务带来的，别的都要有算子在这个挂载点上取得到。
        let reachable = take.kind == Artifact::EditorBrief
            || Operator::ALL.into_iter().any(|op| {
                on_mount(ops, op, mount)
                    && ops.ports(op).gives.iter().any(|(when, give)| {
                        matches!(give, Gives::A(kind) if *kind == take.kind)
                            && !matches!(when, When::In(only) if *only != mount)
                    })
            })
            // 起草和发现本来就是技能交的。
            || matches!(
                take.kind,
                Artifact::Outline | Artifact::DraftDoc | Artifact::ScoreEvidence
            );
        if !reachable {
            report.add(
                "E_UNAUTHORIZED_MOUNT",
                format!("{code} 取不到 {:?}", take.kind),
                "去掉这一样，或换一个挂载点",
            );
        }
    }

    let emits: Vec<Operator> = [
        Operator::EmitMarks,
        Operator::EmitDocument,
        Operator::EmitScoreEvidence,
        Operator::EmitArchive,
    ]
    .into_iter()
    .filter(|op| on_mount(ops, *op, mount))
    .collect();
    // 交稿的算子在这个挂载点上收不收这一样。
    let delivers = |kind: Artifact| {
        emits.iter().any(|op| {
            ops.ports(*op).takes.iter().any(|(when, accepts)| {
                // 单轮专项只能写条目式报告，不能交正文稿子。
                let open = *op != Operator::EmitDocument
                    || mount != Mount::MechanicalPass
                    || *when == When::ItemizedReport;
                open && !matches!(when, When::In(only) if *only != mount)
                    && matches!(accepts, super::Accepts::Of(kinds) if kinds.contains(&kind))
            })
        })
    };
    for give in gives {
        let &Output::A(kind) = give else {
            if role != Role::Standard || mount != Mount::MechanicalPass {
                report.add(
                    "E_UNAUTHORIZED_MOUNT",
                    "只有定审阅标准的技能能交标准",
                    "role 写 Standard，挂 M1",
                );
            }
            continue;
        };
        if matches!(
            kind,
            Artifact::ParagraphSet
                | Artifact::ChapterSample
                | Artifact::RuleSlice
                | Artifact::ReferenceSlice
                | Artifact::ExperienceSlice
                | Artifact::EditorBrief
        ) {
            report.add(
                "E_FORGED_LABEL",
                format!("{kind:?} 只能由程序取来，模型写的不能冒充"),
                "改 gives",
            );
            continue;
        }
        let fits = if emits.is_empty() {
            // 提问：没有交稿的算子，只回一段话或几条发现。
            matches!(kind, Artifact::DraftDoc | Artifact::FindingList)
        } else if kind == Artifact::Outline {
            // 提纲不交出去，是起草以前的中间产物：能交稿子的地方才用得上。
            delivers(Artifact::DraftDoc)
        } else {
            delivers(kind)
        };
        if !fits {
            report.add(
                "E_UNAUTHORIZED_MOUNT",
                format!("{code} 写不了 {kind:?}"),
                "改 gives，或换一个挂载点",
            );
        } else if !role_gives(role).contains(&kind) {
            report.add(
                "E_TYPE_MISMATCH",
                format!("role 写的是 {role:?}，交的却是 {kind:?}"),
                "改 role，或改 gives",
            );
        }
    }
}

/// 做这种事的技能能交什么。审阅标准不在材料类型里，另外查。
fn role_gives(role: Role) -> &'static [Artifact] {
    use Artifact::*;
    match role {
        Role::Check => &[FindingList, CheckReport],
        Role::Record => &[ArchiveView],
        Role::Write => &[DraftDoc, Outline, ScoreEvidence],
        Role::Rewrite | Role::Answer => &[DraftDoc, FindingList],
        Role::Standard => &[],
    }
}

/// 读进来的技能，按名字和版本放。同一版放两次只算一次；内容变了就是另一版，旧的还在。
#[derive(Debug, Clone, Default)]
pub struct Library(BTreeMap<(String, Digest), Skill>);

impl Library {
    pub fn add(&mut self, skill: Skill) {
        self.0
            .entry((skill.id.clone(), skill.version))
            .or_insert(skill);
    }

    pub fn get(&self, id: &str, version: Digest) -> Option<&Skill> {
        self.0.get(&(id.to_owned(), version))
    }

    pub fn iter(&self) -> impl Iterator<Item = &Skill> {
        self.0.values()
    }
}

/// 读一个目录的结果。坏的那几项不挡好的。
#[derive(Debug, Default)]
pub struct Loaded {
    /// 按文件名排。
    pub skills: Vec<Skill>,
    pub problems: Vec<Problem>,
}

/// 目录里一项一个 `<id>.md`，清单就是目录里有什么。别的东西（脚本、子目录）一律不读并报出来。
pub fn load(dir: &Path, ops: &dyn Operators) -> std::io::Result<Loaded> {
    let mut entries = fs::read_dir(dir)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(fs::DirEntry::file_name);
    let mut loaded = Loaded::default();
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let mut report = Report::new(&name);
        let stem = name.strip_suffix(".md");
        match stem {
            // 换行统一以前最多是两倍大；再大的不读进内存。
            Some(_) if entry.metadata()?.len() > 2 * MAX_DECLARATION_BYTES as u64 + 3 => report
                .add(
                    "E_SCHEMA_VERSION",
                    format!("文件超过上限 {MAX_DECLARATION_BYTES} 字节"),
                    "删减正文，或拆成几项",
                ),
            Some(stem) if entry.file_type()?.is_file() => match fs::read_to_string(entry.path()) {
                Ok(text) => match check_skill(&name, &text, ops) {
                    Ok(skill) if skill.id == stem => loaded.skills.push(skill),
                    Ok(skill) => report.add(
                        "E_UNKNOWN_FIELD",
                        format!("文件名和 id（{}）对不上", skill.id),
                        "文件名改成 id.md",
                    ),
                    Err(problems) => report.problems = problems,
                },
                Err(error) => report.add(
                    "E_SCHEMA_VERSION",
                    format!("读不出文字：{error}"),
                    "存成 UTF-8 的文本文件",
                ),
            },
            _ => report.add(
                "E_UNKNOWN_FIELD",
                "技能只能是一个 .md 文件",
                "把别的东西移出去",
            ),
        }
        loaded.problems.append(&mut report.problems);
    }
    Ok(loaded)
}

/// 这一处要带的检查技能，分成几次请求。每次最多 [`CHECK_SKILLS_PER_REQUEST`] 项，多出的另发一次，
/// 一项不丢；拿不准适不适用的照带。顺序只由 id 和版本定，同样的输入分出来一样。
pub fn check_batches<'a>(
    skills: impl IntoIterator<Item = &'a Skill>,
    mount: Mount,
    fits: impl Fn(Trigger) -> Fit,
) -> Vec<Vec<&'a Skill>> {
    let mut chosen: Vec<&Skill> = skills
        .into_iter()
        .filter(|skill| skill.mount == mount && skill.role == Role::Check)
        .filter(|skill| {
            skill
                .triggers
                .iter()
                .any(|&trigger| trigger == Trigger::Always || fits(trigger) != Fit::No)
        })
        .collect();
    chosen.sort_by_key(|skill| (&skill.id, skill.version));
    chosen
        .chunks(CHECK_SKILLS_PER_REQUEST)
        .map(<[_]>::to_vec)
        .collect()
}
