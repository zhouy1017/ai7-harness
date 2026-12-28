//! 按序号执行 `migrations/` 里的建表脚本：新建、升级，或者拒开。
//!
//! 升级的顺序：查磁盘、留副本并核完整、在一个事务里改完并核完整、提交。副本没写稳不动原库；
//! 提交以前任何一步断了，原库还是原来的样子，下次打开从头再来。
//!
//! 加脚本：序号接着最大的往后加，写进下面属于它的那个列表。已合入的脚本不再修改。

use std::{
    fs,
    path::{Path, PathBuf},
};

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};
use rusqlite::{
    Connection, OpenFlags, TransactionBehavior,
    backup::{Backup, StepResult},
    ffi, params,
};

use crate::{digest, files, history, not_written, title, unreadable};

/// 迁移前的副本，每个库留最近几份。
const KEPT_COPIES: usize = 3;
/// 留副本时一次抄多少页，抄一次报一次进度。
const COPY_PAGES: i32 = 1024;

/// 一种库文件：它的标记，和从头建起要依次执行的脚本。
pub struct Format {
    pub kind: &'static str,
    /// 写在文件头里，用来认出是不是这种库。
    pub application_id: i32,
    pub migrations: &'static [(u32, &'static str)],
}

macro_rules! migrations {
    ($($name:literal)+) => {
        &[$((number($name), include_str!(concat!("../../migrations/", $name, ".sql")))),+]
    };
}

/// 本社库。标记是 `AI7L`。
pub const LIBRARY: Format = Format {
    kind: "library",
    application_id: i32::from_be_bytes(*b"AI7L"),
    migrations: migrations! {
        "0001_common" "0002_library" "0003_rules" "0004_legacy" "0005_runs"
        "0011_titles_and_names" "0016_history_cleanup" "0018_library_filters"
        "0019_book_rounds" "0021_failure_counts" "0028_releases" "0029_accounts" "0030_task_list"
        "0031_materials" "0032_exemplars_and_evaluation" "0034_skill_uses_and_suggestions"
        "0035_learning" "0036_series" "0041_connections"
    },
};

/// 书库，每本书一个。标记是 `AI7B`。
pub const BOOK: Format = Format {
    kind: "book",
    application_id: i32::from_be_bytes(*b"AI7B"),
    migrations: migrations! {
        "0001_common" "0003_rules" "0004_legacy"
        "0006_manuscript" "0007_versions" "0008_marks" "0009_edits" "0010_exports"
        "0012_restores" "0013_mark_columns" "0014_edit_steps" "0015_export_ledger"
        "0016_history_cleanup" "0017_conflicts_and_shifts" "0020_version_marks"
        "0021_failure_counts" "0022_tasks" "0023_sends" "0024_results" "0025_findings"
        "0026_archive" "0027_documents"
        "0031_materials" "0033_document_shelves" "0034_skill_uses_and_suggestions"
        "0037_factcheck" "0038_returned" "0039_delivery" "0040_talks"
        "0042_archive_corrections"
    },
};

/// 文件名开头的四位序号。
const fn number(name: &str) -> u32 {
    let (name, mut at, mut number) = (name.as_bytes(), 0, 0);
    while at < 4 {
        assert!(name[at].is_ascii_digit());
        number = number * 10 + (name[at] - b'0') as u32;
        at += 1;
    }
    number
}

impl Format {
    /// 建到最新时的格式号，就是最后一个脚本的序号。
    pub fn latest(&self) -> u32 {
        self.migrations.last().expect("至少有一个脚本").0
    }
}

/// 升级走到了哪一步。给界面显示进度，也是强杀用例停下来的地方。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// 正在抄副本，抄了多少页、一共多少页。
    Copying { done: u32, total: u32 },
    /// 副本抄完、核过、写稳了，还叫临时的名字。
    CopyWritten,
    /// 副本换成了正式的名字。
    CopyKept,
    /// 执行完一个脚本，还没有提交。
    Applied(u32),
    /// 改完的库核过了，还没有提交。
    Checked,
    /// 已经是新格式。
    Committed,
}

/// 打开哪个文件，磁盘至少要留多少，副本放哪里。
pub struct Target<'a> {
    pub path: &'a Path,
    pub copies: &'a Path,
    pub low_water: u64,
}

