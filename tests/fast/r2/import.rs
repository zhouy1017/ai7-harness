//! Word 导入：选文件、预览、调整、确认进库。

use ai7_protocol::{
    ids::{ImportId, ManuscriptId, RoundId},
    message::FileAccess,
    ops::{
        ActOp, ReadOp,
        import::{OpenImport, ReadImportReceipt},
    },
};

use super::support::{no_such_manuscript, only_a_chosen_file};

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
