//! 一本书：稿件、稿次和版本、标记和处置、旧锁、简报、本书规则。
//!
//! 书库里的东西和导完的记号在一个事务里写，写不完就当这本书没有建过。书目上的作者、时间等在本社库，
//! 随后单独一步。

mod marks;
mod paragraphs;
mod rounds;

use std::path::PathBuf;

use ai7_manuscript::{
    books::{self, BookInfo, NewBook},
    paragraphs::Paragraph,
};
use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, ManuscriptId},
    message::Area,
};
use ai7_rules::{
    Kind, Layer, Rule, Source,
    briefs::{self, Brief, SaveBrief},
};
use ai7_store::{digest::Hash, not_written, queue::Write, shelf::Shelf, unreadable};
use rusqlite::params;
use serde_json::{Value, json};

use super::{
    ImportError, STAGE, Step, Tally, attempt, base, book_store, check,
    house::{self, save_rules, save_setting},
    map,
    old::{Old, Row, file_hash, hex},
};

const UNIT: &str = "core/book";

/// 导一本书时各处都要的东西。
struct Book<'a> {
    shelf: &'a Shelf,
    old: &'a Old,
    old_id: String,
    id: BookId,
    manuscript: ManuscriptId,
    /// 书稿在旧库里的号和它那条分支。没有书稿的书是空的。
    old_manuscript: Option<(String, String)>,
}

impl Book<'_> {
    fn source(&self) -> &str {
        &self.old.source
    }

    fn map(
        &self,
        write: &Write<'_>,
        table: &str,
        old: &str,
        new: &str,
    ) -> Result<(), ServiceError> {
        map::map(write, self.source(), table, old, new)
    }
}

/// 导第 `nth` 本。返回这本书是不是以前导过的。
pub(super) fn import(
    shelf: &Shelf,
    old: &Old,
    row: &Row,
    nth: u32,
    go_on: &mut dyn FnMut(Step) -> bool,
    tally: &mut Tally,
) -> Result<bool, ImportError> {
    let (Some(old_id), Some(title), false) = (row.get("book_id"), row.get("title"), row.broken)
    else {
        tally.lost("books", "这本书的书目读不出来", 1);
        return Ok(false);
    };
    let id: BookId = map::id(old.source.as_str(), "books", old_id);
    let manuscripts = old.rows(
        "manuscripts",
        "WHERE book_id = ?1 AND role = 'primary' ORDER BY created_at, manuscript_id",
        [old_id],
    )?;
    let old_manuscript = match manuscripts.first() {
        Some(first) => {
            let manuscript = first.text("manuscript_id");
            let branches = old.rows(
                "manuscript_branches",
                "WHERE manuscript_id = ?1 ORDER BY created_at, branch_id",
                [manuscript],
            )?;
            let branch = branches.first().map(|branch| branch.text("branch_id"));
            Some((manuscript.to_owned(), branch.unwrap_or_default().to_owned()))
        }
        None => None,
    };
    let book = Book {
        shelf,
        old,
        old_id: old_id.to_owned(),
        id,
        manuscript: match &old_manuscript {
            Some((manuscript, _)) => map::id(&old.source, "manuscripts", manuscript),
            None => map::id(&old.source, "books.manuscript", old_id),
        },
        old_manuscript,
    };

    let state = house::book_state(shelf, id)?;
    let reused = state.is_some();
    let written = match &state {
        Some(_) => {
            let store = book_store(shelf, id);
            let reader = store.read()?;
            let done = map::finished(&reader, book.source(), UNIT).map_err(unreadable)?;
            let Some(done) = done else {
                tally.lost("books", "新库里已经有一本同号的书，这一本没有导", 1);
                return Ok(true);
            };
            done
        }
        None => {
            let written = create(&book, row, title, nth, go_on)?;
            check(go_on(Step::BookWritten(nth)))?;
            written
        }
    };
    tally.add(written);
    if manuscripts.len() > 1 {
        tally.lost(
            "manuscripts",
            "一本书只认一部书稿，多出来的没有导",
            manuscripts.len() as u64 - 1,
        );
    }
    let removed = state.as_deref().is_some_and(|state| state != "ready");
    tally.add(catalog(&book, row, removed)?);
    check(go_on(Step::BookDone(nth)))?;
    Ok(reused)
}

