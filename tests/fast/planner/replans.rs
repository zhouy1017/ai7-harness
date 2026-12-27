//! 重排：只有四种情况，不动发出去的和做完的；没有进展先提醒，再重排，第三次停下。

use ai7_agent::planner::{Basis, Lack, OpenGap, Ref};
use ai7_protocol::work::{
    order::{Gap, GapWhy},
    status::{Refusal, ReplanWhy},
};

use super::*;

/// 三章各查一遍，再核对，核对完写报告。
fn started() -> Room {
    let mut room = Room::new(&["查前三章，写份报告。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E1"),
        order("c", "close-check", "ch3", "E1"),
        after("d", "reconcile", "book", "E1", &["a", "b"]),
        after("r", "report", "book", "E1", &["d"]),
    ]));
    room.finish("a");
    room.run("b", 0);
    room
}

fn stop(room: &mut Room, key: &str, why: GapWhy) {
    let old = room.order(key);
    old.begun = true;
    old.status.state = TaskState::Interrupted;
    old.status.why = Some(why);
}

fn refs(room: &Room, key: &str) -> Vec<Ref> {
    let refs = &room.basis.refs[&OrderKey(key.into())];
    refs.iter().copied().collect()
}

/// 照计划往下做的时候，什么也不用动。
#[test]
fn nothing_happens_while_the_plan_holds() {
    let mut room = started();
    assert_eq!(room.look(), Look::default());
    room.finish("b");
    // 做完但有缺口的不算停放。
    let c = room.order("c");
    c.begun = true;
    c.status.state = TaskState::DoneWithGaps;
    c.status.why = Some(GapWhy::QuoteNotFound {});
    assert_eq!(room.look(), Look::default());
}

/// 停放的单后面有单等着才重排；等额度、存不下的处理完还会接着做，不算。
#[test]
fn a_parked_order_that_blocks_others_replans() {
    for (key, why, replan) in [
        ("b", GapWhy::SameError {}, true),
        ("b", GapWhy::NoModel {}, true),
        ("b", GapWhy::BadAnswer {}, true),
        // 没有单等着 c。
        ("c", GapWhy::SameError {}, false),
        (
            "b",
            GapWhy::Refused {
                refusal: Refusal::RateLimited,
            },
            false,
        ),
        (
            "b",
            GapWhy::Refused {
                refusal: Refusal::BalanceExhausted,
            },
            false,
        ),
        ("b", GapWhy::ModelMissing {}, false),
        ("b", GapWhy::StorageFailed {}, false),
    ] {
        let mut room = started();
        stop(&mut room, key, why.clone());
        let expected: &[_] = if replan { &[ReplanWhy::Blocked] } else { &[] };
        assert_eq!(room.look().replan, expected, "{key} {why:?}");
    }
    for state in [TaskState::Failed, TaskState::Cancelled] {
        let mut room = started();
        room.order("b").status.state = state;
        assert_eq!(room.look().replan, [ReplanWhy::Blocked], "{state:?}");
    }
}

/// 为停放的单重排过一次，同一张不再叫重排。
#[test]
fn the_same_stop_does_not_replan_twice() {
    let mut room = started();
    stop(&mut room, "b", GapWhy::SameError {});
    let plan = room.plan(json!([
        order("d-2", "reconcile", "book", "E1"),
        after("r-2", "report", "book", "E1", &["a", "d-2"]),
    ]));
    assert_eq!(plan.basis.replanned, [ReplanWhy::Blocked]);
    let gone: Vec<_> = plan.withdrawn.iter().map(|key| key.0.as_str()).collect();
    assert_eq!(gone, ["c", "d", "r"]);
    let waiting = room.order("d").order.clone();
    room.keep(plan);
    assert_eq!(room.look(), Look::default());
    // 作废的那张还没有收掉，还挂着等 b，也不为它再排一次。
    let mut left = room.order("d-2").clone();
    left.order = waiting;
    room.orders.push(left);
    assert_eq!(room.look(), Look::default());
    room.orders.pop();
    // 换一张停放了，再重排。
    stop(&mut room, "d-2", GapWhy::NoModel {});
    assert_eq!(room.look().replan, [ReplanWhy::Blocked]);
}

