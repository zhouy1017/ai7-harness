//! 每一份旧库样本经服务导入、改一处、备份、核对；旧库一个字节不变。

use ai7_protocol::ops::{
    ActData, ActOp, ReadData, ReadOp, backup::*, legacy::LegacyFolder, library::ReadBooks,
};

use super::client::{Client, contents, old_library, options};

#[tokio::test]
async fn every_sample_goes_the_whole_way() {
    for sample in [
        "0.7.0",
        "0.7.3",
        "0.7.9",
        "0.8.1",
        "0.8.2",
        "0.8.2-interrupted",
    ] {
        let old = old_library(sample);
        let before = contents(&old);
        let dir = ai7_tests::new_data_dir();
        let mut client = Client::open(options(&dir)).await;
        let folder = old.to_str().unwrap().into();
        let done = client
            .act(ActOp::LegacyImport(LegacyFolder { folder }))
            .await;
        assert!(matches!(done, Ok(ActData::LegacyImport(_))), "{sample}");
        let Ok(ReadData::Books(all)) = client.read(ReadOp::Books(ReadBooks::default())).await
        else {
            panic!("{sample} 应当读到稿件");
        };
        client.edit(&all.items[0].info.title, "改").await;

        let to = ai7_tests::new_data_dir().join("整库.zip");
        let package: String = to.to_str().unwrap().into();
        let write = WriteBackup {
            scope: BackupScope::Library,
            to: package.clone(),
            back_up_damaged: false,
        };
        let written = client.act(ActOp::BackupWrite(write)).await;
        assert!(
            matches!(
                written,
                Ok(ActData::BackupWrite(BackupResult::Written { ref missing, .. }))
                    if missing.is_empty()
            ),
            "{sample}: {written:?}"
        );
        let checked = client
            .act(ActOp::BackupVerify(VerifyBackup { package }))
            .await;
        assert!(matches!(checked, Ok(ActData::BackupVerify(_))), "{sample}");
        client.close().await;
        assert_eq!(contents(&old), before, "{sample} 的旧库变了");
    }
}
