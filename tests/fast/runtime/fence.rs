//! 不准做的、不该带的：一条也不登记，也说得出为什么。

use ai7_protocol::{
    ops::settings::Track,
    work::{
        order::{GapWhy, Need, Work, WorkKind, WorkOrder},
        status::Denial,
        terms::{Artifact, Channel, Operator, Tag, Tags},
    },
};
use ai7_runtime::{
    exit::{self, Content},
    gate::Tool,
    guard::{Answered, Piece},
};

use super::desk::{Desk, denied, go, through};

/// 把问模型的那一步换成这个算子。
fn using(order: &mut WorkOrder, op: Operator) {
    order
        .steps
        .iter_mut()
        .find(|one| one.id == "find")
        .unwrap()
        .op = op;
}

#[track_caller]
fn why(answered: Answered<impl std::fmt::Debug>) -> Option<GapWhy> {
    match answered {
        Answered::Refused { refused, .. } => refused.why,
        other => panic!("该拦下：{other:?}"),
    }
}

/// 没有带标准的几类工作，判断对错、交发现的四个算子一律不给用，哪怕签名放行。
#[test]
fn work_without_a_standard_never_judges_or_reports_findings() {
    let desk = Desk::new();
    let line = through("甲模型");
    let content = |kind| Content {
        kind,
        body: "[]",
        version: desk.version,
        replaces: false,
    };
    for work in [
        Work::SetStandard {},
        Work::BuildArchive {},
        Work::RewriteComments {},
        Work::DerivedDocument {},
        Work::Plan {},
    ] {
        let change = |order: &mut WorkOrder| {
            order.work = work.clone();
            using(order, Operator::LlmJudgeBatch);
        };
        let order = desk.open_as(1, change);
        let piece = desk.whole(&order);
        assert_eq!(
            denied(desk.register(&piece, &line)),
            Denial::OpNotAllowed,
            "{work:?}"
        );
        let store = desk.store();
        let reader = store.read().unwrap();
        for (op, kind) in [
            (Operator::EmitMarks, Artifact::FindingList),
            (Operator::EmitScoreEvidence, Artifact::ScoreEvidence),
        ] {
            let refused = exit::allow(&reader, &order, op, &[content(kind)])
                .unwrap()
                .unwrap_err();
            assert_eq!(refused.denial, Denial::WriteNotAllowed, "{work:?} {op:?}");
        }
        let checks = exit::allow(&reader, &order, Operator::CheckLocalRules, &[]).unwrap();
        assert_eq!(checks.unwrap_err().denial, Denial::OpNotAllowed, "{work:?}");
    }
    assert_eq!(desk.count("SELECT count(*) FROM attempts"), 0);
}

/// 不调模型的步骤没有要发的；单子里没有的步骤，是调用方写错了。
#[test]
fn only_the_steps_that_ask_a_model_get_a_permit() {
    let desk = Desk::new();
    let line = through("甲模型");
    let fetch = |order: &mut WorkOrder| using(order, Operator::FetchParagraphs);
    let piece = desk.whole(&desk.open_as(1, fetch));
    assert_eq!(denied(desk.register(&piece, &line)), Denial::OpNotAllowed);
    let mut unknown = desk.whole(&desk.open(1));
    unknown.step = "没有这一步".into();
    desk.try_register(&unknown, &line).unwrap_err();
}

/// 要多轮取材料、要联网的，线路没有就直说，不自动换；官方客户端说自己会也不行。
#[test]
fn a_route_without_the_ability_is_told_not_swapped() {
    let desk = Desk::new();
    let line = through("甲模型");
    let needy = |order: &mut WorkOrder| {
        order
            .steps
            .iter_mut()
            .find(|one| one.id == "find")
            .unwrap()
            .needs = vec![Need::ToolLoop];
    };
    let piece = desk.whole(&desk.open_as(1, needy));
    let missing = Some(GapWhy::ToolMissing {
        need: Need::ToolLoop,
    });
    assert_eq!(why(desk.register(&piece, &line)), missing);
    let mut client = line.clone();
    client.route.track = Track::OfficialClient;
    client.can = vec![Need::ToolLoop, Need::WebSearch];
    assert_eq!(why(desk.register(&piece, &client)), missing);
    let mut able = line;
    able.can = vec![Need::ToolLoop];
    let _ = go(desk.register(&piece, &able));
}

