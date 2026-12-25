use ai7_manuscript::{
    books::book_of,
    record::{expect, name, position_problem, refused},
};
use ai7_protocol::{
    error::{EditInvalid, ErrorKind, PositionInvalid, ServiceError},
    ids::{ManuscriptId, ParagraphId},
    message::Area,
    position::Position,
};
use ai7_store::{not_written, queue::Write};
use ai7_text::TextRange;
use rusqlite::{OptionalExtension, params};

use crate::{
    AddMarks, Anchor, ChangeMarks, Decision, Kind, MarkChange, NewMark, Reply, still_there,
    text_ids,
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
                let done = write.execute(
                    "UPDATE marks SET kind = ?3, replacement = ?4, body = ?5
                     WHERE id = ?1 AND manuscript = ?2",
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
                            quote = ?6, placed = 1 WHERE id = ?1 AND manuscript = ?2",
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

fn decide(write: &Write<'_>, manuscript: &str, decision: &Decision) -> Result<(), ServiceError> {
    let state = name(&decision.state);
    let mark = decision.mark.to_string();
    let done = write.execute(
        concat!(
            "UPDATE marks SET state = ?3,
                    source = CASE WHEN ",
            crate::read::unreviewed!(""),
            " THEN json_remove(source, '$.unreviewed') ELSE source END
             WHERE id = ?1 AND manuscript = ?2"
        ),
        params![mark, manuscript, state],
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

/// 改完这几段以后，把原文对不上的标记记成待重定位，“全部待重定位”的清单和计数才数得到它们。
/// 和改稿放在同一次写入里。返回这次记了几条。
///
/// 只记对不上的，不挪位置；对得上的、早就待重定位的都不动。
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

const PLACED: &str = "SELECT m.id, m.range_start, m.range_end, m.quote, p.text
     FROM json_each(?1) AS wanted CROSS JOIN marks AS m ON m.paragraph = wanted.value
     LEFT JOIN paragraphs AS p ON p.id = m.paragraph
     WHERE m.manuscript = ?2 AND m.placed = 1";

fn check_content(kind: Kind, replacement: Option<&String>) -> Result<(), ServiceError> {
    if (kind == Kind::Suggestion) == replacement.is_some() {
        Ok(())
    } else {
        Err(refused("only a suggestion has a replacement"))
    }
}

/// 改到的正好是一条标记。
fn one_mark(done: rusqlite::Result<usize>) -> Result<(), ServiceError> {
    match done.map_err(not_written)? {
        1 => Ok(()),
        _ => Err(refused("no such mark")),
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
pub(crate) const QUERIES: &[&str] = &[PLACED, TEXT_OF];
