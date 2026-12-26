//! 搜索、筛选、删掉和找回、改人名。书和人都是自拟的。

use ai7_protocol::{
    error::{ErrorKind, NotFound, StorageFailed},
    ids::{BookId, ManuscriptId, PersonId, SeriesId},
    message::DataVersion,
    ops::library::{
        BookFilter, BookInfo, BookOrder, BookPerson, BookShelf, ChangeBook, CreateBook, CreditRole,
        Credited, PersonRole, ReadBooks, ReadCredits, ReadPeople, RenamePerson, ShelveBook,
    },
    page::Cursor,
};
use ai7_store::{
    not_written,
    queue::{DataDir, Write, version},
    shelf::Shelf,
};
use std::sync::Arc;

use super::*;
use crate::{paragraphs::Paragraph, record::PAGE};

struct Library {
    shelf: Shelf,
}

fn open(dir: &std::path::Path) -> Shelf {
    let dir = DataDir::lock(dir).unwrap().with_low_water(0);
    Shelf::open(Arc::new(dir), |_| Ok(()))
}

impl Library {
    fn new() -> Self {
        Self {
            shelf: open(&ai7_tests::new_data_dir()),
        }
    }

    /// 像软件重开一次那样。
    fn reopen(&mut self) {
        let dir = self.shelf.dir().library().parent().unwrap().to_owned();
        // 先放开数据目录，才占得上。
        self.shelf = open(&ai7_tests::new_data_dir());
        self.shelf = open(&dir);
    }

    fn base(&self) -> DataVersion {
        let library = self.shelf.library().read().unwrap();
        version(&library, None, Area::Catalog).unwrap()
    }

    fn add(&self, title: &str, people: &[(PersonId, &str, PersonRole)]) -> BookId {
        let request = create(title, people);
        create_empty(&self.shelf, &request).unwrap();
        request.book
    }

    fn run(&self, change: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static) {
        self.shelf.library().run(change).unwrap();
    }

    fn titles(&self, request: ReadBooks) -> Vec<String> {
        let mut library = self.shelf.library().read().unwrap();
        let (found, _) = page(&mut library, &request).unwrap();
        found.items.into_iter().map(|one| one.info.title).collect()
    }

    fn search(&self, search: &str) -> Vec<String> {
        self.titles(ReadBooks {
            search: Some(search.into()),
            order: BookOrder::Title,
            ..ReadBooks::default()
        })
    }
}

fn info(title: &str) -> BookInfo {
    BookInfo {
        title: title.into(),
        number: None,
        series: None,
        volume: None,
        stage: None,
    }
}

fn create(title: &str, people: &[(PersonId, &str, PersonRole)]) -> CreateBook {
    CreateBook {
        book: BookId::random(),
        manuscript: ManuscriptId::random(),
        info: info(title),
        people: people
            .iter()
            .map(|&(person, name, role)| BookPerson {
                person,
                name: name.into(),
                role,
            })
            .collect(),
    }
}

#[test]
fn search_finds_a_book_by_title_person_old_name_and_series() {
    let library = Library::new();
    let (author, editor) = (PersonId::random(), PersonId::random());
    library.add(
        "秋夜集",
        &[
            (author, "周一安", PersonRole::Author),
            (editor, "林责编", PersonRole::Editor),
        ],
    );
    let other = library.add("渡口 Ferry", &[]);
    let series = SeriesId::random();
    library.run(move |write| {
        write
            .execute_batch(&format!(
                "INSERT INTO series (id, name) VALUES ('{series}', '江南书系');
                 UPDATE books SET series = '{series}' WHERE id = '{other}'"
            ))
            .map_err(not_written)
    });
    assert_eq!(library.search("秋夜"), ["秋夜集"]);
    assert_eq!(library.search("周一"), ["秋夜集"]);
    assert_eq!(library.search("林责"), ["秋夜集"]);
    assert_eq!(library.search("江南"), ["渡口 Ferry"]);
    assert_eq!(library.search("ferry"), ["渡口 Ferry"]);
    assert_eq!(library.search("没有这个"), [""; 0]);
    assert_eq!(library.search("  ").len(), 2);

    let base = library.base();
    let rename = RenamePerson {
        base,
        person: author,
        name: "周安".into(),
    };
    library.run(move |write| rename_person(write, &rename));
    assert_eq!(library.search("周一安"), ["秋夜集"], "旧名字也要找得到");
    assert_eq!(library.search("周安"), ["秋夜集"]);
    let mut db = library.shelf.library().read().unwrap();
    let request = ReadPeople {
        search: Some("一安".into()),
        after: None,
    };
    let (found, _) = people(&mut db, &request).unwrap();
    assert_eq!(found.items[0].name, "周安");
    assert_eq!(found.items[0].former_names, ["周一安"]);
}

