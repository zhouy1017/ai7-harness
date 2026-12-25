//! 本社一层的：审阅偏好、本社词表和字表、模型和搜索服务的设置。都在本社库。
//!
//! 一条一条看对照表：导过的不再写，编辑改过、删掉的自然保持原样。

use std::collections::BTreeSet;

use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, RuleId},
    message::Area,
};
use ai7_rules::{
    Kind, Layer, Rule, SaveRules, Source,
    word_lists::{self, Entry, ListVersion, SaveWordList, WordList},
};
use ai7_store::{not_written, queue::Write, shelf::Shelf};
use rusqlite::{OptionalExtension, params};
use serde_json::{Map, Value, json};

use super::{ImportError, STAGE, Tally, attempt, base, map, old::Old, old::Row};

/// 记下导过这个旧库。返回以前导过没有。
pub(super) fn register(shelf: &Shelf, old: &Old) -> Result<bool, ServiceError> {
    let (source, revision) = (old.source.clone(), old.revision);
    shelf.library().run(move |write| {
        write
            .execute(
                "INSERT INTO legacy_sources (id, revision) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
                params![source, revision],
            )
            .map(|added| added == 0)
            .map_err(not_written)
    })
}

pub(super) fn import(shelf: &Shelf, old: &Old) -> Result<Tally, ImportError> {
    let mut tally = Tally::new(STAGE);
    tally.add(preferences(shelf, old)?);
    tally.add(word_lists_of(shelf, old)?);
    tally.add(settings(shelf, old)?);
    Ok(tally)
}

// 审阅偏好

/// 旧版启用着的一行偏好。
#[derive(Clone)]
pub(super) struct Preference {
    /// 哪本书的；本社的是空的。
    pub book: Option<String>,
    key: String,
    text: String,
    what: String,
}

impl Preference {
    pub(super) fn old_id(&self) -> String {
        format!("{}|{}", self.key, self.book.as_deref().unwrap_or_default())
    }

    pub(super) fn rule(&self, source: &str, layer: Layer) -> Rule {
        Rule {
            id: map::id(source, "rules", &self.old_id()),
            layer,
            kind: Kind::Preference,
            text: self.text.clone(),
            avoid: Vec::new(),
            note: None,
            topic: None,
            scope: None,
            applies_when: None,
            enabled: true,
            source: Source::Legacy {
                what: self.what.clone(),
            },
        }
    }
}

const LAST_PREFERENCES: &str =
    "WHERE NOT EXISTS (SELECT 1 FROM house_review_preference_versions later
     WHERE later.operational_scope = house_review_preference_versions.operational_scope
         AND later.ordinal > house_review_preference_versions.ordinal)
     ORDER BY operational_scope";

/// 偏好条目，以及每一版旧记录是不是整版都读出来了。
pub(super) type PreferenceLines = (Vec<Preference>, Vec<(String, bool)>);

/// 每个范围里最后一版的全部行，和每一版读没读全。
pub(super) fn preference_lines(old: &Old) -> Result<PreferenceLines, ImportError> {
    let mut lines = Vec::new();
    let mut versions = Vec::new();
    for row in old.rows("house_review_preference_versions", LAST_PREFERENCES, [])? {
        let content = row.json("canonical_json");
        let found = content
            .as_ref()
            .and_then(|content| content["lines"].as_array());
        let mut whole = found.is_some();
        for line in found.into_iter().flatten() {
            let text = line["text"].as_str().map(str::trim);
            let (Some(text), Some(key)) = (
                text.filter(|text| !text.is_empty()),
                line["lineId"].as_str(),
            ) else {
                whole = false;
                continue;
            };
            let category = line["categoryId"].as_str().unwrap_or_default();
            // 和“学到的习惯”同源的，后面那一批靠这个认出来，不再写第二条。
            let what = if line["owner"]["kind"] == "editorial-memory" {
                "editorial-memory"
            } else {
                "house-review-preference"
            };
            lines.push(Preference {
                book: line["bookId"].as_str().map(str::to_owned),
                key: key.to_owned(),
                text: text.to_owned(),
                what: format!("{what}:{category}"),
            });
        }
        versions.push((row.text("version_id").to_owned(), whole));
    }
    Ok((lines, versions))
}

