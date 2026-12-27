//! 重排：只有四种情况，不动发出去的和做完的；没有进展先提醒，再重排，第三次停下。

use ai7_agent::planner::{Basis, Lack, Ref, first_standard};
use ai7_protocol::work::{
    order::GapWhy,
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

/// 这张单答坏了、被拦下了：没核的写成缺口，排在后面。
fn give_up(room: &mut Room, key: &str, why: GapWhy) {
    stop(room, key, why.clone());
    leave(room, key, why);
}

/// 把这张单没核的写成缺口。
fn leave(room: &mut Room, key: &str, why: GapWhy) {
    let old = &room.order(key).order;
    let (order, spans) = (old.key.clone(), old.spans.clone());
    let step = None;
    let gap = Gap { step, spans, why };
    room.gaps.push(OpenGap { order, gap });
}

/// 照看出来的停下：没有进展的那几张，和等着它们、还没有做过的。返回停了哪几支。
fn halt(room: &mut Room) -> Vec<String> {
    let halts = room.look().stop;
    for halt in &halts {
        give_up(room, &halt.order.0, GapWhy::NoProgress {});
        for key in &halt.behind {
            let order = halt.order.clone();
            let begun = room.order(&key.0).begun;
            give_up(room, &key.0, GapWhy::Blocked { order });
            room.order(&key.0).begun = begun;
        }
    }
    halts.into_iter().map(|one| one.order.0).collect()
}

/// 这张新单接着哪几张没有进展的做。
#[track_caller]
fn goes_on(room: &Room, orders: &Value, key: &str) -> Vec<String> {
    let plan = room.plan(orders.clone());
    let from = named(&plan, key).continues.iter();
    from.map(|key| key.0.clone()).collect()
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

/// 核对管不到的地方冒出来的事，没有人会去定，要重排。
#[test]
fn a_question_out_of_reach_replans() {
    let reread = vec![
        text(),
        model("judge", Operator::LlmRunSkill, "对着原文核对"),
        step("save", Operator::EmitMarks),
    ];
    for (name, scope) in [("reconcile", "ch1"), ("reread", "ch1 ch2")] {
        let mut room = Room::new(&["核对前面几章。"]);
        let again = fragment("reread", WorkKind::Reconcile, reread.clone());
        room.fragments.push(again);
        let mut room = room.with(json!([order("a", name, scope, "E1")]));
        for (at, replan) in [
            (vec![chapter(1)], false),
            (vec![chapter(4)], true),
            (vec![chapter(1), chapter(4)], true),
        ] {
            room.questions.clear();
            room.wonder(1, &at, None);
            let expected: &[_] = if replan {
                &[ReplanWhy::NewQuestions]
            } else {
                &[]
            };
            assert_eq!(room.look().replan, expected, "{name} {at:?}");
        }
    }
}

/// 没有排过计划的不叫重排，第一次排出来的也不写成重排过；先定了标准再排的也一样。
#[test]
fn the_first_plan_is_not_a_replan() {
    let first = |room: &mut Room| {
        room.wonder(1, &[chapter(2)], None);
        assert_eq!(room.look(), Look::default());
        let plan = room.plan(json!([order("a", "close-check", "book", "E1")]));
        assert_eq!(plan.basis.replanned, []);
        room.keep(plan);
        assert_eq!(room.look(), Look::default());
        let card = super::cards::page(room);
        assert!(!card.contains("上次重排"), "{card}");
        room.say("标点也看看。");
        assert_eq!(room.look().replan, [ReplanWhy::RequestChanged]);
    };
    first(&mut Room::new(&["查全书。"]));

    let mut room = Room::new(&["查全书。"]);
    let standard = room.standard.take();
    let set = first_standard(&room.desk()).unwrap();
    room.orders.push(existing(set));
    // 定标准的那一张也数停滞：该提醒、该停下的照旧，只是没有计划可重排。
    for (stalled, remind, stop) in [(1, 1, 0), (2, 0, 0), (3, 0, 1)] {
        room.run("standard", stalled);
        let look = room.look();
        let told = (look.remind.len(), look.stop.len(), look.replan.len());
        assert_eq!(told, (remind, stop, 0), "{stalled}");
    }
    room.finish("standard");
    room.standard = standard;
    first(&mut room);

    // 编辑一句话也没有说过的，排过以后说了，也是改了要求。
    let mut room = Room::new(&[]);
    room.wonder(1, &[chapter(2)], None);
    let mut room = room.with(json!([order("a", "scan", "ch2", "Q1")]));
    room.say("标点也看看。");
    assert_eq!(room.look().replan, [ReplanWhy::RequestChanged]);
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

/// 作废的单不用再给回来，名字也永远不能再用：库里删不掉它。状态卡写明用过哪些，免得撞上。
#[test]
fn a_withdrawn_name_is_never_used_again() {
    let mut room = Room::new(&["查前三章。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E1"),
        order("c", "close-check", "ch3", "E1"),
    ]));
    room.finish("a");
    let next = |time: u32, refs: &str| {
        json!([
            order(&format!("b-{time}"), "close-check", "ch2", refs),
            order(&format!("c-{time}"), "close-check", "ch3", refs),
        ])
    };
    room.say("标点也看看。");
    let mut room = room.with(next(2, "E1 E2"));
    room.say("人名也看看。");
    for used in ["b", "c", "b-2", "c-2"] {
        let mut orders = next(3, "E1 E2 E3");
        orders[0]["key"] = json!(used);
        let at = format!("orders[0]（“{used}”）.key");
        assert_eq!(room.refused(orders), [("E_DUP_ORDER_KEY", at)]);
    }
    let mut room = room.with(next(3, "E1 E2 E3"));
    room.say("数字也看看。");
    let room = room.with(next(4, "E1 E2 E3 E4"));
    assert_eq!(room.orders.len(), 3);
    assert_eq!(room.look(), Look::default());
    let card = super::cards::page(&room);
    assert!(card.contains("b、b-2、b-3、c、c-2、c-3"), "{card}");
    assert!(card.contains("共 3 张单，没开始 2，做完 1"), "{card}");
}

/// 一条要求只有没开始的单接着，那张作废了，就要有人另接：不然编辑的话悄悄丢了。
#[test]
fn a_request_does_not_leave_with_a_withdrawn_order() {
    let mut room = Room::new(&["查第一章。", "查第二章。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E2"),
    ]));
    room.finish("a");
    room.say("查第三章。");
    let found = problems(room.check(json!([order("c", "close-check", "ch3", "E3")])));
    let found: Vec<_> = found.iter().map(|one| (one.code, &*one.why)).collect();
    let why = "编辑的要求 E2 没有一张单接着";
    assert_eq!(found, [("E_REQUEST_LEFT_OUT", why)]);
}

