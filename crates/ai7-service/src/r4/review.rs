//! 审阅方案的保存、删除，和方案里出了什么问题。

use ai7_protocol::{
    error::ServiceError,
    ops::review::{ReadSchemeIssues, RemoveScheme, SaveScheme, SchemeIssues},
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, Reading};

pub(crate) fn scheme_issues(_: &Reading, _: &ReadSchemeIssues) -> Found<SchemeIssues> {
    stub()
}

pub(crate) fn save_scheme(_: &mut Write<'_>, _: &SaveScheme) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn remove_scheme(_: &mut Write<'_>, _: &RemoveScheme) -> Result<(), ServiceError> {
    stub()
}