/// 新的没有定的事：计划里没有人会去定的才重排；已经排了核对、说的又在它的范围里的不用。
#[test]
fn a_new_question_outside_the_plan_replans() {
    let two = [span((2, 0), (2, 3)), span((7, 0), (7, 3))];
    let mut room = started();
    room.wonder(1, &two, Some("a"));
    assert_eq!(room.look(), Look::default(), "跨章核对会去定");
    // 核对这一张自己查出来的，没有人再去定。
    room.questions[0].by = Some(OrderKey("d".into()));
    assert_eq!(room.look().replan, [ReplanWhy::NewQuestions]);
    // 没有写在哪一处的，说不准归谁。
    room.questions[0].by = None;
    room.questions[0].at.clear();
    assert_eq!(room.look().replan, [ReplanWhy::NewQuestions]);
    // 核对已经做完了，来不及。
    room.questions[0].at = two.to_vec();
    room.finish("b");
    room.finish("d");
    assert_eq!(room.look().replan, [ReplanWhy::NewQuestions]);

    // 照着它重排过，就不再是新的，哪怕模型没有接。
    let mut again = room.with(json!([after("r-2", "report", "book", "E1", &["d"])]));
    assert_eq!(again.basis.replanned, [ReplanWhy::NewQuestions]);
    assert_eq!(again.look(), Look::default());
    again.wonder(2, &two, Some("a"));
    assert_eq!(again.look().replan, [ReplanWhy::NewQuestions]);
}

/// 编辑加了一条、改了一条、撤回一条，都重排；重排完就不再叫。
#[test]
fn a_changed_request_replans() {
    let mut room = started();
    room.say("标点也看看。");
    assert_eq!(room.look().replan, [ReplanWhy::RequestChanged]);
    let left = room.refused(json!([]));
    assert_eq!(left, [("E_REQUEST_LEFT_OUT", "orders".to_owned())]);
    let mut room = room.with(json!([order("e", "scan", "book", "E1 E2")]));
    assert_eq!(room.look(), Look::default());

    room.requests[1].withdrawn = true;
    assert_eq!(room.look().replan, [ReplanWhy::RequestChanged]);
    let mut room = room.with(json!([order("f", "scan", "ch3", "E1")]));
    assert_eq!(room.look(), Look::default());

    // 还没重排就又撤回的，等于没有说过。
    room.say("算了，标点不看。");
    room.requests[2].withdrawn = true;
    assert_eq!(room.look(), Look::default());

    // 改口：撤回一条，另说一条，条数没有变也算改了。
    room.requests[0].withdrawn = true;
    room.say("只查第三章，不用写报告。");
    assert_eq!(room.look().replan, [ReplanWhy::RequestChanged]);
}

/// 重排不动在做的和做完的；没开始的全作废；新单不同名，也不能换个名字重做一遍。
#[test]
fn a_replan_leaves_what_has_begun_alone() {
    let mut room = started();
    room.say("第四章也查。");
    let kept: Vec<_> = room.orders[..2]
        .iter()
        .map(|old| old.order.clone())
        .collect();
    let before = [refs(&room, "a"), refs(&room, "b")];

    for (orders, code) in [
        // 和旧单同名，没开始的也不行。
        (
            json!([order("a", "close-check", "ch4", "E2")]),
            "E_DUP_ORDER_KEY",
        ),
        (
            json!([order("c", "close-check", "ch4", "E2")]),
            "E_DUP_ORDER_KEY",
        ),
        // 等一张作废了的。
        (
            json!([after("x", "close-check", "ch4", "E2", &["c"])]),
            "E_DEPENDS_ON",
        ),
    ] {
        let found = room.refused(orders.clone());
        assert_eq!(found[0].0, code, "{orders}");
    }
    let fourth = || order("x", "close-check", "ch4", "E2");
    for (what, again) in [
        ("做过的", order("y", "close-check", "ch1", "E1")),
        ("在做的", order("y", "close-check", "ch2", "E1")),
    ] {
        let found = room.refused(json!([fourth(), again]));
        assert_eq!(found[0].0, "E_REPEATED", "{what}");
    }
    // 做完的那张忘了记“开始过”，也一样。
    room.order("a").begun = false;
    let again = order("y", "close-check", "ch1", "E1");
    assert_eq!(room.refused(json!([fourth(), again]))[0].0, "E_REPEATED");
    // 换一种做法、换一处，都行。
    room.plan(json!([fourth(), order("y", "deep-read", "ch1", "E1")]));
    let plan = room.plan(json!([
        fourth(),
        after("c-2", "close-check", "ch3", "E1", &["a", "b"]),
    ]));
    assert_eq!(plan.ended, []);
    room.keep(plan);
    assert!(unchanged(&kept, &room));
    assert_eq!(room.orders.len(), 4);
    assert_eq!([refs(&room, "a"), refs(&room, "b")], before);
    // 编辑新提的要求，可以叫人把查过的再查一遍。
    room.say("第一章再查一遍。");
    room.plan(json!([
        order("a-2", "close-check", "ch1", "E3"),
        order("x-2", "close-check", "ch4", "E2"),
    ]));
}

