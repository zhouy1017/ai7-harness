use ai7_protocol::{
    error::{EditStale, ErrorKind, NotFound, RuleInvalid, ServiceError, StorageFailed},
    ids::{BookId, RuleId},
    message::{Area, DataVersion},
};
use ai7_store::{
    not_written, parse,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Row, Rows, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

use crate::{Kind, Layer, RemoveRules, Rule, SaveRules};

/// 一页最多多少条。初值，待测。
pub(crate) const PAGE: usize = 200;

/// `detail` 一列。
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Detail {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    avoid: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

/// 写下几条规则，返回库里留下的编号，和给出的一一对应。
///
/// 编号已经有的，换成新的内容；没有的加上。同一层里已经有内容相同的另一条，就不再写第二条，返回那一条的编号：
/// 它停用着、给出的是启用的，就启用它；反过来不停用它。
pub fn save(write: &mut Write<'_>, save: &SaveRules) -> Result<Vec<RuleId>, ServiceError> {
    let home = home(write)?;
    expect(write, save.base)?;
    let mut kept = Vec::with_capacity(save.rules.len());
    for rule in &save.rules {
        if (rule.layer == Layer::Book) != home.is_some() {
            return Err(ErrorKind::RuleInvalid(RuleInvalid::WrongStore).into());
        }
        let rule = tidy(rule)?;
        kept.push(save_one(write, &rule)?);
    }
    write.touch(home, Area::Rules)?;
    Ok(kept)
}

const TWIN: &str = "SELECT id FROM rules
     WHERE layer = ?1 AND series IS ?2 AND kind = ?3 AND text = ?4 AND detail = ?5
         AND topic IS ?6 AND scope IS ?7 AND applies_when IS ?8 AND id <> ?9
     ORDER BY id LIMIT 1";

fn save_one(write: &Write<'_>, rule: &Rule) -> Result<RuleId, ServiceError> {
    let id = rule.id.to_string();
    let (layer, series) = layer_columns(rule.layer);
    let detail = text(&Detail {
        avoid: rule.avoid.clone(),
        note: rule.note.clone(),
    });
    let applies_when = rule.applies_when.as_ref().map(name);
    let twin = twin(write, rule)?;
    if let Some(twin) = twin {
        // 改得和另一条一样了，也只留那一条。
        write
            .execute("DELETE FROM rules WHERE id = ?1", [&id])
            .map_err(not_written)?;
        if rule.enabled {
            write
                .execute("UPDATE rules SET enabled = 1 WHERE id = ?1", [&twin])
                .map_err(not_written)?;
        }
        return parse(&twin);
    }
    write
        .prepare_cached(
            "INSERT INTO rules (id, layer, series, kind, text, detail, topic, scope, applies_when,
                                enabled, source)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT (id) DO UPDATE SET
                 layer = excluded.layer, series = excluded.series, kind = excluded.kind,
                 text = excluded.text, detail = excluded.detail, topic = excluded.topic,
                 scope = excluded.scope, applies_when = excluded.applies_when,
                 enabled = excluded.enabled, source = excluded.source",
        )
        .and_then(|mut insert| {
            insert.execute(params![
                id,
                layer,
                series,
                name(&rule.kind),
                rule.text,
                detail,
                rule.topic,
                rule.scope,
                applies_when,
                rule.enabled,
                text(&rule.source)
            ])
        })
        .map_err(not_written)?;
    Ok(rule.id)
}

/// 别处带来的规则（旧库导入）：编号已经有的、或同一层里已经有内容相同的，一律不动，停用着的也不启用。
/// 返回库里对应的编号，和这一条是不是新加的。
pub fn bring(
    write: &mut Write<'_>,
    bring: &SaveRules,
) -> Result<Vec<(RuleId, bool)>, ServiceError> {
    let home = home(write)?;
    expect(write, bring.base)?;
    let mut kept = Vec::with_capacity(bring.rules.len());
    for rule in &bring.rules {
        if (rule.layer == Layer::Book) != home.is_some() {
            return Err(ErrorKind::RuleInvalid(RuleInvalid::WrongStore).into());
        }
        let rule = tidy(rule)?;
        let id = rule.id.to_string();
        let there = write
            .query_row("SELECT 1 FROM rules WHERE id = ?1", [&id], |_| Ok(()))
            .optional()
            .map_err(not_written)?
            .is_some();
        kept.push(match (there, twin(write, &rule)?) {
            (true, _) => (rule.id, false),
            (false, Some(twin)) => (parse(&twin)?, false),
            (false, None) => (save_one(write, &rule)?, true),
        });
    }
    write.touch(home, Area::Rules)?;
    Ok(kept)
}

fn twin(write: &Write<'_>, rule: &Rule) -> Result<Option<String>, ServiceError> {
    let (layer, series) = layer_columns(rule.layer);
    let detail = text(&Detail {
        avoid: rule.avoid.clone(),
        note: rule.note.clone(),
    });
    write
        .prepare_cached(TWIN)
        .and_then(|mut query| {
            query
                .query_row(
                    params![
                        layer,
                        series,
                        name(&rule.kind),
                        rule.text,
                        detail,
                        rule.topic,
                        rule.scope,
                        rule.applies_when.as_ref().map(name),
                        rule.id.to_string()
                    ],
                    |row| row.get(0),
                )
                .optional()
        })
        .map_err(not_written)
}

/// 理成一种写法，才认得出两条是不是同一条：空白当没有填，不用的写法不分先后、不重复。
fn tidy(rule: &Rule) -> Result<Rule, ServiceError> {
    let filled = |text: &Option<String>| {
        let text = text.as_deref().map(str::trim);
        text.filter(|text| !text.is_empty()).map(str::to_owned)
    };
    let mut rule = Rule {
        text: rule.text.trim().to_owned(),
        note: filled(&rule.note),
        topic: filled(&rule.topic),
        scope: filled(&rule.scope),
        ..rule.clone()
    };
    rule.avoid = rule
        .avoid
        .iter()
        .map(|word| word.trim().to_owned())
        .filter(|word| !word.is_empty() && *word != rule.text)
        .collect();
    rule.avoid.sort();
    rule.avoid.dedup();
    if rule.text.is_empty() {
        return Err(refused("a rule needs its text"));
    }
    if !rule.avoid.is_empty() && !matches!(rule.kind, Kind::Word | Kind::Name) {
        return Err(refused("only words and names list what to avoid"));
    }
    Ok(rule)
}

/// 删掉几条。有一条不在，就都不删。
pub fn remove(write: &mut Write<'_>, remove: &RemoveRules) -> Result<(), ServiceError> {
    let home = home(write)?;
    expect(write, remove.base)?;
    for rule in &remove.rules {
        let gone = write
            .execute("DELETE FROM rules WHERE id = ?1", [rule.to_string()])
            .map_err(not_written)?;
        if gone == 0 {
            return Err(ErrorKind::NotFound(NotFound::Rule).into());
        }
    }
    write.touch(home, Area::Rules)
}

/// 一页规则，按编号。停用的也在里面。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RulePage {
    pub rules: Vec<Rule>,
    /// 这一页里读不出来的，只有编号。
    pub unreadable: Vec<String>,
    /// 后面还有。拿它取下一页。
    pub next: Option<String>,
}

