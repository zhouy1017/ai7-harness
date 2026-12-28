//! 发稿版本、图书交付包和出版以后的维护记录。
//!
//! 设发稿版本、准备交付包都只在本机记下来，不发送、不发布，也不记交给了谁。
//! 应答里的版本号是“稿次与版本”和“正文与结构”两个分区的版本之和：发稿以后稿件改没改过，跟着稿件变。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    documents::{DocumentStanding, ExportFormat},
    findings::FindingView,
};
use crate::{
    fixed::named,
    ids::{
        DeliveryId, DocumentId, ExportId, FileToken, FinalId, MaintenanceId, ManuscriptId, MarkId,
        VersionId,
    },
    message::DataVersion,
    page::Cursor,
    work::{standard::Quoted, terms::DocumentKind},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadFinals {
    pub manuscript: ManuscriptId,
}

/// 各次发稿，新的在前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Finals {
    pub finals: Vec<FinalVersion>,
    /// 最近一次发稿以后，稿件又改过。还没有发过稿的是假的。
    pub changed_since: bool,
    /// 设的时候先替编辑填好的两句，可以改。
    pub scope: String,
    pub basis: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FinalVersion {
    pub id: FinalId,
    /// 锁定的是稿件的哪一版。
    pub version: VersionId,
    pub version_name: String,
    /// 第几稿。
    pub round_number: u32,
    /// 发稿范围，如“全书”。以前设的没有写。
    pub scope: Option<String>,
    /// 依据，如“三审三校完成”。
    pub basis: Option<String>,
    pub at: i64,
}

/// 把稿件的一个已保存版本设为发稿版本。旧的留在历史里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SetFinal {
    pub manuscript: ManuscriptId,
    /// 改之前看到的“稿次与版本”分区版本。
    pub base: DataVersion,
    pub final_version: FinalId,
    pub version: VersionId,
    pub scope: String,
    pub basis: String,
}

named! {
    /// 交付包里的一项是什么。
    DeliveryPart {
        /// 发稿版本的稿件。
        Manuscript,
        /// 审稿报告。
        Report,
        /// 别的文档。
        Document,
    }
}

named! {
    /// 为什么没有放进包里。
    LeftOutReason {
        /// 还没有写。
        Missing,
        /// 还没有写完。
        Unfinished,
        /// 这本书没有审过。
        NotReviewed,
        /// 审阅有整段没做。
        ReviewUnfinished,
        /// 会泄底。
        Spoiler,
        /// 编辑没有勾。
        NotChosen,
    }
}

named! {
    /// 准备的时候重查哪一样。
    RecheckItem {
        /// 引文逐字对原文。
        Quotes,
        /// 人名、数字、日期。
        Facts,
        /// 泄底和对内的话。
        Spoilers,
        /// 文档和稿件核对过没有。这一样只提示，不在准备时重做。
        Manuscript,
    }
}

named! {
    /// 查得怎样。
    RecheckState {
        Passed,
        /// 有对不上的。
        Failed,
        /// 核过，后来又改了。
        ChangedSince,
        NotDone,
    }
}

named! {
    /// 这本书审过没有，写进清单。
    Reviewed {
        /// 未做审阅。
        Never,
        /// 审了一部分。
        Partly,
        Done,
    }
}

/// 包里的一项是哪一份、哪一版。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum DeliveryRef {
    /// 发稿版本的稿件。
    Manuscript {},
    Document {
        document: DocumentId,
        version: u32,
    },
}

