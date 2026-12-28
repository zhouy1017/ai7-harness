//! 发探路以前，先看本机这一侧变了没有。不发请求。

use ai7_protocol::{
    ids::RoundId,
    ops::settings::{Route, Track},
    work::status::PlanStopped,
};
use serde::{Deserialize, Serialize};

/// 排上那一刻冻结的几样，随计划存着，到点照它对。
///
/// 编辑另开一次的（见 [`Then::Go`](super::Then::Go)），线路、登录、客户端用现在的重新冻结一份。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Frozen {
    /// 授权代。
    pub grant: u32,
    /// 撤销代。
    pub revocation: u32,
    pub round: RoundId,
    /// 服务商、走哪条轨、账号、模型、多用力想。
    pub route: Route,
    /// 这个账号的密钥或者登录是第几代。
    pub login: u32,
    /// 官方客户端的版本。接口直连的没有。
    pub client: Option<String>,
}

/// 现在读到的。每一样查不到都空着，空着就当作不符。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Local {
    /// 编辑还要这个任务做下去：没有取消，也没有叫停。
    pub wanted: Option<bool>,
    pub grant: Option<u32>,
    pub revocation: Option<Revocation>,
    pub round: Option<RoundId>,
    /// 还有没有能接着做的：没有发过的，或者服务商明确没有受理的
    /// （[`may_register`](ai7_model::send::may_register) 放行的）。结果不明的不算。
    pub left: Option<bool>,
    /// 账号空不空：没有在登录、升级，闸门也没有说被别的占着。同池正在探路的那一条不算占着。
    pub free: Option<bool>,
    pub route: Option<Route>,
    pub login: Option<u32>,
    pub client: Option<Client>,
}

/// 撤销代现在是多少。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Revocation {
    pub epoch: u32,
    /// 冻结以后撤的是授权。不是的，就是用的技能退了版。
    pub of_grant: bool,
}

/// 装着的官方客户端。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Client {
    pub version: String,
    /// 这一版的静态检查和不带稿件的自测都过了。
    pub passed: bool,
}

/// 查出来怎么样。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Checked {
    /// 都对得上。
    Fits,
    /// 账号被占着，过一会儿再查。
    Busy,
    /// 有一样变了。变了几样的，只说排在最前面的那一样。
    Changed(PlanStopped),
}

/// 一样一样对。
///
/// 等不回来的几样排在“占着”前面，变了就不用等；登录、升级时会跟着变的几样排在后面，空出来了再看。
pub fn recheck(frozen: &Frozen, local: &Local) -> Checked {
    let changed = Checked::Changed;
    if local.wanted != Some(true) || local.grant != Some(frozen.grant) {
        return changed(PlanStopped::GrantChanged);
    }
    match local.revocation {
        Some(now) if now.epoch == frozen.revocation => {}
        Some(now) if !now.of_grant => return changed(PlanStopped::RolledBack),
        _ => return changed(PlanStopped::GrantChanged),
    }
    if local.round != Some(frozen.round) {
        return changed(PlanStopped::RoundChanged);
    }
    if local.left != Some(true) {
        return changed(PlanStopped::NothingLeft);
    }
    if local.free != Some(true) {
        return Checked::Busy;
    }
    if local.route.as_ref() != Some(&frozen.route) || local.login != Some(frozen.login) {
        return changed(PlanStopped::AccountChanged);
    }
    let client_fits = match frozen.route.track {
        Track::Direct => true,
        Track::OfficialClient => local
            .client
            .as_ref()
            .is_some_and(|now| now.passed || Some(&now.version) == frozen.client.as_ref()),
    };
    if !client_fits {
        return changed(PlanStopped::ClientChanged);
    }
    Checked::Fits
}
