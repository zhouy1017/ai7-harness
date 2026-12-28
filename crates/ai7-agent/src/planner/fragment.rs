//! 片段：计划里能选的一种做法。步骤、技能、写到哪里都定死在片段里，计划只能按名字挑。

use ai7_protocol::work::{
    order::{Instruction, Need, Params, Step, WorkKind},
    terms::{Artifact, Channel, DocumentKind, Operator},
};
use ai7_runtime::ops::{Give, signature};
use ai7_skills::core::{Library, Problem, Recipe, Skill};

use super::{Desk, words};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fragment {
    /// 计划里写的名字。
    pub id: String,
    /// 做什么，一句话。
    pub about: String,
    pub work: WorkKind,
    pub channel: Channel,
    pub document: Option<DocumentKind>,
    /// 写了 `params` 的步骤，计划才能调；能调的只有取段落的 `around`（只能往小）、抽样章的 `by` 和
    /// `chapters`、扫词的 `words`。
    pub steps: Vec<Step>,
}

impl Fragment {
    /// 照验过的配方做一个片段。
    ///
    /// `number` 给技能的版本序号；`fixed` 给没有锁技能、又要调模型的步骤（判定、修错）的固定提示词。
    /// 步骤的参数都空着，要让计划能调的由调用方填上默认值。
    pub fn of(
        recipe: &Recipe,
        skills: &Library,
        channel: Channel,
        document: Option<DocumentKind>,
        number: impl Fn(&Skill) -> u32,
        fixed: impl Fn(Operator) -> Vec<Instruction>,
    ) -> Result<Self, Problem> {
        let steps = recipe.steps.iter().map(|step| {
            let (instructions, needs) = match &step.skill {
                None => (fixed(step.op), vec![]),
                Some((id, version)) => {
                    let skill = skills.get(id, *version).ok_or_else(|| Problem {
                        code: "E_SKILL_PIN_MISSING",
                        at: format!("{}：{}", recipe.id, step.id),
                        why: format!("手头没有锁定的那一版 {id}"),
                        next: "装上那一版，或改锁现有的版本",
                    })?;
                    let said = skill.instruction(number(skill));
                    (vec![said], skill.needs().to_vec())
                }
            };
            Ok(Step {
                id: step.id.clone(),
                op: step.op,
                takes: step.takes.clone(),
                params: None,
                instructions,
                needs,
            })
        });
        let mut steps: Vec<_> = steps.collect::<Result<_, _>>()?;
        // 配方自己要的能力，哪一步的技能都没有写的，记在头一步上：没有它就别开工。
        for need in &recipe.needs {
            if !steps.iter().any(|step| step.needs.contains(need))
                && let Some(first) = steps.first_mut()
            {
                first.needs.push(*need);
            }
        }
        Ok(Self {
            id: recipe.id.clone(),
            about: recipe.name.clone(),
            work: recipe.work,
            channel,
            document,
            steps,
        })
    }

    /// 读不读正文的段落。不读的写不出读了哪几处，只能对着完整的一样东西做。
    pub(super) fn reads(&self) -> bool {
        let mut gives = self.steps.iter().flat_map(|step| signature(step.op).gives);
        gives.any(|(_, give)| *give == Give::A(Artifact::ParagraphSet))
    }

    /// 计划能不能挑它。定标准由程序先排，排计划的不能再派一个排计划的。
    pub(super) const fn offered(&self) -> bool {
        !matches!(self.work, WorkKind::SetStandard | WorkKind::Plan)
    }
}

/// 计划能调这一步的哪几样。取哪些段、点名哪几处、要不要避开泄底、什么条件才做，都不能调：那是范围和围栏。
pub(super) const fn tunable(params: Option<&Params>) -> &'static [&'static str] {
    match params {
        Some(Params::Paragraphs { .. }) => &["around"],
        Some(Params::ChapterSample { .. }) => &["by", "chapters"],
        Some(Params::SentenceScan { .. }) => &["words"],
        Some(Params::When { .. }) | None => &[],
    }
}