/// 准备以前看一眼：能放哪些、放不进的为什么。只看不写。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PreviewDelivery {
    pub manuscript: ManuscriptId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DeliveryPreview {
    /// 空的是还没有设发稿版本，不能准备。
    pub final_version: Option<FinalVersion>,
    pub reviewed: Reviewed,
    pub items: Vec<DeliveryCandidate>,
    pub left_out: Vec<LeftOut>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DeliveryCandidate {
    pub item: DeliveryRef,
    pub part: DeliveryPart,
    pub title: String,
    /// 写成以后稿件改过没有。稿件自己的没有。
    pub standing: Option<DocumentStanding>,
    pub checks: Vec<ItemCheck>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ItemCheck {
    pub item: RecheckItem,
    pub state: RecheckState,
    /// 几处对不上。
    pub places: u32,
}

/// 不包含的一项。只写明，不挡着准备。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LeftOut {
    pub part: DeliveryPart,
    /// 哪一种文档。稿件的没有。
    pub kind: Option<DocumentKind>,
    pub document: Option<DocumentId>,
    pub title: Option<String>,
    pub why: LeftOutReason,
}

/// 重查一遍，冻结成包的一版。会泄底的不能放进去，报 `DELIVERY_REFUSED`，什么也不留下。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PrepareDelivery {
    /// 发起方定的号。同一个号再来一次，只有一版。
    pub delivery: DeliveryId,
    pub manuscript: ManuscriptId,
    pub final_version: FinalId,
    /// 编辑勾的。看过以后又变了的，报 `changed`。
    pub items: Vec<DeliveryRef>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadDeliveries {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

/// 冻结了的一版。以后再改稿、改文档，它都不变。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DeliveryPackage {
    pub id: DeliveryId,
    /// 第几版。
    pub number: u32,
    pub final_version: FinalId,
    pub reviewed: Reviewed,
    pub items: u32,
    pub left_out: u32,
    pub note: Option<String>,
    /// 里面有的后来又改过，要新的得再准备一次。
    pub outdated: bool,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadDelivery {
    pub manuscript: ManuscriptId,
    pub delivery: DeliveryId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DeliveryDetail {
    pub package: DeliveryPackage,
    pub items: Vec<DeliveredItem>,
    pub left_out: Vec<LeftOut>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DeliveredItem {
    pub item: DeliveryRef,
    pub part: DeliveryPart,
    pub title: String,
    /// 导出以后叫什么文件。
    pub file_name: String,
    pub checks: Vec<ItemCheck>,
}

named! {
    /// 交付包导出成什么。
    PackageFormat {
        /// 文件夹。
        Folder,
        /// 压缩包。
        Zip,
    }
}

/// 照冻结的清单导出，附一份清单文件。没有导出成的不留半个包。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportDelivery {
    pub export: ExportId,
    pub manuscript: ManuscriptId,
    pub delivery: DeliveryId,
    pub format: PackageFormat,
    /// 选的文件夹，或者压缩包存成哪个文件。
    pub to: FileToken,
    /// 编辑所在的地方比世界时早几秒，国内是 28800。
    pub utc_offset: i32,
}

/// 按批注总览的一种看法导出 Word，只带这一类的修改建议和批注。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportFindings {
    pub export: ExportId,
    pub manuscript: ManuscriptId,
    /// “要和作者谈的”另写成提纲，不从这里导。
    pub view: FindingView,
    pub to: FileToken,
    pub utc_offset: i32,
}

/// 导出了几条。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ExportedFindings {
    pub written: u32,
    /// 位置待确认、带不出去的。
    pub left_out: u32,
}

named! {
    /// 出版以后的维护记录是哪一种。
    MaintenanceKind {
        /// 更正。
        Correction,
        /// 勘误。
        Erratum,
        /// 替代。
        Replacement,
        /// 撤回。
        Withdrawal,
        /// 再版。
        Reprint,
        /// 归档。
        Archive,
    }
}

named! {
    /// 一条记录还算不算数。
    RecordState {
        Active,
        /// 编辑作废了，还看得到。
        Voided,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMaintenance {
    pub manuscript: ManuscriptId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MaintenanceRecord {
    pub entry: MaintenanceEntry,
    /// 勘误关联的位置，现在的。位置待确认的、没有关联的都是空的。
    pub seen: Option<Quoted>,
    pub at: i64,
}

/// 编辑登记的内容。不改动任何发稿版本和交付包。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaintenanceEntry {
    pub id: MaintenanceId,
    pub kind: MaintenanceKind,
    pub state: RecordState,
    pub reason: String,
    /// 编辑填的日期，如“2026-12-28”。
    pub on: String,
    /// 涉及哪一次发稿。
    pub from_final: Option<FinalId>,
    /// 再版、替代以后是哪一次。
    pub to_final: Option<FinalId>,
    /// 勘误关联到稿件里的哪一处，是一条批注，位置跟着它走。
    pub mark: Option<MarkId>,
    pub was: Option<String>,
    pub becomes: Option<String>,
}

/// 登记一条，或者改一条：没有见过的号就加上，见过的另记一笔，以前写的还查得到。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SaveMaintenance {
    pub manuscript: ManuscriptId,
    pub base: DataVersion,
    pub entry: MaintenanceEntry,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExportMaintenance {
    pub export: ExportId,
    pub manuscript: ManuscriptId,
    pub format: ExportFormat,
    pub to: FileToken,
    pub utc_offset: i32,
}
