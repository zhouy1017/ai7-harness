//! 出口：该过的检查都过了才交得出去。
//!
//! 验讫章盖在正文的摘要上，记着对着稿件哪一版查的、检查程序是第几版。正文改一个字，摘要就变，旧的章自然不
//! 作数；所以经模型改过、修过的，一枚章也没有，要把检查重跑一遍。
//!
//! 谁盖、谁要，照 `docs/0.9/operators-and-recipes.md` 第 3.3 节。

use ai7_protocol::{
    error::ServiceError,
    ids::VersionId,
    work::{
        order::WorkOrder,
        status::Denial,
        terms::{Artifact, Channel, DocumentKind, Mount, Operator, Seal},
    },
};
use ai7_store::{not_written, queue::Write, unreadable};
use rusqlite::{Connection, params};

use crate::gate::{Refused, op_allowed, text_digest};

/// 一份要核对、要交出去的正文。
#[derive(Debug, Clone, Copy)]
pub struct Content<'a> {
    pub kind: Artifact,
    /// 就是要存、要交的那一份，一个字也不能差。
    pub body: &'a str,
    /// 对着稿件的哪一版。
    pub version: VersionId,
    /// 发现清单里有没有带替换建议的。别的材料写没有。
    pub replaces: bool,
}

/// 每一种检查现在是第几版。查法变了就加一，照旧查法盖的章都不再作数。
const fn checker(seal: Seal) -> u32 {
    match seal {
        Seal::QuoteVerified
        | Seal::SeamChecked
        | Seal::FactScanned
        | Seal::SpoilerScanned
        | Seal::Scored
        | Seal::Ranked => 1,
    }
}

/// 这个算子盖哪一枚章。只有六个算子能盖，一个一枚。
const fn stamps(op: Operator) -> Option<Seal> {
    match op {
        Operator::CheckQuoteVerify => Some(Seal::QuoteVerified),
        Operator::CheckSeamSplice => Some(Seal::SeamChecked),
        Operator::CheckFactScan => Some(Seal::FactScanned),
        Operator::CheckSpoilerScan => Some(Seal::SpoilerScanned),
        Operator::CheckScoreCompute => Some(Seal::Scored),
        Operator::CheckRiskRank => Some(Seal::Ranked),
        Operator::FetchArchive
        | Operator::FetchParagraphs
        | Operator::FetchChapterSample
        | Operator::FetchSentenceScan
        | Operator::FetchRules
        | Operator::FetchReference
        | Operator::FetchExperience
        | Operator::FetchMarks
        | Operator::GuardChannel
        | Operator::GuardTasteIsolation
        | Operator::LlmRunSkill
        | Operator::LlmMapWindows
        | Operator::LlmJudgeBatch
        | Operator::CheckLocalRules
        | Operator::ControlRepairOnce
        | Operator::ControlWhen
        | Operator::EmitMarks
        | Operator::EmitDocument
        | Operator::EmitScoreEvidence
        | Operator::EmitArchive => None,
    }
}

/// 要验章的几个：往外交的四个，和算分的。
const LEAVES: [Operator; 5] = [
    Operator::EmitMarks,
    Operator::EmitDocument,
    Operator::EmitScoreEvidence,
    Operator::EmitArchive,
    Operator::CheckScoreCompute,
];

/// 要过这个算子，这份材料身上得有哪几枚章。不要章的算子交回空的。
pub fn wanted(order: &WorkOrder, op: Operator, made: &Content<'_>) -> Vec<Seal> {
    let mount = order.work.kind().mount();
    if !LEAVES.contains(&op) {
        return Vec::new();
    }
    let mut wanted = vec![Seal::QuoteVerified];
    match op {
        Operator::EmitMarks => {
            wanted.push(Seal::Ranked);
            if made.replaces {
                wanted.push(Seal::SeamChecked);
            }
        }
        Operator::EmitScoreEvidence => wanted.push(Seal::Scored),
        // 和报告一起交的评分依据。
        Operator::EmitDocument if made.kind == Artifact::ScoreEvidence => {
            wanted.push(Seal::Scored);
        }
        Operator::EmitDocument => {
            let given = matches!(order.channel, Channel::External | Channel::Author);
            // 条目式专项报告由程序照发现清单排出来，没有模型写的话。
            let written = order.document != Some(DocumentKind::ItemizedReport);
            let scanned = match mount {
                Mount::ReviewReport | Mount::DerivedDoc => true,
                _ => given,
            };
            if written && scanned {
                wanted.push(Seal::FactScanned);
            }
            if order.channel == Channel::External {
                wanted.push(Seal::SpoilerScanned);
            }
        }
        _ => {}
    }
    wanted
}

