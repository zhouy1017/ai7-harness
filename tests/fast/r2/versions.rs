//! 稿次与版本：存版、比较、恢复、返回、删稿次。

use ai7_protocol::{
    ids::{ManuscriptId, RestoreId, RoundId, VersionId},
    message::DataVersion,
    ops::{ReadOp, WriteOp, versions::*},
};

#[tokio::test]
async fn a_missing_manuscript_is_said_so() {
    let manuscript = ManuscriptId::random();
    let (round, version, restore) = (RoundId::random(), VersionId::random(), RestoreId::random());
    let (old, new) = (VersionSide::Version { version }, VersionSide::Now);
    let basis = RestoreBasis {
        round: None,
        text: DataVersion(1),
        marks: DataVersion(0),
        versions: DataVersion(0),
        last_decision: 0,
    };
    let reads = vec![
        ReadOp::Versions(ReadVersions {
            manuscript,
            round: None,
            after: None,
        }),
        ReadOp::Rounds(ReadRounds {
            manuscript,
            after: None,
        }),
        ReadOp::VersionText(ReadVersionText {
            manuscript,
            version,
            after: None,
        }),
        ReadOp::CompareVersions(CompareVersions {
            manuscript,
            old,
            new,
            after: None,
        }),
        ReadOp::CompareChapter(CompareChapter {
            manuscript,
            old,
            new,
            chapter: None,
            after: None,
        }),
        ReadOp::Restores(ReadRestores { manuscript }),
        ReadOp::RestorePreview(ReadRestorePreview {
            manuscript,
            version,
        }),
        ReadOp::ReturnPreview(ReadReturnPreview {
            manuscript,
            restore,
        }),
        ReadOp::RoundRemoval(ReadRoundRemoval { manuscript, round }),
    ];
    let writes = vec![
        WriteOp::SaveVersion(SaveVersion {
            manuscript,
            base: DataVersion(0),
            text: DataVersion(1),
            version,
            name: "送审前".into(),
            note: None,
        }),
        WriteOp::RestoreVersion(RestoreVersion {
            manuscript,
            restore,
            version,
            basis: basis.clone(),
        }),
        WriteOp::ReturnFromRestore(ReturnFromRestore {
            manuscript,
            restore: RestoreId::random(),
            returns: restore,
            basis: basis.clone(),
        }),
        WriteOp::RemoveRound(RemoveRound {
            manuscript,
            round,
            basis,
        }),
    ];
    super::support::no_such_manuscript(reads, writes).await;
}
