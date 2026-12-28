//! 返稿。还没确认的和导入共用手里的那一份：再打开一份，前一份就没有了。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::returned::{
        AdjustReturned, Agreement, CloseReturned, ConfirmReturned, OpenReturned, PremiseChanged,
        ReadAgreements, ReadPremises, ReadReturned, ReadReturnedNotes, ReadReturnedResult,
        ReturnedChapter, ReturnedNote, ReturnedPreview, ReturnedResult, ReturnedUnplaced,
        SaveAgreement, SettleNote,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    act::Job,
    import::Imports,
    reads::{Found, InBook},
};

pub(crate) fn chapters(_: &Imports, _: &ReadReturned) -> Found<Page<ReturnedChapter>> {
    stub()
}

pub(crate) fn unplaced(_: &Imports, _: &ReadReturned) -> Found<Page<ReturnedUnplaced>> {
    stub()
}

/// 还没确认的。
pub(crate) fn notes(_: &Imports, _: &ReadReturnedNotes) -> Found<Page<ReturnedNote>> {
    stub()
}

/// 收下以后的。
pub(crate) fn notes_in_round(_: &InBook, _: &ReadReturnedNotes) -> Found<Page<ReturnedNote>> {
    stub()
}

pub(crate) fn result(_: &InBook, _: &ReadReturnedResult) -> Found<ReturnedResult> {
    stub()
}

pub(crate) fn premises(_: &InBook, _: &ReadPremises) -> Found<Page<PremiseChanged>> {
    stub()
}

pub(crate) fn agreements(_: &InBook, _: &ReadAgreements) -> Found<Page<Agreement>> {
    stub()
}

pub(crate) fn settle_note(_: &mut Write<'_>, _: &SettleNote) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn save_agreement(_: &mut Write<'_>, _: &SaveAgreement) -> Result<(), ServiceError> {
    stub()
}

/// 读一份返稿，在本机和现在的一稿比，不发请求。
pub(crate) fn open(
    _: &mut Job,
    _: &Imports,
    _: &OpenReturned,
    _: &Path,
) -> Result<ReturnedPreview, ServiceError> {
    stub()
}

pub(crate) fn adjust(_: &Imports, _: &AdjustReturned) -> Result<ReturnedPreview, ServiceError> {
    stub()
}

pub(crate) fn confirm(
    _: &mut Job,
    _: &Imports,
    _: &ConfirmReturned,
) -> Result<ReturnedResult, ServiceError> {
    stub()
}

pub(crate) fn close(_: &Imports, _: &CloseReturned) -> Result<(), ServiceError> {
    stub()
}
