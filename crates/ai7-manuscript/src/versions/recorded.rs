//! 存版那一刻每条标记的样子，和版本记在一起（`version_chapters.marks`）。
//!
//! 按章记：标记所在的段属于哪一章就记在哪一章，停用的段、注文上的归最后一章。一章没有标记的是空的
//! 列表；没有记过的是 NULL：旧库带来的、合并时留下的、早先的程序存的。

use std::collections::HashMap;

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ParagraphId, VersionId},
    message::DataVersion,
    ops::marks::MarkState,
    position::Position,
};
use ai7_store::{not_written, parse, queue::Write, unreadable};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    Laid, chapters_of, laid_out,
    places::Spot,
    restore::known_from,
    same_text,
    settling::Look,
    written::{Where, Written},
};
use crate::{
    paragraphs::{self, Paragraph},
    record::{json, named, refused},
};

/// 一条标记在某一刻的样子。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MarkThen {
    pub mark: MarkId,
    #[serde(rename = "at")]
    pub position: Position,
    /// 认没认得位置。认不得的，位置和原文是最后一次认得时的。
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub placed: bool,
    pub state: MarkState,
    pub quote: String,
    /// 原文被哪一条建议改掉了。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict: Option<MarkId>,
    /// 接受着的建议，改上去的是哪几个字。后来转成了批注、字还在稿面上的也记。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied: Option<String>,
    /// 那几个字在稿面上的哪里。不知道的是空的。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) wrote: Option<Where>,
}

impl MarkThen {
    /// 变成 `then` 的样子。改上去的是哪几个字，`then` 上没有记着的（早先的程序接受的）还是原来那几个。
    pub(super) fn turn(&mut self, then: &Look<'_>) -> Result<(), ServiceError> {
        let applied = self.applied.take();
        *self = Self::like(self.mark, then, applied)?;
        Ok(())
    }

    fn like(mark: MarkId, then: &Look<'_>, applied: Option<String>) -> Result<Self, ServiceError> {
        let Spot {
            paragraph,
            start,
            end,
        } = then.spot()?;
        let conflict = match then.source().get("conflict") {
            Some(with) => with.as_str().map(parse).transpose()?,
            None => None,
        };
        Ok(Self {
            mark,
            position: Position {
                paragraph,
                start,
                end,
            },
            placed: then.placed(),
            state: named(then.text("state").unwrap_or_default())?,
            quote: then.quote().to_owned(),
            conflict,
            applied: then.words().or(applied),
            wrote: None,
        })
    }
}

fn yes() -> bool {
    true
}

fn is_yes(placed: &bool) -> bool {
    *placed
}

/// 全部标记现在的样子，照段和段里的先后。`text` 是现在的正文。
pub(super) fn now(
    connection: &Connection,
    manuscript: ManuscriptId,
    text: &[Paragraph],
) -> Result<Vec<MarkThen>, ServiceError> {
    let mut all = marks(connection, manuscript)?;
    locate(connection, manuscript, &mut all, text, i64::MAX)?;
    Ok(all)
}

/// 写进稿件的字各在哪里，照操作日志推，推到“正文与结构”分区的 `until` 那一版，那时的正文是 `text`。
fn locate(
    connection: &Connection,
    manuscript: ManuscriptId,
    marks: &mut [MarkThen],
    text: &[Paragraph],
    until: i64,
) -> Result<(), ServiceError> {
    if marks.iter().all(|one| one.applied.is_none()) {
        return Ok(());
    }
    let mut written = Written::replayed(connection, manuscript, until)?;
    // 旧库带来的，标记自己的位置就盖着那几个字。
    for one in marks
        .iter()
        .filter(|one| one.placed && !one.quote.is_empty())
    {
        if let Some(words) = one.applied.as_ref().filter(|words| **words == one.quote)
            && written.place(one.mark, words).is_none()
        {
            let Position {
                paragraph,
                start,
                end,
            } = one.position;
            let spot = Spot {
                paragraph,
                start,
                end,
            };
            written.put(one.mark, words, Where::on(spot));
        }
    }
    written.check(text);
    for one in marks {
        let words = one.applied.as_ref();
        one.wrote = words.and_then(|words| written.place(one.mark, words).cloned());
    }
    Ok(())
}

