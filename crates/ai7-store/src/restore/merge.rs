//! 两边的记录怎么比、怎么并。比和并用同一套判断，所以预览说的和合并做的是一回事。
//!
//! 只看版次和来历，不看时钟（3.5 节）：两边版次相同没有分歧；一边的版次在另一边的来历里，另一边更新；
//! 互相都找不到，两边都改过，交编辑。现在的库接在 `main`，包里的接在 `theirs`。
//!
//! 这里管一条一条合的记录。一本书的段落、先后、分章、标记和处置是一个整体，在 [`body`](super::body)。

use std::{
    collections::{BTreeMap, HashMap, HashSet},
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
    body::{self, BodyPlan},
    package::read_only,
    tables::{
        AFTER_BODY, Append, BODY, BODY_APPEND, BOOK, BOOK_APPEND, BOOK_TRACES, LIBRARY,
        LIBRARY_APPEND, Mutable, WORD_LIST_APPEND,
    },
    words,
};
use crate::{
    digest::{self, Hash},
    not_written,
    shelf::Shelf,
    title, unreadable,
};

/// 一页多少条。
const PAGE: usize = 100;

/// 一条要动手的记录。
#[derive(Debug, Clone)]
pub(super) struct Item {
    table: &'static str,
    id: String,
    action: Action,
    what: MergeWhat,
    /// 库里同一件东西现在用着的另一个编号。
    instead_of: Option<String>,
    /// 比的时候这边是哪一版。预览以后变了，编辑看过的就不作数。
    seen: Hash,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    Added,
    Updated,
    /// 两边各自改成了一样的，跟对方的版次。
    Adopt,
    /// 只抄删除记号和来历。
    Gone,
    /// 草稿两边都改过：这边的不动，包里的另存一份，见 [`KEEP_DRAFT`] 和 [`keep_aside`]。
    Beside,
    Conflict,
}

#[derive(Debug, Default)]
pub(super) struct Lines(BTreeMap<MergeWhat, [u32; 5]>);

pub(super) const ADDED: usize = 0;
pub(super) const SAME: usize = 1;
pub(super) const UPDATED: usize = 2;
pub(super) const KEPT: usize = 3;
pub(super) const CONFLICTS: usize = 4;

impl Lines {
    pub(super) fn count(&mut self, what: MergeWhat, column: usize, by: u32) {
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
    /// 并本社库时用：各本书里算下来，那边走得更远的任务。任务页的摘要照它改，见 `tables.rs`。
    advanced: Vec<String>,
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
                "book_people" | "book_credits" | "series_changes" | "original_uses"
                | "task_list" | "outcomes" | "series_volumes" | "series_facts"
                | "series_corrections" | "series_exclusions" => {
                    "t.book NOT IN (SELECT id FROM temp.chosen)"
                }
                // 没有写书的是总开关。
                "learning_switches" => {
                    "(t.book IS NULL OR t.book NOT IN (SELECT id FROM temp.chosen))"
                }
                "reuse_grants" => {
                    "t.from_book NOT IN (SELECT id FROM temp.chosen)
                         AND t.to_book NOT IN (SELECT id FROM temp.chosen)"
                }
                "legacy_objects" => "t.record NOT IN (SELECT id FROM temp.chosen)",
                _ => "1",
            },
            Self::Only(_) => match table {
                "books" => "t.id IN (SELECT id FROM temp.chosen)",
                "book_people" | "book_credits" | "original_uses" | "task_list" | "outcomes"
                | "learning_switches" | "series_volumes" | "series_facts" => {
                    "t.book IN (SELECT id FROM temp.chosen)"
                }
                "revocations" => {
                    "t.id IN (SELECT revocation FROM theirs.repair_queue WHERE book IN
                             (SELECT id FROM temp.chosen))"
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

pub(super) fn columns(connection: &Connection, table: &str) -> rusqlite::Result<Vec<String>> {
    // `hidden` 不是 0 的是算出来的列，写不进去。
    connection
        .prepare("SELECT name FROM pragma_table_xinfo(?1, 'main') WHERE hidden = 0 ORDER BY cid")?
        .query_map([table], |row| row.get(0))?
        .collect()
}

/// 比内容时不看的列：编号、版次，和不算内容的数。
pub(super) fn not_content(table: &str, column: &str) -> bool {
    matches!(column, "id" | "rev" | "format")
        || match table {
            "books" => matches!(
                column,
                "characters"
                    | "paragraphs"
                    | "round"
                    | "counted_at"
                    | "touched_at"
                    | "created_at"
                    | "title_key"
            ),
            "paragraphs" => matches!(column, "place" | "shifts"),
            "rules" | "marks" => column == "created_at",
            "document_drafts" => matches!(column, "at" | "edits"),
            "asides" => column == "edits",
            "standards" | "materials" | "exemplars" | "skill_uses" | "rule_suggestions"
            | "habits" | "skill_drafts" | "agreements" | "conversations" | "work_files" => {
                column == "at"
            }
            _ => false,
        }
}

/// 抄对方的内容时不动的列：书目的数各算各的。
fn not_copied(table: &str) -> &'static [&'static str] {
    match table {
        "books" => &["touched_at", "created_at", "title_key"],
        _ => &[],
    }
}

/// 两边的两条内容一样不一样：`?1` 是包里的编号，`?2` 是这边的。
pub(super) fn same_content<'a>(
    connection: &'a Connection,
    table: &str,
) -> rusqlite::Result<rusqlite::Statement<'a>> {
    let mut columns = columns(connection, table)?;
    columns.retain(|column| !not_content(table, column));
    let same: Vec<_> = columns
        .iter()
        .map(|column| format!("a.{column} IS b.{column}"))
        .collect();
    connection.prepare(&format!(
        "SELECT 1 FROM main.{table} AS a JOIN theirs.{table} AS b
         WHERE b.id = ?1 AND a.id = ?2 AND {}",
        same.join(" AND ")
    ))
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

