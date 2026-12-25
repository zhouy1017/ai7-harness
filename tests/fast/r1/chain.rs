//! 出口的整条路：找到旧库、预览、导入、改一处、备份、核对；旧库一个字节不变。

use std::time::{Duration, Instant};

use ai7_protocol::{
    ids::AccountId,
    operation::{OperationEnd, OperationKind},
    ops::{
        ActData, ActOp, ReadData, ReadOp,
        backup::*,
        credential::*,
        legacy::{FindLegacy, LegacyFolder},
        library::ReadBooks,
    },
};
use ai7_store::migrate::LIBRARY;
use rusqlite::Connection;

use super::{
    client::{Client, contents, hold, old_library, options},
    old_format,
};

#[tokio::test]
async fn an_old_library_is_imported_edited_backed_up_and_checked() {
    let old = old_library("0.8.2");
    let before = contents(&old);
    let folder = old.to_str().unwrap().to_owned();
    let dir = ai7_tests::new_data_dir();
    let mut start = options(&dir);
    start.old_libraries = vec![old.clone()];
    let mut client = Client::open(start).await;

    let Ok(ReadData::LegacyFind(found)) = client
        .read(ReadOp::LegacyFind(FindLegacy { folder: None }))
        .await
    else {
        panic!("应当找得到");
    };
    assert_eq!(found.found.as_deref(), Some(folder.as_str()));
    assert_eq!(found.unfinished, None);

    let request = LegacyFolder {
        folder: folder.clone(),
    };
    let Ok(ActData::LegacyPreview(preview)) =
        client.act(ActOp::LegacyPreview(request.clone())).await
    else {
        panic!("应当预览得出");
    };
    assert!(preview.books > 0 && preview.enough_room && !preview.coming.is_empty());
    assert_eq!(
        client.ended(OperationKind::LegacyPreview).await,
        OperationEnd::Succeeded
    );

    let Ok(ActData::LegacyImport(report)) = client.act(ActOp::LegacyImport(request)).await else {
        panic!("应当导得进");
    };
    assert_eq!(
        client.ended(OperationKind::LegacyImport).await,
        OperationEnd::Succeeded
    );
    assert_eq!(report.revision, preview.revision);
    let books = report
        .categories
        .iter()
        .find(|one| one.table == "books")
        .unwrap();
    assert_eq!(books.imported, preview.books);
    assert!(report.categories.iter().any(|one| !one.kept.is_empty()));
    assert!(!report.notes.is_empty());

    let Ok(ReadData::Books(all)) = client.read(ReadOp::Books(ReadBooks::default())).await else {
        panic!("应当读到稿件");
    };
    assert_eq!(all.items.len() as u64, preview.books);
    let title = all.items[0].info.title.clone();
    client.edit(&title, "改").await;

    let to = ai7_tests::new_data_dir().join("整库.zip");
    let write = WriteBackup {
        scope: BackupScope::Library,
        to: to.to_str().unwrap().into(),
        back_up_damaged: false,
    };
    let written = client.act(ActOp::BackupWrite(write)).await.unwrap();
    assert_eq!(
        written,
        ActData::BackupWrite(BackupResult::Written {
            books: all.items.len() as u32,
            missing: vec![],
        })
    );
    assert_eq!(
        client.ended(OperationKind::BackupWrite).await,
        OperationEnd::Succeeded
    );
    let verify = VerifyBackup {
        package: to.to_str().unwrap().into(),
    };
    let Ok(ActData::BackupVerify(checked)) = client.act(ActOp::BackupVerify(verify)).await else {
        panic!("刚写的包应当核得过");
    };
    assert_eq!(checked.scope, BackupScope::Library);
    assert_eq!(checked.books.len(), all.items.len());
    assert_eq!(
        client.ended(OperationKind::BackupVerify).await,
        OperationEnd::Succeeded
    );

    imported_accounts_are_not_on_this_machine(&mut client, &dir).await;
    client.close().await;
    assert_eq!(contents(&old), before, "旧库一个字节也不许变");

    let mut client = Client::open(options(&dir)).await;
    let (_, page, _) = client.open_book(&title).await;
    assert!(page.paragraphs[0].text.starts_with('改'));
    client.close().await;
}

/// 旧库导进来的账号引用直接能用：这台电脑的保险箱里没有时说“不在本机”，填上就能用。
async fn imported_accounts_are_not_on_this_machine(client: &mut Client, dir: &std::path::Path) {
    let account: String = Connection::open(dir.join("library.sqlite"))
        .unwrap()
        .query_row(
            "SELECT json_extract(value, '$.credential') FROM settings
             WHERE json_extract(value, '$.credential') IS NOT NULL LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let account: AccountId = account.parse().unwrap();
    let asked = ReadOp::CredentialStatus(CredentialAccount { account });
    assert_eq!(
        client.read(asked.clone()).await,
        Ok(ReadData::CredentialStatus(
            CredentialStatus::NotOnThisMachine
        ))
    );
    let set = SetCredential {
        account,
        secret: SecretText("not-a-real-key".into()),
    };
    client.act(ActOp::CredentialWrite(set)).await.unwrap();
    assert_eq!(
        client.read(asked).await,
        Ok(ReadData::CredentialStatus(CredentialStatus::Configured))
    );
}

/// 关软件时正在换格式：服务做完才走（壳最多等五秒就结束它，原库不动，下次从头换，
/// 见 `store::migrations` 里强杀的用例）。
#[tokio::test]
async fn closing_during_an_upgrade_waits_for_it() {
    const HELD: Duration = Duration::from_millis(1500);
    let dir = ai7_tests::new_data_dir();
    old_format(&dir);
    let library = dir.join("library.sqlite");
    let busy = hold(&library);
    let client = Client::open(options(&dir)).await;
    let began = Instant::now();
    let closing = tokio::spawn(client.close());
    tokio::time::sleep(HELD).await;
    assert!(!closing.is_finished(), "换到一半不能走");
    drop(busy);
    closing.await.unwrap();
    assert!(began.elapsed() >= HELD);
    let version: u32 = Connection::open(&library)
        .unwrap()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, LIBRARY.latest());
}
