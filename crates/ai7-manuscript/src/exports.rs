//! 导出 Word 要用的稿件，和导出账：每次导出记一笔，带出去的每条标记、回复和改动各占一行，
//! 作者返稿时据此对回。
//!
//! 账只加不改。文件写成了才记，没写成的不留账。

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{ExportId, ManuscriptId, MarkId, ParagraphId, ReplyId, RoundId, VersionId},
    message::{Area, DataVersion},
    ops::{
        export::ExportOptions,
        versions::{ReadVersions, Version},
    },
    page::{Cursor, Page},
};
use ai7_store::{
    not_written, parse,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, Row, params};
use serde::Serialize;

use crate::{
    books::book_of,
    paragraphs::{self, Paragraph},
    record::{corrupt, json, known_format, refused},
    versions::{
        self, VersionKind,
        rounds::{self, Origin, Round},
    },
};

/// 要导出的稿件，和它照着写的那一稿。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Subject {
    /// 按先后：正文，脚注，尾注。
    pub paragraphs: Vec<Paragraph>,
    /// 照哪一稿的原件写。还没有收过稿的是空的。
    pub round: Option<Round>,
    /// 那一稿的原件里第几段是哪一段。
    pub origins: Vec<Origin>,
}

/// 现在的稿件，或者存下的一版。旧的一版照它所属那一稿的原件写，不照最后一稿的。
///
/// 分几次读的，调用方要前后比一比分区版本，变了就重来。
pub fn subject(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    version: Option<VersionId>,
) -> Result<Subject, ServiceError> {
    let mut rounds = every(|after| rounds::page(connection, manuscript, after).map(|one| one.0))?;
    let (paragraphs, round) = match version {
        None => (paragraphs::all(connection, manuscript)?, rounds.pop()),
        Some(version) => {
            let saved = saved(connection, manuscript, version)?;
            let text = every(|after| versions::content(connection, version, after))?;
            let mut rounds = rounds.into_iter();
            let round = rounds.find(|one| Some(one.info.id) == saved.round);
            (text, round)
        }
    };
    let origins = match &round {
        Some(round) => every(|after| rounds::origins(connection, round.info.id, after))?,
        None => Vec::new(),
    };
    Ok(Subject {
        paragraphs,
        round,
        origins: origins.into_iter().map(|one| one.0).collect(),
    })
}

/// 存下的这一版。属于哪一稿，和版本列表里说的一样。没有这一版，或者是别的稿件的，报 `NOT_FOUND`。
fn saved(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    version: VersionId,
) -> Result<Version, ServiceError> {
    let all = every(|after| {
        let asked = ReadVersions {
            manuscript,
            round: None,
            after: after.cloned(),
        };
        versions::list(connection, &asked).map(|one| one.0)
    })?;
    let found = all.into_iter().find(|one| one.id == version);
    found.ok_or_else(|| ErrorKind::NotFound(NotFound::Version).into())
}

/// 一页一页取完。有一条读不出来就不导，免得交出去的稿子悄悄少一段。
fn every<T>(
    mut page: impl FnMut(Option<&Cursor>) -> Result<Page<T>, ServiceError>,
) -> Result<Vec<T>, ServiceError> {
    let (mut all, mut after) = (Vec::new(), None);
    loop {
        let page = page(after.as_ref())?;
        if !page.unreadable.is_empty() {
            return Err(corrupt());
        }
        all.extend(page.items);
        after = page.next;
        if after.is_none() {
            return Ok(all);
        }
    }
}

/// 一次导出。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Export {
    pub id: ExportId,
    pub manuscript: ManuscriptId,
    /// 导出的是哪一稿、哪一版。没有存过版本的稿件，哪一版是空的。
    pub round: Option<RoundId>,
    pub version: Option<VersionId>,
    pub options: ExportOptions,
    /// 由内容算出的导出号。同一稿本、同样的选项导出两次，号相同。
    pub number: String,
    /// Unix 秒，写的时候空的是现在，读出来都有。
    pub at: Option<i64>,
}

/// 账里的一行：带出去的一条标记、标记下面的一条回复，或者编辑直接改的一处字。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    /// 空的是编辑直接改的字。那时去掉的和换上的至少有一样。
    pub mark: Option<MarkId>,
    /// 空的是标记自己。
    pub reply: Option<ReplyId>,
    pub paragraph: ParagraphId,
    pub comment: Option<Comment>,
    /// 锚定的原文和前后文。
    pub quote: String,
    pub before: String,
    pub after: String,
    /// 修订去掉和换上的字。
    pub removed: Option<String>,
    pub inserted: Option<String>,
}