macro_rules! rule_columns {
    () => {
        "SELECT id, layer, series, kind, text, detail, topic, scope, applies_when, enabled,
                source, format FROM rules "
    };
}

const PAGE_OF: &str = concat!(
    rule_columns!(),
    "WHERE layer = ?1 AND series IS ?2 AND kind = ?3 AND id > ?4 ORDER BY id LIMIT ?5"
);
const ENABLED: &str = concat!(
    rule_columns!(),
    "WHERE layer = ?1 AND series IS ?2 AND enabled = 1"
);
const ONE: &str = concat!(rule_columns!(), "WHERE id = ?1");

/// 一层里的一种规则，一次一页。连接要是这一层所在的那个库的。
pub fn page(
    connection: &mut Connection,
    layer: Layer,
    kind: Kind,
    after: Option<&str>,
) -> Result<(RulePage, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Rules)?;
    let (layer, series) = layer_columns(layer);
    let mut query = now.prepare_cached(PAGE_OF).map_err(unreadable)?;
    let rows = query
        .query(params![
            layer,
            series,
            name(&kind),
            after.unwrap_or_default(),
            PAGE as i64 + 1
        ])
        .map_err(unreadable)?;
    let mut page = RulePage {
        rules: Vec::new(),
        unreadable: Vec::new(),
        next: None,
    };
    let mut last = None;
    each(rows, |id, rule| {
        if page.rules.len() + page.unreadable.len() == PAGE {
            page.next = last.take();
            return;
        }
        match rule {
            Ok(rule) => page.rules.push(rule),
            Err(_) => page.unreadable.push(id.clone()),
        }
        last = Some(id);
    })?;
    drop(query);
    Ok((page, version))
}

