//! 页面刷新以后：没等到的回话、做过的长操作都能从状态里补上；选好的文件由壳告诉服务。

use ai7_protocol::{
    error::{ErrorKind, NotFound},
    ids::{FileToken, ImportId},
    message::{FileAccess, FileGrant},
    operation::{OperationEnd, OperationKind, OperationStatus},
    ops::{
        ActData, ActOp, ReadData, ReadOp,
        backup::VerifyBackup,
        import::OpenImport,
        legacy::LegacyFolder,
        system::{DataState, OperationReport},
    },
};

use super::client::{Client, hold, old_library, options, write_docx};

async fn operations(client: &mut Client) -> Vec<OperationReport> {
    let Ok(ReadData::SystemStatus(status)) = client.read(ReadOp::SystemStatus).await else {
        panic!("状态什么时候都读得到");
    };
    status.operations
}

#[tokio::test]
async fn an_answer_nobody_waited_for_is_in_the_status() {
    let mut client = Client::open(options(&ai7_tests::new_data_dir())).await;
    let folder = old_library("0.8.2").to_str().unwrap().into();
    let done = client.act(ActOp::LegacyPreview(LegacyFolder { folder }));
    let done = done.await.unwrap();
    assert!(matches!(done, ActData::LegacyPreview(_)));
    let package = "没有这个包.zip".into();
    let failed = client.act(ActOp::BackupVerify(VerifyBackup { package }));
    let failed = failed.await.unwrap_err();

    // 刷新以后连上来的还是这个服务，回话已经发给了刷新以前的页面。
    let [preview, verify] = &operations(&mut client).await[..] else {
        panic!("应当是两件");
    };
    assert_eq!(preview.operation.kind(), OperationKind::LegacyPreview);
    assert_eq!(preview.result.as_ref(), Some(&done));
    assert_eq!(verify.result, None);
    let OperationStatus::Ended { end } = verify.operation.status() else {
        panic!("已经结束了");
    };
    assert_eq!(end, &OperationEnd::Failed { error: failed });
    client.close().await;
}

/// 清单只留最近的，但库坏了、换过格式这两种不会被挤掉。
#[tokio::test]
async fn many_finished_acts_do_not_push_out_what_happened_to_the_data() {
    let dir = ai7_tests::new_data_dir();
    super::old_format(&dir);
    let mut client = Client::open(options(&dir)).await;
    for _ in 0..40 {
        let package = "没有这个包.zip".into();
        let verify = ActOp::BackupVerify(VerifyBackup { package });
        client.act(verify).await.unwrap_err();
    }
    let all = operations(&mut client).await;
    assert_eq!(all.len(), 17);
    let upgrade = OperationKind::UpgradeStore { book: None };
    assert_eq!(all[0].operation.kind(), upgrade);
    client.close().await;
}

/// 不认得的令牌当场就说，不等库打开，也不留下一件没做成的事；壳说过的那个文件，服务找得到。
#[tokio::test]
async fn a_chosen_file_reaches_the_service() {
    let dir = ai7_tests::new_data_dir();
    super::old_format(&dir);
    let busy = hold(&dir.join("library.sqlite"));
    let mut client = Client::open(options(&dir)).await;
    let file = FileToken::random();
    let import = ImportId::random();
    let open = ActOp::ImportOpen(OpenImport { import, file });
    let unknown = ErrorKind::NotFound(NotFound::File);
    let error = client.act(open.clone()).await.unwrap_err();
    assert_eq!(error.kind, unknown);
    let status = client.read(ReadOp::SystemStatus).await;
    let Ok(ReadData::SystemStatus(status)) = status else {
        panic!("状态什么时候都读得到");
    };
    assert_eq!(status.data, DataState::Preparing);
    let asked = |one: &OperationReport| one.operation.kind() == OperationKind::ImportOpen;
    assert!(!status.operations.iter().any(asked));
    drop(busy);

    let path = dir.join("自拟.docx");
    write_docx(&path, "秋夜");
    let grant = FileGrant {
        token: file,
        path: path.to_str().unwrap().into(),
        access: FileAccess::Read,
    };
    client.choose(grant).await;
    let opened = client.act(open).await;
    assert_ne!(opened.err().map(|error| error.kind), Some(unknown));
    client.close().await;
}
