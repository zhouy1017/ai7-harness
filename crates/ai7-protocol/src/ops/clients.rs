//! 三家官方客户端：找到没有、登录、自检、安装和升级。
//!
//! 状态不在库里，每次现查，应答里的版本号恒为 0。登录由客户端自己办，AI7 不读、不存它的登录凭据。
//! 安装、登录的输出逐行遮过再推给界面，见 [`EventBody::Output`](crate::message::EventBody::Output)。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    fixed::named,
    ids::{AccountId, OperationId},
    message::DataVersion,
};

named! {
    /// 哪一家的客户端。只有这三家。
    ClientName {
        Claude,
        Codex,
        Agy,
    }
}

named! {
    /// 用哪一份登录。
    LoginSlot {
        /// 这台电脑上已有的登录。
        Own,
        /// 给 AI7 另外登录的一份。
        Ai7,
    }
}

named! {
    /// 是用什么装的，升级照它来。
    InstalledBy {
        /// 官方的安装程序。
        Official,
        Winget,
        Homebrew,
        Npm,
        /// 桌面软件里带的。
        DesktopApp,
        Unknown,
    }
}

named! {
    /// 用起来以前的四步，先后不变。
    ClientStep {
        /// 装好。
        Install,
        /// 装好以后看一遍程序对不对。
        StaticCheck,
        /// 登录。
        SignIn,
        /// 不带稿件试一次，看工具是不是全关着。
        Trial,
    }
}

named! {
    /// 一步做到哪里。
    ClientStepState {
        NotYet,
        Doing,
        Passed,
        Failed,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct OfficialClients {
    pub clients: Vec<ClientNow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ClientNow {
    pub client: ClientName,
    /// 给编辑看的名字，如“Claude 订阅”。
    pub title: String,
    /// 空的是没有找到。
    pub version: Option<String>,
    pub installed_by: Option<InstalledBy>,
    pub install_location: Option<String>,
    /// 有更新的版本。没有查过、查不到是空的。
    pub newest: Option<String>,
    pub logins: Vec<ClientLogin>,
    /// 证明过不带任何工具。没有证明的不发稿件给它。
    pub tools_off: bool,
    /// 正在用它做事的任务几个。有的时候不能升级。
    pub busy: u32,
    /// 这家登不了几份、限额看不到这些，接入以前要知道的。
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ClientLogin {
    /// 线路里的账号号。还没有登录过的没有。
    pub account: Option<AccountId>,
    pub slot: LoginSlot,
    pub name: Option<String>,
    /// 遮过的身份，如“z***@…”。
    pub identity: Option<String>,
    pub steps: Vec<ClientStepNow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ClientStepNow {
    pub step: ClientStep,
    pub state: ClientStepState,
    /// 没有过的，出了什么事、怎么办。
    pub says: Option<String>,
}

/// 哪一家的哪一份登录。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AboutLogin {
    pub client: ClientName,
    pub slot: LoginSlot,
    /// 新登录的一份，发起方定的号。
    pub account: AccountId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeLogin {
    pub base: DataVersion,
    pub account: AccountId,
    pub change: LoginChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LoginChange {
    Rename {
        name: String,
    },
    /// 移除 AI7 专用的一份。电脑上本来就有的只是不再用，不动它。
    Remove {},
}

named! {
    /// 装，还是升级。
    PlanAction {
        Install,
        Upgrade,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadClientPlan {
    pub client: ClientName,
    pub action: PlanAction,
}

/// 要做什么，编辑看过才做。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ClientPlan {
    pub client: ClientName,
    pub action: PlanAction,
    /// 照原样交回来。中间变了就不做。
    pub plan: String,
    /// 从哪里取，如“从官方网站下载”。
    pub from: String,
    /// 会执行的命令，照样列给编辑看。
    pub command: String,
    pub to_version: Option<String>,
    pub install_location: Option<String>,
    /// 新版尚未实测。
    pub untested: bool,
    /// 当前渠道还没有官方的最新版。
    pub channel_lags: bool,
    /// 仅供编辑自行切换到更快的渠道，不能交给安装器执行。
    pub switch_command: Option<String>,
    /// AI7 能不能替编辑做。不能的照 `by_hand` 自己做。
    pub can_run: bool,
    pub by_hand: Option<String>,
}

/// 照看过的计划装或者升级。装好以后重新看一遍程序，登录和试用要另外做。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RunClientPlan {
    pub client: ClientName,
    pub action: PlanAction,
    pub plan: String,
}

/// 不带稿件试一次的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ClientTrial {
    /// 发出去的那一句话，固定的，没有稿件。
    pub sent: String,
    pub client: ClientNow,
}

/// 安装、登录时客户端说的一行，遮过密钥、身份和路径。只给人看，不存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct OperationOutput {
    pub operation: OperationId,
    pub line: String,
}
