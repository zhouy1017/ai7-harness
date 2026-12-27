//! 算子声明：每个算子收什么、交什么、能用在哪里。
//!
//! 照 `docs/0.9/operators-and-recipes.md` 第 3.4 节的目录表，测试逐行去比。算子还没有实现。
//!
//! # 自动做的决定看不到用量和额度
//!
//! 派发、重试、冷却、到点继续、选版和放行都不看用了多少、还剩多少（ADR 0033）。读这两样的句柄在
//! `ai7-service` 里，那个包在这个包和 `ai7-tasks`、`ai7-model`、`ai7-agent` 上面，这边引不到：
//!
//! ```compile_fail,E0432
//! use ai7_service::UsageJournal;
//! ```
//!
//! ```compile_fail,E0432
//! use ai7_service::QuotaSnapshot;
//! ```
//!
//! 谁能依赖谁由 `tools/deps/check.py` 看着，不能为了读它倒过来依赖。

pub mod shown;
#[cfg(test)]
mod tests;

use ai7_protocol::work::{
    order::WorkKind,
    terms::{Artifact, Mount, Operator},
};

/// 一个算子的签名。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Signature {
    pub takes: &'static [(When, Take)],
    pub gives: &'static [(When, Give)],
    pub mounts: &'static [Mount],
    /// 在 `M1` 只给单轮专项用，细查和本地检查不能用。
    pub scan_only: bool,
    pub place: Place,
}

impl Signature {
    /// 这一类工作能不能用它。
    pub fn allows(&self, work: WorkKind) -> bool {
        let mount = work.mount();
        self.mounts.contains(&mount)
            && (!self.scan_only || mount != Mount::MechanicalPass || work == WorkKind::Scan)
    }
}

/// 这一样什么时候有。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum When {
    Always,
    Optional,
    /// 只在这个挂载点上另有。
    In(Mount),
    /// 交条目式专项报告时直接收它，顶替 `Always` 的那一样。
    ItemizedReport,
}

/// 收什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Take {
    /// 这几种里的一种。
    Of(&'static [Artifact]),
    /// 任何材料。
    Anything,
    /// 带段号的材料，照着段号去取原文。
    Located,
    /// 等着判定的条目。
    Undecided,
    /// 贴着 [`ManuscriptExact`](ai7_protocol::work::terms::Tag::ManuscriptExact) 的原文，转述的不行。
    ExactText,
    /// 要修的那一步交出来的。
    StepOutput,
    /// 照技能自己的声明。
    AsSkillSays,
}

/// 交什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Give {
    A(Artifact),
    /// 和收进来的同一种。
    Same,
    /// 照技能自己的声明。
    AsSkillSays,
    /// 走到的那个分支最后一步交出来的。
    LastOfBranch,
}

/// 在一张工单里的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// 总管自己排。
    Free,
    /// 焊死在头上，也只许在头上。
    Head,
    /// 焊死在尾上，交稿前一定有它。
    Tail,
}

/// 多数算子的样子，下面只写不一样的。
const PLAIN: Signature = Signature {
    takes: &[],
    gives: &[],
    mounts: &Mount::ALL,
    scan_only: false,
    place: Place::Free,
};

