//! 删掉刚导入、导错了的一稿，回到导入以前。
//!
//! 只删最后一稿，而且收下以后还没有在上面做过事。删的行由库里的触发器留下删除记号，合并时不会从别的
//! 电脑再带回来。那份 Word 原件和它的登记都不删，想要还能再导。

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError, VersionRefused},
    ids::{ManuscriptId, MarkId, RoundId, VersionId},
    ops::versions::{ReadRoundRemoval, RemoveRound, RoundRemoval},
};
use ai7_store::{not_written, parse, queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};

use super::{
    LISTED, chapters_of,
    restore::{Change, Plan, What, basis, round, unchanged},
    settling::{self, Effect, Settled},
    whole,
};
use crate::{books::book_of, paragraphs};

struct Removal {
    plan: Plan,
    back_to: VersionId,
    versions: Vec<VersionId>,
    marks: u32,
}

fn refused(why: VersionRefused) -> ServiceError {
    ErrorKind::VersionRefused(why).into()
}

const ROUNDS: &str = "SELECT count(*), sum(id = ?2) FROM rounds WHERE manuscript = ?1";
/// 收到时的那一版，和它是从哪一版改来的。
const RECEIVED: &str = "SELECT v.id, v.previous, v.created_at, v.seq
     FROM rounds AS r JOIN versions AS v ON v.id = r.content WHERE r.id = ?1";
const BEFORE: &str = "SELECT id FROM versions
     WHERE manuscript = ?1 AND (created_at, seq) < (?2, ?3)
     ORDER BY created_at DESC, seq DESC LIMIT 1";
const EXISTS: &str = "SELECT id FROM versions WHERE id = ?1 AND manuscript = ?2";

/// 收下以后做过的事，各查一样：导出过、恢复过、定过发稿；这一稿名下有不是作者带来的标记，或者处置过、
/// 回复过；编辑自己加过标记，或者动过这一稿的标记（改写、转成建议、另指位置）；收下以后处置过、加过标记。收稿会清空操作日志，所以日志里有的都是之后做的；
/// 旧库带来的没有日志，只看得出时间。
const USED: [&str; 8] = [
    "SELECT 1 FROM exports WHERE manuscript = ?1 AND (round = ?2 OR version IN (
         SELECT value FROM json_each(?3)))",
    "SELECT 1 FROM restores WHERE manuscript = ?1 AND (target IN (SELECT value FROM json_each(?3))
         OR kept IN (SELECT value FROM json_each(?3)))",
    "SELECT 1 FROM final_versions WHERE version IN (SELECT value FROM json_each(?3))
         AND ?1 IS NOT NULL AND ?2 IS NOT NULL",
    "SELECT 1 FROM marks WHERE manuscript = ?1 AND round = ?2 AND origin IS NOT 'author'
         AND ?3 IS NOT NULL",
    "SELECT 1 FROM marks AS m WHERE manuscript = ?1 AND round = ?2 AND ?3 IS NOT NULL AND (
         EXISTS (SELECT 1 FROM mark_decisions WHERE mark = m.id)
         OR EXISTS (SELECT 1 FROM mark_replies WHERE mark = m.id))",
    "SELECT 1 FROM edits AS e JOIN edit_steps AS s ON s.edit = e.seq JOIN marks AS m ON m.id = s.mark
     WHERE e.manuscript = ?1 AND s.kind = 'mark' AND (s.before IS NULL OR m.round = ?2)
         AND ?3 IS NOT NULL",
    "SELECT 1 FROM mark_decisions AS d JOIN marks AS m ON m.id = d.mark
     WHERE m.manuscript = ?1 AND ?3 IS NOT NULL
         AND d.at > (SELECT received_at FROM rounds WHERE id = ?2)",
    "SELECT 1 FROM marks WHERE manuscript = ?1 AND origin = 'editor' AND ?3 IS NOT NULL
         AND created_at > (SELECT received_at FROM rounds WHERE id = ?2)",
];

