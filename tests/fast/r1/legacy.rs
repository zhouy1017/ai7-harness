//! 找旧库、预览、导入。

use std::{fs, time::Duration};

use ai7_protocol::{
    error::*,
    message::*,
    operation::{OperationEnd, OperationKind},
    ops::{ActData, ActOp, ReadData, ReadOp, legacy::*},
};
use rusqlite::Connection;

use super::{
    cancelled,
    client::{Client, hold, old_library, options, seed},
    old_format,
};

fn folder(folder: &std::path::Path) -> LegacyFolder {
    LegacyFolder {
        folder: folder.to_str().unwrap().into(),
    }
}

async fn find(client: &mut Client, folder: Option<&str>) -> Result<LegacyFound, ServiceError> {
    let folder = folder.map(Into::into);
    match client
        .read(ReadOp::LegacyFind(FindLegacy { folder }))
        .await?
    {
        ReadData::LegacyFind(found) => Ok(found),
        other => panic!("{other:?}"),
    }
}

fn code(error: &ServiceError) -> &str {
    match &error.kind {
        ErrorKind::LegacyImport(LegacyImport::Stopped { code, .. }) => code,
        other => panic!("应当是导入的错误：{other:?}"),
    }
}

/// 默认位置只看库文件在不在；编辑改过位置的，跟着旁边的记录走。
#[tokio::test]
async fn the_default_place_is_looked_at_and_a_move_is_followed() {
    let base = ai7_tests::new_data_dir();
    let default = base.join("production");
    let moved = base.join("别处");
    let mut start = options(&ai7_tests::new_data_dir());
    start.old_libraries = vec![default.clone()];
    let mut client = Client::open(start).await;
    assert_eq!(find(&mut client, None).await.unwrap().found, None);

    for root in [&default, &moved] {
        fs::create_dir_all(root.join("store")).unwrap();
        fs::write(root.join("store/ai7.sqlite"), "").unwrap();
    }
    let found = find(&mut client, None).await.unwrap().found;
    assert_eq!(found.as_deref(), default.to_str());

    let choice = serde_json::json!({ "version": 1, "dataRoot": moved });
    fs::write(base.join("startup-data-location.json"), choice.to_string()).unwrap();
    let found = find(&mut client, None).await.unwrap().found;
    assert_eq!(found.as_deref(), moved.to_str());
    let empty = ai7_tests::new_data_dir();
    let found = find(&mut client, empty.to_str()).await.unwrap().found;
    assert_eq!(found, None);
    client.close().await;
}

#[tokio::test]
async fn a_library_that_cannot_be_opened_is_reported_and_a_wait_can_be_given_up() {
    let dir = ai7_tests::new_data_dir();
    fs::write(dir.join("library.sqlite"), "坏的".repeat(1000)).unwrap();
    let mut client = Client::open(options(&dir)).await;
    let error = find(&mut client, None).await.unwrap_err();
    assert!(matches!(error.kind, ErrorKind::StorageFailed(_)), "{error}");
    client.close().await;

    let dir = ai7_tests::new_data_dir();
    old_format(&dir);
    let busy = hold(&dir.join("library.sqlite"));
    let mut client = Client::open(options(&dir)).await;
    let asked = client
        .send_read(ReadOp::LegacyFind(FindLegacy { folder: None }))
        .await;
    client.cancel(CancelTarget::Request(asked)).await;
    assert_eq!(
        client.response(asked).await,
        Outcome::Failed { error: cancelled() }
    );
    // 长操作在开库以前取消：一步也没做。
    let id = client.send_act(ActOp::LegacyImport(folder(&dir))).await;
    client.cancel(CancelTarget::Request(id)).await;
    assert_eq!(client.done(id).await, Err(cancelled()));
    drop(busy);
    client.close().await;
}

