use ai7_manuscript::{
    books::book_of,
    edit::{Edited, MarkStep},
    record::{expect, json, name, position_problem, refused},
};
use ai7_protocol::{
    error::{EditInvalid, ErrorKind, MarkRefused, NotFound, PositionInvalid, ServiceError},
    ids::{BundleId, ManuscriptId, MarkId, ParagraphId, ReplyId},
    message::Area,
    position::Position,
};
use ai7_store::{not_written, parse, queue::Write};
use ai7_text::TextRange;
use rusqlite::{OptionalExtension, params};
use serde_json::Value;

use crate::{
    AddMarks, Anchor, ChangeMarks, Decision, Kind, MarkChange, NewMark, Reply, still_there,
    text_ids, word::source_after_rewrite,
};

pub fn add(write: &mut Write<'_>, add: &AddMarks) -> Result<(), ServiceError> {
    let book = book_of(write, add.manuscript)?;
    expect(write, Area::Text, add.text)?;
    if add.marks.is_empty() {
        return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
    }
    for mark in &add.marks {
        insert(write, add.manuscript, mark)?;
    }
    write.touch(book, Area::Marks)
}

fn insert(write: &Write<'_>, manuscript: ManuscriptId, mark: &NewMark) -> Result<(), ServiceError> {
    check_content(mark.kind, mark.replacement.as_ref())?;
    let (position, quote, placed) = match &mark.anchor {
        Anchor::At(position) => {
            let (range, quote) = pick(write, manuscript, position)?;
            (range, quote, true)
        }
        Anchor::Remembered { position, quote } => {
            if position.start > position.end {
                return Err(bad_range(ai7_text::PositionError::Reversed));
            }
            let there = text_of(write, manuscript, position.paragraph)?
                .is_some_and(|text| still_there(&text, position.start, position.end, quote));
            if there {
                let (range, quote) = pick(write, manuscript, position)?;
                (range, quote, true)
            } else {
                let range = TextRange::new(position.start, position.end);
                (range, quote.clone(), false)
            }
        }
    };
    let paragraph = match &mark.anchor {
        Anchor::At(position) | Anchor::Remembered { position, .. } => position.paragraph,
    };
    write
        .prepare_cached(
            "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, placed,
                                quote, replacement, body, finding, round, source, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                     coalesce(?14, unixepoch()))",
        )
        .and_then(|mut insert| {
            insert.execute(params![
                mark.id.to_string(),
                manuscript.to_string(),
                name(&mark.kind),
                paragraph.to_string(),
                position.start,
                position.end,
                placed,
                quote,
                mark.replacement,
                mark.body,
                mark.finding.map(|finding| finding.to_string()),
                mark.round.map(|round| round.to_string()),
                serde_json::to_string(&mark.source).expect("来源都能写成 JSON"),
                mark.created_at
            ])
        })
        .map(drop)
        .map_err(not_written)
}