/// 等额度的处理完自己会接着做：可以等它，不能把它的活另排一遍，它接的要求也算有人接。
#[test]
fn an_order_waiting_for_quota_is_still_going() {
    let mut room = Room::new(&["查第一章。", "查第二章。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E2"),
    ]));
    room.finish("a");
    let refusal = Refusal::WindowExhausted;
    stop(&mut room, "b", GapWhy::Refused { refusal });
    room.say("都查完了写份报告。");
    let plan = room.plan(json!([after("r", "report", "book", "E3", &["a", "b"])]));
    assert_eq!((plan.withdrawn.len(), plan.ended.len()), (0, 0));
    let found = room.refused(json!([
        after("r", "report", "book", "E3", &["a", "b"]),
        order("b-2", "close-check", "ch2", "E2"),
    ]));
    assert_eq!(found[0].0, "E_REPEATED");
}

/// 在做的单会自己做完，还没有核到的一截也不用另排；多挂一条旧要求，也不算换了一件事。
#[test]
fn the_same_work_is_not_done_twice() {
    let mut room = started();
    room.order("b").checked = vec![span((5, 0), (6, 10))];
    let target = room.places[2].target;
    let rest = span((7, 0), (8, 10));
    room.places.push(place("rest", target, vec![rest]));
    let found = problems(room.check(json!([order("b-2", "close-check", "rest", "E1")])));
    assert_eq!(found[0].code, "E_REPEATED");
    assert!(!found[0].next.contains("还没核"), "{}", found[0].next);

    let mut room = Room::new(&["查第一章。", "找找写错的字。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("s", "scan", "ch1", "E1"),
        order("x", "close-check", "ch2", "E2"),
    ]));
    room.finish("a");
    room.finish("s");
    room.finish("x");
    // 收尾以前两次没有进展的，全核过了也还是做完。
    room.order("a").status.stalled = 2;
    let again = json!([order("a-2", "close-check", "ch1", "E1 E2")]);
    let found = problems(room.check(again));
    assert_eq!(found[0].code, "E_REPEATED");
    assert!(found[0].why.contains("做过"), "{}", found[0].why);
    // 专项做的就是编辑那句话，换了一句是另一件事。
    room.plan(json!([order("s-2", "scan", "ch1", "E1 E2")]));
}

