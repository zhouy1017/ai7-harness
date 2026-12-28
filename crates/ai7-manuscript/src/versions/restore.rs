//! 恢复到旧版，和恢复、返回、删稿次共用的一套写法。
//!
//! 三样都是先只读地算出一份计划：正文换成什么、每条标记变成什么。预览给的数和真做的，出自同一份计划。
//! 真做时先核对预览时看到的各样东西一样没变，再在一次写入里依次做完。标记归标记包写，这里不依赖它，
//! 所以由服务接着做，次序不能换：
//!
//! ```text
//! let change = versions::restore(write, &asked)?; // 或者 return_back、remove_round
//! let marks = ai7_marks::put_back(write, change.manuscript(), change.marks())?;
//! ai7_marks::recheck(write, change.manuscript(), change.paragraphs())?;
//! versions::finish(write, change, &marks, ai7_marks::snapshot)?;
//! ```
//!
//! `finish` 记的账里有做完以后两个分区的版本，撤销历史靠它拦住恢复以前的步骤，所以它一定在最后，
//! 后面不能再动这本书。漏了它，恢复就返回不了，旧的步骤也会撤到新稿面上。

use ai7_protocol::{
    error::{EditInvalid, EditStale, ErrorKind, NotFound, ServiceError},
    ids::{ManuscriptId, MarkId, ParagraphId, RestoreId, RoundId, VersionId},
    message::{Area, DataVersion},
    ops::{
        marks::MarkState,
        versions::{
            ReadRestorePreview, ReadRestores, RestoreBasis, RestorePreview, RestoreVersion,
            Restored,
        },
    },
};
use ai7_store::{
    not_written, parse,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value};

use super::{
    MarkThen, VersionInfo, VersionKind, laid_out, order,
    places::When,
    recorded,
    rewrite::rewrite,
    settling::{self, Effect, Look, Settled, Target},
    store, twin, whole,
    written::{self, Where},
};
use crate::{
    books::book_of,
    edit::MarkStep,
    paragraphs::{self, Paragraph},
    record::{expect, refused},
};

/// 正文已经换好，标记和账还没有写。接着做的见模块文档。
#[derive(Debug)]
#[must_use = "标记和账还没有写"]
pub struct Change {
    manuscript: ManuscriptId,
    marks: Vec<MarkStep>,
    effects: Vec<(MarkId, Effect, Option<Where>)>,
    paragraphs: Vec<ParagraphId>,
    what: What,
}

#[derive(Debug)]
pub(super) enum What {
    Restore {
        id: RestoreId,
        target: VersionId,
        kept: VersionId,
        /// 返回的，是从哪一次恢复。
        returns: Option<RestoreId>,
    },
    RemoveRound {
        round: RoundId,
        versions: Vec<VersionId>,
    },
}

impl Change {
    pub fn manuscript(&self) -> ManuscriptId {
        self.manuscript
    }

    /// 交给 `ai7_marks::put_back`。
    pub fn marks(&self) -> &[MarkStep] {
        &self.marks
    }

    /// 动过的段，交给 `ai7_marks::recheck`。
    pub fn paragraphs(&self) -> &[ParagraphId] {
        &self.paragraphs
    }
}

/// 从现在的稿件换成什么样子。只读地算出来，还没有写。
pub(super) struct Plan {
    pub now: Vec<Paragraph>,
    pub then: Vec<Paragraph>,
    pub marks: Vec<Settled>,
}

impl Plan {
    /// 会变的段数：加的、去掉的、改过的、挪过的。
    pub(super) fn paragraphs(&self) -> u32 {
        differences(&self.now, &self.then)
    }

    pub(super) fn count(&self, effect: Effect) -> u32 {
        self.marks.iter().filter(|one| one.effect == effect).count() as u32
    }

    /// 换掉正文，标记留给标记包。
    pub(super) fn carry_out(
        self,
        write: &mut Write<'_>,
        manuscript: ManuscriptId,
        what: What,
    ) -> Result<Change, ServiceError> {
        let mut paragraphs = Vec::new();
        if self.now != self.then {
            paragraphs = rewrite(write, manuscript, &self.now, &self.then)?;
            let book = book_of(write, manuscript)?;
            write.touch(book, Area::Text)?;
        }
        let effects = self.marks.iter();
        let effects = effects.map(|one| (one.mark, one.effect, one.wrote.clone()));
        Ok(Change {
            manuscript,
            effects: effects.collect(),
            marks: self.marks.into_iter().map(Settled::step).collect(),
            paragraphs,
            what,
        })
    }
}

