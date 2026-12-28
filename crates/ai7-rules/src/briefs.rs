//! 本书简报：体裁、年代与语体、作者风格禁区、当前阶段。
//!
//! 一部稿件一份，在书库里。改一次，库里的来历就多一版，旧版仍能按先后取出来。
//! 写法和规则一样：参数带着依据的“规则和本书简报”分区版本，对不上就报冲突。

use ai7_protocol::{
    error::ServiceError,
    ids::ManuscriptId,
    message::{Area, DataVersion},
    work::standard::{self, Level, ReviewStandard, SetBy, Standard},
};
use ai7_store::{
    not_written,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::store::{PAGE, corrupt, expect, home, json, refused, text};

/// 简报的内容。空的是没有写，不补造。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Brief {
    /// 体裁。
    pub genre: Option<String>,
    /// 故事发生的年代。
    pub period: Option<String>,
    /// 语体，如“轻度”“浓厚”。
    pub register: Option<String>,
    /// 作者风格禁区：不要动的地方。
    pub protected_style: Option<String>,
    /// 当前阶段。
    pub stage: Option<String>,
    /// 其余带过来的字段。
    pub more: Map<String, Value>,
    /// 这一版是什么时候记下的，Unix 秒。空的看库里记的时间；旧库带来的版本靠它保住原来的时间。
    pub recorded_at: Option<i64>,
}

/// `more` 里的三个字段：写作年代、定下的审阅标准，和旧版编辑选的规范程度。
const WRITTEN: &str = "written_period";
const STANDARD: &str = "standard";
const OLD_LEVEL: &str = "规范程度";

impl Brief {
    /// 工单里用的简报。`period` 在那里叫故事年代；还没有定过标准、而旧版里编辑选过规范程度的，
    /// 照编辑选的。
    pub fn to_work(&self) -> standard::Brief {
        let written = |key: &str| self.more.get(key).and_then(Value::as_str);
        let chosen = self
            .more
            .get(STANDARD)
            .and_then(|kept| serde_json::from_value(kept.clone()).ok())
            .or_else(|| {
                let level = match written(OLD_LEVEL)? {
                    "原貌保留" => Level::Original,
                    "轻度规范" => Level::Light,
                    "当代标准" => Level::Contemporary,
                    _ => return None,
                };
                Some(ReviewStandard {
                    book: Standard {
                        level,
                        allowed: Vec::new(),
                        strict: Vec::new(),
                        basis: Vec::new(),
                        set_by: SetBy::Editor,
                    },
                    parts: Vec::new(),
                })
            });
        standard::Brief {
            genre: self.genre.clone(),
            written_period: written(WRITTEN).map(str::to_owned),
            story_period: self.period.clone(),
            register: self.register.clone(),
            protected_style: self.protected_style.clone(),
            stage: self.stage.clone(),
            standard: chosen,
        }
    }

    /// 把工单那边改过的内容写回来。`more` 里别的字段原样留着。
    pub fn with_work(&self, work: &standard::Brief) -> Self {
        let mut more = self.more.clone();
        match &work.written_period {
            Some(written) => more.insert(WRITTEN.to_owned(), written.clone().into()),
            None => more.remove(WRITTEN),
        };
        if let Some(chosen) = &work.standard {
            let kept = serde_json::to_value(chosen).expect("审阅标准总能写成 JSON");
            more.insert(STANDARD.to_owned(), kept);
        }
        Self {
            genre: work.genre.clone(),
            period: work.story_period.clone(),
            register: work.register.clone(),
            protected_style: work.protected_style.clone(),
            stage: work.stage.clone(),
            more,
            recorded_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SaveBrief {
    /// 改之前看到的“规则和本书简报”分区版本。
    pub base: DataVersion,
    pub manuscript: ManuscriptId,
    /// 第一次写时用的记录号；已经有简报的沿用原来的。
    pub id: String,
    pub brief: Brief,
}

/// 写下这部稿件现在的简报。内容没有变就不多一版。
pub fn save(write: &mut Write<'_>, save: &SaveBrief) -> Result<(), ServiceError> {
    let book = home(write)?.ok_or_else(|| refused("a brief lives in its book"))?;
    expect(write, save.base)?;
    write
        .execute(
            "INSERT INTO briefs (id, manuscript, content) VALUES (?1, ?2, ?3)
             ON CONFLICT (manuscript) DO UPDATE SET content = excluded.content",
            params![save.id, save.manuscript.to_string(), text(&save.brief)],
        )
        .map_err(not_written)?;
    write.touch(book, Area::Rules)
}

const CURRENT: &str = "SELECT id, content, format FROM briefs WHERE manuscript = ?1";

/// 现在的简报和它的记录号，没有写过就是空的。
pub fn get(
    connection: &mut Connection,
    manuscript: ManuscriptId,
) -> Result<(Option<(String, Brief)>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Rules)?;
    let found: Option<(String, String, i64)> = now
        .query_row(CURRENT, [manuscript.to_string()], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()
        .map_err(unreadable)?;
    let found = match found {
        Some((id, content, 1)) => Some((id, json(&content)?)),
        Some(_) => return Err(corrupt()),
        None => None,
    };
    Ok((found, version))
}

/// 简报的一版。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saved {
    pub brief: Brief,
    /// 什么时候记下的。
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BriefPage {
    /// 新的在前。
    pub items: Vec<Saved>,
    /// 读不出来的有几版。
    pub unreadable: u32,
    /// 后面还有。拿它取下一页。
    pub next: Option<i64>,
}

const HISTORY: &str = "SELECT h.seq, h.content, h.at FROM briefs AS b
     CROSS JOIN record_history AS h ON h.record = b.id
     WHERE b.manuscript = ?1 AND h.gone = 0 AND h.seq < ?2 ORDER BY h.seq DESC LIMIT ?3";

/// 一页简报的历史版本。
pub fn page(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    before: Option<i64>,
) -> Result<(BriefPage, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Rules)?;
    let mut query = now.prepare_cached(HISTORY).map_err(unreadable)?;
    let mut rows = query
        .query(params![
            manuscript.to_string(),
            before.unwrap_or(i64::MAX),
            PAGE as i64 + 1
        ])
        .map_err(unreadable)?;
    let mut page = BriefPage {
        items: Vec::new(),
        unreadable: 0,
        next: None,
    };
    let mut last = 0;
    while let Some(row) = rows.next().map_err(unreadable)? {
        if page.items.len() + page.unreadable as usize == PAGE {
            page.next = Some(last);
            break;
        }
        last = row.get(0).map_err(unreadable)?;
        let kept: String = row.get(1).map_err(unreadable)?;
        let at: i64 = row.get(2).map_err(unreadable)?;
        let brief = serde_json::from_str::<Value>(&kept)
            .ok()
            .and_then(|kept| serde_json::from_str::<Brief>(kept["content"].as_str()?).ok());
        match brief {
            Some(brief) => page.items.push(Saved {
                at: brief.recorded_at.unwrap_or(at),
                brief,
            }),
            None => page.unreadable += 1,
        }
    }
    drop(rows);
    drop(query);
    Ok((page, version))
}