pub(super) fn known(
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

/// 包里的 `now` 这一版，沿着来历一版一版往前，追不追得到这边的 `then`。
///
/// 来历里有 `then` 还不够：合并时没有选上的那一边，来历也抄过来，见 [`known`]。
fn went_on(
    connection: &Connection,
    record: &str,
    now: &[u8],
    then: &[u8],
) -> rusqlite::Result<bool> {
    connection
        .prepare_cached(
            "WITH RECURSIVE back (rev) AS (
                 SELECT ?2 UNION
                 SELECT h.prev FROM back JOIN theirs.record_history AS h
                     ON h.record = ?1 AND h.rev = back.rev WHERE h.prev IS NOT NULL)
             SELECT 1 FROM back WHERE rev = ?3",
        )?
        .exists(params![record, now, then])
}

/// 一本书一边删掉了，另一边在那以后改过稿子。改了没有只有书库知道，由看过书库的告诉这里。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Contest {
    /// 这边删掉了，包里改过。
    RemovedHere,
    /// 包里删掉了，这边改过。
    RemovedThere,
}

/// 各本书里那边走得更远的任务，写在 `temp.advanced` 上给本社库的条件用。
fn note_advanced(connection: &Connection, tasks: &[String]) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS advanced (id TEXT PRIMARY KEY);
         DELETE FROM temp.advanced",
    )?;
    let mut insert = connection.prepare("INSERT INTO temp.advanced VALUES (?1)")?;
    for task in tasks {
        insert.execute([task])?;
    }
    Ok(())
}

/// 一本书里有哪些任务那边走得更远。和并书库时用的是同一个条件。
fn advanced(connection: &Connection) -> rusqlite::Result<Vec<String>> {
    let tasks = BOOK_APPEND.iter().find(|append| append.name == "tasks");
    let (_, further) = tasks.and_then(|tasks| tasks.ahead).expect("任务有先后");
    connection
        .prepare(&format!(
            "SELECT t.id FROM theirs.tasks AS t JOIN main.tasks AS m ON m.id = t.id WHERE {further}"
        ))?
        .query_map([], |row| row.get(0))?
        .collect()
}

/// 比一个库。`force` 是恢复：不问谁新，一律照包里的。`contested` 里的书目记录不自动定，交编辑。
///
/// 比本社库以前要先 [`note_advanced`]。
fn compare(
    connection: &Connection,
    tables: &'static [Mutable],
    appends: &[&[Append]],
    among: Option<Among<'_>>,
    force: bool,
    contested: &HashMap<String, Contest>,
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
        let mut same_content = same_content(connection, table.name)?;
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
            // 没存成一版的草稿不拿去问编辑：这边没有草稿就用包里的，两边都有就都留下。
            if table.name == "document_drafts" && action == Some(Action::Conflict) {
                (action, column) = if ours.get(id).is_some_and(|ours| ours.row) {
                    (Some(Action::Beside), Some(KEPT))
                } else {
                    (Some(Action::Updated), Some(UPDATED))
                };
            }
            // 改稿也不问。那边是从这边这一版接着走的（采用以后又撤销），照那边的。不然哪一边采用或丢弃了，
            // 就算了结；两边都了结了、都没了结，用这边的。没用上的那一边如果手改过，它的字另存一份。
            if table.name == "asides" && matches!(action, Some(Action::Updated | Action::Conflict))
            {
                let went_on = match ours.get(id) {
                    Some(ours) => went_on(connection, id, &theirs.rev, &ours.rev)?,
                    None => false,
                };
                (action, column) = if !went_on
                    && (settled(connection, "main", id)?
                        || (action == Some(Action::Conflict)
                            && !settled(connection, "theirs", id)?))
                {
                    (Some(Action::Beside), Some(KEPT))
                } else {
                    (Some(Action::Updated), Some(UPDATED))
                };
            }
            // 选过“用现在的”以后，包里的删除已经见过，不再动手，也就不再问。
            let contest = contested.get(id).filter(|_| table.name == "books");
            if contest.is_some_and(|contest| {
                *contest == Contest::RemovedHere || action == Some(Action::Updated)
            }) {
                (action, column) = (Some(Action::Conflict), Some(CONFLICTS));
            }
            if let Some(column) = column {
                plan.lines.count(what, column, 1);
            }
            if let Some(action) = action {
                let ours = ours.get(instead_of.as_ref().unwrap_or(id));
                let seen = digest::Digest::default().hash(ours.map_or(&[], |ours| &ours.rev));
                plan.items.push(Item {
                    table: table.name,
                    id: id.clone(),
                    action,
                    what,
                    instead_of,
                    seen: seen.done(),
                });
            }
        }
    }
    let condition = |append: &Append| condition(append.name).to_owned();
    for appends in appends {
        plan.appended += count_appends(connection, appends, &condition, &mut plan.lines)?;
    }
    Ok(plan)
}

