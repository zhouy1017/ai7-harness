//! 额度、轮换池、要先核对的接口地址，和重新取模型清单。

use ai7_protocol::{
    error::ServiceError,
    ops::settings::{
        AboutAccount, AccountQuota, AddressChecks, ChangePools, ConfirmAddress, FreshModels,
        Quotas, RotationPools,
    },
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    books::Books,
    machine::Machine,
    reads::{Found, Reading},
};

pub(crate) fn quotas(_: &Reading, (): &()) -> Found<Quotas> {
    stub()
}

pub(crate) fn pools(_: &Reading, (): &()) -> Found<RotationPools> {
    stub()
}

pub(crate) fn addresses(_: &Reading, (): &()) -> Found<AddressChecks> {
    stub()
}

pub(crate) fn change_pools(_: &mut Write<'_>, _: &ChangePools) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn confirm_address(_: &mut Write<'_>, _: &ConfirmAddress) -> Result<(), ServiceError> {
    stub()
}

pub(crate) async fn refresh_quota(
    _: &Books,
    _: &Machine,
    _: &AboutAccount,
) -> Result<AccountQuota, ServiceError> {
    stub()
}

pub(crate) async fn refresh_models(
    _: &Books,
    _: &Machine,
    _: &AboutAccount,
) -> Result<FreshModels, ServiceError> {
    stub()
}
