//! 字表和本社词表，在本社库里。
//!
//! 一张表有若干版，版和条目写下就不改；`current` 指着在用的那一版。
//! 参数带着依据的本社库“规则”分区版本，对不上就报冲突。

use ai7_protocol::{
    error::ServiceError,
    message::{Area, DataVersion},
};
use ai7_store::{
    not_written,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::store::{PAGE, expect, home, json, refused, text};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WordList {
    pub id: String,
    /// 哪一类表。
    pub kind: String,
    pub name: String,
    /// 改的是哪一张自带的字表。空的是本社自己的。
    pub builtin: Option<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ListVersion {
    pub id: String,
    pub name: String,
    /// 从哪来的、转换时哪些没认出来。
    pub source: Map<String, Value>,
    /// Unix 秒，空的是现在。
    pub at: Option<i64>,
    pub entries: Vec<Entry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    /// 推荐写法；盯住的词就是那个词。
    pub preferred: String,
    /// 不用的写法。
    pub variants: Vec<String>,
    /// 依据、条件、等级、要不要编辑确认。
    pub detail: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SaveWordList {
    /// 改之前看到的“规则和本书简报”分区版本。
    pub base: DataVersion,
    pub list: WordList,
    /// 要加的版，按先后。最后一个成为在用的。号已经有的不重写。
    pub versions: Vec<ListVersion>,
}

/// 写下一张表：没有的加上，有的改名称和启停；带来的新版接在后面。
pub fn save(write: &mut Write<'_>, save: &SaveWordList) -> Result<(), ServiceError> {
    if home(write)?.is_some() {
        return Err(refused("word lists live in the library"));
    }
    expect(write, save.base)?;
    let list = &save.list;
    write
        .execute(
            "INSERT INTO word_lists (id, kind, name, builtin, enabled) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (id) DO UPDATE SET
                 kind = excluded.kind, name = excluded.name, builtin = excluded.builtin,
                 enabled = excluded.enabled",
            params![list.id, list.kind, list.name, list.builtin, list.enabled],
        )
        .map_err(not_written)?;
    for one in &save.versions {
        if add_version(write, &list.id, one)? {
            write
                .execute(
                    "UPDATE word_lists SET current = ?2 WHERE id = ?1",
                    params![list.id, one.id],
                )
                .map_err(not_written)?;
        }
    }
    write.touch(None, Area::Rules)
}

/// 别处带来的表（旧库导入）：新库里没有这张表才按给的样子加上、最后一版在用；已经有的，名称、启停和在用的版
/// 一样也不动，带来的版只收进历史。返回表是不是新加的。
pub fn bring(write: &mut Write<'_>, bring: &SaveWordList) -> Result<bool, ServiceError> {
    let there = write
        .query_row(
            "SELECT 1 FROM word_lists WHERE id = ?1",
            [&bring.list.id],
            |_| Ok(()),
        )
        .optional()
        .map_err(not_written)?
        .is_some();
    if !there {
        save(write, bring)?;
        return Ok(true);
    }
    if home(write)?.is_some() {
        return Err(refused("word lists live in the library"));
    }
    expect(write, bring.base)?;
    for one in &bring.versions {
        add_version(write, &bring.list.id, one)?;
    }
    write.touch(None, Area::Rules)?;
    Ok(false)
}

/// 版写下就不改，号已经有的不重写。返回是不是新加的。
fn add_version(write: &Write<'_>, list: &str, one: &ListVersion) -> Result<bool, ServiceError> {
    let new = write
        .execute(
            "INSERT INTO word_list_versions (id, list, name, entries, source, at)
             VALUES (?1, ?2, ?3, ?4, ?5, coalesce(?6, unixepoch()))
             ON CONFLICT (id) DO NOTHING",
            params![
                one.id,
                list,
                one.name,
                one.entries.len() as i64,
                text(&one.source),
                one.at
            ],
        )
        .map_err(not_written)?;
    if new == 0 {
        return Ok(false);
    }
    let mut insert = write
        .prepare_cached(
            "INSERT INTO word_list_entries (version, place, preferred, variants, detail)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )
        .map_err(not_written)?;
    for (place, entry) in one.entries.iter().enumerate() {
        insert
            .execute(params![
                one.id,
                place as i64 + 1,
                entry.preferred,
                text(&entry.variants),
                text(&entry.detail)
            ])
            .map_err(not_written)?;
    }
    Ok(true)
}

/// 一张表和它在用的版号。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub list: WordList,
    /// 空的是没有自己的内容，用自带的。
    pub current: Option<String>,
}

const LISTS: &str = "SELECT id, kind, name, builtin, enabled, current FROM word_lists
     WHERE id > ?1 ORDER BY id LIMIT ?2";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListPage {
    pub lists: Vec<Listed>,
    /// 后面还有。拿它取下一页。
    pub next: Option<String>,
}

/// 一页字表，按编号。
pub fn page(
    connection: &mut Connection,
    after: Option<&str>,
) -> Result<(ListPage, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Rules)?;
    let mut query = now.prepare_cached(LISTS).map_err(unreadable)?;
    let mut found = query
        .query_map(params![after.unwrap_or_default(), PAGE as i64 + 1], |row| {
            Ok(Listed {
                list: WordList {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    name: row.get(2)?,
                    builtin: row.get(3)?,
                    enabled: row.get(4)?,
                },
                current: row.get(5)?,
            })
        })
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(unreadable)?;
    drop(query);
    let next = (found.len() > PAGE).then(|| {
        found.truncate(PAGE);
        found[PAGE - 1].list.id.clone()
    });
    Ok((ListPage { lists: found, next }, version))
}

/// 一版的抬头，不含条目。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionHead {
    pub id: String,
    pub name: String,
    pub entries: u32,
    pub at: i64,
}

