//! 改这段的草稿和问答。

use ai7_protocol::{
    error::ServiceError,
    ops::asides::{AdoptRewrite, Aside, DiscardAside, ReadAsides, SaveRewrite},
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook};

pub(crate) fn page(_: &InBook, _: &ReadAsides) -> Found<Page<Aside>> {
    stub()
}

pub(crate) fn save(_: &mut Write<'_>, _: &SaveRewrite) -> Result<(), ServiceError> {
    stub()
}

/// 改稿件、记成一条已接受的建议、标上“已采用”，在一次写入里。
pub(crate) fn adopt(_: &mut Write<'_>, _: &AdoptRewrite) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn discard(_: &mut Write<'_>, _: &DiscardAside) -> Result<(), ServiceError> {
    stub()
}