#[test]
fn filters_go_together_and_old_credit_text_is_its_own_choice() {
    let library = Library::new();
    let author = PersonId::random();
    library.add("甲", &[(author, "同名作者", PersonRole::Author)]);
    library.add(
        "乙",
        &[(PersonId::random(), "同名作者", PersonRole::Author)],
    );
    let raw = library.add("丙", &[]);
    library.run(move |write| {
        write
            .execute(
                "INSERT INTO book_credits (id, book, authors, editors)
                 VALUES ('署', ?1, '丁某、戊某 著', '')",
                [raw.to_string()],
            )
            .map(drop)
            .map_err(not_written)
    });
    let filter = |author: Credited| ReadBooks {
        filter: BookFilter {
            author: Some(author),
            ..BookFilter::default()
        },
        ..ReadBooks::default()
    };
    let by_person = filter(Credited::Person { person: author });
    assert_eq!(library.titles(by_person.clone()), ["甲"]);
    let text = "丁某、戊某 著".to_owned();
    assert_eq!(library.titles(filter(Credited::Text { text })), ["丙"]);
    let both = ReadBooks {
        search: Some("乙".into()),
        ..by_person
    };
    assert_eq!(library.titles(both), [""; 0]);

    let mut db = library.shelf.library().read().unwrap();
    let request = ReadCredits {
        role: CreditRole::Author,
        after: None,
    };
    let (found, _) = credits(&mut db, &request).unwrap();
    let names: Vec<_> = found
        .items
        .iter()
        .map(|one| (&*one.name, one.books))
        .collect();
    // 两个同名的人是两条。
    assert_eq!(
        names,
        [("丁某、戊某 著", 1), ("同名作者", 1), ("同名作者", 1)]
    );
}

/// 拆成人时，只有两段原文都有人接着了才去掉原文。
#[test]
fn old_credit_text_stays_until_both_halves_are_split() {
    let library = Library::new();
    let book = library.add("旧书", &[]);
    library.run(move |write| {
        write
            .execute(
                "INSERT INTO book_credits (id, book, authors, editors)
                 VALUES ('署', ?1, '某作者', '某责编')",
                [book.to_string()],
            )
            .map(drop)
            .map_err(not_written)
    });
    let author = PersonId::random();
    let split = |people: Vec<BookPerson>| {
        let change = ChangeBook {
            base: library.base(),
            book,
            info: info("旧书"),
            people,
        };
        library.run(move |write| change_entry(write, &change));
        let db = library.shelf.library().read().unwrap();
        get(&db, book).unwrap()
    };
    let one = BookPerson {
        person: author,
        name: "某作者".into(),
        role: PersonRole::Author,
    };
    let half = split(vec![one.clone()]);
    assert_eq!(half.summary.editors, ["某责编"]);
    let editor = BookPerson {
        person: PersonId::random(),
        name: "某责编".into(),
        role: PersonRole::Editor,
    };
    let whole = split(vec![one, editor]);
    assert_eq!(whole.credits, None);
    assert_eq!(whole.summary.editors, ["某责编"]);
}

#[test]
fn a_removed_book_leaves_the_list_and_comes_back_whole() {
    let library = Library::new();
    let book = library.add("要删的书", &[]);
    let shelve_to = |shelf| {
        let request = ShelveBook {
            base: library.base(),
            book,
            shelf,
        };
        library.run(move |write| shelve(write, &request));
    };
    shelve_to(BookShelf::Removed);
    assert_eq!(library.titles(ReadBooks::default()), [""; 0]);
    let removed = ReadBooks {
        shelf: BookShelf::Removed,
        ..ReadBooks::default()
    };
    assert_eq!(library.titles(removed), ["要删的书"]);
    shelve_to(BookShelf::InUse);
    assert_eq!(library.titles(ReadBooks::default()), ["要删的书"]);
    let stale = ShelveBook {
        base: DataVersion(0),
        book,
        shelf: BookShelf::Removed,
    };
    let error = library
        .shelf
        .library()
        .run(move |write| shelve(write, &stale))
        .unwrap_err();
    assert!(matches!(error.kind, ErrorKind::EditStale(_)));
}

/// 大书库：一页有上限，搜索结果接着翻不重不漏；同一个书号建两次只有一本。
#[test]
fn pages_are_bounded_and_creating_twice_makes_one_book() {
    let library = Library::new();
    library.run(move |write| {
        for _ in 0..PAGE * 2 + 5 {
            write
                .execute(
                    "INSERT INTO books (id, manuscript, title, state, touched_at)
                     VALUES (?1, ?2, '同名的书', 'ready', 7)",
                    [
                        BookId::random().to_string(),
                        ManuscriptId::random().to_string(),
                    ],
                )
                .map_err(not_written)?;
        }
        Ok(())
    });
    for order in [BookOrder::Recent, BookOrder::Title] {
        let mut after: Option<Cursor> = None;
        let mut seen = std::collections::HashSet::new();
        loop {
            let request = ReadBooks {
                search: Some("同名".into()),
                order,
                after,
                ..ReadBooks::default()
            };
            let mut db = library.shelf.library().read().unwrap();
            let (found, _) = page(&mut db, &request).unwrap();
            assert!(found.items.len() <= PAGE);
            seen.extend(found.items.into_iter().map(|one| one.id));
            after = found.next;
            if after.is_none() {
                break;
            }
        }
        assert_eq!(seen.len(), PAGE * 2 + 5);
    }

    let request = create(
        "新书",
        &[(PersonId::random(), "某人", PersonRole::Translator)],
    );
    create_empty(&library.shelf, &request).unwrap();
    create_empty(&library.shelf, &request).unwrap();
    assert_eq!(library.search("新书"), ["新书"]);
    let db = library.shelf.library().read().unwrap();
    let detail = get(&db, request.book).unwrap();
    assert_eq!(detail.summary.paragraphs, Some(0));
    assert_eq!(detail.people.len(), 1);
}

