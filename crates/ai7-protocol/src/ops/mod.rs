//! 按功能域列出的操作。一个域一个文件，读和写分开登记。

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
}

impl ReadOp {
    /// 协议里的名字，和上面写的一样。
    pub fn name(&self) -> &'static str {
        match self {
            Self::SystemStatus => "system.status",
            Self::ManuscriptList => "manuscript.list",
            Self::Paragraphs(_) => "manuscript.paragraphs",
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