#[tokio::test]
async fn a_folder_that_will_not_do_says_why_and_nothing_is_left_to_resume() {
    let newer = old_library("0.7.0");
    Connection::open(newer.join("store/ai7.sqlite"))
        .unwrap()
        .execute_batch("PRAGMA user_version = 200")
        .unwrap();
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    for (old, expected) in [
        (ai7_tests::new_data_dir(), "LEGACY_NOT_FOUND"),
        (newer, "LEGACY_VERSION_TOO_NEW"),
    ] {
        for (op, kind) in [
            (
                ActOp::LegacyPreview(folder(&old)),
                OperationKind::LegacyPreview,
            ),
            (
                ActOp::LegacyImport(folder(&old)),
                OperationKind::LegacyImport,
            ),
        ] {
            let error = client.act(op).await.unwrap_err();
            assert_eq!(code(&error), expected);
            let shown = format!("{error:?}");
            assert!(!shown.contains(old.to_str().unwrap()), "{shown}");
            assert_eq!(client.ended(kind).await, OperationEnd::Failed { error });
        }
    }
    assert_eq!(find(&mut client, None).await.unwrap().unfinished, None);
    client.close().await;
}

#[tokio::test]
async fn a_preview_that_is_no_longer_wanted_is_stopped() {
    let old = old_library("0.7.0");
    let mut slow = options(&ai7_tests::new_data_dir());
    slow.trial.slow_steps = Some(Duration::from_millis(1500));
    let mut client = Client::open(slow).await;
    let id = client.send_act(ActOp::LegacyPreview(folder(&old))).await;
    client.operation(OperationKind::LegacyPreview).await;
    client.cancel(CancelTarget::Request(id)).await;
    assert_eq!(client.done(id).await, Err(cancelled()));
    assert_eq!(
        client.ended(OperationKind::LegacyPreview).await,
        OperationEnd::Cancelled
    );
    client.close().await;
}

/// 导入不挡读写；叫停、关软件都停得下来；重启以后看得到没导完，接着导得完。
#[tokio::test]
async fn an_import_is_stopped_shown_as_unfinished_and_resumed() {
    let old = old_library("0.7.0");
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("自拟的书", "春风")]);
    let slow = || {
        let mut slow = options(&dir);
        slow.trial.slow_steps = Some(Duration::from_millis(400));
        slow
    };
    let mut client = Client::open(slow()).await;
    let id = client.send_act(ActOp::LegacyImport(folder(&old))).await;
    let started = client.operation(OperationKind::LegacyImport).await;
    // 等到旧库抄好，导入开了头。
    let now = loop {
        let now = find(&mut client, None).await.unwrap();
        if now.unfinished.is_some() {
            break now;
        }
        client.operation(OperationKind::LegacyImport).await;
    };
    client.edit("自拟的书", "新").await;
    assert_eq!(now.unfinished.as_deref(), old.to_str());
    client.cancel(CancelTarget::Operation(started.id())).await;
    let error = client.done(id).await.unwrap_err();
    assert_eq!(code(&error), "LEGACY_CANCELLED");
    assert_eq!(
        client.ended(OperationKind::LegacyImport).await,
        OperationEnd::Cancelled
    );
    client.close().await;

    // 导到一半关软件：停下来，不等它导完。
    let mut client = Client::open(slow()).await;
    assert_eq!(
        find(&mut client, None).await.unwrap().unfinished.as_deref(),
        old.to_str()
    );
    client.send_act(ActOp::LegacyImport(folder(&old))).await;
    client.operation(OperationKind::LegacyImport).await;
    client.close().await;

    let mut client = Client::open(options(&dir)).await;
    assert_eq!(
        find(&mut client, None).await.unwrap().unfinished.as_deref(),
        old.to_str()
    );
    let done = client.act(ActOp::LegacyImport(folder(&old))).await;
    let Ok(ActData::LegacyImport(report)) = done else {
        panic!("接着应当导得完：{done:?}");
    };
    assert_eq!(find(&mut client, None).await.unwrap().unfinished, None);
    let Ok(ActData::LegacyPreview(left)) = client.act(ActOp::LegacyPreview(folder(&old))).await
    else {
        panic!("应当预览得出");
    };
    assert_eq!(left.books, 0, "全都在了");
    let books = report
        .categories
        .iter()
        .find(|one| one.table == "books")
        .unwrap();
    assert_eq!(books.imported, books.total);
    client.close().await;
}
