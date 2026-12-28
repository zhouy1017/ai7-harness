//! 官方客户端：找、登录、自测、安装。

use ai7_protocol::{
    error::ServiceError,
    ops::clients::{
        AboutLogin, ChangeLogin, ClientNow, ClientPlan, ClientTrial, OfficialClients,
        ReadClientPlan, RunClientPlan,
    },
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    act::Job,
    books::Books,
    machine::Machine,
    reads::{Found, Reading},
};

pub(crate) fn page(_: &Reading, (): &()) -> Found<OfficialClients> {
    stub()
}

/// 装、升级以前看会执行什么。
pub(crate) fn plan(_: &Reading, _: &ReadClientPlan) -> Found<ClientPlan> {
    stub()
}

pub(crate) fn change_login(_: &mut Write<'_>, _: &ChangeLogin) -> Result<(), ServiceError> {
    stub()
}

/// 重新在这台电脑上找一遍。
pub(crate) async fn detect(_: &Books, _: &Machine) -> Result<OfficialClients, ServiceError> {
    stub()
}

/// 打开它自己的登录，等编辑登完。
pub(crate) fn sign_in(_: &mut Job, _: &AboutLogin) -> Result<ClientNow, ServiceError> {
    stub()
}

/// 发一句固定的话试一次，不带稿件，会用掉一点额度。
pub(crate) fn check(_: &mut Job, _: &AboutLogin) -> Result<ClientTrial, ServiceError> {
    stub()
}

pub(crate) fn install(_: &mut Job, _: &RunClientPlan) -> Result<ClientNow, ServiceError> {
    stub()
}
