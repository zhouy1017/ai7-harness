//! 取快照，在临时目录里做出要装包的库。

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use ai7_protocol::{error::ServiceError, ids::BookId};
use rusqlite::{
    Connection, OpenFlags,
    backup::{Backup, StepResult},
    params_from_iter,
    types::Value,
};

use super::{Included, LEGACY_DIR, Omitted, On, Scope, Step, book_missing, no_such_book, report};
use crate::{
    digest, files, history,
    migrate::{self, BOOK, Format, LIBRARY, Target},
    not_written, parse,
    shelf::Shelf,
    unreadable,
};

/// 本社库里的一张表进哪种包。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InPackage {
    /// 整库包带全部；单书包只带属于这本书的行，括号里是条件，`?1` 是书号。
    ByBook(&'static str),
    /// 整库包带全部（`settings` 去掉只留本机的行），单书包不带。
    LibraryOnly,
    /// 哪种包都不带。
    Never,
}

/// 单书包里“属于这本书的记录号”。删掉的作者关系认不出是哪本书的（来历里没存内容），带不上。
macro_rules! mine {
    () => {
        "(SELECT ?1
          UNION SELECT series FROM books WHERE id = ?1 AND series IS NOT NULL
          UNION SELECT id FROM book_people WHERE book = ?1
          UNION SELECT person FROM book_people WHERE book = ?1
          UNION SELECT id FROM book_credits WHERE book = ?1
          UNION SELECT record FROM record_history
              WHERE kind = 'book_credit' AND json_extract(content, '$.book') = ?1)"
    };
}

/// 本社库的每一张表。加了表不写进这里，测试会失败。
///
/// 次序就是单书包往新库里插行的次序。
pub const LIBRARY_TABLES: &[(&str, InPackage)] = &[
    ("store_identity", InPackage::ByBook("?1 IS NOT NULL")),
    ("partition_versions", InPackage::ByBook("?1 IS NOT NULL")),
    ("copy_points", InPackage::ByBook("?1 IS NOT NULL")),
    (
        "series",
        InPackage::ByBook("id IN (SELECT series FROM books WHERE id = ?1)"),
    ),
    ("books", InPackage::ByBook("id = ?1")),
    ("series_changes", InPackage::ByBook("book = ?1")),
    (
        "people",
        InPackage::ByBook("id IN (SELECT person FROM book_people WHERE book = ?1)"),
    ),
    ("book_people", InPackage::ByBook("book = ?1")),
    ("book_credits", InPackage::ByBook("book = ?1")),
    ("original_uses", InPackage::ByBook("book = ?1")),
    (
        "record_history",
        InPackage::ByBook(concat!("record IN ", mine!())),
    ),
    (
        "tombstones",
        InPackage::ByBook(concat!("record IN ", mine!())),
    ),
    (
        "legacy_objects",
        InPackage::ByBook(concat!("record IN ", mine!())),
    ),
    (
        "legacy_sources",
        InPackage::ByBook(concat!(
            "id IN (SELECT source FROM legacy_objects WHERE record IN ",
            mine!(),
            ")"
        )),
    ),
    ("outbox", InPackage::ByBook("target = ?1")),
    ("applied_events", InPackage::ByBook("source = ?1")),
    // 导完了哪些类是整库的事，带上会让另一台电脑以为别的书也导过了。
    ("legacy_domains", InPackage::LibraryOnly),
    // 回执里有别的书的号。
    ("writes", InPackage::LibraryOnly),
    ("dropped_writes", InPackage::LibraryOnly),
    ("rules", InPackage::LibraryOnly),
    ("word_lists", InPackage::LibraryOnly),
    ("word_list_versions", InPackage::LibraryOnly),
    ("word_list_entries", InPackage::LibraryOnly),
    ("settings", InPackage::LibraryOnly),
    ("service_runs", InPackage::Never),
];

/// 书库的每一张表。书库里只有这一本书，两种包都整个带上。
/// 加了表要在这里写一笔：想清楚它里面会不会有别的书的东西、要不要留在本机。
pub const BOOK_TABLES: &[&str] = &[
    "store_identity",
    "writes",
    "partition_versions",
    "record_history",
    "tombstones",
    "copy_points",
    "outbox",
    "applied_events",
    "dropped_writes",
    "rules",
    "legacy_objects",
    "legacy_domains",
    "manuscripts",
    "paragraphs",
    "retired_paragraphs",
    "chapters",
    "seams",
    "briefs",
    "paragraph_contents",
    "chapter_lists",
    "chapter_list_items",
    "versions",
    "version_chapters",
    "sources",
    "rounds",
    "round_paragraphs",
    "final_versions",
    "marks",
    "mark_decisions",
    "mark_replies",
    "edits",
    "edit_steps",
    "exports",
    "export_entries",
];