const VERSIONS: &str =
    "SELECT id, name, entries, at FROM word_list_versions WHERE list = ?1 ORDER BY seq";

/// 一张表的全部版，先收的在前。版只在编辑改表时才多，不分页。
pub fn versions(connection: &Connection, list: &str) -> Result<Vec<VersionHead>, ServiceError> {
    let mut query = connection.prepare_cached(VERSIONS).map_err(unreadable)?;
    query
        .query_map([list], |row| {
            Ok(VersionHead {
                id: row.get(0)?,
                name: row.get(1)?,
                entries: row.get(2)?,
                at: row.get(3)?,
            })
        })
        .and_then(Iterator::collect)
        .map_err(unreadable)
}

const ENTRIES: &str = "SELECT place, preferred, variants, detail FROM word_list_entries
     WHERE version = ?1 AND place > ?2 ORDER BY place LIMIT ?3";

/// 一版里的条目，一次一页。第二项是接着取时用的。
pub fn entries(
    connection: &Connection,
    version: &str,
    after: Option<i64>,
) -> Result<(Vec<Entry>, Option<i64>), ServiceError> {
    let mut query = connection.prepare_cached(ENTRIES).map_err(unreadable)?;
    let mut rows = query
        .query(params![version, after.unwrap_or(0), PAGE as i64 + 1])
        .map_err(unreadable)?;
    let (mut found, mut last) = (Vec::new(), 0);
    while let Some(row) = rows.next().map_err(unreadable)? {
        if found.len() == PAGE {
            return Ok((found, Some(last)));
        }
        let column = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        last = row.get(0).map_err(unreadable)?;
        found.push(Entry {
            preferred: column(1)?,
            variants: json(&column(2)?)?,
            detail: json(&column(3)?)?,
        });
    }
    Ok((found, None))
}

const ENABLED: &str = "SELECT enabled FROM word_lists WHERE builtin = ?1";

/// 一张自带字表有没有被停用或改过。没有记录就是照自带的、启用着。
pub fn builtin_enabled(connection: &Connection, builtin: &str) -> Result<bool, ServiceError> {
    connection
        .query_row(ENABLED, [builtin], |row| row.get(0))
        .optional()
        .map(|found| found.unwrap_or(true))
        .map_err(unreadable)
}
