//! 版本和稿次。旧版的每一个版本存成一个版本；作者交来、改变了稿件的那些同时记成一稿。

use std::collections::{BTreeMap, HashMap, HashSet};

use ai7_manuscript::{
    paragraphs::{Paragraph, Part},
    versions::{
        self, Content, NewVersion, VersionInfo, VersionKind,
        rounds::{self, NewRound, Origin, RoundInfo},
    },
};
use ai7_protocol::{
    ids::{ParagraphId, RoundId, VersionId},
    message::Area,
};
use ai7_store::{not_written, queue::Write};
use rusqlite::params;
use serde_json::{Map, Value, json};

use super::{Book, ImportError, Original, Tally, attempt, base, map, paragraphs::Blocks};
use crate::core::old::Row;

/// 一次收稿：首次导入或返稿。
struct Record {
    table: &'static str,
    id: String,
    row: Row,
}

/// 按收到的先后。
fn records(book: &Book<'_>) -> Result<Vec<Record>, ImportError> {
    let Some((manuscript, _)) = &book.old_manuscript else {
        return Ok(Vec::new());
    };
    let mut found = Vec::new();
    for (table, key) in [
        ("manuscript_import_records", "import_record_id"),
        ("manuscript_reimport_records", "reimport_record_id"),
    ] {
        for row in book
            .old
            .rows(table, "WHERE manuscript_id = ?1", [manuscript])?
        {
            found.push(Record {
                table,
                id: row.text(key).to_owned(),
                row,
            });
        }
    }
    found.sort_by(|a, b| {
        (a.row.text("imported_at"), &a.id).cmp(&(b.row.text("imported_at"), &b.id))
    });
    Ok(found)
}

pub(super) fn first_source(book: &Book<'_>) -> Result<Option<String>, ImportError> {
    Ok(records(book)?
        .first()
        .and_then(|record| record.row.get("source_version_id"))
        .map(str::to_owned))
}

/// 稿次在新库里的号，按它产生的版本找。
pub(super) fn rounds_by_revision(book: &Book<'_>) -> Result<HashMap<String, RoundId>, ImportError> {
    let mut found = HashMap::new();
    for record in records(book)? {
        if let Some(revision) = record.row.get("resulting_revision_id") {
            let id = map::id(book.source(), record.table, &record.id);
            found.entry(revision.to_owned()).or_insert(id);
        }
    }
    Ok(found)
}

