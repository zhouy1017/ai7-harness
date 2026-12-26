//! 开机：换格式、坏了的总库、没有列出来的书。

use ai7_protocol::{
    exit,
    handshake::LastExit,
    ids::ServiceEpoch,
    message::{EventBody, ServerMessage, ServiceEvent},
    operation::OperationKind,
    ops::{ReadData, ReadOp, library::ReadBooks, system::DataState},
};
use rusqlite::Connection;

use super::support::{Client, hold, options, seed, status};

/// 换新格式的时候说正在准备，换完就能用；没有数过的书，第几稿是空的，不编数。
#[tokio::test]
async fn an_older_library_says_what_state_it_is_in() {
    let dir = ai7_tests::new_data_dir();
    crate::r1::old_format(&dir);
    let busy = hold(&dir.join("library.sqlite"));
    let mut client = Client::open(options(&dir)).await;
    assert_eq!(status(&mut client).await.data, DataState::Preparing);
    drop(busy);
    let books = ReadOp::Books(ReadBooks::default());
    let Ok(ReadData::Books(all)) = client.read(books.clone()).await else {
        panic!("应当读到书目");
    };
    assert_eq!(all.items, []);
    let now = status(&mut client).await;
    assert_eq!((now.data, now.unlisted), (DataState::Ready, None));
    client.close().await;

    seed(&dir, &[("自拟", "秋夜")]);
    let mut client = Client::open(options(&dir)).await;
    let Ok(ReadData::Books(all)) = client.read(books).await else {
        panic!("应当读到书目");
    };
    assert_eq!(all.items[0].round, None);
    client.close().await;
}

/// 换了库、请壳重新启动的，是都关好了才走的，不当成意外退出，不用从头核对一遍。出了错才没的照样核对。
#[tokio::test]
async fn a_restart_it_asked_for_needs_no_check() {
    for (code, unresponsive, checked) in [
        (exit::RESTART, false, false),
        (exit::RESTART, true, true),
        (exit::UNHANDLED_ERROR, false, true),
    ] {
        let dir = ai7_tests::new_data_dir();
        seed(&dir, &[("自拟", "秋夜")]);
        // 库换过就写不了“正常关闭”，留下的是没有写完的一行。
        let epoch = ServiceEpoch::random();
        Connection::open(dir.join("library.sqlite"))
            .unwrap()
            .execute(
                "INSERT INTO service_runs (epoch) VALUES (?1)",
                [epoch.to_string()],
            )
            .unwrap();
        let last = LastExit {
            epoch,
            unresponsive,
            code: Some(code),
        };
        let mut client = Client::open_after(options(&dir), Some(last)).await;
        let books = ReadOp::Books(ReadBooks::default());
        assert!(client.read(books).await.is_ok());
        let checks = client.close().await.into_iter().filter(|message| {
            matches!(message, ServerMessage::Event(ServiceEvent {
                body: EventBody::Operation(operation), ..
            }) if matches!(operation.kind(), OperationKind::CheckStore { .. }))
        });
        assert_eq!(checks.count() > 0, checked, "{code}");
    }
}
