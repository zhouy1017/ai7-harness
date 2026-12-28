//! 设置：模型账号和线路、三档绑定、几个开关、连接测试。全在本社这一份“设置”分区。
//!
//! 密钥不在这里：存、换、删、查状态见 [`credential`](super::credential)，协议里没有取出来的办法。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{marks::ModelTier, tasks::TierRoute};
use crate::{fixed::named, ids::AccountId, message::DataVersion, work::status::QuotaWindow};

/// 一条线路：哪个账号、哪个模型、多用力想。五样绑在一起，缺一样就不是同一条。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Route {
    /// 服务商档案的号，如 `zhipu-bigmodel`。同一家的国内站和国际站是两个号，密钥不混用。
    pub provider: String,
    pub track: Track,
    /// 哪把密钥，或者官方客户端的哪个登录。
    pub account: AccountId,
    /// 模型的名字，照服务商的写法。
    pub model: String,
    /// 思考强度，是档案里列出的一种。空的用它的默认。
    pub effort: Option<String>,
}

named! {
    /// 走接口，还是走官方客户端。两条之间不自动换。
    Track {
        /// 用密钥接入。
        Direct,
        /// 用订阅登录，由官方客户端发。
        OfficialClient,
    }
}

named! {
    /// 怎么计费。
    Billing {
        /// 按量付费。
        Metered,
        /// 套餐。
        Bundle,
        /// 订阅。
        Subscription,
        /// 看编辑自己填的地址，不知道。
        Unknown,
    }
}

/// 余额在哪里看。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum BalanceSource {
    /// 有公开的接口。
    Available {},
    /// 厂商未提供。
    NotOffered {},
    /// 有接口，但调模型的这把密钥查不了。
    KeyCannotRead {},
}

/// 现在能接的服务商，照随软件带的档案给。应答里的版本号恒为 0：档案只随软件更新。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Providers {
    pub providers: Vec<Provider>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Provider {
    pub id: String,
    pub name: String,
    /// 哪个站点，如“国内站”。不分站的没有。
    pub site: Option<String>,
    pub track: Track,
    pub billing: Billing,
    pub balance: BalanceSource,
    /// 条款在哪里看。
    pub terms: Option<String>,
    /// 接入以前要知道的。
    pub note: Option<String>,
    /// 接口地址要编辑自己填、自己确认。
    pub own_address: bool,
    pub models: Vec<Model>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Model {
    /// 照服务商的写法。
    pub id: String,
    pub name: String,
    /// 能选的思考强度。空的是不能选。
    pub efforts: Vec<String>,
    /// 能不能多轮取材料。
    pub tool_loop: bool,
    /// 自带联网搜索没有。
    pub web_search: bool,
    /// 旧模型，默认收起来。
    pub legacy: bool,
    /// 官方客户端的最低版本。接口直连没有。
    pub min_client_version: Option<String>,
    /// 当前版本不够时提示先升级，不能选这个模型。
    pub upgrade_hint: Option<String>,
}

/// 设置里的全部，不多，一次给完。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Settings {
    pub accounts: Vec<Account>,
    /// 低、中、高三档。只配了一个模型时三档都是它。
    pub tiers: Vec<TierRoute>,
    /// 额度到点自动继续，默认开。
    pub auto_continue: bool,
    /// 开发者模式，默认关。只多显示，不改变任何结果。
    pub developer: bool,
    /// 本机代理，如 `http://127.0.0.1:7890`。只用于发给模型和搜索。
    pub proxy: Option<String>,
}

/// 配过的一个账号：一把密钥，或者官方客户端的一个登录。密钥填了没有，用 `credential.status` 查。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Account {
    pub id: AccountId,
    /// 编辑起的名字。
    pub name: String,
    pub provider: String,
    /// 编辑自己填的接口地址，确认过的。密钥只发到这里，地址改了要重新确认。用档案里的地址的没有。
    pub address: Option<String>,
}

/// 改设置，几样一起改，要么全成要么全不成。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeSettings {
    pub base: DataVersion,
    pub changes: Vec<SettingChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SettingChange {
    /// 加一个账号，或者改它的名字和地址。服务商不能改。
    SaveAccount {
        account: Account,
    },
    /// 移除账号。还有哪一档在用它的不能移除，报 `SETTINGS_REFUSED` 的 `account_in_use`。
    /// 存着的密钥另用 `credential.delete` 删。
    RemoveAccount {
        account: AccountId,
    },
    /// `route` 空的是这一档不配了。
    BindTier {
        tier: ModelTier,
        route: Option<Route>,
    },
    AutoContinue {
        on: bool,
    },
    Developer {
        on: bool,
    },
    /// 空的是不用代理。
    Proxy {
        address: Option<String>,
    },
}

