//! 断在哪一步，就从那一步的说法接着来；没有写稳的，一次也不发。

use std::{thread, time::Duration};

use ai7_protocol::{
    error::{ErrorKind, StorageFailed},
    work::status::{Denial, SendOutcome},
};
use ai7_runtime::{
    gate::Tally,
    guard::{self, Answered, Held},
};

use super::desk::{Desk, denied, go, receipt, request, through};

const UNKNOWN: &str =
    "SELECT id || ' ' || outcome || ' ' || why || ' ' || (received_at IS NULL) FROM attempts";

/// 登记了、没有发，软件就关掉了：重启后键让出来，还是第一次发。
#[test]
fn registered_and_not_sent_is_let_go() {
    let mut desk = Desk::new();
    let (piece, line) = (desk.whole(&desk.open(1)), through("甲模型"));
    let left = go(desk.register(&piece, &line));
    desk.restart();
    // 换一个模型来也一样，不把它当成正在发的。
    assert!(go(desk.look(&piece, &through("乙模型"))).resends.is_none());
    let permit = go(desk.register(&piece, &line));
    assert!(permit.open().resends.is_none());
    let sent = permit.depart(&desk.store(), &line, &request(), 0).unwrap();
    assert_eq!(sent.number(), 2);
    let stages = desk.all("SELECT stage FROM attempts ORDER BY seq");
    assert_eq!(stages, ["cancelled", "maybe_sent"]);
    // 上一个进程手里的那张许可，早就不作数了。
    let held = left
        .depart(&desk.store(), &line, &request(), 0)
        .unwrap_err();
    assert!(matches!(held, Held::Refused(refused) if refused.denial == Denial::GrantChanged));
}

/// 旧号只指向同一把发送键下未发出的登记，才可以忽略。实际写账也不能算代重发。
#[test]
fn consent_for_an_unsent_attempt_does_not_create_a_resend() {
    let mut desk = Desk::new();
    let (mut piece, line) = (desk.whole(&desk.open(1)), through("甲模型"));
    let left = go(desk.register(&piece, &line));
    desk.restart();
    piece.agreed.push(left.attempt());
    assert_eq!(
        denied(desk.register(&piece, &through("乙模型"))),
        Denial::ResultUnknown
    );
    let mut mixed = piece.clone();
    mixed.agreed.push(ai7_protocol::ids::AttemptId::random());
    assert_eq!(denied(desk.register(&mixed, &line)), Denial::ResultUnknown);
    let permit = go(desk.register(&piece, &line));
    assert!(permit.open().resends.is_none());
    assert_eq!(
        desk.count("SELECT count(*) FROM attempts WHERE resends IS NOT NULL"),
        0
    );
    assert_eq!(desk.count("SELECT count(*) FROM attempts_replaced"), 0);
    assert_eq!(desk.count("SELECT count(*) FROM attempts"), 2);
}

/// 可能已经发出去了才关掉：重启后收成“结果不明”，换模型、换账号、换任务都挂着，编辑同意才重发，写明替哪一次。
#[test]
fn maybe_sent_hangs_until_the_editor_agrees() {
    let mut desk = Desk::new();
    let (piece, line) = (desk.whole(&desk.open(1)), through("甲模型"));
    let lost = desk.send(&piece, &line).attempt();
    desk.restart();
    let others = [line.clone(), through("甲模型"), through("乙模型")];
    for other in &others {
        // 还没有收拾，看着就已经不能发了。
        let asked = desk.whole(&desk.open(1));
        assert_eq!(denied(desk.look(&asked, other)), Denial::ResultUnknown);
    }
    let process = desk.process;
    assert_eq!(desk.write(move |write| guard::settle(write, process)), 1);
    let unknown = [format!("{lost} unknown \"app_stopped\" 1")];
    assert_eq!(desk.all(UNKNOWN), unknown);
    assert_eq!(desk.write(move |write| guard::settle(write, process)), 0);
    for other in &others {
        let asked = desk.whole(&desk.open(1));
        assert_eq!(denied(desk.register(&asked, other)), Denial::ResultUnknown);
    }
    assert_eq!(denied(desk.register(&piece, &line)), Denial::ResultUnknown);
    assert_eq!(desk.all(UNKNOWN), unknown);

    let mut agreed = piece.clone();
    agreed.agreed = vec![lost];
    // 同意只允许按原键重发，换模型不会多登记一次。
    assert_eq!(
        denied(desk.register(&agreed, &through("乙模型"))),
        Denial::ResultUnknown
    );
    let again = go(desk.register(&agreed, &line));
    assert_eq!(again.open().resends, Some(lost));
    let again = again.depart(&desk.store(), &line, &request(), 0).unwrap();
    assert_eq!(again.number(), 2);
    let store = desk.store();
    let nth = guard::nth(&store.read().unwrap(), again.attempt()).unwrap();
    assert_eq!(nth, 2, "被拦下的换模型请求不计次数");
}