/// 恢复以前的标记，和写进稿件的字各在哪里：`version` 是那时留的一版，正文是 `text`，“正文与结构”分区是 `until`
/// 那一版。早先的程序留的没有记，照操作日志退回去、推过来。
pub(super) fn before(
    connection: &Connection,
    manuscript: ManuscriptId,
    version: VersionId,
    text: &[Paragraph],
    until: DataVersion,
) -> Result<(HashMap<MarkId, MarkThen>, Written), ServiceError> {
    let marks = match of(connection, version)? {
        Some(marks) => marks,
        None => {
            let marks = as_of(connection, manuscript, until, text)?.into_iter();
            marks.flatten().map(|one| (one.mark, one)).collect()
        }
    };
    let mut written = Written::of(marks.values());
    let missing = |one: &MarkThen| one.applied.is_some() && one.wrote.is_none();
    if marks.values().any(missing) {
        let mut replayed = Written::replayed(connection, manuscript, until.0 as i64)?;
        replayed.check(text);
        written.fill(replayed);
    }
    Ok((marks, written))
}

/// 不说写进稿件的字在哪里。
///
/// 读不懂的一条（更新的程序写的处置、坏了的号）跳过，不拦着存版；恢复时它当作没有记过，跟着字走。
fn marks(connection: &Connection, manuscript: ManuscriptId) -> Result<Vec<MarkThen>, ServiceError> {
    let mut query = connection.prepare_cached(NOW).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    let mut found = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
        let (mark, paragraph) = (parse(&text(0)?), parse(&text(1)?));
        let (Ok(mark), Ok(paragraph), Ok(state)) = (mark, paragraph, named(&text(5)?)) else {
            continue;
        };
        found.push(MarkThen {
            mark,
            position: Position {
                paragraph,
                start: row.get(2).map_err(unreadable)?,
                end: row.get(3).map_err(unreadable)?,
            },
            placed: row.get(4).map_err(unreadable)?,
            state,
            quote: text(6)?,
            conflict: maybe(7)?.as_deref().map(parse).transpose()?,
            applied: maybe(8)?,
            wrote: None,
        });
    }
    Ok(found)
}

