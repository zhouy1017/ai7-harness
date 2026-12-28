use ai7_protocol::work::{
    order::{Need, WorkKind},
    status::Denial,
    terms::{Operator, Tag, Tags},
};

use crate::gate::{Refused, Tool, carried, taste_allowed, tool_allowed};

const EVERY_TOOL: [(Tool, bool); 4] = [
    (Tool::Read, true),
    (Tool::SendOut, false),
    (Tool::GoOnline, false),
    (Tool::Write, false),
];

/// 沾上外来的文字以后，转述、拼进状态卡、子任务交回、和干净的混在一起，怎么转都摘不掉。
#[test]
fn untrusted_never_washes_off() {
    let clean = Tags::of([Tag::ManuscriptExact, Tag::ExternalSafe]);
    let mut seen = Tags::of([Tag::Untrusted, Tag::ExternalSafe]);
    for round in 0..4 {
        let retold = Tags::after_model(&[&clean, &seen]);
        let child = carried(&[&retold]);
        let card = carried(&[&clean, &child, &clean]);
        for one in [&retold, &child, &card] {
            assert!(one.has(Tag::Untrusted), "第 {round} 道");
            for (tool, harmless) in EVERY_TOOL {
                let refused = Refused {
                    denial: Denial::UntrustedInput,
                    why: None,
                };
                let expected = if harmless { Ok(()) } else { Err(refused) };
                assert_eq!(tool_allowed(&[&clean, one], tool), expected, "{tool:?}");
            }
        }
        seen = card;
    }
    // 干净的不受限，没有材料的也不受限。
    for (tool, _) in EVERY_TOOL {
        assert_eq!(tool_allowed(&[&clean], tool), Ok(()));
        assert_eq!(tool_allowed(&[], tool), Ok(()));
    }
}

/// 拼到一起的，坏标签有一份带就带，好标签要每一份都有。
#[test]
fn putting_things_together_keeps_every_warning() {
    let clean = Tags::of([Tag::ExternalSafe]);
    for tag in Tag::ALL {
        let card = carried(&[&clean, &Tags::of([tag, Tag::ExternalSafe])]);
        let kept = tag != Tag::ManuscriptExact;
        assert_eq!(card.has(tag), kept, "{tag:?}");
        assert!(card.has(Tag::ExternalSafe));
        // 和经过模型的那一条说法一致，只是不多记一张“转述”。
        let one = Tags::of([tag]);
        let told = Tags::after_model(&[&clean, &one]);
        assert_eq!(carried(&[&clean, &one]).with(Tag::DerivedSummary), told);
    }
    assert!(!carried(&[]).has(Tag::ExternalSafe));
}

/// 联网要当工具看；多轮取材料本身不是工具。
#[test]
fn searching_the_web_is_going_online() {
    assert_eq!(Tool::of(Need::WebSearch), Some(Tool::GoOnline));
    assert_eq!(Tool::of(Need::ToolLoop), None);
}

/// 口味经验进不了找错和判定，绕几道转述也一样；写推荐语、提问可以用。
#[test]
fn taste_stays_out_of_finding_and_judging() {
    let taste = Tags::of([Tag::TasteExperience]);
    let retold = carried(&[&Tags::after_model(&[&taste])]);
    let leak = Err(Refused {
        denial: Denial::TasteLeak,
        why: None,
    });
    let finds = [
        WorkKind::LocalCheck,
        WorkKind::Recheck,
        WorkKind::CloseCheck,
        WorkKind::Scan,
        WorkKind::SetStandard,
        WorkKind::DeepRead,
        WorkKind::BuildArchive,
        WorkKind::Reconcile,
        WorkKind::FactCheck,
        WorkKind::CompareDocument,
        WorkKind::CompareVolumes,
        WorkKind::SampleReview,
        WorkKind::SeriesArchive,
    ];
    let judges = [
        Operator::LlmJudgeBatch,
        Operator::CheckLocalRules,
        Operator::CheckScoreCompute,
    ];
    for seen in [&taste, &retold] {
        for work in WorkKind::ALL {
            for op in Operator::ALL {
                let blocked = finds.contains(&work) || judges.contains(&op);
                let expected = if blocked { leak.clone() } else { Ok(()) };
                let allowed = taste_allowed(work, op, &[], &[&Tags::of([]), seen]);
                assert_eq!(allowed, expected, "{work:?} 用 {op:?}");
            }
        }
    }
    let clean = Tags::of([Tag::Untrusted, Tag::NoSpoiler]);
    let judge = Operator::LlmJudgeBatch;
    let allowed = taste_allowed(WorkKind::CloseCheck, judge, &[], &[&clean]);
    assert_eq!(allowed, Ok(()));
}