/// 没等到回话，改了几个字又点一次：还是那一本书，存着的是后来填的。
#[test]
fn making_a_book_again_keeps_what_was_filled_in_last() {
    let library = Library::new();
    let mut request = create("秋夜", &[(PersonId::random(), "甲", PersonRole::Author)]);
    create_empty(&library.shelf, &request).unwrap();
    request.info = BookInfo {
        number: Some("一〇一".into()),
        volume: Some(2),
        ..info("秋夜集")
    };
    request.people = create("", &[(PersonId::random(), "乙", PersonRole::Editor)]).people;
    let stored = || {
        let db = library.shelf.library().read().unwrap();
        let detail = get(&db, request.book).unwrap();
        (detail.summary.info, detail.people)
    };
    create_empty(&library.shelf, &request).unwrap();
    assert_eq!(stored(), (request.info.clone(), request.people.clone()));
    let nobody = CreateBook {
        people: vec![],
        ..request.clone()
    };
    create_empty(&library.shelf, &nobody).unwrap();
    assert_eq!(stored(), (request.info.clone(), vec![]));
    assert_eq!(library.search(""), ["秋夜集"]);

    // 已经删掉的，不能说建好了。
    let base = library.base();
    library.run(move |write| {
        let shelf = BookShelf::Removed;
        let book = request.book;
        shelve(write, &ShelveBook { base, book, shelf })
    });
    let gone = create_empty(&library.shelf, &nobody).unwrap_err();
    assert_eq!(gone.kind, ErrorKind::NotFound(NotFound::Book));
}

/// 有个人名空着：建书以前就说，不留下一本没记上人的书。
#[test]
fn a_person_without_a_name_stops_the_book_before_it_is_made() {
    let library = Library::new();
    let author = (PersonId::random(), "甲", PersonRole::Author);
    let request = create(
        "秋夜",
        &[author, (PersonId::random(), " ", PersonRole::Editor)],
    );
    create_empty(&library.shelf, &request).unwrap_err();
    assert_eq!(library.search(""), [""; 0]);
    assert!(!library.shelf.dir().book(request.book).exists());
}

/// 没建成、登记又没清掉的：再来一次还是没建成，不能说建好了，也不能说这本书找不到了。
#[test]
fn a_book_that_was_never_made_is_not_said_to_be_there() {
    let mut library = Library::new();
    let request = create("秋夜", &[]);
    let place = library.shelf.dir().book(request.book);
    std::fs::create_dir_all(place.join("占着这个名字")).unwrap();
    for _ in 0..2 {
        let error = create_empty(&library.shelf, &request).unwrap_err();
        let not_made = ErrorKind::StorageFailed(StorageFailed::NothingWritten);
        assert_eq!(error.kind, not_made);
    }
    assert_eq!(library.search(""), [""; 0]);

    std::fs::remove_dir_all(&place).unwrap();
    library.reopen();
    create_empty(&library.shelf, &request).unwrap();
    assert_eq!(library.search(""), ["秋夜"]);
}

/// 自动留的版本以后可能会清，有一个一样的也照存；已经起名存过或者合并时存过的，不重存。
#[test]
fn a_text_kept_only_by_an_automatic_version_is_kept_again() {
    let library = Library::new();
    let new = NewBook {
        info: super::BookInfo {
            id: BookId::random(),
            title: "自拟".into(),
            number: None,
            series: None,
            volume: None,
            stage: None,
        },
        manuscript: ManuscriptId::random(),
        paragraphs: &[Paragraph::body("灯还亮着。")],
        original: None,
    };
    create_with(&library.shelf, &new, |_| Ok(())).unwrap();
    let (id, manuscript) = (new.info.id, new.manuscript);
    let book = library.shelf.book(id);
    let path = library.shelf.dir().book(id);
    let keep = || -> i64 {
        let path = path.clone();
        book.run(move |write| {
            let from = rusqlite::Connection::open(&path).unwrap();
            keep_text(write, &from, manuscript, "合并以前的")
        })
        .unwrap();
        let reader = book.read().unwrap();
        reader
            .query_row("SELECT count(*) FROM versions", [], |row| row.get(0))
            .unwrap()
    };
    assert_eq!(keep(), 1);
    assert_eq!(keep(), 1);
    book.run(|write| {
        write
            .execute("UPDATE versions SET kind = 'before_replace'", [])
            .map(drop)
            .map_err(not_written)
    })
    .unwrap();
    assert_eq!(keep(), 2);
    assert_eq!(keep(), 2);
}
