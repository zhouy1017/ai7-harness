//! 后台整理的开关和经过，内置的连接器。

use ai7_protocol::{
    error::ServiceError,
    ops::upkeep::{Connectors, SwitchUpkeep, Upkeep},
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, Reading};

pub(crate) fn state(_: &Reading, (): &()) -> Found<Upkeep> {
    stub()
}

pub(crate) fn connectors(_: &Reading, (): &()) -> Found<Connectors> {
    stub()
}

pub(crate) fn switch(_: &mut Write<'_>, _: &SwitchUpkeep) -> Result<(), ServiceError> {
    stub()
}