/// 打开一个库的写连接，需要时新建或升级。
///
/// `create_as` 是新建时给它的号；不许新建时传 `None`，文件不在就报错。
pub fn open(
    target: &Target<'_>,
    format: &Format,
    create_as: Option<&str>,
    on: &mut dyn FnMut(Stage),
) -> Result<Connection, ServiceError> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    match (found(target.path, format)?, create_as) {
        (Found::Nothing, Some(id)) => {
            let flags = flags | OpenFlags::SQLITE_OPEN_CREATE;
            let mut connection =
                Connection::open_with_flags(target.path, flags).map_err(unreadable)?;
            configure(&connection).map_err(unreadable)?;
            create(&mut connection, format, id).map_err(not_written)?;
            // 新文件的名字也要落盘。
            files::sync_dir(target.path.parent().expect("库都在某个目录里"))
                .map_err(files::failed)?;
            Ok(connection)
        }
        (Found::Nothing, None) => Err(ErrorKind::StorageFailed(StorageFailed::Unreadable).into()),
        (Found::Version(version), _) => {
            let mut connection =
                Connection::open_with_flags(target.path, flags).map_err(unreadable)?;
            configure(&connection).map_err(unreadable)?;
            if version < format.latest() {
                upgrade(&mut connection, target, format, version, on)?;
            }
            Ok(connection)
        }
    }
}

/// 写连接的设置。都不存在库里，每条写连接都要设。
fn configure(connection: &Connection) -> rusqlite::Result<()> {
    digest::register(connection)?;
    title::register(connection)?;
    // 每次提交都落到盘上才返回。Mac 上普通的同步只到硬盘缓存，`fullfsync` 那两项让它真正写到盘上；
    // 别的系统上能设能读，不起作用。
    connection.execute_batch(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;
         PRAGMA fullfsync = ON; PRAGMA checkpoint_fullfsync = ON;
         PRAGMA journal_size_limit = 67108864;",
    )
}

enum Found {
    Nothing,
    Version(u32),
}

/// 只读着看一眼是什么。不是我们的、比我们新的，一个字节也不动。
fn found(path: &Path, format: &Format) -> Result<Found, ServiceError> {
    if !path.exists() {
        return Ok(Found::Nothing);
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let (application_id, version, tables): (i32, u32, i64) =
        Connection::open_with_flags(path, flags)
            .and_then(|connection| {
                connection.query_row(
                    "SELECT (SELECT application_id FROM pragma_application_id),
                            (SELECT user_version FROM pragma_user_version),
                            (SELECT count(*) FROM sqlite_schema)",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
            })
            .map_err(unreadable)?;
    let supported = format.latest();
    match (application_id, version, tables) {
        // 建到一半断了：建表在一个事务里，所以里面什么也没有。
        (0, 0, 0) => Ok(Found::Nothing),
        (id, _, _) if id != format.application_id => {
            Err(ErrorKind::StorageFailed(StorageFailed::UnknownFormat).into())
        }
        (_, found, _) if found > supported => {
            Err(ErrorKind::StorageFailed(StorageFailed::NewerFormat { found, supported }).into())
        }
        (_, found, _) => Ok(Found::Version(found)),
    }
}

fn create(connection: &mut Connection, format: &Format, id: &str) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for (_, sql) in format.migrations {
        transaction.execute_batch(sql)?;
    }
    transaction.execute(
        "INSERT INTO store_identity (only, id, kind) VALUES (1, ?1, ?2)",
        params![id, format.kind],
    )?;
    transaction.pragma_update(None, "application_id", format.application_id)?;
    transaction.pragma_update(None, "user_version", format.latest())?;
    transaction.commit()
}

fn upgrade(
    connection: &mut Connection,
    target: &Target<'_>,
    format: &Format,
    from: u32,
    on: &mut dyn FnMut(Stage),
) -> Result<(), ServiceError> {
    let cannot = |detail: Option<String>| ServiceError {
        detail,
        ..ErrorKind::StorageFailed(StorageFailed::UpgradeFailed).into()
    };
    let sql_failed = |error| cannot(unreadable(error).detail);
    let file_failed = |error| cannot(files::failed(error).detail);

    fs::create_dir_all(target.copies).map_err(file_failed)?;
    // 副本一份，改的时候日志里最多再有一份。
    let mut log = target.path.as_os_str().to_owned();
    log.push("-wal");
    let size: u64 = [target.path, Path::new(&log)]
        .iter()
        .filter_map(|path| fs::metadata(path).ok())
        .map(|file| file.len())
        .sum();
    let needed = (2 * size).saturating_add(target.low_water);
    let free = files::free_space(target.copies).map_err(file_failed)?;
    if free < needed {
        return Err(ErrorKind::StorageFailed(StorageFailed::UpgradeNeedsSpace {
            free_mb: files::megabytes(free),
            needed_mb: files::megabytes(needed),
        })
        .into());
    }

    // 这时只有我们开着这个库。先记再抄，两边就都有。
    history::last_seq(connection)
        .and_then(|seq| history::note_copy(connection, seq))
        .map_err(sql_failed)?;
    let copy = Copy::of(target, from);
    copy.write(connection, on).map_err(sql_failed)?;
    files::sync(&copy.temporary).map_err(file_failed)?;
    on(Stage::CopyWritten);
    files::put_in_place(&copy.temporary, &copy.kept).map_err(file_failed)?;
    on(Stage::CopyKept);

    // 重建表的脚本要先关外键。这一项在事务里改不了，提交前另外查。
    connection
        .pragma_update(None, "foreign_keys", false)
        .and_then(|()| {
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            for (number, sql) in format
                .migrations
                .iter()
                .filter(|(number, _)| *number > from)
            {
                transaction.execute_batch(sql)?;
                on(Stage::Applied(*number));
            }
            transaction.pragma_update(None, "user_version", format.latest())?;
            check(&transaction)?;
            on(Stage::Checked);
            transaction.commit()?;
            on(Stage::Committed);
            connection.pragma_update(None, "foreign_keys", true)
        })
        .map_err(sql_failed)?;
    // 旧副本删不掉不影响使用，下次升级再删。
    let _ = copy.prune();
    Ok(())
}

/// 整库核一遍：页面、索引、外键。有问题就报“损坏”。
pub fn check(connection: &Connection) -> rusqlite::Result<()> {
    let pages: String = connection.query_row("PRAGMA integrity_check(1)", [], |row| row.get(0))?;
    let strays: i64 =
        connection.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })?;
    if pages != "ok" || strays > 0 {
        return Err(sqlite_error(ffi::SQLITE_CORRUPT));
    }
    Ok(())
}