/// 建书，连同书库里的全部内容。
fn create(
    book: &Book<'_>,
    row: &Row,
    title: &str,
    nth: u32,
    go_on: &mut dyn FnMut(Step) -> bool,
) -> Result<Tally, ImportError> {
    let mut tally = Tally::new(STAGE);
    let paragraphs = paragraphs::Blocks::read(book)?;
    let current = paragraphs.current(book, &mut tally)?;
    let sources = sources(book, &mut tally)?;
    // 第一稿的原件跟着建书一起放好。
    let first = rounds::first_source(book)?;
    let first = sources
        .iter()
        .find(|source| Some(&source.old_id) == first.as_ref())
        .or(sources.first());

    let new = NewBook {
        info: BookInfo {
            id: book.id,
            title: title.to_owned(),
            number: row.get("internal_number").map(str::to_owned),
            series: None,
            volume: None,
            stage: None,
        },
        manuscript: book.manuscript,
        paragraphs: &current,
        original: first.map(|source| source.file.as_path()),
    };
    let mut stopped = None;
    let done = books::create_with(book.shelf, &new, |write| {
        let filled =
            fill(book, write, &paragraphs, &current, &sources, &mut tally).and_then(|()| {
                map::finish(write, book.source(), UNIT, &tally)?;
                check(go_on(Step::BookFilled(nth)))
            });
        filled.map_err(|error| {
            stopped = Some(error);
            // 只为让这本书整个退掉，真正的原因在 `stopped` 里。
            ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
        })
    });
    match (stopped, done) {
        (Some(error), _) => Err(error),
        (None, Err(error)) => Err(error.into()),
        (None, Ok(())) => Ok(tally),
    }
}

/// 书库里的全部内容。次序有讲究：稿次在标记前面，标记要指着它；标记在锁和规则前面没有讲究。
fn fill(
    book: &Book<'_>,
    write: &mut Write<'_>,
    blocks: &paragraphs::Blocks,
    current: &[Paragraph],
    sources: &[Original],
    tally: &mut Tally,
) -> Result<(), ImportError> {
    add_sources(book, write, sources, tally)?;
    if let Some((old_manuscript, _)) = &book.old_manuscript {
        book.map(
            write,
            "manuscripts",
            old_manuscript,
            &book.manuscript.to_string(),
        )?;
        tally.took("manuscripts", 1);
        for row in book.old.rows(
            "manuscript_blocks",
            "WHERE manuscript_id = ?1",
            [old_manuscript],
        )? {
            let old = row.text("block_id");
            book.map(
                write,
                "manuscript_blocks",
                old,
                &blocks.id(book, old).to_string(),
            )?;
        }
        blocks.map_current(book, write, current)?;
        rounds::add(book, write, blocks, sources, tally)?;
        marks::add(book, write, blocks, current, tally)?;
        marks::locks(book, write, blocks, current, tally)?;
        blocks.seams(book, write)?;
        brief(book, write, tally)?;
    }
    rules(book, write, tally)?;
    Ok(())
}

/// 旧库里的一份原件。
struct Original {
    old_id: String,
    name: String,
    hash: Hash,
    file: PathBuf,
    converted: Option<(Hash, PathBuf)>,
    detail: Value,
    at: Option<i64>,
}

/// 原件文件，核过摘要。缺了、坏了是空的。
fn stored(book: &Book<'_>, digest: &str) -> Result<Option<(Hash, PathBuf)>, ImportError> {
    let objects = book
        .old
        .rows("content_objects", "WHERE object_digest = ?1", [digest])?;
    let Some(key) = objects.first().and_then(|row| row.get("relative_key")) else {
        return Ok(None);
    };
    // 库里记的相对位置，不许跳出原件副本。
    let inside = key
        .split('/')
        .all(|part| !part.is_empty() && part != ".." && !part.contains(['\\', ':']));
    if !inside {
        return Ok(None);
    }
    let file = book.old.preserved.join("objects").join(key);
    match file_hash(&file) {
        Ok(hash) if hex(&hash) == digest => Ok(Some((hash, file))),
        _ => Ok(None),
    }
}