/// 还在写同一片档案的，新单要等它。
#[test]
fn a_new_order_waits_for_the_one_still_writing() {
    let mut room = Room::new(&["记档案。"]).with(json!([order("a", "archive", "book", "E1")]));
    room.run("a", 0);
    room.say("第一章的档案重记。");
    let found = room.refused(json!([order("b", "archive", "ch1", "E2")]));
    assert_eq!(found[0].0, "E_WRITE_CONFLICT");
    room.plan(json!([after("b", "archive", "ch1", "E2", &["a"])]));
}

/// 缺口可以补：只排没核的那几段，不算重做。
#[test]
fn a_gap_can_be_filled() {
    let mut room = started();
    let left = span((7, 0), (8, 10));
    stop(&mut room, "b", GapWhy::BadAnswer {});
    room.order("b").checked = vec![span((5, 0), (6, 10))];
    room.gaps = vec![OpenGap {
        order: OrderKey("b".into()),
        gap: Gap {
            step: Some("find".into()),
            spans: vec![left],
            why: GapWhy::BadAnswer {},
        },
    }];
    let target = room.places[2].target;
    room.places.push(place("gap-1", target, vec![left]));
    let found = room.refused(json!([order("b-2", "close-check", "ch2", "E1 G1")]));
    assert_eq!(found[0].0, "E_REPEATED", "整章再来一遍不行");
    // 只挑核过了的一截再来，也不行。
    let done = span((5, 0), (6, 2));
    room.places.push(place("part", target, vec![done]));
    let found = room.refused(json!([order("b-2", "close-check", "part", "E1")]));
    assert_eq!(found[0].0, "E_REPEATED");
    let plan = room.plan(json!([order("b-2", "close-check", "gap-1", "E1 G1")]));
    let one = &plan.orders[0].order;
    assert_eq!(one.spans, [left]);
    let why = "补 b 的缺口：答复不合格式，重问过一次还是不行";
    assert_eq!(one.why, why);
}

/// 停滞：1 提醒，2 重排，3 停下。提醒说得出核过了哪里、还剩什么没有定。
#[test]
fn no_progress_reminds_then_replans_then_stops() {
    let mut room = started();
    room.order("b").checked = vec![span((5, 0), (6, 10))];
    room.wonder(4, &[chapter(2)], Some("b"));
    room.basis.questions.insert(4);

    // 数是接过来的、自己还没有开始的，没有“上一批”可说。
    room.order("c").status.stalled = 1;
    room.run("b", 1);
    let first = room.look();
    let [remind] = &first.remind[..] else {
        panic!("提醒一次：{first:#?}")
    };
    assert_eq!((first.replan.len(), first.stop.len()), (0, 0));
    assert_eq!(remind.order.0, "b");
    for part in ["第 2 章第 1 段到第 2 段", "单号 b", "Q4 第 4 件没有定的事"] {
        assert!(remind.text.contains(part), "{}", remind.text);
    }

    room.run("b", 2);
    let second = room.look();
    assert_eq!(second.replan, [ReplanWhy::Stalled]);
    assert_eq!((second.remind.len(), second.stop.len()), (0, 0));

    room.run("b", 3);
    let third = room.look();
    let [halt] = &third.stop[..] else {
        panic!("停一支：{third:#?}")
    };
    assert_eq!((third.replan.len(), third.remind.len()), (0, 0));
    assert_eq!(halt.order.0, "b");
    let gap = Gap {
        step: None,
        spans: vec![span((7, 0), (8, 10))],
        why: GapWhy::NoProgress {},
    };
    assert_eq!(halt.gap, gap);
    // 等着它的、等着等它的一起停；不相干的 c 照做。
    let behind: Vec<_> = halt.behind.iter().map(|key| key.0.as_str()).collect();
    assert_eq!(behind, ["d", "r"]);

    // 停下以后，不再为它、也不为跟着停的几张重排；它接的要求算接过。
    stop(&mut room, "b", GapWhy::NoProgress {});
    for key in ["d", "r"] {
        let order = OrderKey("b".into());
        stop(&mut room, key, GapWhy::Blocked { order });
        room.order(key).begun = false;
    }
    assert_eq!(room.look(), Look::default());
    room.orders.retain(|old| old.order.key.0 != "a");
    assert!(room.plan(json!([])).orders.is_empty());
}