/// 还在写同一片档案的，新单要等它：哪一张读正文、哪一张不读，谁大谁小，都一样。
#[test]
fn a_new_order_waits_for_the_one_still_writing() {
    let writing = |name: &str, scope: &str| {
        let mut room = Room::new(&["记档案。"]).with(json!([order("a", name, scope, "E1")]));
        room.run("a", 0);
        room.say("档案重记。");
        room
    };
    let archive = ("archive", "book");
    let reconcile = ("reconcile-and-keep", "ch1");
    for (old, name, scope) in [
        (archive, "archive", "ch1"),
        (archive, "reconcile-and-keep", "ch1"),
        (("archive", "ch1 ch2"), "reconcile-and-keep", "ch1"),
        (reconcile, "archive", "book"),
        (reconcile, "archive", "ch1 ch2"),
        (reconcile, "archive", "ch1"),
    ] {
        let room = writing(old.0, old.1);
        let found = room.refused(json!([order("b", name, scope, "E2")]));
        let [(code, _)] = found[..] else {
            panic!("{old:?} {name} {scope}：{found:?}")
        };
        assert_eq!(code, "E_WRITE_CONFLICT", "{old:?} {name} {scope}");
        room.plan(json!([after("b", name, scope, "E2", &["a"])]));
    }

    // 一章只有一条档案：各写它的一截，也是写同一条，要等。隔着章的不用。
    let mut room = Room::new(&["记档案。"]);
    let first = room.places[1].target;
    for (name, number) in [("head", 1), ("tail", 3)] {
        let part = span((number, 0), (number, 10));
        room.places.push(place(name, first, vec![part]));
    }
    let mut room = room.with(json!([order("a", "archive", "head", "E1")]));
    room.run("a", 0);
    room.say("档案重记。");
    let found = room.refused(json!([order("b", "archive", "tail", "E2")]));
    assert_eq!(found[0].0, "E_WRITE_CONFLICT");
    room.plan(json!([after("b", "archive", "tail", "E2", &["a"])]));
    room.plan(json!([order("b", "archive", "ch2", "E2")]));

    // 碰不到的不用等。
    let mut room = writing("reconcile-and-keep", "ch1");
    let apart = || json!([order("b", "archive", "ch2 ch3", "E2")]);
    room.plan(apart());
    // 那一章只给了剩下的几段，也还是按整章算。
    let whole = room.places.remove(1);
    let near = json!([order("b", "archive", "near", "E2")]);
    let part = place("part", whole.target, vec![span((1, 0), (1, 10))]);
    room.places.push(part);
    room.places
        .push(place("near", book(), vec![span((3, 0), (6, 10))]));
    assert_eq!(room.refused(near)[0].0, "E_WRITE_CONFLICT");
    room.plan(apart());
    // 说不出那一章在哪里的，当作碰得到。
    room.places.retain(|one| one.id != "part");
    assert_eq!(room.refused(apart())[0].0, "E_WRITE_CONFLICT");
    // 可是不是同一章，总归说得出。
    room.plan(json!([order("b", "reconcile-and-keep", "ch2", "E2")]));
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

/// 只写了补哪个缺口的，接的就是那张单原来接的：编辑的原话照带，撤回了的不带；换了单，要求也不算没人接。
#[test]
fn filling_a_gap_takes_over_what_was_asked() {
    let mut room = Room::new(&["细查第二章。", "人名别改。", "查全书。"]).with(json!([
        order("a", "deep-read", "book", "E3"),
        order("b", "close-check", "ch2", "E1 E2"),
    ]));
    room.finish("a");
    give_up(&mut room, "b", GapWhy::BadAnswer {});
    room.requests[1].withdrawn = true;
    let both = |refs: &str| {
        json!([
            order("b-2", "close-check", "ch2", refs),
            order("o", "scan", "ch1", "E1"),
        ])
    };
    for refs in ["G1", "E1 G1"] {
        let plan = room.plan(both(refs));
        let asked = named(&plan, "b-2").order.asked.as_deref();
        assert_eq!(asked, Some("细查第二章。"), "{refs}");
    }
    let mut room = room.with(both("G1"));
    assert_eq!(refs(&room, "b-2"), [Ref::Request(1)]);
    let page = super::cards::page(&room);
    let line = "- b-2｜分段细查（分段细查）｜第 2 章第 1 段到第 4 段｜接 E1｜没开始";
    assert!(page.contains(line), "{page}");
    // 它做完了，那条要求就有人接过。
    room.finish("b-2");
    room.say("标点也看看。");
    room.plan(json!([order("p", "scan", "book", "E4")]));
}

/// 一处也没有核成的，照缺口原样再排不算重做。停滞的、同样的错连着出的、编辑取消了的，不能照原样再来。
#[test]
fn an_order_that_checked_nothing_can_be_done_again() {
    use TaskState::{Cancelled, DoneWithGaps, Failed, Interrupted, Running};
    let ended = |key: &str, state, why: GapWhy, stalled| {
        let mut room = started();
        let old = room.order(key);
        old.begun = true;
        old.status.state = state;
        old.status.why = Some(why.clone());
        old.status.stalled = stalled;
        let spans = old.order.spans.clone();
        let order = OrderKey(key.into());
        let gap = Gap {
            step: None,
            spans,
            why,
        };
        room.gaps = vec![OpenGap { order, gap }];
        let target = room.places[2].target;
        room.places.push(place("gap-1", target, vec![chapter(2)]));
        room
    };
    let again = |refs| json!([order("b-2", "close-check", "gap-1", refs)]);
    for (state, why) in [
        (DoneWithGaps, GapWhy::BadAnswer {}),
        (DoneWithGaps, GapWhy::RolledBack {}),
        (Failed, GapWhy::BadAnswer {}),
        (Interrupted, GapWhy::NoModel {}),
        (Interrupted, GapWhy::Restored {}),
    ] {
        let mut room = ended("b", state, why.clone(), 0);
        let plan = room.plan(again("E1 G1"));
        assert_eq!(
            plan.orders[0].order.spans,
            [chapter(2)],
            "{state:?} {why:?}"
        );
        // 没有写是补哪个缺口的，还算重做；退回时说得出该怎么写。
        let found = problems(room.check(again("E1")));
        assert_eq!(found[0].code, "E_REPEATED", "{state:?} {why:?}");
        assert!(found[0].next.contains("gap_ref"), "{}", found[0].next);
        // 核过以后又记成缺口的，如技能退了版，就不算核过。
        room.order("b").checked = vec![chapter(2)];
        let plan = room.plan(again("E1 G1"));
        // 补的那一张也没有核成，缺口只剩它的：照样能再补。
        let mut twice = ended("b", state, why.clone(), 0);
        twice.keep(plan);
        twice.order("b").checked = vec![chapter(2)];
        let old = twice.order("b-2");
        old.begun = true;
        old.status.state = state;
        old.status.why = Some(why.clone());
        twice.gaps[0].order = OrderKey("b-2".into());
        twice.plan(json!([order("b-3", "close-check", "gap-1", "E1 G1")]));
        // 不读正文的也一样。
        let room = ended("d", state, why, 0);
        room.plan(json!([order("d-2", "reconcile", "book", "E1 G1")]));
    }
    for (state, why, stalled) in [
        (Interrupted, GapWhy::SameError {}, 0),
        (DoneWithGaps, GapWhy::SameError {}, 0),
        (Interrupted, GapWhy::NoProgress {}, 3),
        (Running, GapWhy::BadAnswer {}, 2),
        // 停滞的收了尾，也还是停滞过。
        (DoneWithGaps, GapWhy::BadAnswer {}, 2),
    ] {
        let mut room = ended("b", state, why.clone(), stalled);
        // 没有写是补哪个缺口的，也不能叫它写上再来：写上了一样要退。
        for refs in ["E1", "E1 G1", "G1 E1"] {
            let found = problems(room.check(again(refs)));
            assert_eq!(found[0].code, "E_REPEATED", "{state:?} {why:?}");
            let next = "换一种做法，或者写进 cannot_do";
            assert_eq!(found[0].next, next, "{state:?} {why:?} {refs}");
            // 原因只写在缺口上的，也认得出。
            if refs == "E1 G1" {
                room.order("b").status.why = None;
            }
        }
    }
    // 拿别处的缺口当理由，不能把做完的再做一遍。
    let mut room = Room::new(&["核对前两章。"]).with(json!([
        order("a", "reconcile", "ch1", "E1"),
        order("b", "reconcile", "ch2", "E1"),
    ]));
    room.finish("a");
    stop(&mut room, "b", GapWhy::BadAnswer {});
    room.gaps = ended("d", Failed, GapWhy::BadAnswer {}, 0).gaps;
    room.gaps[0].order = OrderKey("b".into());
    room.plan(json!([order("b-2", "reconcile", "ch2", "E1 G1")]));
    let found = room.refused(json!([order("a-2", "reconcile", "ch1", "E1 G1")]));
    assert_eq!(found[0].0, "E_REPEATED");

    let room = ended("b", Cancelled, GapWhy::Withdrawn {}, 0);
    let found = problems(room.check(again("E1 G1")));
    assert_eq!(found[0].code, "E_REPEATED");
    assert!(found[0].why.contains("编辑取消"), "{}", found[0].why);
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
    // 接的是它查出来的事，也还是那一支。管得比它大的不是；只写了要求的核对也不是：
    // 核对不读正文，接不了它没读完的那几段，自己也从来没有停滞过。
    room.wonder(9, &[chapter(2)], Some("b"));
    for (scope, refs, from) in [
        ("ch2", "Q9", &["b"][..]),
        ("book", "Q9", &[]),
        ("ch2", "E1", &[]),
        ("book", "E1", &[]),
    ] {
        let other = json!([
            order("w", "reconcile", scope, refs),
            order("x", "close-check", "ch4", "E1 E2"),
        ]);
        assert_eq!(goes_on(&room, &other, "w"), from, "{scope} {refs}");
    }
    room.questions.clear();
    assert!(continues("c-2").is_empty() && continues("x").is_empty());
    let why = [ReplanWhy::RequestChanged, ReplanWhy::Stalled];
    assert_eq!(plan.basis.replanned, why);
    room.keep(plan);
    assert_eq!(room.look(), Look::default());

    // 还没有开始，又因为别的事重排了，换不换做法，都还是那一支。
    for name in ["scan", "deep-read"] {
        let again = room.plan(json!([
            order("b-3", name, "ch2", "E1"),
            order("x-2", "close-check", "ch4", "E2"),
        ]));
        let from = &named(&again, "b-3").continues;
        assert_eq!(*from, [OrderKey("b-2".into())], "{name}");
        assert_eq!(named(&again, "x-2").continues, []);
    }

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

/// 停滞只算到停滞的那一支。没有停滞过的，哪怕接的是同一条要求、碰得到同一章，也从自己的 0 数起：
/// 不然一步没做就按“第三次没有进展”停掉，报告永远写不出来。
#[test]
fn an_order_that_never_stalled_counts_from_zero() {
    // 第二章停下以后，又因为第三章停放重排：整本的核对和报告照做。
    let mut room = Room::new(&["查前三章，写份报告。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E1"),
        order("c", "close-check", "ch3", "E1"),
        after("d", "reconcile", "book", "E1", &["c"]),
        after("r", "report", "book", "E1", &["d"]),
    ]));
    room.finish("a");
    stop(&mut room, "b", GapWhy::NoProgress {});
    room.order("b").status.stalled = 3;
    stop(&mut room, "c", GapWhy::NotReadWhole {});
    assert_eq!(room.look().replan, [ReplanWhy::Blocked]);
    let mut room = room.with(json!([
        order("c-2", "deep-read", "ch3", "E1"),
        after("d-2", "reconcile", "book", "E1", &["c-2"]),
        after("r-2", "report", "book", "E1", &["d-2"]),
    ]));
    assert_eq!(room.look(), Look::default());
    room.finish("c-2");
    room.run("d-2", 1);
    let look = room.look();
    assert_eq!((look.remind.len(), look.stop.len()), (1, 0));

    // 第二章停滞重排：接着它的只有那一章的新单，整本核对头一次没有进展只提醒。
    let mut room = started();
    room.run("b", 2);
    let plan = room.plan(json!([
        order("b-2", "deep-read", "ch2", "E1"),
        after("d-2", "reconcile", "book", "E1", &["a", "b-2"]),
        after("r-2", "report", "book", "E1", &["d-2"]),
    ]));
    let from = |key| &named(&plan, key).continues[..];
    assert_eq!(from("b-2"), [OrderKey("b".into())]);
    assert_eq!([from("d-2"), from("r-2")], [&[][..]; 2]);
    room.keep(plan);
    room.finish("b-2");
    room.run("d-2", 1);
    let look = room.look();
    assert_eq!((look.remind.len(), look.stop.len()), (1, 0));

    // 停滞的那张自己就管着整本：原来就排着、还没有开始的几张换个名字再排，合成一张、分成几张也好，都不算接着它。
    let names = vec![text(), model("find", Operator::LlmMapWindows, "人名专项")];
    let mut room = Room::new(&["通读全书，查人名，写份报告。"]);
    room.fragments
        .push(fragment("names", WorkKind::Scan, names));
    let mut room = room.with(json!([
        order("read", "deep-read", "book", "E1"),
        order("c", "close-check", "ch1 ch2", "E1"),
        order("e", "close-check", "ch3", "E1"),
        order("f", "close-check", "ch4", "E1"),
        order("n", "names", "book", "E1"),
        after("d", "reconcile", "book", "E1", &["read"]),
        after("r", "report", "book", "E1", &["d"]),
    ]));
    room.run("read", 2);
    let plan = room.plan(json!([
        order("read-2", "scan", "book", "E1"),
        order("c-2", "close-check", "ch1", "E1"),
        order("c-3", "close-check", "ch2", "E1"),
        order("e-2", "close-check", "ch3 ch4", "E1"),
        order("n-2", "names", "book", "E1"),
        after("d-2", "reconcile", "book", "E1", &["read-2"]),
        after("r-2", "report", "book", "E1", &["d-2"]),
        order("w", "archive", "ch1", "E1"),
    ]));
    let counted = plan.orders.iter().filter(|one| !one.continues.is_empty());
    let counted: Vec<_> = counted.map(|one| &*one.order.key.0).collect();
    // 原来没有排过、又整个在它里面的，是接着它做。
    assert_eq!(counted, ["read-2", "w"]);
}

