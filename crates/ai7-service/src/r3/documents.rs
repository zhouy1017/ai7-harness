//! 审稿报告和写出来的文章：清单、各版、手改、打分、导出。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::documents::{
        AffectedPlace, ChangeScore, DocumentDetail, DocumentSummary, DocumentVersion,
        ExportDocument, ReadAffected, ReadDocument, ReadDocumentVersions, ReadDocuments,
        RestoreDocument, SaveDocument, SaveDocumentVersion,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    books::Books,
    reads::{Found, InBook},
};

pub(crate) fn page(_: &InBook, _: &ReadDocuments) -> Found<Page<DocumentSummary>> {
    stub()
}

pub(crate) fn one(_: &InBook, _: &ReadDocument) -> Found<DocumentDetail> {
    stub()
}

pub(crate) fn versions(_: &InBook, _: &ReadDocumentVersions) -> Found<Page<DocumentVersion>> {
    stub()
}

pub(crate) fn affected(_: &InBook, _: &ReadAffected) -> Found<Page<AffectedPlace>> {
    stub()
}

pub(crate) fn save(_: &mut Write<'_>, _: &SaveDocument) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn save_version(_: &mut Write<'_>, _: &SaveDocumentVersion) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn restore(_: &mut Write<'_>, _: &RestoreDocument) -> Result<(), ServiceError> {
    stub()
}

/// 导出一版，写到编辑选的 `to`。没办成的不留半个文件。
pub(crate) fn export(_: &Books, _: &ExportDocument, _: &Path) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn score(_: &mut Write<'_>, _: &ChangeScore) -> Result<(), ServiceError> {
    stub()
}
