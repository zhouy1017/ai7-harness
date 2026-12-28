//! 这一类工作准不准做这一步。

use ai7_protocol::work::{
    order::{GapWhy, Work, WorkKind},
    standard::ReviewStandard,
    status::Denial,
    terms::Operator,
};

use super::Refused;
use crate::ops::signature;

/// 判断对错、交发现的几个。没有带审阅标准的工单一律不准用，签名放行也不行。
const NEEDS_STANDARD: [Operator; 4] = [
    Operator::LlmJudgeBatch,
    Operator::CheckLocalRules,
    Operator::EmitMarks,
    Operator::EmitScoreEvidence,
];

/// 要做这一类工作，标准定好了没有。
///
/// 答 [`Denial::NoStandard`] 的先去定标准，定好了再来：不算失败，也不记缺口。
pub fn standard_first(work: WorkKind, standard: Option<&ReviewStandard>) -> Result<(), Refused> {
    if work.judges() && standard.is_none() {
        return Err(Refused::unsaid(Denial::NoStandard));
    }
    Ok(())
}

/// 这张工单能不能用这个算子。
pub fn op_allowed(work: &Work, op: Operator) -> Result<(), Refused> {
    let standard = work.standard().is_some() || !NEEDS_STANDARD.contains(&op);
    if standard && signature(op).allows(work.kind()) {
        return Ok(());
    }
    let denial = match op {
        Operator::EmitMarks
        | Operator::EmitDocument
        | Operator::EmitScoreEvidence
        | Operator::EmitArchive => Denial::WriteNotAllowed,
        _ => Denial::OpNotAllowed,
    };
    Err(Refused::told(denial, GapWhy::OpNotAllowed { op }))
}