/// 细查三章都完了一半：整本通读停滞，重排过一次还是不行，停下了；第三章答坏了，核对和报告等着它。
fn read_stopped() -> Room {
    let mut room = Room::new(&["通读全书，细查前三章，写份报告。"]).with(json!([
        order("read", "deep-read", "book", "E1"),
        order("c1", "close-check", "ch1", "E1"),
        order("c2", "close-check", "ch2", "E1"),
        order("c3", "close-check", "ch3", "E1"),
        after("d", "reconcile", "book", "E1", &["c1", "c2", "c3"]),
        after("r", "report", "book", "E1", &["d"]),
    ]));
    for key in ["c1", "c2"] {
        room.finish(key);
    }
    room.run("c3", 0);
    room.run("read", 2);
    let plan = room.plan(json!([
        order("read-2", "scan", "book", "E1"),
        after("d-2", "reconcile", "book", "E1", &["c1", "c2", "c3"]),
        after("r-2", "report", "book", "E1", &["d-2"]),
    ]));
    assert_eq!(named(&plan, "read-2").continues, [OrderKey("read".into())]);
    room.keep(plan);
    room.run("read-2", 3);
    assert_eq!(halt(&mut room), ["read-2"]);
    room
}

/// 整本通读停下以后，补别的单、答新的未决项、头一次排的，都不是接着它：从 0 数起，不会一排出来就停。
#[test]
fn one_stopped_read_does_not_stop_the_whole_book() {
    let mut room = read_stopped();
    give_up(&mut room, "c3", GapWhy::BadAnswer {});
    assert_eq!(room.look().replan, [ReplanWhy::Blocked]);
    let rest = |name: &str, scope: &str, refs: &str| {
        json!([
            order("c3-2", name, scope, refs),
            after("d-3", "reconcile", "book", "E1", &["c3-2"]),
            after("r-3", "report", "book", "E1", &["d-3"]),
        ])
    };
    // G1 是 read-2 的，G2 是 c3 的。换了做法、忘了写是补哪个缺口的，也看得出是补刚停下的 c3。
    for (name, refs) in [
        ("close-check", "E1 G2"),
        ("deep-read", "E1 G2"),
        ("deep-read", "G2 E1"),
        ("deep-read", "E1"),
    ] {
        let plan = room.plan(rest(name, "ch3", refs));
        for one in &plan.orders {
            let key = &one.order.key.0;
            assert_eq!(one.continues, [], "{name} {refs} {key}");
        }
        let mut again = read_stopped();
        give_up(&mut again, "c3", GapWhy::BadAnswer {});
        again.keep(plan);
        assert_eq!(again.look(), Look::default(), "{name} {refs}");
    }
    // 写明补的是 read-2 的，或者借着 c3 的缺口把全书再读一遍，还是接着 read-2。
    for (scope, refs) in [("ch3", "E1 G1"), ("ch3", "E1 G1 G2"), ("book", "E1 G2")] {
        let from = goes_on(&room, &rest("archive", scope, refs), "c3-2");
        assert_eq!(from, ["read-2"], "{scope} {refs}");
    }

    // 补 c3 的那一张自己停滞了，再来补的就是接着它：c3 的缺口还挂着，也不能一直拿它当理由。
    room.places.push(place(
        "c3-rest",
        room.places[3].target,
        vec![span((9, 0), (10, 10))],
    ));
    for first in ["E1", "E1 G2"] {
        for (part, second) in [
            ("ch3", "E1"),
            ("ch3", "E1 G2"),
            ("ch3", "G2"),
            ("c3-rest", "E1 G2"),
        ] {
            let mut room = read_stopped();
            give_up(&mut room, "c3", GapWhy::BadAnswer {});
            room.places.push(place(
                "c3-rest",
                room.places[3].target,
                vec![span((9, 0), (10, 10))],
            ));
            let mut room = room.with(rest("deep-read", part, first));
            room.run("c3-2", 2);
            assert_eq!(room.look().replan, [ReplanWhy::Stalled]);
            let next = json!([
                order("c3-3", "archive", "ch3", second),
                after("d-4", "reconcile", "book", "E1", &["c3-3"]),
                after("r-4", "report", "book", "E1", &["d-4"]),
            ]);
            let from = goes_on(&room, &next, "c3-3");
            let from: Vec<_> = from.iter().map(String::as_str).collect();
            assert!(from.contains(&"c3-2"), "{first} {part} {second} {from:?}");
            assert_eq!(goes_on(&room, &next, "d-4"), [""; 0]);
        }
    }

    // 中间隔着一张也一样：补的那一张又答坏了，或者没有开始就又重排了一次。
    let only = |key: &str, name: &str, refs: &str| json!([order(key, name, "ch3", refs)]);
    for failed in [true, false] {
        let mut room = read_stopped();
        give_up(&mut room, "c3", GapWhy::BadAnswer {});
        let mut room = room.with(only("c3-2", "deep-read", "E1 G2"));
        let refs = if failed {
            give_up(&mut room, "c3-2", GapWhy::BadAnswer {});
            "E1 G3"
        } else {
            "E1"
        };
        let mut room = room.with(only("c3-3", "deep-read", refs));
        assert_eq!(room.order("c3-3").status.stalled, 0, "{failed}");
        // 作废的不留着。
        let kept = room.basis.taken.contains_key(&OrderKey("c3-2".into()));
        assert_eq!(kept, failed);
        room.run("c3-3", 2);
        let next = only("c3-4", "archive", "E1 G2");
        assert_eq!(goes_on(&room, &next, "c3-4"), ["c3-3"], "{failed}");
    }
}