pub(super) fn add(
    book: &Book<'_>,
    write: &mut Write<'_>,
    blocks: &Blocks,
    sources: &[Original],
    tally: &mut Tally,
) -> Result<(), ImportError> {
    let Some((manuscript, _)) = &book.old_manuscript else {
        return Ok(());
    };
    let kept: HashSet<&str> = sources
        .iter()
        .map(|source| source.old_id.as_str())
        .collect();
    let records = records(book)?;
    // 收稿的先后决定第几稿。
    let mut rounds_of: HashMap<&str, (u32, &Record)> = HashMap::new();
    let mut number = 0;
    for record in &records {
        match record.row.get("resulting_revision_id") {
            Some(revision) if !rounds_of.contains_key(revision) => {
                number += 1;
                rounds_of.insert(revision, (number, record));
            }
            _ => {}
        }
    }

    let revisions = book.old.rows(
        "manuscript_revisions",
        "WHERE manuscript_id = ?1 ORDER BY ordinal, revision_id",
        [manuscript],
    )?;
    let mut done_records = HashSet::new();
    for revision in &revisions {
        let old_id = revision.text("revision_id");
        let id: VersionId = map::id(book.source(), "manuscript_revisions", old_id);
        let content = content(book, blocks, old_id, tally)?;
        let milestones = book.old.rows(
            "milestone_versions",
            "WHERE revision_id = ?1 ORDER BY created_at, milestone_id",
            [old_id],
        )?;
        let (first, others) = match milestones.split_first() {
            Some((first, others)) => (Some(first), others),
            None => (None, &[][..]),
        };
        let previous: Option<VersionId> = revision
            .get("parent_revision_id")
            .map(|parent| map::id(book.source(), "manuscript_revisions", parent));
        let created_at = book.old.seconds(revision.get("created_at"));
        let mark = first.map(|one| milestone(book, one)).transpose()?;

        let round = rounds_of.get(old_id);
        let done = match round {
            Some(&(number, record)) => {
                let new = round_of(book, blocks, record, number, id, old_id, &content)?;
                let source = new_source(&new_source_id(book, record), &kept, record);
                attempt(write, |write| {
                    let mut new = new.clone();
                    new.base = base(write, Area::Versions)?;
                    let round = new.info.id.to_string();
                    rounds::add(write, &new)?;
                    if let Some(source) = &source {
                        write
                            .execute(
                                "UPDATE rounds SET source = ?2 WHERE id = ?1",
                                params![round, source],
                            )
                            .map_err(not_written)?;
                    }
                    if let Some((name, note, detail)) = &mark {
                        write
                            .execute(
                                "UPDATE versions SET name = ?2, note = ?3, detail = ?4
                                 WHERE id = ?1",
                                params![id.to_string(), name, note, detail.to_string()],
                            )
                            .map_err(not_written)?;
                    }
                    write
                        .execute(
                            "UPDATE versions SET previous = ?2 WHERE id = ?1",
                            params![id.to_string(), previous.map(|one| one.to_string())],
                        )
                        .map_err(not_written)?;
                    book.map(write, record.table, &record.id, &round)
                })?
            }
            None => {
                let (name, note, detail) = mark.clone().unwrap_or_else(|| {
                    (
                        revision.text("revision_label").to_owned(),
                        None,
                        Map::new().into(),
                    )
                });
                attempt(write, |write| {
                    save(
                        book, write, id, name, note, previous, detail, &content, created_at,
                    )
                })?
            }
        };
        if !done {
            tally.lost("manuscript_revisions", "这个版本写不进新库", 1);
            continue;
        }
        book.map(write, "manuscript_revisions", old_id, &id.to_string())?;
        tally.took("manuscript_revisions", 1);
        tally.took("manuscript_block_versions", content.len() as u64);
        if let Some((_, record)) = round {
            tally.took(record.table, 1);
            done_records.insert(record.id.as_str());
        }
        if let Some(first) = first {
            book.map(
                write,
                "milestone_versions",
                first.text("milestone_id"),
                &id.to_string(),
            )?;
            tally.took("milestone_versions", 1);
        }
        // 同一个版本上的第二个里程碑另存一版，内容相同的段落只占一份。
        for other in others {
            let old = other.text("milestone_id");
            let own: VersionId = map::id(book.source(), "milestone_versions", old);
            let (name, note, detail) = milestone(book, other)?;
            let done = attempt(write, |write| {
                let at = book.old.seconds(other.get("created_at"));
                save(book, write, own, name, note, Some(id), detail, &content, at)?;
                book.map(write, "milestone_versions", old, &own.to_string())
            })?;
            if done {
                tally.took("milestone_versions", 1);
            } else {
                tally.lost("milestone_versions", "写不进新库", 1);
            }
        }
    }
    // 和上一稿一样、没有产生版本的返稿：原件已经登记，记录指到原件上。
    for record in &records {
        if done_records.contains(record.id.as_str())
            || record.row.get("resulting_revision_id").is_some()
        {
            continue;
        }
        match new_source(&new_source_id(book, record), &kept, record) {
            Some(source) => {
                book.map(write, record.table, &record.id, &source)?;
                tally.took(record.table, 1);
                tally.note("有返稿和上一稿没有差别，只登记了原件，没有算成一稿", 1);
            }
            None => tally.lost(record.table, "原件文件缺失或损坏", 1),
        }
    }
    Ok(())
}

fn new_source_id(book: &Book<'_>, record: &Record) -> String {
    map::new_id(
        book.source(),
        "source_versions",
        record.row.text("source_version_id"),
    )
}