/// 应答已经存下、还没有取用就关掉：重启后取来用，不再问一遍。
#[test]
fn an_answer_already_here_is_collected_not_asked_again() {
    let mut desk = Desk::new();
    let (piece, line) = (desk.whole(&desk.open(1)), through("甲模型"));
    let sent = desk.send(&piece, &line).attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    // 同一份回执再存一次，什么也不变。
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    let other = through("乙模型");
    let collected = desk.register(&desk.whole(&desk.open(1)), &other);
    assert!(matches!(collected, Answered::Collect { attempt } if attempt == sent));
    let store = desk.store();
    let answer = guard::answer(&store.read().unwrap(), sent).unwrap();
    assert_eq!(answer, Some(receipt(SendOutcome::Completed)));
    desk.keep(&piece, sent, None);
    let reused = desk.register(&piece, &other);
    assert!(matches!(reused, Answered::Reuse { artifact, .. } if artifact == sent.to_string()));
    assert_eq!(desk.count("SELECT count(*) FROM attempts"), 1);
}

/// 同样的错、停滞，重启以后接着数，不从头来。
#[test]
fn counts_go_on_after_a_restart() {
    let mut desk = Desk::new();
    let order = desk.open(4);
    let line = through("甲模型");
    for place in 0..3 {
        let piece = desk.window(&order, place, place as usize, place as usize);
        let sent = desk.send(&piece, &line).attempt();
        desk.receive(sent, receipt(SendOutcome::ContextTooLong));
        desk.restart();
    }
    let next = desk.window(&order, 3, 3, 3);
    assert_eq!(denied(desk.register(&next, &line)), Denial::SameError);
    // 别的任务不受它连累。
    go(desk.register(&desk.window(&desk.open(1), 0, 3, 3), &line))
        .cancel(&desk.store())
        .unwrap();

    let other = desk.open(1);
    let batch = ai7_runtime::gate::Batch {
        newly_checked: 0,
        items: &Default::default(),
        demands: 0,
        spins: 0,
    };
    for stalled in 1..=3 {
        let store = desk.store();
        let mut tally = guard::tally(&store.read().unwrap(), other.task, &other.key).unwrap();
        drop(store);
        tally.after(&batch);
        assert_eq!(tally.stalled(), stalled);
        save(&desk, &other, tally);
        desk.restart();
    }
    let piece = desk.window(&other, 0, 5, 5);
    assert_eq!(denied(desk.register(&piece, &line)), Denial::NoProgress);
    let task = other.task;
    desk.write(move |write| guard::try_again(write, task));
    let _ = go(desk.register(&piece, &line));
}

fn save(desk: &Desk, order: &ai7_protocol::work::order::WorkOrder, tally: Tally) {
    let (task, key) = (order.task, order.key.clone());
    desk.write(move |write| guard::save_tally(write, task, &key, &tally));
}

/// 磁盘快满了：什么也不登记，没有许可。已经发出去的，回执照样存得下。
#[test]
fn a_full_disk_sends_nothing() {
    let mut desk = Desk::new();
    let order = desk.open(2);
    let (first, second) = (desk.window(&order, 0, 0, 0), desk.window(&order, 1, 1, 1));
    let line = through("甲模型");
    let sent = desk.send(&first, &line).attempt();
    desk.machine.restart_full();
    let error = desk.try_register(&second, &line).unwrap_err();
    assert!(
        matches!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::DiskLow { .. })
        ),
        "{error:?}"
    );
    let text = receipt(SendOutcome::Completed);
    desk.store()
        .finish(move |write| guard::receive(write, sent, &text))
        .unwrap();
    assert_eq!(desk.all("SELECT stage FROM attempts"), ["received"]);
}

/// 登记写不成：没有许可，键也没有留下。补好以后还是第一次。
#[test]
fn a_failed_registration_sends_nothing() {
    let desk = Desk::new();
    let (piece, line) = (desk.whole(&desk.open(1)), through("甲模型"));
    for (table, when) in [
        ("attempts", ""),
        ("repeat_guard_keys", ""),
        ("subscriptions", ""),
    ] {
        desk.sql(&format!(
            "CREATE TRIGGER broken BEFORE INSERT ON {table} {when}
                BEGIN SELECT RAISE(ABORT, '磁盘坏了'); END"
        ));
        let error = desk.try_register(&piece, &line).unwrap_err();
        assert!(
            matches!(error.kind, ErrorKind::StorageFailed(_)),
            "{table} {error:?}"
        );
        assert_eq!(desk.count("SELECT count(*) FROM attempts"), 0, "{table}");
        assert_eq!(
            desk.count("SELECT count(*) FROM repeat_guard_keys"),
            0,
            "{table}"
        );
        desk.sql("DROP TRIGGER broken");
    }
    assert_eq!(guard::NOT_SAVED.denial, Denial::NotSaved);
    let sent = go(desk.register(&piece, &line)).depart(&desk.store(), &line, &request(), 0);
    assert_eq!(sent.unwrap().number(), 1);
}