pub fn change(write: &mut Write<'_>, change: &ChangeMarks) -> Result<(), ServiceError> {
    let book = book_of(write, change.manuscript)?;
    expect(write, Area::Marks, change.base)?;
    if change.changes.is_empty() {
        return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
    }
    let manuscript = change.manuscript.to_string();
    for one in &change.changes {
        match one {
            MarkChange::Rewrite {
                mark,
                kind,
                replacement,
                body,
            } => {
                check_content(*kind, replacement.as_ref())?;
                // 批注转回建议，它的字已经在稿面上的，就是接受着的：说成待处置，再接受就写了两遍。不在的，不能
                // 说接受过。
                let done = write.execute(
                    concat!(
                        "UPDATE marks SET kind = ?3, replacement = ?4, body = ?5,
                             state = CASE WHEN replacement IS NOT NULL OR ?4 IS NULL THEN state
                                          WHEN json_valid(source)
                                               AND json_type(source, '$.words') IS NOT NULL
                                              THEN 'accepted'
                                          WHEN state = 'accepted' THEN 'open'
                                          ELSE state END,
                             source = ",
                        source_after_rewrite!(),
                        " WHERE id = ?1 AND manuscript = ?2"
                    ),
                    params![mark.to_string(), manuscript, name(kind), replacement, body],
                );
                one_mark(done)?;
            }
            MarkChange::Place {
                mark,
                position,
                text,
            } => {
                expect(write, Area::Text, *text)?;
                let (range, quote) = pick(write, change.manuscript, position)?;
                let done = write.execute(
                    "UPDATE marks SET paragraph = ?3, range_start = ?4, range_end = ?5,
                            quote = ?6, placed = 1,
                            source = CASE WHEN NOT json_valid(source) THEN source
                                WHEN conflict IS NOT NULL OR json_type(source, '$.words') IS NOT NULL
                                    THEN json_remove(source, '$.conflict', '$.words')
                                ELSE source END
                     WHERE id = ?1 AND manuscript = ?2",
                    params![
                        mark.to_string(),
                        manuscript,
                        position.paragraph.to_string(),
                        range.start,
                        range.end,
                        quote
                    ],
                );
                one_mark(done)?;
            }
            MarkChange::Decide(decision) => decide(write, &manuscript, decision)?,
            MarkChange::Reply(reply) => answer(write, &manuscript, reply)?,
            MarkChange::Remove(mark) => {
                let done = write.execute(
                    "DELETE FROM marks WHERE id = ?1 AND manuscript = ?2",
                    [&mark.to_string(), &manuscript],
                );
                one_mark(done)?;
            }
        }
    }
    write.touch(book, Area::Marks)
}

/// 接受修改建议的，写进稿件的是哪几个字记在标记的 `source.words` 里，别的处置把它去掉。撤销、恢复、合并备份
/// 带着标记走，字也就跟着走，不用事后对着稿面去猜。
///
/// 批注上也可能记着：建议恢复旧版时退回来、转成了批注，再回到接受以后，字又在稿面上了。这时怎么处置都没有动
/// 稿面，记着的留着，见 [`change`] 里的改写。
fn decide(write: &Write<'_>, manuscript: &str, decision: &Decision) -> Result<(), ServiceError> {
    let state = name(&decision.state);
    let mark = decision.mark.to_string();
    let done = write.execute(
        "UPDATE marks SET state = ?3,
                source = CASE WHEN NOT json_valid(source) THEN source
                    WHEN ?3 = 'accepted' AND replacement IS NOT NULL
                        THEN json_set(json_remove(source, '$.unreviewed'),
                                      '$.words', coalesce(?4, replacement))
                    WHEN replacement IS NOT NULL AND json_type(source, '$.words') IS NOT NULL
                        THEN json_remove(source, '$.unreviewed', '$.words')
                    WHEN unreviewed THEN json_remove(source, '$.unreviewed')
                    ELSE source END
         WHERE id = ?1 AND manuscript = ?2",
        params![mark, manuscript, state, decision.applied],
    );
    one_mark(done)?;
    write
        .execute(
            "INSERT INTO mark_decisions (id, mark, decision, reason, applied, at)
             VALUES (?1, ?2, ?3, ?4, ?5, coalesce(?6, unixepoch()))",
            params![
                decision.id.to_string(),
                mark,
                state,
                decision.reason,
                decision.applied,
                decision.at
            ],
        )
        .map(drop)
        .map_err(not_written)
}

fn answer(write: &Write<'_>, manuscript: &str, reply: &Reply) -> Result<(), ServiceError> {
    reply
        .id
        .parse::<ReplyId>()
        .map_err(|_| refused("a reply needs its own kind of id"))?;
    let done = write.execute(
        "INSERT INTO mark_replies (id, mark, author, body, at)
         SELECT ?1, id, ?4, ?5, coalesce(?6, unixepoch()) FROM marks
         WHERE id = ?2 AND manuscript = ?3",
        params![
            reply.id,
            reply.mark.to_string(),
            manuscript,
            reply.author,
            reply.body,
            reply.at
        ],
    );
    one_mark(done)
}

