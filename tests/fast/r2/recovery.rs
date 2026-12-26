//! 从备份恢复和合并。

use ai7_protocol::{
    ids::PackageId,
    message::FileAccess,
    ops::{ActOp, restore::OpenBackup},
};

#[tokio::test]
async fn only_a_package_chosen_for_reading_is_opened() {
    let open = |file| {
        ActOp::BackupOpen(OpenBackup {
            package: PackageId::random(),
            file,
        })
    };
    super::support::only_a_chosen_file(FileAccess::Read, open).await;
}
