//! 一本书：稿件、稿次和版本、标记和处置、旧锁、简报、本书规则。
//!
//! 书库里的东西和导完的记号在一个事务里写，写不完就当这本书没有建过。书目上的作者、时间等在本社库，
//! 随后单独一步。

mod marks;
mod paragraphs;
mod rounds;

use std::{fs, io, path::PathBuf};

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
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

use super::{
    Alive, ImportError, STAGE, Step, Tally, attempt, base, book_store, check,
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
    alive: Alive<'a>,
}

impl Book<'_> {
    /// 一本书做到一半要不要停。停下时事务整个退掉。
    fn tick(&self) -> Result<(), ImportError> {
        check((self.alive)())
    }

    fn branch(&self) -> &str {
        self.old_manuscript
            .as_ref()
            .map_or("", |(_, branch)| branch)
    }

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

/// 导第 `nth` 本。
pub(super) fn import(
    shelf: &Shelf,
    old: &Old,
    row: &Row,
    nth: u32,
    go_on: &mut dyn FnMut(Step) -> bool,
    alive: Alive<'_>,
    tally: &mut Tally,
) -> Result<(), ImportError> {
    check(alive())?;
    let (Some(old_id), Some(title), false) = (row.get("book_id"), row.get("title"), row.broken)
    else {
        tally.lost("books", "这本书的书目读不出来", 1);
        return Ok(());
    };
    let id: BookId = map::id(old.source.as_str(), "books", old_id);
    // 这本书整个导完过：照那时记的数，新库里一样也不再写。编辑改过的、删掉的都保持原样。
    let unit = format!("core/catalog:{old_id}");
    let finished = {
        let reader = shelf.library().read()?;
        map::finished(&reader, &old.source, &unit).map_err(unreadable)?
    };
    if let Some(done) = finished {
        tally.add(done);
        return check(go_on(Step::BookDone(nth)));
    }
    let state = house::book_state(shelf, id)?;
    match state.as_deref() {
        // 建到一半的书要等重启时收拾，现在认它导过了会漏掉整本。
        Some("preparing") => return Err(ImportError::unfinished_book()),
        None if house::book_deleted(shelf, id)? => {
            tally.kept("books", "这本书在新版里删掉了，没有再建", 1);
            return Ok(());
        }
        _ => {}
    }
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
            None => map::own_id(&old.source, "bookless-manuscript", old_id),
        },
        old_manuscript,
        alive,
    };

    let mut written = match &state {
        Some(_) => {
            let store = book_store(shelf, id);
            let reader = store.read()?;
            let done = map::finished(&reader, book.source(), UNIT).map_err(unreadable)?;
            let Some(done) = done else {
                tally.lost("books", "新库里已经有一本同号的书，这一本没有导", 1);
                return Ok(());
            };
            done
        }
        None => {
            let written = create(&book, row, title, nth, go_on)?;
            check(go_on(Step::BookWritten(nth)))?;
            written
        }
    };
    if manuscripts.len() > 1 {
        written.lost(
            "manuscripts",
            "一本书只认一部书稿，多出来的没有导",
            manuscripts.len() as u64 - 1,
        );
    }
    let removed = state.as_deref().is_some_and(|state| state != "ready");
    tally.add(catalog(&book, row, &unit, removed, written)?);
    check(go_on(Step::BookDone(nth)))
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
    tally.counted_on(&book.old.snapshot);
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
    book.tick()?;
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
        for branch in book.old.rows(
            "manuscript_branches",
            "WHERE branch_id = ?1",
            [book.branch()],
        )? {
            tally.merged("manuscript_branches", &branch.key());
        }
        for row in book.old.rows(
            "manuscript_blocks",
            "WHERE manuscript_id = ?1",
            [old_manuscript],
        )? {
            tally.merged("manuscript_blocks", &row.key());
            let old = row.text("block_id");
            book.tick()?;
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
        blocks.seams(book, write, current, tally)?;
    }
    brief(book, write, tally)?;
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
    /// 这一份带着走的旧记录：表名和行指纹。
    with: Vec<(&'static str, String)>,
}

