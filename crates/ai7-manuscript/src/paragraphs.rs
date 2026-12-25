//! 现在的稿件：正文和脚注的每一段，和每一章从哪一段开始。
//!
//! 先后由这里排，别处不用知道 `place`。段号停用以后，只能由撤销用原来的号加回来，不发给别的段。
//! 这里不挪标记：编辑的改动走 [`crate::edit`]，它说得出每个字去了哪里；别的整段换掉的，如恢复旧版，
//! 改完以后在同一次写入里叫 `ai7_marks::recheck`。
//!
//! 停用的段也占着位置，和在用的一起排：加段、挪段、腾位置都不改它们之间的先后，撤销才回得到原处。

pub use ai7_protocol::ops::manuscript::{Chapter, Part};
use ai7_protocol::{
    error::{EditInvalid, ErrorKind, PositionInvalid, ServiceError},
    ids::{ManuscriptId, ParagraphId},
    message::{Area, DataVersion},
    ops::manuscript::{Anchor, TableCell},
};
use ai7_store::{
    digest::{Digest, Hash},
    not_written, parse,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};

use crate::{
    books::book_of,
    record::{self, Cursor, FETCH, Page, expect, known_format, name, named, refused},
};

/// 段落之间隔开多少。中间加段时取两边的中间，不用动别的段。
const PLACE_STEP: i64 = 1 << 32;
/// 两段之间挤满了，附近的按这个间隔重排。
const CROWDED_STEP: i64 = 1 << 16;

const ANCHORS: &str = "anchors";
const CELL: &str = "cell";

pub(crate) const PARTS: [Part; 3] = [Part::Body, Part::Footnote, Part::Endnote];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Paragraph {
    pub id: ParagraphId,
    pub part: Part,
    /// 标题层级，0 是普通段落。
    pub level: u32,
    pub text: String,
    /// 一个 JSON 对象，原样存取。认得的只有两样：`anchors`，脚注、图片、域等在段里的位置，是
    /// [`Anchor`] 的列表，用 [`anchors`](Self::anchors) 读；`cell`，在哪个表格的哪一格，用
    /// [`cell`](Self::cell) 读。
    pub attrs: String,
    /// 从这一段开始的那一章。
    pub chapter: Option<Chapter>,
}

impl Paragraph {
    /// 一段新的普通正文。
    pub fn body(text: impl Into<String>) -> Self {
        Self {
            id: ParagraphId::random(),
            part: Part::Body,
            level: 0,
            text: text.into(),
            attrs: "{}".into(),
            chapter: None,
        }
    }

    /// 夹在文字中间的锚点，按位置排。没有写就是没有。
    pub fn anchors(&self) -> Result<Vec<Anchor>, ServiceError> {
        Ok(self.attr(ANCHORS)?.unwrap_or_default())
    }

    pub fn set_anchors(&mut self, anchors: &[Anchor]) -> Result<(), ServiceError> {
        self.set_attr(ANCHORS, (!anchors.is_empty()).then_some(anchors))
    }

    /// 在哪个表格的哪一格。没有写就是不在表格里。
    pub fn cell(&self) -> Result<Option<TableCell>, ServiceError> {
        self.attr(CELL)
    }

    pub fn set_cell(&mut self, cell: Option<&TableCell>) -> Result<(), ServiceError> {
        self.set_attr(CELL, cell)
    }

    fn attr<T: DeserializeOwned>(&self, name: &str) -> Result<Option<T>, ServiceError> {
        let mut attrs: Map<String, Value> = record::json(&self.attrs)?;
        let value = attrs.remove(name).map(serde_json::from_value).transpose();
        value.map_err(|_| record::corrupt())
    }

    fn set_attr(&mut self, name: &str, value: Option<impl Serialize>) -> Result<(), ServiceError> {
        let mut attrs: Map<String, Value> = record::json(&self.attrs)?;
        match value {
            Some(value) => {
                let value = serde_json::to_value(value).expect("都能写成 JSON");
                attrs.insert(name.to_owned(), value);
            }
            None => drop(attrs.remove(name)),
        }
        self.attrs = Value::Object(attrs).to_string();
        Ok(())
    }

    /// 内容摘要，和版本里存的是同一个。相同就是一个字、一处格式都没有变。
    pub fn content_hash(&self) -> Hash {
        Digest::default()
            .text(&name(&self.part))
            .number(self.level.into())
            .text(&self.text)
            .text(&self.attrs)
            .done()
    }
}