/// 写一批规则，写过的跳过。返回几条没写进去。
pub(super) fn save_rules(
    write: &mut Write<'_>,
    source: &str,
    rules: &[(String, Rule)],
) -> Result<u64, ServiceError> {
    let mut lost = 0;
    for (old_id, rule) in rules {
        if map::mapped(write, source, "rules", old_id)
            .map_err(not_written)?
            .is_some()
        {
            continue;
        }
        let done = attempt(write, |write| {
            let save = SaveRules {
                base: base(write, Area::Rules)?,
                rules: vec![rule.clone()],
            };
            // 编辑已经有的同一条，停用着也好，改过也好，都不动它。
            let kept: Vec<(RuleId, bool)> = ai7_rules::bring(write, &save)?;
            map::map(write, source, "rules", old_id, &kept[0].0.to_string())
        })?;
        lost += u64::from(!done);
    }
    Ok(lost)
}

fn preferences(shelf: &Shelf, old: &Old) -> Result<Tally, ImportError> {
    let (lines, versions) = preference_lines(old)?;
    let books: BTreeSet<String> = old
        .rows("books", "", [])?
        .iter()
        .map(|book| book.text("book_id").to_owned())
        .collect();
    let orphans = lines
        .iter()
        .filter(|line| line.book.as_ref().is_some_and(|book| !books.contains(book)))
        .count() as u64;
    let house: Vec<(String, Rule)> = lines
        .iter()
        .filter(|line| line.book.is_none())
        .map(|line| (line.old_id(), line.rule(&old.source, Layer::House)))
        .collect();
    let source = old.source.clone();
    let lost = shelf.library().run(move |write| {
        let lost = save_rules(write, &source, &house)?;
        for (version, _) in &versions {
            map::map(
                write,
                &source,
                "house_review_preference_versions",
                version,
                version,
            )?;
        }
        Ok((lost, versions.clone()))
    })?;
    let (lost, versions) = lost;
    let mut tally = Tally::new(STAGE);
    let table = "house_review_preference_versions";
    for (_, whole) in versions {
        if whole && lost == 0 {
            tally.took(table, 1);
        } else {
            tally.lost(table, "里面有几条偏好读不出来或写不进去", 1);
        }
    }
    tally.note("有几条本书偏好对不上是哪本书，没有带过来", orphans);
    Ok(tally)
}

// 本社词表和字表

struct List {
    /// 旧表名和旧号。
    domain: &'static str,
    old_id: String,
    /// 旧记录的指纹。
    row: String,
    list: WordList,
    versions: Vec<ListVersion>,
}

/// 版的对照记在哪一类下。
fn version_domain(list: &List) -> &'static str {
    if list.domain == "standard_tables" {
        "standard_table_versions"
    } else {
        "house_word_list_versions"
    }
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(object) => object,
        _ => Map::new(),
    }
}

/// 本社词表：旧版只记盯住的词。返回表，和读不出来的版数。
fn house_lists(old: &Old) -> Result<(Vec<List>, u64), ImportError> {
    let rows = old.rows("house_word_list_versions", "ORDER BY list_id, ordinal", [])?;
    let mut lists: Vec<List> = Vec::new();
    let mut unreadable = 0;
    for row in rows {
        let id = row.text("list_id").to_owned();
        let content = row.json("canonical_json");
        let entries = content.as_ref().and_then(|content| {
            content["entries"]
                .as_array()?
                .iter()
                .map(|entry| {
                    Some(Entry {
                        preferred: entry["literal"].as_str()?.to_owned(),
                        variants: Vec::new(),
                        detail: object(json!({
                            "entryId": entry["entryId"],
                            "note": entry["note"],
                            "enabled": entry["enabled"],
                        })),
                    })
                })
                .collect::<Option<Vec<_>>>()
        });
        let Some(entries) = entries else {
            unreadable += 1;
            continue;
        };
        let version = ListVersion {
            id: map::new_id(
                &old.source,
                "house_word_list_versions",
                row.text("version_id"),
            ),
            name: format!("第 {} 版", row.int("ordinal").unwrap_or_default()),
            source: object(json!({
                "from": "legacy",
                "how": content.as_ref().map(|content| content["source"].clone()),
            })),
            at: old.seconds(row.get("recorded_at")),
            entries,
        };
        match lists.last_mut().filter(|list| list.old_id == id) {
            Some(list) => list.versions.push(version),
            None => lists.push(List {
                domain: "house_word_lists",
                list: WordList {
                    id: map::new_id(&old.source, "house_word_lists", &id),
                    kind: "house-words".to_owned(),
                    name: "本社词表".to_owned(),
                    builtin: None,
                    enabled: true,
                },
                old_id: id,
                row: String::new(),
                versions: vec![version],
            }),
        }
    }
    Ok((lists, unreadable))
}

