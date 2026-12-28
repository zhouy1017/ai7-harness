//! 存版那一刻每条标记的样子，和版本记在一起（`version_chapters.marks`）。
//!
//! 按章记：标记所在的段属于哪一章就记在哪一章，停用的段、注文上的归最后一章。一章没有标记的是空的
//! 列表；没有记过的是 NULL：旧库带来的、合并时留下的、早先的程序存的。

use std::{
    cell::{LazyCell, OnceCell},
    collections::HashMap,
};

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ParagraphId, VersionId},
    ops::marks::MarkState,
    position::Position,
};
use ai7_store::{not_written, parse, queue::Write, unreadable};
use ai7_text::TextRange;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{
    Laid, chapters_of, laid_out, places::Spot, restore::known_from, same_text, settling::Look,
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
    /// 接受着的建议，改上去的是哪几个字。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied: Option<String>,
}

impl MarkThen {
    /// 变成 `then` 的样子。改上去的是哪几个字不在里面，叫的人自己定。
    pub(super) fn turn(&mut self, then: &Look<'_>) -> Result<(), ServiceError> {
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
    let last = LastRestore::read(connection, manuscript)?;
    // 要对稿面的才用得到，不为它每次都排一遍。
    let paragraphs = LazyCell::new(|| -> HashMap<_, _> {
        let all = text.iter().map(|one| (one.id, one));
        all.collect()
    });
    let here = |paragraph: ParagraphId| paragraphs.get(&paragraph).copied();
    for one in &mut found {
        if let Some(written) = accepted.remove(&one.mark) {
            let words = written.words(connection, manuscript, one, last.as_ref(), &here)?;
            one.applied = Some(words);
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
    /// 稿面上是哪一样。
    ///
    /// 处置记录只说得出在这里接受时用的字。从恢复来的接受，这里可能一次也没有记过，建议的改法后来也可能改写
    /// 了。所以先看它是最后一次恢复以后才接受的，还是跟着那次恢复来的：跟着来的，照那时记着的。
    ///
    /// 那一版没有记过的说不准；合并过备份的也说不准，这条标记可能是另一台电脑的。这时再对一对稿面，`here`
    /// 给出现在的一段。
    fn words<'a>(
        mut self,
        connection: &Connection,
        manuscript: ManuscriptId,
        one: &MarkThen,
        last: Option<&LastRestore>,
        here: &dyn Fn(ParagraphId) -> Option<&'a Paragraph>,
    ) -> Result<String, ServiceError> {
        if self.before.is_some_and(|before| before != one.quote) {
            return Ok(one.quote.clone());
        }
        self.tried.sort_by_key(|(seq, _)| -seq);
        let newest = self.tried.first().map(|(seq, _)| *seq);
        // 最可能的排在头一个。
        let mut all: Vec<&str> = self.tried.iter().map(|(_, words)| &words[..]).collect();
        // 跟着恢复来的，换成的那一版记没记过。
        let mut recorded = None;
        if let Some(last) = last {
            let sides = last.applied(connection)?;
            let kept = sides.iter().flatten();
            // 换成的那一版里还没有它的，一直接受着，和恢复以前一样。
            let kept = kept.filter_map(|side| side.get(&one.mark).map(String::as_str));
            if last.accepted_since(connection, one.mark, newest)? {
                all.extend(kept);
            } else {
                all.splice(0..0, kept);
                recorded = Some(sides[0].is_some());
            }
        }
        let Some(first) = all.first().copied() else {
            return Ok(self.replacement);
        };
        if all.iter().all(|other| *other == first) {
            return Ok(first.to_owned());
        }
        // 恢复以后没有合并过备份，那以后的接受就都是在这里做的，不用一条一条查。
        let unbroken = match last {
            Some(last) => last.unbroken(connection, manuscript)?,
            None => false,
        };
        let sure = match recorded {
            Some(recorded) => recorded && unbroken,
            None if unbroken => true,
            None => connection
                .prepare_cached(ACCEPTED_HERE)
                .and_then(|mut query| query.exists([one.mark.to_string()]))
                .map_err(unreadable)?,
        };
        let shown = match here(one.position.paragraph) {
            Some(here) if !sure => shown(one, &here.text, &all),
            _ => None,
        };
        Ok(shown.unwrap_or(first).to_owned())
    }
}

/// 这几样字里，这一段有的是哪一样，前面的优先。说不出的是空的。
///
/// 照删的没有字，对稿面既认不出也排除不了。最可能的就是它的，不因为这一段碰巧有别的几个字就改认：认错了，
/// 以后换回原文时会删掉编辑自己写的字。
fn shown<'a>(one: &MarkThen, text: &str, all: &[&'a str]) -> Option<&'a str> {
    if all.first()?.is_empty() {
        return None;
    }
    let all = || all.iter().copied().filter(|words| !words.is_empty());
    // 只加字的，位置正停在加上的字后头。
    let front = TextRange::new(0, one.position.start).slice(text);
    let front = front.ok().filter(|_| one.placed && one.quote.is_empty());
    let ends = |words: &&str| front.is_some_and(|front| front.ends_with(words));
    let mut found: Vec<_> = all().filter(ends).collect();
    if found.is_empty() {
        found = all().filter(|words| text.contains(words)).collect();
    }
    let first = *found.first()?;
    // “到了”在，“了”也就在，不能因此认成“了”。
    found.retain(|words| words.contains(first));
    found.into_iter().rev().max_by_key(|words| words.len())
}

