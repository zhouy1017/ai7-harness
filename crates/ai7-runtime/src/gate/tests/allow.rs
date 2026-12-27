use ai7_protocol::work::{
    order::{GapWhy, Work, WorkKind},
    standard::ReviewStandard,
    status::Denial,
    terms::Operator,
};

use super::*;
use crate::{
    gate::{Refused, op_allowed, standard_first},
    ops::signature,
};

fn standard() -> ReviewStandard {
    sample("normal").order.work.standard().unwrap().clone()
}

/// 每一类工作一张。照需求写死，不从 `judges()` 推。
fn every_work() -> Vec<(Work, bool)> {
    let standard = standard();
    let judging = [
        Work::LocalCheck {
            standard: standard.clone(),
        },
        Work::Recheck {
            standard: standard.clone(),
        },
        Work::CloseCheck {
            standard: standard.clone(),
        },
        Work::Scan {
            standard: standard.clone(),
        },
        Work::DeepRead {
            standard: standard.clone(),
        },
        Work::Reconcile {
            standard: standard.clone(),
        },
        Work::Report {
            standard: standard.clone(),
        },
        Work::RewriteSelection {
            standard: standard.clone(),
        },
        Work::FactCheck {
            standard: standard.clone(),
        },
        Work::CompareDocument {
            standard: standard.clone(),
        },
        Work::CompareVolumes {
            standard: standard.clone(),
        },
        Work::SampleReview {
            standard: standard.clone(),
        },
        Work::Ask { standard },
    ];
    let other = [
        Work::SetStandard {},
        Work::BuildArchive {},
        Work::RewriteComments {},
        Work::DerivedDocument {},
        Work::Plan {},
        Work::SeriesArchive {},
        Work::Translate {},
        Work::ArrangeWords {},
        Work::DraftSkill {},
        Work::Learn {},
        Work::Converse {},
    ];
    let works: Vec<_> = judging
        .map(|work| (work, true))
        .into_iter()
        .chain(other.map(|work| (work, false)))
        .collect();
    assert_eq!(works.len(), WorkKind::ALL.len());
    works
}

/// 要判断对错而没有标准的，答“先定标准”，不是失败，也不是缺口。
#[test]
fn judging_waits_for_a_standard() {
    for (work, judges) in every_work() {
        let kind = work.kind();
        let without = standard_first(kind, None);
        if judges {
            let refused = Refused {
                denial: Denial::NoStandard,
                why: None,
            };
            assert_eq!(without, Err(refused), "{kind:?}");
        } else {
            assert_eq!(without, Ok(()), "{kind:?}");
        }
        assert_eq!(standard_first(kind, Some(&standard())), Ok(()), "{kind:?}");
    }
}

/// 没有带标准的工单，判断对错和交发现的四个算子一律不准用；带了标准的，照签名表。
#[test]
fn without_a_standard_nothing_judges_or_reports_findings() {
    let needs = [
        Operator::LlmJudgeBatch,
        Operator::CheckLocalRules,
        Operator::EmitMarks,
        Operator::EmitScoreEvidence,
    ];
    let mut used = BTreeSet::new();
    for (work, has) in every_work() {
        for op in Operator::ALL {
            let allowed = op_allowed(&work, op);
            let signed = signature(op).allows(work.kind());
            assert_eq!(
                allowed.is_ok(),
                signed && (has || !needs.contains(&op)),
                "{:?} 用 {op:?}",
                work.kind()
            );
            match allowed {
                Ok(()) => {
                    used.insert(op);
                }
                Err(refused) => {
                    let writes = matches!(
                        op,
                        Operator::EmitMarks
                            | Operator::EmitDocument
                            | Operator::EmitScoreEvidence
                            | Operator::EmitArchive
                    );
                    let denial = if writes {
                        Denial::WriteNotAllowed
                    } else {
                        Denial::OpNotAllowed
                    };
                    let why = Some(GapWhy::OpNotAllowed { op });
                    assert_eq!(refused, Refused { denial, why });
                }
            }
        }
    }
    // 四个都有地方可用，不是一律拦死。
    assert!(needs.iter().all(|op| used.contains(op)));
    // 定标准和细查在同一个挂载点上，签名放行，靠这一条才拦得住。
    let slips = |op| signature(op).allows(WorkKind::SetStandard);
    assert!(needs.into_iter().any(slips));
}
