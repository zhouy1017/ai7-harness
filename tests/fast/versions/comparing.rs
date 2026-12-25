//! 两版比较：按章说增删改，按段给出改在哪里。

use ai7_protocol::ops::versions::{
    ChangeKind as Kind, ChapterDifference, CompareChapter, CompareVersions, ParagraphDifference,
    TextPiece, VersionSide,
};

use super::*;

fn chapters(book: &Book, old: VersionSide, new: VersionSide) -> Vec<ChapterDifference> {
    let asked = CompareVersions {
        manuscript: book.manuscript,
        old,
        new,
        after: None,
    };
    let mut reader = book.fixture.book.read().unwrap();
    let (page, at) = versions::compare(&mut reader, &asked).unwrap();
    let now = [old, new].contains(&VersionSide::Now);
    let expected = if now {
        book.at(Area::Text)
    } else {
        DataVersion(0)
    };
    assert_eq!(at, expected, "有一边是现在的，才跟着正文过期");
    page.items
}

fn paragraphs(
    book: &Book,
    old: VersionSide,
    new: VersionSide,
    chapter: Option<ChapterId>,
) -> Vec<ParagraphDifference> {
    let (mut all, mut after) = (Vec::new(), None);
    loop {
        let asked = CompareChapter {
            manuscript: book.manuscript,
            old,
            new,
            chapter,
            after,
        };
        let mut reader = book.fixture.book.read().unwrap();
        let (page, _) = versions::compare_chapter(&mut reader, &asked).unwrap();
        all.extend(page.items);
        after = page.next;
        if after.is_none() {
            return all;
        }
    }
}

/// 三章的书：头一章没动，第二章有改有加有删，第三章整章没了，又新起一章，注文算在引用它的那一章里。
#[test]
fn chapters_say_what_was_added_removed_and_changed() {
    let mut all = body(&["第一章", "一样的。"]);
    all.extend(body(&["第二章", "要改的话。", "要删的话。", "带注的话。"]));
    all.extend(body(&["第三章", "整章不要了。"]));
    let foot = note("原来的注");
    noted(&mut all[5], 2, foot.id);
    all.push(foot.clone());
    let book = Book::new(&all);
    let old = VersionSide::Version {
        version: book.save("甲"),
    };
    assert!(
        chapters(&book, old, VersionSide::Now)
            .iter()
            .all(|one| one.change == Kind::Same)
    );

    book.retype(all[3].id, "要改", "改过");
    book.retype(foot.id, "原来", "后来");
    let (added, opening) = (ParagraphId::random(), ParagraphId::random());
    let fresh = Chapter {
        id: ChapterId::random(),
        title: Some("新起的一章".into()),
    };
    let plain = |id, text: &str| NewParagraph {
        id,
        text: text.into(),
        level: 0,
    };
    book.commit(vec![
        EditChange::Remove {
            paragraph: all[4].id,
        },
        EditChange::Insert {
            after: Some(all[5].id),
            paragraphs: vec![plain(added, "加的话。"), plain(opening, "新起的一章")],
        },
        EditChange::Chapter {
            paragraph: opening,
            chapter: Some(fresh.clone()),
        },
        EditChange::Remove {
            paragraph: all[7].id,
        },
        EditChange::Chapter {
            paragraph: all[6].id,
            chapter: None,
        },
        EditChange::Remove {
            paragraph: all[6].id,
        },
    ])
    .unwrap();
    let id = |nth: usize| all[nth].chapter.as_ref().unwrap().id;
    let found = chapters(&book, old, VersionSide::Now);
    let short: Vec<_> = found
        .iter()
        .map(|one| {
            (
                one.title.as_str(),
                one.change,
                one.added,
                one.removed,
                one.changed,
            )
        })
        .collect();
    assert_eq!(
        short,
        [
            ("第一章", Kind::Same, 0, 0, 0),
            // 改过的是正文一段、注文一段。
            ("第二章", Kind::Changed, 1, 1, 2),
            ("第三章", Kind::Removed, 0, 2, 0),
            ("新起的一章", Kind::Added, 1, 0, 0),
        ]
    );
    assert_eq!(found[2].chapter, Some(id(6)));

    let second = paragraphs(&book, old, VersionSide::Now, Some(id(2)));
    let short: Vec<_> = second
        .iter()
        .map(|one| (one.paragraph, one.change))
        .collect();
    assert_eq!(
        short,
        [
            (all[2].id, Kind::Same),
            (all[3].id, Kind::Changed),
            (all[4].id, Kind::Removed),
            (all[5].id, Kind::Same),
            (added, Kind::Added),
            (foot.id, Kind::Changed),
        ]
    );
    assert_eq!(
        second[1].pieces,
        [
            TextPiece::Removed("要".into()),
            TextPiece::Same("改".into()),
            TextPiece::Added("过".into()),
            TextPiece::Same("的话。".into()),
        ]
    );
    assert_eq!(second[2].old.as_ref().unwrap().text, "要删的话。");
    assert_eq!(second[2].new, None);
    assert_eq!(second[4].old, None);

    // 两边都是存下的，倒过来比也对。
    let new = VersionSide::Version {
        version: book.save("乙"),
    };
    let back = chapters(&book, new, old);
    assert_eq!((back[1].added, back[1].removed), (1, 1));
    assert_eq!(
        back.iter().filter(|one| one.change == Kind::Added).count(),
        1
    );
}