/// 正文有多少字、多少段。脚注不算。和 `tally` 在库里数的一样。
pub(crate) fn count(paragraphs: &[Paragraph]) -> (u32, u32) {
    let body = paragraphs.iter().filter(|one| one.part == Part::Body);
    body.fold((0, 0), |(characters, count), one| {
        (characters + one.text.chars().count() as u32, count + 1)
    })
}

/// 一次改动，要么全写下，要么都不写。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChangeParagraphs {
    pub manuscript: ManuscriptId,
    /// 改之前看到的“正文与结构”分区版本。
    pub base: DataVersion,
    /// 依次做，后一项看到的是前一项做完的样子。
    pub changes: Vec<ParagraphChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ParagraphChange {
    /// 按给出的先后加在 `after` 后面。没有 `after` 就加在最前面，正文和脚注各排各的。
    Insert {
        after: Option<ParagraphId>,
        paragraphs: Vec<Paragraph>,
    },
    /// 换掉这一段的文字、层级、格式和分章，先后不变。
    Replace(Paragraph),
    /// 停用这一段。从它开始的那一章也没有了，后面的归前一章。
    Remove(ParagraphId),
    /// 挪到 `after` 后面，没有 `after` 就挪到最前面。
    Move {
        paragraph: ParagraphId,
        after: Option<ParagraphId>,
    },
}

pub fn change(write: &mut Write<'_>, change: &ChangeParagraphs) -> Result<(), ServiceError> {
    let book = book_of(write, change.manuscript)?;
    expect(write, Area::Text, change.base)?;
    if change.changes.is_empty() {
        return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
    }
    for one in &change.changes {
        match one {
            ParagraphChange::Insert { after, paragraphs } => {
                if let Some(after) = after {
                    place_of(write, change.manuscript, *after)?;
                }
                insert(write, change.manuscript, *after, paragraphs)?;
            }
            ParagraphChange::Replace(paragraph) => replace(write, change.manuscript, paragraph)?,
            ParagraphChange::Remove(id) => {
                place_of(write, change.manuscript, *id)?;
                set_chapter(write, change.manuscript, *id, None)?;
                retire(write, *id)?;
            }
            ParagraphChange::Move { paragraph, after } => {
                if let Some(after) = after {
                    place_of(write, change.manuscript, *after)?;
                }
                move_after(write, change.manuscript, *paragraph, *after)?;
            }
        }
    }
    write.touch(book, Area::Text)
}

