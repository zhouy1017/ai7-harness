//! 文档版本只追加，手改存在独立草稿里。写入函数由书库的同一笔事务调用。

use ai7_protocol::{
    error::{DocumentRefused, ErrorKind, NotFound, ServiceError, StorageFailed},
    ids::{BookId, DocumentId, RoundId, TaskId, VersionId},
    message::Area,
    ops::documents::{
        Block, DocumentAt, DocumentBody, DocumentShelf, DocumentSource, DocumentVersion, MadeWith,
        Section,
    },
    work::{
        order::OrderKey,
        terms::{Channel, DocumentKind},
    },
};
use ai7_store::{digest::Digest, not_written, parse, queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Draft {
    pub title: String,
    pub body: DocumentBody,
}

#[derive(Clone, Serialize, Deserialize)]
pub enum Goal {
    New {
        kind: DocumentKind,
        channel: Channel,
        audience: Option<String>,
    },
    Revise(DocumentAt),
}

/// 开写时定住的稿次、技能和模型。续写不另给稿次时，沿用来源版本。
pub struct Made<'a> {
    pub manuscript: Option<(RoundId, VersionId)>,
    pub used: &'a MadeWith,
}

/// 可以随存盘点保存。恢复时仍要用现在的任务授权和文档版本核对。
#[derive(Serialize, Deserialize)]
pub struct Started {
    book: BookId,
    task: TaskId,
    order: String,
    document: DocumentId,
    grant: i64,
    from: Option<VersionId>,
    /// 查重起点含旁存。正文和评分仍以 from 为依据。
    last_at_start: Option<VersionId>,
    goal: Goal,
}

impl Started {
    pub(super) fn destination(
        &self,
        write: &Connection,
    ) -> Result<(DocumentKind, Channel), ServiceError> {
        match self.goal {
            Goal::New { kind, channel, .. } => Ok((kind, channel)),
            Goal::Revise(_) => {
                let (kind, channel): (String, String) = write
                    .query_row(
                        "SELECT kind, channel FROM documents WHERE id = ?1",
                        [self.document.to_string()],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .map_err(unreadable)?;
                Ok((
                    ai7_manuscript::record::named(&kind)?,
                    ai7_manuscript::record::named(&channel)?,
                ))
            }
        }
    }

    pub(super) fn book(&self) -> BookId {
        self.book
    }
    pub(super) fn document(&self) -> DocumentId {
        self.document
    }
    pub(super) fn task(&self) -> TaskId {
        self.task
    }
    pub(super) fn from(&self) -> Option<VersionId> {
        self.from
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Written {
    Closed,
    Saved {
        version: u32,
        beside: bool,
    },
    Shelved {
        version: u32,
        beside: bool,
        shelf: DocumentShelf,
    },
}

#[derive(Clone, PartialEq, Eq)]
pub struct ListedVersion {
    pub id: VersionId,
    pub version: DocumentVersion,
    pub beside: bool,
    /// 合并后仍挂在旧版上的本机手改。首次写入会另存为旁版。
    pub detached: Option<Draft>,
}

impl std::fmt::Debug for Draft {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Draft")
            .field("sections", &self.body.sections.len())
            .finish_non_exhaustive()
    }
}

impl std::fmt::Debug for ListedVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ListedVersion")
            .field("id", &self.id)
            .field("number", &self.version.number)
            .field("beside", &self.beside)
            .field("detached", &self.detached.is_some())
            .finish_non_exhaustive()
    }
}

fn read_json<T: DeserializeOwned>(text: &str) -> Result<T, ServiceError> {
    serde_json::from_str(text)
        .map_err(|_| ErrorKind::StorageFailed(StorageFailed::Unreadable).into())
}

fn spelling(value: impl Serialize) -> String {
    serde_json::to_value(value)
        .expect("固定取值")
        .as_str()
        .expect("字符串")
        .into()
}

