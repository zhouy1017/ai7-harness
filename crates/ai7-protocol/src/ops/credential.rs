//! 接口密钥。只能写进去、换掉、删掉、查状态：协议里没有取出来的办法。

use std::fmt;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{error::CredentialFailed, ids::AccountId};

/// 编辑交来的密钥。只出现在发给服务的参数里，打印出来是遮住的。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(transparent)]
pub struct SecretText(pub String);

impl fmt::Debug for SecretText {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretText(已隐藏)")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CredentialAccount {
    pub account: AccountId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SetCredential {
    pub account: AccountId,
    pub secret: SecretText,
}

/// 脱敏状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum CredentialStatus {
    Configured,
    NotConfigured,
    /// 设置里记着这个账号，这台电脑的保险箱里没有（例如换了电脑）。
    NotOnThisMachine,
    Unreadable {
        problem: CredentialFailed,
    },
}