fn differences(old: &[Paragraph], new: &[Paragraph]) -> u32 {
    let ids = |all: &[Paragraph]| all.iter().map(|one| one.id).collect::<Vec<_>>();
    let moved = order::moved(&ids(old), &ids(new));
    let before: std::collections::HashMap<_, _> = old.iter().map(|one| (one.id, one)).collect();
    let (mut both, mut changed) = (0, 0);
    for one in new {
        if let Some(before) = before.get(&one.id) {
            both += 1;
            changed += usize::from(*before != one || moved.contains(&one.id));
        }
    }
    (changed + old.len() - both + new.len() - both) as u32
}

const LAST_ROUND: &str = "SELECT id FROM rounds WHERE manuscript = ?1 ORDER BY number DESC LIMIT 1";
const LAST_DECISION: &str = "SELECT coalesce(max(seq), 0) FROM mark_decisions";

/// 现在是哪一稿。还没有收过稿的是空的。
pub(super) fn round(
    connection: &Connection,
    manuscript: ManuscriptId,
) -> Result<Option<RoundId>, ServiceError> {
    let found: Option<String> = connection
        .prepare_cached(LAST_ROUND)
        .and_then(|mut query| {
            query
                .query_row([manuscript.to_string()], |row| row.get(0))
                .optional()
        })
        .map_err(unreadable)?;
    found.as_deref().map(parse).transpose()
}

fn last_decision(connection: &Connection) -> Result<u64, ServiceError> {
    connection
        .prepare_cached(LAST_DECISION)
        .and_then(|mut query| query.query_row([], |row| row.get::<_, i64>(0)))
        .map(|seq| seq as u64)
        .map_err(unreadable)
}

/// 现在各样东西是第几版。
pub(super) fn basis(
    connection: &Connection,
    manuscript: ManuscriptId,
) -> Result<RestoreBasis, ServiceError> {
    Ok(RestoreBasis {
        round: round(connection, manuscript)?,
        text: version(connection, None, Area::Text)?,
        marks: version(connection, None, Area::Marks)?,
        versions: version(connection, None, Area::Versions)?,
        last_decision: last_decision(connection)?,
    })
}

/// 预览时看到的，现在一样也没有变。变了就报哪一样，什么也不写。
pub(super) fn unchanged(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    seen: &RestoreBasis,
) -> Result<(), ServiceError> {
    expect(write, Area::Text, seen.text)?;
    expect(write, Area::Marks, seen.marks)?;
    expect(write, Area::Versions, seen.versions)?;
    // 分区版本只管同一个库，下面两样另核一遍：恢复过备份、合并过的库，版本可能碰巧一样。
    if last_decision(write)? != seen.last_decision {
        return Err(stale(Area::Marks, seen.marks));
    }
    if round(write, manuscript)? != seen.round {
        return Err(stale(Area::Versions, seen.versions));
    }
    Ok(())
}

fn stale(area: Area, version: DataVersion) -> ServiceError {
    ErrorKind::EditStale(EditStale::of(area, version, version)).into()
}

/// 自动留一版现在的样子（批量接受、全部替换、导出、恢复以前），记在现在这一稿名下。已经有正好一样的一版，
/// 就不另存；字和标记都一样才算一样，不然指着旧的那一版，回不到这时的处置。
///
/// 交回实际用的是哪一版，要记账的记它：不一定是新存的。
pub fn keep(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    kind: VersionKind,
    name: &str,
) -> Result<VersionId, ServiceError> {
    let now = paragraphs::all(write, manuscript)?;
    keep_now(write, manuscript, kind, name, &now)
}

/// 自动留一版早先读到的样子：导出时写文件要一会儿，编辑可能又改过。`text` 是读到的那些段，`round` 是那时的
/// 那一稿，`seen` 是那时“正文与结构”分区的版本。标记照那以后的账退回到那时的样子，一起记；退不到的，那一版
/// 不记标记。别的和 [`keep`] 一样。
pub fn keep_seen(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    (kind, name): (VersionKind, &str),
    round: Option<RoundId>,
    text: &[Paragraph],
    seen: DataVersion,
) -> Result<VersionId, ServiceError> {
    let marks = recorded::as_of(write, manuscript, seen, text)?;
    keep_as(
        write,
        manuscript,
        (kind, name),
        round,
        text,
        marks.as_deref(),
    )
}

