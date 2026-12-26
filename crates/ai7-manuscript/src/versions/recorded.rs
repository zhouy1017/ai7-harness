//! 存版那一刻每条标记的样子，和版本记在一起（`version_chapters.marks`）。
//!
//! 按章记：标记所在的段属于哪一章就记在哪一章，停用的段、注文上的归最后一章。一章没有标记的是空的
//! 列表；没有记过的是 NULL：旧库带来的、合并时留下的、早先的程序存的。

use std::collections::HashMap;

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ParagraphId, VersionId},
    ops::marks::MarkState,
    position::Position,
};
use ai7_store::{not_written, parse, queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{Laid, chapters_of, laid_out, places::Spot, same_text, settling::Look};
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
    /// 接受着的建议，改上去的是哪几个字。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied: Option<String>,
}

impl MarkThen {
    /// 变成 `then` 的样子。`applied` 是那时记着的、改上去的字。
    pub(super) fn turn(
        &mut self,
        then: &Look<'_>,
        applied: Option<String>,
    ) -> Result<(), ServiceError> {
        let Spot {
            paragraph,
            start,
            end,
        } = then.spot()?;
        self.position = Position {
            paragraph,
            start,
            end,
        };
        self.placed = then.placed();
        self.state = named(then.text("state").unwrap_or_default())?;
        self.quote = then.quote().to_owned();
        self.conflict = match then.source().get("conflict") {
            Some(with) => with.as_str().map(parse).transpose()?,
            None => None,
        };
        self.applied = match self.state {
            MarkState::Accepted => applied.or(self.applied.take()),
            _ => None,
        };
        Ok(())
    }
}

fn yes() -> bool {
    true
}

fn is_yes(placed: &bool) -> bool {
    *placed
}

/// 全部标记现在的样子，照段和段里的先后。`text` 是现在的正文。
///
/// 读不懂的一条（更新的程序写的处置、坏了的号）跳过，不拦着存版；恢复时它当作没有记过，跟着字走。
pub(super) fn now(
    connection: &Connection,
    manuscript: ManuscriptId,
    text: &[Paragraph],
) -> Result<Vec<MarkThen>, ServiceError> {
    let mut query = connection.prepare_cached(NOW).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    let mut found = Vec::new();
    let mut accepted: HashMap<MarkId, Written> = HashMap::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
        let (mark, paragraph) = (parse(&text(0)?), parse(&text(1)?));
        let (Ok(mark), Ok(paragraph), Ok(state)) = (mark, paragraph, named(&text(5)?)) else {
            continue;
        };
        let one = MarkThen {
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
            applied: None,
        };
        if one.state == MarkState::Accepted
            && let Some(replacement) = maybe(8)?
        {
            let written = Written {
                replacement,
                before: maybe(9)?,
                tried: Vec::new(),
            };
            accepted.insert(one.mark, written);
        }
        found.push(one);
    }
    if accepted.is_empty() {
        return Ok(found);
    }
    let mut query = connection.prepare_cached(TRIED).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let mark: MarkId = parse(&row.get::<_, String>(0).map_err(unreadable)?)?;
        if let Some(written) = accepted.get_mut(&mark) {
            let applied = row.get::<_, Option<String>>(1).map_err(unreadable)?;
            let applied = applied.unwrap_or_else(|| written.replacement.clone());
            let seq = row.get(2).map_err(unreadable)?;
            written.tried.push((seq, applied));
        }
    }
    let mut last = None;
    for one in &mut found {
        if let Some(written) = accepted.remove(&one.mark) {
            let last = &mut last;
            one.applied = Some(written.words(connection, manuscript, one, text, last)?);
        }
    }
    Ok(found)
}

/// 一条接受着的建议，可能写进稿件的是哪几样字。
struct Written {
    replacement: String,
    /// 旧库把写进稿件的建议的原文改记成了改后的字，改前的在这里。
    before: Option<String>,
    /// 每一次接受的序号和用的字。
    tried: Vec<(i64, String)>,
}