/// 答新的未决项，也写着编辑那条要求的：查出来的、接过它的都没有停滞过，就从 0 数起；
/// 是停滞那一支的，或者说的不是这一处的，照旧。
#[test]
fn answering_a_new_question_counts_from_zero() {
    let mut room = read_stopped();
    room.finish("c3");
    room.wonder(5, &[], Some("c1"));
    assert_eq!(room.look().replan, [ReplanWhy::NewQuestions]);
    room.wonder(6, &[], Some("read-2"));
    room.wonder(7, &[chapter(1), chapter(3)], Some("c1"));
    let after_all = |name: &str, scope: &str, refs: &str| {
        json!([
            order("n", name, scope, refs),
            after("r-3", "report", "book", "E1", &["c1"]),
        ])
    };
    for name in ["archive", "scan-report", "ask", "press"] {
        for (refs, from) in [("E1 Q5", &[][..]), ("Q5", &[]), ("E1 Q6", &["read-2"])] {
            let orders = after_all(name, "book", refs);
            assert_eq!(goes_on(&room, &orders, "n"), from, "{name} {refs}");
        }
    }
    // 原来就排着的核对，换个名字、多答一件，也还是从 0 数起。
    for refs in ["E1 Q5", "E1 Q6"] {
        let orders = after_all("reconcile", "book", refs);
        assert_eq!(goes_on(&room, &orders, "n"), [""; 0], "{refs}");
    }
    // 说的是第一、三章的事，不能拿来当再查第四章的理由。
    for (scope, from) in [("ch3", &[][..]), ("ch4", &["read-2"])] {
        let orders = after_all("archive", scope, "E1 Q7");
        assert_eq!(goes_on(&room, &orders, "n"), from, "{scope}");
    }

    let mut room = room.with(after_all("scan-report", "book", "E1 Q5"));
    assert_eq!(room.look(), Look::default());
    // 它自己停滞了再换做法，接着数的是它，不是早先停下的那一张。
    room.run("n", 2);
    assert_eq!(room.look().replan, [ReplanWhy::Stalled]);
    let with_report = |key: &str, name: &str, refs: &str| {
        let report = format!("r-{key}");
        json!([
            order(key, name, "book", refs),
            after(&report, "report", "book", "E1", &["c1"]),
        ])
    };
    let next = with_report("n-2", "archive", "E1 Q5");
    assert_eq!(goes_on(&room, &next, "n-2"), ["n"]);
    // 接着它的那一张没有写是答哪一件，再拿那一件当理由，也还是这一支。
    let mut room = room.with(with_report("n-2", "archive", "E1"));
    room.run("n-2", 3);
    assert_eq!(halt(&mut room), ["n-2"]);
    let next = with_report("n-3", "close-check", "E1 Q5");
    assert_eq!(goes_on(&room, &next, "n-3"), ["n-2"]);

    // 文档不在正文里，说不出碰不碰得到那一处的，也算答它。
    let mut room = Room::new(&["重写审读意见里的评语。"]);
    let paper = Target::Document { document: id(0xd0) };
    room.places.push(place("paper", paper, vec![]));
    let mut room = room.with(json!([order("w", "rewrite-comments", "paper", "E1")]));
    room.run("w", 3);
    assert_eq!(halt(&mut room), ["w"]);
    room.wonder(1, &[chapter(1)], None);
    for (refs, from) in [("E1", &["w"][..]), ("E1 Q1", &[])] {
        let next = json!([order("w-2", "report", "paper", refs)]);
        assert_eq!(goes_on(&room, &next, "w-2"), from, "{refs}");
    }
}

/// 同一章两件活，停的是一件，补的是另一件：另一件从 0 数起。
#[test]
fn two_jobs_on_one_chapter_are_counted_apart() {
    let names = vec![text(), model("find", Operator::LlmMapWindows, "人名专项")];
    let mut room = Room::new(&["细查第二章，查人名，写份报告。"]);
    room.fragments
        .push(fragment("names", WorkKind::Scan, names));
    let mut room = room.with(json!([
        order("c", "close-check", "ch2", "E1"),
        order("n", "names", "ch2", "E1"),
        after("r", "report", "book", "E1", &["n"]),
    ]));
    room.run("n", 0);
    room.run("c", 2);
    let mut room = room.with(json!([
        order("c-2", "deep-read", "ch2", "E1"),
        after("r-2", "report", "book", "E1", &["n"]),
    ]));
    room.run("c-2", 3);
    assert_eq!(halt(&mut room), ["c-2"]);
    give_up(&mut room, "n", GapWhy::BadAnswer {});
    assert_eq!(room.look().replan, [ReplanWhy::Blocked]);
    let next = |name: &str, refs: &str| {
        json!([
            order("n-2", name, "ch2", refs),
            after("r-3", "report", "book", "E1", &["n-2"]),
        ])
    };
    for (name, refs, from) in [
        ("names", "E1 G2", &[][..]),
        ("scan", "E1 G2", &[]),
        ("scan", "E1", &[]),
        ("scan", "E1 G1", &["c-2"]),
    ] {
        let orders = next(name, refs);
        assert_eq!(goes_on(&room, &orders, "n-2"), from, "{name} {refs}");
    }
    let mut room = room.with(next("names", "E1 G2"));
    assert_eq!(room.look(), Look::default());
    room.run("n-2", 1);
    assert_eq!((room.look().remind.len(), room.look().stop.len()), (1, 0));
}

