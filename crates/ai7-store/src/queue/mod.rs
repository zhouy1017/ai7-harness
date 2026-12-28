//! 单写队列和读连接。
//!
//! 一个库文件一个 [`Store`]：一个写线程拿着唯一的 [`Writer`]，读各用各的只读连接，不等写入。
//! 业务变更、分区版本和回执在同一个事务里，写稳了才回话。

mod lanes;
mod readers;

use std::{
    fs::{self, File, TryLockError},
    ops::Deref,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use ai7_protocol::{
    error::{ErrorKind, OutcomeUnknown, ServiceError, StorageFailed, WriteIdReused},
    ids::{BookId, EventId, LibraryId, WriteId},
    message::{Area, DataVersion, PartitionVersion, WriteReceipt},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;

pub use lanes::{LOW_LIMIT, Request, Store};
pub use readers::Reader;
pub use rusqlite::InterruptHandle;

use crate::{
    digest::{Digest, Hash},
    files,
    migrate::{self, Format, Stage},
    not_written,
    switch::{self, Switching, What},
    unreadable,
};

/// 磁盘至少要留这么多，少了就不收新的修改。初值，待测。
const LOW_WATER: u64 = 512 * 1024 * 1024;

/// 回执留多少天。过了这么久，同一个写号再来就当成新的：
/// 编辑稿件另有依据版本拦着，不会写两遍，只会报内容已经变了。
pub const RECEIPT_DAYS: u32 = 90;

/// 占住一个数据目录。进程没了，系统会放开。
pub struct DataDir {
    path: PathBuf,
    lock: File,
    low_water: u64,
    /// 同时只换一处：标记和 `incoming/` 都只有一份。
    switching: Mutex<()>,
    /// 同时只写一个备份包：临时目录和 `.part` 都只有一份。
    pub(crate) backing_up: Mutex<()>,
    /// 恢复、合并、备份、清理来历同时只做一件，见 [`crate::restore::exclusive`]。
    pub(crate) reworking: Mutex<()>,
}

/// 占不住数据目录。
#[derive(Debug)]
pub enum DataDirError {
    /// 另一个服务正在用；或者上次换库换到一半，要接着挪的文件一直被别的程序占着。
    InUse,
    /// 目录建不出来，或者上次换到一半的换不完。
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
    /// 占住。上次换库换到一半的，先接着换完；换不完就占不住，免得有人打开半新半旧的一套。
    ///
    /// 正被占着就等一等：上一个服务刚被结束，系统可能过一会儿才放开它的锁。
    pub fn lock(path: &Path) -> Result<Self, DataDirError> {
        fs::create_dir_all(path).map_err(DataDirError::Io)?;
        let lock = File::create(path.join("service.lock")).map_err(DataDirError::Io)?;
        let busy = |error: &TryLockError| matches!(error, TryLockError::WouldBlock);
        match files::patiently(busy, || lock.try_lock()) {
            Ok(()) => {
                let held = Self {
                    path: path.to_owned(),
                    lock,
                    low_water: LOW_WATER,
                    switching: Mutex::default(),
                    backing_up: Mutex::default(),
                    reworking: Mutex::default(),
                };
                switch::resume(path).map_err(|error| match files::held(&error) {
                    true => DataDirError::InUse,
                    false => DataDirError::Io(error),
                })?;
                Ok(held)
            }
            Err(TryLockError::WouldBlock) => Err(DataDirError::InUse),
            Err(TryLockError::Error(error)) => Err(DataDirError::Io(error)),
        }
    }

    /// 改掉磁盘至少要留多少。测试用它装作磁盘快满了。
    pub fn with_low_water(mut self, bytes: u64) -> Self {
        self.low_water = bytes;
        self
    }

    /// 再写 `bytes` 字节以后，磁盘还留得下该留的。写大文件以前先问。
    pub fn check_room(&self, bytes: u64) -> Result<(), ServiceError> {
        files::check_room(&self.path, self.low_water.saturating_add(bytes))
    }

    pub fn library(&self) -> PathBuf {
        self.path.join("library.sqlite")
    }

    pub fn book(&self, book: BookId) -> PathBuf {
        self.path.join("books").join(format!("{book}.sqlite"))
    }

    /// 要换上来的库先备在这里，名字和数据目录里的一样，见 [`switch`]。
    pub fn incoming(&self) -> PathBuf {
        switch::incoming(&self.path)
    }

    /// 换下来的旧库在这里。不挪走，同一件就不能再换。
    pub fn replaced(&self) -> PathBuf {
        switch::replaced(&self.path)
    }

    pub(crate) fn switch(
        &self,
        what: What,
        on: &mut dyn FnMut(Switching),
    ) -> Result<(), ServiceError> {
        let _one = self.switching.lock().unwrap();
        switch::switch(&self.path, what, on)
    }

    /// Word 原件，按内容的 SHA-256 存。
    pub fn original(&self, original: &Hash) -> PathBuf {
        let name: String = original.iter().map(|byte| format!("{byte:02x}")).collect();
        self.path.join("originals").join(name)
    }

    /// 打开本社库，没有就新建。
    pub fn open_library(&self, on: &mut dyn FnMut(Stage)) -> Result<Writer, ServiceError> {
        let id = LibraryId::random().to_string();
        self.open_writer(&self.library(), &migrate::LIBRARY, Some(&id), on)
    }

    /// 打开一本已经建好的书。
    pub fn open_book(
        &self,
        book: BookId,
        on: &mut dyn FnMut(Stage),
    ) -> Result<Writer, ServiceError> {
        let path = self.book(book);
        if !path.exists() {
            return Err(ErrorKind::StorageFailed(StorageFailed::BookMissing).into());
        }
        let writer = self.open_writer(&path, &migrate::BOOK, None, on)?;
        // 文件被人换过名字：里面是另一本书，不能当成这一本。
        if identity(&writer.connection)? != book.to_string() {
            return Err(ErrorKind::StorageFailed(StorageFailed::UnknownFormat).into());
        }
        Ok(writer)
    }

    pub(crate) fn open_writer(
        &self,
        path: &Path,
        format: &Format,
        create_as: Option<&str>,
        on: &mut dyn FnMut(Stage),
    ) -> Result<Writer, ServiceError> {
        let target = migrate::Target {
            path,
            copies: &self.path.join("copies"),
            low_water: self.low_water,
        };
        let mut writer = Writer {
            connection: migrate::open(&target, format, create_as, on)?,
            folder: self.path.clone(),
            low_water: self.low_water,
        };
        writer.transaction(|write| {
            write
                .execute(
                    "DELETE FROM writes WHERE at < unixepoch() - ?1 * 86400",
                    [RECEIPT_DAYS],
                )
                .map_err(not_written)
        })?;
        Ok(writer)
    }
}

/// 一个库的写连接。同时只有一个。
pub struct Writer {
    connection: Connection,
    folder: PathBuf,
    low_water: u64,
}

/// 一次写入的回执，以及是不是这一次才写的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Committed {
    /// 不带写号的写入没有回执。
    pub receipt: Option<WriteReceipt>,
    pub fresh: bool,
}

impl Writer {
    /// 在一个事务里做完，出错就全部退回。只给还没有开写线程时用，如刚打开时补记。
    pub fn transaction<T>(
        &mut self,
        body: impl FnOnce(&mut Write<'_>) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(not_written)?;
        let done = body(&mut Write::on(&transaction))?;
        transaction.commit().map_err(outcome_unknown)?;
        Ok(done)
    }

    /// 关掉，日志并回库里。
    pub(crate) fn close(self) -> Result<(), ServiceError> {
        self.connection
            .close()
            .map_err(|(_, error)| not_written(error))
    }

    /// 磁盘剩得太少时，给出原因。
    fn disk_low(&self) -> Option<ServiceError> {
        files::check_room(&self.folder, self.low_water).err()
    }

    /// 把日志并回库里，日志文件缩到零。有人在读就下次再说，不等。
    fn tidy(&self) {
        let _ = self.connection.busy_timeout(Duration::ZERO).and_then(|()| {
            self.connection
                .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
        });
        let _ = self.connection.busy_timeout(Duration::from_secs(5));
    }
}

/// 提交时出错，日志里可能已经有了完整的一份，重开以后会算数，所以不能说没写。
fn outcome_unknown(error: rusqlite::Error) -> ServiceError {
    ServiceError {
        detail: not_written(error).detail,
        ..ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt).into()
    }
}

/// 正在进行的一次写入。
pub struct Write<'c> {
    connection: &'c Connection,
    changed: Vec<PartitionVersion>,
}

