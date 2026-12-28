//! 审阅方案的保存、删除，和方案里出了什么问题。

use ai7_protocol::{
    error::ServiceError,
    ops::review::{
        ArchiveCorrection, CorrectArchive, CorrectionReceipt, ReadArchiveCorrections,
        ReadSchemeIssues, RemoveScheme, SaveScheme, SchemeIssues, UndoCorrection,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    books::Books,
    reads::{Found, InBook, Reading},
};

pub(crate) fn scheme_issues(_: &Reading, _: &ReadSchemeIssues) -> Found<SchemeIssues> {
    stub()
}

pub(crate) fn save_scheme(_: &mut Write<'_>, _: &SaveScheme) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn remove_scheme(_: &mut Write<'_>, _: &RemoveScheme) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn corrections(
    _: &InBook,
    _: &ReadArchiveCorrections,
) -> Found<Page<ArchiveCorrection>> {
    stub()
}

pub(crate) fn correct(_: &Books, _: &CorrectArchive) -> Result<CorrectionReceipt, ServiceError> {
    stub()
}

pub(crate) fn undo_correction(_: &mut Write<'_>, _: &UndoCorrection) -> Result<(), ServiceError> {
    stub()
}