/// 几个账号轮着用：一个到了限额，换下一个。默认没有。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RotationPool {
    /// 发起方定的号。
    pub id: String,
    pub on: bool,
    /// 排在前面的先用。同一家、同一站点、同样计费的才能放在一起。
    pub accounts: Vec<AccountId>,
}

/// 改轮换池。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangePools {
    /// “设置”分区的版本。
    pub base: DataVersion,
    pub change: PoolChange,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum PoolChange {
    /// 建一个，或者改它。有一样不同的不能放在一起，报 `SETTINGS_REFUSED` 的 `pool_differs`。
    Save {
        pool: RotationPool,
    },
    Remove {
        pool: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RotationPools {
    pub pools: Vec<PoolNow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PoolNow {
    pub pool: RotationPool,
    /// 归哪份额度查不出来的，不参加轮换。
    pub unknown: Vec<AccountId>,
    /// 正在等额度的，什么时候能再用。
    pub cooling: Vec<CoolingAccount>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct CoolingAccount {
    pub account: AccountId,
    pub until: i64,
}

/// 最近看到的额度。只给人看，程序做决定不看它。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Quotas {
    pub accounts: Vec<AccountQuota>,
}

named! {
    /// 额度查到没有。
    QuotaState {
        /// 查到了。
        Known,
        /// 厂商未提供。
        NotOffered,
        /// 没有查成。
        Failed,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AccountQuota {
    pub account: AccountId,
    pub state: QuotaState,
    pub windows: Vec<QuotaLeft>,
    /// 余额，照接口给的原样，如“12.50 元”。没有是空的。
    pub balance: Vec<String>,
    /// 没有查成的是为什么。
    pub why: Option<ConnectionProblem>,
    /// 什么时候查的。没有查过是空的。
    pub at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct QuotaLeft {
    pub window: QuotaWindow,
    /// 用了百分之几，照接口给的。没有给是空的，界面写“未知”。
    pub used_percent: Option<String>,
    /// 什么时候重置。
    pub resets_at: Option<i64>,
}

/// 重新查一个账号的额度，或者重新取它的模型清单。不花钱，不发稿件。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AboutAccount {
    pub account: AccountId,
}

/// 重新取来的模型清单。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FreshModels {
    pub models: Vec<Model>,
    /// 清单里没有说清楚、跳过了的几个。
    pub skipped: u32,
}

/// 恢复、导入以后，要编辑先核对的接口地址。核对以前密钥不发过去，用到它的任务不能开始。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AddressChecks {
    pub accounts: Vec<Account>,
}

/// 编辑核对过了，以后密钥才发到这里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ConfirmAddress {
    /// “设置”分区的版本。
    pub base: DataVersion,
    pub account: AccountId,
    /// 编辑看到的那一个。和现在存着的不一样，就不算核对过。
    pub address: String,
}

/// 测一个账号能不能用。不发稿件，也不让模型写东西。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TestConnection {
    pub account: AccountId,
    /// 顺带看这个模型在不在。手填的部署号也用它测。
    pub model: Option<String>,
}

/// 分项的结果，做到哪一项说哪一项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ConnectionReport {
    pub checks: Vec<ConnectionCheck>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ConnectionCheck {
    pub item: ConnectionItem,
    pub result: ConnectionResult,
}

named! {
    /// 测哪一项。
    ConnectionItem {
        /// 账号连得通。
        Account,
        /// 模型看得见。
        Model,
        /// 真的能写。测试不花钱，所以一直是“尚未验证”。
        Generation,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum ConnectionResult {
    Passed {},
    Failed {
        why: ConnectionProblem,
    },
    /// 尚未验证。
    NotTested {},
}

named! {
    /// 连不上是为什么。
    ConnectionProblem {
        /// 还没有填密钥，或者还没有登录。
        NoCredential,
        /// 密钥被拒。
        KeyRejected,
        /// 余额或额度不够。
        NoQuota,
        /// 网络或代理不通。
        Network,
        /// 没有这个模型。
        ModelMissing,
        /// 服务商那边出错。
        ProviderError,
        /// 官方客户端没有装，或者版本不能用。
        ClientMissing,
    }
}
