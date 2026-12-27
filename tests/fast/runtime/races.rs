//! 真的几个线程同时来撞：只登记一份，别的等着它。

use std::{collections::BTreeSet, sync::Barrier, thread};

use ai7_protocol::{ids::AttemptId, work::status::SendOutcome};
use ai7_runtime::guard::{Answered, Permit, Piece, Through};

use super::desk::{Desk, go, receipt, request, through};

/// 几个一起登记。
fn at_once(desk: &Desk, asked: &[(Piece, Through)]) -> Vec<Answered<Box<Permit>>> {
    let start = Barrier::new(asked.len());
    thread::scope(|scope| {
        let one = |(piece, through)| {
            let start = &start;
            scope.spawn(move || {
                start.wait();
                desk.register(piece, through)
            })
        };
        let running: Vec<_> = asked
            .iter()
            .map(|(piece, through)| one((piece, through)))
            .collect();
        running.into_iter().map(|one| one.join().unwrap()).collect()
    })
}

/// 正好一个放行，别的都等着它。交回放行的那一张。
fn only_one(answers: Vec<Answered<Box<Permit>>>) -> Box<Permit> {
    let mut permits = Vec::new();
    let mut waits = BTreeSet::new();
    let all = answers.len();
    for one in answers {
        match one {
            Answered::Go(permit) => permits.push(permit),
            Answered::Wait { attempt } => {
                waits.insert(attempt);
            }
            other => panic!("{other:?}"),
        }
    }
    let permit = permits.pop().unwrap();
    assert!(permits.is_empty(), "放行了 {} 份", permits.len() + 1);
    assert!(all == 1 || waits == BTreeSet::from([permit.attempt()]));
    permit
}

/// 八个任务、八个账号同时问同一件事：只登记一份，八步都订着它的回执。
#[test]
fn other_accounts_and_tasks_wait_for_the_one_that_got_in() {
    let desk = Desk::new();
    for _ in 0..5 {
        // 每一轮换一处来问，互不相干。
        let place = desk.count("SELECT count(*) FROM attempts") as usize;
        let asked: Vec<_> = (0..8)
            .map(|_| {
                (
                    desk.window(&desk.open(1), 0, place, place),
                    through("甲模型"),
                )
            })
            .collect();
        let permit = only_one(at_once(&desk, &asked));
        let attempt = permit.attempt();
        let counts = |sql: &str| {
            desk.count(&format!(
                "SELECT count(*) FROM {sql} WHERE send_key =
            (SELECT send_key FROM attempts WHERE id = '{attempt}')"
            ))
        };
        assert_eq!(counts("attempts"), 1);
        assert_eq!(counts("subscriptions"), 8);
        assert_eq!(
            desk.count("SELECT count(*) FROM attempts"),
            place as i64 + 1
        );
        let through = asked.iter().find(|(piece, _)| {
            desk.all(&format!("SELECT step FROM attempts WHERE id = '{attempt}'"))[0]
                .starts_with(&piece.order.task.to_string())
        });
        let _ = permit
            .depart(&desk.store(), &through.unwrap().1, &request(), 0)
            .unwrap();
    }
}

/// 两个模型同时撞同一件事：表按键认，拦不住第二个，靠判断让它等。
#[test]
fn two_models_at_once_still_send_once() {
    let desk = Desk::new();
    for at in 0..10 {
        let asked: Vec<_> = ["甲模型", "乙模型", "丙模型", "丁模型"]
            .map(|model| (desk.window(&desk.open(1), 0, at, at), through(model)))
            .into();
        let permit = only_one(at_once(&desk, &asked));
        assert_eq!(desk.count("SELECT count(*) FROM attempts"), at as i64 + 1);
        drop(permit);
    }
}

/// 同一步换着分窗同时来，键各不相同，沾着的还是只登记一份。
#[test]
fn shifting_windows_at_once_still_send_once() {
    let desk = Desk::new();
    for _ in 0..5 {
        let order = desk.open(8);
        let asked: Vec<_> = (0..8)
            .map(|at| {
                let piece = desk.window(&order, at as u32 % 3, at / 4, 4 + at % 4);
                (piece, through("甲模型"))
            })
            .collect();
        only_one(at_once(&desk, &asked))
            .cancel(&desk.store())
            .unwrap();
    }
}

/// 不相干的几窗同时来，都放行。
#[test]
fn different_windows_do_not_wait_for_each_other() {
    let desk = Desk::new();
    let order = desk.open(10);
    let asked: Vec<_> = (0..10)
        .map(|at| (desk.window(&order, at as u32, at, at), through("甲模型")))
        .collect();
    let answers = at_once(&desk, &asked);
    let ids: BTreeSet<AttemptId> = answers.into_iter().map(|one| go(one).attempt()).collect();
    assert_eq!(ids.len(), 10);
}

/// 一批同时来的里有一个做成了，后来的一个也不再发。
#[test]
fn once_done_nobody_sends_it_again() {
    let desk = Desk::new();
    let first = (desk.whole(&desk.open(1)), through("甲模型"));
    let attempt = desk.send(&first.0, &first.1).attempt();
    desk.receive(attempt, receipt(SendOutcome::Completed));
    desk.keep(&first.0, &first.1, attempt, None);
    let asked: Vec<_> = (0..6)
        .map(|_| (desk.whole(&desk.open(1)), through("乙模型")))
        .collect();
    for one in at_once(&desk, &asked) {
        assert!(matches!(one, Answered::Reuse { artifact, .. } if artifact == attempt.to_string()));
    }
    assert_eq!(desk.count("SELECT count(*) FROM attempts"), 1);
}
