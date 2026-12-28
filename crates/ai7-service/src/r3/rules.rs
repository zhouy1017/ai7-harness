//! 编辑简报、这本书的审阅标准、本书规则。

use ai7_protocol::{
    error::ServiceError,
    ops::rules::{
        BookRule, BriefNow, ReadBookRules, ReadBrief, RemoveBookRules, SaveBookRules, SaveBrief,
        SetStandard,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook};

pub(crate) fn brief(_: &InBook, _: &ReadBrief) -> Found<BriefNow> {
    stub()
}

pub(crate) fn page(_: &InBook, _: &ReadBookRules) -> Found<Page<BookRule>> {
    stub()
}

pub(crate) fn save_brief(_: &mut Write<'_>, _: &SaveBrief) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn set_standard(_: &mut Write<'_>, _: &SetStandard) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn save(_: &mut Write<'_>, _: &SaveBookRules) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn remove(_: &mut Write<'_>, _: &RemoveBookRules) -> Result<(), ServiceError> {
    stub()
}
