//! 写和核对备份包。

use std::{fs, path::Path, time::Duration};

use ai7_protocol::{
    error::*,
    ids::BookId,
    message::*,
    operation::{OperationEnd, OperationKind},
    ops::{ActData, ActOp, backup::*},
};

use super::{
    cancelled,
    client::{Client, options, seed},
};

fn write(scope: BackupScope, to: &Path, back_up_damaged: bool) -> ActOp {
    ActOp::BackupWrite(WriteBackup {
        scope,
        to: to.to_str().unwrap().into(),
        back_up_damaged,
    })
}

fn verify(package: &Path) -> ActOp {
    ActOp::BackupVerify(VerifyBackup {
        package: package.to_str().unwrap().into(),
    })
}

#[tokio::test]
async fn a_damaged_book_is_named_and_left_out_only_when_the_editor_agrees() {
    let dir = ai7_tests::new_data_dir();
    let books = seed(&dir, &[("好书", "春风"), ("坏书", "秋夜")]);
    let file = |book: BookId| dir.join("books").join(format!("{book}.sqlite"));
    fs::write(file(books[1]), "这不是数据库".repeat(1000)).unwrap();
    let out = ai7_tests::new_data_dir();
    let to = out.join("整库.zip");
    let mut client = Client::open(options(&dir)).await;

    let asked = client.act(write(BackupScope::Library, &to, false)).await;
    let Ok(ActData::BackupWrite(BackupResult::Damaged { missing })) = asked else {
        panic!("应当先说是哪本：{asked:?}");
    };
    assert!(matches!(&missing[..],
        [BackupDamage::Book { book, .. }] if book.title == "坏书"));
    assert!(!to.exists());

    let agreed = client.act(write(BackupScope::Library, &to, true)).await;
    assert_eq!(
        agreed,
        Ok(ActData::BackupWrite(BackupResult::Written {
            books: 1,
            missing: missing.clone(),
        }))
    );
    let Ok(ActData::BackupVerify(checked)) = client.act(verify(&to)).await else {
        panic!("应当核得过");
    };
    assert_eq!(checked.missing, missing);

    let one = out.join("单书.zip");
    let scope = BackupScope::Book { book: books[0] };
    client.act(write(scope, &one, false)).await.unwrap();
    let Ok(ActData::BackupVerify(checked)) = client.act(verify(&one)).await else {
        panic!("应当核得过");
    };
    assert_eq!(checked.scope, scope);
    assert_eq!(checked.books.len(), 1);
    client.close().await;
}

#[tokio::test]
async fn a_bad_package_asks_for_another_one() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("好书", "春风")]);
    let out = ai7_tests::new_data_dir();
    let to = out.join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    client
        .act(write(BackupScope::Library, &to, false))
        .await
        .unwrap();

    let mut bytes = fs::read(&to).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle] ^= 1;
    fs::write(&to, bytes).unwrap();
    let text = out.join("不是包.zip");
    fs::write(&text, "随便什么").unwrap();
    for package in [&to, &text, &out.join("没有这个.zip")] {
        let error = client.act(verify(package)).await.unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::PackageDamaged)
        );
        assert_eq!(error.next, NextStep::ChooseAnotherPackage);
        let end = client.ended(OperationKind::BackupVerify).await;
        assert_eq!(end, OperationEnd::Failed { error });
    }

    // 不许写到数据目录里盖掉正在用的库。
    let error = client
        .act(write(
            BackupScope::Library,
            &dir.join("library.sqlite"),
            false,
        ))
        .await
        .unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::NothingWritten)
    );
    client.close().await;
}

/// 备份和核对在自己的线程里做：这期间照常改稿；叫停以后什么也不留下。
#[tokio::test]
async fn a_backup_holds_nothing_up_and_can_be_stopped() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("好书", "春风")]);
    let out = ai7_tests::new_data_dir();
    let good = out.join("好包.zip");
    let mut client = Client::open(options(&dir)).await;
    client
        .act(write(BackupScope::Library, &good, false))
        .await
        .unwrap();
    client.ended(OperationKind::BackupWrite).await;
    client.close().await;

    let mut slow = options(&dir);
    slow.trial.slow_steps = Some(Duration::from_millis(400));
    let mut client = Client::open(slow).await;
    let to = out.join("停掉的.zip");
    let id = client
        .send_act(write(BackupScope::Library, &to, false))
        .await;
    let started = client.operation(OperationKind::BackupWrite).await;
    client.edit("好书", "新").await;
    client.cancel(CancelTarget::Operation(started.id())).await;
    assert_eq!(client.done(id).await, Err(cancelled()));
    assert_eq!(
        client.ended(OperationKind::BackupWrite).await,
        OperationEnd::Cancelled
    );
    assert_eq!(fs::read_dir(&out).unwrap().count(), 1, "不留半成品");

    let id = client.send_act(verify(&good)).await;
    client.operation(OperationKind::BackupVerify).await;
    client.cancel(CancelTarget::Request(id)).await;
    assert_eq!(client.done(id).await, Err(cancelled()));
    assert_eq!(
        client.ended(OperationKind::BackupVerify).await,
        OperationEnd::Cancelled
    );
    client.close().await;
}
