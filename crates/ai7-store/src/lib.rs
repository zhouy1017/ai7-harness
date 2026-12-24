//! SQLite 连接、单写队列、迁移执行器和备份。不含业务逻辑。

#[cfg(test)]
use ai7_tests as _;

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};

pub mod backup;
pub mod migrate;
pub mod queue;
pub mod restore;
pub mod runs;

/// 读不出来。技术细节只有数据库的错误码：错误说明里可能引用稿件文字。
pub fn unreadable(error: rusqlite::Error) -> ServiceError {
    with_code(StorageFailed::Unreadable, &error)
}

/// 这一次没有写成，事务已经退回。
pub fn not_written(error: rusqlite::Error) -> ServiceError {
    with_code(StorageFailed::NothingWritten, &error)
}

fn with_code(reason: StorageFailed, error: &rusqlite::Error) -> ServiceError {
    ServiceError {
        detail: error
            .sqlite_error()
            .map(|error| format!("sqlite {}", error.extended_code)),
        ..ErrorKind::StorageFailed(reason).into()
    }
}