impl Deref for Write<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        self.connection
    }
}

impl<'c> Write<'c> {
    fn on(connection: &'c Connection) -> Self {
        Self {
            connection,
            changed: Vec::new(),
        }
    }

    /// 这个分区变了，版本加一。同一次写入里碰几次都只加一。本社共用的分区，书填 `None`。
    pub fn touch(
        &mut self,
        book: impl Into<Option<BookId>>,
        area: Area,
    ) -> Result<(), ServiceError> {
        if self.changed.iter().any(|one| one.area == area) {
            return Ok(());
        }
        let version = self
            .query_row(
                "INSERT INTO partition_versions (area, version) VALUES (?1, 1)
                 ON CONFLICT DO UPDATE SET version = version + 1 RETURNING version",
                [area_name(area)],
                |row| row.get::<_, i64>(0),
            )
            .map_err(not_written)?;
        self.changed.push(PartitionVersion {
            book: book.into(),
            area,
            version: DataVersion(version as u64),
        });
        Ok(())
    }

    /// 记一件要送到另一个库的事，和这次写入一起生效。由 [`relay`](crate::relay) 送过去。
    pub fn post(
        &mut self,
        target: Target,
        kind: &str,
        body: &impl Serialize,
    ) -> Result<EventId, ServiceError> {
        let id = EventId::random();
        self.execute(
            "INSERT INTO outbox (id, target, kind, body) VALUES (?1, ?2, ?3, ?4)",
            params![id.to_string(), target.name(), kind, json(body)],
        )
        .map_err(not_written)?;
        Ok(id)
    }