const OPEN: &str = " FROM work_orders AS o JOIN tasks AS t ON t.id = o.task
    WHERE o.target = ?1 AND json_extract(o.body, '$.target.on') = 'document'
    AND o.kind IN ('report', 'rewrite_comments', 'derived_document', 'scan')
    AND o.state IN ('waiting', 'running') AND t.state IN ('waiting', 'running')";

fn grant(
    book: &Connection,
    document: DocumentId,
    task: TaskId,
    order: &str,
) -> Result<Option<i64>, ServiceError> {
    book.query_row(
        &format!("SELECT t.grant_epoch {OPEN} AND o.task = ?2 AND o.key = ?3"),
        params![document.to_string(), task.to_string(), order],
        |row| row.get(0),
    )
    .optional()
    .map_err(unreadable)
}

fn require_idle(
    book: &Connection,
    document: DocumentId,
    except: Option<(&TaskId, &str)>,
    resuming: bool,
) -> Result<(), ServiceError> {
    let task = except.map(|(task, _)| task.to_string());
    let order = except.map(|(_, order)| order);
    let other: Option<String> = book
        .query_row(
            &format!(
                "SELECT o.task {OPEN} AND NOT (o.task IS ?2 AND (o.key IS ?3 OR o.state='waiting'))
             AND (NOT ?4 OR o.state='running') LIMIT 1"
            ),
            params![document.to_string(), task, order, resuming],
            |row| row.get(0),
        )
        .optional()
        .map_err(unreadable)?;
    if let Some(task) = other {
        return Err(ErrorKind::DocumentRefused(DocumentRefused::Writing {
            task: parse(&task)?,
        })
        .into());
    }
    Ok(())
}

/// 同一工单在同一份手改上重启，能认出已经替它存好的那一版。
fn freeze_id(
    task: TaskId,
    order: &str,
    document: DocumentId,
    base: DocumentAt,
    draft: &Draft,
) -> VersionId {
    let mut bytes = Digest::default()
        .text("document-edit")
        .text(&task.to_string())
        .text(order)
        .text(&document.to_string())
        .number(base.version.into())
        .number(base.edits.into())
        .text(&draft.title)
        .text(&content(&draft.body))
        .done();
    bytes[6] = bytes[6] & 0x0f | 0x80;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex: String = bytes[..16].iter().map(|b| format!("{b:02x}")).collect();
    hex.parse().expect("十六字节版本号")
}

/// 任务从中断状态恢复时，先在恢复事务内核对。另一任务不必等中断的任务。
pub fn can_resume(book: &Connection, started: &Started) -> Result<(), ServiceError> {
    require_idle(
        book,
        started.document,
        Some((&started.task, &started.order)),
        true,
    )
}

/// 从任务登记的工单确认目标。登记工单与本函数在同一事务内，互斥失败就退回登记。
pub fn begin(
    write: &mut Write<'_>,
    book: BookId,
    task: TaskId,
    order: &OrderKey,
    document: DocumentId,
    goal: Goal,
    now: i64,
) -> Result<Started, ServiceError> {
    let grant =
        grant(write, document, task, &order.0)?.ok_or(ErrorKind::NotFound(NotFound::Task))?;
    require_idle(write, document, Some((&task, &order.0)), false)?;
    let from = match goal {
        Goal::New { .. } => {
            let exists: bool = write
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM documents WHERE id = ?1)",
                    [document.to_string()],
                    |row| row.get(0),
                )
                .map_err(unreadable)?;
            if exists {
                let at = current(write, document)?.map_or(
                    DocumentAt {
                        version: 0,
                        edits: 0,
                    },
                    |one| one.at,
                );
                return Err(moved(at));
            }
            None
        }
        Goal::Revise(base) => {
            let head = current(write, document)?.ok_or(ErrorKind::NotFound(NotFound::Document))?;
            preserve_detached(write, book, document, &head, None, now)?;
            let frozen = freeze_id(task, &order.0, document, base, &head.draft);
            let resumed = base.edits != 0 && head.id == frozen && head.at.edits == 0;
            if !resumed && head.at != base {
                return Err(moved(head.at));
            }
            if head.source == DocumentSource::Legacy {
                return Err(ErrorKind::DocumentRefused(DocumentRefused::FromOldVersion).into());
            }
            Some(if base.edits == 0 || resumed {
                head.id
            } else {
                freeze_edits(write, &head, book, document, None, now, Some(frozen))?
            })
        }
    };
    write.touch(book, Area::Documents)?;
    let last_at_start = write
        .query_row(
            "SELECT id FROM document_versions WHERE document=?1 ORDER BY at DESC,seq DESC LIMIT 1",
            [document.to_string()],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(unreadable)?
        .as_deref()
        .map(parse)
        .transpose()?;
    Ok(Started {
        last_at_start,
        book,
        task,
        order: order.0.clone(),
        document,
        grant,
        from,
        goal,
    })
}

