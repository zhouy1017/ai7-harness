//! 重排：什么时候叫，旧单照模块说明里的表怎么办，数从几起，谁等谁，什么也不悄悄丢。

use ai7_agent::planner::{
    Basis, Halt, Ref, first_standard,
    tuning::{SEND_BACK_CHARS, STALL_REPLANS},
};
use ai7_protocol::work::status::{Refusal, ReplanWhy};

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

/// 停着，因为这个。`begun` 是开始做过没有。
fn stop(room: &mut Room, key: &str, begun: bool, why: GapWhy) {
    let old = room.order(key);
    old.begun = begun;
    old.status.state = TaskState::Interrupted;
    old.status.why = Some(why);
}

/// 照看出来的停下：没有进展的那几张，和等着它们的。
fn halt(room: &mut Room) -> Vec<Halt> {
    let halts = room.look().stop;
    for Halt { order, gap, behind } in &halts {
        stop(room, &order.0, true, GapWhy::NoProgress {});
        room.leave(&order.0, std::slice::from_ref(gap));
        for key in behind {
            let old = room.order(&key.0);
            let (begun, spans) = (old.begun, old.order.spans.clone());
            let why = GapWhy::Blocked {
                order: order.clone(),
            };
            stop(room, &key.0, begun, why.clone());
            let step = None;
            room.leave(&key.0, &[Gap { step, spans, why }]);
        }
    }
    halts
}

fn refused() -> GapWhy {
    let refusal = Refusal::WindowExhausted;
    GapWhy::Refused { refusal }
}

/// 退回来的几条，各是为什么。
#[track_caller]
fn whys(room: &Room, said: Value) -> Vec<String> {
    let found = problems(room.check(said)).into_iter();
    found.map(|one| one.why).collect()
}

fn names(keys: &[OrderKey]) -> Vec<&str> {
    keys.iter().map(|key| key.0.as_str()).collect()
}

