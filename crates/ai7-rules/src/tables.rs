//! 检查时查的字表和词表：自带的那张《通用规范汉字表》，加上本社库里的。
//!
//! 停用的表、停用的条目、还没确认的条目在检查时跳过；读出来不动它们。
//! 自带哪几张、来源和许可，见 `assets/wordlists/README.md`。

use std::sync::LazyLock;

use ai7_protocol::error::ServiceError;
use rusqlite::Connection;
use serde_json::Value;

use crate::word_lists::{self, Entry};

/// 哪一类表。旧库带来的和这里用的是同一套代号。
pub const STANDARD_CHARACTERS: &str = "standard-characters";
pub const CHARACTER_FORMS: &str = "character-forms";
pub const WORD_FORMS: &str = "word-forms";
pub const HOUSE_WORDS: &str = "house-words";

/// 自带的规范字表的代号和版本。
pub const BUILTIN_CHARACTERS: &str = "tgh-2013";
const BUILTIN_VERSION: &str = "2013";

static CHARACTERS: LazyLock<Vec<Entry>> = LazyLock::new(|| {
    let rows: Vec<Vec<String>> =
        serde_json::from_str(include_str!("../../../assets/wordlists/tgh-2013.json"))
            .expect("随程序打包的字表一定读得出来");
    rows.into_iter()
        .filter_map(|row| row.into_iter().next())
        .map(|preferred| Entry {
            preferred,
            variants: Vec::new(),
            detail: Default::default(),
        })
        .collect()
});

/// 一张在用的表。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Table {
    pub id: String,
    /// 在用的版号，记进检查结果里。
    pub version: String,
    pub name: String,
    pub kind: String,
    /// 改的或用的是哪一张自带的字表。
    pub builtin: Option<String>,
    pub entries: Vec<Entry>,
}

/// 随程序打包的《通用规范汉字表》。
pub fn builtin_characters() -> Table {
    Table {
        id: BUILTIN_CHARACTERS.to_owned(),
        version: BUILTIN_VERSION.to_owned(),
        name: "《通用规范汉字表》".to_owned(),
        kind: STANDARD_CHARACTERS.to_owned(),
        builtin: Some(BUILTIN_CHARACTERS.to_owned()),
        entries: CHARACTERS.clone(),
    }
}

/// 检查要用的全部表：本社库里启用着的，和没有被停用、没有被换过的自带表。
pub fn load(library: &mut Connection) -> Result<Vec<Table>, ServiceError> {
    let mut tables = Vec::new();
    let mut builtin_replaced = false;
    let mut after: Option<String> = None;
    loop {
        let (page, _) = word_lists::page(library, after.as_deref())?;
        for listed in page.lists {
            let ours = listed.list.builtin.as_deref() == Some(BUILTIN_CHARACTERS);
            // 没有自己内容的自带表只记了启停，停用在下面一起看。
            let Some(current) = listed.current else {
                continue;
            };
            builtin_replaced |= ours;
            if !listed.list.enabled {
                continue;
            }
            let mut entries = Vec::new();
            let mut at = None;
            loop {
                let (found, next) = word_lists::entries(library, &current, at)?;
                entries.extend(found);
                match next {
                    Some(next) => at = Some(next),
                    None => break,
                }
            }
            tables.push(Table {
                id: listed.list.id,
                version: current,
                name: listed.list.name,
                kind: listed.list.kind,
                builtin: listed.list.builtin,
                entries,
            });
        }
        match page.next {
            Some(next) => after = Some(next),
            None => break,
        }
    }
    if !builtin_replaced && word_lists::builtin_enabled(library, BUILTIN_CHARACTERS)? {
        tables.push(builtin_characters());
    }
    Ok(tables)
}

/// 这一条现在算不算数：没有停用，也不在等编辑确认。
pub(crate) fn usable(entry: &Entry) -> bool {
    let off = match entry.detail.get("enabled") {
        Some(Value::Bool(on)) => !on,
        Some(Value::Number(on)) => on.as_i64() == Some(0),
        _ => false,
    };
    let waiting = entry
        .detail
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|status| status != "applied");
    !off && !waiting
}