/// 取消和失败的现有任务状态变更和本通知同一事务提交。首篇只由活跃工单列出。
pub fn writing_changed(write: &mut Write<'_>, book: BookId) -> Result<(), ServiceError> {
    write.touch(book, Area::Documents)
}

/// 尚无第一版的活跃写稿。后续读取服务可用任务号取出该任务的写作要求。
pub fn pending(book: &Connection) -> Result<Vec<(DocumentId, TaskId, DocumentAt)>, ServiceError> {
    let sql = OPEN.replace("o.target = ?1 AND ", "");
    let mut rows = book.prepare(&format!(
        "SELECT DISTINCT o.target, o.task {sql} AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = o.target) ORDER BY o.target"
    )).map_err(unreadable)?;
    rows.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })
    .map_err(unreadable)?
    .map(|row| {
        let (document, task) = row.map_err(unreadable)?;
        Ok((
            parse(&document)?,
            parse(&task)?,
            DocumentAt {
                version: 0,
                edits: 0,
            },
        ))
    })
    .collect()
}

/// 只有任务和这一张工单都仍有效，才收结果。同一任务重复收稿时仍使用原来的版本号。
pub(super) fn finish(
    write: &mut Write<'_>,
    started: &Started,
    draft: &Draft,
    made: Option<&Made<'_>>,
    now: i64,
) -> Result<Written, ServiceError> {
    let Started {
        book,
        task,
        order,
        document,
        grant: original_grant,
        last_at_start: _,
        from,
        goal,
    } = started;
    if let Some(found) = result_version(write, started)? {
        // 已做完的单可重复取回执。取消且撤权后的迟到投递仍答已关闭。
        let revoked: bool = write
            .query_row(
                "SELECT state='cancelled' AND grant_epoch<>?2 FROM tasks WHERE id=?1",
                params![task.to_string(), original_grant],
                |r| r.get(0),
            )
            .map_err(unreadable)?;
        if revoked {
            return Ok(Written::Closed);
        }
        return receipt(write, *document, found.version.number, found.beside);
    }
    if grant(write, *document, *task, order)? != Some(*original_grant) {
        return Ok(Written::Closed);
    }
    let head = current(write, *document)?;
    let beside = match goal {
        Goal::New {
            kind,
            channel,
            audience,
        } => {
            if head.is_some() {
                return Ok(Written::Closed);
            }
            write.execute(
                "INSERT INTO documents (id, kind, channel, audience, at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![document.to_string(), spelling(kind), spelling(channel), audience, now],
            ).map_err(not_written)?;
            false
        }
        Goal::Revise(_) => {
            let changed = head
                .as_ref()
                .is_none_or(|one| Some(one.id) != *from || one.at.edits != 0);
            // 续做者越过了 can_resume 时保住两份结果。有一方已经旁存就让另一方正常交稿。
            let competing: bool = write
                .query_row(
                    &format!(
                        "SELECT EXISTS(SELECT 1 {OPEN}
                AND o.task <> ?2 AND o.state='running' AND NOT EXISTS (
                  SELECT 1 FROM document_versions v WHERE v.document=o.target AND v.task=o.task
                  AND (v.at,v.seq) > (SELECT at,seq FROM document_versions WHERE id=?3)))"
                    ),
                    params![
                        document.to_string(),
                        task.to_string(),
                        from.map(|id| id.to_string())
                    ],
                    |r| r.get(0),
                )
                .map_err(unreadable)?;
            changed || competing
        }
    };
    let used = made.map(|made| made.used);
    let id = append(
        write,
        NewVersion {
            id: None,
            document: *document,
            from: *from,
            source: DocumentSource::Ai7,
            beside,
            name: None,
            draft,
            task: Some(*task),
            used,
            manuscript: made.and_then(|one| one.manuscript),
            now,
        },
    )?;
    write.touch(*book, Area::Documents)?;
    let version = version_number(write, *document, id)?;
    receipt(write, *document, version, beside)
}

