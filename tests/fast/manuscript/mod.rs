//! 书、段落、稿次和版本的读写：过期不覆盖，存下的不走样，坏一条只少一条。

use std::{
    path::PathBuf,
    sync::{Arc, mpsc},
};

use ai7_manuscript::{
    books::{self, BookInfo, ChangeBook, NewBook, Stage},
    edit,
    paragraphs::{self, ChangeParagraphs, Chapter, Paragraph, ParagraphChange, Part},
    versions::{
        self, Content, NewVersion, VersionInfo, VersionKind,
        rounds::{self, NewRound, Origin, RoundInfo, Source},
    },
};
use ai7_protocol::{
    error::*,
    frame::{self, FrameDecoder, HEADER_BYTES, MAX_FRAME_BYTES},
    ids::*,
    message::{Area, DataVersion, Outcome, ServerMessage, ServiceResponse, WriteReceipt},
    ops::{
        ReadData,
        library::{self, ReadBooks},
        manuscript::{
            Anchor, Anchored, CommitEdit, EditChange, ReadParagraphs, TableCell, TextChange,
        },
    },
};
use ai7_store::{
    not_written,
    queue::{DataDir, Request, Store, Write},
    shelf::Shelf,
};
use rusqlite::Connection;
use serde_json::{Map, Value};

pub struct Fixture {
    pub path: PathBuf,
    pub shelf: Shelf,
    pub book: Arc<Store>,
    pub id: BookId,
    pub manuscript: ManuscriptId,
}

impl Fixture {
    pub fn new(paragraphs: &[Paragraph]) -> Self {
        Self::with(paragraphs, |_, _| Ok(()))
    }

    /// 建书时在同一个事务里再做 `more`，和导入一样。
    pub fn with(
        paragraphs: &[Paragraph],
        more: impl FnOnce(&mut Write<'_>, ManuscriptId) -> Result<(), ServiceError>,
    ) -> Self {
        let path = ai7_tests::new_data_dir();
        let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
        let (id, manuscript) = (BookId::random(), ManuscriptId::random());
        let new = NewBook {
            info: BookInfo {
                id,
                title: "自拟".into(),
                number: None,
                series: None,
                volume: None,
                stage: None,
            },
            manuscript,
            paragraphs,
            original: None,
        };
        books::create_with(&shelf, &new, |write| more(write, manuscript)).unwrap();
        Self {
            book: shelf.book(id),
            path,
            shelf,
            id,
            manuscript,
        }
    }

    pub fn change(
        &self,
        base: u64,
        changes: Vec<ParagraphChange>,
    ) -> Result<WriteReceipt, ServiceError> {
        let change = ChangeParagraphs {
            manuscript: self.manuscript,
            base: DataVersion(base),
            changes,
        };
        submit!(&self.book, WriteId::random(), change, paragraphs::change)
    }

    fn all(&self, part: Part) -> (Vec<Paragraph>, DataVersion) {
        let mut reader = self.book.read().unwrap();
        let (page, version) = paragraphs::page(&mut reader, self.manuscript, part, None).unwrap();
        assert_eq!((page.unreadable, page.next), (vec![], None));
        (page.items, version)
    }

    pub fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        let done = self
            .book
            .run(move |write| write.execute_batch(&sql).map_err(not_written));
        done.unwrap();
    }
}

/// 照服务的样子带写号写一次，等回执：`submit!(库, 写号, 参数, 写函数)`。
macro_rules! submit {
    ($store:expr, $id:expr, $op:expr, $change:path $(,)?) => {{
        let op = $op;
        let params = serde_json::to_value(&op).unwrap();
        $crate::manuscript::send($store, $id, params, move |write| {
            $change(write, &op).map(drop)
        })
    }};
}
pub(crate) use submit;

pub fn send(
    store: &Store,
    write_id: WriteId,
    op: Value,
    change: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
) -> Result<WriteReceipt, ServiceError> {
    let (tell, told) = mpsc::channel();
    store.write(Request {
        write_id,
        op: &op,
        claim: Box::new(|| true),
        change: Box::new(change),
        done: Box::new(move |done| tell.send(done).unwrap()),
    });
    let done = told.recv().unwrap()?;
    Ok(done.receipt.expect("带写号的都有回执"))
}

