//! 标记：列出、计数、处置和回复。
//!
//! 读出去的位置是给稿面和标记栏摆的：整段删掉的报在附近。导出和合并不走这里，见 [`ai7_marks`]。

use ai7_marks::{editor, wire};
use ai7_protocol::{
    error::ServiceError,
    ops::marks::{
        AddMarks, ChangeMarks, Mark, MarkCounts, MarkDecision, MarkReply, ReadMarkCounts,
        ReadMarkThread, ReadMarks, ReadNextMark,
    },
    page::Page,
};
use ai7_store::queue::Write;

use crate::reads::{Found, InBook};

pub(crate) fn page(book: &InBook, asked: &ReadMarks) -> Found<Page<Mark>> {
    book.read(|store| wire::page(store, asked))
}

pub(crate) fn next(book: &InBook, asked: &ReadNextMark) -> Found<Option<Mark>> {
    book.read(|store| wire::next(store, asked))
}

pub(crate) fn counts(book: &InBook, asked: &ReadMarkCounts) -> Found<MarkCounts> {
    book.read(|store| wire::counts(store, asked))
}

pub(crate) fn decisions(book: &InBook, asked: &ReadMarkThread) -> Found<Page<MarkDecision>> {
    book.read(|store| wire::decisions(store, asked))
}

pub(crate) fn replies(book: &InBook, asked: &ReadMarkThread) -> Found<Page<MarkReply>> {
    book.read(|store| wire::replies(store, asked))
}

pub(crate) fn add(write: &mut Write<'_>, asked: &AddMarks) -> Result<(), ServiceError> {
    editor::add(write, asked)
}

pub(crate) fn change(write: &mut Write<'_>, asked: &ChangeMarks) -> Result<(), ServiceError> {
    editor::change(write, asked)
}