fn receipt(
    book: &Connection,
    document: DocumentId,
    version: u32,
    beside: bool,
) -> Result<Written, ServiceError> {
    let shelf:Option<String>=book.query_row("SELECT shelf FROM document_shelves WHERE document=?1 ORDER BY at DESC,seq DESC LIMIT 1",[document.to_string()],|r|r.get(0)).optional().map_err(unreadable)?;
    match shelf
        .as_deref()
        .map(ai7_manuscript::record::named)
        .transpose()?
    {
        None | Some(DocumentShelf::Active) => Ok(Written::Saved { version, beside }),
        Some(shelf) => Ok(Written::Shelved {
            version,
            beside,
            shelf,
        }),
    }
}

struct Head {
    id: VersionId,
    at: DocumentAt,
    source: DocumentSource,
    draft: Draft,
}

fn current(book: &Connection, document: DocumentId) -> Result<Option<Head>, ServiceError> {
    let row = book
        .query_row(
            "WITH numbered AS (
            SELECT *, row_number() OVER (ORDER BY at, seq) AS number
            FROM document_versions WHERE document = ?1
         )
         SELECT v.id, v.number, coalesce(d.edits, 0), v.made_by,
                coalesce(d.title, v.title), coalesce(d.content, v.content)
         FROM numbered v LEFT JOIN document_drafts d ON d.id = v.document AND d.from_version = v.id
         WHERE v.beside = 0 ORDER BY v.number DESC LIMIT 1",
            [document.to_string()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get::<_, String>(3)?,
                    row.get(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()
        .map_err(unreadable)?;
    row.map(|(id, version, edits, source, title, body)| {
        Ok(Head {
            id: parse(&id)?,
            at: DocumentAt { version, edits },
            source: read_json(&format!("\"{source}\""))?,
            draft: Draft {
                title,
                body: read_json(&body)?,
            },
        })
    })
    .transpose()
}

/// 当前版本、正在编辑的文字、合并后遗留在旧版上的手改。
pub type Latest = (DocumentAt, Draft, Option<Draft>);

pub fn latest(book: &Connection, document: DocumentId) -> Result<Option<Latest>, ServiceError> {
    let Some(head) = current(book, document)? else {
        return Ok(None);
    };
    let other = detached(book, document, head.id)?.map(|one| one.draft);
    Ok(Some((head.at, head.draft, other)))
}

fn detached(
    book: &Connection,
    document: DocumentId,
    active: VersionId,
) -> Result<Option<Head>, ServiceError> {
    let row=book.query_row("SELECT from_version, edits, title, content FROM document_drafts WHERE id=?1 AND from_version<>?2",
        params![document.to_string(),active.to_string()],|r|Ok((r.get::<_,String>(0)?,r.get(1)?,r.get(2)?,r.get::<_,String>(3)?)))
        .optional().map_err(unreadable)?;
    row.map(|(id, edits, title, body)| {
        Ok(Head {
            id: parse(&id)?,
            at: DocumentAt { version: 0, edits },
            source: DocumentSource::Editor,
            draft: Draft {
                title,
                body: read_json(&body)?,
            },
        })
    })
    .transpose()
}

fn preserve_detached(
    write: &mut Write<'_>,
    book: BookId,
    document: DocumentId,
    active: &Head,
    name: Option<&str>,
    now: i64,
) -> Result<Option<VersionId>, ServiceError> {
    let Some(old) = detached(write, document, active.id)? else {
        return Ok(None);
    };
    // 和 restore::merge::KEEP_DRAFT 完全相同，直接取版次的前十六字节。
    let rev: String = write
        .query_row(
            "SELECT hex(substr(rev,1,16)) FROM document_drafts WHERE id=?1",
            [document.to_string()],
            |r| r.get(0),
        )
        .map_err(unreadable)?;
    let id = parse(&rev)?;
    freeze_edits(write, &old, book, document, name, now, Some(id)).map(Some)
}

fn moved(current: DocumentAt) -> ServiceError {
    ErrorKind::DocumentRefused(DocumentRefused::Moved { current }).into()
}

fn verify(book: &Connection, document: DocumentId, base: DocumentAt) -> Result<Head, ServiceError> {
    let head = current(book, document)?.ok_or(ErrorKind::NotFound(NotFound::Document))?;
    if head.at != base {
        return Err(moved(head.at));
    }
    Ok(head)
}

/// 手改只更新草稿，用编辑看到的版本号和手改次数做比较。
pub fn save_edit(
    write: &mut Write<'_>,
    book: BookId,
    document: DocumentId,
    base: DocumentAt,
    draft: &Draft,
    now: i64,
) -> Result<DocumentAt, ServiceError> {
    require_idle(write, document, None, false)?;
    let head = verify(write, document, base)?;
    if head.source == DocumentSource::Legacy {
        return Err(ErrorKind::DocumentRefused(DocumentRefused::FromOldVersion).into());
    }
    preserve_detached(write, book, document, &head, None, now)?;
    let body = content(&draft.body);
    let edits = write.query_row(
        "INSERT INTO document_drafts (id, from_version, title, content, at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET from_version = excluded.from_version, title = excluded.title,
            content = excluded.content, at = max(document_drafts.at, excluded.at), edits = document_drafts.edits + 1
         WHERE document_drafts.from_version = excluded.from_version RETURNING edits",
        params![document.to_string(), head.id.to_string(), draft.title, body, now],
        |row| row.get(0),
    ).optional().map_err(not_written)?.ok_or_else(|| moved(head.at))?;
    write.touch(book, Area::Documents)?;
    Ok(DocumentAt {
        version: base.version,
        edits,
    })
}

pub fn save_version(
    write: &mut Write<'_>,
    book: BookId,
    document: DocumentId,
    base: DocumentAt,
    name: Option<&str>,
    now: i64,
) -> Result<VersionId, ServiceError> {
    require_idle(write, document, None, false)?;
    let head = verify(write, document, base)?;
    if let Some(id) = preserve_detached(write, book, document, &head, name, now)? {
        return Ok(id);
    }
    freeze_edits(write, &head, book, document, name, now, None)
}

fn freeze_edits(
    write: &mut Write<'_>,
    head: &Head,
    book: BookId,
    document: DocumentId,
    name: Option<&str>,
    now: i64,
    frozen: Option<VersionId>,
) -> Result<VersionId, ServiceError> {
    if head.at.edits == 0 {
        return Err(ErrorKind::DocumentRefused(DocumentRefused::NothingChanged).into());
    }
    let at: i64 = write
        .query_row(
            "SELECT max(at, ?2) FROM document_drafts WHERE id = ?1",
            params![document.to_string(), now],
            |row| row.get(0),
        )
        .map_err(unreadable)?;
    let id = append(
        write,
        NewVersion {
            id: frozen,
            document,
            from: Some(head.id),
            source: DocumentSource::Editor,
            // detached 返回的手改不占当前版号。
            beside: head.at.version == 0,
            name,
            draft: &head.draft,
            task: None,
            used: None,
            manuscript: None,
            now: at,
        },
    )?;
    if let Some(score) = super::read_score(write, head.id)? {
        super::record_score(
            write,
            book,
            document,
            id,
            DocumentSource::Editor,
            &score,
            at,
        )?;
    }
    write
        .execute(
            "DELETE FROM document_drafts WHERE id = ?1",
            [document.to_string()],
        )
        .map_err(not_written)?;
    write.touch(book, Area::Documents)?;
    Ok(id)
}

struct NewVersion<'a> {
    id: Option<VersionId>,
    document: DocumentId,
    from: Option<VersionId>,
    source: DocumentSource,
    beside: bool,
    name: Option<&'a str>,
    draft: &'a Draft,
    task: Option<TaskId>,
    used: Option<&'a MadeWith>,
    manuscript: Option<(RoundId, VersionId)>,
    now: i64,
}

fn append(write: &Write<'_>, one: NewVersion<'_>) -> Result<VersionId, ServiceError> {
    let id = one.id.unwrap_or_else(VersionId::random);
    let body = content(&one.draft.body);
    let digest = Digest::default().text(&body).done();
    let skills = one.used.map_or_else(
        || "[]".into(),
        |made| serde_json::to_string(&made.skills).expect("技能一览可存"),
    );
    write.execute(
        "INSERT INTO document_versions
         (id, document, from_version, made_by, beside, name, title, round, version, task, skills, model, digest, at, content)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,
            coalesce(?8, (SELECT round FROM document_versions WHERE id = ?3)),
            coalesce(?9, (SELECT version FROM document_versions WHERE id = ?3)),
            ?10, ?11, ?12, ?13,
            max(?14, coalesce((SELECT max(at) FROM document_versions WHERE document = ?2), ?14)),
            ?15)",
        params![
            id.to_string(), one.document.to_string(), one.from.map(|one| one.to_string()), spelling(one.source),
            one.beside, one.name, one.draft.title,
            one.manuscript.map(|one| one.0.to_string()), one.manuscript.map(|one| one.1.to_string()),
            one.task.map(|one| one.to_string()), skills, one.used.map(|one| &one.model),
            digest, one.now, body,
        ],
    ).map_err(not_written)?;
    Ok(id)
}