/// 这本书的全部原件，包括没有成为稿次的。
fn sources(book: &Book<'_>, tally: &mut Tally) -> Result<Vec<Original>, ImportError> {
    let mut found = Vec::new();
    for row in book.old.rows(
        "source_versions",
        "WHERE book_id = ?1 ORDER BY created_at, source_version_id",
        [&book.old_id],
    )? {
        let old_id = row.text("source_version_id");
        let original = stored(book, row.text("object_digest"))?;
        let Some((hash, file)) = original.filter(|_| !row.broken) else {
            tally.lost("source_versions", "原件文件缺失或损坏", 1);
            continue;
        };
        let converted = match row.get("working_object_digest") {
            Some(digest) => {
                let converted = stored(book, digest)?;
                tally.note("有原件的转换稿缺失或损坏", u64::from(converted.is_none()));
                converted
            }
            None => None,
        };
        let related = |table: &str, drop: &[&str]| -> Result<Vec<Value>, ImportError> {
            Ok(book
                .old
                .rows(table, "WHERE source_version_id = ?1", [old_id])?
                .iter()
                .map(|row| Value::Object(row.without(drop)))
                .collect())
        };
        let name = row.text("display_name");
        found.push(Original {
            old_id: old_id.to_owned(),
            // 只要文件名，不带目录。
            name: name.rsplit(['/', '\\']).next().unwrap_or(name).to_owned(),
            hash,
            file,
            converted,
            detail: json!({
                "format": row.get("format"),
                "parser": row.get("parser_identity"),
                "converter": row.get("converter_identity"),
                "provenance": related(
                    "source_provenance",
                    &["provenance_id", "source_version_id"],
                )?,
                "imports": related(
                    "source_import_records",
                    &["retained_boundary_json", "named_non_effects_json", "record_digest"],
                )?,
            }),
            at: book.old.seconds(row.get("created_at")),
        });
    }
    Ok(found)
}

/// 放好原件文件，记下每一份。
fn add_sources(
    book: &Book<'_>,
    write: &mut Write<'_>,
    sources: &[Original],
    tally: &mut Tally,
) -> Result<(), ImportError> {
    for source in sources {
        books::keep_original(book.shelf, book.id, &source.file, &source.hash)?;
        if let Some((hash, file)) = &source.converted {
            books::keep_original(book.shelf, book.id, file, hash)?;
        }
        let id = map::new_id(book.source(), "source_versions", &source.old_id);
        let done = attempt(write, |write| {
            write
                .execute(
                    "INSERT INTO sources (id, original, converted, name, detail, at)
                     VALUES (?1, ?2, ?3, ?4, ?5, coalesce(?6, unixepoch()))",
                    params![
                        id,
                        source.hash,
                        source.converted.as_ref().map(|(hash, _)| hash),
                        source.name,
                        source.detail.to_string(),
                        source.at
                    ],
                )
                .map_err(not_written)?;
            book.map(write, "source_versions", &source.old_id, &id)
        })?;
        if done {
            tally.took("source_versions", 1);
        } else {
            tally.lost("source_versions", "写不进新库", 1);
        }
    }
    Ok(())
}