    /// 带写号的一次写入：写过就原样返回当时的回执，参数不同就报错，都不会执行 `change`。
    /// 所以核对依据版本是 `change` 的事，一定排在判重之后。
    fn once(
        &mut self,
        write_id: WriteId,
        op: &Hash,
        change: &(dyn Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send),
    ) -> Result<Committed, ServiceError> {
        if let Some(receipt) = self.earlier(write_id, op)? {
            return Ok(Committed {
                receipt: Some(receipt),
                fresh: false,
            });
        }
        change(self)?;
        let receipt = WriteReceipt {
            write_id,
            changed: self.changed.clone(),
        };
        self.execute(
            "INSERT INTO writes (id, op, receipt) VALUES (?1, ?2, ?3)",
            params![write_id.to_string(), op, json(&receipt)],
        )
        .map_err(not_written)?;
        Ok(Committed {
            receipt: Some(receipt),
            fresh: true,
        })
    }

    fn earlier(&self, write_id: WriteId, op: &Hash) -> Result<Option<WriteReceipt>, ServiceError> {
        let found: Option<(Hash, String)> = self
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
        if earlier != *op {
            return Err(ErrorKind::WriteIdReused(WriteIdReused::DifferentParams).into());
        }
        // 写过，但读不懂当时的回执：不能当成没写过。
        serde_json::from_str(&receipt)
            .map(Some)
            .map_err(|_| ErrorKind::StorageFailed(StorageFailed::UnknownFormat).into())
    }
}

/// 一件事送到哪个库。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Target {
    Library,
    Book(BookId),
}

impl Target {
    pub(crate) fn name(self) -> String {
        match self {
            Self::Library => "library".into(),
            Self::Book(book) => book.to_string(),
        }
    }
}

/// 一个分区现在的版本。还没写过的是 0。连接是哪个库的，就是哪个库的分区。
pub fn version(
    connection: &Connection,
    _book: impl Into<Option<BookId>>,
    area: Area,
) -> Result<DataVersion, ServiceError> {
    connection
        .query_row(
            "SELECT version FROM partition_versions WHERE area = ?1",
            [area_name(area)],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map(|version| DataVersion(version.unwrap_or(0) as u64))
        .map_err(unreadable)
}

/// 这个库的号。书库的就是书号。
pub fn identity(connection: &Connection) -> Result<String, ServiceError> {
    connection
        .query_row("SELECT id FROM store_identity", [], |row| row.get(0))
        .map_err(unreadable)
}

fn area_name(area: Area) -> &'static str {
    match area {
        Area::Text => "text",
        Area::Marks => "marks",
        Area::Versions => "versions",
        Area::Rules => "rules",
        Area::Catalog => "catalog",
        Area::Tasks => "tasks",
        Area::Findings => "findings",
        Area::Documents => "documents",
        Area::Settings => "settings",
        Area::Materials => "materials",
        Area::Skills => "skills",
        Area::Learning => "learning",
        Area::Talks => "talks",
    }
}

/// 写操作的参数摘要，判断同一个写号前后两次是不是同一件事。
fn op_hash(op: &impl Serialize) -> Hash {
    Digest::default().text(&json(op)).done()
}

fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("存库的类型都能写成 JSON")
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