fn standard_lists(old: &Old) -> Result<Vec<List>, ImportError> {
    let mut lists = Vec::new();
    for table in old.rows("standard_tables", "ORDER BY created_at, table_id", [])? {
        let id = table.text("table_id").to_owned();
        let imported = table.text("origin") != "preinstalled";
        let enabled = table.int("enabled") != Some(0);
        let mut versions = Vec::new();
        for row in old.rows(
            "standard_table_versions",
            "WHERE table_id = ?1 AND (ordinal > 1 OR ?2) ORDER BY ordinal",
            params![id, imported],
        )? {
            versions.push(standard_version(old, &row)?);
        }
        // 自带的、没改过也没停用，新版照旧用自带的，什么都不用记。
        if !imported && enabled && versions.is_empty() {
            continue;
        }
        lists.push(List {
            domain: "standard_tables",
            list: WordList {
                id: map::new_id(&old.source, "standard_tables", &id),
                kind: table.text("kind").to_owned(),
                name: table.text("name").to_owned(),
                builtin: table
                    .get("preinstalled_key")
                    .filter(|_| !imported)
                    .map(str::to_owned),
                enabled,
            },
            old_id: id,
            row: table.key(),
            versions,
        });
    }
    Ok(lists)
}

fn standard_version(old: &Old, row: &Row) -> Result<ListVersion, ImportError> {
    let id = row.text("version_id");
    let entries = old
        .rows(
            "standard_table_entries",
            "WHERE version_id = ?1 ORDER BY position",
            [id],
        )?
        .iter()
        .filter_map(|entry| {
            Some(Entry {
                preferred: entry.get("recommended")?.to_owned(),
                variants: serde_json::from_str(entry.get("discouraged")?).ok()?,
                detail: entry.without(&["version_id", "position", "recommended", "discouraged"]),
            })
        })
        .collect();
    Ok(ListVersion {
        id: map::new_id(&old.source, "standard_table_versions", id),
        name: row.text("version_label").to_owned(),
        source: row.without(&["version_id", "table_id", "entry_count", "recorded_at"]),
        at: old.seconds(row.get("recorded_at")),
        entries,
    })
}

fn word_lists_of(shelf: &Shelf, old: &Old) -> Result<Tally, ImportError> {
    let mut tally = Tally::new(STAGE);
    let (mut lists, unreadable) = house_lists(old)?;
    lists.extend(standard_lists(old)?);
    if unreadable > 0 {
        tally.lost("house_word_list_versions", "这一版读不出来", unreadable);
    }
    for one in lists {
        let source = old.source.clone();
        let counted = shelf.library().run(move |write| {
            let domain = version_domain(&one);
            let mapped = map::mapped(write, &source, one.domain, &one.old_id)
                .map_err(not_written)?
                .is_some();
            // 新版里已经有这张表（编辑改过，或另一个旧库带来的）：一样也不盖。
            let mut there = false;
            if !mapped {
                attempt(write, |write| {
                    let save = SaveWordList {
                        base: base(write, Area::Rules)?,
                        list: one.list.clone(),
                        versions: one.versions.clone(),
                    };
                    there = !word_lists::bring(write, &save)?;
                    if !there {
                        map::map(write, &source, one.domain, &one.old_id, &one.list.id)?;
                    }
                    for version in &one.versions {
                        map::map(write, &source, domain, &version.id, &version.id)?;
                    }
                    Ok(())
                })?;
            }
            // 数对照表里有的：写不进去的、上次以后旧版新增的都不算。
            let list = map::mapped(write, &source, one.domain, &one.old_id)
                .map_err(not_written)?
                .is_some();
            let mut versions = Vec::new();
            for version in &one.versions {
                if map::mapped(write, &source, domain, &version.id)
                    .map_err(not_written)?
                    .is_some()
                {
                    versions.push(version.entries.len() as u64);
                }
            }
            Ok((
                (list, there, versions),
                domain,
                one.domain,
                one.list.builtin.is_some(),
                one.row.clone(),
            ))
        })?;
        let ((list, there, versions), version_table, list_table, builtin, row) = counted;
        if list_table == "standard_tables" {
            if builtin && list {
                tally.merged(list_table, &row);
            } else if builtin && there {
                tally.aside(list_table, "新版里已经有这张表的设置，保持原样", &row);
            } else if list {
                tally.took(list_table, 1);
            }
            tally.took("standard_table_entries", versions.iter().sum());
        }
        tally.note(
            "新版里已经有的字表，旧版带来的版本只收进历史，在用的没有换",
            u64::from(there && !versions.is_empty()),
        );
        tally.took(version_table, versions.len() as u64);
    }
    Ok(tally)
}