/// 只追加的记录里包里有几条、这边没有的有几条、包里走得更远的有几条，记进 `lines`。返回后两样的条数。
pub(super) fn count_appends(
    connection: &Connection,
    appends: &[Append],
    condition: &dyn Fn(&Append) -> String,
    lines: &mut Lines,
) -> rusqlite::Result<u32> {
    let mut all = 0;
    for append in appends {
        if append.what.is_none() && !append.strict {
            continue;
        }
        let only = append.only.filter(|_| append.strict).unwrap_or("1");
        let further = append.ahead.map_or("0", |(_, further)| further);
        let (total, added, ahead): (u32, u32, u32) = connection.query_row(
            &format!(
                "SELECT count(*),
                     count(*) FILTER (WHERE ({only}) AND NOT EXISTS
                         (SELECT 1 FROM main.{name} AS m WHERE {keys})),
                     count(*) FILTER (WHERE EXISTS
                         (SELECT 1 FROM main.{name} AS m WHERE {keys} AND ({further})))
                 FROM theirs.{name} AS t WHERE {}",
                condition(append),
                keys = same_keys(append),
                name = append.name
            ),
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        if let Some(what) = append.what {
            lines.count(what, ADDED, added);
            lines.count(what, UPDATED, ahead);
            lines.count(what, SAME, total - added - ahead);
        }
        all += added + ahead;
    }
    Ok(all)
}

/// 包里走得更远的照包里的改，再补上这边没有的。按写下的先后抄：`seq` 在这边重新排，次序不能乱。
pub(super) fn copy_appends(
    connection: &Connection,
    appends: &[Append],
    condition: &dyn Fn(&Append) -> String,
) -> rusqlite::Result<()> {
    for append in appends {
        let (keys, among) = (same_keys(append), condition(append));
        if let Some((columns, further)) = append.ahead {
            connection.execute(
                &format!(
                    "UPDATE main.{name} AS m SET ({}) = (SELECT t.{} FROM theirs.{name} AS t WHERE {keys})
                     WHERE EXISTS (SELECT 1 FROM theirs.{name} AS t
                                   WHERE {keys} AND ({among}) AND ({further}))",
                    columns.join(", "),
                    columns.join(", t."),
                    name = append.name
                ),
                [],
            )?;
        }
        let mut all = columns(connection, append.name)?;
        let mut order = append.keys.join(", ");
        for first in ["at", "seq"] {
            if all.iter().any(|column| column == first) {
                order = format!("t.{first}, {order}");
            }
        }
        all.retain(|column| column != "seq");
        let values: Vec<_> = all
            .iter()
            .map(|column| match (append.name, column.as_str()) {
                // 记的是对方那里的 `seq`，换成同一条决定在这边的。
                ("restores", "last_decision") => {
                    "(SELECT coalesce(max(m.seq), 0) FROM theirs.mark_decisions AS d
                      JOIN main.mark_decisions AS m ON m.id = d.id WHERE d.seq <= t.last_decision)"
                        .to_owned()
                }
                // 对方库里的版本号，在这边不作数。写 0，这边的撤销不拿它当界。
                ("restores", "text_version" | "marks_version") => "0".to_owned(),
                // 两边各数各的，会撞：接在这边已有的后面。
                ("attempts", "number") => numbered("attempts", "send_key", "id"),
                ("skill_versions", "number") => numbered("skill_versions", "skill", "version"),
                ("recipe_versions", "number") => numbered("recipe_versions", "recipe", "version"),
                ("evaluation_versions", "number") => {
                    numbered("evaluation_versions", "scheme", "version")
                }
                // 那边看到的是那边的指针，和这边的第几代撞上了也不算看过。没有第 0 代。
                ("release_cards", "seen_epoch") => "0".to_owned(),
                // 那边处理完了，说的是那边的书；这边的还没有查过。
                ("revocations", "step") => "'close_gate'".to_owned(),
                ("revocations", "finished_at") => "NULL".to_owned(),
                _ => format!("t.{column}"),
            })
            .collect();
        // `strict` 的只挑没有的来加，别处还撞上就报错。
        let (missing, clash) = if append.strict {
            let there = format!("SELECT 1 FROM main.{} AS m WHERE {keys}", append.name);
            (format!("NOT EXISTS ({there})"), "")
        } else {
            ("1".to_owned(), "ON CONFLICT DO NOTHING")
        };
        connection.execute(
            &format!(
                "INSERT INTO main.{name} ({}) SELECT {} FROM theirs.{name} AS t
                 WHERE ({among}) AND ({}) AND {missing} ORDER BY {order} {clash}",
                all.join(", "),
                values.join(", "),
                append.only.unwrap_or("1"),
                name = append.name
            ),
            [],
        )?;
    }
    Ok(())
}

