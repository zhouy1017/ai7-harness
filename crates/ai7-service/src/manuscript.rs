//! 稿件：读段落、改稿、撤销、查找替换、目录、改动记录、看图。

use std::{fs, io};

use ai7_manuscript::{
    books,
    edit::{self, Edited},
    versions::rounds,
};
use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    message::DataVersion,
    ops::manuscript::{
        CommitEdit, EditHistory, FindInManuscript, FoundInManuscript, NotShownWhy, OriginalImage,
        OutlineItem, ParagraphPage, ReadEditHistory, ReadImage, ReadOutline, ReadParagraphs,
        ReadTextChanges, ReplaceAll, TextChanges, UndoEdit,
    },
    page::Page,
};
use ai7_store::queue::Write;

use crate::reads::{Found, InBook};

pub(crate) fn paragraphs(book: &InBook, asked: &ReadParagraphs) -> Found<ParagraphPage> {
    book.read(|store| books::paragraphs(store, asked))
}

pub(crate) fn changes(book: &InBook, asked: &ReadTextChanges) -> Found<TextChanges> {
    book.read(|store| edit::changes(store, asked))
}

pub(crate) fn outline(book: &InBook, asked: &ReadOutline) -> Found<Page<OutlineItem>> {
    book.read(|store| edit::outline(store, asked))
}

pub(crate) fn find(book: &InBook, asked: &FindInManuscript) -> Found<FoundInManuscript> {
    book.read(|store| edit::find(store, asked))
}

pub(crate) fn history(book: &InBook, asked: &ReadEditHistory) -> Found<EditHistory> {
    book.read(|store| edit::history(store, asked))
}

/// 从收下的原件里取一张图。原件不在了、打不开了，稿件照样能看能改，所以也只说这张图找不到。
pub(crate) fn image(book: &InBook, asked: &ReadImage) -> Found<OriginalImage> {
    let missing = OriginalImage::NotShown {
        why: NotShownWhy::Missing,
    };
    let found = match book.read(|store| rounds::kept(store, asked.original))? {
        None => missing,
        Some(kept) => match fs::read(book.reading.books.shelf.dir().original(&kept)) {
            Ok(package) => {
                ai7_docx::import::image(&package, asked.part, &asked.source).unwrap_or(missing)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => missing,
            // 这一次没读出来，再试一次也许就行。
            Err(_) => return Err(ErrorKind::StorageFailed(StorageFailed::Unreadable).into()),
        },
    };
    // 原件收下就不改。
    Ok((found, DataVersion(0)))
}

pub(crate) fn commit_edit(write: &mut Write<'_>, asked: &CommitEdit) -> Result<(), ServiceError> {
    let edited = edit::commit_edit(write, asked)?;
    with_marks(write, &edited)
}

/// 正文退回去，标记先跟着走，再把那一步动过的放回原样，最后一起记进日志。次序不能换，
/// 见 [`ai7_manuscript::edit`]。
pub(crate) fn undo(write: &mut Write<'_>, asked: &UndoEdit) -> Result<(), ServiceError> {
    let (edited, back) = edit::undo(write, asked, ai7_marks::snapshot)?;
    let mut moved = ai7_marks::follow(write, &edited)?;
    moved.extend(ai7_marks::put_back(write, edited.manuscript, &back)?);
    edit::log(write, &edited, &moved)
}

/// 全书替换。换以前那一版由 `edit::replace_all` 先留好，和替换在同一次写入里。
pub(crate) fn replace_all(write: &mut Write<'_>, asked: &ReplaceAll) -> Result<(), ServiceError> {
    let edited = edit::replace_all(write, asked)?;
    with_marks(write, &edited)
}

/// 改完稿件，在同一次写入里让标记跟着走，再把两样一起记进操作日志。
///
/// 凡是往前改正文的写操作，最后都走这里：正文、标记和日志要么都写下，要么都不写。
fn with_marks(write: &mut Write<'_>, edited: &Edited) -> Result<(), ServiceError> {
    let moved = ai7_marks::follow(write, edited)?;
    edit::log(write, edited, &moved)
}
