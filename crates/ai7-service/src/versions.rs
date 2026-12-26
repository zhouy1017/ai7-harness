//! 稿次与版本：列出、比较、存版、恢复和返回、删稿次。

use ai7_protocol::{
    error::ServiceError,
    ops::{
        manuscript::Paragraph,
        versions::{
            ChapterDifference, CompareChapter, CompareVersions, ParagraphDifference,
            ReadRestorePreview, ReadRestores, ReadReturnPreview, ReadRoundRemoval, ReadRounds,
            ReadVersionText, ReadVersions, RemoveRound, RestorePreview, RestoreVersion, Restored,
            ReturnFromRestore, ReturnPreview, Round, RoundRemoval, SaveVersion, Version,
        },
    },
    page::Page,
};
use ai7_store::queue::Write;

use crate::{
    act::not_implemented,
    reads::{Found, InBook},
};

pub(crate) fn list(_book: &InBook, _asked: &ReadVersions) -> Found<Page<Version>> {
    Err(not_implemented())
}

pub(crate) fn rounds(_book: &InBook, _asked: &ReadRounds) -> Found<Page<Round>> {
    Err(not_implemented())
}

pub(crate) fn text(_book: &InBook, _asked: &ReadVersionText) -> Found<Page<Paragraph>> {
    Err(not_implemented())
}

pub(crate) fn compare(_book: &InBook, _asked: &CompareVersions) -> Found<Page<ChapterDifference>> {
    Err(not_implemented())
}

pub(crate) fn compare_chapter(
    _book: &InBook,
    _asked: &CompareChapter,
) -> Found<Page<ParagraphDifference>> {
    Err(not_implemented())
}

pub(crate) fn restores(_book: &InBook, _asked: &ReadRestores) -> Found<Vec<Restored>> {
    Err(not_implemented())
}

pub(crate) fn restore_preview(
    _book: &InBook,
    _asked: &ReadRestorePreview,
) -> Found<RestorePreview> {
    Err(not_implemented())
}

pub(crate) fn return_preview(_book: &InBook, _asked: &ReadReturnPreview) -> Found<ReturnPreview> {
    Err(not_implemented())
}

pub(crate) fn round_removal(_book: &InBook, _asked: &ReadRoundRemoval) -> Found<RoundRemoval> {
    Err(not_implemented())
}

pub(crate) fn save(_write: &mut Write<'_>, _asked: &SaveVersion) -> Result<(), ServiceError> {
    Err(not_implemented())
}

pub(crate) fn restore(_write: &mut Write<'_>, _asked: &RestoreVersion) -> Result<(), ServiceError> {
    Err(not_implemented())
}

pub(crate) fn return_back(
    _write: &mut Write<'_>,
    _asked: &ReturnFromRestore,
) -> Result<(), ServiceError> {
    Err(not_implemented())
}

pub(crate) fn remove_round(
    _write: &mut Write<'_>,
    _asked: &RemoveRound,
) -> Result<(), ServiceError> {
    Err(not_implemented())
}