pub fn stale(area: Area, base: u64, current: u64) -> ErrorKind {
    ErrorKind::EditStale(EditStale::of(area, DataVersion(base), DataVersion(current)))
}

/// 有前言、两章、层级、格式和脚注的一部稿件。
fn manuscript() -> Vec<Paragraph> {
    let chapter = |title: Option<&str>| {
        Some(Chapter {
            id: ChapterId::random(),
            title: title.map(Into::into),
        })
    };
    vec![
        Paragraph::body("前言里的一段。"),
        Paragraph {
            level: 1,
            chapter: chapter(None),
            ..Paragraph::body("第一章\u{3000}秋夜")
        },
        Paragraph {
            attrs: r#"{"style":"正文","notes":[{"at":3}]}"#.into(),
            ..Paragraph::body("𠮷田说：“不去。”e\u{301}")
        },
        Paragraph {
            level: 1,
            chapter: chapter(Some("雪")),
            ..Paragraph::body("第二章")
        },
        Paragraph::body(""),
        Paragraph {
            part: Part::Footnote,
            ..Paragraph::body("脚注一。")
        },
    ]
}

fn texts(paragraphs: &[Paragraph]) -> Vec<&str> {
    paragraphs.iter().map(|one| one.text.as_str()).collect()
}

#[test]
fn what_goes_in_comes_out_unchanged() {
    let all = manuscript();
    let fixture = Fixture::new(&all);
    assert_eq!(fixture.all(Part::Body), (all[..5].to_vec(), DataVersion(1)));
    assert_eq!(fixture.all(Part::Footnote).0, all[5..]);
    let library = fixture.shelf.library().read().unwrap();
    let book = books::get(&library, fixture.id).unwrap();
    // 脚注不算字数。
    let characters: usize = all[..5].iter().map(|one| one.text.chars().count()).sum();
    assert_eq!(book.summary.characters, Some(characters as u32));
    assert_eq!(book.summary.paragraphs, Some(5));
}

#[test]
fn a_write_returns_the_new_version_and_a_late_one_changes_nothing() {
    let fixture = Fixture::new(&[Paragraph::body("秋夜")]);
    let paragraph = fixture.all(Part::Body).0.remove(0);
    let edit = |text: &str| {
        vec![ParagraphChange::Replace(Paragraph {
            text: text.into(),
            ..paragraph.clone()
        })]
    };
    let receipt = fixture.change(1, edit("秋夜改过")).unwrap();
    let changed = &receipt.changed[0];
    assert_eq!(
        (changed.area, changed.version),
        (Area::Text, DataVersion(2))
    );
    assert_eq!(changed.book, Some(fixture.id));

    let late = fixture.change(1, edit("盖掉")).unwrap_err();
    assert_eq!(late.kind, stale(Area::Text, 1, 2));
    let (now, version) = fixture.all(Part::Body);
    assert_eq!((texts(&now), version), (vec!["秋夜改过"], DataVersion(2)));

    // 同一个写号重发，拿回原来的回执，不写第二遍。
    let again = ChangeParagraphs {
        manuscript: fixture.manuscript,
        base: DataVersion(2),
        changes: vec![ParagraphChange::Insert {
            after: None,
            paragraphs: vec![Paragraph::body("只加一次")],
        }],
    };
    let id = WriteId::random();
    let first = submit!(&fixture.book, id, again.clone(), paragraphs::change).unwrap();
    let second = submit!(&fixture.book, id, again, paragraphs::change).unwrap();
    assert_eq!(first, second);
    assert_eq!(fixture.all(Part::Body).0.len(), 2);
}