/// 一页抄多少，抄一次问一次要不要取消。
const COPY_PAGES: i32 = 1024;

/// 要装包的东西。
pub(super) struct Staged {
    pub scope: Scope,
    pub books: Vec<Included>,
    pub omitted: Vec<Omitted>,
    /// 包里的名字和现在文件在哪，按包里的次序。
    pub files: Vec<(String, PathBuf)>,
    /// 快照时各个原库的来历写到了第几行。`None` 是本社库。
    sources: Vec<(Option<BookId>, i64)>,
}

impl Staged {
    /// 在原库里记下“这一份抄出去了”。
    pub(super) fn note_in_sources(&self, shelf: &Shelf) -> Result<(), ServiceError> {
        for &(book, seq) in &self.sources {
            let Some(book) = book else {
                shelf
                    .library()
                    .finish(move |write| history::note_copy(write, seq).map_err(not_written))?;
                continue;
            };
            // 不为记这一行给每本书开一个写线程、一直开着。单独一条语句，和写线程排队。
            book_missing(book, shelf.dir())?;
            open(&shelf.dir().book(book), OpenFlags::SQLITE_OPEN_READ_WRITE)
                .and_then(|connection| {
                    connection.execute_batch(
                        "PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;
                         PRAGMA checkpoint_fullfsync = ON;",
                    )?;
                    history::note_copy(&connection, seq)
                })
                .map_err(not_written)?;
        }
        Ok(())
    }
}

/// 一个库在某一时点的样子。连接开着读事务。
struct Snapshot {
    connection: Connection,
    path: PathBuf,
    seq: i64,
}

