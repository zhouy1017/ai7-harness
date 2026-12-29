use ai7_protocol::error::{ErrorKind, StorageFailed};
use std::time::Duration;

use super::{
    fake_ledger::{FakeLedger, Step, attempt},
    *,
};

const SECRET: &str = "他把那封信压在镇纸底下";

fn arrive<'a>(departure: Departure<'a, FakeLedger>, outcome: Outcome) -> Arrived<'a, FakeLedger> {
    departure.arrive(outcome, 10, Duration::from_millis(5), Tokens::default())
}

fn every_refusal() -> Vec<(Refusal, Retry, bool)> {
    vec![
        (
            Refusal::RateLimited {
                wait_seconds: Some(20),
            },
            Retry::OnceAfter {
                wait_seconds: Some(20),
            },
            true,
        ),
        (Refusal::BalanceExhausted, Retry::NextPoolOrPause, true),
        (
            Refusal::WindowExhausted {
                resets_at: Some(900),
            },
            Retry::At { unix_seconds: 900 },
            true,
        ),
        (
            Refusal::WindowExhausted { resets_at: None },
            Retry::EditorOnly,
            true,
        ),
        (Refusal::ContextTooLong, Retry::WithLessInput, true),
        (
            Refusal::Truncated {
                partial: Answer {
                    text: Text(SECRET.into()),
                    model: None,
                },
            },
            Retry::MissingPartOnly,
            false,
        ),
        (
            Refusal::Unknown {
                reason: UnknownReason::NoEnding,
            },
            Retry::Never,
            false,
        ),
    ]
}

#[tokio::test]
async fn three_steps_are_saved_in_order() {
    let ledger = FakeLedger::new("p1");
    let one = attempt("p1", 1);
    let key = one.key.clone();

    let registered = register(&ledger, one).await.unwrap();
    assert_eq!(ledger.stage(&key), Some(Stage::Registered));
    let departure = registered.depart().await.unwrap();
    assert_eq!(ledger.stage(&key), Some(Stage::MaybeSent));
    let outcome = Outcome::completed("好".into(), None);
    let settled = arrive(departure, outcome.clone()).settle().await.unwrap();
    assert_eq!(settled.outcome, outcome);
    assert_eq!(ledger.stage(&key), Some(Stage::Received(outcome)));
}

#[tokio::test]
async fn a_step_that_cannot_be_saved_stops_there() {
    let ledger = FakeLedger::new("p1");
    let key = attempt("p1", 1).key;

    ledger.break_at(Some(Step::Register));
    let error = register(&ledger, attempt("p1", 1)).await.unwrap_err();
    assert_eq!(error, LedgerError::NotSaved);
    assert_eq!(
        error.as_error(),
        Some(ErrorKind::StorageFailed(StorageFailed::NothingWritten))
    );
    assert_eq!(ledger.stage(&key), None);

    ledger.break_at(Some(Step::MaybeSent));
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    let (error, registered) = registered.depart().await.unwrap_err();
    assert_eq!(error, LedgerError::NotSaved);
    assert_eq!(ledger.stage(&key), Some(Stage::Registered));
    // 本机存储恢复后可以接着走。
    ledger.break_at(None);
    registered.depart().await.unwrap();
    assert_eq!(ledger.stage(&key), Some(Stage::MaybeSent));
}

#[tokio::test]
async fn cancelling_before_sending_frees_the_key() {
    let ledger = FakeLedger::new("p1");
    let key = attempt("p1", 1).key;
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    registered.cancel().await.unwrap();
    assert_eq!(ledger.after_restart(&key), AfterRestart::Nothing);
    register(&ledger, attempt("p1", 2)).await.unwrap();
}