// 模型和搜索服务

struct Setting {
    /// 旧表名和旧号。
    table: &'static str,
    old_id: String,
    /// 旧记录的指纹。
    row: String,
    id: String,
    value: Value,
    local: bool,
}

/// 旧版按工作分的角色对到新版的档。对不上的留空，让编辑选。
fn tier(role: &str) -> Option<&'static str> {
    match role {
        "foreground-pro" => Some("high"),
        "foreground-flash" => Some("low"),
        _ => None,
    }
}

fn settings_of(old: &Old, tally: &mut Tally) -> Result<Vec<Setting>, ImportError> {
    let mut found = Vec::new();
    let mut add = |table, old_id: &str, row: &Row, id: String, value| {
        found.push(Setting {
            table,
            old_id: old_id.to_owned(),
            row: row.key(),
            id,
            value,
            local: false,
        });
    };
    let connections = old.rows("model_service_connections", "ORDER BY connection_id", [])?;
    let mut keys = 0;
    for row in &connections {
        let id = row.text("connection_id");
        keys += 1;
        add(
            "model_service_connections",
            id,
            row,
            format!("model.connection.{id}"),
            json!({
                "name": row.get("connection_name"),
                "provider": row.get("provider_id"),
                "model": row.get("model_id"),
                "fastModel": row.get("fast_model_id"),
                "reasoningEffort": row.get("reasoning_effort"),
                "fastReasoningEffort": row.get("fast_reasoning_effort"),
                "cachedModels": row.json("cached_models"),
                // 本机保险箱里的条目名，不是密钥。
                "credential": row.get("credential_reference"),
            }),
        );
    }
    let roles = old.rows("model_role_choices", "ORDER BY role_id", [])?;
    let mut unmatched = 0;
    for row in &roles {
        let role = row.text("role_id");
        let id = match tier(role) {
            Some(tier) => format!("model.tier.{tier}"),
            None => {
                unmatched += 1;
                format!("model.legacyRole.{role}")
            }
        };
        add(
            "model_role_choices",
            role,
            row,
            id,
            json!({
                "connection": row.get("connection_id"),
                "model": row.get("model_id"),
                "reasoningEffort": row.get("reasoning_effort"),
            }),
        );
    }
    // 0.7.3 及以前，选了哪个记在连接自己身上。
    if !old.has("model_role_choices") {
        for row in &connections {
            for (chosen, tier, model, effort) in [
                ("selected", "high", "model_id", "reasoning_effort"),
                (
                    "fast_selected",
                    "low",
                    "fast_model_id",
                    "fast_reasoning_effort",
                ),
            ] {
                if row.int(chosen) == Some(1) {
                    let model = row
                        .get(model)
                        .filter(|model| !model.is_empty())
                        .or(row.get("model_id"));
                    add(
                        "model_role_choices",
                        tier,
                        row,
                        format!("model.tier.{tier}"),
                        json!({
                            "connection": row.get("connection_id"),
                            "model": model,
                            "reasoningEffort": row.get(effort),
                        }),
                    );
                }
            }
        }
    }
    for row in old.rows("search_backend_connections", "ORDER BY backend_id", [])? {
        let id = row.text("backend_id");
        let credential = row.get("credential_reference");
        keys += u64::from(credential.is_some());
        add(
            "search_backend_connections",
            id,
            &row,
            format!("search.backend.{id}"),
            json!({
                "credential": credential,
                "selected": row.int("selected") == Some(1),
                "alwaysUseSelected": row.int("always_use_selected") == Some(1),
            }),
        );
    }
    for row in old.rows("search_backend_fallback", "", [])? {
        add(
            "search_backend_fallback",
            "fallback",
            &row,
            "search.fallback".to_owned(),
            json!({ "backend": row.get("backend_id") }),
        );
    }
    let backup = old.rows("backup_preferences", "ORDER BY ordinal DESC LIMIT 1", [])?;
    for row in backup {
        add(
            "backup_preferences",
            "automatic",
            &row,
            "backup.automatic".to_owned(),
            json!({ "enabled": row.int("enabled") == Some(1) }),
        );
    }
    tally.note(
        "模型和搜索服务的密钥：同一台电脑上接着用原来的密钥，换了电脑要重新填写",
        u64::from(keys > 0),
    );
    tally.note(
        "旧版有几项模型选择对不上新版的低、中、高档，请重新选",
        unmatched,
    );
    Ok(found)
}

