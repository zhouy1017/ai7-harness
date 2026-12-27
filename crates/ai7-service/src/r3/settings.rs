//! 账号、三档用哪个模型、总开关。都在本社库里，密钥不在：那在系统保险箱里，见 `machine.rs`。

use ai7_protocol::{
    error::ServiceError,
    ops::settings::{ChangeSettings, ConnectionReport, Providers, Settings, TestConnection},
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    books::Books,
    machine::Machine,
    reads::{Found, Reading},
};

pub(crate) fn read(_: &Reading, (): &()) -> Found<Settings> {
    stub()
}

/// 随软件带来的服务商档案，不在库里。
pub(crate) fn providers(_: &Reading, (): &()) -> Found<Providers> {
    stub()
}

/// 逐项问一遍这个账号能不能用。不花钱，也不写库。
pub(crate) async fn test(
    _: &Books,
    _: &Machine,
    _: &TestConnection,
) -> Result<ConnectionReport, ServiceError> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeSettings) -> Result<(), ServiceError> {
    stub()
}