/// `of` 相同的一组里排第几：这边已有的不动，新来的照原来的先后接在后面。`own` 认一组里的哪一个。
fn numbered(table: &str, of: &str, own: &str) -> String {
    format!(
        "(SELECT coalesce(max(m.number), 0) FROM main.{table} AS m WHERE m.{of} = t.{of})
         + (SELECT count(*) FROM theirs.{table} AS u WHERE u.{of} = t.{of} AND u.number <= t.number
                AND NOT EXISTS (SELECT 1 FROM main.{table} AS m
                                WHERE m.{of} = u.{of} AND m.{own} = u.{own}))"
    )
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
    for table in BODY.iter().chain(BOOK) {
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
    let appends = [BODY_APPEND, BOOK_APPEND, AFTER_BODY];
    for append in appends.into_iter().flatten() {
        if !append.strict && !BOOK_TRACES.contains(&append.name) {
            continue;
        }
        let mut sql = format!(
            "SELECT 1 FROM theirs.{name} AS t
             WHERE (({only}) AND NOT EXISTS (SELECT 1 FROM main.{name} AS m WHERE {keys}))
                 OR EXISTS (SELECT 1 FROM main.{name} AS m WHERE {keys} AND ({further}))",
            only = append.only.unwrap_or("1"),
            further = append.ahead.map_or("0", |(_, further)| further),
            keys = same_keys(append),
            name = append.name
        );
        // 表上的条件都是照“从包里并到这边”写的，反过来看时两边对调。
        if from == "main" {
            sql = sql.replace("main.", "\0").replace("theirs.", "main.");
            sql = sql.replace('\0', "theirs.");
        }
        if connection.prepare(&sql)?.exists([])? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 现在库里这一本和包里的差在哪里。`library` 是现在的本社库，格式已经是现在的。读不出来的照实说。
pub(super) fn compare_book(
    shelf: &Shelf,
    library: &Path,
    package: &Package,
    book: BookId,
) -> BookHere {
    let compare = || -> Result<(bool, bool), ServiceError> {
        let ours = super::apply::view(shelf.dir().book(book), package, Some(book))?;
        let book_db = joined(&ours, &package.book(book), false)?;
        let catalog = joined(library, &package.library(), false)?;
        let id = book.to_string();
        // 删掉这件事界面另说。这里要知道的是删掉以前改没改过，所以看删掉以前的那一版。
        let unseen = |from: &str, to: &str| -> rusqlite::Result<bool> {
            let sql = format!(
                "SELECT 1 FROM {from}.books AS x WHERE x.id = ?1 AND NOT EXISTS
                     (SELECT 1 FROM {to}.record_history AS h WHERE h.record = x.id AND h.rev = x.rev)
                 AND NOT EXISTS
                     (SELECT 1 FROM main.books AS here
                      JOIN {from}.record_history AS gone ON gone.record = x.id AND gone.rev = x.rev
                      JOIN {to}.record_history AS h ON h.record = x.id AND h.rev = gone.prev
                      WHERE here.id = x.id AND here.state = 'removed' AND '{from}' = 'main')"
            );
            Ok(has_new(&book_db, from, to)? || catalog.prepare(&sql)?.exists([&id])?)
        };
        Ok((
            unseen("main", "theirs").map_err(unreadable)?,
            unseen("theirs", "main").map_err(unreadable)?,
        ))
    };
    match compare() {
        Err(_) => BookHere::Unreadable,
        Ok((false, false)) => BookHere::Same,
        Ok((true, false)) => BookHere::NewerHere,
        Ok((false, true)) => BookHere::NewerInPackage,
        Ok((true, true)) => BookHere::BothChanged,
    }
}

/// 两边都有的一本书差在哪里。
#[derive(Debug)]
pub(super) struct BookDiff {
    records: DbPlan,
    pub body: BodyPlan,
    /// 这边有包里没见过的改动。
    kept: bool,
}

impl BookDiff {
    pub fn changes(&self) -> bool {
        self.records.changes() || self.body.changes()
    }

    /// 哪一边的整本正文要存成版本：这边合并以前的、包里的。
    pub fn to_keep(&self, book: BookId, chosen: &HashMap<String, MergeSide>) -> [bool; 2] {
        self.body
            .to_keep(chosen, |id| record(Some(book), "paragraphs", id))
    }
}

/// 包里的一本书怎么办。
#[derive(Debug)]
pub(super) enum BookPlan {
    /// 现在的库里没有。包里可能已经把它删掉了，那就收进“删掉的书”。
    Added {
        removed: bool,
    },
    SameTitle(BookId),
    Missing,
    /// 现在库里的这一本读不出来，或者有它的文件、书目里却没有列着：不动它。
    Broken,
    Merge(Box<BookDiff>),
}

#[derive(Debug)]
pub(super) struct Plan {
    pub library: DbPlan,
    pub books: Vec<(BackupBook, BookPlan)>,
}

impl Plan {
    /// 同名的、缺了的、这边读不出来的不并。
    pub fn left_alone(&self) -> Vec<BookId> {
        self.books
            .iter()
            .filter(|(_, plan)| {
                matches!(
                    plan,
                    BookPlan::SameTitle(_) | BookPlan::Missing | BookPlan::Broken
                )
            })
            .map(|(book, _)| book.id)
            .collect()
    }
}

/// 书目里属于这本书的，这边有没有包里没见过的改动。
const CATALOG_NEW: &str = "SELECT 1 FROM (
         SELECT id, rev FROM main.books WHERE id = ?1
         UNION ALL SELECT id, rev FROM main.book_people WHERE book = ?1
         UNION ALL SELECT id, rev FROM main.book_credits WHERE book = ?1) AS x
     WHERE NOT EXISTS (SELECT 1 FROM theirs.record_history AS h
                       WHERE h.record = x.id AND h.rev = x.rev)";

/// 现在的库和包比一遍。`ours` 给出现在库里每个库文件读哪一份，读不出来的给空。`placed` 答有没有
/// 这本书的文件，不管书目里列没列。
pub(super) fn plan(
    library: &Path,
    ours: &dyn Fn(BookId) -> Option<PathBuf>,
    placed: &dyn Fn(BookId) -> bool,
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
    let mut contested = HashMap::new();
    let mut further = Vec::new();
    for book in package.books() {
        let id = book.id.to_string();
        let state_there: String = catalog
            .query_row(
                "SELECT state FROM theirs.books WHERE id = ?1",
                [&id],
                |row| row.get(0),
            )
            .map_err(unreadable)?;
        let Some((_, _, state)) = here.iter().find(|(here, ..)| *here == id) else {
            let twin = here.iter().find(|(_, title, state)| {
                book.id != BookId::HOUSE && state == "ready" && title.trim() == book.title.trim()
            });
            let plan = match twin {
                _ if placed(book.id) => BookPlan::Broken,
                Some((other, ..)) => BookPlan::SameTitle(crate::parse(other)?),
                None => BookPlan::Added {
                    removed: state_there == "removed",
                },
            };
            books.push((book, plan));
            continue;
        };
        let mut diff = || -> rusqlite::Result<(BookDiff, Option<Contest>)> {
            let path = ours(book.id).ok_or(rusqlite::Error::InvalidQuery)?;
            let connection = joined(&path, &package.book(book.id), false)
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
            let records = compare(
                &connection,
                BOOK,
                &[BOOK_APPEND, AFTER_BODY],
                None,
                false,
                &HashMap::new(),
            )?;
            further.extend(advanced(&connection)?);
            let body = body::compare(&connection)?;
            let kept = body.kept()
                || records.lines.0.values().any(|counts| counts[KEPT] > 0)
                || has_new(&connection, "main", "theirs")?
                || catalog.prepare(CATALOG_NEW)?.exists([&id])?;
            // 一边删、一边改：删掉的那一边没见过另一边的改动。
            let contest = match (state.as_str(), state_there.as_str()) {
                ("removed", "ready") if has_new(&connection, "theirs", "main")? => {
                    Some(Contest::RemovedHere)
                }
                ("ready", "removed") if has_new(&connection, "main", "theirs")? => {
                    Some(Contest::RemovedThere)
                }
                _ => None,
            };
            let diff = BookDiff {
                records,
                body,
                kept,
            };
            Ok((diff, contest))
        };
        let plan = match diff() {
            Err(_) => BookPlan::Broken,
            Ok((diff, contest)) => {
                contested.extend(contest.map(|contest| (id, contest)));
                BookPlan::Merge(Box::new(diff))
            }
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
    plan.library = note_advanced(&catalog, &further)
        .and_then(|()| {
            compare(
                &catalog,
                LIBRARY,
                &[LIBRARY_APPEND, WORD_LIST_APPEND],
                Some(Among::Without(&skip)),
                false,
                &contested,
            )
        })
        .map_err(unreadable)?;
    plan.library.advanced = further;
    Ok(plan)
}

/// 算好的合并预览。
pub struct Merge {
    pub preview: MergePreview,
    books: Vec<MergeBook>,
    conflicts: Vec<MergeConflict>,
    /// 每一处冲突，和比的时候这边是什么样子。
    seen: BTreeMap<String, Hash>,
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

    /// 要选的还是不是这几处，这边的内容还是不是编辑看过的那样。包里的不会变。
    pub(super) fn same_conflicts(&self, other: &Self) -> bool {
        self.seen == other.seen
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
    let mut seen = BTreeMap::new();
    let mut changes = plan.library.changes();
    lines.add(&plan.library.lines);
    // 书目里每一处说的是哪本书。
    let mut of_book: HashMap<String, Vec<MergeConflict>> = HashMap::new();
    let mut touched: HashSet<String> = HashSet::new();
    let mut removing: HashSet<String> = HashSet::new();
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
        if item.table == "books" && item.action == Action::Updated {
            let leaves = catalog
                .prepare(
                    "SELECT 1 FROM main.books AS m JOIN theirs.books AS t ON t.id = m.id
                     WHERE m.id = ?1 AND m.state = 'ready' AND t.state = 'removed'",
                )
                .and_then(|mut query| query.exists([&item.id]))
                .map_err(unreadable)?;
            if leaves {
                removing.insert(item.id.clone());
            }
        }
        if item.action != Action::Conflict {
            continue;
        }
        let conflict = item.conflict(&catalog, None)?;
        seen.insert(conflict.record.clone(), item.seen);
        match book {
            Some(book) => of_book.entry(book).or_default().push(conflict),
            None => conflicts.push(conflict),
        }
    }
    for (book, plan) in &plan.books {
        // 本社那一本不算一本书，不列也不数。只有带不过来的时候才说。
        let house = book.id == BookId::HOUSE;
        let key = book.id.to_string();
        let mut here = of_book.remove(&key).unwrap_or_default();
        let (column, result) = match plan {
            BookPlan::Added { removed } => {
                changes = true;
                let result = if *removed {
                    MergeBookResult::Removed
                } else {
                    MergeBookResult::Added
                };
                (Some(ADDED), result)
            }
            BookPlan::SameTitle(other) => (None, MergeBookResult::SameTitle { here: *other }),
            BookPlan::Missing => (None, MergeBookResult::Missing),
            BookPlan::Broken => (None, MergeBookResult::Unreadable),
            BookPlan::Merge(diff) => {
                changes |= diff.changes();
                lines.add(&diff.records.lines);
                lines.add(&diff.body.lines);
                if let Some(path) = ours(book.id) {
                    let connection = joined(&path, &package.book(book.id), false)?;
                    for item in &diff.records.items {
                        if item.action == Action::Conflict {
                            let conflict = item.conflict(&connection, Some(book.id))?;
                            seen.insert(conflict.record.clone(), item.seen);
                            here.push(conflict);
                        }
                    }
                    let record = |id: &str| record(Some(book.id), "paragraphs", id);
                    let asked = diff.body.conflicts(&connection, record);
                    for (conflict, was) in asked.map_err(unreadable)? {
                        seen.insert(conflict.record.clone(), was);
                        here.push(conflict);
                    }
                }
                let updated = touched.contains(&key)
                    || diff.records.appended > 0
                    || diff
                        .records
                        .items
                        .iter()
                        .any(|item| item.action != Action::Adopt)
                    || diff.body.updates();
                if !here.is_empty() {
                    let count = here.len() as u32;
                    (Some(CONFLICTS), MergeBookResult::Conflicts { count })
                } else if removing.contains(&key) {
                    (Some(UPDATED), MergeBookResult::Removed)
                } else if updated {
                    (Some(UPDATED), MergeBookResult::Updated)
                } else if diff.kept {
                    (Some(KEPT), MergeBookResult::Kept)
                } else {
                    (Some(SAME), MergeBookResult::Same)
                }
            }
        };
        if let Some(column) = column.filter(|_| !house) {
            lines.count(MergeWhat::Books, column, 1);
        }
        for one in &mut here {
            one.book = (!house).then(|| book.clone());
        }
        conflicts.append(&mut here);
        if !house || column.is_none() {
            books.push(MergeBook {
                book: book.clone(),
                result,
            });
        }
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
        seen,
        changes,
    })
}

impl Item {
    fn conflict(
        &self,
        connection: &Connection,
        book: Option<BookId>,
    ) -> Result<MergeConflict, ServiceError> {
        let other = self.instead_of.as_deref().unwrap_or(&self.id);
        let [ours, theirs] =
            words::record(connection, self.table, other, &self.id).map_err(unreadable)?;
        Ok(MergeConflict {
            record: record(book, self.table, &self.id),
            what: if self.table == "books" {
                MergeWhat::Books
            } else {
                self.what
            },
            book: None,
            ours,
            theirs,
        })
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

/// 返回正文、分章或标记变了没有。
pub(super) fn apply_book(
    ours: &Path,
    theirs: &Path,
    book: BookId,
    plan: &BookDiff,
    chosen: &HashMap<String, MergeSide>,
) -> Result<bool, ServiceError> {
    apply(ours, theirs, &plan.records, Some(book), chosen, None)?;
    let connection = joined(ours, theirs, true)?;
    let body = || -> rusqlite::Result<bool> {
        connection.execute_batch("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE")?;
        let record = |id: &str| record(Some(book), "paragraphs", id);
        let changed = plan.body.apply(&connection, chosen, record)?;
        mend(&connection)?;
        copy_appends(&connection, AFTER_BODY, &|_| "1".to_owned())?;
        // 撤销记录是照原来的稿子记的，稿子并过以后退回去会对不上。
        if changed {
            connection.execute_batch("DELETE FROM edit_steps; DELETE FROM edits")?;
        }
        connection.execute_batch("COMMIT")?;
        Ok(changed)
    };
    let changed = body().map_err(not_written)?;
    connection
        .close()
        .map_err(|(_, error)| not_written(error))?;
    Ok(changed)
}

/// 这台上（`here`）各用途现在用着的包，连同里面的技能、配方和经验，补进要换上去的本社库。
pub(super) fn bring_bundles(library: &Path, here: &Path) -> Result<(), ServiceError> {
    const USED: &str = "SELECT bundle FROM theirs.recipe_pointers";
    let condition = |append: &Append| {
        let key = match append.name {
            "bundle_versions" | "bundle_skills" | "bundle_recipes" => {
                return format!("t.bundle IN ({USED})");
            }
            "skill_versions" => {
                "(t.skill, t.version) IN (SELECT skill, version FROM theirs.bundle_skills"
            }
            "recipe_versions" => {
                "(t.recipe, t.version) IN (SELECT recipe, version FROM theirs.bundle_recipes"
            }
            "experience_snapshots" => "t.id IN (SELECT snapshot FROM theirs.bundle_versions",
            "snapshot_members" => "t.snapshot IN (SELECT snapshot FROM theirs.bundle_versions",
            "experience_events" => {
                "t.id IN (SELECT event FROM theirs.snapshot_members
                          JOIN theirs.bundle_versions USING (snapshot)"
            }
            _ => return "0".to_owned(),
        };
        format!("{key} WHERE bundle IN ({USED}))")
    };
    let connection = joined(library, here, true)?;
    let bring = || -> rusqlite::Result<()> {
        note_advanced(&connection, &[])?;
        connection.execute_batch("BEGIN")?;
        copy_appends(&connection, LIBRARY_APPEND, &condition)?;
        connection.execute_batch("COMMIT")
    };
    bring().map_err(not_written)
}

/// 恢复一本书的书目条目：这本书的行照包里的，它用到的人和书系没有的补上。
pub(super) fn restore_entry(
    library: &Path,
    theirs: &Path,
    book: BookId,
) -> Result<(), ServiceError> {
    let connection = joined(library, theirs, false)?;
    let among = Among::Only(book);
    // 照包里的整个换，不比谁走得远。
    note_advanced(&connection, &[]).map_err(unreadable)?;
    let mut plan = compare(
        &connection,
        LIBRARY,
        &[LIBRARY_APPEND],
        Some(among),
        true,
        &HashMap::new(),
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
        // 这本书的任务、并进书系的那一份，照包里的列。
        for table in ["task_list", "series_facts", "series_volumes"] {
            connection.execute(&format!("DELETE FROM main.{table} WHERE book = ?1"), [&id])?;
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
    let tables = if book.is_some() { BOOK } else { LIBRARY };
    let appends: &[&[Append]] = if book.is_some() {
        &[BOOK_APPEND]
    } else {
        &[LIBRARY_APPEND, WORD_LIST_APPEND]
    };
    let take = |item: &Item| match item.action {
        Action::Added | Action::Updated | Action::Adopt => true,
        Action::Gone | Action::Beside => false,
        Action::Conflict => {
            chosen.get(&record(book, item.table, &item.id)) == Some(&MergeSide::Theirs)
        }
    };
    let body = || -> rusqlite::Result<()> {
        if let Some(among) = among {
            among.prepare(&connection)?;
        }
        note_advanced(&connection, &plan.advanced)?;
        // 父记录删不删、补不补，最后一起收拾；收拾完再整库核外键。
        connection.execute_batch("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE")?;
        let mut rounds = HashMap::new();
        for table in tables {
            connection.execute_batch(
                "CREATE TEMP TABLE IF NOT EXISTS taking (id TEXT PRIMARY KEY);
                 DELETE FROM temp.taking",
            )?;
            for item in plan.items.iter().filter(|item| item.table == table.name) {
                if !take(item) || !has_row(&connection, "theirs", item.table, &item.id)? {
                    continue;
                }
                if let Some(other) = &item.instead_of {
                    delete_row(&connection, table.name, other)?;
                }
                if table.name == "asides" {
                    keep_aside(&connection, "main", "theirs", &item.id)?;
                    // 表上只许先撤销采用，再改别的：那边撤销以后又走了几步的，这边也先撤这一步。
                    connection
                        .prepare_cached(
                            "UPDATE main.asides SET adopted = NULL
                             WHERE id = ?1 AND adopted IS NOT NULL",
                        )?
                        .execute([&item.id])?;
                }
                connection
                    .prepare_cached("INSERT INTO temp.taking VALUES (?1)")?
                    .execute([&item.id])?;
            }
            // 两边的稿次号会撞：先放谁也不用的负数，全放完再排。
            let parked: &[(&str, &str)] = match table.name {
                "rounds" => {
                    rounds = connection
                        .prepare(
                            "SELECT id, number FROM theirs.rounds
                             WHERE id IN (SELECT id FROM temp.taking)",
                        )?
                        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                        .collect::<rusqlite::Result<_>>()?;
                    &[("number", "-1000000 - t.number")]
                }
                _ => &[],
            };
            take_rows(&connection, table.name, not_copied(table.name), parked)?;
            if table.name == "materials" {
                connection.execute_batch(OTHER_CUTS)?;
            }
        }
        let condition = |append: &Append| {
            let among = among.map_or("1", |among| among.condition(append.name));
            among.to_owned()
        };
        if let Some(among) = among {
            // 本社那一本没有版次，上面不比它。这边还没有的先登记，它的任务才有地方挂。
            connection.execute(
                &format!(
                    "INSERT INTO main.books (id, manuscript, title, state, touched_at, created_at)
                     SELECT t.id, t.manuscript, t.title, t.state, t.touched_at, t.created_at
                     FROM theirs.books AS t WHERE t.state = 'house' AND {}
                         AND t.id NOT IN (SELECT id FROM main.books)",
                    among.condition("books")
                ),
                [],
            )?;
        }
        for appends in appends {
            copy_appends(&connection, appends, &condition)?;
        }
        for item in &plan.items {
            if item.action != Action::Beside {
                continue;
            }
            if item.table == "asides" {
                keep_aside(&connection, "theirs", "main", &item.id)?;
            } else {
                connection.execute(KEEP_DRAFT, [&item.id])?;
            }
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
        // 换了切法的，原来那几块的译文没有地方挂了。
        connection.execute_batch(
            "DELETE FROM material_translations WHERE chunk NOT IN (SELECT id FROM material_chunks)",
        )?;
        if book.is_some() {
            renumber(&connection, &rounds)?;
            // 在另一台做完了的，这边不再到点自己继续。
            connection.execute_batch(
                "UPDATE recovery_plans SET state = 'stopped', process = NULL, why = '\"nothing_left\"'
                 WHERE state IN ('scheduled', 'triggering') AND task IN (SELECT id FROM tasks
                     WHERE state IN ('done', 'done_with_gaps', 'cancelled', 'failed'))",
            )?;
        } else {
            requeue_repairs(&connection, among.expect("并本社库时都说明范围"))?;
            connection.execute_batch(
                "DELETE FROM original_uses WHERE book NOT IN (SELECT id FROM books);
                 DELETE FROM book_people WHERE book NOT IN (SELECT id FROM books);
                 DELETE FROM book_credits WHERE book NOT IN (SELECT id FROM books);
                 DELETE FROM task_list WHERE book NOT IN (SELECT id FROM books);
                 DELETE FROM repair_queue WHERE book NOT IN (SELECT id FROM books);
                 INSERT OR IGNORE INTO people (id, name, note) SELECT id, name, note
                     FROM theirs.people WHERE id IN (SELECT person FROM main.book_people)
                     AND id NOT IN (SELECT id FROM main.people);
                 DELETE FROM book_people WHERE person NOT IN (SELECT id FROM people);
                 INSERT OR IGNORE INTO series (id, name, note) SELECT id, name, note
                     FROM theirs.series WHERE id IN (SELECT series FROM main.books)
                     AND id NOT IN (SELECT id FROM main.series);
                 UPDATE books SET series = NULL WHERE series IS NOT NULL
                     AND series NOT IN (SELECT id FROM series);
                 DELETE FROM series_facts WHERE NOT EXISTS (SELECT 1 FROM books
                     WHERE books.id = series_facts.book AND books.series = series_facts.series);
                 DELETE FROM series_volumes WHERE NOT EXISTS (SELECT 1 FROM books
                     WHERE books.id = series_volumes.book AND books.series = series_volumes.series);
                 UPDATE series_volumes SET stale = 1 WHERE EXISTS (SELECT 1 FROM theirs.series_volumes AS t
                     WHERE t.series = series_volumes.series AND t.book = series_volumes.book
                         AND t.entries <> series_volumes.entries)",
            )?;
        }
        connection.execute_batch("COMMIT")
    };
    body().map_err(not_written)?;
    connection.close().map_err(|(_, error)| not_written(error))
}

/// 照那边的改的资料，那边切成的几块和这边的不一样，就整个用那边的：这边的先清掉，后面跟着抄过来。
const OTHER_CUTS: &str = "
DELETE FROM main.material_chunks WHERE material IN (
    SELECT id FROM temp.taking AS taking WHERE EXISTS (
        SELECT 1 FROM theirs.material_chunks AS t WHERE t.material = taking.id
            AND t.id NOT IN (SELECT id FROM main.material_chunks))
    OR EXISTS (
        SELECT 1 FROM main.material_chunks AS m WHERE m.material = taking.id
            AND m.id NOT IN (SELECT id FROM theirs.material_chunks)))";

/// 另存的那一份的号，由 `t` 的版次算出：同一份再并一次，在哪台电脑上并，都是这个号。
macro_rules! kept_id {
    () => {
        "lower(printf('%s-%s-%s-%s-%s', hex(substr(t.rev, 1, 4)), hex(substr(t.rev, 5, 2)),
             hex(substr(t.rev, 7, 2)), hex(substr(t.rev, 9, 2)), hex(substr(t.rev, 11, 6))))"
    };
}

/// 把包里的草稿存成文档的一版。
const KEEP_DRAFT: &str = concat!(
    "INSERT INTO main.document_versions
         (id, document, from_version, made_by, beside, name, title, version, round, digest, at, format,
          content)
     SELECT ",
    kept_id!(),
    ", t.id, t.from_version, 'editor', 1, '另一台电脑上没有存成版的手改', t.title, v.version, v.round,
         ai7_digest(t.content), t.at, t.format, t.content
     FROM theirs.document_drafts AS t LEFT JOIN theirs.document_versions AS v ON v.id = t.from_version
     WHERE t.id = ?1
     ON CONFLICT (id) DO NOTHING"
);

/// 一条改稿采用或者丢弃了没有。
fn settled(connection: &Connection, schema: &str, id: &str) -> rusqlite::Result<bool> {
    connection
        .prepare_cached(&format!(
            "SELECT 1 FROM {schema}.asides
             WHERE id = ?1 AND (adopted IS NOT NULL OR discarded_at IS NOT NULL)"
        ))?
        .exists([id])
}

/// 一条改稿要用 `other` 那一边的：`from` 这一边手改过、还没有了结，`other` 又没见过这些字的，
/// 另存成一条，和原来那条挨着，照样能接着改、采用、丢弃。
fn keep_aside(connection: &Connection, from: &str, other: &str, id: &str) -> rusqlite::Result<()> {
    connection
        .prepare_cached(&format!(
            "INSERT INTO main.asides (id, kind, task, paragraph, range_start, range_end, mark, quote,
                 asked, answer, edited, edits, at, format)
             SELECT {}, t.kind, t.task, t.paragraph, t.range_start, t.range_end, t.mark, t.quote,
                 t.asked, t.answer, t.edited, t.edits, t.at, t.format
             FROM {from}.asides AS t
             WHERE t.id = ?1 AND t.edited IS NOT NULL AND t.adopted IS NULL AND t.discarded_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM {other}.record_history AS h
                                 WHERE h.record = t.id AND h.rev = t.rev)
                 AND NOT EXISTS (SELECT 1 FROM {other}.asides AS o
                                 WHERE o.id = t.id AND o.edited = t.edited)
             ON CONFLICT (id) DO NOTHING",
            kept_id!()
        ))?
        .execute([id])
        .map(drop)
}

/// 从包里来的书，里面可能有撤回以前做的结果：这里记过的每一次撤回，都重新排上看一遍。
fn requeue_repairs(connection: &Connection, among: Among<'_>) -> rusqlite::Result<()> {
    connection
        .execute(
            &format!(
                "INSERT INTO main.repair_queue (revocation, book)
                 SELECT r.id, t.id FROM main.revocations AS r, theirs.books AS t WHERE {}
                 ON CONFLICT DO UPDATE SET state = excluded.state, body = excluded.body, at = excluded.at",
                among.condition("books")
            ),
            [],
        )
        .map(drop)
}

fn has_row(connection: &Connection, schema: &str, table: &str, id: &str) -> rusqlite::Result<bool> {
    connection
        .prepare_cached(&format!("SELECT 1 FROM {schema}.{table} WHERE id = ?1"))?
        .exists([id])
}

/// `temp.taking` 里、包里有的，照对方的加或改，再补抄来历、把版次设成对方的（3.5 节“合并一条记录”）。
///
/// `own` 是已经有的行不动的列；`values` 是不照抄、另外算的列，`t` 是包里的行。
pub(super) fn take_rows(
    connection: &Connection,
    table: &str,
    own: &[&str],
    values: &[(&str, &str)],
) -> rusqlite::Result<()> {
    let mut all = columns(connection, table)?;
    // `seq` 是这个库里自己排的先后，不抄。
    let ordered = all.iter().any(|column| column == "seq");
    all.retain(|column| !matches!(column.as_str(), "rev" | "title_key" | "seq"));
    let value = |column: &String| {
        let given = values.iter().find(|(name, _)| name == column);
        given.map_or_else(|| format!("t.{column}"), |(_, value)| (*value).to_owned())
    };
    let changing: Vec<_> = all
        .iter()
        .filter(|column| *column != "id" && !own.contains(&column.as_str()))
        .cloned()
        .collect();
    connection.execute(
        &format!(
            "UPDATE main.{table} SET ({}) =
                 (SELECT {} FROM theirs.{table} AS t WHERE t.id = {table}.id)
             WHERE id IN (SELECT id FROM temp.taking) AND id IN (SELECT id FROM theirs.{table})",
            changing.join(", "),
            changing.iter().map(value).collect::<Vec<_>>().join(", ")
        ),
        [],
    )?;
    connection.execute(
        &format!(
            "INSERT INTO main.{table} ({}) SELECT {} FROM theirs.{table} AS t
             WHERE t.id IN (SELECT id FROM temp.taking)
                 AND t.id NOT IN (SELECT id FROM main.{table}) ORDER BY t.{}",
            all.join(", "),
            all.iter().map(value).collect::<Vec<_>>().join(", "),
            if ordered { "seq" } else { "id" }
        ),
        [],
    )?;
    connection.execute_batch(&format!(
        "{BORROW} WHERE record IN (SELECT id FROM temp.taking)
             AND record IN (SELECT id FROM theirs.{table}) ORDER BY seq ON CONFLICT DO NOTHING;
         UPDATE main.{table} SET rev = (SELECT t.rev FROM theirs.{table} AS t WHERE t.id = {table}.id)
             WHERE id IN (SELECT id FROM temp.taking) AND id IN (SELECT id FROM theirs.{table});
         DELETE FROM main.tombstones WHERE record IN (SELECT id FROM temp.taking)
             AND record IN (SELECT id FROM theirs.{table});
         INSERT OR REPLACE INTO main.tombstones (record, kind, rev, at)
             SELECT record, kind, rev, at FROM theirs.tombstones
             WHERE record IN (SELECT id FROM temp.taking)
                 AND record IN (SELECT id FROM theirs.{table})"
    ))
}

/// 把对方的来历抄来，后面接条件。
pub(super) const BORROW: &str = "INSERT INTO main.record_history
         (record, kind, rev, prev, gone, borrowed, content, at)
     SELECT record, kind, rev, prev, gone, 1, content, at FROM theirs.record_history";

fn delete_row(connection: &Connection, table: &str, id: &str) -> rusqlite::Result<()> {
    let children: &[&str] = match table {
        "versions" => &["DELETE FROM main.version_chapters WHERE version = ?1"],
        "rounds" => &[
            "DELETE FROM main.round_paragraphs WHERE round = ?1",
            "DELETE FROM main.round_changes WHERE round = ?1",
            "DELETE FROM main.returned_note_fates WHERE note IN
                 (SELECT id FROM main.returned_notes WHERE round = ?1)",
            "DELETE FROM main.returned_notes WHERE round = ?1",
        ],
        "standards" => &[
            "DELETE FROM main.standard_clauses WHERE version IN
                 (SELECT id FROM main.standard_versions WHERE standard = ?1)",
            "DELETE FROM main.standard_versions WHERE standard = ?1",
        ],
        "materials" => &[
            "DELETE FROM main.material_translations WHERE chunk IN
                 (SELECT id FROM main.material_chunks WHERE material = ?1)",
            "DELETE FROM main.material_chunks WHERE material = ?1",
        ],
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
        .prepare_cached(&format!(
            "{BORROW} WHERE record = ?1 ORDER BY seq ON CONFLICT DO NOTHING"
        ))?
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

/// 一边删了、另一边新加的东西还指着：版本和原件从包里补回来，挂不上的稿次摘掉。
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
                "INSERT INTO main.{table} ({all}) SELECT {all} FROM theirs.{table}
                 WHERE id IN ({wanted}) AND id NOT IN (SELECT id FROM main.{table})
                 ON CONFLICT DO NOTHING"
            ),
            [],
        )?;
    }
    connection.execute_batch(
        "INSERT OR IGNORE INTO main.version_chapters
             SELECT * FROM theirs.version_chapters WHERE version IN (SELECT id FROM main.versions);
         UPDATE main.marks SET round = NULL
             WHERE round IS NOT NULL AND round NOT IN (SELECT id FROM main.rounds)",
    )
}