/// 恢复、返回以前留的。`now` 是现在的正文。
pub(super) fn keep_before(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    now: &[Paragraph],
) -> Result<VersionId, ServiceError> {
    let kind = VersionKind::BeforeRestore;
    keep_now(write, manuscript, kind, "恢复以前", now)
}

fn keep_now(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    kind: VersionKind,
    name: &str,
    now: &[Paragraph],
) -> Result<VersionId, ServiceError> {
    let marks = recorded::now(write, manuscript, now)?;
    let round = round(write, manuscript)?;
    keep_as(write, manuscript, (kind, name), round, now, Some(&marks))
}

/// `marks` 空的是不知道，和哪一版都不算一样。
fn keep_as(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    (kind, name): (VersionKind, &str),
    round: Option<RoundId>,
    all: &[Paragraph],
    marks: Option<&[MarkThen]>,
) -> Result<VersionId, ServiceError> {
    if let Some(marks) = marks {
        let laid = laid_out(manuscript, all);
        let by_chapter = recorded::by_chapter(&laid, marks);
        if let Some(same) = twin(write, manuscript, &laid, &by_chapter)? {
            return Ok(same);
        }
    }
    let kept = VersionInfo {
        id: VersionId::random(),
        kind,
        name: name.into(),
        note: None,
        previous: None,
        round,
        detail: Map::new(),
    };
    store(write, manuscript, &kept, all, marks, None)?;
    let book = book_of(write, manuscript)?;
    write.touch(book, Area::Versions)?;
    Ok(kept.id)
}

const MADE_AT: &str = "SELECT created_at FROM versions WHERE id = ?1 AND manuscript = ?2";

/// 这一版是什么时候留的。没有这一版，或者是别的稿件的，报 `NOT_FOUND`。
pub(super) fn made_at(
    connection: &Connection,
    manuscript: ManuscriptId,
    version: VersionId,
) -> Result<i64, ServiceError> {
    connection
        .prepare_cached(MADE_AT)
        .and_then(|mut query| {
            query
                .query_row([version.to_string(), manuscript.to_string()], |row| {
                    row.get(0)
                })
                .optional()
        })
        .map_err(unreadable)?
        .ok_or_else(|| ErrorKind::NotFound(NotFound::Version).into())
}

/// 恢复到这一版的计划，和每条标记现在的样子。
fn plan(
    connection: &Connection,
    manuscript: ManuscriptId,
    target: VersionId,
) -> Result<(Plan, Vec<MarkThen>), ServiceError> {
    let made = made_at(connection, manuscript, target)?;
    let now = paragraphs::all(connection, manuscript)?;
    let then = whole(connection, target)?;
    let current = recorded::now(connection, manuscript, &now)?;
    if now == then {
        // 没有可恢复的，标记也不动。
        let marks = Vec::new();
        return Ok((Plan { now, then, marks }, current));
    }
    let places = settling::places(connection, manuscript, &now, &then)?;
    let recorded = recorded::of(connection, target)?;
    // 记过的一版里没有的标记，都是那以后才有的。
    let since = recorded.is_some();
    let when = |at: i64, _| match at.cmp(&made) {
        _ if since => When::After,
        std::cmp::Ordering::Less => When::Before,
        std::cmp::Ordering::Equal => When::SameSecond,
        std::cmp::Ordering::Greater => When::After,
    };
    let written = current.iter().filter(|one| one.applied.is_some());
    let target = Target {
        recorded: recorded.unwrap_or_default(),
        written: written.map(|one| (one.mark, one)).collect(),
        when: &when,
        // 接受是在别的电脑上做的，没有时间可比：那一版没有记过标记的，说不清先后。
        unknown: if since { When::After } else { When::SameSecond },
        whole: since,
    };
    let leaving = Default::default();
    let marks = settling::settle_all(connection, manuscript, &places, Some(&target), &leaving)?;
    Ok((Plan { now, then, marks }, current))
}