/// 原件文件，核过摘要。缺了、坏了是空的；读磁盘本身出错照常报。
fn stored(book: &Book<'_>, digest: &str) -> Result<Option<(Hash, PathBuf, String)>, ImportError> {
    let objects = book
        .old
        .rows("content_objects", "WHERE object_digest = ?1", [digest])?;
    let Some((key, row)) = objects
        .first()
        .and_then(|row| Some((row.get("relative_key")?, row.key())))
    else {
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
    // 地址指着目录、或者根本不是能用的文件名：和缺了一样，只丢这一条。
    match fs::metadata(&file) {
        Ok(found) if found.is_file() => {}
        Ok(_) => return Ok(None),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound
                    | io::ErrorKind::NotADirectory
                    | io::ErrorKind::InvalidFilename
                    | io::ErrorKind::InvalidInput
            ) =>
        {
            return Ok(None);
        }
        Err(error) => return Err(ImportError::files(error)),
    }
    match file_hash(&file, book.alive) {
        Ok(hash) if hex(&hash) == digest => Ok(Some((hash, file, row))),
        Ok(_) => Ok(None),
        Err(error) => Err(ImportError::files(error)),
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
        book.tick()?;
        let old_id = row.text("source_version_id");
        let original = stored(book, row.text("object_digest"))?;
        let Some((hash, file, object)) = original.filter(|_| !row.broken) else {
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
        let mut with = vec![("content_objects", object)];
        if let Some((.., object)) = &converted {
            with.push(("content_objects", object.clone()));
        }
        let mut related = |table: &'static str, drop: &[&str]| -> Result<Vec<Value>, ImportError> {
            let rows = book
                .old
                .rows(table, "WHERE source_version_id = ?1", [old_id])?;
            with.extend(rows.iter().map(|row| (table, row.key())));
            Ok(rows
                .iter()
                .map(|row| Value::Object(row.without(drop)))
                .collect())
        };
        let provenance = related("source_provenance", &["provenance_id", "source_version_id"])?;
        let imports = related(
            "source_import_records",
            &[
                "retained_boundary_json",
                "named_non_effects_json",
                "record_digest",
            ],
        )?;
        let name = row.text("display_name");
        found.push(Original {
            old_id: old_id.to_owned(),
            // 只要文件名，不带目录。
            name: name.rsplit(['/', '\\']).next().unwrap_or(name).to_owned(),
            hash,
            file,
            converted: converted.map(|(hash, file, _)| (hash, file)),
            detail: json!({
                "format": row.get("format"),
                "parser": row.get("parser_identity"),
                "converter": row.get("converter_identity"),
                "provenance": provenance,
                "imports": imports,
            }),
            at: book.old.seconds(row.get("created_at")),
            with,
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
        book.tick()?;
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
            for (table, row) in &source.with {
                tally.merged(table, row);
            }
        } else {
            tally.lost("source_versions", "写不进新库", 1);
        }
    }
    Ok(())
}

fn scale_words(code: &str) -> &str {
    match code {
        "original" => "原貌保留",
        "light" => "轻度规范",
        "contemporary" => "当代标准",
        other => other,
    }
}

fn stage_words(code: &str) -> &str {
    match code {
        "first-review" => "初审",
        "structure" => "结构调整",
        "line-edit" => "精编",
        "proof" => "校样",
        other => other,
    }
}

/// 本书简报：每一版依次写下，库里的来历就是历史。
fn brief(book: &Book<'_>, write: &mut Write<'_>, tally: &mut Tally) -> Result<(), ImportError> {
    let record = map::derived(book.source(), "briefs", &book.old_id);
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
        // 旧版存的是代号，换成编辑当时看到的字。规范程度和语体是两回事。
        if let Some(scale) = period["scale"].as_str() {
            more.insert("规范程度".into(), scale_words(scale).into());
        }
        for person in more
            .get_mut("people")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            let role = match person["field"].as_str() {
                Some("authors") => "作者",
                Some("editors") => "责编",
                _ => continue,
            };
            person["field"] = role.into();
        }
        let brief = Brief {
            genre,
            period: period["background"].as_str().map(str::to_owned),
            register: None,
            protected_style,
            stage: stage.map(|stage| stage_words(&stage).to_owned()),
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
    // 旧库没有约束这一列一定是 JSON：读不出来的那几条单独略过。
    let runs = book.old.rows(
        "review_runs",
        "WHERE book_id = ?1 AND CASE WHEN json_valid(canonical_json)
             THEN json_type(canonical_json, '$.localPlan.options.tables') = 'object' ELSE 0 END
         ORDER BY ordinal DESC LIMIT 1",
        [&book.old_id],
    )?;
    let invalid = book.old.rows(
        "review_runs",
        "WHERE book_id = ?1 AND NOT coalesce(json_valid(canonical_json), 0)",
        [&book.old_id],
    )?;
    tally.note(
        "有审阅记录读不出来，里面如果有本书术语，没有带过来",
        invalid.len() as u64,
    );
    let content = runs.first().and_then(|run| run.json("canonical_json"));
    let terms = content
        .as_ref()
        .and_then(|content| content["localPlan"]["options"]["tables"]["bookTerms"].as_array());
    if let (Some(run), Some(terms)) = (runs.first(), terms)
        && !terms.is_empty()
    {
        tally.merged("review_runs", &run.key());
    }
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
///
/// `tally` 是书库那一步记的数，和这里的并在一起记下：下次照它报，不再读这本书。
fn catalog(
    book: &Book<'_>,
    row: &Row,
    unit: &str,
    removed: bool,
    mut tally: Tally,
) -> Result<Tally, ImportError> {
    let source = book.source().to_owned();
    let unit = unit.to_owned();
    if removed {
        // 编辑在记下以前就删了这本书，不再往上写东西。
        tally.took("books", 1);
        return Ok(book.shelf.library().run(move |write| {
            map::finish(write, &source, &unit, &tally)?;
            Ok(tally.clone())
        })?);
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
    let position = position(book, &mut tally)?;

    for row in position.iter().flat_map(|(.., used)| used) {
        tally.merged("manuscript_entry_positions", row);
    }
    let (id, old_id) = (book.id, book.old_id.clone());
    let record = map::derived(&source, "book_credits", &old_id);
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
        // 书建好以后、这一步做完以前，编辑可能已经自己填了。
        let filled = write
            .query_row(
                "SELECT 1 FROM book_credits WHERE book = ?1",
                [&book],
                |_| Ok(()),
            )
            .optional()
            .map_err(not_written)?
            .is_some();
        if filled && !credits.is_empty() {
            tally.kept(
                "book_people_versions",
                "新版里已经填了作者和责编，保持原样",
                credits.len() as u64,
            );
        }
        for (version, authors, editors, detail) in credits.iter().filter(|_| !filled) {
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
        if let Some((revision, value, _)) = &position {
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

/// 上次读到哪里：设置的旧号、值，和用到的旧记录。段落已经不在当前正文里的丢掉。
fn position(
    book: &Book<'_>,
    tally: &mut Tally,
) -> Result<Option<(String, Value, Vec<String>)>, ImportError> {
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
        tally.aside(
            "manuscript_entry_positions",
            "上次读到的那一段已经不在正文里",
            &row.key(),
        );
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
        vec![row.key()],
    )))
}
