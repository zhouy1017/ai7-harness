//! 稿次与版本：列出、比较、存版、恢复和返回、删稿次。

use ai7_manuscript::versions::{self, Change};
use ai7_protocol::{
    error::ServiceError,
    message::DataVersion,
    ops::{
        manuscript::Paragraph,
        versions::{
            ChapterDifference, CompareChapter, CompareVersions, ParagraphDifference,
            ReadRestorePreview, ReadRestores, ReadReturnPreview, ReadRoundRemoval, ReadRounds,
            ReadVersionText, ReadVersions, RemoveRound, RestoreBasis, RestorePreview,
            RestoreVersion, Restored, ReturnFromRestore, ReturnPreview, Round, RoundRemoval,
            SaveVersion, Version,
        },
    },
    page::Page,
};
use ai7_store::queue::Write;

use crate::reads::{Found, InBook};

pub(crate) fn list(book: &InBook, asked: &ReadVersions) -> Found<Page<Version>> {
    book.read(|store| versions::list(store, asked))
}

pub(crate) fn rounds(book: &InBook, asked: &ReadRounds) -> Found<Page<Round>> {
    book.read(|store| versions::rounds::list(store, asked))
}

/// 版本存下就不改。
pub(crate) fn text(book: &InBook, asked: &ReadVersionText) -> Found<Page<Paragraph>> {
    let page = book.read(|store| versions::text(store, asked))?;
    Ok((page, DataVersion(0)))
}

pub(crate) fn compare(book: &InBook, asked: &CompareVersions) -> Found<Page<ChapterDifference>> {
    book.read(|store| versions::compare(store, asked))
}

pub(crate) fn compare_chapter(
    book: &InBook,
    asked: &CompareChapter,
) -> Found<Page<ParagraphDifference>> {
    book.read(|store| versions::compare_chapter(store, asked))
}

pub(crate) fn restores(book: &InBook, asked: &ReadRestores) -> Found<Vec<Restored>> {
    book.read(|store| versions::restores(store, asked))
}

pub(crate) fn restore_preview(book: &InBook, asked: &ReadRestorePreview) -> Found<RestorePreview> {
    let preview = book.read(|store| versions::restore_preview(store, asked))?;
    let seen = seen(&preview.basis);
    Ok((preview, seen))
}

pub(crate) fn return_preview(book: &InBook, asked: &ReadReturnPreview) -> Found<ReturnPreview> {
    let preview = book.read(|store| versions::return_preview(store, asked))?;
    let seen = seen(&preview.basis);
    Ok((preview, seen))
}

pub(crate) fn round_removal(book: &InBook, asked: &ReadRoundRemoval) -> Found<RoundRemoval> {
    let removal = book.read(|store| versions::round_removal(store, asked))?;
    let seen = seen(&removal.basis);
    Ok((removal, seen))
}

/// 预览看的是正文、标记、版本三个分区，哪一个变了都要重看。三个都只增不减，加起来就说得准。
fn seen(basis: &RestoreBasis) -> DataVersion {
    DataVersion(basis.text.0 + basis.marks.0 + basis.versions.0)
}

pub(crate) fn save(write: &mut Write<'_>, asked: &SaveVersion) -> Result<(), ServiceError> {
    versions::save_named(write, asked)
}

pub(crate) fn restore(write: &mut Write<'_>, asked: &RestoreVersion) -> Result<(), ServiceError> {
    let change = versions::restore(write, asked)?;
    finish(write, change)
}

pub(crate) fn return_back(
    write: &mut Write<'_>,
    asked: &ReturnFromRestore,
) -> Result<(), ServiceError> {
    let change = versions::return_back(write, asked)?;
    finish(write, change)
}

pub(crate) fn remove_round(write: &mut Write<'_>, asked: &RemoveRound) -> Result<(), ServiceError> {
    let change = versions::remove_round(write, asked)?;
    finish(write, change)
}

/// 正文已经换好，在同一次写入里把标记放好、核对一遍，最后记账。次序不能换，后面也不能再动这本书：
/// 账里记的是做完以后各分区的版本，撤销和返回都靠它认。
fn finish(write: &mut Write<'_>, change: Change) -> Result<(), ServiceError> {
    let marks = ai7_marks::put_back(write, change.manuscript(), change.marks())?;
    ai7_marks::recheck(write, change.manuscript(), change.paragraphs())?;
    versions::finish(write, change, &marks, ai7_marks::snapshot)
}