fn open(path: &Path, access: OpenFlags) -> rusqlite::Result<Connection> {
    let connection = Connection::open_with_flags(path, access | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    connection.busy_timeout(Duration::from_secs(30))?;
    Ok(connection)
}

fn snapshot(path: PathBuf, format: &Format) -> Result<Snapshot, ServiceError> {
    let connection = open(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(unreadable)?;
    // 事务里第一次读的时候定下快照。
    connection.execute_batch("BEGIN").map_err(unreadable)?;
    let (application_id, version): (i32, u32) = connection
        .query_row(
            "SELECT (SELECT application_id FROM pragma_application_id),
                    (SELECT user_version FROM pragma_user_version)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(unreadable)?;
    super::package::known_format(application_id, version, format)?;
    let seq = history::last_seq(&connection).map_err(unreadable)?;
    Ok(Snapshot {
        connection,
        path,
        seq,
    })
}

/// 取快照，做出临时副本。`destination` 是包要写到的目录，用来先查空间。
pub(super) fn take(
    shelf: &Shelf,
    data: &Path,
    scope: Scope,
    staging: &Path,
    destination: &Path,
    on: &mut On<'_>,
) -> Result<Staged, ServiceError> {
    let dir = shelf.dir();
    // 占住本社库的写锁，各个读事务开好就放开。这中间编辑书稿不受影响。
    let lock = open(&dir.library(), OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(not_written)?;
    lock.execute_batch("BEGIN IMMEDIATE").map_err(not_written)?;
    let library = snapshot(dir.library(), &LIBRARY)?;
    let only = match scope {
        Scope::Library => None,
        Scope::Book { book } => Some(book.to_string()),
    };
    let listed: Vec<(String, String, String)> = library
        .connection
        .prepare(
            "SELECT id, title, state FROM books
             WHERE state <> 'preparing' AND (?1 IS NULL OR id = ?1) ORDER BY id",
        )
        .and_then(|mut query| {
            query
                .query_map([&only], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect()
        })
        .map_err(unreadable)?;
    if only.is_some() && listed.is_empty() {
        return Err(no_such_book());
    }
    let mut books = Vec::new();
    let mut snapshots = Vec::new();
    for (id, title, state) in listed {
        let id: BookId = parse(&id)?;
        book_missing(id, dir)?;
        let book = snapshot(dir.book(id), &BOOK)?;
        // 文件被换过名字，里面是另一本书：不能装进这本书的包。
        if crate::queue::identity(&book.connection)? != id.to_string() {
            return Err(ai7_protocol::error::ErrorKind::StorageFailed(
                ai7_protocol::error::StorageFailed::UnknownFormat,
            )
            .into());
        }
        books.push(Included { id, title, state });
        snapshots.push((id, book));
    }
    drop(lock);
    report(on, Step::Snapshot)?;

    let originals = originals(dir, &library.connection, only.as_deref(), &snapshots)?;
    let legacy = match scope {
        Scope::Library => legacy(data)?,
        Scope::Book { .. } => Vec::new(),
    };

    // 临时副本和压缩数据库时各占一份；包里最多和原文件一样大。
    let databases: u64 = std::iter::once(&library)
        .chain(snapshots.iter().map(|(_, book)| book))
        .map(|one| size_with_log(&one.path))
        .sum();
    let others: u64 = originals
        .iter()
        .chain(&legacy)
        .map(|(_, path)| fs::metadata(path).map_or(0, |file| file.len()))
        .sum();
    dir.check_room(2 * databases)?;
    files::check_room(destination, databases + others)?;

    let total = 1 + snapshots.len() as u32;
    let mut files = Vec::new();
    let mut sources = vec![(None, library.seq)];
    let staged = staging.join("library.sqlite");
    match only.as_deref() {
        None => whole_library(&library, &staged, on, total)?,
        Some(book) => one_book(&library, book, staging, &staged, on)?,
    }
    files.push(("library.sqlite".to_owned(), staged));
    report(on, Step::Copied { done: 1, total })?;

    fs::create_dir(staging.join("books")).map_err(files::failed)?;
    for (done, (id, book)) in (2..).zip(snapshots) {
        let name = format!("books/{id}.sqlite");
        let staged = staging.join("books").join(format!("{id}.sqlite"));
        let copy = copy(
            &book,
            &staged,
            on,
            Step::Copied {
                done: done - 1,
                total,
            },
        )?;
        finish(copy, book.seq)?;
        files.push((name, staged));
        sources.push((Some(id), book.seq));
        report(on, Step::Copied { done, total })?;
    }
    files.extend(originals);
    files.extend(legacy);

    Ok(Staged {
        scope,
        books,
        omitted: match scope {
            Scope::Library => vec![Omitted::LocalSettings, Omitted::ServiceRuns],
            Scope::Book { .. } => vec![
                Omitted::LocalSettings,
                Omitted::ServiceRuns,
                Omitted::LegacyOriginals,
                Omitted::SharedLibrary,
            ],
        },
        files,
        sources,
    })
}

fn size_with_log(path: &Path) -> u64 {
    let mut log = path.as_os_str().to_owned();
    log.push("-wal");
    [path, Path::new(&log)]
        .iter()
        .filter_map(|path| fs::metadata(path).ok())
        .map(|file| file.len())
        .sum()
}

/// 从快照抄成一个文件。读事务开着，别处的写入不会让它重来。
fn copy(
    from: &Snapshot,
    to: &Path,
    on: &mut On<'_>,
    progress: Step,
) -> Result<Connection, ServiceError> {
    let mut copy = Connection::open(to).map_err(not_written)?;
    let backup = Backup::new(&from.connection, &mut copy).map_err(not_written)?;
    loop {
        match backup.step(COPY_PAGES).map_err(not_written)? {
            StepResult::Done => break,
            StepResult::More => report(on, progress)?,
            // 快照上读，临时文件只有我们在写，不该忙。
            _ => return Err(files::failed(std::io::ErrorKind::ResourceBusy.into())),
        }
    }
    drop(backup);
    // 包里的库只有一个文件，不带日志。
    copy.pragma_update(None, "journal_mode", "DELETE")
        .map_err(not_written)?;
    Ok(copy)
}

/// 记下来历写到哪里，清掉删过的内容占的空页，核完整，关掉。
fn finish(copy: Connection, seq: i64) -> Result<(), ServiceError> {
    history::note_copy(&copy, seq)
        .and_then(|()| copy.execute_batch("VACUUM"))
        .and_then(|()| migrate::check(&copy))
        .map_err(not_written)?;
    copy.close().map_err(|(_, error)| not_written(error))
}

fn whole_library(
    library: &Snapshot,
    to: &Path,
    on: &mut On<'_>,
    total: u32,
) -> Result<(), ServiceError> {
    let copy = copy(library, to, on, Step::Copied { done: 0, total })?;
    digest::register(&copy).map_err(not_written)?;
    // 没建完的书没有书库文件，它的登记不带走。
    copy.execute_batch(
        "PRAGMA foreign_keys = ON;
         DELETE FROM service_runs;
         DELETE FROM settings WHERE local = 1;
         DELETE FROM books WHERE state = 'preparing';",
    )
    .map_err(not_written)?;
    finish(copy, library.seq)
}

/// 新建一个本社库，只把这本书的行一条一条放进去。
///
/// 不抄整库再删：删掉的行会在空页里留下别的书的字。
fn one_book(
    library: &Snapshot,
    book: &str,
    staging: &Path,
    to: &Path,
    on: &mut On<'_>,
) -> Result<(), ServiceError> {
    let id: String = crate::queue::identity(&library.connection)?;
    let target = Target {
        path: to,
        copies: staging,
        low_water: 0,
    };
    let mut copy = migrate::open(&target, &LIBRARY, Some(&id), &mut |_| {})?;
    copy.execute_batch("PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = OFF;")
        .map_err(not_written)?;
    let transaction = copy.transaction().map_err(not_written)?;
    // 行要原样放进去，版次和来历不能让触发器重算。插完照原样装回去。
    let triggers: Vec<(String, String)> = transaction
        .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'")
        .and_then(|mut query| {
            query
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect()
        })
        .map_err(not_written)?;
    for (name, _) in &triggers {
        transaction
            .execute_batch(&format!("DROP TRIGGER \"{name}\""))
            .map_err(not_written)?;
    }
    transaction
        .execute_batch("DELETE FROM store_identity")
        .map_err(not_written)?;
    for &(table, rule) in LIBRARY_TABLES {
        let InPackage::ByBook(condition) = rule else {
            continue;
        };
        let mut read = library
            .connection
            .prepare(&format!("SELECT * FROM {table} WHERE {condition}"))
            .map_err(unreadable)?;
        let columns = read.column_count();
        let insert = format!(
            "INSERT INTO {table} ({}) VALUES ({})",
            read.column_names().collect::<Vec<_>>().join(", "),
            vec!["?"; columns].join(", ")
        );
        let mut rows = read.query([book]).map_err(unreadable)?;
        while let Some(row) = rows.next().map_err(unreadable)? {
            let values: Vec<Value> = (0..columns)
                .map(|at| row.get(at))
                .collect::<rusqlite::Result<_>>()
                .map_err(unreadable)?;
            transaction
                .execute(&insert, params_from_iter(values))
                .map_err(not_written)?;
        }
        report(on, Step::Copied { done: 0, total: 2 })?;
    }
    for (_, sql) in &triggers {
        transaction.execute_batch(sql).map_err(not_written)?;
    }
    transaction.commit().map_err(not_written)?;
    finish(copy, library.seq)
}

/// 要带的 Word 原件。书库里记着用过的一定要在；只在本社库登记、文件还没放好的跳过。
fn originals(
    dir: &crate::queue::DataDir,
    library: &Connection,
    only: Option<&str>,
    books: &[(BookId, Snapshot)],
) -> Result<Vec<(String, PathBuf)>, ServiceError> {
    let hashes = |connection: &Connection, sql: &str, book: Option<&str>| {
        connection.prepare(sql).and_then(|mut query| {
            let params = params_from_iter(book);
            query
                .query_map(params, |row| row.get::<_, digest::Hash>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
    };
    let mut wanted = std::collections::BTreeMap::new();
    let registered = match only {
        None => {
            "SELECT original FROM original_uses JOIN books ON books.id = original_uses.book
                 WHERE books.state <> 'preparing'"
        }
        Some(_) => "SELECT original FROM original_uses WHERE book = ?1",
    };
    for hash in hashes(library, registered, only).map_err(unreadable)? {
        wanted.insert(hash, false);
    }
    for (_, book) in books {
        let used = "SELECT original FROM sources
                    UNION SELECT converted FROM sources WHERE converted IS NOT NULL";
        for hash in hashes(&book.connection, used, None).map_err(unreadable)? {
            wanted.insert(hash, true);
        }
    }
    Ok(wanted
        .into_iter()
        .filter_map(|(hash, needed)| {
            let path = dir.original(&hash);
            (needed || path.is_file()).then(|| {
                let name = path.file_name().expect("原件有名字").to_string_lossy();
                (format!("originals/{name}"), path.clone())
            })
        })
        .collect())
}

/// `legacy/` 里的全部文件。链接不跟：它可能指到任何地方。
fn legacy(data: &Path) -> Result<Vec<(String, PathBuf)>, ServiceError> {
    let mut found = Vec::new();
    let mut folders = vec![(LEGACY_DIR.to_owned(), data.join(LEGACY_DIR))];
    while let Some((name, folder)) = folders.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(files::failed(error)),
        };
        for entry in entries {
            let entry = entry.map_err(files::failed)?;
            let kind = entry.file_type().map_err(files::failed)?;
            let child = entry
                .file_name()
                .into_string()
                .ok()
                .filter(|child| super::package::portable(child))
                .ok_or_else(|| files::failed(std::io::ErrorKind::InvalidFilename.into()))?;
            let name = format!("{name}/{child}");
            if kind.is_dir() {
                folders.push((name, entry.path()));
            } else if kind.is_file() {
                found.push((name, entry.path()));
            } else {
                return Err(files::failed(std::io::ErrorKind::InvalidInput.into()));
            }
        }
    }
    found.sort();
    Ok(found)
}