fn content(body: &DocumentBody) -> String {
    fn normalize(section: &mut Section) {
        fn lines(text: &mut String) {
            if text.contains('\r') {
                *text = text.replace("\r\n", "\n").replace('\r', "\n");
            }
        }
        fn blocks(blocks: &mut [Block]) {
            for block in blocks {
                match block {
                    Block::Paragraph { text } => lines(text),
                    Block::List { items } => items.iter_mut().for_each(lines),
                    _ => {}
                }
            }
        }
        blocks(&mut section.blocks);
        if let Some(entry) = &mut section.entry {
            blocks(&mut entry.internal);
            entry.merged.iter_mut().for_each(normalize);
        }
    }
    let mut body = body.clone();
    body.sections.iter_mut().for_each(normalize);
    serde_json::to_string(&body).expect("协议文档可存")
}

fn version_number(
    book: &Connection,
    document: DocumentId,
    id: VersionId,
) -> Result<u32, ServiceError> {
    book.query_row(
        "SELECT count(*) FROM document_versions WHERE document = ?1
         AND (at, seq) <= (SELECT at, seq FROM document_versions WHERE id = ?2)",
        params![document.to_string(), id.to_string()],
        |row| row.get(0),
    )
    .map_err(unreadable)
}

pub fn versions(
    book: &Connection,
    document: DocumentId,
) -> Result<Vec<ListedVersion>, ServiceError> {
    let mut statement = book
        .prepare(
            "WITH numbered AS (
            SELECT *, row_number() OVER (ORDER BY at, seq) AS number
            FROM document_versions WHERE document = ?1
         )
         SELECT v.id, v.number, v.name, v.made_by, v.round, v.version, v.task, v.skills,
                v.model, v.at, v.beside, prior.number,
                (SELECT method FROM scores WHERE version = v.id ORDER BY at DESC, seq DESC LIMIT 1)
         FROM numbered v LEFT JOIN numbered prior ON prior.id = v.from_version ORDER BY v.number",
        )
        .map_err(unreadable)?;
    let mut rows = statement
        .query([document.to_string()])
        .map_err(unreadable)?;
    let mut list = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let get_string = |i| row.get::<_, String>(i).map_err(unreadable);
        let get_opt = |i| row.get::<_, Option<String>>(i).map_err(unreadable);
        let source = read_json(&format!("\"{}\"", get_string(3)?))?;
        let made = get_opt(6)?
            .map(|task| -> Result<_, ServiceError> {
                Ok(MadeWith {
                    task: parse(&task)?,
                    skills: read_json(&get_string(7)?)?,
                    model: get_opt(8)?.unwrap_or_default(),
                    method: get_opt(12)?,
                })
            })
            .transpose()?;
        list.push(ListedVersion {
            id: parse(&get_string(0)?)?,
            detached: None,
            beside: row.get(10).map_err(unreadable)?,
            version: DocumentVersion {
                number: row.get(1).map_err(unreadable)?,
                name: get_opt(2)?,
                source,
                restored_from: if source == DocumentSource::Restored {
                    row.get(11).map_err(unreadable)?
                } else {
                    None
                },
                round: get_opt(4)?.as_deref().map(parse).transpose()?,
                manuscript_version: get_opt(5)?.as_deref().map(parse).transpose()?,
                made,
                at: row.get(9).map_err(unreadable)?,
            },
        });
    }
    if let Some(active) = list.iter().rev().find(|one| !one.beside)
        && let Some(other) = detached(book, document, active.id)?
        && let Some(parent) = list.iter_mut().find(|one| one.id == other.id)
    {
        parent.detached = Some(other.draft);
    }
    Ok(list)
}

