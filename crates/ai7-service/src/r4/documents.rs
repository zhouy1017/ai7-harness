//! 资料类文档：这本书能写哪几种，一条条的内容，合并、拆开和归档。

use ai7_protocol::{
    error::ServiceError,
    ops::documents::{
        ArrangeEntries, DocumentKinds, EntryNow, ReadDocumentKinds, ReadEntries, ShelveDocument,
        SkipKind,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook};

pub(crate) fn kinds(_: &InBook, _: &ReadDocumentKinds) -> Found<DocumentKinds> {
    stub()
}

pub(crate) fn entries(_: &InBook, _: &ReadEntries) -> Found<Page<EntryNow>> {
    stub()
}

pub(crate) fn arrange(_: &mut Write<'_>, _: &ArrangeEntries) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn shelve(_: &mut Write<'_>, _: &ShelveDocument) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn skip_kind(_: &mut Write<'_>, _: &SkipKind) -> Result<(), ServiceError> {
    stub()
}
