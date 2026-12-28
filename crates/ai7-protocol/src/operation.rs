//! 长操作：编号、进度、取消、唯一的终态。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::ServiceError,
    ids::{BookId, OperationId},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Operation {
    id: OperationId,
    kind: OperationKind,
    progress: Progress,
    status: OperationStatus,
}

/// 是哪一种操作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "name")]
pub enum OperationKind {
    /// 把旧格式的数据换成新格式，做完才能用。`book` 空的是本社共用的那一份。不能取消。
    #[serde(rename = "store.upgrade")]
    UpgradeStore { book: Option<BookId> },
    /// 上次没有正常关闭，在后台看看数据有没有损坏。不耽误使用，可以取消。
    #[serde(rename = "store.check")]
    CheckStore { book: Option<BookId> },
    /// 写备份包。可以取消，什么也不留下。
    #[serde(rename = "backup.write")]
    BackupWrite,
    /// 核对备份包。可以取消。
    #[serde(rename = "backup.verify")]
    BackupVerify,
    /// 导入旧库以前的预览。可以取消，什么也不留下。总数不知道。
    #[serde(rename = "legacy.preview")]
    LegacyPreview,
    /// 导入旧库。可以叫停，再开始接着做。进度只增不减，总数不知道。
    #[serde(rename = "legacy.import")]
    LegacyImport,
    /// 读一个 Word 文件，做出导入的预览。可以取消，什么也不留下。
    #[serde(rename = "import.open")]
    ImportOpen,
    /// 把确认过的导入写进书库。写成以前可以取消，什么也不留下。
    #[serde(rename = "import.confirm")]
    ImportConfirm,
    /// 导出以前照样做一遍，看会带多少、哪些带不出去。可以取消，不写文件。
    #[serde(rename = "export.preview")]
    ExportPreview,
    /// 导出 Word。可以取消，不留下写了一半的文件。
    #[serde(rename = "export.word")]
    ExportWord,
    /// 打开备份包，和现在的库比一比。可以取消。
    #[serde(rename = "backup.open")]
    BackupOpen,
    /// 从备份恢复。换上去以前可以取消，现在的库不变。
    #[serde(rename = "backup.restore")]
    BackupRestore,
    /// 比出合并会改什么。可以取消。
    #[serde(rename = "merge.open")]
    MergeOpen,
    /// 合并。换上去以前可以取消，现在的库不变。
    #[serde(rename = "merge.apply")]
    MergeApply,
    /// 重查一遍、冻结交付包的一版。可以取消，什么也不留下。
    #[serde(rename = "delivery.prepare")]
    DeliveryPrepare,
    /// 把冻结的一版交付包导出成文件。可以取消，不留下半个包。
    #[serde(rename = "delivery.export")]
    DeliveryExport,
    /// 按一种看法导出 Word。可以取消，不留下写了一半的文件。
    #[serde(rename = "findings.export")]
    FindingsExport,
    /// 读一份规范文件，切成条款。可以取消，什么也不留下。
    #[serde(rename = "norms.open")]
    NormsOpen,
    /// 读一份字表文件，出草稿。可以取消，什么也不留下。
    #[serde(rename = "words.open")]
    WordsOpen,
    /// 收一份资料，提取文字、建索引。可以取消，什么也不留下。
    #[serde(rename = "materials.add")]
    MaterialsAdd,
    /// 从外面收一份技能，成为草稿。可以取消，什么也不留下。
    #[serde(rename = "skills.open")]
    SkillsOpen,
    /// 读一份返稿，和现在的一稿比。可以取消，什么也不留下。
    #[serde(rename = "returned.open")]
    ReturnedOpen,
    /// 把返稿收成新的一稿。写成以前可以取消，什么也不留下。
    #[serde(rename = "returned.confirm")]
    ReturnedConfirm,
    /// 打开官方客户端登录，等编辑在浏览器里登完。可以取消。
    #[serde(rename = "clients.sign_in")]
    ClientsSignIn,
    /// 不带稿件试一次官方客户端。可以取消。
    #[serde(rename = "clients.check")]
    ClientsCheck,
    /// 照看过的计划装或者升级官方客户端。可以取消，装到一半的由它自己的安装程序收拾。
    #[serde(rename = "clients.install")]
    ClientsInstall,
    /// 导出档案。可以取消，不留下写了一半的文件。
    #[serde(rename = "inspect.export_archive")]
    InspectExportArchive,
}