/// 只有一次写入时用任务号重认。多单同篇须由 result_version 带上开写依据。
pub fn version_for_task(
    book: &Connection,
    document: DocumentId,
    task: TaskId,
) -> Result<Option<ListedVersion>, ServiceError> {
    let mut found = versions(book, document)?.into_iter().filter(|one| {
        one.version
            .made
            .as_ref()
            .is_some_and(|made| made.task == task)
    });
    let first = found.next();
    if found.next().is_some() {
        return Err(ai7_manuscript::record::refused(
            "这次任务给同一篇写了多版，请按工单的开写依据查找",
        ));
    }
    Ok(first)
}

/// 工单回执使用开写时最后一版的 ID（含旁存），合并后现查版号。
pub fn result_version(
    book: &Connection,
    started: &Started,
) -> Result<Option<ListedVersion>, ServiceError> {
    let list = versions(book, started.document)?;
    let base = match started.last_at_start {
        None if started.from.is_some() => return Err(ErrorKind::NotFound(NotFound::Version).into()),
        None => 0,
        Some(id) => {
            list.iter()
                .find(|v| v.id == id)
                .ok_or(ErrorKind::NotFound(NotFound::Version))?
                .version
                .number
        }
    };
    Ok(list.into_iter().find(|v| {
        v.version.number > base
            && v.version
                .made
                .as_ref()
                .is_some_and(|m| m.task == started.task())
    }))
}