/// 写进文件的一条批注。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Comment {
    /// 三种编号：`w:id`、`paraId`、`durableId`。
    pub number: u32,
    pub para_id: String,
    pub durable_id: String,
    /// 批注末尾看得见的短号，不带括号。
    pub code: String,
    pub signed_by: String,
    /// Unix 秒。
    pub signed_at: i64,
    /// 批注全文的摘要。算法由写文件的那一边定，导入时认批注用同一个。
    pub digest: Vec<u8>,
}

/// 记下一次导出，和它的每一行。返回账上的那一笔。
///
/// 同一个号已经记过的，账上原来那一笔不动，返回的也是它，什么都不再写：重试和补账都放心来叫。
pub fn record(
    write: &mut Write<'_>,
    export: &Export,
    entries: &[Entry],
) -> Result<Export, ServiceError> {
    book_of(write, export.manuscript)?;
    if let Some(kept) = get(write, export.id)? {
        return if kept.manuscript == export.manuscript {
            Ok(kept)
        } else {
            Err(refused("this export belongs to another manuscript"))
        };
    }
    let id = export.id.to_string();
    write
        .execute(
            "INSERT INTO exports (id, manuscript, round, version, options, number, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, coalesce(?7, unixepoch()))",
            params![
                id,
                export.manuscript.to_string(),
                export.round.map(|round| round.to_string()),
                export.version.map(|version| version.to_string()),
                serde_json::to_string(&export.options).expect("选项都能写成 JSON"),
                export.number,
                export.at
            ],
        )
        .map_err(not_written)?;
    for (place, entry) in entries.iter().enumerate() {
        let comment = entry.comment.as_ref();
        write
            .prepare_cached(
                "INSERT INTO export_entries (export, place, mark, reply, paragraph, comment_number,
                     para_id, durable_id, short_code, signed_by, signed_at, comment_hash,
                     quote, before, after, removed, inserted)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            )
            .and_then(|mut insert| {
                insert.execute(params![
                    id,
                    place as i64,
                    entry.mark.map(|mark| mark.to_string()),
                    entry.reply.map(|reply| reply.to_string()),
                    entry.paragraph.to_string(),
                    comment.map(|comment| comment.number),
                    comment.map(|comment| &comment.para_id),
                    comment.map(|comment| &comment.durable_id),
                    comment.map(|comment| &comment.code),
                    comment.map(|comment| &comment.signed_by),
                    comment.map(|comment| comment.signed_at),
                    comment.map(|comment| &comment.digest),
                    entry.quote,
                    entry.before,
                    entry.after,
                    entry.removed,
                    entry.inserted
                ])
            })
            .map_err(not_written)?;
    }
    get(write, export.id)?.ok_or_else(corrupt)
}

/// 导出的是现在的稿件：同一次写入里先把导出的那些字和标记留成一版（FR-MS-070），账上记的就是它。
/// 已经有字和标记都一样的一版，就记那一版，不另存。记过的和 [`record`] 一样，什么都不再写。
///
/// `text` 是导出时读到的，`seen` 是读的时候“正文与结构”分区的版本：写文件的时候编辑可能又改过，留的是
/// 写出去的那些。新留了一版的，“稿次与版本”分区会变。
pub fn record_current(
    write: &mut Write<'_>,
    export: &Export,
    entries: &[Entry],
    text: &[Paragraph],
    seen: DataVersion,
) -> Result<Export, ServiceError> {
    if get(write, export.id)?.is_some() {
        return record(write, export, entries);
    }
    let (kind, name) = (VersionKind::BeforeExport, "导出以前");
    let kept = if version(write, None, Area::Text)? == seen {
        versions::keep(write, export.manuscript, kind, name)?
    } else {
        versions::keep_seen(
            write,
            export.manuscript,
            (kind, name),
            export.round,
            text,
            seen,
        )?
    };
    let export = Export {
        version: Some(kept),
        ..export.clone()
    };
    record(write, &export, entries)
}

const ONE: &str = "SELECT id, manuscript, round, version, options, number, at, format
     FROM exports WHERE id = ?1";

