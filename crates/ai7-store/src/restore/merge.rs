//! 两边的记录怎么比、怎么并。比和并用同一套判断，所以预览说的和合并做的是一回事。
//!
//! 只看版次和来历，不看时钟（3.5 节）：两边版次相同没有分歧；一边的版次在另一边的来历里，另一边更新；
//! 互相都找不到，两边都改过，交编辑。现在的库接在 `main`，包里的接在 `theirs`。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    path::{Path, PathBuf},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError},
    ids::{BookId, PackageId},
    ops::{
        backup::BackupBook,
        restore::{
            BookHere, MergeBook, MergeBookResult, MergeChoice, MergeConflict, MergeLine,
            MergePreview, MergeSide, MergeWhat,
        },
    },
    page::{Cursor, Page},
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};

use super::{
    Package,
    package::read_only,
    tables::{
        Append, BOOK, BOOK_APPEND, BOOK_TRACES, LIBRARY, LIBRARY_APPEND, Mutable, WORD_LIST_APPEND,
    },
};
use crate::{digest, not_written, shelf::Shelf, title, unreadable};

/// 一页多少条。
const PAGE: usize = 100;
/// 段落之间隔多远，见 3.5 节“先后”。
const GAP: i64 = 1 << 32;

/// 一条要动手的记录。
#[derive(Debug, Clone)]
pub(super) struct Item {
    table: &'static str,
    id: String,
    action: Action,
    what: MergeWhat,
    /// 库里同一件东西现在用着的另一个编号。
    instead_of: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    Added,
    Updated,
    /// 两边各自改成了一样的，跟对方的版次。
    Adopt,
    /// 只抄删除记号和来历。
    Gone,
    Conflict,
}

#[derive(Debug, Default)]
pub(super) struct Lines(BTreeMap<MergeWhat, [u32; 5]>);

const ADDED: usize = 0;
const SAME: usize = 1;
const UPDATED: usize = 2;
const KEPT: usize = 3;
const CONFLICTS: usize = 4;

impl Lines {
    fn count(&mut self, what: MergeWhat, column: usize, by: u32) {
        if by > 0 {
            self.0.entry(what).or_default()[column] += by;
        }
    }

    fn add(&mut self, other: &Self) {
        for (what, counts) in &other.0 {
            for (column, by) in counts.iter().enumerate() {
                self.count(*what, column, *by);
            }
        }
    }

    pub(super) fn done(&self) -> Vec<MergeLine> {
        self.0
            .iter()
            .map(|(&what, c)| MergeLine {
                what,
                added: c[ADDED],
                same: c[SAME],
                updated: c[UPDATED],
                kept: c[KEPT],
                conflicts: c[CONFLICTS],
            })
            .collect()
    }
}

/// 一个库里要做的事。
#[derive(Debug, Default)]
pub(super) struct DbPlan {
    pub items: Vec<Item>,
    pub lines: Lines,
    /// 只追加的记录里，这边没有的有几条。
    appended: u32,
}

impl DbPlan {
    pub fn changes(&self) -> bool {
        !self.items.is_empty() || self.appended > 0
    }
}

/// 只看哪些行。条件写在 `temp.chosen` 上，编号不拼进语句。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Among<'a> {
    /// 除了这几本书的，都并。
    Without(&'a [BookId]),
    /// 只把这一本书的书目换成包里的。
    Only(BookId),
}

impl Among<'_> {
    fn prepare(self, connection: &Connection) -> rusqlite::Result<()> {
        connection.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS chosen (id TEXT PRIMARY KEY);
             DELETE FROM temp.chosen",
        )?;
        let books = match self {
            Self::Without(books) => books.to_vec(),
            Self::Only(book) => vec![book],
        };
        for book in books {
            connection.execute("INSERT INTO temp.chosen VALUES (?1)", [book.to_string()])?;
        }
        Ok(())
    }

    /// 本社库里一张表的行在不在范围里，`t` 是包里的行。
    fn condition(self, table: &str) -> &'static str {
        match self {
            Self::Without(_) => match table {
                "books" => "t.id NOT IN (SELECT id FROM temp.chosen)",
                "book_people" | "book_credits" | "series_changes" | "original_uses" => {
                    "t.book NOT IN (SELECT id FROM temp.chosen)"
                }
                "legacy_objects" => "t.record NOT IN (SELECT id FROM temp.chosen)",
                _ => "1",
            },
            Self::Only(_) => match table {
                "books" => "t.id IN (SELECT id FROM temp.chosen)",
                "book_people" | "book_credits" | "original_uses" => {
                    "t.book IN (SELECT id FROM temp.chosen)"
                }
                "series" => {
                    "t.id IN (SELECT series FROM theirs.books WHERE id IN
                             (SELECT id FROM temp.chosen))"
                }
                "people" => {
                    "t.id IN (SELECT person FROM theirs.book_people WHERE book IN
                             (SELECT id FROM temp.chosen))"
                }
                "person_former_names" => "1",
                "legacy_objects" => "t.record IN (SELECT id FROM temp.chosen)",
                _ => "0",
            },
        }
    }
}