/// “正文与结构”分区还是 `seen` 那一版的时候，全部标记的样子，和 [`now`] 一样排：从现在的样子，照那以后的
/// 操作日志和恢复的账一步步退回去。`text` 是那时的正文。账接不上的（删过稿次、合并过备份、收过下一稿），是空的。
pub(super) fn as_of(
    connection: &Connection,
    manuscript: ManuscriptId,
    seen: DataVersion,
    text: &[Paragraph],
) -> Result<Option<Vec<MarkThen>>, ServiceError> {
    let seen = seen.0 as i64;
    if known_from(connection, manuscript, seen)? > seen {
        return Ok(None);
    }
    // 只动标记的，和它前面那一次是同一个号：恢复总会换正文，所以同一个号的恢复在前。
    let mut since: Vec<(i64, String, Option<String>)> = Vec::new();
    for sql in [RESTORED_SINCE, MARKED_SINCE] {
        let mut query = connection.prepare_cached(sql).map_err(unreadable)?;
        let rows = query
            .query_map(params![manuscript.to_string(), seen], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(unreadable)?;
        for row in rows {
            since.push(row.map_err(unreadable)?);
        }
    }
    since.sort_by_key(|one| one.0);
    let all = marks(connection, manuscript)?.into_iter();
    let mut all: HashMap<MarkId, MarkThen> = all.map(|one| (one.mark, one)).collect();
    for (_, mark, before) in since.into_iter().rev() {
        let mark = parse(&mark)?;
        let later = all.remove(&mark);
        let Some(before) = before else {
            continue;
        };
        let before: Value = json(&before)?;
        let look = Look(&before);
        // 早先的程序接受的，没有记着是哪几个字，取法和 `now` 一样。
        let applied = later.and_then(|one| one.applied);
        let applied = applied.or_else(|| Some(look.text("replacement")?.to_owned()));
        // 读不懂的一条跳过，也和 `now` 一样。
        if let Ok(one) = MarkThen::like(mark, &look, applied.filter(|_| look.wrote())) {
            all.insert(mark, one);
        }
    }
    let mut all: Vec<_> = all.into_values().collect();
    all.sort_by_cached_key(|one| {
        let Position {
            paragraph, start, ..
        } = one.position;
        (paragraph.to_string(), start, one.mark.to_string())
    });
    locate(connection, manuscript, &mut all, text, seen)?;
    Ok(Some(all))
}

/// 每一章要记下的那一段文字，和 `laid` 一章对一章。
pub(super) fn by_chapter(laid: &[Laid<'_>], marks: &[MarkThen]) -> Vec<String> {
    let mut chapters: Vec<Vec<&MarkThen>> = laid.iter().map(|_| Vec::new()).collect();
    if !marks.is_empty() {
        let mut of: HashMap<ParagraphId, usize> = HashMap::new();
        for (nth, laid) in laid.iter().enumerate() {
            of.extend(laid.items.iter().map(|(paragraph, _)| (paragraph.id, nth)));
        }
        let last = laid.len() - 1;
        for one in marks {
            let nth = of.get(&one.position.paragraph).copied();
            chapters[nth.unwrap_or(last)].push(one);
        }
    }
    let written = chapters.iter().map(serde_json::to_string);
    written.map(|one| one.expect("都能写成 JSON")).collect()
}

/// 这一版记着的标记。没有记过的是空的。
pub(super) fn of(
    connection: &Connection,
    version: VersionId,
) -> Result<Option<HashMap<MarkId, MarkThen>>, ServiceError> {
    // 有一章没有记过的，整版都算没有记过。
    let mut query = connection.prepare_cached(MARKS_OF).map_err(unreadable)?;
    let mut rows = query.query([version.to_string()]).map_err(unreadable)?;
    let mut found = HashMap::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let Some(marks) = row.get::<_, Option<String>>(0).map_err(unreadable)? else {
            return Ok(None);
        };
        let all = json::<Vec<MarkThen>>(&marks)?.into_iter();
        found.extend(all.map(|one| (one.mark, one)));
    }
    Ok(Some(found))
}

/// 这一版记着的，是不是正好这些。一条标记也没有的，和没有记过是一回事：恢复过去都没有什么可照的。
pub(super) fn same(
    connection: &Connection,
    version: VersionId,
    marks: &[String],
) -> Result<bool, ServiceError> {
    let mut query = connection.prepare_cached(MARKS_OF).map_err(unreadable)?;
    let kept: Vec<Option<String>> = query
        .query_map([version.to_string()], |row| row.get(0))
        .and_then(|rows| rows.collect())
        .map_err(unreadable)?;
    let kept = kept.iter().map(|one| one.as_deref().unwrap_or("[]"));
    Ok(kept.eq(marks.iter().map(String::as_str)))
}

/// 现在的标记补记到这一版里。先存版、后写标记的，在同一次写入的最后叫它：收下一稿、导出时先读后写的。
///
/// 正文要和这一版一模一样，记下的才是这一版上的标记；不一样的不收。
pub fn record_marks(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    version: VersionId,
) -> Result<(), ServiceError> {
    let all = paragraphs::all(write, manuscript)?;
    let laid = laid_out(manuscript, &all);
    if !same_text(&chapters_of(write, version)?, &laid) {
        return Err(refused("the manuscript is not what this version holds"));
    }
    let marks = now(write, manuscript, &all)?;
    for (place, marks) in by_chapter(&laid, &marks).iter().enumerate() {
        write
            .execute(
                "UPDATE version_chapters SET marks = ?3 WHERE version = ?1 AND place = ?2",
                params![version.to_string(), place as i64 + 1, marks],
            )
            .map_err(not_written)?;
    }
    Ok(())
}

// 改上去的字：旧库把写进稿件的建议的原文改记成了改后的字；别的在接受时记在 `source.words`，转成了批注也还记着。
// 都没有的（早先的程序接受的），用最后一次接受的处置。
const NOW: &str = "SELECT id, paragraph, range_start, range_end, placed, state, quote, conflict,
            CASE WHEN replacement IS NULL
                     THEN CASE WHEN json_valid(source) THEN source ->> '$.words' END
                 WHEN state = 'accepted' THEN coalesce(
                     CASE WHEN json_valid(source) THEN
                         CASE WHEN source ->> '$.legacy.before' <> quote THEN quote
                              ELSE source ->> '$.words' END END,
                     (SELECT d.applied FROM mark_decisions AS d
                      WHERE d.mark = marks.id AND d.decision = 'accepted'
                      ORDER BY d.seq DESC LIMIT 1),
                     replacement) END
     FROM marks WHERE manuscript = ?1 ORDER BY paragraph, range_start, id";
const MARKS_OF: &str = "SELECT marks FROM version_chapters WHERE version = ?1 ORDER BY place";

const RESTORED_SINCE: &str = "SELECT r.text_version, m.mark, m.before
     FROM restores AS r JOIN restore_marks AS m ON m.restore = r.id
     WHERE r.manuscript = ?1 AND r.text_version > ?2 ORDER BY r.seq";
const MARKED_SINCE: &str = "SELECT e.text_version, s.mark, s.before
     FROM edits AS e JOIN edit_steps AS s ON s.edit = e.seq
     WHERE e.manuscript = ?1 AND e.text_version > ?2 AND s.kind = 'mark' ORDER BY e.seq, s.step";

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[NOW, MARKS_OF, RESTORED_SINCE, MARKED_SINCE];