/// 这个号的导出记过没有。没有就是空的。
pub fn get(connection: &Connection, export: ExportId) -> Result<Option<Export>, ServiceError> {
    let mut query = connection.prepare_cached(ONE).map_err(unreadable)?;
    let mut rows = query.query([export.to_string()]).map_err(unreadable)?;
    let Some(row) = rows.next().map_err(unreadable)? else {
        return Ok(None);
    };
    known_format(row.get(7).map_err(unreadable)?)?;
    let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    Ok(Some(Export {
        id: parse(&text(0)?)?,
        manuscript: parse(&text(1)?)?,
        round: maybe(2)?.as_deref().map(parse).transpose()?,
        version: maybe(3)?.as_deref().map(parse).transpose()?,
        options: json(&text(4)?)?,
        number: text(5)?,
        at: row.get(6).map_err(unreadable)?,
    }))
}

macro_rules! entry_columns {
    () => {
        "SELECT e.mark, e.reply, e.paragraph, e.comment_number, e.para_id, e.durable_id,
                e.short_code, e.signed_by, e.signed_at, e.comment_hash, e.quote, e.before, e.after,
                e.removed, e.inserted FROM "
    };
}

const ENTRIES: &str = concat!(
    entry_columns!(),
    "export_entries AS e WHERE e.export = ?1 ORDER BY e.place"
);
/// 账是一笔一笔查的，不按批注的编号查：各家软件存盘以后，留下的编号不一定是哪几种。
const COMMENTS: &str = concat!(
    "SELECT e.mark, e.reply, e.paragraph, e.comment_number, e.para_id, e.durable_id,
            e.short_code, e.signed_by, e.signed_at, e.comment_hash, e.quote, e.before, e.after,
            e.removed, e.inserted, x.at, x.number, e.place FROM ",
    "exports AS x CROSS JOIN export_entries AS e ON e.export = x.id
     WHERE x.manuscript = ?1 AND e.comment_number IS NOT NULL ORDER BY x.at, x.id, e.place"
);

/// 一次导出的每一行，照记的先后。遇到头一行读不懂的就停。
pub fn entries(connection: &Connection, export: ExportId) -> Result<Vec<Entry>, ServiceError> {
    let mut query = connection.prepare_cached(ENTRIES).map_err(unreadable)?;
    let mut rows = query.query([export.to_string()]).map_err(unreadable)?;
    let mut all = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        all.push(read(row)?);
    }
    Ok(all)
}

/// 历次导出带出去的批注里的一行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    /// 读得懂的是账；读不懂的是为什么。
    pub entry: Result<Entry, ServiceError>,
    /// 是哪一次导出的（时间和导出号）、那一次里的第几条（从 0 数）。连这几样也读不出来的没有。
    pub at: Option<i64>,
    pub number: Option<String>,
    pub place: Option<u32>,
}

/// 这部稿件历次导出带出去的批注，先导的在前。导入时拿它认出哪些批注是自己写的。
///
/// 同一稿本导出过两次的，同一条批注就有两行，编号和摘要都一样。坏了、再读也读不懂的一行不让别的行跟着认不回来：
/// 一行一行给，读不懂的说是哪一次导出的第几条，由用的人告诉编辑。库一时读不成的照样报错。
pub fn comments(
    connection: &Connection,
    manuscript: ManuscriptId,
) -> Result<Vec<Listed>, ServiceError> {
    let mut query = connection.prepare_cached(COMMENTS).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    let mut all = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        all.push(Listed {
            entry: read(row),
            at: row.get::<_, Option<i64>>(15).ok().flatten(),
            number: row.get::<_, Option<String>>(16).ok().flatten(),
            place: row.get::<_, Option<u32>>(17).ok().flatten(),
        });
    }
    Ok(all)
}

