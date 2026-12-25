//! 按功能域列出的操作。一个域一个文件，读和写分开登记。

pub mod backup;
pub mod credential;
pub mod legacy;
pub mod manuscript;
pub mod system;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 读操作。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "name", content = "params", deny_unknown_fields)]
pub enum ReadOp {
    #[serde(rename = "system.status")]
    SystemStatus,
    /// 版本号随稿件增减而变。
    #[serde(rename = "manuscript.list")]
    ManuscriptList,
    #[serde(rename = "manuscript.paragraphs")]
    Paragraphs(manuscript::ReadParagraphs),
    /// 这个账号的密钥填了没有。版本号恒为 0，每次都回现查的结果；不要放在周期性的路径上。
    #[serde(rename = "credential.status")]
    CredentialStatus(credential::CredentialAccount),
    /// 找旧版的库，连同上次有没有没导完的。版本号恒为 0。
    #[serde(rename = "legacy.find")]
    LegacyFind(legacy::FindLegacy),
}

impl ReadOp {
    /// 协议里的名字，和上面写的一样。
    pub fn name(&self) -> &'static str {
        match self {
            Self::SystemStatus => "system.status",
            Self::ManuscriptList => "manuscript.list",
            Self::Paragraphs(_) => "manuscript.paragraphs",
            Self::CredentialStatus(_) => "credential.status",
            Self::LegacyFind(_) => "legacy.find",
        }
    }
}

/// 读操作的结果，名字与操作相同。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "name", content = "value")]
pub enum ReadData {
    #[serde(rename = "system.status")]
    SystemStatus(system::SystemStatus),
    #[serde(rename = "manuscript.list")]
    ManuscriptList(Vec<manuscript::ManuscriptSummary>),
    #[serde(rename = "manuscript.paragraphs")]
    Paragraphs(manuscript::ParagraphPage),
    #[serde(rename = "credential.status")]
    CredentialStatus(credential::CredentialStatus),
    #[serde(rename = "legacy.find")]
    LegacyFind(legacy::LegacyFound),
}

/// 写操作。结果都是 `WriteReceipt`；新对象的标识由发起方生成，放在参数里。
///
/// 同一个写入标识再来时，比参数写成 JSON 后的摘要：相同就返回原回执，不同就报 `WRITE_ID_REUSED`。
/// 所以参数里不放顺序不定的集合。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "name", content = "params", deny_unknown_fields)]
pub enum WriteOp {
    #[serde(rename = "manuscript.commit_edit")]
    CommitEdit(manuscript::CommitEdit),
}

impl WriteOp {
    /// 协议里的名字，和上面写的一样。
    pub fn name(&self) -> &'static str {
        match self {
            Self::CommitEdit(_) => "manuscript.commit_edit",
        }
    }
}

/// 办事：动的是书库里的稿件以外的东西（系统保险箱、磁盘上的备份包、导入旧库）。
///
/// 和写操作不同：没有写号，不按时限停，服务和前端都不自动重发。长的会用“操作”报进度，
/// 做完才回话。没等到回话时，先查现在的状态，再决定要不要重来。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "name", content = "params", deny_unknown_fields)]
pub enum ActOp {
    /// 写入一把新密钥。已经是同一把就算成功，是另一把则不动它。
    #[serde(rename = "credential.write")]
    CredentialWrite(credential::SetCredential),
    /// 换掉已有的密钥。
    #[serde(rename = "credential.replace")]
    CredentialReplace(credential::SetCredential),
    /// 删掉密钥，本来就没有也算成功。
    #[serde(rename = "credential.delete")]
    CredentialDelete(credential::CredentialAccount),
    #[serde(rename = "backup.write")]
    BackupWrite(backup::WriteBackup),
    /// 整个核一遍一个备份包。
    #[serde(rename = "backup.verify")]
    BackupVerify(backup::VerifyBackup),
    /// 导入以前看一眼，只读。
    #[serde(rename = "legacy.preview")]
    LegacyPreview(legacy::LegacyFolder),
    /// 导入。停下或者断了以后再叫一次，接着做。
    #[serde(rename = "legacy.import")]
    LegacyImport(legacy::LegacyFolder),
}

impl ActOp {
    /// 协议里的名字，和上面写的一样。
    pub fn name(&self) -> &'static str {
        match self {
            Self::CredentialWrite(_) => "credential.write",
            Self::CredentialReplace(_) => "credential.replace",
            Self::CredentialDelete(_) => "credential.delete",
            Self::BackupWrite(_) => "backup.write",
            Self::BackupVerify(_) => "backup.verify",
            Self::LegacyPreview(_) => "legacy.preview",
            Self::LegacyImport(_) => "legacy.import",
        }
    }
}

/// 办事的结果，名字与操作相同。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "name", content = "value")]
pub enum ActData {
    #[serde(rename = "credential.write")]
    CredentialWrite,
    #[serde(rename = "credential.replace")]
    CredentialReplace,
    #[serde(rename = "credential.delete")]
    CredentialDelete,
    #[serde(rename = "backup.write")]
    BackupWrite(backup::BackupResult),
    #[serde(rename = "backup.verify")]
    BackupVerify(backup::CheckedBackup),
    #[serde(rename = "legacy.preview")]
    LegacyPreview(legacy::LegacyPreview),
    #[serde(rename = "legacy.import")]
    LegacyImport(legacy::LegacyReport),
}