impl OperationKind {
    /// 协议里的名字，和上面写的一样。
    pub fn name(&self) -> &'static str {
        match self {
            Self::UpgradeStore { .. } => "store.upgrade",
            Self::CheckStore { .. } => "store.check",
            Self::BackupWrite => "backup.write",
            Self::BackupVerify => "backup.verify",
            Self::LegacyPreview => "legacy.preview",
            Self::LegacyImport => "legacy.import",
            Self::ImportOpen => "import.open",
            Self::ImportConfirm => "import.confirm",
            Self::ExportPreview => "export.preview",
            Self::ExportWord => "export.word",
            Self::BackupOpen => "backup.open",
            Self::BackupRestore => "backup.restore",
            Self::MergeOpen => "merge.open",
            Self::MergeApply => "merge.apply",
            Self::DeliveryPrepare => "delivery.prepare",
            Self::DeliveryExport => "delivery.export",
            Self::FindingsExport => "findings.export",
            Self::NormsOpen => "norms.open",
            Self::WordsOpen => "words.open",
            Self::MaterialsAdd => "materials.add",
            Self::SkillsOpen => "skills.open",
            Self::ReturnedOpen => "returned.open",
            Self::ReturnedConfirm => "returned.confirm",
            Self::ClientsSignIn => "clients.sign_in",
            Self::ClientsCheck => "clients.check",
            Self::ClientsInstall => "clients.install",
            Self::InspectExportArchive => "inspect.export_archive",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Progress {
    pub done: u32,
    /// 总数还不知道时为空。
    pub total: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum OperationStatus {
    Running,
    /// 已要求取消，还没停下。
    Cancelling,
    Ended {
        end: OperationEnd,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum OperationEnd {
    /// 做完了。要求取消时已经做完的，也是这个结果。
    Succeeded,
    Cancelled,
    Failed {
        error: ServiceError,
    },
}

/// 操作已经结束，不能再改。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AlreadyEnded;

impl Operation {
    pub fn start(id: OperationId, kind: OperationKind, total: Option<u32>) -> Self {
        Self {
            id,
            kind,
            progress: Progress { done: 0, total },
            status: OperationStatus::Running,
        }
    }

    pub fn id(&self) -> OperationId {
        self.id
    }

    pub fn kind(&self) -> OperationKind {
        self.kind
    }

    pub fn progress(&self) -> Progress {
        self.progress
    }

    pub fn status(&self) -> &OperationStatus {
        &self.status
    }

    pub fn set_progress(&mut self, progress: Progress) -> Result<(), AlreadyEnded> {
        self.check_not_ended()?;
        self.progress = progress;
        Ok(())
    }

    pub fn request_cancel(&mut self) -> Result<(), AlreadyEnded> {
        self.check_not_ended()?;
        self.status = OperationStatus::Cancelling;
        Ok(())
    }

    /// 写下终态。只有第一次算数。
    pub fn end(&mut self, end: OperationEnd) -> Result<(), AlreadyEnded> {
        self.check_not_ended()?;
        self.status = OperationStatus::Ended { end };
        Ok(())
    }

    fn check_not_ended(&self) -> Result<(), AlreadyEnded> {
        match self.status {
            OperationStatus::Ended { .. } => Err(AlreadyEnded),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_end_counts() {
        let kind = OperationKind::UpgradeStore { book: None };
        let mut operation = Operation::start(OperationId::random(), kind, Some(3));
        operation.request_cancel().unwrap();
        // 取消来晚了，活已经干完：结果是做完，不是取消。
        operation.end(OperationEnd::Succeeded).unwrap();

        let ended = operation.clone();
        assert_eq!(operation.end(OperationEnd::Cancelled), Err(AlreadyEnded));
        assert_eq!(operation.request_cancel(), Err(AlreadyEnded));
        let late = Progress {
            done: 1,
            total: Some(3),
        };
        assert_eq!(operation.set_progress(late), Err(AlreadyEnded));
        assert_eq!(operation, ended);
    }
}
