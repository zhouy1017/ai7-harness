//! 标记：列出、计数、处置和回复。

use ai7_protocol::{
    error::ServiceError,
    ops::marks::{
        AddMarks, ChangeMarks, Mark, MarkCounts, MarkDecision, MarkReply, ReadMarkCounts,
        ReadMarkThread, ReadMarks, ReadNextMark,
    },
    page::Page,
};
use ai7_store::queue::Write;

use crate::{
    act::not_implemented,
    reads::{Found, InBook},
};

pub(crate) fn page(_book: &InBook, _asked: &ReadMarks) -> Found<Page<Mark>> {
    Err(not_implemented())
}

pub(crate) fn next(_book: &InBook, _asked: &ReadNextMark) -> Found<Option<Mark>> {
    Err(not_implemented())
}

pub(crate) fn counts(_book: &InBook, _asked: &ReadMarkCounts) -> Found<MarkCounts> {
    Err(not_implemented())
}

pub(crate) fn decisions(_book: &InBook, _asked: &ReadMarkThread) -> Found<Page<MarkDecision>> {
    Err(not_implemented())
}

pub(crate) fn replies(_book: &InBook, _asked: &ReadMarkThread) -> Found<Page<MarkReply>> {
    Err(not_implemented())
}

pub(crate) fn add(_write: &mut Write<'_>, _asked: &AddMarks) -> Result<(), ServiceError> {
    Err(not_implemented())
}

pub(crate) fn change(_write: &mut Write<'_>, _asked: &ChangeMarks) -> Result<(), ServiceError> {
    Err(not_implemented())
}