/// 恢复到这一版以后，每条标记是什么样子。只看不做，和真恢复用的是同一份计划；字已经和那一版一样、
/// 没有可恢复的，就是现在的样子。导出旧的一版用它。
///
/// 要在一次读事务里叫，免得读到一半稿件变了。
pub fn marks_once_restored(
    connection: &Connection,
    manuscript: ManuscriptId,
    version: VersionId,
) -> Result<Vec<MarkThen>, ServiceError> {
    book_of(connection, manuscript)?;
    let (plan, mut marks) = plan(connection, manuscript, version)?;
    if plan.now == plan.then {
        return Ok(marks);
    }
    let mut changed: std::collections::HashMap<_, _> = plan
        .marks
        .iter()
        .filter_map(|one| Some((one.mark, one.then.as_ref()?)))
        .collect();
    for one in &mut marks {
        if let Some(then) = changed.remove(&one.mark) {
            one.turn(&Look(then))?;
        }
        if one.state != MarkState::Accepted {
            one.applied = None;
        }
    }
    Ok(marks)
}

/// 恢复到这一版会怎样。
pub fn restore_preview(
    connection: &mut Connection,
    asked: &ReadRestorePreview,
) -> Result<RestorePreview, ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let (plan, _) = plan(&now, asked.manuscript, asked.version)?;
    let unplaced = plan.marks.iter().filter(|one| one.needs_placing());
    Ok(RestorePreview {
        basis: basis(&now, asked.manuscript)?,
        paragraphs: plan.paragraphs(),
        reopened: plan.count(Effect::Reopened),
        edited: plan.count(Effect::Edited),
        unplaced: unplaced.count() as u32,
    })
}

/// 恢复到这一版：先留住现在的样子，再换掉正文。已经一样的，没有可恢复的。
pub fn restore(write: &mut Write<'_>, asked: &RestoreVersion) -> Result<Change, ServiceError> {
    book_of(write, asked.manuscript)?;
    unchanged(write, asked.manuscript, &asked.basis)?;
    let (plan, _) = plan(write, asked.manuscript, asked.version)?;
    if plan.now == plan.then {
        return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
    }
    let what = What::Restore {
        id: asked.restore,
        target: asked.version,
        kept: keep_before(write, asked.manuscript, &plan.now)?,
        returns: None,
    };
    plan.carry_out(write, asked.manuscript, what)
}

/// 记账。`marks` 是 `ai7_marks::put_back` 交回的，`snapshot` 传 `ai7_marks::snapshot`。
pub fn finish(
    write: &mut Write<'_>,
    change: Change,
    marks: &[MarkStep],
    snapshot: impl Fn(&Write<'_>, MarkId) -> Result<Option<Value>, ServiceError>,
) -> Result<(), ServiceError> {
    let book = book_of(write, change.manuscript)?;
    write.touch(book, Area::Versions)?;
    match change.what {
        What::RemoveRound { round, versions } => {
            super::removal::delete(write, change.manuscript, round, &versions)
        }
        What::Restore {
            id,
            target,
            kept,
            returns,
        } => {
            write
                .execute(
                    "INSERT INTO restores (id, manuscript, kind, target, kept, returns,
                                           text_version, marks_version, last_decision)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        id.to_string(),
                        change.manuscript.to_string(),
                        if returns.is_some() {
                            "return"
                        } else {
                            "restore"
                        },
                        target.to_string(),
                        kept.to_string(),
                        returns.map(|returns| returns.to_string()),
                        version(write, None, Area::Text)?.0 as i64,
                        version(write, None, Area::Marks)?.0 as i64,
                        last_decision(write)? as i64,
                    ],
                )
                .map_err(not_written)?;
            let effects = change.effects.into_iter();
            let effects: std::collections::HashMap<_, _> = effects
                .map(|(mark, effect, wrote)| (mark, (effect, wrote)))
                .collect();
            for step in marks {
                let (Some(before), Some(mut after), Some((effect, wrote))) = (
                    &step.before,
                    snapshot(write, step.mark)?,
                    effects.get(&step.mark),
                ) else {
                    return Err(refused("a restore neither adds nor removes marks"));
                };
                written::note(&mut after, wrote.as_ref());
                write
                    .prepare_cached(
                        "INSERT INTO restore_marks (restore, mark, effect, before, after)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                    )
                    .and_then(|mut insert| {
                        insert.execute(params![
                            id.to_string(),
                            step.mark.to_string(),
                            effect.name(),
                            before.to_string(),
                            after.to_string()
                        ])
                    })
                    .map_err(not_written)?;
            }
            Ok(())
        }
    }
}