/// 这张单现在等谁：新排的，或者留着的旧单里要改的。
fn waits(plan: &Plan, key: &str) -> Vec<String> {
    let new = plan.orders.iter().map(|one| &one.order);
    let mut new = new.filter(|one| one.key.0 == key);
    let mut old = plan.waits.iter().filter(|one| one.order.0 == key);
    let on = match new.next() {
        Some(one) => &one.depends_on,
        None => &old.next().unwrap().depends_on,
    };
    names(on).into_iter().map(str::to_owned).collect()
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

/// 停放的单后面有单等着才重排；等额度、存不下的处理完还会接着做，不算；开不了工的一样挡着后面。
#[test]
fn a_parked_order_that_blocks_others_replans() {
    let need = Need::ToolLoop;
    for (key, begun, why, replan) in [
        ("b", true, GapWhy::SameError {}, true),
        ("b", true, GapWhy::NoModel {}, true),
        ("b", true, GapWhy::BadAnswer {}, true),
        ("b", false, GapWhy::ToolMissing { need }, true),
        // 没有单等着 c。
        ("c", true, GapWhy::SameError {}, false),
        ("b", true, refused(), false),
        ("b", false, refused(), false),
        ("b", true, GapWhy::StorageFailed {}, false),
        // 编辑已经知道了。
        ("b", true, GapWhy::NoProgress {}, false),
    ] {
        let mut room = started();
        stop(&mut room, key, begun, why.clone());
        let expected: &[_] = if replan { &[ReplanWhy::Blocked] } else { &[] };
        assert_eq!(room.look().replan, expected, "{key} {why:?}");
    }
    for state in [TaskState::Failed, TaskState::Cancelled] {
        let mut room = started();
        room.order("b").status.state = state;
        assert_eq!(room.look().replan, [ReplanWhy::Blocked], "{state:?}");
    }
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
    let mut again = room.with(json!([]));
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
        if name == "reread" {
            // 核过了的不会回头再看；记着缺口的不算核过，等额度回来还要去。
            room.questions.clear();
            room.wonder(1, &[chapter(1)], None);
            room.run("a", 0);
            room.order("a").checked = vec![chapter(1)];
            assert_eq!(room.look().replan, [ReplanWhy::NewQuestions]);
            let (step, spans, why) = (None, vec![chapter(1)], refused());
            room.leave("a", &[Gap { step, spans, why }]);
            assert_eq!(room.look().replan, []);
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

/// 停滞的、停放的、第三次停下的、跟着别的一起停的、开不了工的核对，都不会去定，别等它。
#[test]
fn an_order_that_will_not_run_settles_nothing() {
    let key = || OrderKey("b".into());
    let need = Need::ToolLoop;
    type Break = fn(&mut Room);
    let going: [(Break, bool); 4] = [
        (|_| {}, false),
        (|room| stop(room, "d", false, refused()), false),
        (|room| room.run("d", 1), false),
        (|room| room.run("d", 2), true),
    ];
    for (at, (change, asks)) in going.into_iter().enumerate() {
        let mut room = started();
        room.wonder(1, &[chapter(2)], None);
        change(&mut room);
        let asked = room.look().replan.contains(&ReplanWhy::NewQuestions);
        assert_eq!(asked, asks, "{at}");
    }
    for (begun, why) in [
        (false, GapWhy::Blocked { order: key() }),
        (false, GapWhy::ToolMissing { need }),
        (true, GapWhy::SameError {}),
        (true, GapWhy::NoProgress {}),
    ] {
        let mut room = started();
        room.wonder(1, &[chapter(2)], None);
        stop(&mut room, "d", begun, why.clone());
        assert!(
            room.look().replan.contains(&ReplanWhy::NewQuestions),
            "{why:?}"
        );
    }
}

/// 编辑加了一条、改了一条、撤回一条，都重排；重排完就不再叫。
#[test]
fn a_changed_request_replans() {
    let mut room = started();
    room.say("标点也看看。");
    assert_eq!(room.look().replan, [ReplanWhy::RequestChanged]);
    let mut room = room.with(json!([order("e", "scan", "book", "E1 E2")]));
    assert_eq!(room.look(), Look::default());

    room.requests[1].withdrawn = true;
    assert_eq!(room.look().replan, [ReplanWhy::RequestChanged]);
    let mut room = room.with(json!([]));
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

/// 停滞：1 提醒，2 重排，3 停下。提醒说得出核过了哪里、还剩什么没有定。
#[test]
fn no_progress_reminds_then_replans_then_stops() {
    let mut room = started();
    room.order("b").checked = vec![span((5, 0), (6, 10))];
    room.wonder(4, &[chapter(2)], Some("b"));
    room.basis.questions.insert(4);

    room.run("b", 1);
    // 这一张的数是接过来的，自己还没有数过一次，不提醒。
    room.order("c").status.stalled = 1;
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
    assert_eq!((third.replan.len(), third.remind.len()), (0, 0));
    let halts = halt(&mut room);
    let [stopped] = &halts[..] else {
        panic!("停一支：{third:#?}")
    };
    assert_eq!(stopped.order.0, "b");
    let gap = Gap {
        step: None,
        spans: vec![span((7, 0), (8, 10))],
        why: GapWhy::NoProgress {},
    };
    assert_eq!(stopped.gap, gap);
    // 等着它的、等着等它的一起停；不相干的 c 照做。
    assert_eq!(names(&stopped.behind), ["d", "r"]);
    // 停下以后，不再为它、也不为跟着停的几张重排。
    assert_eq!(room.look(), Look::default());
}

/// 表里的一行：旧单 x 是哪一种，怎么弄成这样，没有提到它、去掉、新单顶替、说做不到、有新单等着它，各怎么样。
/// “收”是合格而它不变，“作废”“收尾”是合格而它不再做，别的是退回的代码。
type Row = (&'static str, fn(&mut Room), [&'static str; 5]);

const OLD: &str = "E_OLD_ORDER";
const LEFT: &str = "E_ORDER_LEFT_OUT";
const DEAD: &str = "E_DEPENDS_ON";

const TABLE: [Row; 20] = [
    ("没开始", |_| {}, ["收", "作废", "作废", "收尾", "收"]),
    (
        "没开始，等额度",
        |room| stop(room, "x", false, refused()),
        ["收", "作废", "作废", "收尾", "收"],
    ),
    (
        "跟着 z 一起停的",
        |room| {
            room.order("x").order.depends_on = vec![OrderKey("z".into())];
            room.run("z", 3);
            assert_eq!(names(&halt(room)[0].behind), ["x"]);
        },
        [DEAD, "作废", "作废", "收尾", DEAD],
    ),
    (
        "开不了工",
        |room| {
            let need = Need::ToolLoop;
            stop(room, "x", false, GapWhy::ToolMissing { need });
        },
        ["收", "收尾", "作废", "收尾", DEAD],
    ),
    ("在做", |room| room.run("x", 0), ["收", OLD, OLD, OLD, "收"]),
    (
        "没有进展一次",
        |room| room.run("x", 1),
        ["收", OLD, OLD, OLD, "收"],
    ),
    (
        "在做，等额度",
        |room| stop(room, "x", true, refused()),
        ["收", OLD, OLD, OLD, "收"],
    ),
    (
        "数是接来的，头一批还没有回来",
        |room| {
            room.run("x", 2);
            room.order("x").counted = false;
        },
        ["收", OLD, OLD, OLD, "收"],
    ),
    (
        "停滞",
        |room| room.run("x", 2),
        [LEFT, OLD, "收尾", "收尾", LEFT],
    ),
    (
        "停滞，又答坏，停着",
        |room| {
            room.run("x", 2);
            stop(room, "x", true, GapWhy::BadAnswer {});
        },
        [LEFT, OLD, "收尾", "收尾", LEFT],
    ),
    (
        "停滞，又没做成",
        |room| {
            room.run("x", 2);
            room.order("x").status.state = TaskState::Failed;
        },
        [LEFT, OLD, "收", "收", LEFT],
    ),
    (
        "停滞，可是在等额度",
        |room| {
            room.run("x", 2);
            stop(room, "x", true, refused());
        },
        ["收", OLD, OLD, OLD, "收"],
    ),
    (
        "停滞，可是跟着 z 一起停了",
        |room| {
            room.order("x").order.depends_on = vec![OrderKey("z".into())];
            room.run("x", 2);
            room.run("z", 3);
            assert_eq!(names(&halt(room)[0].behind), ["x"]);
        },
        [DEAD, OLD, "收尾", "收尾", DEAD],
    ),
    (
        "停放",
        |room| stop(room, "x", true, GapWhy::SameError {}),
        ["收", OLD, "收尾", "收尾", DEAD],
    ),
    (
        "第三次停下",
        |room| {
            room.run("x", 3);
            halt(room);
        },
        ["收", OLD, "收尾", "收尾", DEAD],
    ),
    (
        "没做成",
        |room| room.order("x").status.state = TaskState::Failed,
        ["收", OLD, "收", "收", DEAD],
    ),
    (
        "没做成，第三次",
        |room| {
            room.run("x", 3);
            room.order("x").status.state = TaskState::Failed;
        },
        ["收", OLD, "收", "收", DEAD],
    ),
    (
        "取消",
        |room| room.order("x").status.state = TaskState::Cancelled,
        ["收", OLD, "收", "收", DEAD],
    ),
    ("做完", |room| room.finish("x"), ["收", OLD, OLD, OLD, "收"]),
    (
        "做完，有缺口",
        |room| {
            room.run("x", 1);
            room.end("x");
        },
        ["收", OLD, OLD, OLD, "收"],
    ),
];

/// 旧单的每一种 × 新计划提到它的每一种，照表办；没有提到的别的旧单，不管收了什么，一样不变。
#[test]
fn old_orders_are_treated_as_the_table_says() {
    let n = || order("n", "deep-read", "ch2", "E1");
    let cannot =
        json!([{"need": "看原稿", "why": "字认不出", "gap_ref": ["E1"], "instead_of": ["x"]}]);
    let said = [
        json!([]),
        json!({"drop": ["x"]}),
        json!([instead(n(), &["x"])]),
        json!({"cannot_do": cannot}),
        json!([after("n", "report", "ch2", "E1", &["x"])]),
    ];
    for (what, change, expected) in TABLE {
        let mut room = Room::new(&["查全书。"]).with(json!([
            order("k", "scan", "book", "E1"),
            order("x", "close-check", "ch2", "E1"),
            order("z", "close-check", "ch4", "E1"),
        ]));
        change(&mut room);
        for (said, expected) in said.iter().zip(expected) {
            let got = match room.check(said.clone()) {
                Outcome::Planned(plan) => {
                    let x = [OrderKey("x".into())];
                    let got = match (&plan.withdrawn[..], &plan.ended[..]) {
                        ([], []) => "收",
                        (gone, []) if gone == x => "作废",
                        ([], gone) if gone == x => "收尾",
                        other => panic!("{what} {said}：{other:?}"),
                    };
                    assert_eq!(plan.waits, [], "{what} {said}");
                    let mut now = Room::new(&["查全书。"]);
                    (now.orders, now.gaps) = (room.orders.clone(), room.gaps.clone());
                    now.keep(*plan);
                    let others = |room: &Room| -> Vec<_> {
                        let kept = |old: &&Existing| got == "收" || old.order.key.0 != "x";
                        let old = room.orders.iter().filter(kept);
                        old.filter(|old| old.order.key.0 != "n").cloned().collect()
                    };
                    assert_eq!(others(&now), others(&room), "{what} {said}");
                    let refs = |basis: &Basis, key: &str| basis.refs[&OrderKey(key.into())].clone();
                    for key in ["k", "z"] {
                        assert_eq!(refs(&now.basis, key), refs(&room.basis, key));
                    }
                    got
                }
                other => {
                    let found = problems(other);
                    assert_eq!(found.len(), 1, "{what} {said}：{found:#?}");
                    found[0].code
                }
            };
            assert_eq!(got, expected, "{what} {said}");
        }
    }
}

/// 不认识的、写重了的旧单退回；一张旧单又去掉又顶替，照顶替的接，不要求接全。
#[test]
fn an_old_order_is_named_as_it_is() {
    let room = started();
    let found = problems(room.check(json!({"drop": ["c", "zz", "c"]})));
    let found: Vec<_> = found.iter().map(|one| (one.code, &*one.at)).collect();
    let zz = ("E_OLD_ORDER", "drop[1]");
    assert_eq!(found, [("E_UNKNOWN_FIELD", "drop[2]"), zz]);
    // 作废了的不在了，新单也不能用它的名字。
    let plan = room.plan(json!({"drop": ["c"]}));
    let mut room = room;
    room.keep(plan);
    assert_eq!(room.refused(json!({"drop": ["c"]}))[0].0, "E_OLD_ORDER");
    let again = json!([order("c", "scan", "ch3", "E1")]);
    let at = "orders[0]（“c”）.key".to_owned();
    assert_eq!(room.refused(again), [("E_DUP_ORDER_KEY", at)]);
    let page = super::cards::page(&room);
    assert!(page.contains("不能再用的名字：c。"), "{page}");
}

/// 作废的名字一直记着：又重排过几次，也不能再用。
#[test]
fn a_name_stays_used_after_more_replans() {
    let read = |key: &str| order(key, "close-check", "ch2", "E1");
    let mut room = Room::new(&["查第二章。"]).with(json!([read("b")]));
    for (key, old) in [("b-2", "b"), ("b-3", "b-2")] {
        room = room.with(json!([instead(read(key), &[old])]));
    }
    for used in ["b", "b-2"] {
        let again = json!([order(used, "scan", "ch4", "E1")]);
        assert_eq!(room.refused(again)[0].0, "E_DUP_ORDER_KEY", "{used}");
    }
    let page = super::cards::page(&room);
    assert!(page.contains("不能再用的名字：b、b-2。"), "{page}");
}

/// 结果不明、服务连不上、密钥被拒这些，等编辑处理完还接着做：不叫重排，数到几都不许顶替，不然就是重发。
#[test]
fn an_order_waiting_for_the_editor_is_not_replaced() {
    let status = None;
    for why in [
        GapWhy::ResultUnknown {},
        GapWhy::ServiceDown {},
        GapWhy::KeyRejected {},
        GapWhy::ModelMissing {},
        GapWhy::WouldNotAnswer {},
        GapWhy::ProviderError { status },
        GapWhy::StorageFailed {},
    ] {
        for stalled in [0, 2] {
            let mut room = started();
            room.run("b", stalled);
            stop(&mut room, "b", true, why.clone());
            assert_eq!(room.look(), Look::default(), "{why:?} {stalled}");
            let other = instead(order("b-2", "deep-read", "ch2", "E1"), &["b"]);
            let found = room.refused(json!([other]));
            assert_eq!(found[0].0, "E_OLD_ORDER", "{why:?} {stalled}");
        }
    }
}

/// 没开始的有人顶替，它管的几章要接全：几张合起来接全也行；不要了的写明去掉。
#[test]
fn a_chapter_does_not_leave_with_a_replaced_order() {
    let mut room = Room::new(&["查全书。"]).with(json!([
        order("k", "scan", "book", "E1"),
        order("x", "close-check", "ch1 ch2 ch3", "E1"),
        order("y", "reconcile", "book", "E1"),
    ]));
    let n = |key: &str, scope: &str| instead(order(key, "deep-read", scope, "E1"), &["x"]);
    let left = "x 还没有开始，顶替它的没有接全：第 1 章第 1 段到第 4 段、第 3 章第 1 段到第 4 段";
    assert_eq!(whys(&room, json!([n("n", "ch2")])), [left]);
    let plan = room.plan(json!([n("n", "ch2"), n("m", "ch1 ch3")]));
    assert_eq!(names(&plan.withdrawn), ["x"]);
    let plan = room.plan(json!({"orders": [n("n", "ch2")], "drop": ["x"]}));
    assert_eq!(names(&plan.withdrawn), ["x"]);
    assert_eq!(names(&named(&plan, "n").instead_of), ["x"]);
    // 不按段读的，管的是它对着的那一整样。
    let part = instead(order("n", "reconcile", "ch1", "E1"), &["y"]);
    assert_eq!(room.refused(json!([part]))[0].0, "E_ORDER_LEFT_OUT");
    // 做过几步的不用接全，说了做不到的也不用：到此为止，没核的几章是它的缺口。
    let cannot = json!({"cannot_do":
        [{"need": "看原稿", "why": "字认不出", "gap_ref": ["E1"], "instead_of": ["x"]}]});
    assert_eq!(names(&room.plan(cannot).ended), ["x"]);
    room.run("x", 2);
    room.order("x").checked = vec![chapter(1)];
    let mut room = room.with(json!([n("n", "ch2")]));
    let gaps: Vec<_> = room.gaps.iter().map(|one| &one.gap.spans[..]).collect();
    assert_eq!(gaps, [[span((5, 0), (12, 10))]]);
    assert_eq!(room.order("x").status.state, TaskState::DoneWithGaps);
}

/// 等着旧单的都改等顶替它的那几张：一张换几张、几张换一张、隔着一张、新单写着旧单的名字，都换。
#[test]
fn whoever_waited_for_an_old_order_waits_for_its_heirs() {
    let mut room = started();
    room.run("b", 2);
    room.order("d").order.depends_on = ["a", "b", "c"].map(|key| OrderKey(key.into())).to_vec();
    let read =
        |key: &str, scope: &str, olds: &[&str]| instead(order(key, "deep-read", scope, "E1"), olds);
    let plan = room.plan(json!([read("m", "ch2 ch3", &["b", "c"])]));
    assert_eq!(waits(&plan, "d"), ["a", "m"]);
    assert_eq!(plan.waits.len(), 1, "r 等的还是 d，不用改");
    let plan = room.plan(json!([
        read("m", "ch2", &["b"]),
        instead(order("n", "scan", "ch2 ch3", "E1"), &["b", "c"]),
        after("p", "archive", "book", "E1", &["b", "m"]),
    ]));
    assert_eq!(waits(&plan, "d"), ["a", "m", "n"]);
    assert_eq!(waits(&plan, "p"), ["m", "n"]);

    // d 自己也换了，它写着等 b：两头都换。
    let mut d = after("d-2", "reconcile-and-keep", "book", "E1", &["a", "b"]);
    d["instead_of"] = json!(["d"]);
    let plan = room.plan(json!([read("m", "ch2", &["b"]), d]));
    assert_eq!(
        (waits(&plan, "d-2"), waits(&plan, "r")),
        (vec!["a".to_owned(), "m".to_owned()], vec!["d-2".to_owned()],)
    );
    room.keep(plan);
    let on = &room.order("r").order.depends_on;
    assert_eq!(names(on), ["d-2"]);

    // 换完绕成了圈，说得出是哪几张。
    let mut room = started();
    room.run("b", 2);
    let mut m = after("m", "deep-read", "ch2", "E1", &["r"]);
    m["instead_of"] = json!(["b"]);
    let found = problems(room.check(json!([m])));
    assert_eq!(found[0].code, "E_CYCLE_OR_RECURSION");
    assert_eq!(found[0].why, "d、r、m 互相等着，谁也开不了头");
}

/// 没有提到的旧单，写着等谁的也不变：在做的等过一张做完了的，那是以前的事，不改也不抹掉。
#[test]
fn a_started_order_keeps_what_it_waited_for() {
    let mut room = Room::new(&["查前两章。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        after("b", "close-check", "ch2", "E1", &["a"]),
        after("c", "reconcile", "book", "E1", &["b"]),
    ]));
    room.finish("a");
    room.run("b", 0);
    let before = room.orders.clone();
    let plan = room.plan(json!([]));
    assert_eq!(plan.waits, []);
    room.keep(plan);
    assert_eq!(room.orders, before);
}

/// 还等着一张不会做完的，退回，等着的几张一次说全：换掉它、去掉等的、另排，都行。
#[test]
fn nothing_waits_for_an_order_that_will_not_finish() {
    let mut room = started();
    stop(&mut room, "b", true, GapWhy::SameError {});
    let told = "b 停下了，不会再往下做，d、r 还等着它";
    let found = problems(room.check(json!([])));
    assert_eq!(found[0].why, told);
    assert!(found[0].next.contains("drop") && found[0].next.contains("instead_of"));
    let cannot = |olds: &[&str]| json!([{"need": "看原稿", "why": "字认不出", "gap_ref": ["E1"], "instead_of": olds}]);
    let left = whys(&room, json!({"cannot_do": cannot(&["b"])}));
    assert_eq!(left, ["b 这次不再做了，d、r 还等着它"]);
    assert_eq!(
        whys(&room, json!({"drop": ["d"]})),
        ["d 这次不再做了，r 还等着它"]
    );

    let read = || instead(order("b-2", "deep-read", "ch2", "E1"), &["b"]);
    for (said, left) in [
        (json!({"drop": ["d", "r"]}), vec![]),
        (
            json!({"cannot_do": cannot(&["b", "d", "r"])}),
            vec!["b", "d", "r"],
        ),
        (json!([read()]), vec!["b"]),
    ] {
        let mut room = started();
        stop(&mut room, "b", true, GapWhy::SameError {});
        let plan = room.plan(said.clone());
        assert_eq!(plan.basis.replanned, [ReplanWhy::Blocked]);
        assert_eq!(names(&plan.ended), left, "{said}");
        room.keep(plan);
        // 为它重排过，不再叫。
        assert_eq!(room.look(), Look::default(), "{said}");
    }
}

/// 跟着停的几张：等的那张有人顶替了，回到没开始，那时写的缺口拿掉；没有的，去掉也行。
#[test]
fn an_order_stopped_along_goes_on_when_its_wait_is_replaced() {
    let mut room = started();
    room.run("b", 3);
    halt(&mut room);
    room.say("第四章也查。");
    let fourth = || order("x", "close-check", "ch4", "E2");
    let told = "b 停下了，不会再往下做，d、r 还等着它";
    assert_eq!(whys(&room, json!([fourth()])), [told]);
    room.plan(json!({"orders": [fourth()], "drop": ["d", "r"]}));
    let read = instead(order("b-2", "deep-read", "ch2", "E1"), &["b"]);
    let plan = room.plan(json!([fourth(), read]));
    assert_eq!(
        (waits(&plan, "d"), waits(&plan, "r")),
        (vec!["a".to_owned(), "b-2".to_owned()], vec!["d".to_owned()],)
    );
    room.keep(plan);
    for key in ["d", "r"] {
        assert_eq!(room.order(key).status.state, TaskState::Waiting);
    }
    let left: Vec<_> = room.gaps.iter().map(|one| one.order.0.as_str()).collect();
    assert_eq!(left, ["b"], "没核的那几段还在");
}

/// 数从几起：写了顶替的，接最大的那个，最多接 2；没有写的从 0，哪怕同一章、同一条要求。
#[test]
fn a_count_is_taken_over_only_when_it_is_said() {
    let mut room = Room::new(&["查全书。"]).with(json!([
        order("k", "scan", "book", "E1"),
        order("none", "close-check", "ch1", "E1"),
        order("two", "close-check", "ch2", "E1"),
        order("three", "close-check", "ch3", "E1"),
        order("one", "close-check", "ch4", "E1"),
    ]));
    room.run("two", 2);
    room.run("three", 3);
    halt(&mut room);
    room.run("one", 1);
    stop(&mut room, "one", true, GapWhy::BadAnswer {});
    for (olds, count) in [
        (&["two"][..], 2),
        (&["two", "three"], 2),
        (&["two", "none"], 2),
        (&["two", "one"], 2),
        // 最大的写在后面也一样。
        (&["none", "two"], 2),
        (&["one", "none"], 1),
        (&["none"], 0),
        (&[], 0),
    ] {
        let n = instead(order("n", "deep-read", "book", "E1"), olds);
        let mut said = vec![n];
        if !olds.contains(&"two") {
            said.push(instead(order("rest", "scan", "ch2", "E1"), &["two"]));
        }
        let plan = room.plan(json!(said));
        assert_eq!(named(&plan, "n").stalled, count, "{olds:?}");
    }
}

/// 顶替几张的，几张接的要求都接，编辑的原话一句不少，不管哪一张写在前面。
#[test]
fn an_heir_takes_what_every_one_of_them_was_asked() {
    let mut room = Room::new(&["查全书。", "人名别改。"]).with(json!([
        order("fresh", "close-check", "ch1", "E1"),
        order("two", "close-check", "ch2", "E1 E2"),
    ]));
    room.run("two", 2);
    for olds in [["fresh", "two"], ["two", "fresh"]] {
        let n = instead(order("n", "deep-read", "ch1 ch2", "E1"), &olds);
        let plan = room.plan(json!([n]));
        let asked = plan.orders[0].order.asked.as_deref();
        assert_eq!(asked, Some("查全书。\n人名别改。"), "{olds:?}");
    }
}

/// 接过来的数，头一批没有回来以前不算自己的：不提醒、不叫重排、不停，别的事叫的重排也不逼着交代。
/// 自己有了进展就清零；还是没有，停下，不再重排。
#[test]
fn an_heir_gets_one_batch_of_its_own() {
    let mut room = started();
    room.run("b", 2);
    let mut room = room.with(json!([instead(
        order("b-2", "deep-read", "ch2", "E1"),
        &["b"]
    )]));
    assert_eq!(room.basis.stalls, 1);
    assert_eq!(room.look(), Look::default());
    room.run("b-2", 2);
    room.order("b-2").counted = false;
    assert_eq!(room.look(), Look::default());
    room.plan(json!([]));

    room.run("b-2", 0);
    assert_eq!(room.look(), Look::default());
    room.run("b-2", 3);
    let halts = halt(&mut room);
    assert_eq!(
        (&*halts[0].order.0, names(&halts[0].behind)),
        ("b-2", vec!["d", "r"])
    );
    assert_eq!(room.look(), Look::default());
    // 答坏了、没做成的，数到了也停：不然换一张再答坏，永远停不下来。
    for state in [TaskState::Failed, TaskState::Interrupted] {
        let mut room = started();
        room.run("b", 3);
        stop(&mut room, "b", true, GapWhy::BadAnswer {});
        room.order("b").status.state = state;
        // 叫停的同时不为它重排，哪怕还有单等着它。
        assert_eq!(room.look().replan, [], "{state:?}");
        assert_eq!(halt(&mut room).len(), 1, "{state:?}");
        assert_eq!(room.look(), Look::default(), "{state:?}");
    }
}

/// 数到 2 的同一批里又停了、没做成，照样是停滞：叫重排，算次数，要交代，数接着；有没有单等着它都一样。
/// 没做成的收过尾，状态不再变：交代过了就不再叫，也不许别的单再等它。
#[test]
fn an_order_that_stalled_and_then_stopped_is_still_stalled() {
    use TaskState::{Failed, Interrupted};
    for (state, why) in [
        (Failed, GapWhy::BadAnswer {}),
        (Interrupted, GapWhy::BadAnswer {}),
        (Interrupted, GapWhy::SameError {}),
        (Interrupted, GapWhy::NoModel {}),
    ] {
        // 有 d 等着 b，没有单等着 c。
        for (key, scope) in [("b", "ch2"), ("c", "ch3")] {
            let what = format!("{key} {state:?} {why:?}");
            let mut room = started();
            room.run(key, 2);
            stop(&mut room, key, true, why.clone());
            room.order(key).status.state = state;
            let look = room.look();
            assert_eq!(look.replan, [ReplanWhy::Stalled], "{what}");
            assert_eq!((look.remind.len(), look.stop.len()), (0, 0), "{what}");
            let left = format!("{key} 连着 2 次没有进展，还没有交代");
            assert_eq!(whys(&room, json!([])), [left], "{what}");
            let said = "｜连着 2 次没有进展，要交代｜";
            assert!(super::cards::page(&room).contains(said), "{what}");

            let next = instead(order("n", "deep-read", scope, "E1"), &[key]);
            let plan = room.plan(json!([next]));
            assert_eq!(plan.orders[0].stalled, 2, "{what}");
            assert_eq!(plan.basis.stalls, 1, "{what}");
            room.keep(plan);
            assert_eq!(room.look(), Look::default(), "{what}");
            assert!(!super::cards::page(&room).contains(said), "{what}");
            room.plan(json!([]));
            let late = json!([after("p", "reconcile", "ch1", "E1", &[key])]);
            match state {
                Failed => assert_eq!(room.refused(late)[0].0, "E_DEPENDS_ON", "{what}"),
                _ => drop(room.plan(late)),
            }
        }
    }
    // 早就停了的，不跟着等的那一张再停一遍：那样写回去，停的原因就丢了。
    let mut room = started();
    room.run("d", 2);
    stop(&mut room, "d", true, GapWhy::BadAnswer {});
    room.run("b", 3);
    assert_eq!(halt(&mut room)[0].behind, []);
}

/// 每一次都说做不到、另排一张从头数的，也有个头：次数用完，停着的停滞单不会再有下一批，当场停下告诉编辑。
#[test]
fn starting_over_from_nothing_runs_out() {
    for state in [TaskState::Failed, TaskState::Interrupted] {
        let pair = |time: u32| {
            let key = format!("b-{time}");
            let wait = after(&format!("d-{time}"), "reconcile", "book", "E1", &[&key]);
            [order(&key, "close-check", "ch2", "E1"), wait]
        };
        let mut room = Room::new(&["查第二章。"]).with(json!(pair(0)));
        for time in 0..STALL_REPLANS {
            let key = format!("b-{time}");
            room.run(&key, 2);
            stop(&mut room, &key, true, GapWhy::BadAnswer {});
            room.order(&key).status.state = state;
            let look = room.look();
            assert_eq!(look.replan, [ReplanWhy::Stalled], "{state:?} {time}");
            assert_eq!(look.stop, [], "{state:?} {time}");
            let cannot = json!([{"need": "换个模型", "why": "总是答坏", "gap_ref": ["E1"], "instead_of": [key]}]);
            room = room.with(json!({
                "orders": pair(time + 1), "drop": [format!("d-{time}")], "cannot_do": cannot,
            }));
        }
        let last = format!("b-{STALL_REPLANS}");
        assert_eq!(room.order(&last).status.stalled, 0);
        room.run(&last, 2);
        // 还在做的有下一批，照常提醒。
        assert_eq!((room.look().remind.len(), room.look().stop.len()), (1, 0));
        stop(&mut room, &last, true, GapWhy::BadAnswer {});
        room.order(&last).status.state = state;
        assert_eq!(room.look().replan, [], "{state:?}");
        let halts = halt(&mut room);
        let [stopped] = &halts[..] else {
            panic!("停一支：{halts:#?}")
        };
        assert_eq!(stopped.order.0, last);
        let behind = format!("d-{STALL_REPLANS}");
        assert_eq!(names(&stopped.behind), [behind]);
        assert_eq!(room.look(), Look::default(), "{state:?}");
        room.basis.stalls = 0;
        assert_eq!(room.look(), Look::default(), "停下以后不再为它重排");
    }
}

/// 停滞的每一张都要交代，一张也不漏；别的事叫的重排，次数用完了的，一样。
#[test]
fn every_stalled_order_is_accounted_for() {
    let mut room = started();
    for key in ["b", "c"] {
        room.run(key, 2);
    }
    let read = |olds: &[&str]| instead(order("m", "deep-read", "ch2 ch3", "E1"), olds);
    let left = |key: &str| format!("{key} 连着 2 次没有进展，还没有交代");
    assert_eq!(whys(&room, json!([])), [left("b"), left("c")]);
    assert_eq!(whys(&room, json!([read(&["b"])])), [left("c")]);
    room.plan(json!([read(&["b", "c"])]));
    room.basis.stalls = STALL_REPLANS;
    assert_eq!(whys(&room, json!([read(&["c"])])), [left("b")]);
}

/// 为停滞重排的次数有上限：用完以后只提醒，写明再这样就停，数到 3 照停。清了零的再叫。
#[test]
fn replans_for_no_progress_run_out() {
    let one = |time: u32| {
        let name = ["close-check", "deep-read"][time as usize / 5];
        order(
            &format!("a-{time}"),
            name,
            &format!("ch{}", time % 5 + time / 5),
            "E1",
        )
    };
    let all: Vec<_> = (1..=STALL_REPLANS + 1).map(one).collect();
    let mut room = Room::new(&["查全书。"]).with(json!(all));
    for time in 1..=STALL_REPLANS {
        let key = format!("a-{time}");
        room.run(&key, 2);
        assert_eq!(room.look().replan, [ReplanWhy::Stalled], "{time}");
        let next = order(&format!("n-{time}"), "ask", "book", "E1");
        room = room.with(json!([instead(next, &[&key])]));
        room.finish(&format!("n-{time}"));
        assert_eq!(room.basis.stalls, time);
    }
    let last = format!("a-{}", STALL_REPLANS + 1);
    room.run(&last, 2);
    let look = room.look();
    assert_eq!((look.replan.len(), look.stop.len()), (0, 0));
    assert!(look.remind[0].text.contains("次数用完了"), "{look:?}");
    // 别的事叫的重排不算在里面。
    room.say("标点也看看。");
    let ask = instead(order("n", "ask", "book", "E1 E2"), &[&last]);
    let plan = room.plan(json!([ask]));
    assert_eq!(plan.basis.replanned, [ReplanWhy::RequestChanged]);
    assert_eq!(plan.basis.stalls, STALL_REPLANS);
    room.basis.stalls = 0;
    assert!(room.look().replan.contains(&ReplanWhy::Stalled));
    room.run(&last, 3);
    assert_eq!(room.look().stop.len(), 1);
}

/// 撤回了的要求：没开始的单接的全撤回了，要去掉，一张一张说；还接着别的、已经开始的不用管。
#[test]
fn an_order_nobody_asked_for_any_more_is_dropped() {
    let mut room = Room::new(&["查标点。", "查人名。"]);
    room.can.clear();
    let mut room = room.with(json!([
        order("a", "scan", "ch1", "E1"),
        order("b", "scan", "ch2", "E1"),
        order("c", "scan", "ch3", "E1 E2"),
        order("d", "scan", "ch4", "E1"),
        order("q", "ask", "book", "E1"),
    ]));
    room.run("d", 0);
    room.requests[0].withdrawn = true;
    let gone = |key: &str| format!("{key} 接的要求编辑都撤回了");
    assert_eq!(whys(&room, json!([])), [gone("a"), gone("b"), gone("q")]);
    let plan = room.plan(json!({"drop": ["a", "b", "q"]}));
    assert_eq!(names(&plan.withdrawn), ["a", "b", "q"]);
    room.keep(plan);
    assert_eq!(room.gaps, [], "作废的，缺口一起拿掉");
    assert_eq!(room.look(), Look::default());

    // 全撤回了，停滞的那张也交代得了：没有编号可写，就不写。
    room.requests[1].withdrawn = true;
    room.run("d", 2);
    let cannot = |olds: &[&str]| {
        let cannot = json!([{"need": "不用做了", "why": "编辑撤回了", "instead_of": olds}]);
        json!({"drop": ["c"], "cannot_do": cannot})
    };
    let plan = room.plan(cannot(&["d"]));
    assert_eq!((names(&plan.ended), plan.basis.lacks.len()), (vec!["d"], 0));
    let at = "cannot_do[0].gap_ref".to_owned();
    assert_eq!(room.refused(cannot(&[]))[0], ("E_MISSING_FIELD", at));
}

/// 每条还有效的要求都要有单接着，留着的旧单也算；只有它接着的那张去掉了、没做成的，要另有人接。
/// 编辑自己取消的，不逼着再排一遍。
#[test]
fn a_request_does_not_leave_with_its_order() {
    let mut room = Room::new(&["查第一章。", "查第二章。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E2"),
    ]));
    room.finish("a");
    room.say("查第三章。");
    let third = || order("c", "close-check", "ch3", "E3");
    let left = |number: u32| format!("编辑的要求 E{number} 没有一张单接着");
    assert_eq!(whys(&room, json!([])), [left(3)]);
    room.plan(json!([third()]));
    let dropped = json!({"orders": [third()], "drop": ["b"]});
    assert_eq!(whys(&room, dropped), [left(2)]);
    for (state, found) in [
        (TaskState::Cancelled, vec![]),
        (TaskState::Failed, vec![left(2)]),
    ] {
        room.order("b").status.state = state;
        match found.is_empty() {
            true => drop(room.plan(json!([third()]))),
            false => assert_eq!(whys(&room, json!([third()])), found),
        }
    }
    // 顶替它的没有写 E2，也照接，编辑的原话带得到；自己又去掉了，原来那张收了尾，也不算还有人接。
    let other = instead(order("b-2", "deep-read", "ch2", "E1"), &["b"]);
    let plan = room.plan(json!([third(), other]));
    let asked = named(&plan, "b-2").order.asked.as_deref();
    assert_eq!(asked, Some("查第一章。\n查第二章。"));
    room.keep(plan);
    assert_eq!(whys(&room, json!({"drop": ["b-2"]})), [left(2)]);
}

