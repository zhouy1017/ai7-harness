use super::desk::{Desk, denied, go, receipt, request, through};
use ai7_protocol::work::status::{Denial, SendOutcome};
use ai7_runtime::guard::Answered;

#[test]
fn trusted_cutoff_keeps_only_complete_items_and_only_the_missing_spans_run_again() {
    use ai7_model::send::{Answer, Outcome, Refusal, Text};
    use ai7_protocol::work::order::Span;
    use ai7_tasks::engine::{Delivery, deliver_list};
    let d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open(1));
    let mut part = p.spans[0];
    part.to.paragraph = p.draft[3].id;
    let answer = Outcome::Refused(Refusal::Truncated {
        partial: Answer {
            text: Text(format!(
                "[{},{{\"bad\":",
                serde_json::to_string(&part).unwrap()
            )),
            model: Some("m-1".into()),
        },
    });
    let id = d.send(&p, &l).attempt();
    let mut r = receipt(SendOutcome::Truncated);
    r.text = serde_json::to_string(&answer).unwrap();
    d.receive(id, r);
    let copy = p.clone();
    let line = l.clone();
    let now = d.now();
    let result = d.write(move |w| {
        deliver_list(w, &copy, &line, &now, id, Artifact::FindingList, |item| {
            serde_json::from_value::<Span>(item.clone()).ok()
        })
    });
    let Delivery::Missing(left) = result else {
        panic!("{result:?}")
    };
    assert!(!left.is_empty());
    assert_ne!(left, p.spans);
    assert_eq!(
        d.count("SELECT count(*) FROM artifacts WHERE json_array_length(body)=1"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
    let mut next = p.clone();
    next.spans = left;
    let resumed = d.send(&next, &through("m-2")).attempt();
    assert_ne!(id, resumed);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
}

#[test]
fn malformed_success_gets_exactly_one_more_try() {
    use ai7_model::send::{Answer, Outcome, Text};
    use ai7_tasks::engine::{Delivery, deliver_list};
    let d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open(1));
    for i in 0..2 {
        let id = d.send(&p, &l).attempt();
        let mut r = receipt(SendOutcome::Completed);
        r.text = serde_json::to_string(&Outcome::Completed(Answer {
            text: Text("[".into()),
            model: Some("m-1".into()),
        }))
        .unwrap();
        d.receive(id, r);
        let copy = p.clone();
        let line = l.clone();
        let now = d.now();
        let got = d.write(move |w| {
            deliver_list(w, &copy, &line, &now, id, Artifact::FindingList, |_| None)
        });
        assert_eq!(
            got,
            if i == 0 {
                Delivery::AskAgain
            } else {
                Delivery::Paused
            }
        );
    }
    assert!(matches!(d.register(&p, &l), Answered::Refused { .. }));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='parked'"),
        1
    );
}

fn revision(desk: &Desk) -> i64 {
    desk.count("SELECT coalesce(max(version),0) FROM partition_versions WHERE area='tasks'")
}

#[test]
fn three_crash_points() {
    for point in 0..3 {
        let mut desk = Desk::new();
        let line = through("m1");
        let piece = desk.whole(&desk.open(1));
        let mut sends = 0;
        let v0 = revision(&desk);
        let ticket = go(desk.register(&piece, &line));
        let v1 = revision(&desk);
        assert!(v1 > v0);
        if point > 0 {
            let sent = ticket.depart(&desk.store(), &line, &request(), 0).unwrap();
            sends += 1;
            let v2 = revision(&desk);
            assert!(v2 > v1);
            if point == 2 {
                desk.receive(sent.attempt(), receipt(SendOutcome::Completed));
                assert!(revision(&desk) > v2);
                assert_eq!(
                    desk.count("SELECT count(*) FROM attempts WHERE received_at IS NOT NULL"),
                    1
                );
            }
        } else {
            drop(ticket);
        }
        desk.restart();
        let process = desk.process;
        let recovered = desk.write(move |w| restart(w, process));
        assert_eq!(recovered.ready.len(), usize::from(point == 0));
        assert_eq!(recovered.unknown, usize::from(point == 1));
        assert_eq!(recovered.collect.len(), usize::from(point == 2));
        if point == 1 {
            assert_eq!(
                desk.count("SELECT count(*) FROM run_steps WHERE state='unknown'"),
                1
            );
            assert_eq!(
                desk.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
                1
            );
            let other = desk.whole(&desk.open(1));
            assert_eq!(
                denied(desk.register(&other, &through("m2"))),
                Denial::ResultUnknown
            );
        } else {
            if point == 0 {
                let sent = desk.send(&piece, &line);
                sends += 1;
                desk.receive(sent.attempt(), receipt(SendOutcome::Completed));
            }
            let Answered::Collect { attempt } = desk.register(&piece, &line) else {
                panic!("应当本机补投")
            };
            assert_eq!(deliver_to(&desk, &piece, &line, attempt), Delivery::Done);
            assert_eq!(
                deliver_to(&desk, &piece, &line, attempt),
                Delivery::Inactive
            );
            assert!(desk.write(move |w| restart(w, process)).collect.is_empty());
        }
        assert_eq!(sends, 1);
        assert_eq!(
            desk.count("SELECT count(*) FROM attempts"),
            if point == 0 { 2 } else { 1 }
        );
        let done = i64::from(point != 1);
        assert_eq!(desk.count("SELECT count(*) FROM artifacts"), done);
        assert_eq!(desk.count("SELECT count(*) FROM coverage"), 10 * done);
        assert_eq!(
            desk.count("SELECT count(*) FROM subscriptions WHERE delivery='received'"),
            done
        );
        assert_eq!(
            desk.count("SELECT count(*) FROM run_steps WHERE state='done'"),
            done
        );
    }
}
use ai7_protocol::{ids::AttemptId, ops::findings::CoverageStage, work::terms::Artifact};
use ai7_runtime::guard::{Made, Piece, Through};
use ai7_tasks::engine::{Delivery, cancel, deliver, restart};

