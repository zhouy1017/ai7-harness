//! 取用不了的应答、同样的错、停滞：什么时候停下，编辑点“继续试”以后怎么接着来。

use ai7_protocol::{
    ids::{AttemptId, ManuscriptId, VersionId},
    work::{
        order::{GapWhy, Target, Work, WorkOrder},
        status::{Denial, SendOutcome, UnknownWhy},
    },
};
use ai7_runtime::{
    gate::{Checked, Para},
    guard::{self, Answered, Now, Receipt},
};

use super::desk::{Desk, denied, go, receipt, through};

fn unusable(desk: &Desk, attempt: AttemptId) {
    desk.write(move |write| guard::unusable(write, attempt));
}

/// 答得不合格式：原样重问一次，用原来的键、写明替哪一次；还不行就停，编辑点了“继续试”才再来。
#[test]
fn a_malformed_answer_is_asked_again_once() {
    let mut desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(1);
    let piece = desk.whole(&order);
    let first = desk.send(&piece, &line).attempt();
    desk.receive(first, receipt(SendOutcome::Completed));
    unusable(&desk, first);
    // 再记一次不重数。
    unusable(&desk, first);
    let again = go(desk.look(&piece, &line));
    assert_eq!(again.resends, Some(first));
    let second = desk.send(&piece, &line).attempt();
    desk.receive(second, receipt(SendOutcome::Completed));
    unusable(&desk, second);
    desk.restart();
    let Answered::Refused { refused, .. } = desk.register(&piece, &line) else {
        panic!("重问过一次了");
    };
    assert_eq!(
        (refused.denial, refused.why),
        (Denial::SameError, Some(GapWhy::BadAnswer {}))
    );
    let numbers = "SELECT number || ' ' || (resends IS NOT NULL) || ' ' || (SELECT count(*) FROM repeat_guard_keys)
        FROM attempts ORDER BY seq";
    assert_eq!(desk.all(numbers), ["1 0 1", "2 1 1"]);
    // 另一个任务是编辑又要做一次，不受它限制。
    assert_eq!(
        go(desk.look(&desk.whole(&desk.open(1)), &line)).resends,
        Some(second)
    );

    let task = order.task;
    desk.write(move |write| guard::try_again(write, task));
    let third = desk.send(&piece, &line).attempt();
    // 放开以后从头数：又能重问一次。
    desk.receive(third, receipt(SendOutcome::Completed));
    unusable(&desk, third);
    assert_eq!(go(desk.look(&piece, &line)).resends, Some(third));
}

/// 同样的错在同一类工作上连着三次就停，换一窗也一样；中间做成过一次就从头数。连不上、限流的不算。
#[test]
fn the_same_error_three_times_stops_this_task_only() {
    let desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(10);
    let window = |at: u32| desk.window(&order, at, at as usize, at as usize);
    let fails = |at: u32, outcome, why| {
        let sent = desk.send(&window(at), &line).attempt();
        desk.receive(
            sent,
            Receipt {
                why,
                ..receipt(outcome)
            },
        );
    };
    let rejected = Some(UnknownWhy::KeyRejected);
    fails(0, SendOutcome::Unknown, rejected);
    fails(1, SendOutcome::Unknown, rejected);
    for (at, outcome, why) in [
        (2, SendOutcome::RateLimited, None),
        (3, SendOutcome::WindowExhausted, None),
        (4, SendOutcome::Unknown, Some(UnknownWhy::NotConnected)),
    ] {
        fails(at, outcome, why);
    }
    desk.done(&window(5), &line);
    fails(6, SendOutcome::Unknown, rejected);
    fails(7, SendOutcome::Unknown, rejected);
    fails(8, SendOutcome::Unknown, rejected);
    let Answered::Refused { refused, .. } = desk.register(&window(9), &line) else {
        panic!("连着三次了");
    };
    assert_eq!(
        (refused.denial, refused.why),
        (Denial::SameError, Some(GapWhy::SameError {}))
    );
    // 别的任务照发。
    let other = desk.open(1);
    go(desk.look(&desk.window(&other, 0, 9, 9), &line));
    let task = order.task;
    desk.write(move |write| guard::try_again(write, task));
    go(desk.look(&window(9), &line));
    // 放开的是计数，不是那几次不明的。
    assert_eq!(denied(desk.look(&window(8), &line)), Denial::ResultUnknown);
}

/// 连着读的，在自己那一版上一窗一窗都算核过；换到对调过两段的一版上，还没有比过，不算。
#[test]
fn progress_on_a_reading_counts_only_what_is_still_in_place() {
    let desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open_as(2, |order| {
        let standard = order.work.standard().unwrap().clone();
        order.work = Work::DeepRead { standard };
    });
    desk.done(&desk.window(&order, 0, 0, 4), &line);
    desk.done(&desk.window(&order, 1, 5, 9), &line);
    let (draft, now, store) = (desk.draft(), desk.now(), desk.store());
    let left = |order: &WorkOrder, draft: &[Para]| {
        let checked = guard::progress(&store.read().unwrap(), order, draft, &now).unwrap();
        let spans = desk.whole(order).spans;
        checked.left(draft, &spans).unwrap()
    };
    assert!(left(&order, &draft).is_empty());
    let mut newer = order;
    newer.grant.version = VersionId::random();
    assert!(left(&newer, &draft).is_empty(), "一段也没有动");
    let mut swapped = draft;
    swapped.swap(1, 3);
    assert_eq!(left(&newer, &swapped), desk.window(&newer, 0, 0, 4).spans);
}

/// 进展的账照库里的发送记录重排：重启前后一样，换个切法再核一遍不算，别的任务核过的不接进来。
#[test]
fn progress_is_counted_again_from_the_book() {
    let mut desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(3);
    desk.done(&desk.window(&order, 0, 0, 4), &line);
    let (draft, now) = (desk.draft(), desk.now());
    let before = guard::progress(&desk.store().read().unwrap(), &order, &draft, &now).unwrap();
    desk.restart();
    let mut after = guard::progress(&desk.store().read().unwrap(), &order, &draft, &now).unwrap();
    assert_eq!(before, after);
    let left = |checked: &Checked, first, last| {
        checked
            .left(&draft, &desk.window(&order, 0, first, last).spans)
            .unwrap()
            .len()
    };
    assert_eq!((left(&after, 0, 4), left(&after, 0, 5)), (0, 1));
    assert_eq!(
        after.add(&draft, &desk.window(&order, 1, 2, 5).spans),
        Ok(10)
    );
    let nothing = Checked::default();
    let account = |order: &WorkOrder, now: &Now| {
        guard::progress(&desk.store().read().unwrap(), order, &draft, now).unwrap()
    };
    assert_eq!(account(&desk.open(1), &now), nothing);
    // 同一个任务里，另一类工作、另一个目标，各有各的账；用的整包撤回了的不算。
    let mut other = order.clone();
    other.target = Target::Manuscript {
        manuscript: ManuscriptId::random(),
    };
    assert_eq!(account(&other, &now), nothing);
    let mut other = order.clone();
    let standard = order.work.standard().unwrap().clone();
    other.work = Work::Scan { standard };
    assert_eq!(account(&other, &now), nothing);
    let mut later = now.clone();
    later.revoked.insert("整包".into());
    assert_eq!(account(&order, &later), nothing);
    assert_eq!(account(&order, &now), before);
}
