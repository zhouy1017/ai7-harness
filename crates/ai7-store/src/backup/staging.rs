//! 取快照，在临时目录里做出要装包的库。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::BookId,
};
use rusqlite::{
    Connection, OpenFlags,
    backup::{Backup, StepResult},
    params, params_from_iter,
    types::Value,
};

use super::{
    Damage, Included, LEGACY_DIR, Omitted, On, Scope, Step, Titled, Why, no_such_book, report,
};
use crate::{
    digest, files, history,
    migrate::{self, BOOK, Format, LIBRARY, Target},
    not_written, parse,
    queue::DataDir,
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
    (
        "person_former_names",
        InPackage::ByBook("person IN (SELECT person FROM book_people WHERE book = ?1)"),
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
    ("task_list", InPackage::ByBook("book = ?1")),
    // 这本书还等着修的，换了电脑也要先修再用。撤的是什么、为什么，里面没有书稿文字。
    (
        "revocations",
        InPackage::ByBook("id IN (SELECT revocation FROM repair_queue WHERE book = ?1)"),
    ),
    ("repair_queue", InPackage::ByBook("book = ?1")),
    // 编辑录的实际结果，这本书让不让学。
    ("outcomes", InPackage::ByBook("book = ?1")),
    ("learning_switches", InPackage::ByBook("book = ?1")),
    // 这一卷并进书系的，只有它自己的内容。不在这个书系了、还没清掉的不带。
    (
        "series_volumes",
        InPackage::ByBook("book = ?1 AND series IN (SELECT series FROM books WHERE id = ?1)"),
    ),
    (
        "series_facts",
        InPackage::ByBook("book = ?1 AND series IN (SELECT series FROM books WHERE id = ?1)"),
    ),
    // 两卷之间的说到了别的书。
    ("series_links", InPackage::LibraryOnly),
    ("series_conflicts", InPackage::LibraryOnly),
    ("series_verdicts", InPackage::LibraryOnly),
    ("series_corrections", InPackage::LibraryOnly),
    ("series_exclusions", InPackage::LibraryOnly),
    ("reuse_grants", InPackage::LibraryOnly),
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
    ("skill_versions", InPackage::LibraryOnly),
    ("recipe_versions", InPackage::LibraryOnly),
    ("bundle_versions", InPackage::LibraryOnly),
    ("bundle_skills", InPackage::LibraryOnly),
    ("bundle_recipes", InPackage::LibraryOnly),
    ("recipe_pointers", InPackage::LibraryOnly),
    ("switch_events", InPackage::LibraryOnly),
    ("experience_events", InPackage::LibraryOnly),
    ("experience_snapshots", InPackage::LibraryOnly),
    ("snapshot_members", InPackage::LibraryOnly),
    // 只有说明，没有密钥。到了那边要重新填密钥才能用。
    ("model_accounts", InPackage::LibraryOnly),
    ("search_services", InPackage::LibraryOnly),
    ("standards", InPackage::LibraryOnly),
    ("standard_versions", InPackage::LibraryOnly),
    ("standard_clauses", InPackage::LibraryOnly),
    ("materials", InPackage::LibraryOnly),
    ("material_chunks", InPackage::LibraryOnly),
    ("material_translations", InPackage::LibraryOnly),
    ("material_index", InPackage::LibraryOnly),
    ("material_index_data", InPackage::LibraryOnly),
    ("material_index_idx", InPackage::LibraryOnly),
    ("material_index_docsize", InPackage::LibraryOnly),
    ("material_index_config", InPackage::LibraryOnly),
    ("translation_index", InPackage::LibraryOnly),
    ("translation_index_data", InPackage::LibraryOnly),
    ("translation_index_idx", InPackage::LibraryOnly),
    ("translation_index_docsize", InPackage::LibraryOnly),
    ("translation_index_config", InPackage::LibraryOnly),
    // 范例里有别的书的文字。
    ("exemplars", InPackage::LibraryOnly),
    ("evaluation_versions", InPackage::LibraryOnly),
    ("skill_drafts", InPackage::LibraryOnly),
    ("skill_uses", InPackage::LibraryOnly),
    ("rule_suggestions", InPackage::LibraryOnly),
    ("habits", InPackage::LibraryOnly),
    ("comparisons", InPackage::LibraryOnly),
    ("release_cards", InPackage::LibraryOnly),
    ("release_decisions", InPackage::LibraryOnly),
    ("service_runs", InPackage::Never),
    // 断路器数的是这台电脑连出去的错。
    ("failure_counts", InPackage::Never),
    ("quota_snapshots", InPackage::Never),
    // 官方客户端登录在这台电脑上。
    ("login_slots", InPackage::Never),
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
    "restores",
    "restore_marks",
    "marks",
    "mark_decisions",
    "mark_replies",
    "edits",
    "edit_steps",
    "exports",
    "export_entries",
    "failure_counts",
    "tasks",
    "task_events",
    "work_orders",
    "run_steps",
    "step_needs",
    "checkpoints",
    "repeat_guard_keys",
    "attempts",
    "subscriptions",
    "recovery_plans",
    "usage_journal",
    "artifacts",
    "result_inputs",
    "checks",
    "change_reports",
    "standings",
    "coverage",
    "findings",
    "finding_checks",
    "finding_fates",
    "claims",
    "asides",
    "archive_entries",
    "archive_people",
    "facts",
    "events",
    "threads",
    "reveals",
    "person_links",
    "conflicts",
    "conflict_verdicts",
    "documents",
    "document_versions",
    "document_drafts",
    "scores",
    "standards",
    "standard_versions",
    "standard_clauses",
    "materials",
    "material_chunks",
    "material_translations",
    "material_index",
    "material_index_data",
    "material_index_idx",
    "material_index_docsize",
    "material_index_config",
    "translation_index",
    "translation_index_data",
    "translation_index_idx",
    "translation_index_docsize",
    "translation_index_config",
    "document_shelves",
    "document_checks",
    "skill_uses",
    "rule_suggestions",
    // 沿用别的卷查过的，写的是那本书的号，没有它的字。
    "claim_verdicts",
    "claim_evidence",
    "claim_decisions",
    "search_tries",
    "returned_notes",
    "returned_note_fates",
    "round_changes",
    "agreements",
    "delivery_packages",
    "delivery_items",
    "maintenance_records",
    "conversations",
    "messages",
    "conversation_steps",
    "scenes",
    "work_files",
    "proposals",
    "proposal_fates",
    "asked_questions",
    "archive_corrections",
];

/// 包里没有正在做的事：装包时在做的，到了别处都是停下的，要编辑来继续。原来的库不动，照样往下做。
///
/// 登记了还没发的也算结果不明：抄的时候没发，抄完以后可能就发了，那边再发一次就重了。
///
/// 为什么停下写的是协议那几个类型的 JSON：`GapWhy::Restored`、`PlanStopped::Restored`、`UnknownWhy::AppStopped`。
///
/// 只对 [`TASKS_SINCE`] 起的格式做。
const SETTLE_BOOK: &str = r#"
UPDATE tasks SET state = 'interrupted', why = '{"kind":"restored"}', page = 'needs_editor'
    WHERE state IN ('waiting', 'running') OR (state = 'interrupted'
        AND id IN (SELECT task FROM recovery_plans WHERE state IN ('scheduled', 'triggering')));
UPDATE attempts SET stage = 'maybe_sent' WHERE stage = 'registered';
UPDATE attempts SET stage = 'received', outcome = 'unknown', why = '"app_stopped"',
    receipt = '{"kind":"refused","class":"unknown","reason":{"kind":"no_ending"}}'
    WHERE stage = 'maybe_sent';
UPDATE recovery_plans SET state = 'stopped', process = NULL, why = '"restored"'
    WHERE state IN ('scheduled', 'triggering');
UPDATE run_steps SET state = 'unknown', why = '{"kind":"restored"}' WHERE state = 'running' AND EXISTS (
    SELECT 1 FROM subscriptions JOIN attempts ON attempts.send_key = subscriptions.send_key
    WHERE subscriptions.step = run_steps.id AND subscriptions.delivery = 'waiting'
        AND attempts.outcome = 'unknown');
UPDATE run_steps SET state = 'ready' WHERE state = 'running';
UPDATE work_orders SET state = 'interrupted', why = '{"kind":"restored"}' WHERE state = 'running';
"#;

/// 书库从几号格式起才有上面这几张表。升级以后还没有打开过的书是更旧的格式，没有正在做的事；
/// 包里的它到了那边，打开时自己升级。
const TASKS_SINCE: u32 = 23;

/// 书库从几号格式起有规范文件和资料。
const MATERIALS_SINCE: u32 = 31;

/// 规范文件和资料的原件，两种库都有。
const MATERIAL_ORIGINALS: &str = "SELECT original FROM standard_versions WHERE original IS NOT NULL
     UNION SELECT original FROM materials WHERE original IS NOT NULL";

/// 每个任务有几次外发，装进包就成了结果不明的。
const IN_FLIGHT: &str = "
SELECT step.task, count(*) FROM attempts JOIN run_steps AS step ON step.id = attempts.step
    WHERE attempts.stage IN ('registered', 'maybe_sent') GROUP BY step.task";

/// 任务页上的跟书库里的一样停下：不再有正在做的一步，计划还在，只是不会自己继续了。
const SETTLE_LIBRARY: &str = r#"
UPDATE task_list SET state = 'interrupted', why = '{"kind":"restored"}', page = 'needs_editor',
    continue_at = NULL, detail = json_remove(CASE WHEN continue_at IS NULL THEN detail
        ELSE json_set(detail, '$.plan.state', 'stopped', '$.plan.why', 'restored') END, '$.now')
    WHERE state IN ('waiting', 'running') OR continue_at IS NOT NULL;
"#;

/// 一页抄多少，抄一次问一次要不要取消。
const COPY_PAGES: i32 = 1024;

/// 要装包的东西。
pub(super) struct Staged {
    pub scope: Scope,
    pub books: Vec<Included>,
    pub missing: Vec<Damage>,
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
    /// 几号格式。升级以后还没有打开过的书是旧的。
    version: u32,
}

/// 一个库做不下去的原因。
enum Fault {
    /// 是这个库本身坏了。带着的错误给不能跳过它的场合用。
    Damaged(Why, ServiceError),
    /// 别的原因，整个备份都做不下去。
    Failed(ServiceError),
}

impl Fault {
    fn error(self) -> ServiceError {
        match self {
            Self::Damaged(_, error) | Self::Failed(error) => error,
        }
    }
}

impl From<ServiceError> for Fault {
    fn from(error: ServiceError) -> Self {
        Self::Failed(error)
    }
}

/// 数据库自己说内容不对，还是别的原因（盘满、打开的文件太多）。
fn why_damaged(error: &rusqlite::Error) -> Option<Why> {
    use rusqlite::{Error, ErrorCode, ffi};
    match error {
        Error::SqliteFailure(failure, _) | Error::SqlInputError { error: failure, .. } => {
            match failure.code {
                ErrorCode::NotADatabase => Some(Why::Unreadable),
                ErrorCode::DatabaseCorrupt => Some(Why::Corrupt),
                // 少表少列之类。
                _ => (failure.extended_code.get() == ffi::SQLITE_ERROR).then_some(Why::Corrupt),
            }
        }
        Error::InvalidColumnType(..) | Error::FromSqlConversionFailure(..) => Some(Why::Corrupt),
        Error::QueryReturnedNoRows => Some(Why::Corrupt),
        _ => None,
    }
}

/// 读源库时出的错。数据库没说坏，文件本身又读得出来的，不算这本书坏了：
/// 不然同意“备份其余的”会把好书也丢下。
fn source_fault(path: &Path, error: rusqlite::Error) -> Fault {
    let why = why_damaged(&error).or_else(|| {
        let read = fs::File::open(path).and_then(|mut file| io::copy(&mut file, &mut io::sink()));
        read.is_err_and(|error| !too_many_open(&error))
            .then_some(Why::Unreadable)
    });
    match why {
        Some(why) => Fault::Damaged(why, unreadable(error)),
        None => Fault::Failed(unreadable(error)),
    }
}

fn too_many_open(error: &io::Error) -> bool {
    let codes: &[i32] = if cfg!(windows) { &[4] } else { &[23, 24] };
    error
        .raw_os_error()
        .is_some_and(|code| codes.contains(&code))
}

fn open(path: &Path, access: OpenFlags) -> rusqlite::Result<Connection> {
    let connection = Connection::open_with_flags(path, access | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    connection.busy_timeout(Duration::from_secs(30))?;
    Ok(connection)
}

fn snapshot(path: PathBuf, format: &Format) -> Result<Snapshot, Fault> {
    let fault = |error| source_fault(&path, error);
    let connection = open(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(fault)?;
    // 事务里第一次读的时候定下快照。
    connection.execute_batch("BEGIN").map_err(fault)?;
    let (application_id, version): (i32, u32) = connection
        .query_row(
            "SELECT (SELECT application_id FROM pragma_application_id),
                    (SELECT user_version FROM pragma_user_version)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(fault)?;
    super::package::known_format(application_id, version, format).map_err(|error| {
        // 更新的软件存的不算坏，不能跳过。
        if application_id == format.application_id {
            Fault::Failed(error)
        } else {
            Fault::Damaged(Why::Unreadable, error)
        }
    })?;
    let seq = history::last_seq(&connection).map_err(fault)?;
    Ok(Snapshot {
        connection,
        path,
        seq,
        version,
    })
}

/// 一本书的快照，连同它用着的原件。
fn book_snapshot(dir: &DataDir, book: BookId) -> Result<(Snapshot, Vec<digest::Hash>), Fault> {
    let path = dir.book(book);
    if !path.is_file() {
        let error = ErrorKind::StorageFailed(StorageFailed::BookMissing).into();
        return Err(Fault::Damaged(Why::Missing, error));
    }
    let snapshot = snapshot(path, &BOOK)?;
    let fault = |error| source_fault(&snapshot.path, error);
    let id: String = snapshot
        .connection
        .query_row("SELECT id FROM store_identity", [], |row| row.get(0))
        .map_err(fault)?;
    // 文件被换过名字，里面是另一本书：不能装进这本书的包。
    if id != book.to_string() {
        let error = ErrorKind::StorageFailed(StorageFailed::UnknownFormat).into();
        return Err(Fault::Damaged(Why::Unreadable, error));
    }
    let mut used = "SELECT original FROM sources
             UNION SELECT converted FROM sources WHERE converted IS NOT NULL"
        .to_owned();
    if snapshot.version >= MATERIALS_SINCE {
        used = format!("{used} UNION {MATERIAL_ORIGINALS}");
    }
    let originals = originals(&snapshot.connection, &used).map_err(fault)?;
    Ok((snapshot, originals))
}

fn originals(connection: &Connection, used: &str) -> rusqlite::Result<Vec<digest::Hash>> {
    connection
        .prepare(used)?
        .query_map([], |row| row.get(0))?
        .collect()
}

/// 抄出一本书的库，核完整。返回哪几个任务有几次外发停成了结果不明。
fn book_copy(
    book: &Snapshot,
    to: &Path,
    on: &mut On<'_>,
    progress: Step,
) -> Result<Vec<(String, u32)>, Fault> {
    let copy = copy(book, to, on, progress)?;
    // 要在压缩以前核：压缩会重建索引，把坏处盖掉。
    migrate::check(&copy).map_err(|error| match why_damaged(&error) {
        Some(why) => Fault::Damaged(why, unreadable(error)),
        None => Fault::Failed(not_written(error)),
    })?;
    let mut unsure = Vec::new();
    if book.version >= TASKS_SINCE {
        unsure = copy
            .prepare(IN_FLIGHT)
            .and_then(|mut query| {
                query
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()
            })
            .and_then(|unsure| copy.execute_batch(SETTLE_BOOK).map(|()| unsure))
            .map_err(not_written)?;
    }
    finish(copy, book.seq)?;
    Ok(unsure)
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
    let library = snapshot(dir.library(), &LIBRARY).map_err(Fault::error)?;
    let only = match scope {
        Scope::Library => None,
        Scope::Book { book } => Some(book.to_string()),
    };
    let listed: Vec<(String, String, String)> = library
        .connection
        .prepare(
            // 本社那一本跟着整库走，不单独备份。
            "SELECT id, title, state FROM books WHERE state <> 'preparing'
                 AND (?1 IS NULL OR (id = ?1 AND state <> 'house')) ORDER BY id",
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
    let mut titles = BTreeMap::new();
    let mut good = Vec::new();
    let mut broken = BTreeMap::new();
    // 书库里记着用过的原件：一定要在。
    let mut used = Vec::new();
    for (id, title, state) in listed {
        let id: BookId = parse(&id)?;
        titles.insert(id, title.clone());
        match book_snapshot(dir, id) {
            Ok((snapshot, originals)) => {
                used.extend(originals.into_iter().map(|hash| (hash, id)));
                good.push((Included { id, title, state }, snapshot));
            }
            // 单书包缺了这本书就什么也不剩。
            Err(Fault::Damaged(why, _)) if only.is_none() => {
                broken.insert(id, why);
            }
            Err(fault) => return Err(fault.error()),
        }
    }
    drop(lock);
    report(on, Step::Snapshot)?;

    let databases: u64 = std::iter::once(&library)
        .chain(good.iter().map(|(_, book)| book))
        .map(|one| size_with_log(&one.path))
        .sum();
    // 临时副本和压缩数据库时各占一份。
    dir.check_room(2 * databases)?;

    let total = 1 + good.len() as u32;
    let mut files = Vec::new();
    let mut sources = vec![(None, library.seq)];
    let staged = staging.join("library.sqlite");
    let catalog = match only.as_deref() {
        None => whole_library(&library, &staged, on, total)?,
        Some(book) => one_book(&library, book, staging, &staged, on)?,
    };
    files.push(("library.sqlite".to_owned(), staged));
    report(on, Step::Copied { done: 1, total })?;

    fs::create_dir(staging.join("books")).map_err(files::package_failed)?;
    let mut books = Vec::new();
    let mut unsure = Vec::new();
    for (done, (included, book)) in (2..).zip(good) {
        let id = included.id;
        let name = format!("books/{id}.sqlite");
        let staged = staging.join("books").join(format!("{id}.sqlite"));
        let progress = Step::Copied {
            done: done - 1,
            total,
        };
        match book_copy(&book, &staged, on, progress) {
            Ok(tasks) => {
                unsure.extend(tasks);
                files.push((name, staged));
                sources.push((Some(id), book.seq));
                // 清单的 `books` 是给编辑数本数的，本社那一本不算。
                if id != BookId::HOUSE {
                    books.push(included);
                }
            }
            Err(Fault::Damaged(why, _)) if only.is_none() => {
                broken.insert(id, why);
            }
            Err(fault) => return Err(fault.error()),
        }
        report(on, Step::Copied { done, total })?;
    }
    // 各本书停下了什么，要抄完才知道。
    settle_library(&catalog, &unsure).map_err(not_written)?;
    finish(catalog, library.seq)?;

    let titled = |id: BookId| Titled {
        id,
        title: titles[&id].clone(),
    };
    let mut missing: Vec<Damage> = broken
        .iter()
        .map(|(&id, &why)| Damage::Book {
            book: titled(id),
            why,
        })
        .collect();

    // 每份原件：一定要在吗，哪些书用着。
    let mut wanted: BTreeMap<digest::Hash, (bool, BTreeSet<BookId>)> = BTreeMap::new();
    let registered: Vec<(digest::Hash, String)> = library
        .connection
        .prepare("SELECT original, book FROM original_uses")
        .and_then(|mut query| {
            query
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect()
        })
        .map_err(unreadable)?;
    for (hash, id) in registered {
        let id: BookId = parse(&id)?;
        if titles.contains_key(&id) {
            let one = wanted.entry(hash).or_default();
            // 书库坏了就不知道它用没用上，登记了的都当要有。
            one.0 |= broken.contains_key(&id);
            one.1.insert(id);
        }
    }
    for (hash, id) in used {
        let one = wanted.entry(hash).or_default();
        one.0 = true;
        one.1.insert(id);
    }
    if only.is_none() {
        // 本社和书系的资料不是哪本书的。
        let shared = originals(&library.connection, MATERIAL_ORIGINALS).map_err(unreadable)?;
        for hash in shared {
            wanted.entry(hash).or_default().0 = true;
        }
    }
    let mut others = 0;
    for (hash, (needed, users)) in wanted {
        let path = dir.original(&hash);
        let name = path.file_name().expect("原件有名字").to_string_lossy();
        let why = if !path.is_file() {
            // 只登记了、文件还没放好的（断在导入半路），本来就没有。
            if !needed {
                continue;
            }
            Why::Missing
        } else {
            match files::hash(&path) {
                Ok(found) if found == hash => {
                    others += fs::metadata(&path).map_err(files::package_failed)?.len();
                    files.push((format!("originals/{name}"), path.clone()));
                    continue;
                }
                Ok(_) => Why::DigestMismatch,
                Err(error) if too_many_open(&error) => return Err(files::package_failed(error)),
                Err(_) => Why::Unreadable,
            }
        };
        missing.push(Damage::Original {
            sha256: name.into_owned(),
            books: users.into_iter().map(titled).collect(),
            why,
        });
    }

    if only.is_none() {
        for (name, path) in legacy(data)? {
            others += fs::metadata(&path).map_err(files::package_failed)?.len();
            files.push((name, path));
        }
    }
    // 包里最多和原文件一样大。
    files::check_room(destination, databases + others)?;

    Ok(Staged {
        scope,
        books,
        missing,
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
fn copy(from: &Snapshot, to: &Path, on: &mut On<'_>, progress: Step) -> Result<Connection, Fault> {
    let mut copy = Connection::open(to).map_err(not_written)?;
    let backup = Backup::new(&from.connection, &mut copy).map_err(not_written)?;
    loop {
        let step = backup
            .step(COPY_PAGES)
            .map_err(|error| match why_damaged(&error) {
                Some(why) => Fault::Damaged(why, unreadable(error)),
                None => Fault::Failed(not_written(error)),
            })?;
        match step {
            StepResult::Done => break,
            StepResult::More => report(on, progress)?,
            // 快照上读，临时文件只有我们在写，不该忙。
            _ => return Err(files::package_failed(io::ErrorKind::ResourceBusy.into()).into()),
        }
    }
    drop(backup);
    // 包里的库只有一个文件，不带日志。
    copy.pragma_update(None, "journal_mode", "DELETE")
        .map_err(not_written)?;
    Ok(copy)
}

/// 删掉的资料，字还留在全文索引里，整个并一遍才没有。
const CLEAR_INDEXES: &str = "
INSERT INTO material_index (material_index) VALUES ('optimize');
INSERT INTO translation_index (translation_index) VALUES ('optimize');";

/// 记下来历写到哪里，清掉删过的内容留下的和占的空页，核完整，关掉。
fn finish(copy: Connection, seq: i64) -> Result<(), ServiceError> {
    history::note_copy(&copy, seq)
        .and_then(|()| copy.table_exists(None, "material_index"))
        .and_then(|indexed| copy.execute_batch(if indexed { CLEAR_INDEXES } else { "" }))
        .and_then(|()| copy.execute_batch("VACUUM"))
        .and_then(|()| migrate::check(&copy))
        .map_err(not_written)?;
    copy.close().map_err(|(_, error)| not_written(error))
}

fn settle_library(copy: &Connection, unsure: &[(String, u32)]) -> rusqlite::Result<()> {
    for (task, more) in unsure {
        copy.execute(
            "UPDATE task_list SET detail = json_set(detail, '$.unknown',
                 coalesce(json_extract(detail, '$.unknown'), 0) + ?2) WHERE task = ?1",
            params![task, more],
        )?;
    }
    copy.execute_batch(SETTLE_LIBRARY)
}

fn whole_library(
    library: &Snapshot,
    to: &Path,
    on: &mut On<'_>,
    total: u32,
) -> Result<Connection, ServiceError> {
    let copy = copy(library, to, on, Step::Copied { done: 0, total }).map_err(Fault::error)?;
    digest::register(&copy).map_err(not_written)?;
    // 没建完的书没有书库文件，它的登记不带走。
    copy.execute_batch(
        "PRAGMA foreign_keys = ON;
         DELETE FROM service_runs;
         DELETE FROM failure_counts;
         DELETE FROM quota_snapshots;
         DELETE FROM login_slots;
         DELETE FROM settings WHERE local = 1;
         DELETE FROM books WHERE state = 'preparing';",
    )
    .map_err(not_written)?;
    Ok(copy)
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
) -> Result<Connection, ServiceError> {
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
    Ok(copy)
}

/// `legacy/` 里的全部文件。链接不跟：它可能指到任何地方。
fn legacy(data: &Path) -> Result<Vec<(String, PathBuf)>, ServiceError> {
    let mut found = Vec::new();
    let mut folders = vec![(LEGACY_DIR.to_owned(), data.join(LEGACY_DIR))];
    while let Some((name, folder)) = folders.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(files::package_failed(error)),
        };
        for entry in entries {
            let entry = entry.map_err(files::package_failed)?;
            let kind = entry.file_type().map_err(files::package_failed)?;
            let child = entry
                .file_name()
                .into_string()
                .ok()
                .filter(|child| super::package::portable(child))
                .ok_or_else(|| files::package_failed(io::ErrorKind::InvalidFilename.into()))?;
            let name = format!("{name}/{child}");
            if kind.is_dir() {
                folders.push((name, entry.path()));
            } else if kind.is_file() {
                found.push((name, entry.path()));
            } else {
                return Err(files::package_failed(io::ErrorKind::InvalidInput.into()));
            }
        }
    }
    found.sort();
    Ok(found)
}