/// 一步检查做完、确实过了以后叫：盖上它的章，交回盖的是哪一枚。
///
/// 检查会顺手改正文，如把抄走样的引文换成稿件里的原文、把要紧的排到前面。`was` 是它收进来的那一份，那上面还
/// 作数的章一起带过来。模型写的、修错改的，不管是哪一步叫，都既不盖、也不带。
pub fn stamp(
    write: &mut Write<'_>,
    by: Operator,
    was: &str,
    now: &Content<'_>,
    report: &str,
) -> Result<Option<Seal>, ServiceError> {
    let Some(seal) = stamps(by) else {
        return Ok(None);
    };
    let digest = text_digest(now.body).to_string();
    for old in Seal::ALL {
        write
            .execute(
                "INSERT INTO checks (digest, seal, version, checker, report)
                    SELECT unhex(?1), seal, version, checker, report FROM checks
                    WHERE digest = unhex(?2) AND seal = ?3 AND version = ?4 AND checker = ?5
                 ON CONFLICT DO NOTHING",
                params![
                    digest,
                    text_digest(was).to_string(),
                    name(old),
                    now.version.to_string(),
                    checker(old),
                ],
            )
            .map_err(not_written)?;
    }
    write
        .execute(
            "INSERT INTO checks (digest, seal, version, checker, report) VALUES (unhex(?1), ?2, ?3, ?4, ?5)
                ON CONFLICT DO UPDATE SET report = excluded.report, at = excluded.at",
            params![
                digest,
                name(seal),
                now.version.to_string(),
                checker(seal),
                report,
            ],
        )
        .map_err(not_written)?;
    Ok(Some(seal))
}

/// 这几份材料能不能过这个算子。要在真写出去的那个事务里问，给的就是要写的那几份。
///
/// 这类工作不准用它的，也在这里拦。少一枚章，或者章和现在的正文、稿件版本、检查程序对不上，都不行：回去重跑尾上的检查。
pub fn allow(
    book: &Connection,
    order: &WorkOrder,
    op: Operator,
    made: &[Content<'_>],
) -> Result<Result<(), Refused>, ServiceError> {
    const MISSING: Refused = Refused::unsaid(Denial::SealMissing);
    if let Err(refused) = op_allowed(&order.work, op) {
        return Ok(Err(refused));
    }
    // 什么也没有给，不能算都过了。
    if made.is_empty() && LEAVES.contains(&op) {
        return Ok(Err(MISSING));
    }
    for one in made {
        for seal in wanted(order, op, one) {
            if !has(book, one, seal)? {
                return Ok(Err(MISSING));
            }
        }
    }
    Ok(Ok(()))
}

fn has(book: &Connection, made: &Content<'_>, seal: Seal) -> Result<bool, ServiceError> {
    book.prepare_cached(
        "SELECT EXISTS (SELECT 1 FROM checks
            WHERE digest = unhex(?1) AND seal = ?2 AND version = ?3 AND checker = ?4)",
    )
    .and_then(|mut query| {
        let digest = text_digest(made.body).to_string();
        let version = made.version.to_string();
        query.query_row(params![digest, name(seal), version, checker(seal)], |row| {
            row.get(0)
        })
    })
    .map_err(unreadable)
}

fn name(seal: Seal) -> String {
    let value = serde_json::to_value(seal).expect("固定取值都写得成 JSON");
    value.as_str().expect("只有名字").to_owned()
}
