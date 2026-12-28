//! 出口：该有的章一枚不少才交得出去，改一个字就要重查。

use ai7_protocol::{
    ids::VersionId,
    work::{
        order::{Work, WorkOrder},
        samples::sample,
        status::Denial,
        terms::{Artifact, Channel, DocumentKind, Operator, Seal},
    },
};
use ai7_runtime::exit::{self, Content};

use super::desk::Desk;

const CHECKS: [(Operator, Seal); 6] = [
    (Operator::CheckQuoteVerify, Seal::QuoteVerified),
    (Operator::CheckSeamSplice, Seal::SeamChecked),
    (Operator::CheckFactScan, Seal::FactScanned),
    (Operator::CheckSpoilerScan, Seal::SpoilerScanned),
    (Operator::CheckScoreCompute, Seal::Scored),
    (Operator::CheckRiskRank, Seal::Ranked),
];

fn order(work: Work, channel: Channel, document: Option<DocumentKind>) -> WorkOrder {
    let mut order = sample("normal").order;
    (order.work, order.channel, order.document) = (work, channel, document);
    order
}

fn content(kind: Artifact, body: &'static str, version: VersionId) -> Content<'static> {
    Content {
        kind,
        body,
        version,
        replaces: false,
    }
}

/// 照设计 3.3 节那张表：哪里要哪几枚，一枚一枚写死。
#[test]
fn every_exit_wants_its_own_seals() {
    use Seal::*;
    let version = VersionId::random();
    let standard = || sample("normal").order.work.standard().unwrap().clone();
    let check = || Work::CloseCheck {
        standard: standard(),
    };
    let report = || Work::Report {
        standard: standard(),
    };
    let scan = || Work::Scan {
        standard: standard(),
    };
    let list = Artifact::FindingList;
    let draft = Artifact::DraftDoc;
    let press = Some(DocumentKind::Press);
    let itemized = Some(DocumentKind::ItemizedReport);
    use Channel::{Author, External, Internal};
    use Operator::*;
    for (work, channel, document, op, kind, seals) in [
        (
            check(),
            Internal,
            None,
            EmitMarks,
            list,
            &[QuoteVerified, Ranked][..],
        ),
        (
            Work::BuildArchive {},
            Internal,
            None,
            EmitArchive,
            Artifact::ArchiveView,
            &[QuoteVerified],
        ),
        (
            report(),
            Internal,
            None,
            CheckScoreCompute,
            Artifact::ScoreEvidence,
            &[QuoteVerified],
        ),
        (
            report(),
            Internal,
            None,
            EmitScoreEvidence,
            Artifact::ScoreEvidence,
            &[QuoteVerified, Scored],
        ),
        (
            report(),
            Internal,
            None,
            EmitDocument,
            Artifact::ScoreEvidence,
            &[QuoteVerified, Scored],
        ),
        (
            report(),
            Internal,
            None,
            EmitDocument,
            draft,
            &[QuoteVerified, FactScanned],
        ),
        (
            Work::DerivedDocument {},
            Author,
            press,
            EmitDocument,
            draft,
            &[QuoteVerified, FactScanned],
        ),
        (
            Work::DerivedDocument {},
            External,
            press,
            EmitDocument,
            draft,
            &[QuoteVerified, FactScanned, SpoilerScanned],
        ),
        (
            scan(),
            Internal,
            itemized,
            EmitDocument,
            list,
            &[QuoteVerified],
        ),
        (
            Work::Plan {},
            Internal,
            press,
            EmitDocument,
            draft,
            &[QuoteVerified],
        ),
        (
            Work::Plan {},
            Author,
            press,
            EmitDocument,
            draft,
            &[QuoteVerified, FactScanned],
        ),
        (check(), Internal, None, CheckRiskRank, list, &[]),
        (check(), Internal, None, LlmMapWindows, list, &[]),
    ] {
        let found = exit::wanted(
            &order(work, channel, document),
            op,
            &content(kind, "", version),
        );
        assert_eq!(found, seals, "{op:?} {channel:?} {kind:?}");
    }
    let replacing = Content {
        replaces: true,
        ..content(list, "", version)
    };
    let found = exit::wanted(&order(check(), Internal, None), EmitMarks, &replacing);
    assert_eq!(found, [QuoteVerified, Ranked, SeamChecked]);
}

/// 六个检查各盖各的，别的算子一枚也盖不上，也带不过来。
#[test]
fn only_the_checks_stamp() {
    let desk = Desk::new();
    let version = desk.version;
    let stamp = |by, was: &'static str, now: &'static str| {
        desk.write(move |write| {
            exit::stamp(
                write,
                by,
                was,
                &content(Artifact::DraftDoc, now, version),
                "{}",
            )
        })
    };
    let on = |body: &str| {
        let digest = ai7_runtime::gate::text_digest(body);
        desk.all(&format!(
            "SELECT seal FROM checks WHERE lower(hex(digest)) = '{digest}' ORDER BY seal"
        ))
    };
    for (op, seal) in CHECKS {
        assert_eq!(stamp(op, "一稿", "一稿"), Some(seal));
    }
    assert_eq!(on("一稿").len(), 6);
    for op in Operator::ALL {
        if CHECKS.iter().all(|(check, _)| *check != op) {
            assert_eq!(stamp(op, "一稿", "二稿"), None, "{op:?}");
        }
    }
    assert!(on("二稿").is_empty(), "模型改过的，一枚也不带");
}

/// 交发现：少一枚不行；章全了再改一个字，全部作废；重跑全部检查才又行。
#[test]
fn one_changed_word_voids_every_seal() {
    let mut desk = Desk::new();
    let order = desk.open(1);
    let version = desk.version;
    let allowed = |desk: &Desk, order: &WorkOrder, body: &'static str, version| {
        let made = Content {
            replaces: true,
            ..content(Artifact::FindingList, body, version)
        };
        let store = desk.store();
        let reader = store.read().unwrap();
        exit::allow(&reader, order, Operator::EmitMarks, &[made]).unwrap()
    };
    let check = |desk: &Desk, by, was: &'static str, now: &'static str| {
        desk.write(move |write| {
            exit::stamp(
                write,
                by,
                was,
                &content(Artifact::FindingList, now, version),
                "{}",
            )
        });
    };
    // 核引文把抄走样的换成稿件里的，看接缝没有改，排先后换了次序：前面的章一路带着。
    check(&desk, Operator::CheckQuoteVerify, "模型写的", "引文换过的");
    assert_eq!(
        allowed(&desk, &order, "引文换过的", version)
            .unwrap_err()
            .denial,
        Denial::SealMissing
    );
    check(&desk, Operator::CheckSeamSplice, "引文换过的", "引文换过的");
    check(&desk, Operator::CheckRiskRank, "引文换过的", "排好的");
    allowed(&desk, &order, "排好的", version).unwrap();
    // 重启以后还在。
    desk.restart();
    allowed(&desk, &order, "排好的", version).unwrap();
    for (body, at) in [("排好的。", version), ("排好的", VersionId::random())] {
        let refused = allowed(&desk, &order, body, at).unwrap_err();
        assert_eq!((refused.denial, refused.why), (Denial::SealMissing, None));
    }
    // 修错以后只补一样检查，不够。
    desk.write(move |write| {
        let now = content(Artifact::FindingList, "修过的", version);
        exit::stamp(write, Operator::ControlRepairOnce, "排好的", &now, "{}")
    });
    check(&desk, Operator::CheckQuoteVerify, "修过的", "修过的");
    allowed(&desk, &order, "修过的", version).unwrap_err();
    check(&desk, Operator::CheckSeamSplice, "修过的", "修过的");
    check(&desk, Operator::CheckRiskRank, "修过的", "修过的");
    allowed(&desk, &order, "修过的", version).unwrap();
    // 什么也没有给，不算都过了；检查程序换了一版，也不算。
    let store = desk.store();
    let none = exit::allow(&store.read().unwrap(), &order, Operator::EmitMarks, &[]).unwrap();
    assert_eq!(none.unwrap_err().denial, Denial::SealMissing);
    desk.sql("UPDATE checks SET checker = 99 WHERE seal = 'ranked'");
    allowed(&desk, &order, "修过的", version).unwrap_err();
}