/// 本书简报：每一版依次写下，库里的来历就是历史。
fn brief(book: &Book<'_>, write: &mut Write<'_>, tally: &mut Tally) -> Result<(), ImportError> {
    let record = map::new_id(book.source(), "book_brief_versions", &book.old_id);
    let mut written = Vec::new();
    for row in book.old.rows(
        "book_brief_versions",
        "WHERE book_id = ?1 ORDER BY version",
        [&book.old_id],
    )? {
        let content = row.json("canonical_json");
        let fields = content
            .as_ref()
            .and_then(|content| content["fields"].as_object());
        let Some(fields) = fields.filter(|_| !row.broken) else {
            tally.lost("book_brief_versions", "这一版读不出来", 1);
            continue;
        };
        let mut more = fields.clone();
        let mut take = |key: &str| {
            let value = more.get(key)?.as_str()?.to_owned();
            more.remove(key);
            Some(value)
        };
        let (genre, protected_style, stage) =
            (take("genre"), take("protectedStyle"), take("stage"));
        let period = more.remove("period").unwrap_or_default();
        let brief = Brief {
            genre,
            period: period["background"].as_str().map(str::to_owned),
            register: period["scale"].as_str().map(str::to_owned),
            protected_style,
            stage,
            more,
            recorded_at: book.old.seconds(row.get("recorded_at")),
        };
        let done = attempt(write, |write| {
            let save = SaveBrief {
                base: base(write, Area::Rules)?,
                manuscript: book.manuscript,
                id: record.clone(),
                brief,
            };
            briefs::save(write, &save)
        })?;
        if done {
            written.push(row.text("version_id").to_owned());
        } else {
            tally.lost("book_brief_versions", "写不进新库", 1);
        }
    }
    for version in &written {
        book.map(write, "book_brief_versions", version, &record)?;
    }
    tally.took("book_brief_versions", written.len() as u64);
    Ok(())
}

/// 本书一层的规则：启用着的本书偏好，和最近一次带词表的本机检查里的术语。
fn rules(book: &Book<'_>, write: &mut Write<'_>, tally: &mut Tally) -> Result<(), ImportError> {
    let mut rules: Vec<(String, Rule)> = house::preference_lines(book.old)?
        .0
        .iter()
        .filter(|line| line.book.as_deref() == Some(book.old_id.as_str()))
        .map(|line| (line.old_id(), line.rule(book.source(), Layer::Book)))
        .collect();
    let runs = book.old.rows(
        "review_runs",
        "WHERE book_id = ?1 AND json_type(canonical_json, '$.localPlan.options.tables') = 'object'
         ORDER BY ordinal DESC LIMIT 1",
        [&book.old_id],
    )?;
    let content = runs.first().and_then(|run| run.json("canonical_json"));
    let terms = content
        .as_ref()
        .and_then(|content| content["localPlan"]["options"]["tables"]["bookTerms"].as_array());
    let mut unreadable = 0;
    for term in terms.into_iter().flatten() {
        let Some(preferred) = term["preferred"]
            .as_str()
            .filter(|one| !one.trim().is_empty())
        else {
            unreadable += 1;
            continue;
        };
        let variants = term["variants"].as_array().into_iter().flatten();
        let old_id = format!("term|{}|{preferred}", book.old_id);
        let kind = term["kind"].as_str().unwrap_or_default();
        rules.push((
            old_id.clone(),
            Rule {
                id: map::id(book.source(), "rules", &old_id),
                layer: Layer::Book,
                kind: Kind::Name,
                text: preferred.to_owned(),
                avoid: variants
                    .filter_map(|one| one.as_str().map(str::to_owned))
                    .collect(),
                note: None,
                topic: None,
                scope: None,
                applies_when: None,
                enabled: true,
                source: Source::Legacy {
                    what: format!("book-term:{kind}"),
                },
            },
        ));
    }
    let lost = save_rules(write, book.source(), &rules)?;
    tally.note("有本书规则或术语没能带过来", lost + unreadable);
    Ok(())
}

