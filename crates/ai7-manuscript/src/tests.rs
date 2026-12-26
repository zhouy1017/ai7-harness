use std::sync::Arc;

use ai7_protocol::{
    error::ServiceError,
    ids::*,
    message::Area,
    ops::library::{BookOrder, ReadBooks},
};
use ai7_store::{
    not_written,
    queue::{DataDir, Store, Write, version},
    shelf::Shelf,
};
use rusqlite::Connection;

use crate::{
    books::{self, NewBook},
    exports,
    paragraphs::{self, ChangeParagraphs, Paragraph, ParagraphChange, Part},
    record::PAGE,
    tally,
    versions::{self, rounds},
};

struct Fixture {
    shelf: Shelf,
    book: Arc<Store>,
    id: BookId,
    manuscript: ManuscriptId,
}

fn info(id: BookId, title: &str) -> books::BookInfo {
    books::BookInfo {
        id,
        title: title.into(),
        number: None,
        series: None,
        volume: None,
        stage: None,
    }
}

fn fixture(paragraphs: &[Paragraph]) -> Fixture {
    let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir, |_| Ok(()));
    let (id, manuscript) = (BookId::random(), ManuscriptId::random());
    let new = NewBook {
        info: info(id, "自拟"),
        manuscript,
        paragraphs,
        original: None,
    };
    books::create_with(&shelf, &new, |_| Ok(())).unwrap();
    Fixture {
        book: shelf.book(id),
        shelf,
        id,
        manuscript,
    }
}

impl Fixture {
    /// 依据当时最新的一版改。
    fn change(&self, changes: Vec<ParagraphChange>) -> Result<(), ServiceError> {
        let manuscript = self.manuscript;
        self.book.run(move |write| {
            let change = ChangeParagraphs {
                manuscript,
                base: version(write, None, Area::Text)?,
                changes: changes.clone(),
            };
            paragraphs::change(write, &change)
        })
    }

    fn texts(&self) -> Vec<String> {
        let mut book = self.book.read().unwrap();
        let (page, _) = paragraphs::page(&mut book, self.manuscript, Part::Body, None).unwrap();
        assert!(page.next.is_none() && page.unreadable.is_empty());
        page.items.into_iter().map(|one| one.text).collect()
    }
}

/// 每个查询都走索引，没有从头扫到尾的。
#[test]
fn no_query_scans_a_whole_table() {
    let fixture = fixture(&[]);
    let library = [books::QUERIES, tally::LIBRARY_QUERIES].concat();
    assert_no_scans(&fixture.shelf.library().read().unwrap(), &library);
    let book = [
        books::BOOK_QUERIES,
        exports::QUERIES,
        paragraphs::QUERIES,
        versions::QUERIES,
        rounds::QUERIES,
        tally::BOOK_QUERIES,
    ]
    .concat();
    assert_no_scans(&fixture.book.read().unwrap(), &book);
}

fn assert_no_scans(connection: &Connection, queries: &[&str]) {
    for sql in queries {
        let mut query = connection
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        for at in 1..=query.parameter_count() {
            query.raw_bind_parameter(at, 1).unwrap();
        }
        let mut rows = query.raw_query();
        while let Some(row) = rows.next().unwrap() {
            let step: String = row.get(3).unwrap();
            assert!(
                !step.starts_with("SCAN") || step == "SCAN CONSTANT ROW",
                "{step}\n{sql}"
            );
            assert!(!step.contains("AUTOMATIC"), "{step}\n{sql}");
        }
    }
}