/// 对着旧稿查的、照旧查法盖的，再全也不顶用：在这一版上只重跑一样检查，别的几枚带不过来。
#[test]
fn old_seals_do_not_follow_to_a_new_draft() {
    let desk = Desk::new();
    let order = desk.open(1);
    let now = desk.version;
    let list = |body, version| Content {
        replaces: true,
        ..content(Artifact::FindingList, body, version)
    };
    let checks = [
        Operator::CheckQuoteVerify,
        Operator::CheckSeamSplice,
        Operator::CheckRiskRank,
    ];
    let stamp = |by, body: &'static str, version| {
        desk.write(move |write| exit::stamp(write, by, body, &list(body, version), "{}"));
    };
    let missing = |body: &'static str| {
        let store = desk.store();
        let reader = store.read().unwrap();
        exit::allow(&reader, &order, Operator::EmitMarks, &[list(body, now)])
            .unwrap()
            .is_err()
    };
    // 旧稿上查全了的；这一版上照旧查法查全了的。
    let before = VersionId::random();
    for by in checks {
        stamp(by, "旧稿上的", before);
        stamp(by, "旧查法的", now);
    }
    desk.sql("UPDATE checks SET checker = 0 WHERE digest = ai7_digest('旧查法的')");
    for body in ["旧稿上的", "旧查法的"] {
        assert!(missing(body), "{body}");
        for (at, by) in checks.into_iter().enumerate() {
            stamp(by, body, now);
            assert_eq!(missing(body), at + 1 < checks.len(), "{body} {by:?}");
        }
    }
}

/// 几份一起交的，每一份都要齐。
#[test]
fn a_report_and_its_scores_leave_together() {
    let desk = Desk::new();
    let report = |order: &mut WorkOrder| {
        let standard = order.work.standard().unwrap().clone();
        order.work = Work::Report { standard };
    };
    let order = desk.open_as(1, report);
    let version = desk.version;
    let made = [
        content(Artifact::DraftDoc, "报告", version),
        content(Artifact::ScoreEvidence, "评分依据", version),
    ];
    let allowed = || {
        let store = desk.store();
        let reader = store.read().unwrap();
        exit::allow(&reader, &order, Operator::EmitDocument, &made)
            .unwrap()
            .is_ok()
    };
    for (by, at) in [
        (Operator::CheckQuoteVerify, 0),
        (Operator::CheckFactScan, 0),
        (Operator::CheckQuoteVerify, 1),
        (Operator::CheckScoreCompute, 1),
    ] {
        assert!(!allowed());
        desk.write(move |write| exit::stamp(write, by, made[at].body, &made[at], "{}"));
    }
    assert!(allowed());
}
