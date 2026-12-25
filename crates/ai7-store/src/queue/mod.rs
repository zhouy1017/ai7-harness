//! 单写队列和读连接。
//!
//! 现在只有写入的不变量：业务变更、分区版本和回执在同一个事务里，写稳了才返回。
//! 排队、分批和检查点由 T-100 做；眼下由服务里唯一的写线程拿着唯一的 [`Writer`]。

use std::{
    fs::{self, File, TryLockError},
    ops::Deref,
    path::{Path, PathBuf},
    time::Duration,
};

use ai7_protocol::{
    error::{ErrorKind, OutcomeUnknown, ServiceError, StorageFailed, WriteIdReused},
    ids::{BookId, WriteId},
    message::{Area, DataVersion, PartitionVersion, WriteReceipt},
    ops::WriteOp,
};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params,
};

pub use rusqlite::InterruptHandle;

use crate::{migrate, not_written, unreadable};

const DATABASE: &str = "skeleton.sqlite";

/// 占住一个数据目录。进程没了，系统会放开。
pub struct DataDir {
    path: PathBuf,
    lock: File,
}

/// 另一个服务正在用这个数据目录，或者目录建不出来。
#[derive(Debug)]
pub enum DataDirError {
    InUse,
    Io(std::io::Error),
}

impl Drop for DataDir {
    /// 明着解锁，不能只靠关文件：Mac 上同一进程正好在启动别的程序时，
    /// 那个程序会短暂地也拿着这个文件，光关掉自己这一份，锁还在。
    fn drop(&mut self) {
        // 解不开也没有别的办法，进程退出时系统会放开。
        let _ = self.lock.unlock();
    }
}

impl DataDir {
    pub fn lock(path: &Path) -> Result<Self, DataDirError> {
        fs::create_dir_all(path).map_err(DataDirError::Io)?;
        let lock = File::create(path.join("service.lock")).map_err(DataDirError::Io)?;
        match lock.try_lock() {
            Ok(()) => Ok(Self {
                path: path.to_owned(),
                lock,
            }),
            Err(TryLockError::WouldBlock) => Err(DataDirError::InUse),
            Err(TryLockError::Error(error)) => Err(DataDirError::Io(error)),
        }
    }

    pub fn open_writer(&self) -> Result<Writer, ServiceError> {
        let mut connection = Connection::open(self.path.join(DATABASE)).map_err(unreadable)?;
        // 每次提交都落到盘上才返回。Mac 上普通的同步只到硬盘缓存，后两项让它真正写到盘上；
        // 别的系统上能设能读，不起作用。都不存在库里，每条写连接都要设。
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;
                 PRAGMA fullfsync = ON; PRAGMA checkpoint_fullfsync = ON;",
            )
            .map_err(unreadable)?;
        migrate::prepare(&mut connection)?;
        Ok(Writer { connection })
    }

    /// 只读连接，不等写入。要先有过 [`open_writer`](Self::open_writer)。
    pub fn open_reader(&self) -> Result<Connection, ServiceError> {
        let connection = Connection::open_with_flags(
            self.path.join(DATABASE),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(unreadable)?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(unreadable)?;
        Ok(connection)
    }
}

/// 唯一的写连接。
pub struct Writer {
    connection: Connection,
}

/// 一次写入的回执，以及是不是这一次才写的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Committed {
    pub receipt: WriteReceipt,
    pub fresh: bool,
}