/// 停滞的单重排以后换新单接着做，数接着数：不再为同一支重排第二次，再没有进展就停。
#[test]
fn a_stalled_branch_replans_only_once() {
    let mut room = started();
    room.run("b", 2);
    room.order("b").checked = vec![span((5, 0), (5, 10))];
    room.say("第四章也查。");
    let orders = json!([
        order("b-2", "deep-read", "ch2", "E1"),
        order("c-2", "close-check", "ch3", "E1"),
        order("x", "close-check", "ch4", "E2"),
    ]);
    let plan = room.plan(orders);
    assert_eq!(plan.ended, [OrderKey("b".into())]);
    let continues = |key| &named(&plan, key).continues;
    assert_eq!(*continues("b-2"), [OrderKey("b".into())]);
    // 换成对着整本核对，也还是那一支；接的是它查出来的事，也是。
    room.wonder(9, &[chapter(2)], Some("b"));
    for refs in ["E1", "Q9"] {
        let wider = room.plan(json!([
            order("w", "reconcile", "book", refs),
            order("x", "close-check", "ch4", "E1 E2"),
        ]));
        let from = &named(&wider, "w").continues;
        assert_eq!(*from, [OrderKey("b".into())], "{refs}");
    }
    room.questions.clear();
    assert!(continues("c-2").is_empty() && continues("x").is_empty());
    let why = [ReplanWhy::RequestChanged, ReplanWhy::Stalled];
    assert_eq!(plan.basis.replanned, why);
    room.keep(plan);
    assert_eq!(room.look(), Look::default());

    // 还没有开始，又因为别的事重排了，也还是那一支。
    let again = room.plan(json!([
        order("b-3", "scan", "ch2", "E1"),
        order("x-2", "close-check", "ch4", "E2"),
    ]));
    let from = &named(&again, "b-3").continues;
    assert_eq!(*from, [OrderKey("b-2".into())]);
    assert_eq!(named(&again, "x-2").continues, []);

    // 停滞的旧单还没收完尾，也不为它再排一次。
    let state = &mut room.order("b").status.state;
    let ended = std::mem::replace(state, TaskState::Running);
    assert_eq!(room.look(), Look::default());
    room.order("b").status.state = ended;

    // 接过来的 2 不再叫重排；到 3 就停。没有停滞过的 c-2 到 2 照样重排。
    room.run("b-2", 2);
    assert_eq!(room.look(), Look::default());
    room.run("c-2", 2);
    assert_eq!(room.look().replan, [ReplanWhy::Stalled]);
    room.run("c-2", 0);
    room.run("b-2", 3);
    let look = room.look();
    assert_eq!((look.replan.len(), look.stop.len()), (0, 1));

    // 停下以后，新计划也不能换个名字从零再来。
    stop(&mut room, "b-2", GapWhy::NoProgress {});
    room.say("标点也看看。");
    let next = json!([
        order("b-3", "scan", "ch2", "E1"),
        order("y", "reconcile", "ch2", "E1 E3"),
        order("z", "close-check", "ch4", "E2"),
    ]);
    let plan = room.plan(next);
    let from: Vec<_> = named(&plan, "b-3").continues.iter().collect();
    assert_eq!(from, [&OrderKey("b-2".into())]);
    // 编辑新提的要求，重新数起。
    assert_eq!(named(&plan, "y").continues, []);
}

