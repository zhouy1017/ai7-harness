//! 资料库：收资料、看全文和译文、在本机找、管来源；写文章参考的范例。归“资料”分区。
//!
//! 原件、全文和索引只在本机。发给模型的只有取回的片段；译成中文要整份发，那是一个任务，
//! 见 [`TaskRequest::Translate`](super::tasks::TaskRequest::Translate)，开始以前写明发什么、发给谁。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{documents::DocumentBody, layers::LayerOf, norms::NotRead};
use crate::{
    fixed::named,
    ids::{BookId, DocumentId, ExampleId, FileToken, ManuscriptId, MaterialId},
    message::DataVersion,
    page::Cursor,
    work::terms::DocumentKind,
};

named! {
    /// 资料是从什么来的。
    MaterialKind {
        Word,
        Pdf,
        Epub,
        /// 纯文本。
        Text,
        /// 存下来的网页。
        Web,
        /// 编辑粘贴的。
        Pasted,
    }
}

named! {
    /// 现在给不给任务用。
    MaterialUse {
        /// 用。
        InUse,
        /// 暂不使用。
        NotNow,
        /// 还没有定归哪一层，也不给用。
        Undecided,
    }
}

/// 来源和许可，编辑填的。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct MaterialSource {
    pub author: Option<String>,
    pub publisher: Option<String>,
    /// 从哪里来的，如网址、书名。
    pub from: Option<String>,
    /// 许可或者怎么得来的。
    pub license: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Material {
    pub id: MaterialId,
    /// 空的是还没有定。
    pub of: Option<LayerOf>,
    pub title: String,
    pub kind: MaterialKind,
    pub usage: MaterialUse,
    /// 书系、本书一层的，别的书能不能用。默认不能。
    pub cross_book: bool,
    pub source: MaterialSource,
    /// 什么文字写的，如“英文”。认不出是空的。
    pub language: Option<String>,
    pub characters: u32,
    pub chunks: u32,
    /// 译好了几段。中文的资料是 0。
    pub translated: u32,
    pub not_read: Vec<NotRead>,
    /// 仅供本机查阅，不进正文、索引、译文或外发材料。
    pub stripped: Vec<StrippedPage>,
    /// 来自文字识别，可能有错。页码从 1 起。
    pub ocr_pages: Vec<u32>,
    pub added_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct StrippedPage {
    pub page: u32,
    pub header: Option<String>,
    pub footer: Option<String>,
    /// 只交代藏字的数量、位置等，不把藏字当正文交出。
    pub hidden: Option<String>,
}

/// 取一页资料，新的在前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMaterials {
    /// 空的是本社库里的全部：本社的、各书系的、还没有定的。
    pub of: Option<LayerOf>,
    pub search: Option<String>,
    pub after: Option<Cursor>,
}

/// 收一份资料，提取文字、切段、建索引。只在本机读。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AddMaterial {
    pub material: MaterialId,
    /// 空的是还没有定归哪一层，先收下，不给任务用。
    pub of: Option<LayerOf>,
    pub title: String,
    pub source: MaterialSource,
    pub from: MaterialFrom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum MaterialFrom {
    File { file: FileToken },
    Pasted { text: String },
}

/// 一份资料的全文，按先后，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMaterialText {
    /// 空的在本社库里找。
    pub of: Option<LayerOf>,
    pub material: MaterialId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MaterialChunk {
    /// 第几段，从 0 数。
    pub place: u32,
    pub heading: Option<String>,
    /// 在原件的哪里，如“第 12 页”。
    pub located: Option<String>,
    /// 本段涉及的识别页，引用时提醒对照原图。
    pub ocr_pages: Vec<u32>,
    pub text: String,
    pub translation: Option<Translation>,
}

/// 机器译文。引文仍以原文为准。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Translation {
    pub text: String,
    /// 哪里可能译得不对，要对着原文看。
    pub doubts: Vec<TranslationDoubt>,
    pub model: String,
}

named! {
    /// 译文哪里可疑。
    TranslationDoubt {
        /// 漏了一截。
        Missing,
        /// 数字对不上。
        Number,
        /// 专名对不上。
        Name,
    }
}

/// 在本机找。每个词当一串字找，跨标点的不算。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct FindMaterials {
    /// 给了就找这本书看得到的三层；不给只找本社库里的。
    pub manuscript: Option<ManuscriptId>,
    pub words: Vec<String>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MaterialHit {
    pub material: MaterialId,
    pub of: LayerOf,
    pub title: String,
    pub place: u32,
    pub located: Option<String>,
    /// 本段涉及的识别页，引用时提醒对照原图。
    pub ocr_pages: Vec<u32>,
    /// 命中的那一段原文。
    pub text: String,
    /// 是在译文里找到的。
    pub in_translation: bool,
}

/// 哪里引用了这份资料。删以前给编辑看。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadMaterialUses {
    pub of: Option<LayerOf>,
    pub material: MaterialId,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct MaterialCited {
    pub book: BookId,
    pub book_title: String,
    /// 哪一份文档引了它。核查和提问引的没有。
    pub document: Option<DocumentId>,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeMaterial {
    pub of: Option<LayerOf>,
    pub base: DataVersion,
    pub material: MaterialId,
    pub change: MaterialChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum MaterialChange {
    Describe {
        title: String,
        source: MaterialSource,
    },
    /// 用，还是暂不使用。
    Use { on: bool },
    /// 别的书能不能用。
    CrossBook { on: bool },
    /// 删除。引用过它的地方写着来源已经不在。
    Remove {},
}

/// 定归哪一层，或者换一层。可能要从一个库搬到另一个库，所以是办事，不是一次写入。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PlaceMaterial {
    pub material: MaterialId,
    pub from: Option<LayerOf>,
    pub to: LayerOf,
}

/// 范例，写同类文章时参考结构和口吻。同书系的排在前面。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadExamples {
    pub kind: Option<DocumentKind>,
    /// 给哪本书挑。空的只按新旧。
    pub book: Option<BookId>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Example {
    pub id: ExampleId,
    pub about: ExampleAbout,
    /// 从 AI7 里哪本书来的。编辑自己收的没有。
    pub book: Option<BookId>,
    pub same_series: bool,
    /// 假的是不再使用。
    pub usable: bool,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ExampleAbout {
    pub kind: DocumentKind,
    pub title: String,
    pub book_title: String,
    pub author: Option<String>,
    pub editor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadExample {
    pub example: ExampleId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ExampleDetail {
    pub example: Example,
    pub body: DocumentBody,
}

/// 从文件收一篇以前写的文章作范例。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AddExample {
    pub example: ExampleId,
    pub about: ExampleAbout,
    pub file: FileToken,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeExample {
    pub base: DataVersion,
    pub example: ExampleId,
    pub change: ExampleChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ExampleChange {
    Describe {
        about: ExampleAbout,
    },
    /// 不再使用，不删，也不影响写好的文章。
    Use {
        on: bool,
    },
}