/// 第一份计划只有通读。它停滞以后才头一次排的：读它没读到的，是接着它；它读过的那一章、
/// 整本的核对和报告，都不是。
#[test]
fn only_what_was_left_unread_goes_on() {
    let mut room = Room::new(&["通读全书，写份报告。"]);
    room = room.with(json!([order("read", "deep-read", "book", "E1")]));
    let next = |c: &str| {
        json!([
            order("c", "close-check", c, "E1"),
            after("d", "reconcile", "book", "E1", &["c"]),
            after("r", "report", "book", "E1", &["d"]),
        ])
    };
    room.run("read", 2);
    for (checked, scope, from) in [
        (vec![], "ch1", &["read"][..]),
        (vec![chapter(1)], "ch1", &[]),
        (vec![chapter(1)], "ch1 ch2", &["read"]),
        (vec![chapter(1)], "ch3", &["read"]),
        // 全读完了还在打转的，说不出还差哪里，都算。
        (vec![whole()], "ch1", &["read"]),
    ] {
        room.order("read").checked = checked.clone();
        let orders = next(scope);
        assert_eq!(goes_on(&room, &orders, "c"), from, "{checked:?} {scope}");
        for key in ["d", "r"] {
            assert_eq!(goes_on(&room, &orders, key), [""; 0], "{key}");
        }
    }

    // 重排时分成了几张：读完了的那一章，不算停下的那一张没做完的；谁也没有接的一章，还是接着整本的那一张。
    room.order("read").checked = vec![];
    let split = json!([
        order("c", "close-check", "ch1", "E1"),
        order("e", "close-check", "ch2 ch3", "E1"),
    ]);
    let mut parts = room.with(split);
    parts.finish("c");
    parts.run("e", 3);
    assert_eq!(halt(&mut parts), ["e"]);
    for (scope, refs, from) in [
        ("ch1", "E1", &[][..]),
        ("ch2", "E1", &["e"]),
        ("ch4", "E1", &["read"]),
        // 缺口是 e 的，说的又不是它那一处。
        ("ch4", "E1 G1", &["read"]),
    ] {
        let again = json!([order("n", "archive", scope, refs)]);
        assert_eq!(goes_on(&parts, &again, "n"), from, "{scope} {refs}");
    }

    // 停下以后才排的也一样。
    let mut room = Room::new(&["通读全书，写份报告。"]);
    room = room.with(json!([order("read", "deep-read", "book", "E1")]));
    room.order("read").checked = vec![chapter(1), chapter(2)];
    room.run("read", 3);
    assert_eq!(halt(&mut room), ["read"]);
    room.say("标点也看看。");
    let mut orders = next("ch2");
    orders[2]["gap_ref"] = json!(["E1", "E2"]);
    let mut room = room.with(orders);
    for key in ["c", "d", "r"] {
        assert_eq!(room.order(key).status.stalled, 0, "{key}");
    }
    room.run("d", 1);
    assert_eq!((room.look().remind.len(), room.look().stop.len()), (1, 0));
}

/// 接过来的数再大，自己一步还没有做过的，也不能说“还是没有进展”：做一次再看，没有进展就停。
#[test]
fn an_order_is_not_stopped_before_it_starts() {
    let mut room = started();
    room.run("b", 3);
    assert_eq!(halt(&mut room), ["b"]);
    room.say("第四章也查。");
    let mut room = room.with(json!([
        order("b-2", "deep-read", "ch2", "E1 G1"),
        after("d-2", "reconcile", "book", "E1 G2", &["b-2"]),
        after("r-2", "report", "book", "E1 G3", &["d-2"]),
        order("x", "close-check", "ch3 ch4", "E1 E2"),
    ]));
    assert_eq!(room.order("b-2").status.stalled, 3);
    assert_eq!(room.look(), Look::default());
    // 还没有开始就又重排的，是作废，不是收尾。
    room.say("标点也看看。");
    let again = room.plan(json!([
        order("b-3", "deep-read", "ch2", "E1"),
        order("x-2", "close-check", "ch3 ch4", "E1 E2 E3"),
    ]));
    assert_eq!(again.withdrawn.len(), 4);
    assert_eq!(again.ended, []);
    assert_eq!(named(&again, "b-3").continues, [OrderKey("b-2".into())]);
    // 有了进展，接着做，不再重排；没有进展，就停下它和等着它的。
    room.requests.pop();
    room.run("b-2", 2);
    assert_eq!(room.look(), Look::default());
    room.run("b-2", 4);
    assert_eq!(halt(&mut room), ["b-2"]);
    for key in ["d-2", "r-2"] {
        assert_eq!(room.order(key).status.state, TaskState::Interrupted);
    }
}

/// 重排过的单在做，又因为别的事重排了一次：它还是只到第三次就停，不会再叫重排。
#[test]
fn a_second_replan_does_not_forget_the_first() {
    let mut room = started();
    room.run("b", 2);
    let mut room = room.with(json!([order("b-2", "deep-read", "ch2", "E1")]));
    room.run("b-2", 1);
    room.say("第四章也查。");
    let mut room = room.with(json!([order("x", "close-check", "ch4", "E2")]));
    assert_eq!(room.orders.len(), 4);
    room.run("b-2", 2);
    assert_eq!(room.look(), Look::default());
    room.run("b-2", 3);
    let look = room.look();
    assert_eq!((look.replan.len(), look.stop.len()), (0, 1));

    // 有了进展，又答坏了，再来补的数从 0 起，可是为这一支重排的那一次已经用过了。
    room.run("b-2", 0);
    give_up(&mut room, "b-2", GapWhy::BadAnswer {});
    let mut room = room.with(json!([
        order("b-3", "archive", "ch2", "E1 G1"),
        order("x-2", "close-check", "ch4", "E2"),
    ]));
    room.run("b-3", 2);
    assert_eq!(room.look(), Look::default());
}

