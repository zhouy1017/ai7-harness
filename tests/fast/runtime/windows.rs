//! 同一步换着分窗、改了稿再来：两把键都变了，前一次的下落没有核清，沾着的几段不再发。

use ai7_protocol::{
    ids::AttemptId,
    work::{
        inputs::{Input, Seen, Weight},
        keys::Vote,
        status::{Denial, SendOutcome},
    },
};
use ai7_runtime::{
    gate::text_digest,
    guard::{self, Answered},
};

use super::desk::{Desk, denied, go, receipt, request, through};

#[track_caller]
fn waits<T: std::fmt::Debug>(answered: Answered<T>, on: AttemptId) {
    assert!(
        matches!(answered, Answered::Wait { attempt } if attempt == on),
        "{answered:?}"
    );
}

#[track_caller]
fn collects<T: std::fmt::Debug>(answered: Answered<T>, from: AttemptId) {
    assert!(
        matches!(answered, Answered::Collect { attempt } if attempt == from),
        "{answered:?}"
    );
}

fn sends(desk: &Desk) -> i64 {
    desk.count("SELECT count(*) FROM attempts WHERE stage <> 'cancelled'")
}

/// 前一次还在路上：少问几段、多问几段、换个窗号、换个模型、改过稿，沾着的都等它；不沾着的照发。
#[test]
fn a_window_on_its_way_holds_every_window_it_touches() {
    let mut desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(3);
    let permit = go(desk.register(&desk.window(&order, 0, 0, 4), &line));
    let out = permit.attempt();
    let touching = [(0, 0, 4), (0, 0, 5), (0, 0, 3), (1, 3, 6), (2, 4, 4)];
    let all_wait = |desk: &Desk| {
        for (place, first, last) in touching {
            let piece = desk.window(&order, place, first, last);
            waits(desk.look(&piece, &line), out);
            waits(desk.register(&piece, &through("乙模型")), out);
        }
    };
    // 登记了还没有发的，和已经发出去的，一样。
    all_wait(&desk);
    let sent = permit.depart(&desk.store(), &line, &request(), 0).unwrap();
    all_wait(&desk);
    go(desk.look(&desk.window(&order, 1, 5, 9), &line));
    // 等着的那几步，都订着它的回执。
    let waiting = format!(
        "SELECT count(*) FROM subscriptions WHERE send_key =
            (SELECT send_key FROM attempts WHERE id = '{out}')"
    );
    assert_eq!(desk.count(&waiting), 3);
    desk.edit(0, "第零天，渡船来了。");
    all_wait(&desk);
    // 还是这一窗，问的事变了也等：同一步不会同时在问两件事。别的窗问的是另一件事，各走各的。
    let voted = |place| {
        let mut piece = desk.window(&order, place, 0, 4);
        piece.vote = Vote::FIRST.next().unwrap();
        piece
    };
    waits(desk.look(&voted(0), &line), out);
    go(desk.look(&voted(1), &line));
    assert_eq!(sends(&desk), 1);

    // 服务商明说没有受理的，不拦。
    desk.receive(sent.attempt(), receipt(SendOutcome::RateLimited));
    go(desk.look(&desk.window(&order, 0, 0, 5), &line));
}

/// 发出去了、软件关掉了：换着分窗来，收拾以前以后都说结果不明。
#[test]
fn a_lost_window_hangs_every_window_it_touches_after_a_restart() {
    let mut desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(2);
    let _ = desk.send(&desk.window(&order, 0, 0, 4), &line);
    desk.restart();
    for (place, last) in [(0, 5), (0, 3), (1, 6)] {
        let piece = desk.window(&order, place, 2, last);
        assert_eq!(denied(desk.look(&piece, &line)), Denial::ResultUnknown);
    }
    let piece = desk.window(&order, 0, 0, 5);
    assert_eq!(denied(desk.register(&piece, &line)), Denial::ResultUnknown);
    assert_eq!(denied(desk.look(&piece, &line)), Denial::ResultUnknown);
    assert_eq!(sends(&desk), 1);
}

/// 应答已经在本机、还没有取用：换着分窗来，先叫人取它。照它那一次问的几处存下以后，只发还没有核过的。
#[test]
fn an_answer_already_here_is_collected_before_other_windows_go() {
    let mut desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(2);
    let asked = desk.window(&order, 0, 0, 4);
    let sent = desk.send(&asked, &line).attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    for (place, first, last) in [(0, 0, 4), (0, 0, 5), (0, 0, 3), (1, 4, 8)] {
        let piece = desk.window(&order, place, first, last);
        collects(desk.look(&piece, &line), sent);
        collects(desk.register(&piece, &line), sent);
    }
    go(desk.look(&desk.window(&order, 1, 5, 9), &line));

    // 手里只有新的分窗，也说得出那一次问的是哪几处，存得成。
    let store = desk.store();
    let new = desk.window(&order, 0, 0, 5);
    let then = guard::asked(&store.read().unwrap(), sent, &new).unwrap();
    assert_eq!((then.spans, then.version), (asked.spans, desk.version));
    desk.keep(&new, sent, None);
    let Answered::Narrow { spans } = desk.register(&desk.window(&order, 0, 0, 5), &line) else {
        panic!("只剩一段没有核过");
    };
    assert_eq!(spans, desk.window(&order, 0, 5, 5).spans);
    assert_eq!(sends(&desk), 1);
}