/// 把几条标记连成一组。`place` 是跨段批注的第几部分，几处要一起改的建议没有先后，给空的。
///
/// 旧库带来的组也是这样认的，见 `marks` 表的 `bundle` 列。加标记以后在同一次写入里叫。
pub fn bundle(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    bundle: BundleId,
    marks: &[(MarkId, Option<u32>)],
) -> Result<(), ServiceError> {
    let book = book_of(write, manuscript)?;
    for (mark, place) in marks {
        let done = write.execute(
            "UPDATE marks SET source = json_set(source, '$.bundle',
                                                json_object('id', ?3, 'place', ?4))
             WHERE id = ?1 AND manuscript = ?2",
            params![
                mark.to_string(),
                manuscript.to_string(),
                bundle.to_string(),
                place
            ],
        );
        one_mark(done)?;
    }
    write.touch(book, Area::Marks)
}

/// 稿件改完以后，标记跟着走：没碰到的推到新位置，原文被碰到、对不上的记成待重定位，都不丢。
///
/// 和改稿放在同一次写入里。返回动了哪几条、前后各是什么样子，交给 `ai7_manuscript::edit::log`。
pub fn follow(write: &mut Write<'_>, edited: &Edited) -> Result<Vec<MarkStep>, ServiceError> {
    let book = book_of(write, edited.manuscript)?;
    let placed: Vec<(MarkId, Position, String)> = {
        let mut query = write.prepare_cached(PLACED).map_err(not_written)?;
        let mut rows = query
            .query([
                text_ids(&edited.paragraphs()),
                edited.manuscript.to_string(),
            ])
            .map_err(not_written)?;
        let mut placed = Vec::new();
        while let Some(row) = rows.next().map_err(not_written)? {
            let text = |at: usize| row.get::<_, String>(at).map_err(not_written);
            let position = Position {
                paragraph: parse(&text(5)?)?,
                start: row.get(1).map_err(not_written)?,
                end: row.get(2).map_err(not_written)?,
            };
            placed.push((parse(&text(0)?)?, position, text(3)?));
        }
        placed
    };
    let mut steps = Vec::new();
    for (mark, old, quote) in placed {
        let new = edited.follow(old);
        let new = match new {
            Some(new) => text_of(write, edited.manuscript, new.paragraph)?
                .filter(|text| still_there(text, new.start, new.end, &quote))
                .map(|_| new),
            None => None,
        };
        if new == Some(old) {
            continue;
        }
        let before = snapshot(write, mark)?;
        // 待重定位的留着最后一次认得的位置。
        let at = new.unwrap_or(old);
        write
            .prepare_cached(
                "UPDATE marks SET paragraph = ?2, range_start = ?3, range_end = ?4, placed = ?5
                 WHERE id = ?1",
            )
            .and_then(|mut update| {
                update.execute(params![
                    mark.to_string(),
                    at.paragraph.to_string(),
                    at.start,
                    at.end,
                    new.is_some()
                ])
            })
            .map_err(not_written)?;
        steps.push(MarkStep {
            mark,
            paragraph: old.paragraph,
            before,
            after: snapshot(write, mark)?,
        });
    }
    if !steps.is_empty() {
        write.touch(book, Area::Marks)?;
    }
    Ok(steps)
}

/// 接受一条修改建议、改完稿以后：[`follow`] 交出的这几条里，还没处置、原文因此没有了的修改建议，
/// 记成和它冲突，不算待重定位（FR-MS-025）。`with` 是接受的那一条。
///
/// 在同一次写入里，紧跟着 `follow` 叫，把返回的交给 `ai7_manuscript::edit::log`，撤销就一起退回去。
/// 批注不会和建议冲突，原文没有了仍是待重定位；早先就对不上的，不怪这一条。来源坏了的记不下，跳过它。
pub fn clash(
    write: &mut Write<'_>,
    with: MarkId,
    mut steps: Vec<MarkStep>,
) -> Result<Vec<MarkStep>, ServiceError> {
    for step in steps.iter_mut().filter(|step| step.mark != with) {
        let changed = write
            .execute(
                "UPDATE marks SET source = json_set(source, '$.conflict', ?2)
                 WHERE id = ?1 AND kind = 'suggestion' AND state = 'open' AND placed = 0
                     AND json_valid(source)",
                [step.mark.to_string(), with.to_string()],
            )
            .map_err(not_written)?;
        if changed > 0 {
            step.after = snapshot(write, step.mark)?;
        }
    }
    Ok(steps)
}