/// 写一项设置。返回它现在在不在对照表里。
pub(super) fn save_setting(
    write: &mut Write<'_>,
    source: &str,
    table: &str,
    old_id: &str,
    (id, value, local): (&str, &Value, bool),
) -> Result<bool, ServiceError> {
    if map::mapped(write, source, table, old_id)
        .map_err(not_written)?
        .is_some()
    {
        return Ok(true);
    }
    let taken = write
        .query_row("SELECT 1 FROM settings WHERE id = ?1", [id], |_| Ok(()))
        .optional()
        .map_err(not_written)?
        .is_some();
    if taken {
        return Ok(false);
    }
    write
        .execute(
            "INSERT INTO settings (id, value, local) VALUES (?1, ?2, ?3)",
            params![id, value.to_string(), local],
        )
        .map_err(not_written)?;
    map::map(write, source, table, old_id, id)?;
    Ok(true)
}

fn settings(shelf: &Shelf, old: &Old) -> Result<Tally, ImportError> {
    let mut tally = Tally::new(STAGE);
    for one in settings_of(old, &mut tally)? {
        let source = old.source.clone();
        let (table, row) = (one.table, one.row.clone());
        let done = shelf.library().run(move |write| {
            let setting = (one.id.as_str(), &one.value, one.local);
            save_setting(write, &source, one.table, &one.old_id, setting)
        })?;
        let kept = "新版里已经设过同一项，保持原样";
        let counted = matches!(
            table,
            "model_service_connections" | "search_backend_connections"
        );
        if !done {
            tally.note("新版里已经设过的项保持原样，没有用旧版的盖掉", 1);
        }
        match (counted, done) {
            (true, true) => tally.took(table, 1),
            (true, false) => tally.kept(table, kept, 1),
            (false, true) => tally.merged(table, &row),
            (false, false) => tally.aside(table, kept, &row),
        }
    }
    Ok(tally)
}

/// 这个旧库带过来、现在还在的书。
pub(super) fn imported_books(shelf: &Shelf, source: &str) -> Result<Vec<BookId>, ServiceError> {
    let reader = shelf.library().read()?;
    let mut query = reader
        .prepare(
            "SELECT b.id FROM legacy_objects AS o JOIN books AS b ON b.id = o.record
             WHERE o.source = ?1 AND o.domain = 'books' AND b.state = 'ready' ORDER BY b.id",
        )
        .map_err(ai7_store::unreadable)?;
    let ids = query
        .query_map([source], |row| row.get::<_, String>(0))
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(ai7_store::unreadable)?;
    ids.iter().map(|id| ai7_store::parse(id)).collect()
}

/// 这本书在新库里建过又删掉了。
pub(super) fn book_deleted(shelf: &Shelf, book: BookId) -> Result<bool, ServiceError> {
    shelf
        .library()
        .read()?
        .query_row(
            "SELECT 1 FROM tombstones WHERE record = ?1 AND kind = 'book'",
            [book.to_string()],
            |_| Ok(()),
        )
        .optional()
        .map(|found| found.is_some())
        .map_err(ai7_store::unreadable)
}

/// 本社库里这本书现在的状态，没有这本书是空的。
pub(super) fn book_state(shelf: &Shelf, book: BookId) -> Result<Option<String>, ServiceError> {
    shelf
        .library()
        .read()?
        .query_row(
            "SELECT state FROM books WHERE id = ?1",
            [book.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(ai7_store::unreadable)
}
