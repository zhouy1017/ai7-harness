//! 书目、人物、作者责编、书系经真服务读写。

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::*,
    message::{Area, DataVersion, EventBody, Outcome, ServerMessage, ServiceEvent},
    ops::{ActData, ActOp, ReadData, ReadOp, WriteOp, library::*},
    page::Page,
};

use rusqlite::Connection;

use super::support::{Client, options, seed};

fn info(title: &str) -> BookInfo {
    BookInfo {
        title: title.into(),
        number: None,
        series: None,
        volume: None,
        stage: Some(BookStage::Editing),
    }
}

fn author(name: &str) -> BookPerson {
    BookPerson {
        person: PersonId::random(),
        name: name.into(),
        role: PersonRole::Author,
    }
}

fn new_book(title: &str, people: Vec<BookPerson>) -> CreateBook {
    CreateBook {
        book: BookId::random(),
        manuscript: ManuscriptId::random(),
        info: info(title),
        people,
    }
}

async fn books(client: &mut Client, shelf: BookShelf) -> (Page<BookSummary>, DataVersion) {
    let ask = ReadBooks {
        shelf,
        ..ReadBooks::default()
    };
    let Ok((ReadData::Books(page), version)) = client.read_at(ReadOp::Books(ask)).await else {
        panic!("应当读到书目");
    };
    (page, version)
}

async fn book(client: &mut Client, book: BookId) -> Result<(BookDetail, DataVersion), ErrorKind> {
    match client.read_at(ReadOp::Book(ReadBook { book })).await {
        Ok((ReadData::Book(detail), version)) => Ok((detail, version)),
        Ok(other) => panic!("不该读到 {other:?}"),
        Err(error) => Err(error.kind),
    }
}

async fn write(client: &mut Client, op: WriteOp) -> Result<DataVersion, ServiceError> {
    let receipt = client.write(WriteId::random(), op).await?;
    let [changed] = &receipt.changed[..] else {
        panic!("只该动书目：{receipt:?}");
    };
    assert_eq!((changed.book, changed.area), (None, Area::Catalog));
    Ok(changed.version)
}

fn catalog_changes(messages: &[ServerMessage]) -> usize {
    let catalog = |message: &&ServerMessage| {
        matches!(message, ServerMessage::Event(ServiceEvent {
            body: EventBody::DataChanged(changed), ..
        }) if changed.area == Area::Catalog)
    };
    messages.iter().filter(catalog).count()
}

#[tokio::test]
async fn the_catalog_is_read_and_written_through_the_service() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let new = new_book("秋夜", vec![author("甲")]);
    let (id, person) = (new.book, new.people[0].person);
    let create = ActOp::CreateBook(new.clone());
    // 没等到回话又来一次，还是这一本。
    for _ in 0..2 {
        assert_eq!(client.act(create.clone()).await, Ok(ActData::CreateBook));
    }
    assert_eq!(books(&mut client, BookShelf::InUse).await.0.items.len(), 1);
    let (detail, seen) = book(&mut client, id).await.unwrap();
    assert_eq!(detail.summary.info, new.info);
    assert_eq!(detail.people, new.people);
    assert_eq!(detail.summary.round, None);

    // 改书目：依据的那一版过期了就不收，人和书名都没有动。
    let change = |base, title: &str, people| {
        WriteOp::ChangeBook(ChangeBook {
            base,
            book: id,
            info: info(title),
            people,
        })
    };
    let editor = BookPerson {
        role: PersonRole::Editor,
        ..author("乙")
    };
    let both = vec![new.people[0].clone(), editor];
    let after = write(&mut client, change(seen, "秋夜（改）", both.clone()))
        .await
        .unwrap();
    let stale = write(&mut client, change(seen, "过期的", vec![])).await;
    assert!(matches!(stale.unwrap_err().kind, ErrorKind::EditStale(_)));
    let (detail, seen) = book(&mut client, id).await.unwrap();
    assert_eq!(
        (&detail.summary.info.title[..], seen),
        ("秋夜（改）", after)
    );
    assert_eq!(detail.people, both);

    // 改人名，同一个写号再来一次，拿到的是原来那份回执。
    let rename = WriteOp::RenamePerson(RenamePerson {
        base: seen,
        person,
        name: "甲先生".into(),
    });
    let write_id = WriteId::random();
    let first = client.write(write_id, rename.clone()).await.unwrap();
    assert_eq!(client.write(write_id, rename).await.unwrap(), first);

    let people = ReadPeople {
        search: Some("甲".into()),
        after: None,
    };
    let Ok(ReadData::People(people)) = client.read(ReadOp::People(people)).await else {
        panic!("应当读到人物");
    };
    let found = &people.items[0];
    assert_eq!((people.items.len(), found.id), (1, person));
    assert_eq!((&found.name[..], found.books), ("甲先生", 1));
    assert_eq!(found.former_names, ["甲"]);
    for (role, name) in [(CreditRole::Author, "甲先生"), (CreditRole::Editor, "乙")] {
        let credits = ReadOp::Credits(ReadCredits { role, after: None });
        let Ok(ReadData::Credits(credits)) = client.read(credits).await else {
            panic!("应当读到作者和责编");
        };
        assert_eq!(credits.items.len(), 1);
        assert_eq!(
            (&credits.items[0].name[..], credits.items[0].books),
            (name, 1)
        );
    }
    let series = ReadOp::SeriesList(ReadSeries { after: None });
    let Ok(ReadData::SeriesList(series)) = client.read(series).await else {
        panic!("应当读到书系");
    };
    assert_eq!(series.items, []);

    // 建书来了两次，各说一次；改书目、改人名各一次。没收下的、重发的写入都不说。
    let rest = client.close().await;
    assert_eq!(catalog_changes(&rest), 4);
}