#[test]
fn back_to_the_first_line_has_one_live_subscription() {
    let desk = Desk::new();
    let piece = desk.whole(&desk.open(1));
    let first = through("m1");
    let other = through("m2");
    for line in [&first, &other] {
        let sent = desk.send(&piece, line);
        desk.receive(sent.attempt(), receipt(SendOutcome::BalanceExhausted));
        let old = piece.clone();
        desk.write(move |w| ai7_tasks::engine::withdraw(w, &old));
    }
    let id = desk.send(&piece, &first).attempt();
    assert_eq!(
        desk.count("SELECT count(*) FROM subscriptions WHERE delivery='waiting'"),
        1
    );
    desk.receive(id, receipt(SendOutcome::Completed));
    assert_eq!(deliver_to(&desk, &piece, &first, id), Delivery::Done);
    assert_eq!(deliver_to(&desk, &piece, &first, id), Delivery::Inactive);
    assert_eq!(desk.count("SELECT count(*) FROM artifacts"), 1);
    assert_eq!(desk.count("SELECT count(*) FROM attempts"), 3);
    assert_eq!(desk.count("SELECT count(*) FROM subscriptions"), 2);
}

pub(super) fn deliver_to(
    desk: &Desk,
    piece: &Piece,
    line: &Through,
    attempt: AttemptId,
) -> Delivery {
    let piece = piece.clone();
    let line = line.clone();
    let now = desk.now();
    desk.write(move |w| {
        let made = Made {
            kind: Artifact::FindingList,
            seen: &[],
            body: "[]",
            checked: None,
        };
        deliver(
            w,
            &piece,
            &line,
            &now,
            attempt,
            made,
            Some(CoverageStage::CloseCheck),
        )
    })
}

#[test]
fn only_the_last_cancellation_stops_the_remote_call() {
    for both in [false, true] {
        let desk = Desk::new();
        let line = through("m1");
        let a = desk.whole(&desk.open(1));
        let b = desk.whole(&desk.open(1));
        let sent = desk.send(&a, &line);
        let id = sent.attempt();
        assert!(matches!(desk.register(&b,&line),Answered::Wait{attempt} if attempt==id));
        let first = a.order.task;
        let second = b.order.task;
        assert!(desk.write(move |w| cancel(w, first)).is_empty());
        if both {
            assert_eq!(desk.write(move |w| cancel(w, second)), vec![id]);
        }
        desk.receive(id, receipt(SendOutcome::Completed));
        assert_eq!(deliver_to(&desk, &a, &line, id), Delivery::Inactive);
        assert_eq!(
            deliver_to(&desk, &b, &line, id),
            if both {
                Delivery::Inactive
            } else {
                Delivery::Done
            }
        );
        assert_eq!(desk.count("SELECT count(*) FROM attempts"), 1);
        assert_eq!(
            desk.count("SELECT count(*) FROM artifacts"),
            i64::from(!both)
        );
        assert_eq!(
            desk.count("SELECT count(*) FROM subscriptions WHERE delivery='received'"),
            i64::from(!both)
        );
        assert_eq!(
            desk.count("SELECT count(*) FROM task_events"),
            if both { 2 } else { 1 }
        );
    }
}

#[test]
fn changed_grant_or_text_cannot_receive() {
    for changed in 0..3 {
        let mut desk = Desk::new();
        let line = through("m1");
        let p = desk.whole(&desk.open(1));
        let id = desk.send(&p, &line).attempt();
        match changed {
            0 => desk.sql("UPDATE tasks SET grant_epoch=2"),
            1 => desk.edit(3, "合成替换段"),
            _ => desk.sql("UPDATE tasks SET state='done',page='finished'"),
        }
        desk.receive(id, receipt(SendOutcome::Completed));
        let delivered = deliver_to(&desk, &p, &line, id);
        assert_eq!(
            desk.count("SELECT count(*) FROM run_steps WHERE state IN ('running','ready','held')"),
            0
        );
        if changed == 1 {
            assert_eq!(
                delivered,
                Delivery::Relocate {
                    changed: vec![p.draft[3].id],
                    missing: vec![],
                    rejected: 0
                }
            );
            assert_eq!(desk.count("SELECT count(*) FROM attempts"), 1);
            assert_eq!(
                desk.count(&format!(
                    "SELECT count(*) FROM artifacts WHERE version='{}'",
                    p.order.grant.version
                )),
                1
            );
            assert_eq!(desk.count("SELECT count(*) FROM coverage"), 9);
            assert_eq!(
                desk.count(&format!(
                    "SELECT count(*) FROM coverage WHERE unit='{}'",
                    p.draft[3].id
                )),
                0
            );
            assert_eq!(
                desk.count("SELECT count(*) FROM paragraphs WHERE text='合成替换段'"),
                1
            );
            continue;
        }
        assert_eq!(delivered, Delivery::Inactive);
        assert_eq!(desk.count("SELECT count(*) FROM attempts"), 1);
        assert_eq!(desk.count("SELECT count(*) FROM artifacts"), 0);
        assert_eq!(desk.count("SELECT count(*) FROM coverage"), 0);
    }
}