fn plan(
    connection: &Connection,
    manuscript: ManuscriptId,
    wanted: RoundId,
) -> Result<Removal, ServiceError> {
    let id = manuscript.to_string();
    let (count, found): (i64, Option<i64>) = connection
        .prepare_cached(ROUNDS)
        .and_then(|mut query| {
            query.query_row([&id, &wanted.to_string()], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
        })
        .map_err(unreadable)?;
    if found != Some(1) {
        return Err(ErrorKind::NotFound(NotFound::Round).into());
    }
    if count == 1 {
        return Err(refused(VersionRefused::OnlyRound));
    }
    // 后面还收过稿的，后面的都从它改来。
    if round(connection, manuscript)? != Some(wanted) {
        return Err(refused(VersionRefused::RoundInUse));
    }
    let (received, previous, at, seq): (String, Option<String>, i64, i64) = connection
        .prepare_cached(RECEIVED)
        .and_then(|mut query| {
            query.query_row([wanted.to_string()], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
        })
        .map_err(unreadable)?;

    let versions = versions_of(connection, &id, wanted)?;
    // 写明从哪一版改来的，就回到那一版；没有写的，是收下以前最后留的一版。
    let look = |sql: &str, params: &[&dyn rusqlite::ToSql]| {
        connection
            .prepare_cached(sql)
            .and_then(|mut query| query.query_row(params, |row| row.get(0)).optional())
            .map_err(unreadable)
    };
    let mut back_to: Option<String> = match &previous {
        Some(previous) => look(EXISTS, params![previous, id])?,
        None => None,
    };
    if back_to.is_none() {
        back_to = look(BEFORE, params![id, at, seq])?;
    }
    let back_to: VersionId = match back_to {
        Some(back_to) => parse(&back_to)?,
        None => return Err(refused(VersionRefused::RoundInUse)),
    };

    let now = paragraphs::all(connection, manuscript)?;
    let mut used = now != whole(connection, parse(&received)?)? || versions.contains(&back_to);
    // 这一稿里留过的版本，字和收到时不一样的，是编辑写的。
    let chapters = chapters_of(connection, parse(&received)?)?;
    for version in &versions {
        used |= chapters_of(connection, *version)? != chapters;
    }
    let ids: Vec<String> = versions.iter().map(ToString::to_string).collect();
    let ids = serde_json::to_string(&ids).expect("编号都能写成 JSON");
    for sql in USED {
        used |= connection
            .prepare_cached(sql)
            .and_then(|mut query| query.exists([&id, &wanted.to_string(), &ids]))
            .map_err(unreadable)?;
    }
    if used {
        return Err(refused(VersionRefused::RoundInUse));
    }

    let then = whole(connection, back_to)?;
    let places = settling::places(connection, manuscript, &now, &then)?;
    // 先认出跟着稿次删的，再给剩下的定位置：要删的不占地方。
    let gone = with_round(connection, manuscript, wanted)?;
    let leaving = gone.iter().map(|one| one.mark).collect();
    let mut marks = settling::settle_all(connection, manuscript, &places, None, &leaving)?;
    let count = gone.len() as u32;
    marks.extend(gone);
    Ok(Removal {
        plan: Plan { now, then, marks },
        back_to,
        versions,
        marks: count,
    })
}

const MARKS_WITH: &str = "SELECT id FROM marks WHERE round = ?2 AND manuscript = ?1";

/// 作者在这一稿里带来的标记，跟着稿次一起删。
fn with_round(
    connection: &Connection,
    manuscript: ManuscriptId,
    round: RoundId,
) -> Result<Vec<Settled>, ServiceError> {
    let ids: std::collections::HashSet<MarkId> = {
        let mut query = connection.prepare_cached(MARKS_WITH).map_err(unreadable)?;
        let mut rows = query
            .query([manuscript.to_string(), round.to_string()])
            .map_err(unreadable)?;
        let mut ids = std::collections::HashSet::new();
        while let Some(row) = rows.next().map_err(unreadable)? {
            ids.insert(parse(&row.get::<_, String>(0).map_err(unreadable)?)?);
        }
        ids
    };
    let found = settling::marks(connection, manuscript, |mark, _| ids.contains(&mark))?;
    let gone = found.into_iter().map(|(mark, paragraph, now)| Settled {
        mark,
        paragraph,
        now,
        then: None,
        effect: Effect::Moved,
        wrote: None,
    });
    Ok(gone.collect())
}

/// 这一稿名下的版本，和列出来给编辑看的是同一批。
fn versions_of(
    connection: &Connection,
    manuscript: &str,
    round: RoundId,
) -> Result<Vec<VersionId>, ServiceError> {
    let mut query = connection.prepare_cached(LISTED).map_err(unreadable)?;
    let mut rows = query
        .query(params![
            manuscript,
            i64::MAX,
            i64::MAX,
            -1,
            round.to_string()
        ])
        .map_err(unreadable)?;
    let mut found = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        found.push(parse(&row.get::<_, String>(0).map_err(unreadable)?)?);
    }
    Ok(found)
}

/// 删掉这一稿会怎样。不能删的在这里就说。
pub fn round_removal(
    connection: &mut Connection,
    asked: &ReadRoundRemoval,
) -> Result<RoundRemoval, ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let removal = plan(&now, asked.manuscript, asked.round)?;
    Ok(RoundRemoval {
        back_to: removal.back_to,
        versions: removal.versions.len() as u32,
        marks: removal.marks,
        basis: basis(&now, asked.manuscript)?,
    })
}

/// 删掉这一稿，正文回到收下它以前。
pub fn remove_round(write: &mut Write<'_>, asked: &RemoveRound) -> Result<Change, ServiceError> {
    book_of(write, asked.manuscript)?;
    unchanged(write, asked.manuscript, &asked.basis)?;
    let removal = plan(write, asked.manuscript, asked.round)?;
    let what = What::RemoveRound {
        round: asked.round,
        versions: removal.versions,
    };
    removal.plan.carry_out(write, asked.manuscript, what)
}

/// 标记已经删了以后，删稿次和它的版本。操作日志说的是这一稿上的字，一起清掉。
pub(super) fn delete(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    round: RoundId,
    versions: &[VersionId],
) -> Result<(), ServiceError> {
    write
        .execute("DELETE FROM rounds WHERE id = ?1", [round.to_string()])
        .map_err(not_written)?;
    for version in versions {
        write
            .execute("DELETE FROM versions WHERE id = ?1", [version.to_string()])
            .map_err(not_written)?;
    }
    write
        .execute(
            "DELETE FROM edits WHERE manuscript = ?1",
            [manuscript.to_string()],
        )
        .map(drop)
        .map_err(not_written)
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[ROUNDS, RECEIVED, BEFORE, EXISTS, MARKS_WITH];