/// 打开一个库，把包里的那一个接在 `theirs` 上。
fn joined(ours: &Path, theirs: &Path, write: bool) -> Result<Connection, ServiceError> {
    let open = || -> rusqlite::Result<Connection> {
        let connection = if write {
            let connection = Connection::open_with_flags(
                ours,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            connection.execute_batch("PRAGMA trusted_schema = OFF")?;
            connection
        } else {
            read_only(ours)?
        };
        digest::register(&connection)?;
        title::register(&connection)?;
        let theirs = theirs.to_str().ok_or(rusqlite::Error::InvalidQuery)?;
        connection.execute("ATTACH DATABASE ?1 AS theirs", [theirs])?;
        Ok(connection)
    };
    open().map_err(unreadable)
}

fn columns(connection: &Connection, table: &str) -> rusqlite::Result<Vec<String>> {
    // `hidden` 不是 0 的是算出来的列，写不进去。
    connection
        .prepare("SELECT name FROM pragma_table_xinfo(?1, 'main') WHERE hidden = 0 ORDER BY cid")?
        .query_map([table], |row| row.get(0))?
        .collect()
}

/// 比内容时不看的列：编号、版次，和不算内容的数。
fn not_content(table: &str, column: &str) -> bool {
    matches!(column, "id" | "rev" | "format")
        || match table {
            "books" => matches!(
                column,
                "characters"
                    | "paragraphs"
                    | "counted_at"
                    | "touched_at"
                    | "created_at"
                    | "title_key"
            ),
            "paragraphs" => matches!(column, "place" | "shifts"),
            "book_people" => column == "place",
            "rules" | "marks" => column == "created_at",
            _ => false,
        }
}

/// 抄对方的内容时不动的列：段落的先后另外定，书目的数各算各的。
fn not_copied(table: &str, column: &str) -> bool {
    match table {
        "books" => matches!(column, "touched_at" | "created_at" | "title_key"),
        "paragraphs" => matches!(column, "place" | "shifts"),
        _ => false,
    }
}

struct State {
    rev: Vec<u8>,
    row: bool,
}

fn states(
    connection: &Connection,
    schema: &str,
    table: &Mutable,
    condition: &str,
) -> rusqlite::Result<HashMap<String, State>> {
    let local = if table.name == "settings" {
        "AND t.local = 0"
    } else {
        ""
    };
    let mut found = HashMap::new();
    let sql = format!(
        "SELECT t.id, t.rev FROM {schema}.{} AS t WHERE t.rev IS NOT NULL {local} AND ({condition})",
        table.name
    );
    let mut query = connection.prepare(&sql)?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let rev = row.get(1)?;
        found.insert(row.get(0)?, State { rev, row: true });
    }
    let sql = format!("SELECT record, rev FROM {schema}.tombstones WHERE kind = ?1");
    let mut query = connection.prepare(&sql)?;
    let mut rows = query.query([table.kind])?;
    while let Some(row) = rows.next()? {
        let rev = row.get(1)?;
        found
            .entry(row.get(0)?)
            .or_insert(State { rev, row: false });
    }
    Ok(found)
}

fn known(
    connection: &Connection,
    schema: &str,
    record: &str,
    rev: &[u8],
) -> rusqlite::Result<bool> {
    connection
        .prepare_cached(if schema == "main" {
            "SELECT 1 FROM main.record_history WHERE record = ?1 AND rev = ?2"
        } else {
            "SELECT 1 FROM theirs.record_history WHERE record = ?1 AND rev = ?2"
        })?
        .exists(params![record, rev])
}

/// 比一个库。`force` 是恢复：不问谁新，一律照包里的。`contested` 里的书目记录不自动定，交编辑。
fn compare(
    connection: &Connection,
    tables: &'static [Mutable],
    appends: &[&[Append]],
    among: Option<Among<'_>>,
    force: bool,
    contested: &HashSet<String>,
) -> rusqlite::Result<DbPlan> {
    if let Some(among) = among {
        among.prepare(connection)?;
    }
    let condition = |table: &str| among.map_or("1", |among| among.condition(table));
    let mut plan = DbPlan::default();
    for table in tables {
        let only = matches!(among, Some(Among::Only(_)));
        let theirs = states(connection, "theirs", table, condition(table.name))?;
        if theirs.is_empty() {
            continue;
        }
        let ours = states(connection, "main", table, "1")?;
        let mut same_content = {
            let mut columns = columns(connection, table.name)?;
            columns.retain(|column| !not_content(table.name, column));
            let same: Vec<_> = columns
                .iter()
                .map(|column| format!("a.{column} IS b.{column}"))
                .collect();
            connection.prepare(&format!(
                "SELECT 1 FROM main.{name} AS a JOIN theirs.{name} AS b
                 WHERE b.id = ?1 AND a.id = ?2 AND {}",
                same.join(" AND "),
                name = table.name
            ))?
        };
        let mut twin = match table.natural {
            [] => None,
            natural => {
                let equal: Vec<_> = natural
                    .iter()
                    .map(|column| format!("a.{column} = b.{column}"))
                    .collect();
                Some(connection.prepare(&format!(
                    "SELECT a.id FROM theirs.{name} AS b JOIN main.{name} AS a ON {}
                     WHERE b.id = ?1 AND a.id <> b.id",
                    equal.join(" AND "),
                    name = table.name
                ))?)
            }
        };
        let mut ids: Vec<&String> = theirs.keys().collect();
        ids.sort();
        for id in ids {
            let theirs = &theirs[id];
            // 删掉的记录认不出是哪本书的，只恢复一本书时不带。
            if only && !theirs.row {
                continue;
            }
            let mut instead_of = None;
            let what = table.what;
            let (mut action, column) = match ours.get(id) {
                None if !force && known(connection, "main", id, &theirs.rev)? => (None, Some(KEPT)),
                None if theirs.row => {
                    let other = match &mut twin {
                        Some(query) => query
                            .query_row([id], |row| row.get::<_, String>(0))
                            .optional()?,
                        None => None,
                    };
                    match other {
                        Some(other) if same_content.exists([id, &other])? => (None, Some(SAME)),
                        Some(other) => {
                            instead_of = Some(other);
                            if force {
                                (Some(Action::Updated), Some(UPDATED))
                            } else {
                                (Some(Action::Conflict), Some(CONFLICTS))
                            }
                        }
                        None => (Some(Action::Added), Some(ADDED)),
                    }
                }
                None => (Some(Action::Gone), None),
                Some(ours) if ours.rev == theirs.rev => (None, Some(SAME)),
                Some(_) if force => (Some(Action::Updated), Some(UPDATED)),
                Some(_) if known(connection, "main", id, &theirs.rev)? => (None, Some(KEPT)),
                Some(ours) if known(connection, "theirs", id, &ours.rev)? => {
                    (Some(Action::Updated), Some(UPDATED))
                }
                Some(ours) if !ours.row && !theirs.row => (Some(Action::Gone), Some(SAME)),
                Some(ours) if ours.row && theirs.row && same_content.exists([id, id])? => {
                    (Some(Action::Adopt), Some(SAME))
                }
                Some(_) => (Some(Action::Conflict), Some(CONFLICTS)),
            };
            let mut column = column;
            if table.name == "books" && contested.contains(id) && column != Some(SAME) {
                (action, column) = (Some(Action::Conflict), Some(CONFLICTS));
            }
            if let Some(column) = column {
                plan.lines.count(what, column, 1);
            }
            if let Some(action) = action {
                plan.items.push(Item {
                    table: table.name,
                    id: id.clone(),
                    action,
                    what,
                    instead_of,
                });
            }
        }
    }
    for append in appends.iter().flat_map(|one| one.iter()) {
        let condition = condition(append.name);
        let total: u32 = connection.query_row(
            &format!(
                "SELECT count(*) FROM theirs.{} AS t WHERE {condition}",
                append.name
            ),
            [],
            |row| row.get(0),
        )?;
        let Some(what) = append.what else {
            continue;
        };
        let added: u32 = connection.query_row(
            &format!(
                "SELECT count(*) FROM theirs.{name} AS t WHERE ({condition}) AND NOT EXISTS
                     (SELECT 1 FROM main.{name} AS m WHERE {})",
                same_keys(append),
                name = append.name
            ),
            [],
            |row| row.get(0),
        )?;
        plan.lines.count(what, ADDED, added);
        plan.lines.count(what, SAME, total - added);
        plan.appended += added;
    }
    Ok(plan)
}