/// 读过外来文字的，不给外发、联网、写库的工具；口味进不了找错；对外的不带内部意见。
#[test]
fn materials_that_do_not_belong_stop_the_step() {
    let desk = Desk::new();
    let line = through("甲模型");
    let piece = |tags: Tags| Piece {
        seen: vec![Tags::of([Tag::ManuscriptExact]), tags],
        ..desk.whole(&desk.open(1))
    };
    let foreign = |tool| Piece {
        tools: vec![tool],
        // 转述过的照样带着。
        ..piece(Tags::after_model(&[&Tags::of([
            Tag::Untrusted,
            Tag::ExternalSafe,
        ])]))
    };
    for tool in [Tool::SendOut, Tool::GoOnline, Tool::Write] {
        assert_eq!(
            denied(desk.register(&foreign(tool), &line)),
            Denial::UntrustedInput
        );
    }
    // 这一步自己要联网的，也一样。
    let mut online = foreign(Tool::Read);
    online.order = desk.open_as(1, |order| {
        let step = order.steps.iter_mut().find(|one| one.id == "find").unwrap();
        step.needs = vec![Need::WebSearch];
    });
    let mut able = line.clone();
    able.can = vec![Need::WebSearch];
    assert_eq!(
        denied(desk.register(&online, &able)),
        Denial::UntrustedInput
    );
    let taste = piece(Tags::of([Tag::TasteExperience]));
    assert_eq!(denied(desk.register(&taste, &line)), Denial::TasteLeak);

    let to = |channel| {
        move |order: &mut WorkOrder| {
            order.work = Work::DerivedDocument {};
            order.channel = channel;
            using(order, Operator::LlmRunSkill);
        }
    };
    for (channel, tag) in [
        (Channel::External, Tag::InternalOnly),
        (Channel::External, Tag::NoSpoiler),
        (Channel::Author, Tag::InternalOnly),
        (Channel::Tool, Tag::InternalOnly),
    ] {
        let safe = Tags::of([Tag::ExternalSafe]);
        let mut piece = desk.whole(&desk.open_as(1, to(channel)));
        piece.seen = vec![safe.clone(), safe.with(tag)];
        assert_eq!(
            denied(desk.register(&piece, &line)),
            Denial::ChannelBlocked,
            "{channel:?}"
        );
    }
    assert_eq!(desk.count("SELECT count(*) FROM attempts"), 0);
    let _ = go(desk.register(&foreign(Tool::Read), &line));
}

/// 要用的书不在授权里、开工以后授权改了、换了一稿：旧结果也不能用。
#[test]
fn a_changed_grant_stops_both_reuse_and_sending() {
    let desk = Desk::new();
    let line = through("甲模型");
    desk.done(&desk.whole(&desk.open(1)), &line);
    for (change, denial) in [
        ("grant_epoch = 2", Denial::GrantChanged),
        (
            "state = 'interrupted', page = 'needs_editor'",
            Denial::GrantChanged,
        ),
        (
            "frozen = json_object('scope', json('[]'))",
            Denial::OutsideGrant,
        ),
    ] {
        let piece = desk.whole(&desk.open(1));
        let task = piece.order.task;
        desk.sql(&format!(
            "DROP TRIGGER IF EXISTS tasks_keep; UPDATE tasks SET {change} WHERE id = '{task}'"
        ));
        assert_eq!(denied(desk.look(&piece, &line)), denial, "{change}");
        assert_eq!(denied(desk.register(&piece, &line)), denial, "{change}");
    }
    // 这一张单取消了，这一步做完了。
    for (table, state) in [("work_orders", "cancelled"), ("run_steps", "cancelled")] {
        let piece = desk.whole(&desk.open(1));
        let task = piece.order.task;
        desk.sql(&format!(
            "UPDATE {table} SET state = '{state}' WHERE task = '{task}'"
        ));
        assert_eq!(
            denied(desk.register(&piece, &line)),
            Denial::GrantChanged,
            "{table}"
        );
    }
    let piece = desk.whole(&desk.open(1));
    desk.save_version();
    desk.sql(&format!(
        "INSERT INTO rounds (id, manuscript, number, content) VALUES
            ('{}', '稿0', 2, '{}')",
        ai7_protocol::ids::RoundId::random(),
        desk.version
    ));
    assert_eq!(
        why(desk.look(&piece, &line)),
        Some(GapWhy::DraftReplaced {})
    );
    assert_eq!(WorkKind::CloseCheck, piece.order.work.kind());
}
