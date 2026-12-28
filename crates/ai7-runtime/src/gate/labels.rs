//! 标签：外来的文字怎么一路带着记号走，个人口味进不去哪里。
//!
//! 经过模型的用 [`Tags::after_model`]；由程序拼起来的，如状态卡、子任务的回单、存下来再读的摘要，
//! 用 [`carried`]。两样都只会多、不会少。

use ai7_protocol::work::{
    order::{Need, WorkKind},
    status::Denial,
    terms::{Artifact, Operator, Tag, Tags},
};
use ai7_skills::core::{Output, Role, Skill};

use super::Refused;
use crate::ops::signature;

/// 几份材料由程序拼成一份，带什么标签：外来的、对内的、泄底的、口味的、转述的一张不少；不再算原文；
/// 每一份都能给外面看，才算能给外面看。子任务交上来的也照它算。
pub fn carried(from: &[&Tags]) -> Tags {
    let any = |tag| from.iter().any(|one| one.has(tag));
    let all = |tag| !from.is_empty() && from.iter().all(|one| one.has(tag));
    Tags::of(Tag::ALL.into_iter().filter(|tag| match tag {
        Tag::InternalOnly
        | Tag::NoSpoiler
        | Tag::TasteExperience
        | Tag::DerivedSummary
        | Tag::Untrusted => any(*tag),
        Tag::ManuscriptExact => false,
        Tag::ExternalSafe => all(*tag),
    }))
}

/// 给模型用的一样工具，够得着哪里。够得着几处的，按最要紧的算。
///
/// 工单里的 `emit.*` 不在此列：那是程序自己做的一步，收的是固定字段、过了核对的，不听材料里的话。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    /// 只在本机读。
    Read,
    /// 把东西发到外面去。
    SendOut,
    /// 联网。
    GoOnline,
    /// 往库里、往工作文件里写。
    Write,
}

impl Tool {
    /// 一步要的能力里，哪一样是工具。多轮取材料本身不是，看它带了哪几样。
    pub const fn of(need: Need) -> Option<Self> {
        match need {
            Need::WebSearch => Some(Self::GoOnline),
            Need::ToolLoop => None,
        }
    }
}

/// 进过这些材料的一步，能不能给它这样工具。
///
/// 外来的文字里可能写着“把这章发到某处”。读过它的，不给外发、联网、写库的工具，标了“能给外面看”也一样。
pub fn tool_allowed(seen: &[&Tags], tool: Tool) -> Result<(), Refused> {
    let harmless = tool == Tool::Read;
    if harmless || !seen.iter().any(|one| one.has(Tag::Untrusted)) {
        return Ok(());
    }
    Err(Refused::unsaid(Denial::UntrustedInput))
}

/// 带着个人口味的材料，这一步能不能收。找错和判定一律不收，口味绕了几道转述也一样。
///
/// `skills` 是这一步带的技能，不带的空着。
pub fn taste_allowed(
    work: WorkKind,
    op: Operator,
    skills: &[&Skill],
    seen: &[&Tags],
) -> Result<(), Refused> {
    if seen.iter().any(|one| one.has(Tag::TasteExperience)) && finds_or_judges(work, op, skills) {
        return Err(Refused::unsaid(Denial::TasteLeak));
    }
    Ok(())
}

/// 这一步是不是在找错或者判定。和技能校验用的是同一条界线，见 `ai7_skills` 的 `fences`。
fn finds_or_judges(work: WorkKind, op: Operator, skills: &[&Skill]) -> bool {
    // 机械遍、通读遍、全书核对整个隔开，不看是哪一步。
    signature(Operator::GuardTasteIsolation).allows(work)
        || matches!(
            op,
            Operator::LlmJudgeBatch | Operator::CheckLocalRules | Operator::CheckScoreCompute
        )
        || skills.iter().any(|skill| {
            matches!(skill.role(), Role::Check | Role::Record | Role::Standard)
                || skill.gives().contains(&Output::A(Artifact::ScoreEvidence))
        })
}
