//! 规范文件和从里面切出来的条款。分层照规则。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::norms::{ChangeNorm, Clause, ConfirmClauses, Norm, OpenNorm, ReadClauses, ReadNorms},
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    act::Job,
    reads::{Found, InBook, Reading},
};

pub(crate) fn page(_: &Reading, _: &ReadNorms) -> Found<Page<Norm>> {
    stub()
}

pub(crate) fn page_in_book(_: &InBook, _: &ReadNorms) -> Found<Page<Norm>> {
    stub()
}

pub(crate) fn clauses(_: &Reading, _: &ReadClauses) -> Found<Page<Clause>> {
    stub()
}

pub(crate) fn clauses_in_book(_: &InBook, _: &ReadClauses) -> Found<Page<Clause>> {
    stub()
}

pub(crate) fn confirm(_: &mut Write<'_>, _: &ConfirmClauses) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeNorm) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn open(_: &mut Job, _: &OpenNorm, _: &Path) -> Result<Norm, ServiceError> {
    stub()
}
