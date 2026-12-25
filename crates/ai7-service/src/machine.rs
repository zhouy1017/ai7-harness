//! 这台电脑上、书库以外的东西：系统保险箱和旧版放数据的地方。由启动的一方给。

use std::{path::PathBuf, sync::Arc};

use ai7_model::vault::{KeyStatus, Vault, VaultError};
use ai7_protocol::{
    error::{CredentialFailed, ErrorKind, ServiceError},
    ops::credential::CredentialStatus,
};
use ai7_store::unreadable;
use rusqlite::Connection;

pub(crate) struct Machine {
    pub vault: Option<Arc<Vault>>,
    pub old_libraries: Vec<PathBuf>,
}

impl Machine {
    pub(crate) fn vault(&self) -> Result<&Vault, ServiceError> {
        self.vault
            .as_deref()
            .ok_or_else(|| ErrorKind::CredentialFailed(CredentialFailed::Unavailable).into())
    }
}

/// 设置里记没记着这个账号填过密钥。旧库导进来的模型和搜索设置里有。
pub(crate) fn recorded(library: &Connection, account: &str) -> Result<bool, ServiceError> {
    library
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM settings
                 WHERE json_extract(value, '$.credential') = ?1)",
            [account],
            |row| row.get(0),
        )
        .map_err(unreadable)
}

pub(crate) fn credential_status(status: KeyStatus) -> CredentialStatus {
    match status {
        KeyStatus::Configured => CredentialStatus::Configured,
        KeyStatus::NotConfigured => CredentialStatus::NotConfigured,
        KeyStatus::NotOnThisMachine => CredentialStatus::NotOnThisMachine,
        KeyStatus::Unreadable(error) => CredentialStatus::Unreadable {
            problem: problem(error),
        },
    }
}

pub(crate) fn vault_failed(error: VaultError) -> ServiceError {
    ErrorKind::CredentialFailed(problem(error)).into()
}

fn problem(error: VaultError) -> CredentialFailed {
    match error {
        VaultError::Unavailable => CredentialFailed::Unavailable,
        VaultError::Denied => CredentialFailed::Denied,
        VaultError::Damaged => CredentialFailed::Damaged,
        VaultError::Missing => CredentialFailed::Missing,
        VaultError::Occupied => CredentialFailed::Occupied,
        VaultError::BadAccount | VaultError::BadSecret => CredentialFailed::InvalidInput,
        VaultError::Unconfirmed => CredentialFailed::Unconfirmed,
    }
}
