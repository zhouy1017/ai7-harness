use ai7_protocol::{
    ids::{FindingId, RoundId, TaskId},
    ops::findings::{Finding, FindingCategory, FindingFate, FindingView, Sureness},
    work::{
        order::{GapWhy, Need, WorkKind},
        status::Denial,
        terms::{Channel, Operator, Tag, Tags},
    },
};

use crate::gate::{
    Refused, Tool, carried, channel_allowed, for_author, taste_allowed, tool_allowed,
};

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
                    why: Some(GapWhy::ForeignText {}),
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
        why: Some(GapWhy::PersonalTaste {}),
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

/// 几份原文由程序拼成一份，就不再是稿件里的哪一处了，不能再当原文引。
#[test]
fn originals_put_together_are_not_an_original() {
    let exact = Tags::of([Tag::ManuscriptExact]);
    assert!(!carried(&[&exact, &exact]).has(Tag::ManuscriptExact));
    assert!(!carried(&[&exact]).has(Tag::ManuscriptExact));
}

/// 只给内部看的进不了给作者的、对外的和工具；对外的还不能泄底，也不能是没有说过能给外面看的。
#[test]
fn each_way_out_takes_only_what_may_go_there() {
    let safe = Tags::of([Tag::ExternalSafe]);
    let every = [
        (Channel::Internal, [true, true, true]),
        (Channel::Author, [false, true, true]),
        (Channel::Tool, [false, true, true]),
        (Channel::External, [false, false, false]),
    ];
    for (channel, expected) in every {
        let bad = [
            safe.clone().with(Tag::InternalOnly),
            safe.clone().with(Tag::NoSpoiler),
            Tags::of([Tag::ManuscriptExact]),
        ];
        for (one, fits) in bad.iter().zip(expected) {
            let allowed = channel_allowed(channel, &[&safe, one]);
            assert_eq!(allowed.is_ok(), fits, "{channel:?} {one:?}");
        }
        assert_eq!(channel_allowed(channel, &[&safe]), Ok(()));
        assert_eq!(channel_allowed(channel, &[]), Ok(()));
    }
}

/// 写“给作者的提纲”：只有要和作者谈的能拆，把握、依据、复审和内部理由都留在里面，标签一张不摘。
#[test]
fn only_what_is_for_the_author_is_told() {
    let mut finding = finding();
    let own = Tags::of([Tag::Untrusted, Tag::DerivedSummary]);
    assert_eq!(for_author(&finding, &own), None);
    finding.views.push(FindingView::WithAuthor);
    let split = for_author(&finding, &own).unwrap();
    let told = serde_json::to_string(&split.told).unwrap();
    let inside = serde_json::to_string(&split.inside).unwrap();
    for (word, may) in [
        ("两处说法不一", true),
        ("改成初七", true),
        ("凭的是内部手册", false),
        ("编辑私下说的", false),
    ] {
        assert_eq!(told.contains(word), may, "{word}");
        assert_eq!(inside.contains(word), !may, "{word}");
    }
    assert!(!told.contains("sureness") && !told.contains("recheck"));
    assert_eq!(split.told_tags, own);
    assert_eq!(
        channel_allowed(Channel::Author, &[&split.told_tags]),
        Ok(())
    );
    assert_eq!(split.inside_tags, own.clone().with(Tag::InternalOnly));
    channel_allowed(Channel::Author, &[&split.inside_tags]).unwrap_err();
    // 本来就沾了内部材料的，拆出来的也还是。
    let split = for_author(&finding, &split.inside_tags.clone()).map(|one| one.told_tags);
    channel_allowed(Channel::Author, &[&split.unwrap()]).unwrap_err();
}

fn finding() -> Finding {
    Finding {
        id: FindingId::random(),
        task: TaskId::random(),
        category: FindingCategory::Timeline,
        views: vec![FindingView::ByChapter],
        chapter: None,
        seen: None,
        related: vec![],
        reason: "两处说法不一".into(),
        fix: Some("改成初七".into()),
        basis: Some("凭的是内部手册".into()),
        standard: None,
        sureness: Sureness::Certain,
        low: true,
        batch: false,
        recheck: None,
        fate: FindingFate::Open,
        mark: None,
        mark_state: None,
        merged_into: None,
        fate_reason: Some("编辑私下说的".into()),
        standing: None,
        model: None,
        round: RoundId::random(),
        found_at: 0,
    }
}
