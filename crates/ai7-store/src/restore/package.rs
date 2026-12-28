//! 打开一个备份包：核对整包，解到数据目录里，再核每个库。包里的东西一概不当真。

use std::{
    fs,
    ops::ControlFlow,
    path::{Path, PathBuf},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, PackageId},
    ops::backup::BackupBook,
};
use rusqlite::{Connection, OpenFlags};

use super::{On, Step, data_folder, report};
use crate::{
    backup::{self, Manifest, Scope},
    digest, files, house,
    migrate::{self, BOOK, Format, LIBRARY, Stage, Target},
    shelf::Shelf,
    title,
};

/// 打开着的一个备份包。丢掉它就清掉解出来的临时文件。
pub struct Package {
    pub(super) id: PackageId,
    pub(super) folder: PathBuf,
    pub(super) manifest: Manifest,
}

impl Drop for Package {
    fn drop(&mut self) {
        // 删不掉不要紧，下次启动时删。
        let _ = files::remove_folder(&self.folder);
    }
}

impl Package {
    /// 打开。整包核对过、里面的库也核过才返回；旧格式的库在临时目录里升级好。现在的库不动。
    pub fn open(
        shelf: &Shelf,
        file: &Path,
        id: PackageId,
        on: &mut On<'_>,
    ) -> Result<Self, ServiceError> {
        let data = data_folder(shelf.dir());
        check_path(&data)?;
        // 先看是不是备份包，不是的话什么也不用建。
        let manifest = backup::read_manifest(file).map_err(bad_package)?;
        let packages = data.join("packages");
        fs::create_dir_all(&packages).map_err(files::package_failed)?;
        let folder = packages.join(id.to_string());
        files::remove_folder(&folder)
            .and_then(|()| fs::create_dir(&folder))
            .map_err(files::package_failed)?;
        let mut package = Self {
            id,
            folder,
            manifest,
        };
        let unpacked = package.folder.join("files");
        for entry in &package.manifest.entries {
            check_path(&data.join(&entry.path))?;
            check_path(&unpacked.join(&entry.path))?;
        }
        let mut stopped = false;
        package.manifest = backup::unpack(file, &unpacked, &mut |step| {
            let step = match step {
                backup::Step::Checked { done, total } => Step::Checking { done, total },
                backup::Step::Packed { done, total } => Step::Unpacking { done, total },
                _ => return ControlFlow::Continue(()),
            };
            let go = on(step);
            stopped |= go.is_break();
            go
        })
        .map_err(|error| if stopped { error } else { bad_package(error) })?;
        package.check_databases(on)?;
        Ok(package)
    }

    pub(super) fn files(&self) -> PathBuf {
        self.folder.join("files")
    }

    pub(super) fn library(&self) -> PathBuf {
        self.files().join("library.sqlite")
    }

    pub(super) fn book(&self, book: BookId) -> PathBuf {
        self.files().join("books").join(format!("{book}.sqlite"))
    }

    /// 带着书库的每一本，连同清单的 `books` 里不列的本社那一本。
    pub(super) fn books(&self) -> Vec<BackupBook> {
        let listed = self.manifest.books.iter().map(|book| BackupBook {
            id: book.id,
            title: book.title.clone(),
        });
        let file = format!("books/{}.sqlite", BookId::HOUSE);
        let mut entries = self.manifest.entries.iter();
        let house = entries.any(|entry| entry.path == file).then(|| BackupBook {
            id: BookId::HOUSE,
            title: house::TITLE.into(),
        });
        listed.chain(house).collect()
    }

