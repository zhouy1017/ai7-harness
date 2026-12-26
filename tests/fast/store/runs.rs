//! 服务每次怎么结束的：够查原因，又不带稿件文字。

use ai7_protocol::{exit, handshake::LastExit, ids::ServiceEpoch};
use ai7_store::runs::{self, Detail, LastRun};

use super::{Fixture, one};

#[test]
fn a_dead_service_leaves_what_it_was_doing_but_no_wording() {
    let fixture = Fixture::new(&[]);
    let library = fixture.shelf.library();
    let [first, second] = [(); 2].map(|()| ServiceEpoch::random());
    library
        .run(move |write| runs::begin(write, first, None))
        .unwrap();
    let last = LastRun {
        exit: LastExit {
            epoch: first,
            unresponsive: true,
            code: None,
        },
        ended_at: Some(4_000_000_000),
        detail: Detail {
            last_op: Some("manuscript.commit_edit".into()),
            in_flight: vec!["manuscript.list".into(), "在我的后园".into()],
            silent_ms: Some(30_000),
        },
    };
    library
        .run(move |write| runs::begin(write, second, Some(&last)))
        .unwrap();
    library
        .run(move |write| runs::end(write, second, &Detail::default()))
        .unwrap();
    let rows: String = one(
        library,
        "SELECT group_concat(ending || (ended_at >= started_at) || detail, '
') FROM (SELECT * FROM service_runs ORDER BY ended_at DESC)",
    );
    assert_eq!(
        rows,
        "unresponsive1{\"last_op\":\"manuscript.commit_edit\",\
         \"in_flight\":[\"manuscript.list\",\"other\"],\"silent_ms\":30000}\n\
         normal1{}"
    );
}

/// 换了库、请壳重新启动的，记得出是这么回事，不混进原因不明的里面。没有心跳被结束的，退出码说明不了什么。
#[test]
fn a_restart_it_asked_for_is_told_apart() {
    let fixture = Fixture::new(&[]);
    let library = fixture.shelf.library();
    for (code, unresponsive, expected) in [
        (exit::RESTART, false, "restart"),
        (exit::RESTART, true, "unresponsive"),
        (exit::CHANNEL_BROKEN, false, "unknown"),
    ] {
        let last = LastRun::from(LastExit {
            epoch: ServiceEpoch::random(),
            unresponsive,
            code: Some(code),
        });
        let epoch = last.exit.epoch;
        library
            .run(move |write| runs::begin(write, ServiceEpoch::random(), Some(&last)))
            .unwrap();
        let ending = format!("SELECT ending FROM service_runs WHERE epoch = '{epoch}'");
        assert_eq!(one::<String>(library, &ending), expected);
    }
}
