//! 旧号对新号，和“哪一类已经导完”。三批导入都用这一处。
//!
//! 旧号本来就是 UUID 的直接沿用，不是的由旧库号、哪一类、旧号算出来，所以同一个旧库在两台电脑各导一次，
//! 编号逐条相同。`domain` 一律用旧表名。

use std::str::FromStr;

use ai7_protocol::error::ServiceError;
use ai7_store::{digest::Digest, not_written, queue::Write};
use rusqlite::{Connection, OptionalExtension, params};

use super::report::Tally;

/// 由三样算出一个编号，写法是 UUID。
pub fn derived(source: &str, domain: &str, old: &str) -> String {
    let mut bytes = Digest::default().text(source).text(domain).text(old).done();
    // 版本 8：自定义算法算出来的 UUID。
    bytes[6] = bytes[6] & 0x0f | 0x80;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex = super::old::hex(&bytes[..16]);
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

/// 一条旧记录在新库里的编号。
pub fn new_id(source: &str, domain: &str, old: &str) -> String {
    let uuid = old.len() == 36
        && old.bytes().enumerate().all(|(at, byte)| {
            if matches!(at, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        });
    if uuid {
        old.to_ascii_lowercase()
    } else {
        derived(source, domain, old)
    }
}

/// 同 [`new_id`]，给出带类型的标识。
pub fn id<T: FromStr>(source: &str, domain: &str, old: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    new_id(source, domain, old)
        .parse()
        .expect("算出来的和沿用的都是 UUID")
}

/// 由一条旧记录派生出的另一种记录的编号：种类算进去，不会和沿用旧号的那一条撞上。
pub fn own_id<T: FromStr>(source: &str, kind: &str, old: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    derived(source, kind, old)
        .parse()
        .expect("算出来的都是 UUID")
}

/// 这条旧记录导进来过没有：记录号和刚导进来时的版次。
pub fn mapped(
    connection: &Connection,
    source: &str,
    domain: &str,
    old: &str,
) -> rusqlite::Result<Option<(String, Option<Vec<u8>>)>> {
    connection
        .query_row(
            "SELECT record, imported_rev FROM legacy_objects
             WHERE source = ?1 AND domain = ?2 AND old_id = ?3",
            [source, domain, old],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
}

/// 记下对照。版次取记录现在的，所以要在这条记录写完、改完以后叫。没有版次的记录记成空。
pub fn map(
    write: &Write<'_>,
    source: &str,
    domain: &str,
    old: &str,
    record: &str,
) -> Result<(), ServiceError> {
    write
        .prepare_cached(
            "INSERT INTO legacy_objects (source, domain, old_id, record, imported_rev)
             VALUES (?1, ?2, ?3, ?4,
                     (SELECT rev FROM record_history WHERE record = ?4 ORDER BY seq DESC LIMIT 1))
             ON CONFLICT DO NOTHING",
        )
        .and_then(|mut insert| insert.execute(params![source, domain, old, record]))
        .map(drop)
        .map_err(not_written)
}

/// 这一块导完过没有，导完时记的数。
pub fn finished(
    connection: &Connection,
    source: &str,
    unit: &str,
) -> rusqlite::Result<Option<Tally>> {
    let report: Option<String> = connection
        .query_row(
            "SELECT report FROM legacy_domains WHERE source = ?1 AND domain = ?2",
            [source, unit],
            |row| row.get(0),
        )
        .optional()?;
    Ok(report.and_then(|report| serde_json::from_str(&report).ok()))
}

/// 记下这一块导完了。和它写的数据放在同一个事务里。
pub fn finish(
    write: &Write<'_>,
    source: &str,
    unit: &str,
    tally: &Tally,
) -> Result<(), ServiceError> {
    let report = serde_json::to_string(tally).expect("数目都能写成 JSON");
    write
        .execute(
            "INSERT INTO legacy_domains (source, domain, report) VALUES (?1, ?2, ?3)
             ON CONFLICT DO NOTHING",
            params![source, unit, report],
        )
        .map(drop)
        .map_err(not_written)
}
