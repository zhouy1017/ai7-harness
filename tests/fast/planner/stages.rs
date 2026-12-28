//! 审阅标准：先定下来再判断对错；改了以后，没开始的单换成新的。

use ai7_agent::planner::{first_standard, restandard};

use super::*;

/// 没有标准：判断类的一张也不出，先单独做定标准的那一张；定下来，同一份答复直接合格。
#[test]
fn the_standard_comes_first() {
    let mut room = Room::new(&["查全书。"]);
    let standard = room.standard.take();
    let orders = json!([order("check-1", "close-check", "book", "E1")]);
    let Outcome::StandardFirst(first) = room.check(orders.clone()) else {
        panic!("先定标准");
    };
    assert_eq!(first.order.work.kind(), WorkKind::SetStandard);
    assert_eq!(first.order.spans, [whole()]);
    assert_eq!(first.order.asked.as_deref(), Some("查全书。"));
    assert_eq!(first.order.steps, room.how.steps);
    assert_eq!(first_standard(&room.desk()).as_ref(), Some(&*first));

    // 毛病照样先说，不等标准定完才退。
    let found = room.refused(json!([order("check-1", "nope", "book", "E1")]));
    assert_eq!(found[0].0, "E_UNKNOWN_FRAGMENT");
    // 不判断对错的不用等。
    let archive = json!([order("notes-1", "archive", "book", "E1")]);
    assert!(matches!(room.check(archive), Outcome::Planned(_)));

    room.orders.push(existing(*first));
    room.finish("standard");
    room.standard = standard;
    assert_eq!(first_standard(&room.desk()), None);
    let plan = room.plan(orders);
    assert_eq!(keys(&plan.orders), ["check-1"]);
    let work = &plan.orders[0].order.work;
    assert_eq!(work.standard(), room.standard.as_ref());
    // 定标准的那一张接过要求，不等于有人去查了。
    let found = room.refused(json!([]));
    assert_eq!(found[0].0, "E_REQUEST_LEFT_OUT");
}

/// 定标准的那一张没做成，再定一次用新的名字。
#[test]
fn a_second_try_has_its_own_name() {
    let mut room = Room::new(&["查全书。"]);
    room.standard = None;
    let first = first_standard(&room.desk()).unwrap();
    room.orders.push(existing(first));
    let next = first_standard(&room.desk()).unwrap();
    assert_eq!(next.order.key.0, "standard-2");

    // 没开始就作废了的，名字也用过了。
    room.standard = sample("normal").order.work.standard().cloned();
    let check = order("a", "close-check", "ch1", "E1");
    let plan = room.plan(json!({"orders": [check], "drop": ["standard"]}));
    assert_eq!(plan.withdrawn, [OrderKey("standard".into())]);
    room.keep(plan);
    room.standard = None;
    let next = first_standard(&room.desk()).unwrap();
    assert_eq!(next.order.key.0, "standard-2");
}

/// 标准改了：没开始的换成带新标准的，名字和别的都不变，停着、一步没做的也算没开始；
/// 在做的、做完的、做到一半停下的、不判断对错的不动。
#[test]
fn only_orders_not_begun_take_the_new_standard() {
    let mut room = Room::new(&["查全书。", "记档案。"]).with(json!([
        order("a", "close-check", "ch1", "E1"),
        order("b", "close-check", "ch2", "E1"),
        order("c", "close-check", "ch3", "E1"),
        order("notes", "archive", "book", "E2"),
        order("half", "scan", "ch1", "E1"),
        order("held", "scan", "ch2", "E1"),
    ]));
    room.finish("a");
    room.run("b", 0);
    room.run("half", 0);
    for key in ["half", "held"] {
        room.order(key).status.state = TaskState::Interrupted;
    }
    let old = room.standard.clone().unwrap();
    assert_eq!(restandard(&room.orders, &old), []);
    let mut new = old;
    new.book.allowed.push("书名里的异体字".into());
    let changed = restandard(&room.orders, &new);
    let names: Vec<_> = changed.iter().map(|one| &*one.key.0).collect();
    assert_eq!(names, ["c", "held"]);
    for one in changed {
        assert_eq!(one.work.standard(), Some(&new));
        let before = &room.order(&one.key.0).order;
        let same = WorkOrder {
            work: before.work.clone(),
            ..one
        };
        assert_eq!(same, *before);
    }
}