const SNAPSHOT: &str = "SELECT json_object(
         'kind', kind, 'paragraph', paragraph, 'range_start', range_start, 'range_end', range_end,
         'placed', placed, 'quote', quote, 'replacement', replacement, 'body', body,
         'state', state, 'finding', finding, 'round', round, 'source', source,
         'created_at', created_at, 'format', format)
     FROM marks WHERE id = ?1";

/// 一条标记现在的样子，记进操作日志和恢复的账里，[`put_back`] 认得。没有这条就是空的。
pub fn snapshot(write: &Write<'_>, mark: MarkId) -> Result<Option<Value>, ServiceError> {
    let found: Option<String> = write
        .prepare_cached(SNAPSHOT)
        .and_then(|mut query| {
            query
                .query_row([mark.to_string()], |row| row.get(0))
                .optional()
        })
        .map_err(not_written)?;
    found.as_deref().map(json).transpose()
}

/// 倒着退回去：每条标记回到 `before` 的样子，当时没有的就删掉。决定和回复的记录不动，它们只加不改。
///
/// 要写回的样子指着的稿次可能已经不在了（合并带走了它），那时当作没有稿次。`marks` 别的引用里只有
/// 稿件有外键，稿件没了时这本账也没了；段号、发现号、冲突的那一条都不设外键，指空了照样写得进。
///
/// 返回这一次动了什么，再撤销一次就是重做。
pub fn put_back(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    steps: &[MarkStep],
) -> Result<Vec<MarkStep>, ServiceError> {
    let book = book_of(write, manuscript)?;
    let mut done = Vec::with_capacity(steps.len());
    for step in steps.iter().rev() {
        let now = snapshot(write, step.mark)?;
        let mark = step.mark.to_string();
        // 记账用的也是这一份：重做时拿它和那时的样子比。
        let mut back = step.before.clone();
        if let Some(back) = &mut back {
            drop_missing_round(write, back)?;
        }
        match &back {
            Some(before) => write.execute(
                "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, placed,
                                    quote, replacement, body, state, finding, round, source,
                                    created_at, format)
                 VALUES (?1, ?2, ?3 ->> 'kind', ?3 ->> 'paragraph', ?3 ->> 'range_start',
                         ?3 ->> 'range_end', ?3 ->> 'placed', ?3 ->> 'quote',
                         ?3 ->> 'replacement', ?3 ->> 'body', ?3 ->> 'state', ?3 ->> 'finding',
                         ?3 ->> 'round', ?3 ->> 'source', ?3 ->> 'created_at', ?3 ->> 'format')
                 ON CONFLICT (id) DO UPDATE SET
                     kind = excluded.kind, paragraph = excluded.paragraph,
                     range_start = excluded.range_start, range_end = excluded.range_end,
                     placed = excluded.placed, quote = excluded.quote,
                     replacement = excluded.replacement, body = excluded.body,
                     state = excluded.state, finding = excluded.finding, round = excluded.round,
                     source = excluded.source",
                params![mark, manuscript.to_string(), before.to_string()],
            ),
            None => write.execute("DELETE FROM marks WHERE id = ?1", [&mark]),
        }
        .map_err(not_written)?;
        done.push(MarkStep {
            mark: step.mark,
            paragraph: step.paragraph,
            before: now,
            after: back,
        });
    }
    if !done.is_empty() {
        write.touch(book, Area::Marks)?;
    }
    Ok(done)
}

const ROUND: &str = "SELECT 1 FROM rounds WHERE id = ?1";