/// 给总管挑的目录：片段一行一个，范围一行一处。放在请求的固定说明后面。
pub fn menu(desk: &Desk<'_>) -> String {
    let mut text = "【可用的片段】只能从这里挑。\n".to_owned();
    for one in desk.fragments.iter().filter(|one| one.offered()) {
        let id = &one.id;
        let about = words::one_line(&one.about);
        text += &format!("- {id}：{about}（{}）。", words::work(one.work));
        let gives = one
            .steps
            .iter()
            .filter_map(|step| words::delivers(step.op, one.document));
        let gives: Vec<_> = gives.collect();
        text += &match gives[..] {
            [] => "只回话，不写东西。".to_owned(),
            _ => format!("写：{}。", gives.join("、")),
        };
        if !one.reads() {
            text += "不按段读，范围只写一处，要完整的。";
        }
        let tuned = one.steps.iter().flat_map(|step| {
            let names = tunable(step.params.as_ref()).iter();
            names.map(|name| format!("{}.{name}", step.id))
        });
        let tuned: Vec<_> = tuned.collect();
        if !tuned.is_empty() {
            text += &format!("可调：{}。", tuned.join("、"));
        }
        for need in [Need::ToolLoop, Need::WebSearch] {
            if one.steps.iter().any(|step| step.needs.contains(&need)) {
                let have = desk.can.contains(&need);
                let have = if have {
                    "现在有"
                } else {
                    "现在没有，挑了也开不了工"
                };
                text += &format!("要{}，{have}。", words::need(need));
            }
        }
        text.push('\n');
    }
    text += "【可用的范围】只能从这里挑。\n";
    for place in desk.places {
        let spans = desk.readable(place).unwrap_or_default();
        let at: Vec<_> = spans.iter().map(|span| desk.layout.say(span)).collect();
        let at = match at[..] {
            [] => "没有写是正文的哪几处".to_owned(),
            _ => at.join("；"),
        };
        text += &format!("- {}：{}，{at}\n", place.id, words::target(place.target));
    }
    text
}

/// 一类活怎么派。照 08 号报告 3.1 节的表，由程序查，模型写了也不算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dispatch {
    /// 每窗一单，并行。
    EachWindow,
    /// 一单到底，装不下才分卷接力：前后有依赖，切开会丢线索。
    OneLine,
    /// 按候选成批，并行。
    Batches,
    /// 单线，一步接一步。
    InOrder,
    /// 总管自己做，不派子任务：活小，交接不划算。
    Own,
}

/// 表里没有的几种归到最像的一行：复审候选是逐条核查；记章条目也是通读；改这段、排计划是小活；
/// 定标准、重写评语是单线。
pub const fn dispatch(work: WorkKind) -> Dispatch {
    match work {
        WorkKind::LocalCheck
        | WorkKind::Recheck
        | WorkKind::CloseCheck
        | WorkKind::Scan
        | WorkKind::FactCheck
        | WorkKind::CompareDocument
        | WorkKind::SampleReview => Dispatch::EachWindow,
        WorkKind::DeepRead | WorkKind::BuildArchive => Dispatch::OneLine,
        WorkKind::Reconcile | WorkKind::CompareVolumes => Dispatch::Batches,
        WorkKind::Report
        | WorkKind::DerivedDocument
        | WorkKind::RewriteComments
        | WorkKind::SeriesArchive
        | WorkKind::Translate
        | WorkKind::ArrangeWords
        | WorkKind::DraftSkill
        | WorkKind::Learn
        | WorkKind::SetStandard => Dispatch::InOrder,
        WorkKind::Ask | WorkKind::RewriteSelection | WorkKind::Plan | WorkKind::Converse => {
            Dispatch::Own
        }
    }
}