// 收过新的一稿以后，上一稿里的恢复就不能再返回：那会把旧稿的段写进新稿。合并带进来的恢复，版本号记的
// 是 0：那是别的电脑上做的，在这里不能返回，也不算这里的正文走过的一版。
const RESTORES: &str = "SELECT one.id, one.target, one.at, one.text_version FROM restores AS one
     WHERE one.manuscript = ?1 AND one.kind = 'restore' AND one.text_version > 0
         AND NOT EXISTS (SELECT 1 FROM restores AS back WHERE back.returns = one.id)
         AND one.at >= (SELECT coalesce(max(received_at), one.at) FROM rounds
                        WHERE manuscript = ?1)
     ORDER BY one.seq DESC";
const SINCE: &str = "SELECT text_version FROM edits WHERE manuscript = ?1 ORDER BY seq DESC";
const RESTORED: &str = "SELECT text_version FROM restores
     WHERE manuscript = ?1 AND text_version > 0";

/// 从现在往回，正文的每一版都查得到是怎么来的，最早到哪一版。查到 `until` 就够了，不再往前。
///
/// 删过稿次、合并过备份的，操作日志清空了，到那里就断了。再往前的恢复不能返回：恢复以后拆过并过哪几段
/// 查不到，会悄悄丢半段字。“恢复以前”那一版还在，仍可以恢复到它。
pub(super) fn known_from(
    connection: &Connection,
    manuscript: ManuscriptId,
    until: i64,
) -> Result<i64, ServiceError> {
    let id = manuscript.to_string();
    let mut query = connection.prepare_cached(RESTORED).map_err(unreadable)?;
    let restored: std::collections::HashSet<i64> = query
        .query_map([&id], |row| row.get(0))
        .and_then(|rows| rows.collect())
        .map_err(unreadable)?;
    let mut at = version(connection, None, Area::Text)?.0 as i64;
    let mut query = connection.prepare_cached(SINCE).map_err(unreadable)?;
    let mut rows = query.query([&id]).map_err(unreadable)?;
    while at > until
        && let Some(row) = rows.next().map_err(unreadable)?
    {
        let made: i64 = row.get(0).map_err(unreadable)?;
        while at > made && restored.contains(&at) {
            at -= 1;
        }
        if made < at {
            return Ok(at);
        }
        // 只动标记的不另算一版，和它前面那一次是同一个号。
        at = at.min(made - 1);
    }
    while restored.contains(&at) {
        at -= 1;
    }
    Ok(at)
}

/// 还能返回的恢复，最后一次在前。只能从头一个返回。
pub(super) fn open_restores(
    connection: &Connection,
    manuscript: ManuscriptId,
) -> Result<Vec<Restored>, ServiceError> {
    let mut query = connection.prepare_cached(RESTORES).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    let mut found = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        let one = Restored {
            restore: parse(&text(0)?)?,
            version: parse(&text(1)?)?,
            at: row.get(2).map_err(unreadable)?,
        };
        found.push((one, row.get::<_, i64>(3).map_err(unreadable)?));
    }
    let Some(oldest) = found.iter().map(|(_, made)| *made).min() else {
        return Ok(Vec::new());
    };
    // 版本号只在自己的库里作数。别的电脑带来的恢复，号多半落在这一段外面。
    let known = known_from(connection, manuscript, oldest)?
        ..=version(connection, None, Area::Text)?.0 as i64;
    found.retain(|(_, made)| known.contains(made));
    Ok(found.into_iter().map(|(one, _)| one).collect())
}

pub fn restores(
    connection: &mut Connection,
    asked: &ReadRestores,
) -> Result<(Vec<Restored>, DataVersion), ServiceError> {
    let now = connection.transaction().map_err(unreadable)?;
    book_of(&now, asked.manuscript)?;
    let found = open_restores(&now, asked.manuscript)?;
    Ok((found, version(&now, None, Area::Versions)?))
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[
    LAST_ROUND,
    LAST_DECISION,
    MADE_AT,
    RESTORES,
    SINCE,
    RESTORED,
];