#[tokio::test]
async fn an_unsaved_receipt_can_be_saved_again_but_not_sent_again() {
    let ledger = FakeLedger::new("p1");
    let key = attempt("p1", 1).key;
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    let departure = registered.depart().await.unwrap();

    ledger.break_at(Some(Step::Receipt));
    let arrived = arrive(departure, Outcome::completed("好".into(), None));
    let (error, arrived) = arrived.settle().await.unwrap_err();
    assert_eq!(error, LedgerError::NotSaved);
    assert_eq!(ledger.stage(&key), Some(Stage::MaybeSent));
    let again = register(&ledger, attempt("p1", 2)).await.unwrap_err();
    assert_eq!(again, LedgerError::Occupied);

    ledger.break_at(None);
    arrived.settle().await.unwrap();
    assert!(matches!(ledger.stage(&key), Some(Stage::Received(_))));
}

#[tokio::test]
async fn restart_takes_over_only_what_was_never_sent() {
    let ledger = FakeLedger::new("p1");
    let key = attempt("p1", 1).key;

    // 停在“已登记”：进程还活着不能抢，不在了才能接管。
    let old = register(&ledger, attempt("p1", 1)).await.unwrap();
    assert_eq!(ledger.after_restart(&key), AfterRestart::LeaveAlone);
    register(&ledger, attempt("p1", 2)).await.unwrap_err();
    ledger.restart_as("p2");
    assert_eq!(ledger.after_restart(&key), AfterRestart::TakeOver);
    let new = register(&ledger, attempt("p2", 2)).await.unwrap();
    // 旧的那次没死透，也发不出去。
    assert_eq!(old.depart().await.unwrap_err().0, LedgerError::Occupied);

    // 停在“可能已出站”：重启后只能挂起。
    let departure = new.depart().await.unwrap();
    assert_eq!(ledger.after_restart(&key), AfterRestart::LeaveAlone);
    drop(departure);
    ledger.restart_as("p3");
    assert_eq!(ledger.after_restart(&key), AfterRestart::HangAsUnknown);
    let blocked = register(&ledger, attempt("p3", 3)).await.unwrap_err();
    assert_eq!(blocked, LedgerError::Occupied);
}

#[tokio::test]
async fn the_key_is_freed_only_when_nothing_was_accepted() {
    for (refusal, retry, free) in every_refusal() {
        assert_eq!(refusal.retry(), retry);
        let ledger = FakeLedger::new("p1");
        let key = attempt("p1", 1).key;
        let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
        let departure = registered.depart().await.unwrap();
        let arrived = arrive(departure, Outcome::Refused(refusal.clone()));
        arrived.settle().await.unwrap();
        ledger.restart_as("p2");
        assert_eq!(ledger.after_restart(&key), AfterRestart::DeliverOnly);
        let again = register(&ledger, attempt("p2", 2)).await;
        assert_eq!(again.is_ok(), free, "{refusal:?}");
    }
    let done = Stage::Received(Outcome::completed("好".into(), None));
    assert!(!may_register(Some(&done), true));
}

#[test]
fn a_reset_time_is_trusted_only_within_31_days() {
    let day = 24 * 3600;
    let reset = |at| match Refusal::window(at, 1_000) {
        Refusal::WindowExhausted { resets_at } => resets_at,
        other => panic!("{other:?}"),
    };
    assert_eq!(reset(Some(1_000 + 31 * day)), Some(1_000 + 31 * day));
    assert_eq!(reset(Some(1_001 + 31 * day)), None);
    assert_eq!(reset(Some(1_000)), None);
    assert_eq!(reset(None), None);

    assert_eq!(
        Refusal::wait(Some(600), 1_000),
        Refusal::RateLimited {
            wait_seconds: Some(600)
        }
    );
    assert_eq!(
        Refusal::wait(Some(601), 1_000),
        Refusal::WindowExhausted {
            resets_at: Some(1_601)
        }
    );
}