/// 收了尾交代给别人的，又重排过几次也还是交代过了：接着它的那张再去掉，它的要求就没有人接。
#[test]
fn what_was_handed_over_stays_handed_over() {
    let mut room = Room::new(&["查第一章。", "查第二章。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E2"),
    ]));
    room.run("b", 2);
    let next = instead(order("b-2", "deep-read", "ch2", "E2"), &["b"]);
    let mut room = room.with(json!([next]));
    let state = room.order("b").status.state;
    assert_eq!(state, TaskState::DoneWithGaps);
    let room = room.with(json!([order("s", "scan", "ch1", "E1")]));
    let left = whys(&room, json!({"drop": ["b-2"]}));
    assert_eq!(left, ["编辑的要求 E2 没有一张单接着"]);
}

/// 重做只拦一种：和留着的、还没收尾的那张一模一样。换一样就行，写明顶替它也行，做完的不拦。
#[test]
fn only_an_exact_copy_is_refused() {
    let scan = |key: &str, words: Value, scope: &str, refs: &str| {
        let mut order = order(key, "scan", scope, refs);
        order["params"] = json!({"words": {"words": words}});
        order
    };
    let lamp = || json!(["灯"]);
    type Break = fn(&mut Room);
    let open: [Break; 4] = [
        |_| {},
        |room| room.run("a", 1),
        |room| stop(room, "a", true, GapWhy::SameError {}),
        |room| stop(room, "a", false, refused()),
    ];
    for (at, change) in open.into_iter().enumerate() {
        let room = Room::new(&["灯是谁修的？", "查全书。"]);
        let mut room = room.with(json!([
            scan("a", lamp(), "ch1 ch2", "E1"),
            order("k", "close-check", "book", "E1 E2"),
        ]));
        change(&mut room);
        let copy = scan("b", lamp(), "ch1 ch2", "E1");
        let found = problems(room.check(json!([copy])));
        assert_eq!((found.len(), found[0].code), (1, "E_REPEATED"), "{at}");
        assert_eq!(found[0].why, "和 a 一模一样，那张还没有收尾");
        for other in [
            scan("b", json!(["灯泡"]), "ch1 ch2", "E1"),
            scan("b", lamp(), "ch1", "E1"),
            scan("b", lamp(), "ch1 ch3", "E1"),
            scan("b", lamp(), "ch1 ch2", "E1 E2"),
            order("b", "deep-read", "ch1 ch2", "E1"),
        ] {
            room.plan(json!([other]));
        }
        room.finish("a");
        room.plan(json!([copy]));
    }
    // 停放的照原样再来一次，写明顶替它：数接着，三次还不行就停。
    let mut room = started();
    room.run("b", 1);
    stop(&mut room, "b", true, GapWhy::BadAnswer {});
    let again = instead(order("b-2", "close-check", "ch2", "E1"), &["b"]);
    assert_eq!(room.plan(json!([again])).orders[0].stalled, 1);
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

    // 停放了的不会再写，不用等它：等它反而排不成。
    let mut room = writing("archive", "ch1");
    stop(&mut room, "a", true, GapWhy::SameError {});
    room.plan(json!([order("b", "archive", "ch1 ch2", "E1 E2")]));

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

/// 换了等谁，原来排好的先后可能没了：两张旧单写同一片档案，也要说。
#[test]
fn an_order_lost_with_its_replaced_wait_is_said() {
    let mut room = Room::new(&["记档案。"]).with(json!([
        order("a", "archive", "ch1", "E1"),
        after("m", "close-check", "ch1", "E1", &["a"]),
        after("z", "reconcile-and-keep", "ch1", "E1", &["m"]),
    ]));
    room.run("a", 0);
    let read = |before: &[&str]| {
        let read = after("n", "deep-read", "ch1", "E1", before);
        json!([instead(read, &["m"])])
    };
    let found = problems(room.check(read(&[])));
    assert_eq!((found.len(), found[0].code), (1, "E_WRITE_CONFLICT"));
    assert_eq!(found[0].why, "z 和 a 写同一片档案");
    room.plan(read(&["a"]));
}

/// 撞在一起的再多，一张单也只报一条；退回的话有长短，说不完的写明还有几处。
#[test]
fn a_send_back_stays_short() {
    let mut room = Room::new(&["记档案。"]).with(json!([order("a1", "archive", "ch1", "E1")]));
    for number in 2..=12 {
        let mut next = room.order("a1").clone();
        next.order.key.0 = format!("a{number}");
        next.order.depends_on = vec![OrderKey(format!("a{}", number - 1))];
        room.orders.push(next);
    }
    let found = problems(room.check(json!([order("n", "archive", "ch1 ch2", "E1")])));
    assert_eq!(found.len(), 1);
    let some = "和 a1、a2、a3、a4、a5、a6、a7、a8、a9、a10等 12 个 写同一片档案";
    assert_eq!(found[0].why, some);
    let many = (1..=400).map(|number| order(&format!("n{number}"), "archive", "ch1", "E1"));
    let many = json!(many.collect::<Vec<_>>());
    let Outcome::SendBack { problems, say } = room.check(many) else {
        panic!("应当退回")
    };
    assert_eq!(problems.len(), 400);
    let size = say.chars().count();
    assert!(
        (SEND_BACK_CHARS / 2..SEND_BACK_CHARS + 100).contains(&size),
        "{size}"
    );
    assert!(say.starts_with("计划没有通过，有 400 处要改。"), "{say}");
    assert!(say.contains("处没有列出来，先改这些。"), "{say}");
}

/// 缺口可以补：只排没核的那几段，原来那张不用动。
#[test]
fn a_gap_can_be_filled() {
    let mut room = started();
    let left = span((7, 0), (8, 10));
    room.run("b", 0);
    room.order("b").checked = vec![span((5, 0), (6, 10))];
    room.order("b").status.why = Some(GapWhy::BadAnswer {});
    room.end("b");
    let target = room.places[2].target;
    room.places.push(place("gap-1", target, vec![left]));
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
    stop(&mut room, "b", true, GapWhy::BadAnswer {});
    let gap = Gap {
        step: None,
        spans: vec![chapter(2)],
        why: GapWhy::BadAnswer {},
    };
    room.leave("b", &[gap]);
    room.requests[1].withdrawn = true;
    for refs in ["G1", "E1 G1"] {
        let plan = room.plan(json!([order("b-2", "close-check", "ch2", refs)]));
        let asked = plan.orders[0].order.asked.as_deref();
        assert_eq!(asked, Some("细查第二章。"), "{refs}");
    }
    let room = room.with(json!([order("b-2", "close-check", "ch2", "G1")]));
    let refs: Vec<_> = room.basis.refs[&OrderKey("b-2".into())].iter().collect();
    assert_eq!(refs, [&Ref::Request(1)]);
    let page = super::cards::page(&room);
    let line = "- b-2｜分段细查（分段细查）｜第 2 章第 1 段到第 4 段｜接 E1｜没开始";
    assert!(page.contains(line), "{page}");
}

/// 每张单都要守的原话，写过一次以后的新单都带着；留着的旧单不动，编辑撤回了的不再带。
#[test]
fn what_every_order_keeps_to_is_kept() {
    let mut room = Room::new(&["查全书。", "人名别改。"]);
    let first = [order("a", "close-check", "ch1", "E1 E2")];
    let mut room = {
        let plan = room.plan(json!({"orders": first, "constraints": ["E2"]}));
        room.keep(plan);
        room
    };
    let asked = |room: &Room| {
        let plan = room.plan(json!([order("b", "close-check", "ch2", "E1")]));
        assert_eq!(plan.waits, []);
        plan.orders[0].order.asked.clone().unwrap()
    };
    assert_eq!(asked(&room), "查全书。\n人名别改。");
    room.requests[1].withdrawn = true;
    assert_eq!(asked(&room), "查全书。");
}

/// 说过做不到的，几条是几条，都编进缺口的号里；下次忘了写也还在。有单写上它的号、接了只有它接着的要求，
/// 编辑撤回了，才去掉；能力有了，就得有人去做。
#[test]
fn what_could_not_be_done_is_not_forgotten() {
    let cannot = |need: &str, refs: &str| {
        let refs: Vec<_> = refs.split(' ').collect();
        json!({"need": need, "why": "要查出处", "gap_ref": refs})
    };
    let mut room = Room::new(&["查全书。", "这首诗是谁写的？", "封面的字对不对？"]);
    room.can.remove(&Need::WebSearch);
    let mut room = room.with(json!({
        "orders": [order("a", "close-check", "book", "E1")],
        "cannot_do": [cannot("web_search", "E2"), cannot("看封面图", "E1 E3")],
    }));
    let page = super::cards::page(&room);
    for line in [
        "【缺口】2 处。没有核过，不能说没有问题。\n",
        "G1：做不到：要web_search，要查出处（E2）\n",
        "G2：做不到：要看封面图，要查出处（E1、E3）\n",
    ] {
        assert!(page.contains(line), "{page}");
    }
    let lacks = |room: &Room, said: Value| -> Vec<String> {
        let lacks = room.plan(said).basis.lacks.into_iter();
        lacks.map(|one| one.what).collect()
    };
    let both = ["web_search", "看封面图"];
    let new = |refs: &str| json!([order("n", "scan", "ch1", refs)]);
    assert_eq!(lacks(&room, json!([])), both);
    // 接的是大家都接着的那一条，说不上是去做它。
    assert_eq!(lacks(&room, new("E1")), both);
    assert_eq!(lacks(&room, new("E2")), ["看封面图"]);
    assert_eq!(lacks(&room, new("G1")), ["看封面图"]);
    assert_eq!(lacks(&room, new("G2")), ["web_search"]);
    // 写上号的，接着它原来接的那几条，也说得出补的是什么。
    let plan = room.plan(new("G2"));
    let one = &plan.orders[0].order;
    assert_eq!(one.asked.as_deref(), Some("查全书。\n封面的字对不对？"));
    assert_eq!(one.why, "原来做不到的：要看封面图");
    // 又说了一遍的不添第二条。
    let again = json!({"cannot_do": [cannot("web_search", "E2")]});
    assert_eq!(lacks(&room, again), both);

    room.can.insert(Need::WebSearch);
    let page = super::cards::page(&room);
    assert!(
        page.contains("G1：原来做不到，现在有了，还没有人做：要web_search"),
        "{page}"
    );
    assert_eq!(whys(&room, json!([])), ["编辑的要求 E2 没有一张单接着"]);
    room.requests[1].withdrawn = true;
    assert_eq!(lacks(&room, json!([])), ["看封面图"]);

    // 只有做不到的，又撤回了：没有什么可排，也合格。
    let mut room = Room::new(&["封面的字对不对？"]).with(json!({
        "cannot_do": [cannot("看封面图", "E1")],
    }));
    room.requests[0].withdrawn = true;
    assert_eq!(lacks(&room, json!([])), [""; 0]);

    // 它的要求别的单也接着：写上它的号才算有人去做。那张单作废了，要求就只有它接着。
    let room = Room::new(&["查全书。"]).with(json!({
        "orders": [order("x", "close-check", "book", "E1")],
        "cannot_do": [cannot("看封面图", "E1")],
    }));
    assert_eq!(lacks(&room, new("E1")), ["看封面图"]);
    assert_eq!(lacks(&room, new("G1")), [""; 0]);
    let room = room.with(json!({"drop": ["x"]}));
    assert_eq!(lacks(&room, new("E1")), [""; 0]);
}

/// 说做不到了的旧单，它接的要求算在那一条上：能力有了，照样叫人去做，旧单收过尾也不算接着。
/// 开不了工的，一去掉了事也一样：要求要有人接，缺口留着。
#[test]
fn a_given_up_order_does_not_hold_its_request() {
    let asking = || {
        let mut room = Room::new(&["查全书。", "灯是谁修的？"]);
        room.can.clear();
        room.with(json!([
            order("a", "close-check", "book", "E1"),
            order("q", "ask", "book", "E2"),
        ]))
    };
    let left = ["编辑的要求 E2 没有一张单接着"];
    let mut room = asking().with(json!({"cannot_do":
        [{"need": "tool_loop", "why": "要来回取原文", "gap_ref": ["E1"], "instead_of": ["q"]}]}));
    let both = [Ref::Request(1), Ref::Request(2)].into();
    assert_eq!(room.basis.lacks[0].refs, both);
    room.plan(json!([]));
    room.can.insert(Need::ToolLoop);
    assert_eq!(whys(&room, json!([])), left);
    let plan = room.plan(json!([order("q-2", "ask", "book", "E2")]));
    assert_eq!(plan.basis.lacks, []);

    let dropped = |refs: &str| json!({"orders": [order("s", "scan", "ch1", refs)], "drop": ["q"]});
    let room = asking();
    assert_eq!(whys(&room, dropped("E1")), left);
    let gaps = room.gaps.clone();
    let room = room.with(dropped("E2"));
    assert_eq!(room.gaps, gaps);
}

/// 计划照什么排的，存进库里再取出来一字不差。
#[test]
fn what_a_plan_was_based_on_survives_the_store() {
    let mut room = started();
    room.run("b", 2);
    room.wonder(1, &[chapter(1)], Some("a"));
    let plan = room.plan(json!([instead(
        order("b-2", "deep-read", "ch2", "E1 Q1"),
        &["b"]
    )]));
    let text = serde_json::to_string(&plan.basis).unwrap();
    assert_eq!(serde_json::from_str::<Basis>(&text).unwrap(), plan.basis);
    assert!(text.contains(r#""b-2":["E1","Q1"]"#), "{text}");
}

#[test]
fn a_question_at_a_point_needs_someone_covering_that_place() {
    let mut room = Room::new(&["核对第一章。"]);
    room.layout = Layout::new((1..=16).map(|number| Block {
        paragraph: id(number),
        len: if matches!(number, 2 | 14) { 0 } else { 10 },
        chapter: Some((number - 1) / 4 + 1),
    }));
    let mut room = room.with(json!([order("a", "reconcile", "ch1", "E1")]));
    for at in [
        (1, 3),
        (1, 0),
        (2, 0),
        (4, 10),
        (13, 3),
        (5, 0),
        (14, 0),
        (16, 10),
    ] {
        room.questions.clear();
        room.wonder(1, &[span(at, at)], None);
        let expected = if at.0 <= 4 {
            vec![]
        } else {
            vec![ReplanWhy::NewQuestions]
        };
        assert_eq!(room.look().replan, expected, "{at:?}");
    }
}