/// 停滞的一支怎么认：写明补它的缺口的是；同一章另一条要求的另一件活不是；
/// 没有重排过就停下的、停滞着收了尾没有人接的，以后再排还是接着它。
#[test]
fn what_goes_on_from_a_stalled_order() {
    let two = || {
        let mut room = Room::new(&["细查第二章。", "第二章记档案。"]).with(json!([
            order("a", "ask", "book", "E2"),
            order("b", "close-check", "ch2", "E1"),
        ]));
        room.finish("a");
        room
    };
    for (refs, from) in [
        ("E1", &["b"][..]),
        ("G1", &["b"]),
        ("E2 G1", &["b"]),
        ("E2", &[]),
    ] {
        // 停滞的那一张到此为止，E1 总要有人接。
        let orders = json!([
            order("n", "archive", "ch2", refs),
            order("o", "scan", "ch1", "E1"),
        ]);
        let mut room = two();
        room.run("b", 2);
        leave(&mut room, "b", GapWhy::NoProgress {});
        assert_eq!(goes_on(&room, &orders, "n"), from, "{refs}");
        // 头一回就数到 3、没有来得及重排的。
        let mut room = two();
        room.run("b", 3);
        assert_eq!(halt(&mut room), ["b"]);
        assert_eq!(room.basis.retried.len(), 0);
        assert_eq!(goes_on(&room, &orders, "n"), from, "{refs}");
        // 数没有带过来，看停下的原因也认得出。
        room.order("b").status.stalled = 0;
        assert_eq!(goes_on(&room, &orders, "n"), from, "{refs}");
    }

    // 停滞着收了尾，那一次重排没有人接它；换成不读正文的核对，不算接过去了。
    let mut room = started();
    room.run("b", 2);
    let mut room = room.with(json!([order("w", "reconcile", "ch2", "E1")]));
    assert_eq!(room.order("w").status.stalled, 0);
    room.run("w", 2);
    let next = json!([order("b-2", "deep-read", "ch2", "E1")]);
    assert_eq!(goes_on(&room, &next, "b-2"), ["b"]);
    // 接过去的做完了，那一支就走通了。
    let mut room = room.with(next);
    room.finish("b-2");
    room.finish("w");
    let more = json!([order("b-3", "archive", "ch2", "E1")]);
    assert_eq!(goes_on(&room, &more, "b-3"), [""; 0]);
}

/// 写了编辑同一条要求的，未必是同一件事：核对停滞了，报告照写，问的照答。
#[test]
fn a_stalled_check_does_not_stop_the_report() {
    let mut room = Room::new(&["核对全书，写份报告，答一答灯是谁修的。"]).with(json!([order(
        "d",
        "reconcile",
        "book",
        "E1"
    )]));
    let next = |key: &str, name: &str, refs: &str| json!([order(key, name, "book", refs)]);
    room.run("d", 2);
    for (name, from) in [
        ("reconcile-and-keep", &["d"][..]),
        ("report", &[]),
        ("ask", &[]),
    ] {
        let orders = next("n", name, "E1");
        assert_eq!(goes_on(&room, &orders, "n"), from, "{name}");
    }
    // 写明了补它的缺口，换成读正文的也是接着它；那一张也停下了，再拿核对来，还是这一支。
    leave(&mut room, "d", GapWhy::NoProgress {});
    let mut room = room.with(next("n", "deep-read", "E1 G1"));
    room.run("n", 3);
    assert_eq!(halt(&mut room), ["n"]);
    let orders = next("d-2", "reconcile-and-keep", "E1");
    assert_eq!(goes_on(&room, &orders, "d-2"), ["n"]);
}

/// 理由写得不对的，不能从 0 数起：拿停滞那一支的事去做更大的，接过去的时候没有写编辑的要求，
/// 缺口没有写明，刚停下的是另一条要求。写得对的，各算各的。
#[test]
fn a_wrong_reason_does_not_count_from_zero() {
    let mut room = Room::new(&["通读全书，细查第二章。", "人名专看第三章。"]).with(json!([
        order("read", "deep-read", "book", "E1"),
        order("b", "close-check", "ch2", "E1"),
        order("c", "close-check", "ch3 ch4", "E1"),
        order("n", "scan", "ch3", "E2"),
    ]));
    // 两章核成了一章。
    let c = room.order("c");
    c.begun = true;
    c.checked = vec![chapter(3)];
    c.status.state = TaskState::DoneWithGaps;
    for key in ["read", "b"] {
        room.run(key, 3);
    }
    room.run("n", 0);
    assert_eq!(halt(&mut room), ["read", "b"]);
    let gap = Gap {
        step: None,
        spans: vec![chapter(4)],
        why: GapWhy::BadAnswer {},
    };
    let order_of = OrderKey("c".into());
    room.gaps.push(OpenGap {
        order: order_of,
        gap,
    });
    give_up(&mut room, "n", GapWhy::BadAnswer {});
    room.wonder(9, &[chapter(2)], Some("b"));
    for (name, scope, refs, from) in [
        ("archive", "book", "E1 Q9", &["read"][..]),
        ("archive", "ch2", "E1 Q9", &["b"]),
        // G3 是 c 的，G4 是 n 的。
        ("close-check", "ch4", "E1", &["read"]),
        ("close-check", "ch4", "E1 G3", &[]),
        ("archive", "ch3", "E1", &["read"]),
        ("archive", "ch3", "E1 G4", &[]),
        ("archive", "ch3", "E2", &[]),
    ] {
        let orders = json!([
            order("x", name, scope, refs),
            order("y", "scan", "ch1", "E1 E2")
        ]);
        assert_eq!(goes_on(&room, &orders, "x"), from, "{name} {scope} {refs}");
    }

    // 只写了答哪一件的接过去，也停下了：再拿编辑的要求来，还是这一支。
    let mut room = started();
    room.run("b", 2);
    room.wonder(9, &[chapter(2)], Some("b"));
    let mut room = room.with(json!([order("b-2", "deep-read", "ch2", "Q9")]));
    assert_eq!(room.order("b-2").status.stalled, 2);
    room.run("b-2", 3);
    assert_eq!(halt(&mut room), ["b-2"]);
    let next = json!([order("b-3", "archive", "ch2", "E1")]);
    assert_eq!(goes_on(&room, &next, "b-3"), ["b-2"]);

    // 两张一起答坏了，只重排了一张，它停滞了：另一张的缺口没有停滞过，合成一张也不算。
    let mut room = started();
    give_up(&mut room, "b", GapWhy::BadAnswer {});
    room.run("c", 0);
    give_up(&mut room, "c", GapWhy::BadAnswer {});
    let mut room = room.with(json!([order("b-2", "deep-read", "ch2", "E1")]));
    room.run("b-2", 2);
    for (scope, refs, from) in [("ch2", "E1 G1", &["b-2"][..]), ("ch2 ch3", "E1 G2", &[])] {
        let next = json!([order("m", "archive", scope, refs)]);
        assert_eq!(goes_on(&room, &next, "m"), from, "{scope} {refs}");
    }
}