#[test]
fn withdrawing_one_order_leaves_the_others_waiting() {
    let key = attempt("p1", 1).key;
    let mut orders = [
        Subscription::new(key.clone(), "单-1".into()),
        Subscription::new(key, "单-2".into()),
    ];
    assert!(orders[0].withdraw());
    assert!(anyone_waiting(&orders));
    assert!(orders[1].withdraw());
    assert!(!anyone_waiting(&orders));
    // 迟到的回执不让已撤的单复活。
    assert!(!orders[0].receive());
    assert_eq!(orders[0].delivery(), Delivery::Withdrawn);
}

#[test]
fn an_order_receives_once() {
    let mut order = Subscription::new(attempt("p1", 1).key, "单-1".into());
    assert!(order.receive());
    assert!(!order.receive());
    assert!(!order.withdraw());
    assert_eq!(order.delivery(), Delivery::Received);
}

#[test]
fn records_survive_saving() {
    let mut stages = vec![Stage::Registered, Stage::Cancelled, Stage::MaybeSent];
    stages.push(Stage::Received(Outcome::completed(
        SECRET.into(),
        Some("m".into()),
    )));
    for (refusal, ..) in every_refusal() {
        stages.push(Stage::Received(Outcome::Refused(refusal)));
    }
    stages.push(Stage::Received(Outcome::unknown(
        UnknownReason::OtherRefusal { status: Some(401) },
    )));
    for stage in stages {
        let saved = serde_json::to_string(&stage).unwrap();
        assert_eq!(serde_json::from_str::<Stage>(&saved).unwrap(), stage);
    }
    let order = Subscription::new(attempt("p1", 1).key, "单-1".into());
    let saved = serde_json::to_string(&order).unwrap();
    assert_eq!(serde_json::from_str::<Subscription>(&saved).unwrap(), order);
}

#[tokio::test]
async fn debug_output_hides_text_and_key() {
    let ledger = FakeLedger::new("p1");
    let one = Attempt {
        key: SendKey(SECRET.into()),
        ..attempt("p1", 1)
    };
    let registered = register(&ledger, one).await.unwrap();
    let mut shown = format!("{registered:?}");
    let departure = registered.depart().await.unwrap();
    shown += &format!("{departure:?}");
    let arrived = arrive(departure, Outcome::completed(SECRET.into(), None));
    shown += &format!("{arrived:?}");
    shown += &format!("{:?}", arrived.settle().await.unwrap());
    for (refusal, ..) in every_refusal() {
        shown += &format!("{refusal:?}");
    }
    assert!(shown.contains("步骤-1"));
    assert!(!shown.contains(SECRET), "{shown}");
}

#[test]
fn a_missing_number_stays_unknown() {
    let entry = UsageEntry::new(
        &attempt("p1", 1),
        &Outcome::unknown(UnknownReason::NoEnding),
        10,
        Duration::from_millis(5),
        Tokens::default(),
    );
    let shown = serde_json::to_value(entry).unwrap();
    assert_eq!(shown["ended"], "unknown");
    assert!(shown["output"].is_null());
    assert!(shown["internal_requests"].is_null());
}

#[test]
fn only_a_date_may_follow_the_model_name() {
    assert!(same_model("m-1", "m-1"));
    assert!(same_model("m-1", "m-1-20251001"));
    assert!(same_model("m-1", "m-1-2025-10-01"));
    assert!(!same_model("m-1", "m-1-mini"));
    assert!(!same_model("m-1", "m-1.5"));
    assert!(!same_model("m-1", "m-12"));
    assert!(!same_model("m-1", "m"));
}

#[test]
fn lines_join_across_pieces() {
    let mut lines = Lines::default();
    let bytes = "甲\r\n乙\n丙".as_bytes();
    let mut got = Vec::new();
    for byte in bytes {
        got.extend(lines.push(&[*byte]).unwrap());
    }
    got.extend(lines.finish().unwrap());
    assert_eq!(got, ["甲", "乙", "丙"]);
    assert!(Lines::default().push(b"\xff\n").is_err());
}