pub const fn signature(op: Operator) -> Signature {
    use Artifact::*;
    use Mount::*;
    use Take::*;
    use When::*;
    match op {
        Operator::FetchArchive => Signature {
            gives: &[(Always, Give::A(ArchiveView))],
            ..PLAIN
        },
        Operator::FetchParagraphs => Signature {
            takes: &[(Optional, Located)],
            gives: &[(Always, Give::A(ParagraphSet))],
            ..PLAIN
        },
        Operator::FetchChapterSample => Signature {
            gives: &[(Always, Give::A(ChapterSample))],
            mounts: &[ReviewReport, DerivedDoc, Ask, AgentWorkspace],
            ..PLAIN
        },
        Operator::FetchSentenceScan => Signature {
            takes: &[(Optional, Of(&[RuleSlice]))],
            gives: &[(Always, Give::A(ParagraphSet))],
            mounts: &[
                MechanicalPass,
                ReadingPass,
                Reconcile,
                ReviewReport,
                DerivedDoc,
                Ask,
                AgentWorkspace,
            ],
            ..PLAIN
        },
        Operator::FetchRules => Signature {
            takes: &[(Optional, Of(&[ParagraphSet]))],
            gives: &[(Always, Give::A(RuleSlice))],
            ..PLAIN
        },
        Operator::FetchReference => Signature {
            takes: &[(Optional, Of(&[Outline, EditorBrief]))],
            gives: &[(Always, Give::A(ReferenceSlice))],
            mounts: &[
                Reconcile,
                ReviewReport,
                DerivedDoc,
                RewriteSelection,
                Ask,
                AgentWorkspace,
            ],
            ..PLAIN
        },
        Operator::FetchExperience => Signature {
            gives: &[(Always, Give::A(ExperienceSlice))],
            ..PLAIN
        },
        Operator::FetchMarks => Signature {
            gives: &[(Always, Give::A(FindingList))],
            mounts: &[Reconcile, ReviewReport, DerivedDoc, Ask, AgentWorkspace],
            ..PLAIN
        },
        Operator::GuardChannel => Signature {
            takes: &[(Always, Anything)],
            gives: &[(Always, Give::Same)],
            place: Place::Head,
            ..PLAIN
        },
        Operator::GuardTasteIsolation => Signature {
            takes: &[(Always, Anything)],
            gives: &[(Always, Give::Same)],
            mounts: &[MechanicalPass, ReadingPass, Reconcile],
            place: Place::Head,
            ..PLAIN
        },
        Operator::LlmRunSkill => Signature {
            takes: &[(Always, AsSkillSays)],
            gives: &[(Always, Give::AsSkillSays)],
            ..PLAIN
        },
        Operator::LlmMapWindows => Signature {
            takes: &[
                (Always, Of(&[ParagraphSet])),
                (Always, Of(&[RuleSlice])),
                (Optional, Of(&[ArchiveView, ExperienceSlice])),
            ],
            gives: &[
                (Always, Give::A(FindingList)),
                (In(ReadingPass), Give::A(ArchiveView)),
            ],
            mounts: &[MechanicalPass, ReadingPass],
            ..PLAIN
        },
        Operator::LlmJudgeBatch => Signature {
            takes: &[(Always, Undecided), (Always, ExactText)],
            gives: &[(Always, Give::Same)],
            mounts: &[
                MechanicalPass,
                ReadingPass,
                Reconcile,
                ReviewReport,
                Ask,
                AgentWorkspace,
            ],
            ..PLAIN
        },
        Operator::CheckLocalRules => Signature {
            takes: &[(Always, Of(&[ParagraphSet])), (Optional, Of(&[RuleSlice]))],
            gives: &[(Always, Give::A(FindingList))],
            mounts: &[MechanicalPass, RewriteSelection, AgentWorkspace],
            ..PLAIN
        },
        Operator::CheckQuoteVerify => Signature {
            takes: &[(
                Always,
                Of(&[FindingList, DraftDoc, ScoreEvidence, Outline, ArchiveView]),
            )],
            gives: &[(Always, Give::Same), (Always, Give::A(CheckReport))],
            place: Place::Tail,
            ..PLAIN
        },
        Operator::CheckSeamSplice => Signature {
            takes: &[(Always, Of(&[FindingList])), (Optional, Of(&[RuleSlice]))],
            gives: &[
                (Always, Give::A(FindingList)),
                (Always, Give::A(CheckReport)),
            ],
            mounts: &[
                MechanicalPass,
                ReadingPass,
                RewriteSelection,
                AgentWorkspace,
            ],
            ..PLAIN
        },
        Operator::CheckFactScan => Signature {
            takes: &[(Always, Of(&[DraftDoc])), (Always, Of(&[ArchiveView]))],
            gives: &[(Always, Give::A(DraftDoc)), (Always, Give::A(CheckReport))],
            mounts: &[ReviewReport, DerivedDoc, Ask, AgentWorkspace],
            ..PLAIN
        },
        Operator::CheckSpoilerScan => Signature {
            takes: &[(Always, Of(&[DraftDoc]))],
            gives: &[(Always, Give::A(DraftDoc)), (Always, Give::A(CheckReport))],
            mounts: &[DerivedDoc, AgentWorkspace],
            ..PLAIN
        },
        Operator::CheckScoreCompute => Signature {
            takes: &[(Always, Of(&[ScoreEvidence]))],
            gives: &[(Always, Give::A(ScoreEvidence))],
            mounts: &[ReviewReport],
            place: Place::Tail,
            ..PLAIN
        },
        Operator::CheckRiskRank => Signature {
            takes: &[(Always, Of(&[FindingList]))],
            gives: &[(Always, Give::A(FindingList))],
            mounts: &[
                MechanicalPass,
                ReadingPass,
                Reconcile,
                RewriteSelection,
                AgentWorkspace,
            ],
            ..PLAIN
        },
        Operator::ControlRepairOnce => Signature {
            takes: &[(Always, StepOutput), (Always, Of(&[CheckReport]))],
            gives: &[(Always, Give::Same)],
            mounts: &[
                ReviewReport,
                DerivedDoc,
                RewriteSelection,
                Ask,
                AgentWorkspace,
            ],
            ..PLAIN
        },
        Operator::ControlWhen => Signature {
            gives: &[(Always, Give::LastOfBranch)],
            ..PLAIN
        },
        Operator::EmitMarks => Signature {
            takes: &[(Always, Of(&[FindingList]))],
            mounts: &[
                MechanicalPass,
                ReadingPass,
                Reconcile,
                RewriteSelection,
                AgentWorkspace,
            ],
            ..PLAIN
        },
        Operator::EmitDocument => Signature {
            takes: &[
                (Always, Of(&[DraftDoc])),
                (In(ReviewReport), Of(&[ScoreEvidence])),
                (ItemizedReport, Of(&[FindingList])),
            ],
            mounts: &[MechanicalPass, ReviewReport, DerivedDoc, AgentWorkspace],
            scan_only: true,
            ..PLAIN
        },
        Operator::EmitScoreEvidence => Signature {
            takes: &[(Always, Of(&[ScoreEvidence]))],
            mounts: &[ReviewReport],
            ..PLAIN
        },
        Operator::EmitArchive => Signature {
            takes: &[(Always, Of(&[ArchiveView])), (Optional, Of(&[FindingList]))],
            mounts: &[ReadingPass, Reconcile],
            ..PLAIN
        },
    }
}