/// 一项用不上，前面几项也不写。
#[test]
fn a_change_is_all_or_nothing() {
    let all = manuscript();
    let fixture = Fixture::new(&all);
    let good = ParagraphChange::Remove(all[0].id);
    let insert = |after, paragraph| ParagraphChange::Insert {
        after: Some(after),
        paragraphs: vec![paragraph],
    };
    let missing = ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph);
    let refused = ErrorKind::StorageFailed(StorageFailed::NothingWritten);
    for (bad, expected) in [
        (ParagraphChange::Remove(all[0].id), missing.clone()),
        (
            insert(ParagraphId::random(), Paragraph::body("无处可放")),
            missing,
        ),
        // 正文不能排到脚注后面。
        (insert(all[5].id, Paragraph::body("错位")), refused.clone()),
        // 段号还在用。
        (insert(all[1].id, all[2].clone()), refused.clone()),
        (
            ParagraphChange::Replace(Paragraph {
                attrs: "不是 JSON".into(),
                ..all[1].clone()
            }),
            refused,
        ),
    ] {
        let error = fixture.change(1, vec![good.clone(), bad]).unwrap_err();
        assert_eq!(error.kind, expected);
    }
    assert_eq!(fixture.change(1, vec![]).unwrap_err().kind, {
        ErrorKind::EditInvalid(EditInvalid::NoChanges)
    });
    assert_eq!(fixture.all(Part::Body), (all[..5].to_vec(), DataVersion(1)));
}

#[test]
fn a_removed_paragraph_takes_its_chapter_and_can_come_back() {
    let all = manuscript();
    let fixture = Fixture::new(&all);
    let heading = all[3].clone();
    fixture
        .change(1, vec![ParagraphChange::Remove(heading.id)])
        .unwrap();
    let reader = fixture.book.read().unwrap();
    let gone = paragraphs::get(&reader, heading.id).unwrap_err();
    assert_eq!(
        gone.kind,
        ErrorKind::PositionInvalid(PositionInvalid::NoSuchParagraph)
    );
    drop(reader);
    let (now, _) = fixture.all(Part::Body);
    assert_eq!(now.iter().filter(|one| one.chapter.is_some()).count(), 1);

    let back = ParagraphChange::Insert {
        after: Some(all[2].id),
        paragraphs: vec![heading],
    };
    fixture.change(2, vec![back]).unwrap();
    assert_eq!(fixture.all(Part::Body).0, all[..5]);

    // 一章改从别的段开始，不会一章开始两次。
    let moved = ParagraphChange::Replace(Paragraph {
        chapter: all[3].chapter.clone(),
        ..all[4].clone()
    });
    fixture.change(3, vec![moved]).unwrap();
    let (now, _) = fixture.all(Part::Body);
    assert_eq!(now[3].chapter, None);
    assert_eq!(now[4].chapter, all[3].chapter);
}

fn round(manuscript: ManuscriptId, base: u64, content: Content) -> NewRound {
    NewRound {
        manuscript,
        base: DataVersion(base),
        info: RoundInfo {
            id: RoundId::random(),
            name: None,
            source: None,
            version: VersionId::random(),
            report: Map::new(),
        },
        number: None,
        content,
        received_at: None,
        origins: vec![],
    }
}

fn content(book: &Connection, version: VersionId) -> Vec<Paragraph> {
    let page = versions::content(book, version, None).unwrap();
    assert_eq!((page.unreadable, page.next), (vec![], None));
    page.items
}