/// 编辑自己取消的，不逼着再排一遍；没做成的还要有人接。
#[test]
fn what_the_editor_cancelled_is_not_planned_again() {
    for (state, asked_again) in [(TaskState::Cancelled, false), (TaskState::Failed, true)] {
        let mut room = Room::new(&["查第一章。", "查第二章。"]).with(json!([
            order("a", "close-check", "ch1", "E1"),
            order("b", "close-check", "ch2", "E2"),
        ]));
        room.finish("a");
        room.order("b").status.state = state;
        room.say("查第三章。");
        let outcome = room.check(json!([order("c", "close-check", "ch3", "E3")]));
        let refused = matches!(outcome, Outcome::SendBack { .. });
        assert_eq!(refused, asked_again, "{outcome:#?}");
    }
}

/// 停滞的旧单不会再往下做，新单不能等它，也不能照原样再来一遍没有核出来的那几段。
#[test]
fn a_stalled_order_is_over() {
    let mut room = started();
    room.run("b", 2);
    let found = room.refused(json!([after("x", "report", "book", "E1", &["b"])]));
    assert_eq!(found[0].0, "E_DEPENDS_ON");
    let found = room.refused(json!([order("x", "close-check", "ch2", "E1")]));
    assert_eq!(found[0].0, "E_REPEATED");
}

/// 为了答新的未决项，换一批词再找不算重做；词没有换的算。
#[test]
fn a_new_question_allows_a_new_search() {
    let scan = |key: &str, words: Value, refs: &str| {
        let mut order = order(key, "scan", "book", refs);
        order["params"] = json!({"words": {"words": words}});
        order
    };
    let mut room = Room::new(&["灯是谁修的？"]).with(json!([scan("a", json!(["灯"]), "E1")]));
    room.finish("a");
    let again = room.refused(json!([scan("b", json!(["灯泡"]), "E1")]));
    assert_eq!(again[0].0, "E_REPEATED", "没有新的事由，换词也是重做");
    room.wonder(1, &[chapter(2)], Some("a"));
    let again = room.refused(json!([scan("b", json!(["灯"]), "Q1")]));
    assert_eq!(again[0].0, "E_REPEATED");
    let plan = room.plan(json!([scan("b", json!(["灯泡"]), "Q1")]));
    assert_eq!(plan.orders[0].order.why, "第 1 件没有定的事");
}

/// 说过做不到的，下次重排模型忘了写也还在；有能力了、有单接了、编辑撤回了才去掉。
#[test]
fn what_could_not_be_done_is_not_forgotten() {
    let lack = Lack {
        need: Some(Need::WebSearch),
        what: "web_search".into(),
        why: "要查这首诗的出处".into(),
        refs: [Ref::Request(2)].into(),
    };
    let mut room = Room::new(&["查全书。", "这首诗是谁写的？"]);
    room.can.remove(&Need::WebSearch);
    room.basis.lacks = vec![lack.clone()];
    room.basis.requests = room.requests.clone();
    let orders = || json!([order("a", "close-check", "book", "E1")]);
    assert_eq!(room.plan(orders()).basis.lacks, [lack]);
    let both = json!([order("a", "close-check", "book", "E1 E2")]);
    assert_eq!(room.plan(both).basis.lacks, []);
    room.can.insert(Need::WebSearch);
    let left = room.refused(orders());
    assert_eq!(left[0].0, "E_REQUEST_LEFT_OUT", "有能力了，就得去做");
    room.requests[1].withdrawn = true;
    room.can.remove(&Need::WebSearch);
    assert_eq!(room.plan(orders()).basis.lacks, []);
}

/// 计划照什么排的，存进库里再取出来一字不差。
#[test]
fn what_a_plan_was_based_on_survives_the_store() {
    let mut room = started();
    room.run("b", 2);
    room.wonder(1, &[chapter(1)], Some("a"));
    let plan = room.plan(json!([order("b-2", "deep-read", "ch2", "E1 Q1")]));
    let text = serde_json::to_string(&plan.basis).unwrap();
    assert_eq!(serde_json::from_str::<Basis>(&text).unwrap(), plan.basis);
    assert!(text.contains(r#""b-2":["E1","Q1"]"#), "{text}");
}
