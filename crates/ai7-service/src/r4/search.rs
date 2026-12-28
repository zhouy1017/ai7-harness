//! 搜索服务的设置和测试。

use ai7_protocol::{
    error::ServiceError,
    ops::search::{ChangeSearch, SearchReport, SearchSettings, TestSearch},
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    books::Books,
    machine::Machine,
    reads::{Found, Reading},
};

pub(crate) fn settings(_: &Reading, (): &()) -> Found<SearchSettings> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeSearch) -> Result<(), ServiceError> {
    stub()
}

/// 只发一个固定的词。
pub(crate) async fn test(
    _: &Books,
    _: &Machine,
    _: &TestSearch,
) -> Result<SearchReport, ServiceError> {
    stub()
}