fn same_keys(append: &Append) -> String {
    let keys: Vec<_> = append
        .keys
        .iter()
        .map(|key| format!("m.{key} = t.{key}"))
        .collect();
    keys.join(" AND ")
}

/// `from` 那一边有没有 `to` 那一边没见过的东西：改过、加过、删过。
fn has_new(connection: &Connection, from: &str, to: &str) -> rusqlite::Result<bool> {
    for table in BOOK {
        let sql = format!(
            "SELECT 1 FROM {from}.{} AS x WHERE x.rev IS NOT NULL AND NOT EXISTS
                 (SELECT 1 FROM {to}.record_history AS h WHERE h.record = x.id AND h.rev = x.rev)",
            table.name
        );
        if connection.prepare(&sql)?.exists([])? {
            return Ok(true);
        }
    }
    let gone = format!(
        "SELECT 1 FROM {from}.tombstones AS x WHERE NOT EXISTS
             (SELECT 1 FROM {to}.record_history AS h WHERE h.record = x.record AND h.rev = x.rev)"
    );
    if connection.prepare(&gone)?.exists([])? {
        return Ok(true);
    }
    for table in BOOK_TRACES {
        let sql = format!(
            "SELECT 1 FROM {from}.{table} AS x
             WHERE NOT EXISTS (SELECT 1 FROM {to}.{table} AS y WHERE y.id = x.id)"
        );
        if connection.prepare(&sql)?.exists([])? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 现在库里这一本和包里的差在哪里。读不出来的当作没有。
pub(super) fn compare_book(
    shelf: &Shelf,
    package: &Package,
    book: BookId,
) -> Result<BookHere, ServiceError> {
    let Ok(ours) = super::apply::view(shelf.dir().book(book), package, Some(book)) else {
        return Ok(BookHere::Absent);
    };
    let library = super::apply::view(shelf.dir().library(), package, None)?;
    let compare = || -> Result<(bool, bool), ServiceError> {
        let book_db = joined(&ours, &package.book(book), false)?;
        let catalog = joined(&library, &package.library(), false)?;
        let id = book.to_string();
        let unseen = |from: &str, to: &str| -> rusqlite::Result<bool> {
            let sql = format!(
                "SELECT 1 FROM {from}.books AS x WHERE x.id = ?1 AND NOT EXISTS
                     (SELECT 1 FROM {to}.record_history AS h
                      WHERE h.record = x.id AND h.rev = x.rev)"
            );
            Ok(has_new(&book_db, from, to)? || catalog.prepare(&sql)?.exists([&id])?)
        };
        Ok((
            unseen("main", "theirs").map_err(unreadable)?,
            unseen("theirs", "main").map_err(unreadable)?,
        ))
    };
    Ok(match compare() {
        Err(_) => BookHere::Absent,
        Ok((false, false)) => BookHere::Same,
        Ok((true, false)) => BookHere::NewerHere,
        Ok((false, true)) => BookHere::NewerInPackage,
        Ok((true, true)) => BookHere::BothChanged,
    })
}

/// 包里的一本书怎么办。
#[derive(Debug)]
pub(super) enum BookPlan {
    Added,
    SameTitle(BookId),
    Missing,
    /// 现在库里的这一本读不出来。
    Broken,
    Merge(DbPlan),
}

#[derive(Debug)]
pub(super) struct Plan {
    pub library: DbPlan,
    pub books: Vec<(BackupBook, BookPlan)>,
}

impl Plan {
    /// 同名和缺了的不并。
    pub fn left_alone(&self) -> Vec<BookId> {
        self.books
            .iter()
            .filter(|(_, plan)| matches!(plan, BookPlan::SameTitle(_) | BookPlan::Missing))
            .map(|(book, _)| book.id)
            .collect()
    }
}

/// 现在的库和包比一遍。`ours` 给出现在库里每个库文件读哪一份，读不出来的给空。
pub(super) fn plan(
    library: &Path,
    ours: &dyn Fn(BookId) -> Option<PathBuf>,
    package: &Package,
) -> Result<Plan, ServiceError> {
    let catalog = joined(library, &package.library(), false)?;
    let here: Vec<(String, String, String)> = catalog
        .prepare("SELECT id, title, state FROM main.books WHERE state <> 'preparing'")
        .and_then(|mut query| {
            query
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect()
        })
        .map_err(unreadable)?;
    let mut books = Vec::new();
    let mut contested = HashSet::new();
    for one in &package.manifest.books {
        let book = BackupBook {
            id: one.id,
            title: one.title.clone(),
        };
        let id = one.id.to_string();
        let found = here.iter().find(|(here, ..)| *here == id);
        let plan = match found {
            None => {
                let twin = here
                    .iter()
                    .find(|(_, title, state)| state == "ready" && title.trim() == one.title.trim());
                match twin {
                    Some((other, ..)) => BookPlan::SameTitle(crate::parse(other)?),
                    None => BookPlan::Added,
                }
            }
            Some((_, _, state)) => match ours(one.id) {
                None => BookPlan::Broken,
                Some(path) => {
                    let connection = joined(&path, &package.book(one.id), false)?;
                    let merged = compare(
                        &connection,
                        BOOK,
                        &[BOOK_APPEND],
                        None,
                        false,
                        &HashSet::new(),
                    );
                    match merged {
                        Err(_) => BookPlan::Broken,
                        Ok(plan) => {
                            let theirs: String = catalog
                                .query_row(
                                    "SELECT state FROM theirs.books WHERE id = ?1",
                                    [&id],
                                    |row| row.get(0),
                                )
                                .map_err(unreadable)?;
                            // 一边删、一边改：删掉的那一边没见过另一边的改动。
                            let edited = match (state.as_str(), theirs.as_str()) {
                                ("removed", "ready") => has_new(&connection, "theirs", "main"),
                                ("ready", "removed") => has_new(&connection, "main", "theirs"),
                                _ => Ok(false),
                            };
                            if edited.map_err(unreadable)? {
                                contested.insert(id);
                            }
                            BookPlan::Merge(plan)
                        }
                    }
                }
            },
        };
        books.push((book, plan));
    }
    for damage in &package.manifest.missing {
        if let crate::backup::Damage::Book { book, .. } = damage {
            let book = BackupBook {
                id: book.id,
                title: book.title.clone(),
            };
            books.push((book, BookPlan::Missing));
        }
    }
    let mut plan = Plan {
        library: DbPlan::default(),
        books,
    };
    let skip = plan.left_alone();
    plan.library = compare(
        &catalog,
        LIBRARY,
        &[LIBRARY_APPEND, WORD_LIST_APPEND],
        Some(Among::Without(&skip)),
        false,
        &contested,
    )
    .map_err(unreadable)?;
    Ok(plan)
}

/// 算好的合并预览。
pub struct Merge {
    pub preview: MergePreview,
    books: Vec<MergeBook>,
    conflicts: Vec<MergeConflict>,
    /// 合并会不会改动现在的库。
    pub changes: bool,
}

impl Merge {
    /// 逐本的结果，一次一页。
    pub fn books(&self, after: Option<&Cursor>) -> Page<MergeBook> {
        page(&self.books, after)
    }

    /// 要编辑选的地方，一次一页。
    pub fn conflicts(&self, after: Option<&Cursor>) -> Page<MergeConflict> {
        page(&self.conflicts, after)
    }

    /// 编辑的选择给全了没有，给的是不是这次预览里的。
    pub(super) fn choose(
        &self,
        choices: &[MergeChoice],
        others: Option<MergeSide>,
    ) -> Result<HashMap<String, MergeSide>, ServiceError> {
        let records: HashSet<&str> = self.conflicts.iter().map(|one| &*one.record).collect();
        let mut chosen = HashMap::new();
        for choice in choices {
            if !records.contains(&*choice.record) {
                return Err(outdated());
            }
            chosen.insert(choice.record.clone(), choice.take);
        }
        let mut undecided = 0;
        for record in records {
            match others {
                _ if chosen.contains_key(record) => {}
                Some(side) => {
                    chosen.insert(record.to_owned(), side);
                }
                None => undecided += 1,
            }
        }
        if undecided > 0 {
            return Err(ErrorKind::PackageRefused(
                ai7_protocol::error::PackageRefused::Undecided {
                    conflicts: undecided,
                },
            )
            .into());
        }
        Ok(chosen)
    }

    /// 要选的还是不是这几处。
    pub(super) fn same_conflicts(&self, other: &Self) -> bool {
        let records = |merge: &Self| -> BTreeSet<String> {
            merge
                .conflicts
                .iter()
                .map(|one| one.record.clone())
                .collect()
        };
        records(self) == records(other)
    }
}

/// 预览以后现在的库又变了。
pub(super) fn outdated() -> ServiceError {
    use ai7_protocol::{error::EditStale, message::DataVersion};
    ErrorKind::EditStale(EditStale::CatalogChanged {
        base: DataVersion(0),
        current: DataVersion(0),
    })
    .into()
}

fn page<T: Clone>(all: &[T], after: Option<&Cursor>) -> Page<T> {
    let from = after
        .and_then(|cursor| cursor.0.parse().ok())
        .unwrap_or(0)
        .min(all.len());
    let to = (from + PAGE).min(all.len());
    Page {
        items: all[from..to].to_vec(),
        unreadable: Vec::new(),
        next: (to < all.len()).then(|| Cursor(to.to_string())),
    }
}

/// 冲突用的号。
fn record(scope: Option<BookId>, table: &str, id: &str) -> String {
    let scope = scope.map_or_else(|| "library".into(), |book| book.to_string());
    format!("{scope}/{table}/{id}")
}

/// 把比出来的结果写成给编辑看的样子。
pub(super) fn describe(
    plan: &Plan,
    library: &Path,
    ours: &dyn Fn(BookId) -> Option<PathBuf>,
    package: &Package,
    id: PackageId,
) -> Result<Merge, ServiceError> {
    let catalog = joined(library, &package.library(), false)?;
    let mut lines = Lines::default();
    let mut books = Vec::new();
    let mut conflicts = Vec::new();
    let mut changes = plan.library.changes();
    lines.add(&plan.library.lines);
    // 书目里每一处说的是哪本书。
    let mut of_book: HashMap<String, Vec<MergeConflict>> = HashMap::new();
    let mut touched: HashSet<String> = HashSet::new();
    for item in &plan.library.items {
        let book: Option<String> = match item.table {
            "books" => Some(item.id.clone()),
            "book_people" | "book_credits" => catalog
                .query_row(
                    &format!("SELECT book FROM theirs.{} WHERE id = ?1", item.table),
                    [&item.id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(unreadable)?,
            _ => None,
        };
        if let Some(book) = &book
            && item.action != Action::Adopt
        {
            touched.insert(book.clone());
        }
        if item.action != Action::Conflict {
            continue;
        }
        let what = if item.table == "books" {
            MergeWhat::Books
        } else {
            item.what
        };
        let other = item.instead_of.as_deref().unwrap_or(&item.id);
        let conflict = MergeConflict {
            record: record(None, item.table, &item.id),
            what,
            book: None,
            ours: words(&catalog, "main", item.table, other).map_err(unreadable)?,
            theirs: words(&catalog, "theirs", item.table, &item.id).map_err(unreadable)?,
        };
        match book {
            Some(book) => of_book.entry(book).or_default().push(conflict),
            None => conflicts.push(conflict),
        }
    }
    for (book, plan) in &plan.books {
        let key = book.id.to_string();
        let mut here = of_book.remove(&key).unwrap_or_default();
        for one in &mut here {
            one.book = Some(book.clone());
        }
        let result = match plan {
            BookPlan::Added => {
                changes = true;
                lines.count(MergeWhat::Books, ADDED, 1);
                MergeBookResult::Added
            }
            BookPlan::SameTitle(other) => MergeBookResult::SameTitle { here: *other },
            BookPlan::Missing => MergeBookResult::Missing,
            BookPlan::Broken => {
                changes = true;
                here.push(MergeConflict {
                    record: record(Some(book.id), "database", &key),
                    what: MergeWhat::Books,
                    book: Some(book.clone()),
                    ours: Some("现在这一本读不出来".into()),
                    theirs: Some("换成备份包里的这一本".into()),
                });
                lines.count(MergeWhat::Books, CONFLICTS, 1);
                MergeBookResult::Conflicts {
                    count: here.len() as u32,
                }
            }
            BookPlan::Merge(plan) => {
                changes |= plan.changes();
                lines.add(&plan.lines);
                if let Some(path) = ours(book.id) {
                    let connection = joined(&path, &package.book(book.id), false)?;
                    for item in &plan.items {
                        if item.action != Action::Conflict {
                            continue;
                        }
                        let other = item.instead_of.as_deref().unwrap_or(&item.id);
                        here.push(MergeConflict {
                            record: record(Some(book.id), item.table, &item.id),
                            what: item.what,
                            book: Some(book.clone()),
                            ours: words(&connection, "main", item.table, other)
                                .map_err(unreadable)?,
                            theirs: words(&connection, "theirs", item.table, &item.id)
                                .map_err(unreadable)?,
                        });
                    }
                }
                let updated = plan.appended > 0
                    || touched.contains(&key)
                    || plan.items.iter().any(|item| item.action != Action::Adopt);
                let (column, result) = if !here.is_empty() {
                    let count = here.len() as u32;
                    (CONFLICTS, MergeBookResult::Conflicts { count })
                } else if updated {
                    (UPDATED, MergeBookResult::Updated)
                } else {
                    (SAME, MergeBookResult::Same)
                };
                lines.count(MergeWhat::Books, column, 1);
                result
            }
        };
        conflicts.append(&mut here);
        books.push(MergeBook {
            book: book.clone(),
            result,
        });
    }
    // 包里只有书目、没有书库的书的冲突。
    conflicts.extend(of_book.into_values().flatten());
    Ok(Merge {
        preview: MergePreview {
            package: id,
            lines: lines.done(),
            conflicts: conflicts.len() as u32,
            left_out: vec![MergeWhat::Settings],
        },
        books,
        conflicts,
        changes,
    })
}

/// 一条记录现在的样子，用编辑认得的话。删掉了是空的。
fn words(
    connection: &Connection,
    schema: &str,
    table: &str,
    id: &str,
) -> rusqlite::Result<Option<String>> {
    let s = schema;
    let sql = match table {
        "books" => format!(
            "SELECT '《' || b.title || '》' || coalesce('　书号 ' || b.number, '')
                 || coalesce('　书系 ' || s.name, '') || coalesce('　第 ' || b.volume || ' 卷', '')
                 || CASE b.stage WHEN 'editing' THEN '　在编' WHEN 'published' THEN '　已出版'
                    ELSE '' END
             FROM {s}.books AS b LEFT JOIN {s}.series AS s ON s.id = b.series
             WHERE b.id = ?1 AND b.state = 'ready'"
        ),
        "series" | "people" | "versions" | "sources" => {
            format!("SELECT name FROM {s}.{table} WHERE id = ?1")
        }
        "book_people" => format!(
            "SELECT p.name || '（' || CASE w.role WHEN 'author' THEN '作者' WHEN 'editor' THEN '责编'
                 WHEN 'proofreader' THEN '校对' WHEN 'designer' THEN '美编'
                 WHEN 'translator' THEN '译者' ELSE '外审' END || '）'
             FROM {s}.book_people AS w JOIN {s}.people AS p ON p.id = w.person WHERE w.id = ?1"
        ),
        "book_credits" => format!(
            "SELECT '作者：' || authors || '；责编：' || editors FROM {s}.book_credits WHERE id = ?1"
        ),
        "word_lists" => format!(
            "SELECT name || CASE enabled WHEN 0 THEN '（停用）' ELSE '（启用）' END
             FROM {s}.word_lists WHERE id = ?1"
        ),
        // 设置的值是给程序读的，只说是哪一边的。
        "settings" => {
            let side = if schema == "main" {
                "这台电脑上现在的设置"
            } else {
                "备份包里的设置"
            };
            format!("SELECT '{side}' FROM {s}.settings WHERE id = ?1")
        }
        "rules" => format!("SELECT text FROM {s}.rules WHERE id = ?1"),
        "paragraphs" => format!("SELECT text FROM {s}.paragraphs WHERE id = ?1"),
        "chapters" => format!(
            "SELECT coalesce(c.title, p.text) FROM {s}.chapters AS c
             JOIN {s}.paragraphs AS p ON p.id = c.opens WHERE c.id = ?1"
        ),
        "briefs" => format!("SELECT content FROM {s}.briefs WHERE id = ?1"),
        "rounds" => format!(
            "SELECT '第 ' || number || ' 稿' || coalesce('　' || name, '')
             FROM {s}.rounds WHERE id = ?1"
        ),
        "marks" => format!(
            "SELECT CASE kind WHEN 'suggestion' THEN '修改建议' WHEN 'comment' THEN '批注'
                 WHEN 'note' THEN '便签' ELSE '高亮' END
                 || '：“' || quote || '”' || coalesce(' 改为“' || replacement || '”', '')
                 || coalesce('　' || body, '')
                 || CASE state WHEN 'open' THEN '（待处置）' WHEN 'accepted' THEN '（已接受）'
                    WHEN 'rejected' THEN '（不采纳）' ELSE '（已处理）' END
             FROM {s}.marks WHERE id = ?1"
        ),
        _ => return Ok(None),
    };
    let found: Option<Option<String>> = connection
        .query_row(&sql, [id], |row| row.get(0))
        .optional()?;
    Ok(found.flatten().map(shortened))
}

fn shortened(text: String) -> String {
    const MOST: usize = 2000;
    match text.char_indices().nth(MOST) {
        Some((at, _)) => format!("{}……", &text[..at]),
        None => text,
    }
}

/// 把比出来的结果做到 `ours` 上。`ours` 是备换的那一份，不是现在用着的库。
///
/// `chosen` 是编辑对每一处冲突的选择。
pub(super) fn apply_library(
    ours: &Path,
    theirs: &Path,
    plan: &DbPlan,
    chosen: &HashMap<String, MergeSide>,
    among: Among<'_>,
) -> Result<(), ServiceError> {
    apply(ours, theirs, plan, None, chosen, Some(among))
}

pub(super) fn apply_book(
    ours: &Path,
    theirs: &Path,
    plan: &DbPlan,
    book: BookId,
    chosen: &HashMap<String, MergeSide>,
) -> Result<(), ServiceError> {
    apply(ours, theirs, plan, Some(book), chosen, None)
}

/// 恢复一本书的书目条目：这本书的行照包里的，它用到的人和书系没有的补上。
pub(super) fn restore_entry(
    library: &Path,
    theirs: &Path,
    book: BookId,
) -> Result<(), ServiceError> {
    let connection = joined(library, theirs, false)?;
    let among = Among::Only(book);
    let mut plan = compare(
        &connection,
        LIBRARY,
        &[LIBRARY_APPEND],
        Some(among),
        true,
        &HashSet::new(),
    )
    .map_err(unreadable)?;
    // 人和书系别的书也在用，只补没有的，不照着改。
    plan.items
        .retain(|item| !matches!(item.table, "series" | "people") || item.action == Action::Added);
    drop(connection);
    let connection = joined(library, theirs, true)?;
    let id = book.to_string();
    let extra = || -> rusqlite::Result<()> {
        connection.execute_batch("PRAGMA foreign_keys = OFF; BEGIN")?;
        // 包里这本书没有的署名，现在库里的要去掉。
        for table in ["book_people", "book_credits"] {
            connection.execute(
                &format!(
                    "DELETE FROM main.{table} WHERE book = ?1
                     AND id NOT IN (SELECT id FROM theirs.{table} WHERE book = ?1)"
                ),
                [&id],
            )?;
        }
        connection.execute_batch("COMMIT")
    };
    extra().map_err(not_written)?;
    drop(connection);
    apply(library, theirs, &plan, None, &HashMap::new(), Some(among))?;
    let connection = joined(library, theirs, true)?;
    connection
        .execute("UPDATE books SET state = 'ready' WHERE id = ?1", [&id])
        .map_err(not_written)?;
    Ok(())
}

fn apply(
    ours: &Path,
    theirs: &Path,
    plan: &DbPlan,
    book: Option<BookId>,
    chosen: &HashMap<String, MergeSide>,
    among: Option<Among<'_>>,
) -> Result<(), ServiceError> {
    let connection = joined(ours, theirs, true)?;
    // 先后照着包里的放，要在动手以前认出哪些是新的。
    let tables = if book.is_some() { BOOK } else { LIBRARY };
    let appends: &[&[Append]] = if book.is_some() {
        &[BOOK_APPEND]
    } else {
        &[LIBRARY_APPEND, WORD_LIST_APPEND]
    };
    let take = |item: &Item| match item.action {
        Action::Added | Action::Updated | Action::Adopt => true,
        Action::Gone => false,
        Action::Conflict => {
            chosen.get(&record(book, item.table, &item.id)) == Some(&MergeSide::Theirs)
        }
    };
    let body = || -> rusqlite::Result<()> {
        if let Some(among) = among {
            among.prepare(&connection)?;
        }
        // 父记录删不删、补不补，最后一起收拾；收拾完再整库核外键。
        connection.execute_batch("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE")?;
        let (mut moved, mut fresh) = (Vec::new(), HashSet::new());
        let mut rounds = HashMap::new();
        for table in tables {
            for item in plan.items.iter().filter(|item| item.table == table.name) {
                if !take(item) || !has_row(&connection, "theirs", item.table, &item.id)? {
                    continue;
                }
                if item.table == "paragraphs" {
                    moved.push(item.id.clone());
                    if !has_row(&connection, "main", item.table, &item.id)? {
                        fresh.insert(item.id.clone());
                    }
                }
                copy_row(&connection, item, &mut rounds)?;
            }
        }
        for append in appends.iter().flat_map(|one| one.iter()) {
            let mut columns = columns(&connection, append.name)?;
            columns.retain(|column| column != "seq");
            let columns = columns.join(", ");
            let condition = among.map_or("1", |among| among.condition(append.name));
            let only = append.only.unwrap_or("1");
            connection.execute(
                &format!(
                    "INSERT OR IGNORE INTO main.{name} ({columns})
                     SELECT {columns} FROM theirs.{name} AS t WHERE ({condition}) AND ({only})
                     ORDER BY {}",
                    append.keys.join(", "),
                    name = append.name
                ),
                [],
            )?;
        }
        for table in tables.iter().rev() {
            for item in plan.items.iter().filter(|item| item.table == table.name) {
                if take(item) && !has_row(&connection, "theirs", item.table, &item.id)? {
                    if !referenced(&connection, item.table, &item.id)? {
                        delete_row(&connection, item.table, &item.id)?;
                        copy_tombstone(&connection, &item.id)?;
                    }
                    copy_history(&connection, &item.id)?;
                }
            }
        }
        for item in &plan.items {
            if !take(item) {
                copy_history(&connection, &item.id)?;
                if item.action == Action::Gone {
                    copy_tombstone(&connection, &item.id)?;
                }
            }
        }
        if book.is_some() {
            renumber(&connection, &rounds)?;
            place(&connection, moved, &fresh)?;
            mend(&connection)?;
            // 撤销记录是照原来的稿子记的，稿子并过以后退回去会对不上。
            if plan.items.iter().any(take) {
                connection.execute_batch("DELETE FROM edit_steps; DELETE FROM edits")?;
            }
        } else {
            connection.execute_batch(
                "DELETE FROM original_uses WHERE book NOT IN (SELECT id FROM books);
                 DELETE FROM book_people WHERE book NOT IN (SELECT id FROM books);
                 DELETE FROM book_credits WHERE book NOT IN (SELECT id FROM books);
                 INSERT OR IGNORE INTO people (id, name, note) SELECT id, name, note
                     FROM theirs.people WHERE id IN (SELECT person FROM main.book_people)
                     AND id NOT IN (SELECT id FROM main.people);
                 DELETE FROM book_people WHERE person NOT IN (SELECT id FROM people);
                 INSERT OR IGNORE INTO series (id, name, note) SELECT id, name, note
                     FROM theirs.series WHERE id IN (SELECT series FROM main.books)
                     AND id NOT IN (SELECT id FROM main.series);
                 UPDATE books SET series = NULL WHERE series IS NOT NULL
                     AND series NOT IN (SELECT id FROM series)",
            )?;
        }
        connection.execute_batch("COMMIT")
    };
    body().map_err(not_written)?;
    connection.close().map_err(|(_, error)| not_written(error))
}

fn has_row(connection: &Connection, schema: &str, table: &str, id: &str) -> rusqlite::Result<bool> {
    connection
        .prepare_cached(&format!("SELECT 1 FROM {schema}.{table} WHERE id = ?1"))?
        .exists([id])
}

/// 照对方的加或改，再补抄来历、把版次设成对方的（3.5 节“合并一条记录”）。
fn copy_row(
    connection: &Connection,
    item: &Item,
    rounds: &mut HashMap<String, i64>,
) -> rusqlite::Result<()> {
    let (table, id) = (item.table, &item.id);
    if let Some(other) = &item.instead_of {
        delete_row(connection, table, other)?;
    }
    if table == "rounds" {
        // 两边的稿次号会撞：先放一个谁也不用的负数，全放完再排。
        let number: i64 = connection.query_row(
            "SELECT number FROM theirs.rounds WHERE id = ?1",
            [id],
            |row| row.get(0),
        )?;
        rounds.insert(id.clone(), number);
    }
    let parked = -1_000_000 - rounds.len() as i64;
    let mut all = columns(connection, table)?;
    // `seq` 是这个库里自己排的先后，不抄。
    all.retain(|column| !matches!(column.as_str(), "rev" | "title_key" | "seq"));
    let values: Vec<String> = all
        .iter()
        .map(|column| match (table, column.as_str()) {
            ("rounds", "number") => parked.to_string(),
            _ => column.clone(),
        })
        .collect();
    if has_row(connection, "main", table, id)? {
        let (set, from): (Vec<_>, Vec<_>) = all
            .iter()
            .zip(&values)
            .filter(|(column, _)| *column != "id" && !not_copied(table, column))
            .map(|(column, value)| (column.clone(), value.clone()))
            .unzip();
        connection.execute(
            &format!(
                "UPDATE main.{table} SET ({}) = (SELECT {} FROM theirs.{table} WHERE id = ?1)
                 WHERE id = ?1",
                set.join(", "),
                from.join(", ")
            ),
            [id],
        )?;
    } else {
        connection.execute(
            &format!(
                "INSERT INTO main.{table} ({}) SELECT {} FROM theirs.{table} WHERE id = ?1",
                all.join(", "),
                values.join(", ")
            ),
            [id],
        )?;
    }
    copy_history(connection, id)?;
    connection.execute(
        &format!(
            "UPDATE main.{table} SET rev = (SELECT rev FROM theirs.{table} WHERE id = ?1)
             WHERE id = ?1"
        ),
        [id],
    )?;
    connection.execute("DELETE FROM main.tombstones WHERE record = ?1", [id])?;
    copy_tombstone(connection, id)
}

fn delete_row(connection: &Connection, table: &str, id: &str) -> rusqlite::Result<()> {
    let children: &[&str] = match table {
        "versions" => &["DELETE FROM main.version_chapters WHERE version = ?1"],
        "rounds" => &["DELETE FROM main.round_paragraphs WHERE round = ?1"],
        "word_lists" => &[
            "DELETE FROM main.word_list_entries WHERE version IN
                 (SELECT id FROM main.word_list_versions WHERE list = ?1)",
            "DELETE FROM main.word_list_versions WHERE list = ?1",
        ],
        _ => &[],
    };
    for sql in children {
        connection.execute(sql, [id])?;
    }
    connection
        .execute(&format!("DELETE FROM main.{table} WHERE id = ?1"), [id])
        .map(drop)
}

/// 还有别的记录指着它，删了稿子就对不上了。
fn referenced(connection: &Connection, table: &str, id: &str) -> rusqlite::Result<bool> {
    let sql = match table {
        "versions" => {
            "SELECT 1 FROM rounds WHERE content = ?1
             UNION ALL SELECT 1 FROM final_versions WHERE version = ?1
             UNION ALL SELECT 1 FROM exports WHERE version = ?1"
        }
        "sources" => "SELECT 1 FROM rounds WHERE source = ?1",
        "rounds" => "SELECT 1 FROM marks WHERE round = ?1",
        "people" => "SELECT 1 FROM book_people WHERE person = ?1",
        "series" => "SELECT 1 FROM books WHERE series = ?1",
        _ => return Ok(false),
    };
    connection.prepare_cached(sql)?.exists([id])
}

fn copy_history(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    connection
        .prepare_cached(
            "INSERT INTO main.record_history (record, kind, rev, prev, gone, borrowed, content, at)
             SELECT record, kind, rev, prev, gone, 1, content, at FROM theirs.record_history
             WHERE record = ?1 ORDER BY seq ON CONFLICT DO NOTHING",
        )?
        .execute([id])
        .map(drop)
}

fn copy_tombstone(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    connection
        .prepare_cached(
            "INSERT OR REPLACE INTO main.tombstones (record, kind, rev, at)
             SELECT record, kind, rev, at FROM theirs.tombstones WHERE record = ?1",
        )?
        .execute([id])
        .map(drop)
}

/// 两台电脑各收了一稿、号相同：按收到的时间重新排，不当成冲突。
/// `taken` 是照对方抄来的稿次和它在对方那里的号。
fn renumber(connection: &Connection, taken: &HashMap<String, i64>) -> rusqlite::Result<()> {
    if taken.is_empty() {
        return Ok(());
    }
    type Round = (String, String, i64, i64);
    let all: Vec<Round> = connection
        .prepare("SELECT manuscript, id, number, received_at FROM rounds")?
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut manuscripts: BTreeMap<String, Vec<(i64, i64, String, i64)>> = BTreeMap::new();
    for (manuscript, id, now, received) in all {
        let wanted = taken.get(&id).copied().unwrap_or(now);
        manuscripts
            .entry(manuscript)
            .or_default()
            .push((received, wanted, id, now));
    }
    let set = "UPDATE rounds SET number = ?2 WHERE id = ?1";
    let mut parked = -2_000_000;
    for rounds in manuscripts.values_mut() {
        rounds.sort();
        let distinct: HashSet<i64> = rounds.iter().map(|one| one.1).collect();
        let collide = distinct.len() < rounds.len();
        let finals: Vec<(String, i64, i64)> = rounds
            .iter()
            .enumerate()
            .map(|(at, (_, wanted, id, now))| {
                let number = if collide { at as i64 + 1 } else { *wanted };
                (id.clone(), number, *now)
            })
            .filter(|(_, number, now)| number != now)
            .collect();
        for (id, ..) in &finals {
            parked -= 1;
            connection.execute(set, params![id, parked])?;
        }
        for (id, number, _) in &finals {
            connection.execute(set, params![id, number])?;
            // 号和对方的一样，版次也要和对方一样。
            if taken.get(id) == Some(number) {
                connection.execute(
                    "UPDATE rounds SET rev = (SELECT rev FROM theirs.rounds WHERE id = ?1)
                     WHERE id = ?1",
                    [id],
                )?;
            }
        }
    }
    Ok(())
}

/// 照对方抄来的段落，按它在对方那里前后挨着哪一段来放，不照抄 `place` 的数。
/// 这边原来就有、前后关系没变的不动。
fn place(
    connection: &Connection,
    moved: Vec<String>,
    fresh: &HashSet<String>,
) -> rusqlite::Result<()> {
    if moved.is_empty() {
        return Ok(());
    }
    let order: Vec<(String, String, String)> = connection
        .prepare(
            "SELECT manuscript, part, id FROM theirs.paragraphs
             ORDER BY manuscript, part, place, id",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut here = connection.prepare(
        "SELECT place FROM main.paragraphs WHERE id = ?1 AND manuscript = ?2 AND part = ?3",
    )?;
    // 还没放好的段落不能拿来当邻居。
    let mut pending: HashSet<String> = moved.into_iter().collect();
    for at in 0..order.len() {
        let (manuscript, part, id) = &order[at];
        if !pending.contains(id) {
            continue;
        }
        let mut find = |other: &(String, String, String)| -> rusqlite::Result<Option<i64>> {
            if other.0 != *manuscript || other.1 != *part || pending.contains(&other.2) {
                return Ok(None);
            }
            here.query_row([&other.2, manuscript, part], |row| row.get(0))
                .optional()
        };
        let mut before = None;
        for other in order[..at].iter().rev() {
            before = find(other)?;
            if before.is_some() || other.0 != *manuscript || other.1 != *part {
                break;
            }
        }
        let mut after = None;
        for other in &order[at + 1..] {
            after = find(other)?;
            if after.is_some() || other.0 != *manuscript || other.1 != *part {
                break;
            }
        }
        let now: i64 = here_place(connection, id)?;
        let fits =
            before.is_none_or(|before| before < now) && after.is_none_or(|after| now < after);
        pending.remove(id);
        if fits && !fresh.contains(id) {
            continue;
        }
        let skip: Vec<&String> = pending.iter().collect();
        let next_to = |from: i64, forward: bool| -> rusqlite::Result<Option<i64>> {
            let (compare, order) = if forward { (">", "ASC") } else { ("<", "DESC") };
            let mut query = connection.prepare_cached(&format!(
                "SELECT id, place FROM main.paragraphs
                 WHERE manuscript = ?1 AND part = ?2 AND place {compare} ?3
                 ORDER BY place {order}, id"
            ))?;
            let mut rows = query.query(params![manuscript, part, from])?;
            while let Some(row) = rows.next()? {
                let other: String = row.get(0)?;
                if other != *id && !skip.contains(&&other) {
                    return Ok(Some(row.get(1)?));
                }
            }
            Ok(None)
        };
        let new = match (before, after) {
            (Some(low), _) => match next_to(low, true)? {
                None => low + GAP,
                Some(high) if high - low >= 2 => low + (high - low) / 2,
                Some(_) => {
                    for sql in [
                        "UPDATE main.paragraphs SET place = place + ?4, shifts = shifts + 1
                         WHERE manuscript = ?1 AND part = ?2 AND place > ?3 AND id <> ?5",
                        "UPDATE main.retired_paragraphs SET place = place + ?4
                         WHERE manuscript = ?1 AND part = ?2 AND place > ?3 AND id <> ?5",
                    ] {
                        connection.execute(sql, params![manuscript, part, low, GAP, id])?;
                    }
                    low + GAP / 2
                }
            },
            (None, Some(high)) => match next_to(high, false)? {
                Some(low) if high - low >= 2 => low + (high - low) / 2,
                _ => high - GAP,
            },
            (None, None) => continue,
        };
        connection.execute(
            "UPDATE main.paragraphs SET place = ?2, shifts = shifts + 1 WHERE id = ?1",
            params![id, new],
        )?;
    }
    Ok(())
}

fn here_place(connection: &Connection, id: &str) -> rusqlite::Result<i64> {
    connection
        .prepare_cached("SELECT place FROM main.paragraphs WHERE id = ?1")?
        .query_row([id], |row| row.get(0))
}

/// 一边删了、另一边新加的东西还指着：版本和原件从包里补回来，挂不上的分章和稿次摘掉。
fn mend(connection: &Connection) -> rusqlite::Result<()> {
    for (table, wanted) in [
        ("sources", "SELECT source FROM main.rounds"),
        (
            "versions",
            "SELECT content FROM main.rounds UNION SELECT version FROM main.final_versions
             UNION SELECT version FROM main.exports",
        ),
    ] {
        let mut all = columns(connection, table)?;
        all.retain(|column| column != "rev" && column != "seq");
        let all = all.join(", ");
        connection.execute(
            &format!(
                "INSERT OR IGNORE INTO main.{table} ({all}) SELECT {all} FROM theirs.{table}
                 WHERE id IN ({wanted}) AND id NOT IN (SELECT id FROM main.{table})"
            ),
            [],
        )?;
    }
    connection.execute_batch(
        "INSERT OR IGNORE INTO main.version_chapters
             SELECT * FROM theirs.version_chapters WHERE version IN (SELECT id FROM main.versions);
         UPDATE main.marks SET round = NULL
             WHERE round IS NOT NULL AND round NOT IN (SELECT id FROM main.rounds);
         DELETE FROM main.chapters WHERE opens NOT IN (SELECT id FROM main.paragraphs)",
    )
}