fn sqlite_error(code: i32) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(ffi::Error::new(code), None)
}

/// 迁移前的副本，名字是“库名.v原来的格式号”。
struct Copy<'a> {
    folder: &'a Path,
    prefix: String,
    temporary: PathBuf,
    kept: PathBuf,
}

impl<'a> Copy<'a> {
    fn of(target: &Target<'a>, from: u32) -> Self {
        let library = target.path.file_stem().unwrap_or_default();
        let prefix = format!("{}.v", library.to_string_lossy());
        Self {
            folder: target.copies,
            temporary: target.copies.join(format!("{prefix}{from}.new")),
            kept: target.copies.join(format!("{prefix}{from}.sqlite")),
            prefix,
        }
    }

    /// 抄一份并核完整。上次断在半路的先删掉。
    fn write(&self, from: &Connection, on: &mut dyn FnMut(Stage)) -> rusqlite::Result<()> {
        let name = self.temporary.to_string_lossy();
        for left in ["", "-journal", "-wal", "-shm"] {
            let _ = files::remove(Path::new(&format!("{name}{left}")));
        }
        let mut copy = Connection::open(&self.temporary)?;
        let backup = Backup::new(from, &mut copy)?;
        loop {
            let step = backup.step(COPY_PAGES)?;
            let progress = backup.progress();
            on(Stage::Copying {
                done: (progress.pagecount - progress.remaining) as u32,
                total: progress.pagecount as u32,
            });
            match step {
                StepResult::Done => break,
                StepResult::More => {}
                // 数据目录归我们一家用，不该有别人占着。
                _ => return Err(sqlite_error(ffi::SQLITE_BUSY)),
            }
        }
        drop(backup);
        // 副本只有一个文件，不带日志。
        copy.pragma_update(None, "journal_mode", "DELETE")?;
        check(&copy)
    }

    fn prune(&self) -> std::io::Result<()> {
        let mut copies: Vec<(u32, PathBuf)> = fs::read_dir(self.folder)?
            .filter_map(|entry| {
                let path = entry.ok()?.path();
                let name = path.file_name()?.to_str()?;
                let version = name.strip_prefix(&self.prefix)?.strip_suffix(".sqlite")?;
                Some((version.parse().ok()?, path))
            })
            .collect();
        copies.sort();
        copies.reverse();
        for (_, old) in copies.iter().skip(KEPT_COPIES) {
            files::remove(old)?;
        }
        Ok(())
    }
}