/// 这次收稿的原件在新库里的号；原件没有带过来是空的。
fn new_source(id: &str, kept: &HashSet<&str>, record: &Record) -> Option<String> {
    kept.contains(record.row.text("source_version_id"))
        .then(|| id.to_owned())
}

#[allow(clippy::too_many_arguments)]
fn save(
    book: &Book<'_>,
    write: &mut Write<'_>,
    id: VersionId,
    name: String,
    note: Option<String>,
    previous: Option<VersionId>,
    detail: Value,
    content: &[Paragraph],
    created_at: Option<i64>,
) -> Result<(), ai7_protocol::error::ServiceError> {
    let new = NewVersion {
        manuscript: book.manuscript,
        base: base(write, Area::Versions)?,
        info: VersionInfo {
            id,
            kind: VersionKind::Milestone,
            name,
            note,
            previous,
            round: None,
            detail: match detail {
                Value::Object(detail) => detail,
                _ => Map::new(),
            },
        },
        content: Content::Given(content.to_vec()),
        created_at,
    };
    versions::save(write, &new)
}

/// 版本里的段。
fn content(
    book: &Book<'_>,
    blocks: &Blocks,
    revision: &str,
    tally: &mut Tally,
) -> Result<Vec<Paragraph>, ImportError> {
    let rows = book.old.rows(
        "manuscript_block_versions",
        "WHERE revision_id = ?1 ORDER BY position",
        [revision],
    )?;
    let found: Vec<_> = rows
        .iter()
        .filter_map(|row| blocks.paragraph(book, row))
        .collect();
    let lost = (rows.len() - found.len()) as u64;
    if lost > 0 {
        tally.lost("manuscript_block_versions", "这一段读不出来", lost);
    }
    Ok(found)
}

/// 里程碑给版本起的名字、说明，和谁在什么时候签过。
fn milestone(book: &Book<'_>, row: &Row) -> Result<(String, Option<String>, Value), ImportError> {
    let id = row.text("milestone_id");
    let signed = book
        .old
        .rows("milestone_signoff_records", "WHERE milestone_id = ?1", [id])?;
    let signed = signed.first().map(|signed| {
        json!({
            "actor": signed.get("actor"),
            "signed_at": book.old.seconds(signed.get("signed_at")),
            "label": signed.get("label"),
            "stated_next_use": signed.get("stated_next_use"),
        })
    });
    let detail = json!({
        "milestone": {
            "id": id,
            "purpose": row.get("purpose"),
            "actor": row.get("actor"),
            "created_at": book.old.seconds(row.get("created_at")),
            "signoff": signed,
        }
    });
    Ok((
        row.text("label").to_owned(),
        row.get("note").map(str::to_owned),
        detail,
    ))
}

/// 一稿。依据版本在写的时候填。
#[allow(clippy::too_many_arguments)]
fn round_of(
    book: &Book<'_>,
    blocks: &Blocks,
    record: &Record,
    number: u32,
    version: VersionId,
    revision: &str,
    content: &[Paragraph],
) -> Result<NewRound, ImportError> {
    let review = record.row.text("fidelity_review_id");
    let related = |table: &str| -> Result<Vec<Value>, ImportError> {
        Ok(book
            .old
            .rows(table, "WHERE fidelity_review_id = ?1", [review])?
            .iter()
            .map(|row| Value::Object(row.without(&["fidelity_review_id", "book_id"])))
            .collect())
    };
    let reading = book.old.rows(
        "word_revision_imports",
        "WHERE revision_id = ?1",
        [revision],
    )?;
    let report = json!({
        "record": record.row.without(&[
            "book_id", "manuscript_id", "branch_id", "commit_id", "record_digest",
            "comparison_digest", "resolution_digest",
        ]),
        "fidelity": related("import_fidelity_reviews")?,
        "categories": related("import_fidelity_categories")?,
        "choices": related("import_fidelity_choices")?,
        "accepted_losses": related("import_degradation_decisions")?,
        "tracked_changes_read_as": reading.first().and_then(|row| row.get("mode")),
    });
    let new = NewRound {
        manuscript: book.manuscript,
        // 写的时候换成当时的版本。
        base: ai7_protocol::message::DataVersion(0),
        info: RoundInfo {
            id: map::id(book.source(), record.table, &record.id),
            name: None,
            source: None,
            version,
            report: match report {
                Value::Object(report) => report,
                _ => Map::new(),
            },
        },
        number: Some(number),
        content: Content::Given(content.to_vec()),
        received_at: book.old.seconds(record.row.get("imported_at")),
        origins: origins(book, blocks, revision, content)?,
    };
    Ok(new)
}