/// 收到的稿子原样留着，后来怎么改都不变；只把这个书库拿走，也读得全。
#[test]
fn a_round_stays_as_received_and_needs_no_other_store() {
    let all = manuscript();
    let text = Content::Current {
        text: DataVersion(1),
    };
    let mut source = Map::new();
    source.insert("format".into(), "docx".into());
    let mut first = None;
    let fixture = Fixture::with(&all, |write, manuscript| {
        let mut new = round(manuscript, 0, text);
        new.info.name = Some("初稿".into());
        new.received_at = Some(1_700_000_000);
        new.info.source = Some(Source {
            id: SourceId::random(),
            original: [7; 32],
            converted: Some([8; 32]),
            name: "自拟.doc".into(),
            detail: source,
            parser: Some(3),
        });
        // 原件里一段，导入时拆成了两段。
        new.origins = [(1, 0), (2, 7)]
            .map(|(piece, starts_at)| Origin {
                part: "body".into(),
                number: 4,
                piece,
                starts_at,
                paragraph: all[piece as usize].id,
            })
            .to_vec();
        rounds::add(write, &new)?;
        first = Some(new);
        Ok(())
    });
    let first = first.unwrap();

    // 旧库来的一稿，内容是给出来的，和现在的稿件没有关系。
    let old = vec![Paragraph::body("旧稿"), all[2].clone()];
    let second = round(fixture.manuscript, 1, Content::Given(old.clone()));
    submit!(
        &fixture.book,
        WriteId::random(),
        second.clone(),
        rounds::add,
    )
    .unwrap();
    let changes = [1, 2, 3].map(|at: usize| ParagraphChange::Remove(all[at].id));
    fixture.change(1, changes.to_vec()).unwrap();

    fixture.shelf.close(|_| Ok(())).unwrap();
    let alone = fixture.path.join("只拿走这一个.sqlite");
    std::fs::copy(
        fixture.path.join(format!("books/{}.sqlite", fixture.id)),
        &alone,
    )
    .unwrap();
    let mut book = Connection::open(alone).unwrap();
    let (page, version) = rounds::page(&mut book, fixture.manuscript, None).unwrap();
    assert_eq!(version, DataVersion(2));
    let [one, two] = &page.items[..] else {
        panic!("应当有两稿：{page:?}");
    };
    assert_eq!(one.info, first.info);
    assert_eq!((one.number, one.received_at), (1, 1_700_000_000));
    assert_eq!((two.number, &two.info), (2, &second.info));
    assert_eq!(content(&book, first.info.version), all);
    assert_eq!(content(&book, second.info.version), old);

    let origins = rounds::origins(&book, first.info.id, None).unwrap().items;
    let found: Vec<_> = origins.iter().map(|(origin, _)| origin.clone()).collect();
    assert_eq!(found, first.origins);
    assert_eq!(origins[1].1, all[2].content_hash());

    let (saved, _) = versions::page(&mut book, fixture.manuscript, None).unwrap();
    let kinds: Vec<_> = saved.items.iter().map(|one| one.info.kind).collect();
    assert_eq!(kinds, [VersionKind::Received; 2]);
    assert_eq!(saved.items[1].info.name, "初稿");
    assert_eq!(saved.items[1].paragraphs, 5);
}

fn version(manuscript: ManuscriptId, base: u64, content: Content) -> NewVersion {
    NewVersion {
        manuscript,
        base: DataVersion(base),
        info: VersionInfo {
            id: VersionId::random(),
            kind: VersionKind::Milestone,
            name: "送审".into(),
            note: Some("给主编看的".into()),
            previous: Some(VersionId::random()),
            round: None,
            detail: Map::new(),
        },
        content,
        created_at: None,
    }
}

#[test]
fn a_version_saves_what_the_editor_saw_and_stores_it_once() {
    let all = manuscript();
    let fixture = Fixture::new(&all);
    let save = |base, content| {
        let new = version(fixture.manuscript, base, content);
        submit!(
            &fixture.book,
            WriteId::random(),
            new.clone(),
            versions::save,
        )
        .map(|_| new)
    };
    let current = |text| Content::Current {
        text: DataVersion(text),
    };
    let count = |table: &str| -> i64 {
        let reader = fixture.book.read().unwrap();
        let sql = format!("SELECT count(*) FROM {table}");
        reader.query_row(&sql, [], |row| row.get(0)).unwrap()
    };
    let first = save(0, current(1)).unwrap();
    assert_eq!(
        (count("paragraph_contents"), count("chapter_lists")),
        (6, 3)
    );

    // 只改第一章里的一段：多存一段内容、一章清单。
    let edited = Paragraph {
        text: "改过".into(),
        ..all[2].clone()
    };
    fixture
        .change(1, vec![ParagraphChange::Replace(edited)])
        .unwrap();
    assert_eq!(
        save(1, current(1)).unwrap_err().kind,
        stale(Area::Text, 1, 2)
    );
    assert_eq!(
        save(0, current(2)).unwrap_err().kind,
        stale(Area::Versions, 0, 1)
    );
    let second = save(1, current(2)).unwrap();
    assert_eq!(
        (count("paragraph_contents"), count("chapter_lists")),
        (7, 4)
    );

    let mut reader = fixture.book.read().unwrap();
    assert_eq!(content(&reader, first.info.id), all);
    assert_eq!(content(&reader, second.info.id)[2].text, "改过");
    let (page, _) = versions::page(&mut reader, fixture.manuscript, None).unwrap();
    let infos: Vec<_> = page.items.into_iter().map(|one| one.info).collect();
    assert_eq!(infos, [second.info, first.info], "新的在前");
}