/// 最后一次恢复或返回，合并带来的也算：那台的稿面要是用上了，标记就是从那里来的。
struct LastRestore {
    id: String,
    /// 换成的那一版，和做以前留的那一版。
    sides: [VersionId; 2],
    /// 做完时正文是第几版。别的电脑带来的是 0。
    text_version: i64,
    /// 做完时最后一条处置的序号。
    decision: i64,
    /// 从一次恢复返回的，是那次恢复做完时的。
    returned: Option<i64>,
    /// 那两版记着的改上去的字。用到才读。
    applied: OnceCell<[Option<Applied>; 2]>,
    unbroken: OnceCell<bool>,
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
                        let sides: [String; 2] = [row.get(1)?, row.get(2)?];
                        Ok((row.get(0)?, sides, row.get(3)?, row.get(4)?, row.get(5)?))
                    })
                    .optional()
            })
            .map_err(unreadable)?;
        let Some((id, [target, kept], text_version, decision, returned)) = found else {
            return Ok(None);
        };
        Ok(Some(Self {
            id,
            sides: [parse(&target)?, parse(&kept)?],
            text_version,
            decision,
            returned,
            applied: OnceCell::new(),
            unbroken: OnceCell::new(),
        }))
    }

    /// 这一条是不是做完以后才接受的。从恢复返回的，那次恢复以后接受、返回时仍接受着的也算：返回照后来的
    /// 处置。`newest` 是最后一次接受的序号。
    fn accepted_since(
        &self,
        connection: &Connection,
        mark: MarkId,
        newest: Option<i64>,
    ) -> Result<bool, ServiceError> {
        let Some(newest) = newest else {
            return Ok(false);
        };
        if newest > self.decision {
            return Ok(true);
        }
        if self.returned.is_none_or(|returned| newest <= returned) {
            return Ok(false);
        }
        let before: Option<Option<String>> = connection
            .prepare_cached(STATE_BEFORE)
            .and_then(|mut query| {
                query
                    .query_row([&self.id, &mark.to_string()], |row| row.get(0))
                    .optional()
            })
            .map_err(unreadable)?;
        // 返回没有动过它的，也是。
        Ok(before.is_none_or(|state| state.as_deref() == Some("accepted")))
    }

    /// 换成的那一版、做以前留的那一版记着的改上去的字。没有记过的是空的。
    fn applied(&self, connection: &Connection) -> Result<&[Option<Applied>; 2], ServiceError> {
        if let Some(applied) = self.applied.get() {
            return Ok(applied);
        }
        let [target, kept] = self.sides;
        let found = [applied(connection, target)?, applied(connection, kept)?];
        Ok(self.applied.get_or_init(|| found))
    }

    /// 是在这里做的，做完以后稿面一直是一步一步改过来的，没有合并过备份。
    fn unbroken(
        &self,
        connection: &Connection,
        manuscript: ManuscriptId,
    ) -> Result<bool, ServiceError> {
        if let Some(unbroken) = self.unbroken.get() {
            return Ok(*unbroken);
        }
        let made = self.text_version;
        let found = made > 0 && known_from(connection, manuscript, made)? <= made;
        Ok(*self.unbroken.get_or_init(|| found))
    }
}

/// 接受着的建议，改上去的各是哪几个字。
pub(super) type Applied = HashMap<MarkId, String>;

/// 这一版记着的改上去的字。没有记过的是空的。
pub(super) fn applied(
    connection: &Connection,
    version: VersionId,
) -> Result<Option<Applied>, ServiceError> {
    /// 只要这两样，别的不读：每存一版都可能要读。
    #[derive(Deserialize)]
    struct Words {
        mark: MarkId,
        applied: Option<String>,
    }
    let all = read::<Words>(connection, version)?;
    let words = |one: Words| Some((one.mark, one.applied?));
    Ok(all.map(|all| all.into_iter().filter_map(words).collect()))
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
    let all = read::<MarkThen>(connection, version)?;
    Ok(all.map(|all| all.into_iter().map(|one| (one.mark, one)).collect()))
}

/// 每一章记着的，接成一串。有一章没有记过的，整版都算没有记过。
fn read<T: DeserializeOwned>(
    connection: &Connection,
    version: VersionId,
) -> Result<Option<Vec<T>>, ServiceError> {
    let mut query = connection.prepare_cached(MARKS_OF).map_err(unreadable)?;
    let mut rows = query.query([version.to_string()]).map_err(unreadable)?;
    let mut found = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let Some(marks) = row.get::<_, Option<String>>(0).map_err(unreadable)? else {
            return Ok(None);
        };
        found.extend(json::<Vec<T>>(&marks)?);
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
const LAST_RESTORE: &str = "SELECT id, target, kept, text_version, last_decision,
            (SELECT last_decision FROM restores WHERE id = r.returns)
     FROM restores AS r WHERE manuscript = ?1 ORDER BY seq DESC LIMIT 1";
// 操作日志里有没有接受它的那一步。合并过备份的，日志清空了。
const ACCEPTED_HERE: &str = "SELECT 1 FROM edit_steps
     WHERE mark = ?1 AND after ->> '$.state' = 'accepted' AND before ->> '$.state' <> 'accepted'";
const STATE_BEFORE: &str = "SELECT before ->> '$.state' FROM restore_marks
     WHERE restore = ?1 AND mark = ?2";
const MARKS_OF: &str = "SELECT marks FROM version_chapters WHERE version = ?1 ORDER BY place";

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[
    NOW,
    TRIED,
    LAST_RESTORE,
    STATE_BEFORE,
    ACCEPTED_HERE,
    MARKS_OF,
];