impl Written {
    /// 稿面上是哪一样。多半只接受过一次；退回以后换一种改法又接受过、再撤销或者返回的，看这一次接受着
    /// 是从哪里来的。
    fn words(
        mut self,
        connection: &Connection,
        manuscript: ManuscriptId,
        one: &MarkThen,
        text: &[Paragraph],
        last: &mut Option<Option<LastRestore>>,
    ) -> Result<String, ServiceError> {
        if self.before.is_some_and(|before| before != one.quote) {
            return Ok(one.quote.clone());
        }
        self.tried.sort_by_key(|(seq, _)| -seq);
        let Some((newest, words)) = self.tried.first().cloned() else {
            return Ok(self.replacement);
        };
        if self.tried.iter().all(|(_, other)| *other == words) {
            return Ok(words);
        }
        let last = match last {
            Some(last) => last,
            None => last.insert(LastRestore::read(connection, manuscript)?),
        };
        // 最后一次恢复以后才接受的，就是那一次用的字。从恢复返回的，那次恢复以后接受的也算。
        let Some(last) = last.as_ref().filter(|last| newest <= last.decision) else {
            return Ok(words);
        };
        if let Some(returned) = last.returned
            && newest > returned
            && last.accepted_before(connection, one.mark)?
        {
            return Ok(words);
        }
        if let Some(applied) = last
            .marks
            .get(&one.mark)
            .and_then(|one| one.applied.clone())
        {
            return Ok(applied);
        }
        // 那一版没有记过，只能看稿面上有的是哪一样。
        let here = text.iter().find(|text| text.id == one.position.paragraph);
        let shown = |words: &&String| here.is_some_and(|here| here.text.contains(words.as_str()));
        let mut tried = self.tried.iter().map(|(_, words)| words);
        Ok(tried.find(shown).cloned().unwrap_or(words))
    }
}

/// 在这台电脑上做的最后一次恢复或返回。
struct LastRestore {
    id: String,
    /// 做完时最后一条处置的序号。
    decision: i64,
    /// 从一次恢复返回的，是那次恢复做完时的。
    returned: Option<i64>,
    /// 换成的那一版记着的标记。
    marks: HashMap<MarkId, MarkThen>,
}

impl LastRestore {
    fn read(
        connection: &Connection,
        manuscript: ManuscriptId,
    ) -> Result<Option<Self>, ServiceError> {
        let found = connection
            .prepare_cached(LAST_RESTORE)
            .and_then(|mut query| {
                query
                    .query_row([manuscript.to_string()], |row| {
                        let target: String = row.get(1)?;
                        Ok((row.get(0)?, target, row.get(2)?, row.get(3)?))
                    })
                    .optional()
            })
            .map_err(unreadable)?;
        let Some((id, target, decision, returned)) = found else {
            return Ok(None);
        };
        let marks = of(connection, parse(&target)?)?.unwrap_or_default();
        Ok(Some(Self {
            id,
            decision,
            returned,
            marks,
        }))
    }

    /// 返回以前这一条是不是接受着。返回没有动过它的，也是。
    fn accepted_before(&self, connection: &Connection, mark: MarkId) -> Result<bool, ServiceError> {
        let before: Option<Option<String>> = connection
            .prepare_cached(STATE_BEFORE)
            .and_then(|mut query| {
                query
                    .query_row([&self.id, &mark.to_string()], |row| row.get(0))
                    .optional()
            })
            .map_err(unreadable)?;
        Ok(before.is_none_or(|state| state.as_deref() == Some("accepted")))
    }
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
    let mut query = connection.prepare_cached(MARKS_OF).map_err(unreadable)?;
    let mut rows = query.query([version.to_string()]).map_err(unreadable)?;
    let mut found = HashMap::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let Some(marks) = row.get::<_, Option<String>>(0).map_err(unreadable)? else {
            return Ok(None);
        };
        let marks: Vec<MarkThen> = json(&marks)?;
        found.extend(marks.into_iter().map(|one| (one.mark, one)));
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

const NOW: &str = "SELECT id, paragraph, range_start, range_end, placed, state, quote, conflict,
            replacement, CASE WHEN state = 'accepted' AND json_valid(source)
                              THEN source ->> '$.legacy.before' END
     FROM marks WHERE manuscript = ?1 ORDER BY paragraph, range_start, id";
const TRIED: &str = "SELECT d.mark, d.applied, d.seq
     FROM marks AS m CROSS JOIN mark_decisions AS d ON d.mark = m.id
     WHERE m.manuscript = ?1 AND m.state = 'accepted' AND d.decision = 'accepted'";
const LAST_RESTORE: &str = "SELECT id, target, last_decision,
            (SELECT last_decision FROM restores WHERE id = r.returns)
     FROM restores AS r WHERE manuscript = ?1 AND text_version > 0 ORDER BY seq DESC LIMIT 1";
const STATE_BEFORE: &str = "SELECT before ->> '$.state' FROM restore_marks
     WHERE restore = ?1 AND mark = ?2";
const MARKS_OF: &str = "SELECT marks FROM version_chapters WHERE version = ?1 ORDER BY place";

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[NOW, TRIED, LAST_RESTORE, STATE_BEFORE, MARKS_OF];
