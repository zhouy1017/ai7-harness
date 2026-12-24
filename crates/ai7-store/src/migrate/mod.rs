//! 按顺序执行 `migrations/` 里的建表脚本。
//!
//! 执行器由 T-100 做。现在只会新建骨架库；格式号不认得的一律不动。

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};
use rusqlite::{Connection, TransactionBehavior};

use crate::unreadable;

const FORMAT: i64 = 1;

pub(crate) fn prepare(connection: &mut Connection) -> Result<(), ServiceError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(unreadable)?;
    let format: i64 = transaction
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(unreadable)?;
    match format {
        FORMAT => Ok(()),
        0 => transaction
            .execute_batch(include_str!("skeleton.sql"))
            .and_then(|()| transaction.pragma_update(None, "user_version", FORMAT))
            .and_then(|()| transaction.commit())
            .map_err(unreadable),
        _ => Err(ErrorKind::StorageFailed(StorageFailed::UnknownFormat).into()),
    }
}