/// 整本公开样书大小的内容分页取，跨章不重不漏。
#[test]
fn a_long_version_is_read_page_by_page() {
    let long: Vec<_> = (0..1000)
        .map(|number| Paragraph {
            chapter: (number % 150 == 149).then(|| Chapter {
                id: ChapterId::random(),
                title: None,
            }),
            ..Paragraph::body(format!("第{number}段"))
        })
        .collect();
    let mut id = None;
    let fixture = Fixture::with(&long, |write, manuscript| {
        let new = version(manuscript, 0, Content::Given(long.clone()));
        id = Some(new.info.id);
        versions::save(write, &new)
    });
    let reader = fixture.book.read().unwrap();
    let (mut got, mut after, mut pages) = (Vec::new(), None, 0);
    loop {
        let page = versions::content(&reader, id.unwrap(), after.as_ref()).unwrap();
        got.extend(page.items);
        pages += 1;
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    assert_eq!((got, pages), (long, 5));
}

#[test]
fn a_broken_record_hides_only_itself() {
    let all = manuscript();
    let fixture = Fixture::with(&all, |write, manuscript| {
        // 同一个事务里写两次，后一次依据的是前一次写完的版本。
        for base in 0..2 {
            let new = round(manuscript, base, Content::Given(all.clone()));
            rounds::add(write, &new)?;
        }
        Ok(())
    });
    let broken = all[1].id;
    fixture.sql(&format!(
        "UPDATE rounds SET report = '不是 JSON' WHERE number = 1;
         UPDATE paragraphs SET format = 99 WHERE id = '{broken}';"
    ));
    let mut reader = fixture.book.read().unwrap();
    let (page, _) = rounds::page(&mut reader, fixture.manuscript, None).unwrap();
    assert_eq!((page.items.len(), page.unreadable.len()), (1, 1));
    let body = Part::Body;
    let (page, _) = paragraphs::page(&mut reader, fixture.manuscript, body, None).unwrap();
    assert_eq!(page.items.len(), 4);
    assert_eq!(page.unreadable, [broken.to_string()]);
    drop(reader);
    // 有读不出来的段，就不存版本：不能悄悄少一段。
    let current = Content::Current {
        text: DataVersion(1),
    };
    let new = version(fixture.manuscript, 1, current);
    submit!(&fixture.book, WriteId::random(), new, versions::save).unwrap_err();
}

#[test]
fn a_book_is_changed_only_from_the_latest_version() {
    let fixture = Fixture::new(&[]);
    let library = fixture.shelf.library();
    let series = SeriesId::random();
    let add = format!("INSERT INTO series (id, name) VALUES ('{series}', '自拟书系')");
    library
        .run(move |write| write.execute_batch(&add).map_err(not_written))
        .unwrap();
    let info = BookInfo {
        id: fixture.id,
        title: "改名".into(),
        number: Some("甲-7".into()),
        series: Some(series),
        volume: Some(2),
        stage: Some(Stage::Published),
    };
    let change = |base, info: &BookInfo| {
        let change = ChangeBook {
            base: DataVersion(base),
            info: info.clone(),
        };
        submit!(library, WriteId::random(), change, books::change)
    };
    let receipt = change(1, &info).unwrap();
    assert_eq!(receipt.changed[0].version, DataVersion(2));
    let late = BookInfo {
        title: "盖掉".into(),
        ..info.clone()
    };
    assert_eq!(
        change(1, &late).unwrap_err().kind,
        stale(Area::Catalog, 1, 2)
    );
    let read = books::get(&library.read().unwrap(), fixture.id).unwrap();
    let expected = library::BookInfo {
        title: info.title.clone(),
        number: info.number.clone(),
        series: info.series,
        volume: info.volume,
        stage: info.stage,
    };
    assert_eq!(read.summary.info, expected);
    assert_eq!(read.summary.series_name.as_deref(), Some("自拟书系"));
    let nobody = BookInfo {
        id: BookId::random(),
        ..info
    };
    assert_eq!(
        change(2, &nobody).unwrap_err().kind,
        ErrorKind::NotFound(NotFound::Book)
    );
}

/// 撤销历史的版本，正文变了、只有标记变了，都要变；没有变就不变。
#[test]
fn the_history_is_newer_after_either_the_text_or_a_mark() {
    let paragraph = Paragraph::body("秋夜");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let now = || edit::history_version(&fixture.book.read().unwrap()).unwrap();
    let before = now();
    assert_eq!(now(), before);
    let book = fixture.id;
    let mut seen = vec![before];
    for area in [Area::Marks, Area::Text, Area::Marks] {
        let touch = move |write: &mut Write<'_>| write.touch(book, area);
        fixture.book.run(touch).unwrap();
        seen.push(now());
    }
    assert!(seen.is_sorted_by(|one, next| one < next), "{seen:?}");
    // 别的分区不算。
    let touch = move |write: &mut Write<'_>| write.touch(book, Area::Versions);
    fixture.book.run(touch).unwrap();
    assert_eq!(now(), seen[3]);
}

/// 书目一页带齐一行要显示的：书系、作者、责编，还没拆成人的是旧库那一段原文。
#[test]
fn a_page_of_books_says_who_and_which_series() {
    let fixture = Fixture::new(&[Paragraph::body("秋夜")]);
    let raw = Fixture::new(&[]);
    let fill = |fixture: &Fixture, sql: &str| {
        let sql = sql.replace("{书}", &fixture.id.to_string());
        let run = move |write: &mut Write<'_>| write.execute_batch(&sql).map_err(not_written);
        fixture.shelf.library().run(run).unwrap();
    };
    let person = |nth: u8| format!("00000000-0000-4000-8000-00000000000{nth}");
    let (one, two) = (person(1), person(2));
    let series = SeriesId::random();
    fill(
        &fixture,
        &format!(
            "INSERT INTO series (id, name) VALUES ('{series}', '自拟书系');
             UPDATE books SET series = '{series}';
             INSERT INTO people (id, name) VALUES ('{one}', '甲某'), ('{two}', '乙某');
             INSERT INTO book_people (id, book, person, role, place)
             VALUES ('一', '{{书}}', '{one}', 'author', 2), ('二', '{{书}}', '{two}', 'author', 1),
                    ('三', '{{书}}', '{one}', 'editor', 1)"
        ),
    );
    fill(
        &raw,
        "INSERT INTO book_credits (id, book, authors, editors)
         VALUES ('一', '{书}', '丙某、丁某 著', '')",
    );
    let first = |fixture: &Fixture| {
        let mut library = fixture.shelf.library().read().unwrap();
        let (page, _) = books::page(&mut library, &ReadBooks::default()).unwrap();
        assert_eq!((page.items.len(), page.unreadable.len()), (1, 0));
        page.items.into_iter().next().unwrap()
    };
    let book = first(&fixture);
    assert_eq!(book.series_name.as_deref(), Some("自拟书系"));
    assert_eq!(book.authors, ["乙某", "甲某"]);
    assert_eq!(book.editors, ["甲某"]);
    let book = first(&raw);
    assert_eq!(book.authors, ["丙某、丁某 著"]);
    assert_eq!(book.editors, [""; 0]);
}

/// 页面按第几段取：章、层级和锚点都带着，脚注另取；改字以后锚点还在原来那个字后面。
#[test]
fn a_window_brings_the_chapters_and_what_sits_between_the_words() {
    let mut all = manuscript();
    let note = Anchor {
        at: 3,
        what: Anchored::Note { note: all[5].id },
    };
    let field = Anchor {
        at: 5,
        what: Anchored::Field { end: 7 },
    };
    all[2].set_anchors(&[note.clone(), field.clone()]).unwrap();
    let cell = TableCell {
        table: 0,
        rows: 2,
        columns: 3,
        row: 1,
        column: 0,
        row_span: 1,
        column_span: 2,
    };
    all[3].set_cell(Some(&cell)).unwrap();
    let fixture = Fixture::new(&all);
    let read = |part, skip| {
        let request = ReadParagraphs {
            manuscript: fixture.manuscript,
            part,
            skip,
        };
        let mut book = fixture.book.read().unwrap();
        books::paragraphs(&mut book, &request).unwrap().0
    };
    let page = read(Part::Body, 1);
    assert_eq!((page.total, page.paragraphs.len()), (5, 4));
    assert_eq!(page.paragraphs[0].chapter, all[1].chapter);
    assert_eq!(page.paragraphs[0].level, 1);
    assert_eq!(page.paragraphs[1].anchors, [note, field]);
    let cells: Vec<_> = page.paragraphs.iter().map(|one| one.cell).collect();
    assert_eq!(cells, [None, None, Some(cell), None]);
    let notes = read(Part::Footnote, 0);
    assert_eq!((notes.total, notes.paragraphs[0].id), (1, all[5].id));

    let edit = |paragraph: &Paragraph| CommitEdit {
        manuscript: fixture.manuscript,
        base: DataVersion(1),
        intent: IntentId::random(),
        changes: vec![EditChange::Text(TextChange {
            paragraph: paragraph.id,
            start: 0,
            end: 2,
            text: "吉吉吉".into(),
            before_anchors: false,
        })],
    };
    let in_table = submit!(
        &fixture.book,
        WriteId::random(),
        edit(&all[3]),
        edit::commit_edit
    );
    assert_eq!(
        in_table.unwrap_err().kind,
        ErrorKind::EditInvalid(EditInvalid::ReadOnly)
    );
    submit!(
        &fixture.book,
        WriteId::random(),
        edit(&all[2]),
        edit::commit_edit
    )
    .unwrap();
    let changed = &read(Part::Body, 2).paragraphs[0];
    let moved = &changed.anchors;
    let places: Vec<_> = moved.iter().map(|one| one.at).collect();
    assert_eq!(places, [4, 6]);
    assert_eq!(moved[1].what, Anchored::Field { end: 8 });
}

/// 从头一页一页读完正文。返回每一页有几段，和整个应答有多少字节。
fn pages(all: &[Paragraph]) -> Vec<(usize, usize)> {
    let fixture = Fixture::new(all);
    let mut book = fixture.book.read().unwrap();
    let (mut seen, mut pages) = (Vec::new(), Vec::new());
    while seen.len() < all.len() {
        let request = ReadParagraphs {
            manuscript: fixture.manuscript,
            part: Part::Body,
            skip: seen.len() as u32,
        };
        let (page, version) = books::paragraphs(&mut book, &request).unwrap();
        assert_eq!(page.total as usize, all.len());
        assert!(!page.paragraphs.is_empty(), "一段也不给，就永远读不完");
        let count = page.paragraphs.len();
        seen.extend(page.paragraphs.iter().map(|one| one.id));
        let data = ReadData::Paragraphs(page);
        let answer = ServerMessage::Response(ServiceResponse {
            id: RequestId::random(),
            outcome: Outcome::Read { data, version },
        });
        // 通道送得过去，那一头也取得出来。
        let frame = frame::encode(&answer).unwrap();
        let mut decoder = FrameDecoder::default();
        decoder.push(&frame);
        assert_eq!(decoder.next_message().unwrap(), Some(answer));
        pages.push((count, frame.len()));
    }
    assert!(seen.iter().eq(all.iter().map(|one| &one.id)), "不重不漏");
    pages
}

/// 正文好几段的一页，应答整个不超过 512 KB（`docs/0.9/srs/quality.md` 的 NFR-PERF-03），数的是写成 JSON
/// 以后的。一段自己就超过的单独一页，只受一帧 8 MiB 的限制。
#[test]
fn a_page_stays_within_the_channel_whatever_the_manuscript_is_like() {
    const LIMIT: usize = 512 * 1024;
    let full_of = |text: &str, count: usize| -> Vec<Paragraph> {
        (0..count).map(|_| Paragraph::body(text)).collect()
    };
    let image = |at| Anchor {
        at,
        what: Anchored::Image {
            source: "rId12345".into(),
            original: SourceId::random(),
            nth: Some(at),
        },
    };
    let mut anchored = full_of(&"字".repeat(200), 100);
    for one in &mut anchored {
        let anchors: Vec<_> = (0..200).map(image).collect();
        one.set_anchors(&anchors).unwrap();
    }
    let mut long = full_of(&"字".repeat(8000), 60);
    long.insert(30, Paragraph::body("字".repeat(140_000)));

    for (what, all) in [
        ("每个字都要转义", full_of(&"\u{1}".repeat(1000), 200)),
        ("满是引号", full_of(&"“\"\\".repeat(300), 1500)),
        ("满是锚点", anchored),
        ("一段就很长", long),
        ("一段一个字", full_of("字", 2500)),
    ] {
        let pages = pages(&all);
        let largest = pages.iter().map(|one| one.1).max().unwrap();
        assert!(largest <= LIMIT, "{what}：最大一页 {largest} 字节");
    }

    // 短段的稿子一页给得多，来回才少。
    let short: Vec<_> = pages(&full_of(&"字".repeat(45), 2500));
    let counts: Vec<_> = short.iter().map(|one| one.0).collect();
    assert_eq!(counts, [1000, 1000, 500]);

    // 一段自己就超过的，拆不开，单独给：少给一段，编辑会以为稿件就是那样。
    let mut huge = Paragraph::body("字".repeat(8000));
    let anchors: Vec<_> = (0..8000).map(image).collect();
    huge.set_anchors(&anchors).unwrap();
    let around = [Paragraph::body("前"), huge, Paragraph::body("后")];
    let pages = pages(&around);
    let counts: Vec<_> = pages.iter().map(|one| one.0).collect();
    assert_eq!(counts, [1, 1, 1]);
    let largest = pages[1].1;
    assert!(
        largest > LIMIT,
        "这一例要的就是比一页还大的一段：{largest} 字节"
    );
    assert!(
        largest <= HEADER_BYTES + MAX_FRAME_BYTES as usize,
        "{largest} 字节"
    );
}

/// 定稿看的是谁没有被顶替，不是谁最后写进来：合并会把另一台更早定的补在后面。
#[test]
fn a_final_version_merged_in_late_does_not_win() {
    let fixture = Fixture::new(&[]);
    let made: Vec<_> = (0..3)
        .map(|base| {
            let new = version(fixture.manuscript, base, Content::Given(vec![]));
            let id = new.info.id;
            let save = move |write: &mut Write<'_>| versions::save(write, &new);
            fixture.book.run(save).unwrap();
            id
        })
        .collect();
    let now = || versions::final_version(&fixture.book.read().unwrap()).unwrap();
    assert_eq!(now(), None);
    let [one, two, three] = [made[0], made[1], made[2]];
    fixture.sql(&format!(
        "INSERT INTO final_versions (id, version, at) VALUES ('甲', '{one}', 5);
         INSERT INTO final_versions (id, version, at, replaces) VALUES ('乙', '{two}', 9, '甲');"
    ));
    assert_eq!(now(), Some(two));
    // 另一台在 7 时定的，合并后排在最后一行：用后定的那一版。
    fixture.sql(&format!(
        "INSERT INTO final_versions (id, version, at, replaces) VALUES ('丙', '{three}', 7, '甲')"
    ));
    assert_eq!(now(), Some(two));
}

/// 给已有的书添一份原件：先登记，再放文件；放两次和放一次一样。
#[test]
fn an_original_is_registered_before_it_is_kept() {
    let fixture = Fixture::new(&[]);
    let from = fixture.path.join("返稿.docx");
    std::fs::write(&from, "自拟的内容").unwrap();
    let hash: ai7_store::digest::Hash = {
        use sha2::Digest;
        sha2::Sha256::digest("自拟的内容").into()
    };
    for _ in 0..2 {
        books::keep_original(&fixture.shelf, fixture.id, &from, &hash).unwrap();
    }
    let kept = std::fs::read(fixture.shelf.dir().original(&hash)).unwrap();
    assert_eq!(kept, "自拟的内容".as_bytes());
    let nobody = books::keep_original(&fixture.shelf, BookId::random(), &from, &[1; 32]);
    nobody.unwrap_err();
    assert!(!fixture.shelf.dir().original(&[1; 32]).exists());
}
