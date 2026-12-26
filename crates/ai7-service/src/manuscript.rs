//! 稿件：读段落、改稿、撤销、查找替换、目录、改动记录、看图。

use ai7_manuscript::{
    books,
    edit::{self, Edited},
};
use ai7_protocol::{
    error::ServiceError,
    ops::manuscript::{
        CommitEdit, EditHistory, FindInManuscript, FoundInManuscript, OriginalImage, OutlineItem,
        ParagraphPage, ReadEditHistory, ReadImage, ReadOutline, ReadParagraphs, ReadTextChanges,
        ReplaceAll, TextChanges, UndoEdit,
    },
    page::Page,
};
use ai7_store::queue::Write;

use crate::{
    act::not_implemented,
    reads::{Found, InBook},
};

pub(crate) fn paragraphs(book: &InBook, asked: &ReadParagraphs) -> Found<ParagraphPage> {
    book.read(|store| books::paragraphs(store, asked))
}

pub(crate) fn changes(_book: &InBook, _asked: &ReadTextChanges) -> Found<TextChanges> {
    Err(not_implemented())
}

pub(crate) fn outline(_book: &InBook, _asked: &ReadOutline) -> Found<Page<OutlineItem>> {
    Err(not_implemented())
}

pub(crate) fn find(_book: &InBook, _asked: &FindInManuscript) -> Found<FoundInManuscript> {
    Err(not_implemented())
}

pub(crate) fn history(_book: &InBook, _asked: &ReadEditHistory) -> Found<EditHistory> {
    Err(not_implemented())
}

pub(crate) fn image(_book: &InBook, _asked: &ReadImage) -> Found<OriginalImage> {
    Err(not_implemented())
}

pub(crate) fn commit_edit(write: &mut Write<'_>, asked: &CommitEdit) -> Result<(), ServiceError> {
    let edited = edit::commit_edit(write, asked)?;
    with_marks(write, &edited)
}

pub(crate) fn undo(_write: &mut Write<'_>, _asked: &UndoEdit) -> Result<(), ServiceError> {
    Err(not_implemented())
}

pub(crate) fn replace_all(_write: &mut Write<'_>, _asked: &ReplaceAll) -> Result<(), ServiceError> {
    Err(not_implemented())
}

/// 改完稿件，在同一次写入里让标记跟着走，再把两样一起记进操作日志。
///
/// 凡是动了正文的写操作，最后都走这里：正文、标记和日志要么都写下，要么都不写。
fn with_marks(write: &mut Write<'_>, edited: &Edited) -> Result<(), ServiceError> {
    let moved = ai7_marks::follow(write, edited)?;
    edit::log(write, edited, &moved)
}