/// 删掉以前看一眼影响，删了还找得回来；看一眼不算打开过。
#[tokio::test]
async fn a_book_is_taken_off_the_shelf_and_put_back() {
    let dir = ai7_tests::new_data_dir();
    let id = seed(&dir, &[("自拟", "秋夜")])[0];
    // 很久没有打开过。刚建好的，这一秒里又打开一次也看不出来。
    Connection::open(dir.join("library.sqlite"))
        .unwrap()
        .execute("UPDATE books SET touched_at = 1000", [])
        .unwrap();
    let mut client = Client::open(options(&dir)).await;
    let (before, _) = books(&mut client, BookShelf::InUse).await;
    assert_eq!(before.items[0].touched_at, 1000);
    let look = ReadOp::BookRemoval(ReadBook { book: id });
    let impact = RemovalImpact {
        rounds: 0,
        versions: 0,
        marks: 0,
        open_marks: 0,
        series_name: None,
    };
    let (found, version) = client.read_at(look.clone()).await.unwrap();
    assert_eq!(found, ReadData::BookRemoval(impact));
    // 书目一变，就不能说和上次看的一样。
    let shelve = |base, shelf| {
        WriteOp::ShelveBook(ShelveBook {
            base,
            book: id,
            shelf,
        })
    };
    let (_, seen) = book(&mut client, id).await.unwrap();
    let seen = write(&mut client, shelve(seen, BookShelf::Removed))
        .await
        .unwrap();
    assert_eq!(books(&mut client, BookShelf::InUse).await.0.items, []);
    let gone = client.read(look.clone()).await.unwrap_err();
    assert_eq!(gone.kind, ErrorKind::NotFound(NotFound::Book));
    let (removed, _) = books(&mut client, BookShelf::Removed).await;
    assert_eq!(removed.items[0].id, id);

    write(&mut client, shelve(seen, BookShelf::InUse))
        .await
        .unwrap();
    assert_eq!(books(&mut client, BookShelf::InUse).await.0, before);
    let (_, again) = client.read_at(look).await.unwrap();
    assert!(again > version);
    client.close().await;
}

/// 连点两下建书，两次请求同时在办：只有一本，两次都说建好了。
#[tokio::test]
async fn two_clicks_make_one_book() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let create = ActOp::CreateBook(new_book("秋夜", vec![author("甲")]));
    let mut asked = Vec::new();
    for _ in 0..8 {
        asked.push(client.send_act(create.clone()).await);
    }
    for id in asked {
        let done = client.response(id).await;
        let data = ActData::CreateBook;
        assert_eq!(done, Outcome::Done { data });
    }
    assert_eq!(books(&mut client, BookShelf::InUse).await.0.items.len(), 1);
    client.close().await;
}

/// 书目里没有的书：照实说没有，不替它建一个空库。
#[tokio::test]
async fn a_book_that_is_not_listed_is_not_opened() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let missing = ErrorKind::NotFound(NotFound::Book);
    let id = BookId::random();
    assert_eq!(book(&mut client, id).await.unwrap_err(), missing);
    let look = ReadOp::BookRemoval(ReadBook { book: id });
    assert_eq!(client.read(look).await.unwrap_err().kind, missing);
    client.close().await;
    assert!(!dir.join("books").exists());
}
