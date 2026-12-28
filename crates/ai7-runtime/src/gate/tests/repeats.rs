use ai7_protocol::work::{
    keys::Digest,
    order::{GapWhy, WorkKind},
    status::{Denial, Refusal, UnknownWhy},
};

use crate::gate::{Call, Errors, Failure, Refused, same_as_before, spins};

const STOPPED: Result<(), Refused> = Err(Refused {
    denial: Denial::SameError,
    why: Some(GapWhy::SameError {}),
});

/// 同样的错第三次就停，前两次不停；只停这一类工作。
#[test]
fn the_third_same_error_stops_this_kind_of_work() {
    let mut errors = Errors::default();
    for _ in 0..2 {
        errors.failed(WorkKind::Scan, Failure::BadAnswer);
        assert_eq!(errors.allow(WorkKind::Scan), Ok(()));
    }
    errors.failed(WorkKind::Scan, Failure::BadAnswer);
    assert_eq!(errors.allow(WorkKind::Scan), STOPPED);
    for work in WorkKind::ALL {
        if work != WorkKind::Scan {
            assert_eq!(errors.allow(work), Ok(()), "{work:?}");
        }
    }
    errors.try_again();
    assert_eq!(errors.allow(WorkKind::Scan), Ok(()));
}

/// 不同的错各数各的；中间夹着别的错，不会把它冲掉。做成一次才从头数。
#[test]
fn different_errors_are_counted_apart() {
    let mut errors = Errors::default();
    let work = WorkKind::CloseCheck;
    let missing = Failure::Unknown(UnknownWhy::ModelMissing);
    let bad = Failure::BadAnswer;
    for failure in [missing, bad, missing, bad] {
        errors.failed(work, failure);
        assert_eq!(errors.allow(work), Ok(()));
    }
    // 别的工作做成了，和它无关。
    errors.succeeded(WorkKind::Scan);
    let mut done = errors.clone();
    errors.failed(work, missing);
    assert_eq!(errors.allow(work), STOPPED);
    done.succeeded(work);
    for _ in 0..2 {
        done.failed(work, missing);
        assert_eq!(done.allow(work), Ok(()));
    }
}

/// 过一会儿自己会好、另有办法接着做的，不算同样的错。每一种都写死在这里。
#[test]
fn what_has_its_own_way_out_is_not_counted() {
    let refusals = Refusal::ALL.map(|one| {
        let counts = one == Refusal::ContextTooLong;
        (Failure::Refused(one), counts)
    });
    let unknowns = UnknownWhy::ALL.map(|one| {
        let own_way = [
            UnknownWhy::NotConnected,
            UnknownWhy::NoEnding,
            UnknownWhy::AppStopped,
        ];
        (Failure::Unknown(one), !own_way.contains(&one))
    });
    for (failure, counts) in refusals.into_iter().chain(unknowns) {
        let mut errors = Errors::default();
        for _ in 0..3 {
            errors.failed(WorkKind::DeepRead, failure);
        }
        let expected = if counts { STOPPED } else { Ok(()) };
        assert_eq!(errors.allow(WorkKind::DeepRead), expected, "{failure:?}");
    }
}

/// 存下再读出来接着数，重启不清零。盘上的写法钉住。
#[test]
fn a_restart_does_not_forget_errors() {
    let mut errors = Errors::default();
    for _ in 0..2 {
        errors.failed(
            WorkKind::CloseCheck,
            Failure::Unknown(UnknownWhy::ModelMissing),
        );
    }
    let stored = serde_json::to_string(&errors).unwrap();
    assert_eq!(
        stored,
        r#"{"\"close_check\" {\"unknown\":\"model_missing\"}":2}"#
    );
    let mut errors: Errors = serde_json::from_str(&stored).unwrap();
    errors.failed(
        WorkKind::CloseCheck,
        Failure::Unknown(UnknownWhy::ModelMissing),
    );
    assert_eq!(errors.allow(WorkKind::CloseCheck), STOPPED);
}

/// `a1` 要的是 a，得到第 1 种结果；后面带 `~` 的是旧材料清理掉了再取的。
fn calls(text: &str) -> Vec<Call> {
    let call = |one: &str| {
        let one_byte = |at: usize| Digest::from([one.as_bytes()[at]; 32]);
        Call {
            asked: one_byte(0),
            got: one_byte(1),
            refetch: one.ends_with('~'),
        }
    };
    text.split_whitespace().map(call).collect()
}

/// 同样的东西第二次取，不再给一遍。结果变了的、清理掉再取的，照给。
#[test]
fn the_same_material_is_not_given_twice() {
    for (text, same) in [
        ("", false),
        ("a1", false),
        ("a1 a1", true),
        ("a1 b1 c1 a1", true),
        ("a1 a2", false),
        ("a1 b1", false),
        ("a1 a1~", false),
        ("a1~ a1", true),
        ("a1 a1 b1", false),
    ] {
        assert_eq!(same_as_before(&calls(text)), same, "{text}");
    }
}

/// 同一样连着取四次算一次打转，两样来回三轮算一次；数过的不再数。
#[test]
fn circles_are_counted() {
    for (text, times) in [
        ("", 0),
        ("a1 a1 a1", 0),
        ("a1 a1 a1 a1", 1),
        ("a1 a1 a1 a1 a1 a1 a1", 1),
        ("a1 a1 a1 a1 a1 a1 a1 a1", 2),
        // 中间断过，要的一样而得到的不同，都不是连着。
        ("a1 a1 b1 a1 a1", 0),
        ("a1 a1 a2 a1", 0),
        ("a1 b1 a1 b1 a1", 0),
        ("a1 b1 a1 b1 a1 b1", 1),
        ("c1 a1 b1 a1 b1 a1 b1", 1),
        ("a1 b1 a1 b1 a2 b1", 0),
        ("a1 b1 c1 a1 b1 c1 a1 b1 c1", 0),
        // 清理掉再取的跳过去，不打断也不算数。
        ("a1 a1 a1~ a1~ a1", 0),
        ("a1 a1 a1~ a1 a1", 1),
    ] {
        assert_eq!(spins(&calls(text)), times, "{text}");
    }
}