pub(crate) fn insert(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    after: Option<ParagraphId>,
    paragraphs: &[Paragraph],
) -> Result<(), ServiceError> {
    for part in PARTS {
        let these: Vec<_> = paragraphs.iter().filter(|one| one.part == part).collect();
        if these.is_empty() {
            continue;
        }
        let places = make_room(write, manuscript, part, after, these.len())?;
        for (paragraph, place) in these.into_iter().zip(places) {
            check_attrs(paragraph)?;
            write
                .prepare_cached(
                    "INSERT INTO paragraphs (id, manuscript, part, place, level, text, attrs)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )
                .and_then(|mut insert| {
                    insert.execute(params![
                        paragraph.id.to_string(),
                        manuscript.to_string(),
                        name(&part),
                        place,
                        paragraph.level,
                        paragraph.text,
                        paragraph.attrs
                    ])
                })
                .map_err(not_written)?;
            if paragraph.chapter.is_some() {
                set_chapter(write, manuscript, paragraph.id, paragraph.chapter.as_ref())?;
            }
        }
    }
    Ok(())
}

pub(crate) fn replace(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    paragraph: &Paragraph,
) -> Result<(), ServiceError> {
    check_attrs(paragraph)?;
    let (part, _) = place_of(write, manuscript, paragraph.id)?;
    if part != paragraph.part {
        return Err(refused("a paragraph cannot change its part"));
    }
    write
        .execute(
            "UPDATE paragraphs SET level = ?2, text = ?3, attrs = ?4 WHERE id = ?1",
            params![
                paragraph.id.to_string(),
                paragraph.level,
                paragraph.text,
                paragraph.attrs
            ],
        )
        .map_err(not_written)?;
    set_chapter(write, manuscript, paragraph.id, paragraph.chapter.as_ref())
}

fn check_attrs(paragraph: &Paragraph) -> Result<(), ServiceError> {
    serde_json::from_str::<Map<String, Value>>(&paragraph.attrs)
        .map(drop)
        .map_err(|_| refused("attrs is not a JSON object"))
}

/// 停用这一段。从它开始的章要先挪走。
pub(crate) fn retire(write: &Write<'_>, paragraph: ParagraphId) -> Result<(), ServiceError> {
    write
        .prepare_cached("DELETE FROM paragraphs WHERE id = ?1")
        .and_then(|mut delete| delete.execute([paragraph.to_string()]))
        .map(drop)
        .map_err(not_written)
}

const RETIRED: &str = "SELECT id, part, level, text, attrs, format, NULL, NULL
     FROM retired_paragraphs WHERE id = ?1 AND manuscript = ?2";

/// 停用的一段，停用那一刻的样子。
pub(crate) fn retired(
    connection: &Connection,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<Paragraph>, ServiceError> {
    let mut query = connection.prepare_cached(RETIRED).map_err(unreadable)?;
    let mut rows = query
        .query([paragraph.to_string(), manuscript.to_string()])
        .map_err(unreadable)?;
    rows.next().map_err(unreadable)?.map(read).transpose()
}

/// 把停用的一段加回原来的地方，用原来的号。
pub(crate) fn revive(write: &Write<'_>, paragraph: ParagraphId) -> Result<(), ServiceError> {
    write
        .prepare_cached(
            "INSERT INTO paragraphs (id, manuscript, part, place, level, text, attrs, format)
             SELECT id, manuscript, part, place, level, text, attrs, format
             FROM retired_paragraphs WHERE id = ?1",
        )
        .and_then(|mut insert| insert.execute([paragraph.to_string()]))
        .map(drop)
        .map_err(not_written)
}

/// 挪到 `after` 后面，紧挨着。`after` 可以是停用的段：撤销要回到它后面。
pub(crate) fn move_after(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
    after: Option<ParagraphId>,
) -> Result<(), ServiceError> {
    let (part, _) = place_of(write, manuscript, paragraph)?;
    if after == Some(paragraph) {
        return Ok(());
    }
    let place = make_room(write, manuscript, part, after, 1)?[0];
    // 编辑自己挪的，算改了这一段，所以不动 `shifts`。
    write
        .execute(
            "UPDATE paragraphs SET place = ?2 WHERE id = ?1",
            params![paragraph.to_string(), place],
        )
        .map(drop)
        .map_err(not_written)
}

/// 从这一段开始的是哪一章。这一章原来从别的段开始的，挪过来。
pub(crate) fn set_chapter(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    opens: ParagraphId,
    chapter: Option<&Chapter>,
) -> Result<(), ServiceError> {
    let opens = opens.to_string();
    let id = chapter.map(|chapter| chapter.id.to_string());
    write
        .prepare_cached("DELETE FROM chapters WHERE opens = ?1 AND id IS NOT ?2")
        .and_then(|mut delete| delete.execute(params![opens, id]))
        .map_err(not_written)?;
    if let Some(chapter) = chapter {
        write
            .prepare_cached(
                "INSERT INTO chapters (id, manuscript, opens, title) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (id) DO UPDATE SET opens = excluded.opens, title = excluded.title",
            )
            .and_then(|mut insert| {
                insert.execute(params![id, manuscript.to_string(), opens, chapter.title])
            })
            .map_err(not_written)?;
    }
    Ok(())
}

/// 现在的这部稿件里有没有这一段。停用的不算。
pub(crate) fn belongs(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<bool, ServiceError> {
    write
        .prepare_cached(PLACE_OF)
        .and_then(|mut query| query.exists([paragraph.to_string(), manuscript.to_string()]))
        .map_err(not_written)
}

const PLACE_OF: &str = "SELECT part, place FROM paragraphs WHERE id = ?1 AND manuscript = ?2";

fn place_of(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<(Part, i64), ServiceError> {
    let found: Option<(String, i64)> = write
        .prepare_cached(PLACE_OF)
        .and_then(|mut query| {
            query
                .query_row([paragraph.to_string(), manuscript.to_string()], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .optional()
        })
        .map_err(not_written)?;
    let (part, place) = found.ok_or(ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph))?;
    Ok((named(&part)?, place))
}

const ANY_PLACE: &str = "SELECT part, place FROM paragraphs WHERE id = ?1 AND manuscript = ?2
     UNION ALL
     SELECT part, place FROM retired_paragraphs WHERE id = ?1 AND manuscript = ?2";

const FOLLOWING: &str = "SELECT id, place, 1 FROM paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) > (?3, ?4)
     UNION ALL
     SELECT id, place, 0 FROM retired_paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) > (?3, ?4)
     ORDER BY 2, 1";

/// 在 `after` 后面腾出 `count` 个位置。挤满了就把紧跟着的几段往后让，停用的一起让。
fn make_room(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    part: Part,
    after: Option<ParagraphId>,
    count: usize,
) -> Result<Vec<i64>, ServiceError> {
    let count = count as i64;
    let before = after
        .map(|after| {
            let found: Option<(String, i64)> = write
                .prepare_cached(ANY_PLACE)
                .and_then(|mut query| {
                    query
                        .query_row([after.to_string(), manuscript.to_string()], |row| {
                            Ok((row.get(0)?, row.get(1)?))
                        })
                        .optional()
                })
                .map_err(not_written)?;
            let (found, place) =
                found.ok_or(ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph))?;
            if found == name(&part) {
                Ok((place, after.to_string()))
            } else {
                Err(refused("body and notes are ordered apart"))
            }
        })
        .transpose()?;
    let from = before.clone().unwrap_or((i64::MIN, String::new()));
    let mut query = write.prepare_cached(FOLLOWING).map_err(not_written)?;
    let mut following = query
        .query(params![manuscript.to_string(), name(&part), from.0, from.1])
        .map_err(not_written)?;
    let mut next = || -> Result<Option<(String, i64, bool)>, ServiceError> {
        let row = following.next().map_err(not_written)?;
        row.map(|row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .transpose()
            .map_err(not_written)
    };

    let mut neighbour = next()?;
    let (start, step) = match (before, &neighbour) {
        (None, None) => (0, PLACE_STEP),
        (None, Some((_, next, _))) => (next - PLACE_STEP * (count + 1), PLACE_STEP),
        (Some((before, _)), None) => (before, PLACE_STEP),
        (Some((before, _)), Some((_, next, _))) => (before, (next - before) / (count + 1)),
    };
    if step > 0 {
        return Ok((1..=count).map(|nth| start + step * nth).collect());
    }
    let places: Vec<_> = (1..=count).map(|nth| start + CROWDED_STEP * nth).collect();
    let mut taken = start + CROWDED_STEP * count;
    let mut pushed = Vec::new();
    while let Some((id, place, live)) = neighbour
        && place <= taken
    {
        taken += CROWDED_STEP;
        pushed.push((id, taken, live));
        neighbour = next()?;
    }
    for (id, place, live) in pushed {
        // 让位置不算改了那一段，见迁移 0017。
        let sql = if live {
            "UPDATE paragraphs SET place = ?2, shifts = shifts + 1 WHERE id = ?1"
        } else {
            "UPDATE retired_paragraphs SET place = ?2 WHERE id = ?1"
        };
        write
            .prepare_cached(sql)
            .and_then(|mut update| update.execute(params![id, place]))
            .map_err(not_written)?;
    }
    Ok(places)
}

const BEFORE: &str = "SELECT id FROM paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) < (?3, ?4)
     ORDER BY place DESC, id DESC LIMIT 1";
const AFTER: &str = "SELECT id FROM paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) > (?3, ?4)
     ORDER BY place, id LIMIT 1";
const BEFORE_EVEN_RETIRED: &str = "SELECT id, place FROM paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) < (?3, ?4)
     UNION ALL
     SELECT id, place FROM retired_paragraphs
     WHERE manuscript = ?1 AND part = ?2 AND (place, id) < (?3, ?4)
     ORDER BY 2 DESC, 1 DESC LIMIT 1";

/// 前一段。没有就是空的。
pub(crate) fn previous(
    connection: &Connection,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<ParagraphId>, ServiceError> {
    beside(connection, BEFORE, manuscript, paragraph)
}

/// 后一段。没有就是空的。
pub(crate) fn next(
    connection: &Connection,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<ParagraphId>, ServiceError> {
    beside(connection, AFTER, manuscript, paragraph)
}

/// 前一段，停用的也算。挪段以前记下它，撤销时回到它后面。
pub(crate) fn previous_even_retired(
    connection: &Connection,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<ParagraphId>, ServiceError> {
    beside(connection, BEFORE_EVEN_RETIRED, manuscript, paragraph)
}

fn beside(
    connection: &Connection,
    sql: &str,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<ParagraphId>, ServiceError> {
    let (id, manuscript) = (paragraph.to_string(), manuscript.to_string());
    let (part, place): (String, i64) = connection
        .prepare_cached(PLACE_OF)
        .and_then(|mut query| {
            query.query_row([&id, &manuscript], |row| Ok((row.get(0)?, row.get(1)?)))
        })
        .map_err(unreadable)?;
    let found: Option<String> = connection
        .prepare_cached(sql)
        .and_then(|mut query| {
            query
                .query_row(params![manuscript, part, place, id], |row| row.get(0))
                .optional()
        })
        .map_err(unreadable)?;
    found.as_deref().map(parse).transpose()
}

const PAGE_OF: &str =
    "SELECT p.id, p.part, p.level, p.text, p.attrs, p.format, c.id, c.title, p.place
     FROM paragraphs AS p LEFT JOIN chapters AS c ON c.opens = p.id
     WHERE p.manuscript = ?1 AND p.part = ?2 AND (p.place, p.id) > (?3, ?4)
     ORDER BY p.place, p.id LIMIT ?5";

/// 按先后取正文、脚注或尾注，一次一页。按第几段取、给前端看的那种，见 `books::paragraphs`。
pub fn page(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    part: Part,
    after: Option<&Cursor>,
) -> Result<(Page<Paragraph>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, manuscript)?;
    let version = version(&now, None, Area::Text)?;
    Ok((page_in(&now, manuscript, part, after)?, version))
}

fn page_in(
    now: &Connection,
    manuscript: ManuscriptId,
    part: Part,
    after: Option<&Cursor>,
) -> Result<Page<Paragraph>, ServiceError> {
    let (place, id) = record::from(after, (i64::MIN, String::new()))?;
    let mut query = now.prepare_cached(PAGE_OF).map_err(unreadable)?;
    let rows = query
        .query(params![
            manuscript.to_string(),
            name(&part),
            place,
            id,
            FETCH
        ])
        .map_err(unreadable)?;
    let key = |row: &Row<'_>| Ok((row.get::<_, i64>(8)?, row.get::<_, String>(0)?));
    record::page(rows, read, key, |one| one.text.len() + one.attrs.len())
}

/// 全部的段，正文在前。存版本用：有一段读不出来就不能存，免得版本里悄悄少一段。
pub(crate) fn all(
    now: &Connection,
    manuscript: ManuscriptId,
) -> Result<Vec<Paragraph>, ServiceError> {
    let mut all = Vec::new();
    for part in PARTS {
        let mut next = None;
        loop {
            let page = page_in(now, manuscript, part, next.as_ref())?;
            if !page.unreadable.is_empty() {
                return Err(record::corrupt());
            }
            all.extend(page.items);
            next = page.next;
            if next.is_none() {
                break;
            }
        }
    }
    Ok(all)
}

const ONE: &str = "SELECT p.id, p.part, p.level, p.text, p.attrs, p.format, c.id, c.title
     FROM paragraphs AS p LEFT JOIN chapters AS c ON c.opens = p.id WHERE p.id = ?1";

/// 现在的一段。没有，或者段号已经停用，报 `POSITION_INVALID`。
pub fn get(connection: &Connection, paragraph: ParagraphId) -> Result<Paragraph, ServiceError> {
    let mut query = connection.prepare_cached(ONE).map_err(unreadable)?;
    let mut rows = query.query([paragraph.to_string()]).map_err(unreadable)?;
    match rows.next().map_err(unreadable)? {
        Some(row) => read(row),
        None => Err(ErrorKind::PositionInvalid(PositionInvalid::NoSuchParagraph).into()),
    }
}

/// 这部稿件现在的一段，和它排在哪里。没有这一段是空的。
pub(crate) fn placed(
    connection: &Connection,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<(i64, Paragraph)>, ServiceError> {
    let place: Option<i64> = connection
        .prepare_cached(PLACE_OF)
        .and_then(|mut query| {
            query
                .query_row([paragraph.to_string(), manuscript.to_string()], |row| {
                    row.get(1)
                })
                .optional()
        })
        .map_err(unreadable)?;
    place
        .map(|place| Ok((place, get(connection, paragraph)?)))
        .transpose()
}

/// 列的先后见 [`PAGE_OF`]。
pub(crate) fn read(row: &Row<'_>) -> Result<Paragraph, ServiceError> {
    known_format(row.get(5).map_err(unreadable)?)?;
    let chapter: Option<String> = row.get(6).map_err(unreadable)?;
    Ok(Paragraph {
        id: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
        part: named(&row.get::<_, String>(1).map_err(unreadable)?)?,
        level: row.get(2).map_err(unreadable)?,
        text: row.get(3).map_err(unreadable)?,
        attrs: row.get(4).map_err(unreadable)?,
        chapter: chapter
            .map(|id| {
                Ok::<_, ServiceError>(Chapter {
                    id: parse(&id)?,
                    title: row.get(7).map_err(unreadable)?,
                })
            })
            .transpose()?,
    })
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[
    PLACE_OF,
    ANY_PLACE,
    FOLLOWING,
    BEFORE,
    AFTER,
    BEFORE_EVEN_RETIRED,
    RETIRED,
    PAGE_OF,
    ONE,
];