fn read(row: &Row<'_>) -> Result<Entry, ServiceError> {
    let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
    let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
    let number: Option<u32> = row.get(3).map_err(unreadable)?;
    let comment = match number {
        Some(number) => Some(Comment {
            number,
            para_id: text(4)?,
            durable_id: text(5)?,
            code: text(6)?,
            signed_by: text(7)?,
            signed_at: row.get(8).map_err(unreadable)?,
            digest: row.get(9).map_err(unreadable)?,
        }),
        None => None,
    };
    Ok(Entry {
        mark: maybe(0)?.as_deref().map(parse).transpose()?,
        reply: maybe(1)?.as_deref().map(parse).transpose()?,
        paragraph: parse(&text(2)?)?,
        comment,
        quote: text(10)?,
        before: text(11)?,
        after: text(12)?,
        removed: maybe(13)?,
        inserted: maybe(14)?,
    })
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[ONE, ENTRIES, COMMENTS];

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use ai7_protocol::{
        ids::IntentId,
        ops::manuscript::{CommitEdit, EditChange, TextChange},
    };
    use ai7_store::{
        queue::{DataDir, Store},
        shelf::Shelf,
    };

    use super::*;
    use crate::{books, edit};

    fn book() -> (Arc<Store>, ManuscriptId) {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let manuscript = books::create(&shelf, "自拟", &["秋夜。".into()]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        (shelf.book(book), manuscript)
    }

    fn export(manuscript: ManuscriptId, at: i64) -> Export {
        Export {
            id: ExportId::random(),
            manuscript,
            round: Some(RoundId::random()),
            version: None,
            options: ExportOptions::default(),
            number: "0a1b".into(),
            at: Some(at),
        }
    }

    /// 一条批注、它下面的回复、一条建议、编辑直接改的一处字。
    fn rows() -> Vec<Entry> {
        let mark = Some(MarkId::random());
        let comment = |number: u32| Comment {
            number,
            para_id: format!("{number:08X}"),
            durable_id: format!("{number:08X}"),
            code: number.to_string(),
            signed_by: "编辑甲".into(),
            signed_at: 7,
            digest: vec![0, 255, number as u8],
        };
        let entry = Entry {
            mark,
            reply: None,
            paragraph: ParagraphId::random(),
            comment: Some(comment(1)),
            quote: "秋夜".into(),
            before: String::new(),
            after: "。".into(),
            removed: None,
            inserted: None,
        };
        vec![
            entry.clone(),
            Entry {
                reply: Some(ReplyId::random()),
                comment: Some(comment(2)),
                ..entry.clone()
            },
            Entry {
                mark: Some(MarkId::random()),
                comment: None,
                removed: Some("秋夜".into()),
                inserted: Some("春夜".into()),
                ..entry.clone()
            },
            Entry {
                mark: None,
                comment: None,
                removed: Some("秋".into()),
                ..entry
            },
        ]
    }

    #[test]
    fn an_export_is_read_back_as_it_was_written() {
        let (store, manuscript) = book();
        let (first, second) = (export(manuscript, 5), export(manuscript, 9));
        let (one, two) = (rows(), rows());
        // 后导的先记，读出来仍照时间排。
        for (export, rows) in [(&second, &two), (&first, &one)] {
            let (export, rows) = (export.clone(), rows.clone());
            store
                .run(move |write| record(write, &export, &rows))
                .unwrap();
        }
        let reader = store.read().unwrap();
        assert_eq!(get(&reader, first.id).unwrap(), Some(first.clone()));
        assert_eq!(entries(&reader, first.id).unwrap(), one);
        assert_eq!(get(&reader, ExportId::random()).unwrap(), None);
        let sent = [&one[..2], &two[..2]].concat();
        let listed = comments(&reader, manuscript).unwrap();
        // 每一行都带着是哪一次导出的第几条。
        assert!(
            listed
                .iter()
                .all(|one| one.at.is_some() && one.number.is_some())
        );
        let places: Vec<_> = listed.iter().map(|one| one.place).collect();
        assert!(places.iter().all(Option::is_some), "{places:?}");
        let read: Vec<Entry> = listed.into_iter().map(|one| one.entry.unwrap()).collect();
        assert_eq!(read, sent);
    }

    /// 文件写好、记账以前断了，或者答复丢了，都拿同一个号再来：账只有一笔，是最先记的那一笔。
    #[test]
    fn the_same_export_again_is_the_same_record() {
        let (store, manuscript) = book();
        let first = export(manuscript, 5);
        let rows = rows();
        let mut again = first.clone();
        again.at = Some(99);
        for export in [first.clone(), again] {
            let rows = rows.clone();
            let kept = store.run(move |write| record(write, &export, &rows));
            assert_eq!(kept.unwrap(), first);
        }
        assert_eq!(entries(&store.read().unwrap(), first.id).unwrap(), rows);
        // 后面的写入照常。
        let next = export(manuscript, 6);
        store.run(move |write| record(write, &next, &[])).unwrap();
    }

    fn versions_of(store: &Store, manuscript: ManuscriptId) -> Vec<versions::Version> {
        let mut reader = store.read().unwrap();
        let (page, _) = versions::page(&mut reader, manuscript, None).unwrap();
        page.items
    }

    /// 导出的是现在的稿件，账上就要说得出是哪一版：留一版，没有变过的不重复留；同一个号再来也不多留。
    #[test]
    fn what_went_out_is_kept_as_a_version_once() {
        let (store, manuscript) = book();
        let text = |version| {
            let mut reader = store.read().unwrap();
            subject(&mut reader, manuscript, version).unwrap()
        };
        let read = || {
            let seen = version(&store.read().unwrap(), None, Area::Text).unwrap();
            (text(None).paragraphs, seen)
        };
        let record = |export: &Export, (text, seen): &(Vec<Paragraph>, DataVersion)| {
            let (export, text, seen) = (export.clone(), text.clone(), *seen);
            store
                .run(move |write| record_current(write, &export, &[], &text, seen))
                .unwrap()
        };
        // 编辑把头一个字换掉。
        let retype = |words: &str| {
            let change = EditChange::Text(TextChange {
                paragraph: text(None).paragraphs[0].id,
                start: 0,
                end: 1,
                text: words.into(),
                before_anchors: false,
            });
            let edit = store.run(move |write| {
                let asked = CommitEdit {
                    manuscript,
                    base: version(write, None, Area::Text)?,
                    intent: IntentId::random(),
                    changes: vec![change.clone()],
                };
                let edited = edit::commit_edit(write, &asked)?;
                edit::log(write, &edited, &[])
            });
            edit.unwrap();
        };
        let now = read();
        let first = export(manuscript, 5);
        let kept = record(&first, &now);
        let all = versions_of(&store, manuscript);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].info.kind, VersionKind::BeforeExport);
        assert_eq!(kept.version, Some(all[0].info.id));
        assert_eq!(text(kept.version).paragraphs, now.0);
        assert_eq!(record(&first, &now), kept);

        // 编辑在写文件的时候又改过：留下的是写出去的那些字，不是现在的。和早先的一版一样，就记那一版。
        retype("春");
        let again = record(&export(manuscript, 6), &now);
        assert_eq!(again.version, kept.version);
        assert_eq!(versions_of(&store, manuscript).len(), 1);
        let changed = read();
        retype("冬");
        let second = record(&export(manuscript, 7), &changed);
        assert_ne!(second.version, kept.version);
        assert_eq!(text(second.version).paragraphs, changed.0);
        assert_eq!(changed.0[0].text, "春夜。");
        // 字一样，层级不一样，也是另一版。
        let mut level = changed;
        level.0[0].level = 1;
        let third = record(&export(manuscript, 8), &level);
        assert_ne!(third.version, second.version);
        assert_eq!(versions_of(&store, manuscript).len(), 3);
        let missing = subject(
            &mut store.read().unwrap(),
            manuscript,
            Some(VersionId::random()),
        );
        assert_eq!(
            missing.unwrap_err().kind,
            ErrorKind::NotFound(NotFound::Version)
        );
    }

    /// 中间有一行写不进，整笔都不在；再来还能记成。
    #[test]
    fn half_an_export_is_never_kept() {
        let (store, manuscript) = book();
        let export = export(manuscript, 5);
        let mut bad = rows();
        // 编辑直接改的字，去掉的和换上的都没有。
        bad[3].removed = None;
        let (first, rows) = (export.clone(), rows());
        assert!(store.run(move |write| record(write, &first, &bad)).is_err());
        assert_eq!(get(&store.read().unwrap(), export.id).unwrap(), None);
        let (again, good) = (export.clone(), rows.clone());
        store
            .run(move |write| record(write, &again, &good))
            .unwrap();
        assert_eq!(entries(&store.read().unwrap(), export.id).unwrap(), rows);

        let mut lost = export;
        lost.manuscript = ManuscriptId::random();
        let refused = store.run(move |write| record(write, &lost, &[]));
        let missing = ErrorKind::NotFound(NotFound::Manuscript);
        assert_eq!(refused.unwrap_err().kind, missing);
    }
}