/// Word 原件里第几段是哪一段，导出时靠它只换改过的段。
fn origins(
    book: &Book<'_>,
    blocks: &Blocks,
    revision: &str,
    content: &[Paragraph],
) -> Result<Vec<Origin>, ImportError> {
    let rows = |table: &str, order: &str| {
        book.old.rows(
            table,
            &format!("WHERE revision_id = ?1 {order}"),
            [revision],
        )
    };
    // 段落到原件里的位置。后写的盖掉先写的：拆段记录最细。
    let mut placed: HashMap<ParagraphId, (String, u32, Option<String>)> = HashMap::new();
    for row in rows(
        "word_manuscript_source_segments",
        "ORDER BY segment_ordinal DESC",
    )? {
        let content = row.json("canonical_json").unwrap_or_default();
        let fragment = &content["fragment"];
        let part = match fragment["part"].as_str() {
            Some("word/document.xml") => "body",
            Some("word/footnotes.xml") => "footnote",
            Some("word/endnotes.xml") => "endnote",
            _ => continue,
        };
        if let Some(number) = fragment["paragraphIndex"].as_u64() {
            let id = blocks.id(book, row.text("block_id"));
            placed.insert(id, (part.to_owned(), number as u32, None));
        }
    }
    for row in rows("manuscript_block_sources", "")? {
        let id = blocks.id(book, row.text("block_id"));
        let at = match (row.int("box_ordinal"), row.int("box_paragraph_ordinal")) {
            (Some(text_box), Some(number)) => (format!("textbox:{text_box}"), number),
            _ => (
                "body".to_owned(),
                row.int("source_paragraph_index").unwrap_or_default(),
            ),
        };
        placed.insert(id, (at.0, at.1 as u32, None));
    }
    for row in rows("manuscript_note_sources", "")? {
        let id = blocks.id(book, row.text("block_id"));
        let number = row.int("note_ordinal").unwrap_or_default() as u32;
        placed.insert(id, (row.text("note_part").to_owned(), number, None));
    }
    for row in rows("manuscript_import_lineage", "")? {
        let id = blocks.id(book, row.text("block_id"));
        let number = row.int("source_paragraph_index").unwrap_or_default() as u32;
        let method = Some(row.text("method").to_owned());
        placed.insert(id, ("body".to_owned(), number, method));
    }

    // 同一段原文拆成几段的，按在稿件里的先后编号。
    let mut pieces: BTreeMap<(String, u32), (u32, u32)> = BTreeMap::new();
    let mut origins = Vec::new();
    for paragraph in content {
        let Some((part, number, method)) = placed.get(&paragraph.id) else {
            continue;
        };
        if paragraph.part != Part::Body && part == "body" {
            continue;
        }
        let (piece, starts_at) = pieces.entry((part.clone(), *number)).or_insert((0, 0));
        *piece += 1;
        origins.push(Origin {
            part: part.clone(),
            number: *number,
            piece: *piece,
            starts_at: *starts_at,
            paragraph: paragraph.id,
        });
        // 拆在软回车上的，两截之间空着那一个。
        let gap = u32::from(method.as_deref() == Some("soft-break"));
        *starts_at += ai7_text::utf16_len(&paragraph.text) + gap;
    }
    Ok(origins)
}
