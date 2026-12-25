//! 存版本、列版本、看一版。

use ai7_manuscript::versions::{
    Content,
    rounds::{self, NewRound, RoundInfo},
};
use ai7_protocol::ops::versions::{ReadRounds, ReadVersionText};

use super::*;

/// 收下一稿，内容是现在的稿件。
fn receive(book: &Book) -> RoundId {
    let (manuscript, id) = (book.manuscript, RoundId::random());
    book.write(move |write| {
        let new = NewRound {
            manuscript,
            base: version(write, None, Area::Versions)?,
            info: RoundInfo {
                id,
                name: None,
                source: None,
                version: VersionId::random(),
                report: serde_json::Map::new(),
            },
            number: None,
            content: Content::Current {
                text: version(write, None, Area::Text)?,
            },
            received_at: None,
            origins: vec![],
        };
        rounds::add(write, &new).map(|()| id)
    })
    .unwrap()
}

/// 起名的总是存下，和上一版一样也存；存的是编辑看到的那一版，途中变了就不存；存下以后改稿不影响它。
#[test]
fn a_named_version_is_always_kept_as_the_editor_saw_it() {
    let all = body(&["第一章", "秋夜。"]);
    let book = Book::new(&all);
    let round = receive(&book);
    let first = book.save("初稿");
    let second = book.save("初稿再存一次");
    let listed = book.versions(None);
    let names: Vec<_> = listed.iter().map(|one| one.name.as_str()).collect();
    assert_eq!(names, ["初稿再存一次", "初稿", "第 1 稿"]);
    assert!(listed.iter().all(|one| one.round == Some(round)));
    assert_eq!(listed[0].kind, VersionKind::Milestone);

    let (text, versions) = (book.at(Area::Text), book.at(Area::Versions));
    book.retype(all[1].id, "秋夜", "冬夜");
    let late = book.save_from("晚了", text, versions).unwrap_err();
    assert!(matches!(
        late,
        ErrorKind::EditStale(EditStale::TextChanged { .. })
    ));
    let late = book.save_from("晚了", book.at(Area::Text), DataVersion(1));
    assert!(matches!(
        late.unwrap_err(),
        ErrorKind::EditStale(EditStale::VersionsChanged { .. })
    ));
    assert_eq!(book.versions(None).len(), 3);
    assert_eq!(book.content(first), all);
    assert_eq!(book.content(second), all);
}

/// 没写是哪一稿的（全部替换以前留的、旧库带来的），算在当时那一稿里；只要一稿的，只给那一稿的。
#[test]
fn a_version_belongs_to_the_round_it_was_made_in() {
    let book = Book::new(&body(&["第一章", "秋夜。"]));
    let first = receive(&book);
    let quiet = book.save("没写稿次的");
    // 稿次按先后认，把时间拉开。
    book.fixture.sql(&format!(
        "UPDATE versions SET created_at = 100 WHERE kind = 'received';
         UPDATE versions SET created_at = 200, round = NULL WHERE id = '{quiet}';"
    ));
    let second = receive(&book);
    let last = book.save("第二稿里的");
    let ids = |round| {
        let all = book.versions(round).into_iter();
        all.map(|one| (one.id, one.round)).collect::<Vec<_>>()
    };
    assert_eq!(ids(Some(first)).len(), 2);
    assert_eq!(ids(Some(first))[0], (quiet, Some(first)));
    assert_eq!(ids(Some(second))[0], (last, Some(second)));
    assert_eq!(ids(None).len(), 4);
}

/// 定为发稿的那一版要标出来：没有被别的顶替的才算。
#[test]
fn the_final_version_is_marked() {
    let book = Book::new(&body(&["第一章"]));
    let (one, two) = (book.save("甲"), book.save("乙"));
    let finals = || {
        let all = book.versions(None).into_iter();
        all.filter(|one| one.is_final)
            .map(|one| one.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(finals(), []);
    book.fixture.sql(&format!(
        "INSERT INTO final_versions (id, version, at) VALUES ('甲', '{one}', 5)"
    ));
    assert_eq!(finals(), [one]);
    book.fixture.sql(&format!(
        "INSERT INTO final_versions (id, version, at, replaces) VALUES ('乙', '{two}', 9, '甲')"
    ));
    assert_eq!(finals(), [two]);
}

#[test]
fn rounds_and_old_text_are_read_as_they_were() {
    let mut all = body(&["第一章", "秋夜。"]);
    let foot = note("注文");
    noted(&mut all[1], 2, foot.id);
    all.push(foot);
    let book = Book::new(&all);
    let round = receive(&book);
    let mut reader = book.fixture.book.read().unwrap();
    let asked = ReadRounds {
        manuscript: book.manuscript,
        after: None,
    };
    let (page, at) = rounds::list(&mut reader, &asked).unwrap();
    assert_eq!(at, book.at(Area::Versions));
    let found = &page.items[0];
    assert_eq!((found.id, found.number), (round, 1));

    let asked = |version| ReadVersionText {
        manuscript: book.manuscript,
        version,
        after: None,
    };
    let page = versions::text(&mut reader, &asked(found.version)).unwrap();
    let texts: Vec<_> = page.items.iter().map(|one| one.text.as_str()).collect();
    assert_eq!(texts, ["第一章", "秋夜。", "注文"]);
    assert_eq!(page.items[0].chapter, all[0].chapter);
    assert_eq!(page.items[1].anchors, all[1].anchors().unwrap());
    let nothing = versions::text(&mut reader, &asked(VersionId::random()));
    assert_eq!(
        nothing.unwrap_err().kind,
        ErrorKind::NotFound(NotFound::Version)
    );
}