impl Writer {
    /// 执行一次带写入标识的写入。
    ///
    /// 先按写入标识判重：写过就原样返回当时的回执，参数不同就报错，都不会执行 `change`。
    /// 所以核对依据版本是 `change` 的事，一定排在判重之后。
    pub fn commit(
        &mut self,
        write_id: WriteId,
        op: &WriteOp,
        change: impl FnOnce(&mut Write<'_>) -> Result<(), ServiceError>,
    ) -> Result<Committed, ServiceError> {
        self.transaction(|write| {
            if let Some(receipt) = write.earlier(write_id, op)? {
                return Ok(Committed {
                    receipt,
                    fresh: false,
                });
            }
            change(write)?;
            let receipt = WriteReceipt {
                write_id,
                changed: write.changed.clone(),
            };
            write
                .execute(
                    "INSERT INTO writes (id, op, receipt) VALUES (?1, ?2, ?3)",
                    params![write_id.to_string(), json(op), json(&receipt)],
                )
                .map_err(not_written)?;
            Ok(Committed {
                receipt,
                fresh: true,
            })
        })
    }

    /// 在一个事务里做完，出错就全部退回。不带写入标识，只给服务自己的写入用。
    pub fn transaction<T>(
        &mut self,
        body: impl FnOnce(&mut Write<'_>) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(not_written)?;
        let mut write = Write {
            transaction,
            changed: Vec::new(),
        };
        let done = body(&mut write)?;
        // 提交时出错，日志里可能已经有了完整的一份，重开以后会算数，所以不能说没写。
        write.transaction.commit().map_err(|error| ServiceError {
            detail: not_written(error).detail,
            ..ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt).into()
        })?;
        Ok(done)
    }
}

/// 正在进行的一次写入。
pub struct Write<'c> {
    transaction: Transaction<'c>,
    changed: Vec<PartitionVersion>,
}

impl Deref for Write<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        &self.transaction
    }
}

impl Write<'_> {
    /// 这个分区变了，版本加一。同一次写入里碰几次都只加一。
    pub fn touch(&mut self, book: BookId, area: Area) -> Result<(), ServiceError> {
        if self
            .changed
            .iter()
            .any(|one| one.book == book && one.area == area)
        {
            return Ok(());
        }
        let version = self
            .query_row(
                "INSERT INTO partition_versions (book, area, version) VALUES (?1, ?2, 1)
                 ON CONFLICT DO UPDATE SET version = version + 1 RETURNING version",
                params![book.to_string(), area_name(area)],
                |row| row.get::<_, i64>(0),
            )
            .map_err(not_written)?;
        self.changed.push(PartitionVersion {
            book,
            area,
            version: DataVersion(version as u64),
        });
        Ok(())
    }

    fn earlier(
        &self,
        write_id: WriteId,
        op: &WriteOp,
    ) -> Result<Option<WriteReceipt>, ServiceError> {
        let found: Option<(String, String)> = self
            .query_row(
                "SELECT op, receipt FROM writes WHERE id = ?1",
                [write_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(not_written)?;
        let Some((earlier, receipt)) = found else {
            return Ok(None);
        };
        // 写过，但读不懂当时写的是什么：不能当成没写过。
        let unknown = |_| ErrorKind::StorageFailed(StorageFailed::UnknownFormat);
        let earlier: WriteOp = serde_json::from_str(&earlier).map_err(unknown)?;
        if earlier != *op {
            return Err(ErrorKind::WriteIdReused(WriteIdReused::DifferentParams).into());
        }
        Ok(Some(serde_json::from_str(&receipt).map_err(unknown)?))
    }
}

/// 一个分区现在的版本。还没写过的是 0。
pub fn version(
    connection: &Connection,
    book: BookId,
    area: Area,
) -> Result<DataVersion, ServiceError> {
    connection
        .query_row(
            "SELECT version FROM partition_versions WHERE book = ?1 AND area = ?2",
            params![book.to_string(), area_name(area)],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map(|version| DataVersion(version.unwrap_or(0) as u64))
        .map_err(unreadable)
}

fn area_name(area: Area) -> &'static str {
    match area {
        Area::Text => "text",
        Area::Marks => "marks",
        Area::Versions => "versions",
    }
}

fn json(value: &impl serde::Serialize) -> String {
    serde_json::to_string(value).expect("协议里的类型都能写成 JSON")
}

#[cfg(test)]
mod tests {
    use super::{DataDir, DataDirError};

    #[test]
    fn letting_go_frees_the_data_dir_even_if_a_child_still_has_the_file() {
        let path = ai7_tests::new_data_dir();
        let held = DataDir::lock(&path).unwrap();
        // 相当于正在启动的子进程手里的那一份。
        let inherited = held.lock.try_clone().unwrap();
        assert!(matches!(DataDir::lock(&path), Err(DataDirError::InUse)));
        drop(held);
        assert!(DataDir::lock(&path).is_ok());
        drop(inherited);
    }
}