/// 本社库里这本书的那几样：书目时间、作者和责编、上次读到哪里。
fn catalog(book: &Book<'_>, row: &Row, removed: bool) -> Result<Tally, ImportError> {
    let unit = format!("core/catalog:{}", book.old_id);
    {
        let reader = book.shelf.library().read()?;
        if let Some(done) = map::finished(&reader, book.source(), &unit).map_err(unreadable)? {
            return Ok(done);
        }
    }
    let mut tally = Tally::new(STAGE);
    if removed {
        // 编辑在记下以前就删了这本书，不再往上写东西。
        tally.took("books", 1);
        return Ok(tally);
    }
    let created = book.old.seconds(row.get("created_at"));

    let mut credits = Vec::new();
    for version in book.old.rows(
        "book_people_versions",
        "WHERE book_id = ?1 ORDER BY version",
        [&book.old_id],
    )? {
        let (Some(authors), Some(editors), false) = (
            version.get("authors_text"),
            version.get("editors_text"),
            version.broken,
        ) else {
            tally.lost("book_people_versions", "这一版读不出来", 1);
            continue;
        };
        let mut detail = version.without(&[
            "book_id",
            "authors_text",
            "editors_text",
            "related_json",
            "canonical_json",
            "sha256",
        ]);
        detail.insert(
            "related".into(),
            version.json("related_json").unwrap_or_default(),
        );
        credits.push((
            version.text("version_id").to_owned(),
            authors.to_owned(),
            editors.to_owned(),
            Value::Object(detail).to_string(),
        ));
    }
    let position = position(book)?;

    let source = book.source().to_owned();
    let (id, old_id) = (book.id, book.old_id.clone());
    let record = map::new_id(&source, "book_people_versions", &old_id);
    let done = book.shelf.library().run(move |write| {
        let mut tally = tally.clone();
        let book = id.to_string();
        if let Some(created) = created {
            write
                .execute(
                    "UPDATE books SET created_at = ?2, touched_at = ?2 WHERE id = ?1",
                    params![book, created],
                )
                .map_err(not_written)?;
        }
        map::map(write, &source, "books", &old_id, &book)?;
        tally.took("books", 1);
        let mut written = Vec::new();
        for (version, authors, editors, detail) in &credits {
            let done = attempt(write, |write| {
                write
                    .execute(
                        "INSERT INTO book_credits (id, book, authors, editors, detail)
                         VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT (book) DO UPDATE SET authors = excluded.authors,
                             editors = excluded.editors, detail = excluded.detail",
                        params![record, book, authors, editors, detail],
                    )
                    .map(drop)
                    .map_err(not_written)
            })?;
            if done {
                written.push(version);
            } else {
                tally.lost("book_people_versions", "写不进新库", 1);
            }
        }
        for version in &written {
            map::map(write, &source, "book_people_versions", version, &record)?;
        }
        tally.took("book_people_versions", written.len() as u64);
        if let Some((revision, value)) = &position {
            let id = format!("view.position.{book}");
            let setting = (id.as_str(), value, true);
            save_setting(
                write,
                &source,
                "manuscript_entry_positions",
                revision,
                setting,
            )?;
        }
        write.touch(None, Area::Catalog)?;
        map::finish(write, &source, &unit, &tally)?;
        Ok(tally)
    })?;
    Ok(done)
}

/// 上次读到哪里。段落已经不在当前正文里的丢掉。
fn position(book: &Book<'_>) -> Result<Option<(String, Value)>, ImportError> {
    let Some((_, branch)) = &book.old_manuscript else {
        return Ok(None);
    };
    let rows = book.old.rows(
        "manuscript_entry_positions",
        "WHERE book_id = ?1 ORDER BY recorded_at DESC",
        [&book.old_id],
    )?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    let block = row.text("block_id");
    let there = book.old.rows(
        "working_blocks",
        "WHERE branch_id = ?1 AND block_id = ?2",
        [branch.as_str(), block],
    )?;
    let Some(text) = there.first().and_then(|row| row.get("text")) else {
        return Ok(None);
    };
    let at = row.int("grapheme").unwrap_or(0).max(0) as usize;
    let offset = ai7_text::clusters(text)
        .nth(at)
        .map_or_else(|| ai7_text::utf16_len(text), |one| one.start);
    let paragraph = map::new_id(book.source(), "manuscript_blocks", block);
    let key = format!("{}|{}", book.old_id, row.text("revision_id"));
    Ok(Some((
        key,
        json!({ "paragraph": paragraph, "offset": offset }),
    )))
}
