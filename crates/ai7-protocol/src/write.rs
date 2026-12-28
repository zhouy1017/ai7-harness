//! 写入被打断时怎么回话：已提交的不能报成未写，说不准的不能报成没写。

use crate::{
    error::{
        Cancelled, CredentialFailed, ErrorKind, OutcomeUnknown, ServiceError, ServiceInterrupted,
        TimedOut,
    },
    message::{Outcome, WriteReceipt},
    ops::ActOp,
};

/// 打断发生时，写入走到了哪一步。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteProgress {
    /// 确定没有写。
    NotWritten,
    /// 已经提交。
    Committed(WriteReceipt),
    /// 已经交出去，不知道写没写。
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Interruption {
    Cancelled,
    TimedOut { limit_ms: u32 },
    ServiceLost,
}

pub fn interrupted_write(progress: WriteProgress, why: Interruption) -> Outcome {
    let kind = match (progress, why) {
        (WriteProgress::Committed(receipt), _) => return Outcome::Written { receipt },
        (WriteProgress::Unknown, _) => ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt),
        (WriteProgress::NotWritten, Interruption::Cancelled) => {
            ErrorKind::Cancelled(Cancelled::NothingWritten)
        }
        (WriteProgress::NotWritten, Interruption::TimedOut { limit_ms }) => {
            ErrorKind::TimedOut(TimedOut::NothingWritten { limit_ms })
        }
        (WriteProgress::NotWritten, Interruption::ServiceLost) => {
            ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten)
        }
    };
    Outcome::Failed { error: kind.into() }
}

/// 办事类请求交出去了，服务没了：办到哪一步不知道，不能说什么都没有改动。
pub fn interrupted_act(op: &ActOp) -> ServiceError {
    let kind = match op {
        ActOp::CredentialWrite(_) | ActOp::CredentialReplace(_) | ActOp::CredentialDelete(_) => {
            ErrorKind::CredentialFailed(CredentialFailed::Unconfirmed)
        }
        ActOp::LegacyImport(_) => ErrorKind::OutcomeUnknown(OutcomeUnknown::ImportUnfinished),
        ActOp::CreateBook(_)
        | ActOp::ImportOpen(_)
        | ActOp::ImportAdjust(_)
        | ActOp::ImportConfirm(_)
        | ActOp::ImportClose(_)
        | ActOp::ExportPreview(_)
        | ActOp::ExportWord(_)
        | ActOp::BackupWrite(_)
        | ActOp::BackupVerify(_)
        | ActOp::BackupOpen(_)
        | ActOp::BackupRestore(_)
        | ActOp::BackupClose(_)
        | ActOp::MergeOpen(_)
        | ActOp::MergeApply(_)
        | ActOp::LegacyPreview(_)
        | ActOp::ExportDocument(_)
        | ActOp::TestConnection(_)
        | ActOp::PrepareDelivery(_)
        | ActOp::ExportDelivery(_)
        | ActOp::ExportFindings(_)
        | ActOp::ExportMaintenance(_)
        | ActOp::OpenNorm(_)
        | ActOp::OpenWordFile(_)
        | ActOp::AddMaterial(_)
        | ActOp::PlaceMaterial(_)
        | ActOp::AddExample(_)
        | ActOp::OpenSkill(_)
        | ActOp::ExportSkill(_)
        | ActOp::CorrectArchive(_)
        | ActOp::CaptureSkill(_)
        | ActOp::OpenReturned(_)
        | ActOp::AdjustReturned(_)
        | ActOp::ConfirmReturned(_)
        | ActOp::CloseReturned(_)
        | ActOp::DetectClients
        | ActOp::SignInClient(_)
        | ActOp::CheckClient(_)
        | ActOp::InstallClient(_)
        | ActOp::TestSearch(_)
        | ActOp::RefreshQuota(_)
        | ActOp::RefreshModels(_)
        | ActOp::ExportArchive(_)
        | ActOp::WriteDiagnostics(_) => ErrorKind::OutcomeUnknown(OutcomeUnknown::Unanswered),
    };
    kind.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::WriteId;

    const ALL: [Interruption; 3] = [
        Interruption::Cancelled,
        Interruption::TimedOut { limit_ms: 5000 },
        Interruption::ServiceLost,
    ];

    #[test]
    fn a_committed_write_is_never_reported_as_unwritten() {
        let receipt = WriteReceipt {
            write_id: WriteId::random(),
            changed: vec![],
        };
        for why in ALL {
            let outcome = interrupted_write(WriteProgress::Committed(receipt.clone()), why);
            assert_eq!(
                outcome,
                Outcome::Written {
                    receipt: receipt.clone()
                }
            );
        }
    }

    #[test]
    fn an_uncertain_write_says_so() {
        for why in ALL {
            let Outcome::Failed { error } = interrupted_write(WriteProgress::Unknown, why) else {
                panic!("说不准的写入不能报成功");
            };
            assert_eq!(
                error.kind,
                ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt)
            );
        }
    }
}
