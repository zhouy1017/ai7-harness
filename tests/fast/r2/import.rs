//! Word 导入：选文件、预览、调整、确认进库。

use ai7_protocol::{
    ids::{ImportId, ManuscriptId, RoundId},
    message::FileAccess,
    ops::{
        ActData, ActOp, ReadOp,
        import::{CloseImport, OpenImport, ReadImportReceipt},
    },
};

use super::support::{Client, no_such_manuscript, only_a_chosen_file, options};

#[tokio::test]
async fn only_a_file_chosen_for_reading_is_opened() {
    let open = |file| {
        ActOp::ImportOpen(OpenImport {
            import: ImportId::random(),
            file,
        })
    };
    only_a_chosen_file(FileAccess::Read, open).await;
}

#[tokio::test]
async fn a_receipt_of_a_missing_manuscript_is_said_so() {
    let receipt = ReadOp::ImportReceipt(ReadImportReceipt {
        manuscript: ManuscriptId::random(),
        round: RoundId::random(),
    });
    no_such_manuscript(vec![receipt], vec![]).await;
}

/// 放弃一个已经不在的导入，如服务重启过：也算放弃好了。
#[tokio::test]
async fn giving_up_an_import_that_is_gone_is_fine() {
    let mut client = Client::open(options(&ai7_tests::new_data_dir())).await;
    let import = ImportId::random();
    let done = client.act(ActOp::ImportClose(CloseImport { import })).await;
    assert_eq!(done, Ok(ActData::ImportClose));
    client.close().await;
}