    fn check_databases(&self, on: &mut On<'_>) -> Result<(), ServiceError> {
        check_database(&self.library(), &LIBRARY, None).map_err(bad_package)?;
        upgrade(&self.library(), &LIBRARY, &self.folder, on)?;
        let house = BookId::HOUSE.to_string();
        let listed = || -> rusqlite::Result<(Vec<String>, bool, bool)> {
            let library = read_only(&self.library())?;
            let listed = library
                .prepare("SELECT id FROM books WHERE state IN ('ready', 'removed')")?
                .query_map([], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let (kept, misplaced) = library.query_row(
                "SELECT count(*) FILTER (WHERE id = ?1) > 0,
                     count(*) FILTER (WHERE (id = ?1) <> (state = 'house')) > 0 FROM books",
                [&house],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            Ok((listed, kept, misplaced))
        };
        let (listed, kept, misplaced) = listed().map_err(|_| damaged("cannot list books"))?;
        let books = self.books();
        // 本社那一本：登记着就要带着文件，或者写明缺了；没有登记的，也不能多出一个文件。冒充它的、
        // 把它当成普通的书列出来的都不收。
        let mut told = books
            .iter()
            .map(|book| book.id)
            .chain(self.missing_books().map(|book| book.id));
        if misplaced || kept != told.any(|book| book == BookId::HOUSE) {
            return Err(damaged("the house book is not what the catalog says"));
        }
        // 书目多列了书、清单又没说它缺：换上去以后，书库里会有一本打不开的书。
        let explained = |id: &String| {
            let packed = self.manifest.books.iter().map(|book| book.id);
            let missing = self.missing_books().map(|book| book.id);
            packed.chain(missing).any(|book| book.to_string() == *id)
        };
        if !listed.iter().all(explained) {
            return Err(damaged(
                "the catalog lists a book the package does not have",
            ));
        }
        let total = books.len() as u32;
        for (done, book) in (0..).zip(&books) {
            report(on, Step::Checking { done, total })?;
            // 书库有、书目里没有的书，换上去以后谁也看不见它。
            if book.id != BookId::HOUSE && !listed.contains(&book.id.to_string()) {
                return Err(damaged("a book is not in the catalog"));
            }
            let path = self.book(book.id);
            check_database(&path, &BOOK, Some(book.id)).map_err(bad_package)?;
            upgrade(&path, &BOOK, &self.folder, on)?;
        }
        if let Scope::Book { .. } = self.manifest.scope
            && listed.len() != 1
        {
            return Err(damaged("a single book package lists other books"));
        }
        Ok(())
    }
}

pub(super) fn read_only(path: &Path) -> rusqlite::Result<Connection> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.execute_batch("PRAGMA trusted_schema = OFF")?;
    Ok(connection)
}

/// 一个库是不是本软件写的那种：格式号不比程序新，表、索引、触发器和从头建出来的一字不差，
/// 书库里记的书号对得上，完整性检查通过。结构对得上，打开和写它时就不会执行别人塞进来的语句。
fn check_database(path: &Path, format: &Format, book: Option<BookId>) -> Result<(), ServiceError> {
    let sql = |_| damaged("cannot read a database");
    let found = read_only(path).map_err(sql)?;
    let (application_id, version): (i32, u32) = found
        .query_row(
            "SELECT (SELECT application_id FROM pragma_application_id),
                    (SELECT user_version FROM pragma_user_version)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(sql)?;
    if application_id != format.application_id {
        return Err(damaged("not our database"));
    }
    if version > format.latest() {
        return Err(ErrorKind::StorageFailed(StorageFailed::NewerFormat {
            found: version,
            supported: format.latest(),
        })
        .into());
    }
    let reference = reference(format, version).map_err(sql)?;
    if schema(&found).map_err(sql)? != schema(&reference).map_err(sql)? {
        return Err(damaged("unexpected schema"));
    }
    digest::register(&found).map_err(sql)?;
    title::register(&found).map_err(sql)?;
    migrate::check(&found).map_err(sql)?;
    if let Some(book) = book {
        let inside: String = found
            .query_row("SELECT id FROM store_identity", [], |row| row.get(0))
            .map_err(sql)?;
        if inside != book.to_string() {
            return Err(damaged("a book file holds another book"));
        }
    }
    Ok(())
}

fn reference(format: &Format, version: u32) -> rusqlite::Result<Connection> {
    let connection = Connection::open_in_memory()?;
    digest::register(&connection)?;
    title::register(&connection)?;
    for (number, sql) in format.migrations {
        if *number <= version {
            connection.execute_batch(sql)?;
        }
    }
    Ok(connection)
}

fn schema(connection: &Connection) -> rusqlite::Result<Vec<(String, String, Option<String>)>> {
    connection
        .prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect()
}

/// 把一个临时的库升到现在的格式，进度照报。已经是现在的格式就不动。
pub(super) fn upgrade(
    path: &Path,
    format: &Format,
    work: &Path,
    on: &mut On<'_>,
) -> Result<(), ServiceError> {
    let target = Target {
        path,
        copies: &work.join("copies"),
        low_water: 0,
    };
    let mut stopped = None;
    let connection = migrate::open(&target, format, None, &mut |stage| {
        if let Stage::Copying { done, total } = stage
            && let Err(error) = report(on, Step::Upgrading { done, total })
        {
            stopped = Some(error);
        }
    })?;
    connection
        .close()
        .map_err(|(_, error)| crate::not_written(error))?;
    let _ = files::remove_folder(&work.join("copies"));
    stopped.map_or(Ok(()), Err)
}

/// 读包时出的错，一律说是包的问题，不能让编辑以为现在的库坏了。
fn bad_package(error: ServiceError) -> ServiceError {
    match error.kind {
        ErrorKind::StorageFailed(StorageFailed::Unreadable | StorageFailed::UnknownFormat) => {
            ServiceError {
                detail: error.detail,
                ..ErrorKind::StorageFailed(StorageFailed::PackageDamaged).into()
            }
        }
        _ => error,
    }
}

pub(super) fn damaged(what: &str) -> ServiceError {
    ServiceError {
        detail: Some(format!("backup package: {what}")),
        ..ErrorKind::StorageFailed(StorageFailed::PackageDamaged).into()
    }
}

fn check_path(path: &Path) -> Result<(), ServiceError> {
    // 换下来的那一份放得更深一些。
    let mut longest = path.as_os_str().to_owned();
    longest.push("/backups/before-0000000000-1/files");
    files::check_length(Path::new(&longest))
}