/// 在同一处反复加段，加到挤满了也不乱，别的段不动。
#[test]
fn adding_in_the_same_spot_never_runs_out_of_room() {
    let ends = [
        Paragraph::body("头"),
        Paragraph::body("尾"),
        Paragraph::body("最后"),
    ];
    let fixture = fixture(&ends);
    let mut expected = vec!["头".to_owned(), "尾".into(), "最后".into()];
    for number in 0..80 {
        let two = [
            Paragraph::body(format!("{number}甲")),
            Paragraph::body(format!("{number}乙")),
        ];
        for (at, one) in two.iter().enumerate() {
            expected.insert(1 + at, one.text.clone());
        }
        fixture
            .change(vec![ParagraphChange::Insert {
                after: Some(ends[0].id),
                paragraphs: two.to_vec(),
            }])
            .unwrap();
        assert_eq!(fixture.texts(), expected);
    }
    // 只有附近的让过位置：最后一段从建书到现在只有一版。
    let versions: i64 = fixture
        .book
        .read()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM record_history WHERE record = ?1",
            [ends[2].id.to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(versions, 1);

    fixture
        .change(vec![
            ParagraphChange::Move {
                paragraph: ends[2].id,
                after: None,
            },
            ParagraphChange::Move {
                paragraph: ends[0].id,
                after: Some(ends[1].id),
            },
        ])
        .unwrap();
    let texts = fixture.texts();
    assert_eq!(texts[0], "最后");
    assert_eq!(texts[texts.len() - 2..], ["尾", "头"]);
}

/// 分页不重不漏：很多段的、有大段的，和书名、时间都相同的书。
#[test]
fn pages_neither_repeat_nor_skip() {
    let mut all: Vec<_> = (0..PAGE * 2 + 7)
        .map(|number| Paragraph::body(number.to_string()))
        .collect();
    all[5].text = "长".repeat(400_000);
    let fixture = fixture(&all);
    let mut book = fixture.book.read().unwrap();
    let mut got = Vec::new();
    let mut after = None;
    let mut sizes = Vec::new();
    loop {
        let (page, _) =
            paragraphs::page(&mut book, fixture.manuscript, Part::Body, after.as_ref()).unwrap();
        sizes.push(page.items.len());
        got.extend(page.items);
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    assert_eq!(got, all);
    assert_eq!(sizes[..2], [5, 1], "大段自己占一页");
    assert!(sizes.iter().all(|size| *size <= PAGE));

    let books = PAGE + 30;
    let made: Vec<_> = (1..books).map(|_| BookId::random()).collect();
    fixture
        .shelf
        .library()
        .run(move |write| {
            for book in &made {
                write
                    .execute(
                        "INSERT INTO books (id, manuscript, title, state, touched_at)
                         VALUES (?1, ?2, '同名', 'ready', 7)",
                        [book.to_string(), ManuscriptId::random().to_string()],
                    )
                    .map_err(not_written)?;
            }
            Ok(())
        })
        .unwrap();
    let mut library = fixture.shelf.library().read().unwrap();
    for order in [BookOrder::Recent, BookOrder::Title] {
        let mut page = |after| {
            let request = ReadBooks {
                order,
                after,
                ..ReadBooks::default()
            };
            books::page(&mut library, &request).unwrap().0
        };
        let first = page(None);
        let second = page(first.next.clone());
        assert_eq!((first.items.len(), second.items.len()), (PAGE, 30));
        assert!(second.next.is_none());
        let mut ids: Vec<_> = first
            .items
            .iter()
            .chain(&second.items)
            .map(|one| one.id)
            .collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), books);
    }
}

/// 程序算的内容摘要，和库里触发器用的那个函数算的一样。
#[test]
fn a_content_hash_is_the_same_on_both_sides() {
    let mut paragraph = Paragraph::body("𠮷田\t“不去。”");
    paragraph.level = 2;
    paragraph.attrs = r#"{"b":1,"a":[2]}"#.into();
    let fixture = fixture(std::slice::from_ref(&paragraph));
    let hash: ai7_store::digest::Hash = fixture
        .book
        .run(|write: &mut Write<'_>| {
            write
                .query_row(
                    "SELECT ai7_digest(part, level, text, attrs) FROM paragraphs",
                    [],
                    |row| row.get(0),
                )
                .map_err(not_written)
        })
        .unwrap();
    assert_eq!(hash, paragraph.content_hash());
}

/// 只看一眼就知道哪本书还有事没送：关着的不留下别的文件，看不了的也算有。
#[test]
fn closed_books_are_peeked_at_without_leaving_a_trace() {
    let fixture = fixture(&[Paragraph::body("秋夜")]);
    let id = fixture.id;
    let dir = fixture.shelf.dir().clone();
    let look = || {
        let library = fixture.shelf.library().read().unwrap();
        tally::undelivered(&dir, &library, &[]).unwrap()
    };
    fixture.book.close();
    assert_eq!(look(), []);
    let files = std::fs::read_dir(dir.book(id).parent().unwrap()).unwrap();
    assert_eq!(files.count(), 1);

    let book = fixture.shelf.book(id);
    let manuscript = fixture.manuscript;
    book.run(move |write| tally::post(write, id, manuscript))
        .unwrap();
    book.close();
    assert_eq!(look(), [id]);

    std::fs::write(dir.book(id), "不是数据库").unwrap();
    assert_eq!(look(), [id]);
}