pub fn get(connection: &Connection, rule: RuleId) -> Result<Rule, ServiceError> {
    let mut query = connection.prepare_cached(ONE).map_err(unreadable)?;
    let mut rows = query.query([rule.to_string()]).map_err(unreadable)?;
    match rows.next().map_err(unreadable)? {
        Some(row) => read(row),
        None => Err(ErrorKind::NotFound(NotFound::Rule).into()),
    }
}

/// 一层里启用着的全部规则，按编号，和读不出来的。
pub(crate) fn enabled(
    connection: &Connection,
    layer: Layer,
) -> Result<(Vec<Rule>, Vec<String>), ServiceError> {
    let (layer, series) = layer_columns(layer);
    let mut query = connection.prepare_cached(ENABLED).map_err(unreadable)?;
    let rows = query.query(params![layer, series]).map_err(unreadable)?;
    let (mut found, mut broken) = (Vec::new(), Vec::new());
    each(rows, |id, rule| match rule {
        Ok(rule) => found.push(rule),
        Err(_) => broken.push(id),
    })?;
    found.sort_by_key(|rule| rule.id);
    broken.sort();
    Ok((found, broken))
}

fn each(
    mut rows: Rows<'_>,
    mut take: impl FnMut(String, Result<Rule, ServiceError>),
) -> Result<(), ServiceError> {
    while let Some(row) = rows.next().map_err(unreadable)? {
        take(row.get(0).unwrap_or_default(), read(row));
    }
    Ok(())
}

fn read(row: &Row<'_>) -> Result<Rule, ServiceError> {
    let column = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    // 这一行的 JSON 是第几版写法。比认得的新，就不能猜着读。
    if row.get::<_, i64>(11).map_err(unreadable)? != 1 {
        return Err(corrupt());
    }
    let layer = match (column(1)?.as_str(), maybe(2)?) {
        ("house", None) => Layer::House,
        ("series", Some(series)) => Layer::Series(parse(&series)?),
        ("book", None) => Layer::Book,
        _ => return Err(corrupt()),
    };
    let detail: Detail = json(&column(5)?)?;
    Ok(Rule {
        id: parse(&column(0)?)?,
        layer,
        kind: named(&column(3)?)?,
        text: column(4)?,
        avoid: detail.avoid,
        note: detail.note,
        topic: maybe(6)?,
        scope: maybe(7)?,
        applies_when: maybe(8)?.as_deref().map(named).transpose()?,
        enabled: row.get(9).map_err(unreadable)?,
        source: json(&column(10)?)?,
    })
}

const HOME: &str = "SELECT id, kind FROM store_identity WHERE only = 1";

/// 这个库是哪本书的。本社库是空的。
pub(crate) fn home(connection: &Connection) -> Result<Option<BookId>, ServiceError> {
    let (id, kind): (String, String) = connection
        .query_row(HOME, [], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(unreadable)?;
    if kind == "book" {
        parse(&id).map(Some)
    } else {
        Ok(None)
    }
}

pub(crate) fn expect(write: &Write<'_>, base: DataVersion) -> Result<(), ServiceError> {
    let current = version(write, None, Area::Rules)?;
    if base == current {
        return Ok(());
    }
    Err(ErrorKind::EditStale(EditStale::RulesChanged { base, current }).into())
}

fn layer_columns(layer: Layer) -> (&'static str, Option<String>) {
    match layer {
        Layer::House => ("house", None),
        Layer::Series(series) => ("series", Some(series.to_string())),
        Layer::Book => ("book", None),
    }
}

fn name(value: &impl Serialize) -> String {
    match serde_json::to_value(value) {
        Ok(Value::String(name)) => name,
        _ => unreachable!("只给没有内容的枚举用"),
    }
}

fn named<T: DeserializeOwned>(name: &str) -> Result<T, ServiceError> {
    serde_json::from_value(Value::String(name.to_owned())).map_err(|_| corrupt())
}

pub(crate) fn text(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("存库的类型都能写成 JSON")
}

pub(crate) fn json<T: DeserializeOwned>(text: &str) -> Result<T, ServiceError> {
    serde_json::from_str(text).map_err(|_| corrupt())
}

pub(crate) fn corrupt() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
}

/// 调用方给的东西用不上，什么也没有写。`why` 是固定的说明，不带规则的文字。
pub(crate) fn refused(why: &str) -> ServiceError {
    ServiceError {
        detail: Some(why.to_owned()),
        ..ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
    }
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[TWIN, PAGE_OF, ENABLED, ONE, HOME];