/// 整章挪了地方，字没有变，就只说挪了；一段挪到别的章，不当成删一段又加一段的新字。
#[test]
fn moving_is_not_told_as_rewriting() {
    let mut all = body(&["第一章", "甲甲甲。"]);
    all.extend(body(&["第二章", "乙乙乙。"]));
    all.extend(body(&["第三章", "丙丙丙。"]));
    let book = Book::new(&all);
    let old = VersionSide::Version {
        version: book.save("甲"),
    };
    // 第三章挪到最前面。
    book.commit(vec![
        EditChange::Move {
            paragraph: all[4].id,
            after: None,
        },
        EditChange::Move {
            paragraph: all[5].id,
            after: Some(all[4].id),
        },
    ])
    .unwrap();
    let kinds: Vec<_> = chapters(&book, old, VersionSide::Now)
        .iter()
        .map(|one| (one.title.clone(), one.change))
        .collect();
    assert_eq!(
        kinds,
        [
            ("第三章".to_owned(), Kind::Moved),
            ("第一章".to_owned(), Kind::Same),
            ("第二章".to_owned(), Kind::Same),
        ]
    );
    book.commit(vec![EditChange::Move {
        paragraph: all[1].id,
        after: Some(all[3].id),
    }])
    .unwrap();
    let second = paragraphs(
        &book,
        old,
        VersionSide::Now,
        Some(all[2].chapter.as_ref().unwrap().id),
    );
    let last = second.last().unwrap();
    assert_eq!((last.paragraph, last.change), (all[1].id, Kind::Moved));
    let counts = chapters(&book, old, VersionSide::Now);
    assert!(counts.iter().all(|one| (one.added, one.removed) == (0, 0)));
}

/// 段很多的一章分页给，不重不漏。
#[test]
fn a_long_chapter_comes_in_pages() {
    let texts: Vec<_> = (0..450).map(|nth| format!("第{nth}段")).collect();
    let texts: Vec<_> = texts.iter().map(String::as_str).collect();
    let all = body(&texts);
    let book = Book::new(&all);
    let old = VersionSide::Version {
        version: book.save("甲"),
    };
    book.retype(all[430].id, "第", "改");
    let chapter = all[0].chapter.as_ref().map(|one| one.id);
    let found = paragraphs(&book, old, VersionSide::Now, chapter);
    let ids: Vec<_> = found.iter().map(|one| one.paragraph).collect();
    assert_eq!(ids, all.iter().map(|one| one.id).collect::<Vec<_>>());
    let changed = found.iter().position(|one| one.change != Kind::Same);
    assert_eq!(changed, Some(430));
    let nowhere = VersionSide::Version {
        version: VersionId::random(),
    };
    let asked = CompareVersions {
        manuscript: book.manuscript,
        old: nowhere,
        new: VersionSide::Now,
        after: None,
    };
    let mut reader = book.fixture.book.read().unwrap();
    let error = versions::compare(&mut reader, &asked).unwrap_err();
    assert_eq!(error.kind, ErrorKind::NotFound(NotFound::Version));
}

/// 只有一章一段的短章多到一页放不下：一章不漏，也不重。
#[test]
fn many_short_chapters_come_in_pages() {
    let all: Vec<_> = (0..1200)
        .flat_map(|nth| body(&[&format!("第{nth}章")]))
        .collect();
    let book = Book::new(&all);
    let old = VersionSide::Version {
        version: book.save("甲"),
    };
    book.retype(all[1100].id, "第", "改");
    let (mut found, mut after) = (Vec::new(), None);
    loop {
        let asked = CompareVersions {
            manuscript: book.manuscript,
            old,
            new: VersionSide::Now,
            after,
        };
        let mut reader = book.fixture.book.read().unwrap();
        let (page, _) = versions::compare(&mut reader, &asked).unwrap();
        found.extend(page.items);
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    let ids: Vec<_> = found.iter().map(|one| one.chapter).collect();
    let wanted: Vec<_> = all
        .iter()
        .map(|one| one.chapter.as_ref().map(|chapter| chapter.id))
        .collect();
    assert_eq!(ids, wanted);
    let changed = found.iter().position(|one| one.change != Kind::Same);
    assert_eq!(changed, Some(1100));
}

/// 只改章名、只把中间一段定成新的一章：算变了，可是一段也没有增删改。
#[test]
fn renaming_and_dividing_change_no_paragraph() {
    let all = body(&["第一章", "甲。", "乙。"]);
    let book = Book::new(&all);
    let old = VersionSide::Version {
        version: book.save("甲"),
    };
    let first = all[0].chapter.as_ref().unwrap().id;
    let second = ChapterId::random();
    let open = |nth: usize, id, title: &str| EditChange::Chapter {
        paragraph: all[nth].id,
        chapter: Some(Chapter {
            id,
            title: Some(title.into()),
        }),
    };
    book.commit(vec![open(0, first, "起")]).unwrap();
    let told = |found: Vec<ChapterDifference>| -> Vec<_> {
        found
            .into_iter()
            .map(|one| (one.title, one.change, one.added + one.removed + one.changed))
            .collect()
    };
    assert_eq!(
        told(chapters(&book, old, VersionSide::Now)),
        [("起".into(), Kind::Changed, 0)]
    );
    book.commit(vec![open(2, second, "新的一章")]).unwrap();
    assert_eq!(
        told(chapters(&book, old, VersionSide::Now)),
        [
            ("起".into(), Kind::Changed, 0),
            ("新的一章".into(), Kind::Added, 0)
        ]
    );
}