fn drop_missing_round(write: &Write<'_>, mark: &mut Value) -> Result<(), ServiceError> {
    let Some(round) = mark.get("round").and_then(Value::as_str) else {
        return Ok(());
    };
    let there = write
        .prepare_cached(ROUND)
        .and_then(|mut query| query.exists([round]))
        .map_err(not_written)?;
    if !there {
        mark["round"] = Value::Null;
    }
    Ok(())
}

/// 改完这几段以后，把原文对不上的标记记成待重定位，“全部待重定位”的清单和计数才数得到它们。
/// 和改稿放在同一次写入里。返回这次记了几条。
///
/// 给说不清每个字去了哪里的改法用，如恢复旧版；一步一步改的用 [`follow`]。只记对不上的，不挪位置；对得上的、早就待重定位的都不动。
pub fn recheck(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    paragraphs: &[ParagraphId],
) -> Result<usize, ServiceError> {
    let book = book_of(write, manuscript)?;
    let lost: Vec<String> = {
        let mut query = write.prepare_cached(PLACED).map_err(not_written)?;
        let mut rows = query
            .query([text_ids(paragraphs), manuscript.to_string()])
            .map_err(not_written)?;
        let mut lost = Vec::new();
        while let Some(row) = rows.next().map_err(not_written)? {
            let there = crate::read::there(row, 1, 2, 3, 4).map_err(not_written)?;
            if !there {
                lost.push(row.get(0).map_err(not_written)?);
            }
        }
        lost
    };
    for mark in &lost {
        write
            .execute("UPDATE marks SET placed = 0 WHERE id = ?1", [mark])
            .map_err(not_written)?;
    }
    if !lost.is_empty() {
        write.touch(book, Area::Marks)?;
    }
    Ok(lost.len())
}

// 稿件那一列前面的加号不让它挑稿件打头的索引：那样改一个字，要把整本书的标记都走一遍。
const PLACED: &str = "SELECT m.id, m.range_start, m.range_end, m.quote, p.text, m.paragraph
     FROM json_each(?1) AS wanted CROSS JOIN marks AS m ON m.paragraph = wanted.value
     LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE +m.manuscript = ?2 AND m.placed = 1";

fn check_content(kind: Kind, replacement: Option<&String>) -> Result<(), ServiceError> {
    if (kind == Kind::Suggestion) == replacement.is_some() {
        Ok(())
    } else {
        Err(ErrorKind::MarkRefused(MarkRefused::NotASuggestion).into())
    }
}

/// 改到的正好是一条标记。
fn one_mark(done: rusqlite::Result<usize>) -> Result<(), ServiceError> {
    match done.map_err(not_written)? {
        1 => Ok(()),
        _ => Err(ErrorKind::NotFound(NotFound::Mark).into()),
    }
}

/// 现在这个位置上的文字，位置扩到完整的字。
fn pick(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    position: &Position,
) -> Result<(TextRange, String), ServiceError> {
    let text = text_of(write, manuscript, position.paragraph)?
        .ok_or(ErrorKind::PositionInvalid(PositionInvalid::NoSuchParagraph))?;
    let range = TextRange::new(position.start, position.end)
        .expand(&text)
        .map_err(bad_range)?;
    let quote = range.slice(&text).map_err(bad_range)?.to_owned();
    Ok((range, quote))
}

fn bad_range(error: ai7_text::PositionError) -> ServiceError {
    let problem = position_problem(error);
    ErrorKind::PositionInvalid(PositionInvalid::BadRange { problem }).into()
}

const TEXT_OF: &str = "SELECT text FROM paragraphs WHERE id = ?1 AND manuscript = ?2";

fn text_of(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
) -> Result<Option<String>, ServiceError> {
    write
        .prepare_cached(TEXT_OF)
        .and_then(|mut query| {
            query
                .query_row([paragraph.to_string(), manuscript.to_string()], |row| {
                    row.get(0)
                })
                .optional()
        })
        .map_err(not_written)
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[PLACED, TEXT_OF, SNAPSHOT, ROUND];
