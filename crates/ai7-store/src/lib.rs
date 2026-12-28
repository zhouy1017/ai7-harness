//! SQLite 连接、单写队列、迁移执行器和备份。不含业务逻辑。
//!
//! 两种库文件：本社库一个，每本书一个书库；Word 原件按摘要另存。从 [`shelf::Shelf`] 用起。
//! 哪张表在哪个库、谁写谁读、跨库动作的先后，见 `docs/0.9/srs/interfaces-and-data.md` 第 3.5 节。

#[cfg(test)]
use ai7_tests as _;

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};

pub mod backup;
pub mod digest;
mod files;
pub mod history;
pub mod house;
pub mod migrate;
pub mod queue;
pub mod relay;
pub mod restore;
pub mod runs;
pub mod shelf;
pub mod switch;
pub mod title;

pub use files::free_mb;

/// 读不出来。技术细节只有数据库的错误码：错误说明里可能引用稿件文字。
pub fn unreadable(error: rusqlite::Error) -> ServiceError {
    with_code(StorageFailed::Unreadable, &error)
}

/// 这一次没有写成，事务已经退回。
pub fn not_written(error: rusqlite::Error) -> ServiceError {
    with_code(StorageFailed::NothingWritten, &error)
}

/// 库里存的号读成标识。读不成说明这一行坏了。
pub fn parse<T: std::str::FromStr>(id: &str) -> Result<T, ServiceError> {
    id.parse()
        .map_err(|_| ErrorKind::StorageFailed(StorageFailed::Unreadable).into())
}

fn with_code(reason: StorageFailed, error: &rusqlite::Error) -> ServiceError {
    ServiceError {
        detail: error
            .sqlite_error()
            .map(|error| format!("sqlite {}", error.extended_code)),
        ..ErrorKind::StorageFailed(reason).into()
    }
}