/// 半截的也先取。取用不了的，记下以后就不再拦；问的事已经变了的，那份应答用不上，也不拦。
#[test]
fn an_answer_that_cannot_help_does_not_hold_other_windows() {
    let desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(1);
    let sent = desk.send(&desk.window(&order, 0, 0, 4), &line).attempt();
    desk.receive(sent, receipt(SendOutcome::Truncated));
    let wider = desk.window(&order, 0, 0, 7);
    collects(desk.look(&wider, &line), sent);
    let mut voted = wider.clone();
    voted.vote = Vote::FIRST.next().unwrap();
    let mut briefed = wider.clone();
    briefed.read = vec![Input {
        read: Seen::Brief {
            digest: text_digest("改过的简报"),
        },
        weight: Weight::Decisive,
    }];
    for other in [voted, briefed] {
        go(desk.look(&other, &line));
    }
    desk.write(move |write| guard::unusable(write, sent));
    go(desk.look(&wider, &line));
}

/// 编辑同意重发一次，换着分窗来也只发一次；那一次要是又不明，原来的同意管不着它。
#[test]
fn one_consent_sends_once_however_the_windows_change() {
    let desk = Desk::new();
    let line = through("甲模型");
    let order = desk.open(1);
    let lost = desk.send(&desk.window(&order, 0, 0, 4), &line).attempt();
    desk.receive(lost, receipt(SendOutcome::Unknown));
    let agreed = |last| {
        let mut piece = desk.window(&order, 0, 0, last);
        piece.agreed = vec![lost];
        piece
    };
    for (last, model) in [(3, "甲模型"), (4, "乙模型")] {
        assert_eq!(
            denied(desk.register(&agreed(last), &through(model))),
            Denial::ResultUnknown
        );
    }
    let again = desk.send(&agreed(4), &line).attempt();
    assert_eq!(
        desk.all("SELECT number || ' ' || coalesce(resends, '-') FROM attempts ORDER BY seq"),
        [String::from("1 -"), format!("2 {lost}")]
    );
    assert_eq!(
        desk.all("SELECT id FROM attempts_replaced"),
        [lost.to_string()]
    );
    assert_eq!(
        desk.count("SELECT count(DISTINCT send_key) FROM attempts"),
        1
    );
    for last in 3..8 {
        waits(desk.register(&agreed(last), &line), again);
    }
    assert_eq!(sends(&desk), 2);
    desk.receive(again, receipt(SendOutcome::Unknown));
    for last in 3..8 {
        let asked = desk.register(&agreed(last), &line);
        assert_eq!(denied(asked), Denial::ResultUnknown);
    }
    // 迟到的应答来了：查清了，取来用。
    desk.receive(again, receipt(SendOutcome::Completed));
    collects(desk.register(&agreed(7), &line), again);
    desk.keep(&agreed(4), again, None);
    assert_eq!(
        denied(desk.register(&agreed(6), &line)),
        Denial::ResultUnknown
    );
    assert_eq!(
        desk.all("SELECT id FROM attempts_replaced"),
        [lost.to_string()]
    );
    assert_eq!(sends(&desk), 2);
}

#[test]
fn subscribers_follow_unknown_windows_after_restart() {
    let mut desk = Desk::new();
    let line = through("甲模型");
    let a = desk.open(1);
    let b = desk.open(2);
    let lost = desk.send(&desk.window(&a, 0, 0, 4), &line).attempt();
    waits(desk.register(&desk.window(&b, 0, 0, 4), &line), lost);
    desk.restart();
    let other = desk.window(&b, 1, 2, 5);
    assert_eq!(
        denied(desk.register(&other, &through("乙模型"))),
        Denial::ResultUnknown
    );
    assert_eq!(sends(&desk), 1);
}

#[test]
fn original_step_follows_another_tasks_replacement() {
    let desk = Desk::new();
    let line = through("甲模型");
    let a = desk.open(2);
    let mut b = desk.window(&desk.open(1), 0, 0, 4);
    let lost = desk.send(&desk.window(&a, 0, 0, 4), &line).attempt();
    desk.receive(lost, receipt(SendOutcome::Unknown));
    b.agreed = vec![lost];
    let again = desk.send(&b, &line).attempt();
    desk.receive(again, receipt(SendOutcome::Unknown));
    assert_eq!(
        denied(desk.register(&desk.window(&a, 1, 2, 5), &through("乙模型"))),
        Denial::ResultUnknown
    );
    assert_eq!(sends(&desk), 2);
}