/// 停着、一步没做的，重排时作废。它的缺口要有人接：不然查出来的缺工具、编辑要的报告，都悄悄没了。
#[test]
fn a_gap_does_not_leave_with_a_withdrawn_order() {
    // 缺工具，开不了工。
    let mut room = Room::new(&["细查全书，再答一答灯是谁修的。"]);
    room.can.clear();
    let mut room = room.with(json!([
        order("a", "close-check", "book", "E1"),
        order("q", "ask", "book", "E1"),
    ]));
    let lost = "G1：q 的 answer，缺工具：没有多轮取材料";
    assert!(super::cards::page(&room).contains(lost));
    room.finish("a");
    room.say("标点也看看。");
    let scan = |key: &str, refs: &str| order(key, "scan", "book", refs);
    let marks = || scan("p", "E2");
    let found = problems(room.check(json!([marks()])));
    let [one] = &found[..] else {
        panic!("只差一处：{found:#?}")
    };
    assert_eq!((one.code, &*one.at), ("E_REQUEST_LEFT_OUT", "orders"));
    let why = "q 还没有开始，重排以后作废，它的缺口 G1 没有人接";
    assert_eq!(one.why, why);
    assert!(one.next.contains("gap_ref") && one.next.contains("cannot_do"));
    // 另排一张，还是开不了工，缺口照样在。
    let mut again = room.plan(json!([marks(), order("q-2", "ask", "book", "E1 G1")]));
    let gaps = again.orders.remove(1).stopped.unwrap();
    assert_eq!(gaps.ending.gaps().len(), 1);
    // 写明做不到，以后再重排，忘了写也还在；存下的是编辑那句话，不是过后就变的缺口号。
    let cannot = json!({
        "intent": "看标点", "orders": [marks()],
        "cannot_do": [{"need": "tool_loop", "why": "要来回取原文", "gap_ref": ["G1"]}],
    });
    let Outcome::Planned(plan) = check(&cannot.to_string(), 0, &room.desk()) else {
        panic!("说了做不到，应当合格")
    };
    room.keep(*plan);
    let said =
        "【缺口】1 处。没有核过，不能说没有问题。\n做不到：要tool_loop，要来回取原文（E1）\n";
    for (key, refs) in [("p-3", "E1 E2 E3"), ("p-4", "E1 E2 E3 E4")] {
        room.say("再看一样。");
        room = room.with(json!([scan(key, refs)]));
        let text = super::cards::page(&room);
        assert!(text.contains(said), "{text}");
    }
    // 工具有了，还没有人去做的，照样写着；排了用得上它的才去掉。
    room.can.insert(Need::ToolLoop);
    room.say("还看一样。");
    let more = || scan("p-5", "E1 E2 E3 E4 E5");
    assert_eq!(room.plan(json!([more()])).basis.lacks.len(), 1);
    let text = super::cards::page(&room);
    assert!(text.contains("现在有了，还没有人做：要tool_loop"), "{text}");
    for (refs, left) in [("E2", 1), ("E1", 0)] {
        let plan = room.plan(json!([more(), order("q-3", "ask", "book", refs)]));
        assert_eq!(plan.basis.lacks.len(), left, "{refs}");
    }

    // 跟着停滞那一支停下的核对和报告。
    let mut room = Room::new(&["查前三章，写份报告。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E1"),
        after("c", "close-check", "ch3 ch4", "E1", &["b"]),
        after("r", "report", "book", "E1", &["c"]),
    ]));
    room.finish("a");
    room.run("b", 3);
    assert_eq!(halt(&mut room), ["b"]);
    room.say("第一章记档案。");
    let x = || order("x", "archive", "ch1", "E2");
    let whys = |orders: Value| -> Vec<String> {
        let found = problems(room.check(orders)).into_iter();
        found.map(|one| one.why).collect()
    };
    let lost =
        |key: &str, what: &str| format!("{key} 还没有开始，重排以后作废，它的缺口 {what}没有人接");
    assert_eq!(whys(json!([x()])), [lost("c", "G2 "), lost("r", "G3 ")]);
    // 只接了一半，剩下的也说得出是哪里。
    let half = order("c-2", "close-check", "ch3", "E1 G2");
    let r = order("r-2", "report", "book", "E1 G3");
    let rest = "G2 还有第 4 章第 1 段到第 4 段";
    assert_eq!(whys(json!([x(), half, r])), [lost("c", rest)]);
    let other = order("c-3", "deep-read", "ch4", "E1 G2");
    let plan = room.plan(json!([x(), half, other, r]));
    assert_eq!(plan.withdrawn.len(), 2);
    // 接它的那一张别处写错了的，只说错的那一处。
    let wrong = order("c-4", "close-chek", "ch3 ch4", "E1 G2");
    let found = room.refused(json!([x(), wrong, r]));
    let codes: Vec<_> = found.iter().map(|(code, _)| *code).collect();
    assert_eq!(codes, ["E_UNKNOWN_FRAGMENT"]);
    // 做过几步才停的不作废，不用另外接。
    room.order("r").begun = true;
    room.plan(json!([x(), half, other]));
    room.order("r").begun = false;
    // 编辑撤回了那条要求，就不用再接。
    room.requests[0].withdrawn = true;
    room.plan(json!([x()]));

    // 定标准的那一张是程序排的，它停着不挡计划：标准还没有，要判断对错的单会叫人再定一次。
    let mut room = Room::new(&["第一章记档案。"]);
    room.standard = None;
    room.how.steps[1].needs = vec![Need::WebSearch];
    room.can.clear();
    let set = first_standard(&room.desk()).unwrap();
    let gap = set.stopped.as_ref().unwrap().ending.gaps()[0].clone();
    let order_of = set.order.key.clone();
    room.gaps.push(OpenGap {
        order: order_of,
        gap,
    });
    room.orders.push(existing(set));
    room.plan(json!([order("x", "archive", "ch1", "E1")]));
}

/// 换个大小也躲不掉：只补一截的停下了，不能又拿整章从零再来；几张停滞的合成一张，数也接着。
#[test]
fn a_stalled_branch_cannot_be_dressed_up() {
    let [b, b2, c] = ["b", "b-2", "c"].map(|key| OrderKey(key.into()));
    let mut room = started();
    room.run("b", 2);
    room.order("b").checked = vec![span((5, 0), (6, 10))];
    let target = room.places[2].target;
    let rest = span((7, 0), (8, 10));
    room.places.push(place("rest", target, vec![rest]));
    let mut room = room.with(json!([order("b-2", "deep-read", "rest", "E1")]));
    // 还没有开始就又重排了一次，名字换了，也还是那一支。
    room.say("第四章也查。");
    let fourth = |key| order(key, "close-check", "ch4", "E2");
    let plan = room.plan(json!([order("b-3", "scan", "rest", "E1"), fourth("x")]));
    assert_eq!(named(&plan, "b-3").continues, [b2]);
    room.keep(plan);
    room.run("b-3", 3);
    assert_eq!(room.look().stop.len(), 1);
    stop(&mut room, "b-3", GapWhy::NoProgress {});
    room.say("标点也看看。");
    let next = |scope| {
        json!([
            order("b-4", "archive", scope, "E1"),
            order("y", "scan", "ch4", "E2 E3")
        ])
    };
    for (scope, from) in [("ch2", &[OrderKey("b-3".into())][..]), ("ch2 ch3", &[])] {
        let plan = room.plan(next(scope));
        assert_eq!(named(&plan, "b-4").continues, from, "{scope}");
    }

    let mut room = started();
    room.run("b", 2);
    room.run("c", 2);
    let plan = room.plan(json!([order("m", "deep-read", "ch2 ch3", "E1")]));
    assert_eq!(plan.orders[0].continues, [b, c]);
    // 多带一章没有停滞过的，就不是那几支了。
    let plan = room.plan(json!([order("m", "deep-read", "ch2 ch3 ch4", "E1")]));
    assert_eq!(plan.orders[0].continues, []);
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