/// “可能已出站”写不成：不许发，许可还在，可以再试，也可以取消。
#[test]
fn a_failed_departure_sends_nothing() {
    let desk = Desk::new();
    let (piece, line) = (desk.whole(&desk.open(1)), through("甲模型"));
    let permit = go(desk.register(&piece, &line));
    desk.sql(
        "CREATE TRIGGER broken BEFORE UPDATE ON attempts BEGIN SELECT RAISE(ABORT, '磁盘坏了'); END",
    );
    let Err(Held::NotSaved(_, permit)) = permit.depart(&desk.store(), &line, &request(), 0) else {
        panic!("没有写稳也放行了");
    };
    assert_eq!(desk.all("SELECT stage FROM attempts"), ["registered"]);
    let Err(Held::NotSaved(_, permit)) = permit.cancel(&desk.store()) else {
        panic!("没有写稳，也说取消了");
    };
    desk.sql("DROP TRIGGER broken");
    let _ = permit.depart(&desk.store(), &line, &request(), 0).unwrap();
    assert_eq!(desk.all("SELECT stage FROM attempts"), ["maybe_sent"]);
}

/// 说没有写稳、其实写稳了，这时又不发了：账不许往回改，也不能一直占着叫别人等，记成没有连上，等编辑同意再发。
#[test]
fn giving_up_after_all_does_not_block_forever() {
    let desk = Desk::new();
    let (piece, line) = (desk.whole(&desk.open(1)), through("甲模型"));
    let permit = go(desk.register(&piece, &line));
    let attempt = permit.attempt();
    desk.sql("UPDATE attempts SET stage = 'maybe_sent'");
    permit.cancel(&desk.store()).unwrap();
    let held = desk.look(&piece, &line);
    assert_eq!(denied(held), Denial::ResultUnknown);
    let mut agreed = piece;
    agreed.agreed = vec![attempt];
    assert_eq!(go(desk.look(&agreed, &line)).resends, Some(attempt));
}

/// 用量账写不成、被清空、写满了，放不放行一样。
#[test]
fn the_usage_journal_changes_nothing() {
    let desk = Desk::new();
    let line = through("甲模型");
    let done = desk.done(&desk.whole(&desk.open(1)), &line);
    let asks = || desk.register(&desk.whole(&desk.open(1)), &through("乙模型"));
    let same = |answered: Answered<_>| matches!(answered, Answered::Reuse { artifact, .. } if artifact == done.to_string());
    let count = || desk.count("SELECT count(*) FROM usage_journal");
    assert!(same(asks()));
    until(|| count() == 1);
    desk.sql(
        "CREATE TRIGGER broken BEFORE INSERT ON usage_journal BEGIN SELECT RAISE(ABORT, '坏了'); END",
    );
    assert!(same(asks()));
    until(|| desk.store().lost().unwrap().contains_key("usage_journal"));
    desk.sql("DROP TRIGGER broken; DELETE FROM usage_journal;");
    assert!(same(asks()));
    until(|| count() == 1);
    // 记的是“直接用了以前的”，没有稿件里的字。
    let noted = "SELECT kind || ' ' || work || ' ' || (provider IS NULL) FROM usage_journal";
    assert_eq!(desk.all(noted), ["reused close_check 1"]);
}

/// 低优先的写入不回话，等到它写了为止。
fn until(done: impl Fn() -> bool) {
    while !done() {
        thread::sleep(Duration::from_millis(5));
    }
}

/// 登记以后编辑取消了、改了授权，或者要发的不是登记的那一个：不发，键让出来。
#[test]
fn a_permit_is_only_good_for_what_was_registered() {
    let desk = Desk::new();
    let line = through("甲模型");
    let piece = |at| desk.window(&desk.open(1), 0, at, at);
    let refused = |held: Held| match held {
        Held::Refused(refused) => refused.denial,
        Held::NotSaved(error, _) => panic!("{error:?}"),
    };
    let store = desk.store();
    let other_account = through("甲模型");
    let mut newer = line.clone();
    newer.credential = 2;
    for wrong in [other_account, newer] {
        let held = go(desk.register(&piece(0), &line)).depart(&store, &wrong, &request(), 0);
        assert_eq!(refused(held.unwrap_err()), Denial::OutsideGrant);
    }
    let other = ai7_runtime::gate::text_digest("另一个请求");
    let held = go(desk.register(&piece(0), &line)).depart(&store, &line, &other, 0);
    assert_eq!(refused(held.unwrap_err()), Denial::OutsideGrant);
    // 技能退了版。
    let held = go(desk.register(&piece(0), &line)).depart(&store, &line, &request(), 1);
    assert_eq!(refused(held.unwrap_err()), Denial::RolledBack);
    for change in ["grant_epoch = 2", "state = 'cancelled', page = 'finished'"] {
        let piece = piece(0);
        let permit = go(desk.register(&piece, &line));
        desk.sql(&format!(
            "UPDATE tasks SET {change} WHERE id = '{}'",
            piece.order.task
        ));
        let held = permit.depart(&store, &line, &request(), 0);
        assert_eq!(refused(held.unwrap_err()), Denial::GrantChanged, "{change}");
        assert_eq!(
            denied(desk.register(&piece, &line)),
            Denial::GrantChanged,
            "{change}"
        );
    }
    assert_eq!(
        desk.count("SELECT count(*) FROM attempts WHERE stage <> 'cancelled'"),
        0
    );
}
