//! 删掉导错的稿次：回到导入以前，留下删除记号；上面做过事的不能删。

use std::{fs::File, sync::Arc};

use ai7_manuscript::{
    paragraphs::{self, ChangeParagraphs, ParagraphChange},
    versions::{
        Content, NewVersion, VersionInfo,
        rounds::{self, NewRound, RoundInfo},
    },
};
use ai7_protocol::ops::versions::{ReadRoundRemoval, ReadRounds, RemoveRound, RoundRemoval};
use ai7_store::{not_written, queue::DataDir, shelf::Shelf};
use serde_json::Map;

use super::*;

/// 收下一稿，照导入返稿将来的样子：先留住现在的，再换掉正文，记下这一稿，作者的批注挂在这一稿名下。
pub(super) fn import(
    book: &Book,
    all: &[Paragraph],
    comments: Vec<(ParagraphId, &'static str)>,
) -> RoundId {
    let (manuscript, id, all) = (book.manuscript, RoundId::random(), all.to_vec());
    let old = book.everything().paragraphs;
    book.write(move |write| {
        if !old.is_empty() && old != all {
            let kept = NewVersion {
                manuscript,
                base: version(write, None, Area::Versions)?,
                info: VersionInfo {
                    id: VersionId::random(),
                    kind: VersionKind::Milestone,
                    name: "导入返稿以前".into(),
                    note: None,
                    previous: None,
                    round: None,
                    detail: Map::new(),
                },
                content: Content::Given(old.clone()),
                created_at: None,
            };
            versions::save(write, &kept)?;
            let mut changes: Vec<_> = old
                .iter()
                .map(|one| ParagraphChange::Remove(one.id))
                .collect();
            changes.push(ParagraphChange::Insert {
                after: None,
                paragraphs: all.clone(),
            });
            let change = ChangeParagraphs {
                manuscript,
                base: version(write, None, Area::Text)?,
                changes,
            };
            paragraphs::change(write, &change)?;
            // 导入返稿会清空撤销记录。
            write
                .execute("DELETE FROM edits", [])
                .map_err(not_written)?;
            let ids: Vec<_> = old.iter().map(|one| one.id).collect();
            ai7_marks::recheck(write, manuscript, &ids)?;
        }
        let new = NewRound {
            manuscript,
            base: version(write, None, Area::Versions)?,
            info: RoundInfo {
                id,
                name: None,
                source: None,
                version: VersionId::random(),
                report: Map::new(),
            },
            number: None,
            content: Content::Given(all.clone()),
            received_at: None,
            origins: vec![],
        };
        rounds::add(write, &new)?;
        for (paragraph, quote) in &comments {
            let add = ai7_marks::AddMarks {
                manuscript,
                text: version(write, None, Area::Text)?,
                marks: vec![NewMark {
                    id: MarkId::random(),
                    kind: ai7_marks::Kind::Comment,
                    anchor: Place::Remembered {
                        position: Position {
                            paragraph: *paragraph,
                            start: 0,
                            end: ai7_text::utf16_len(quote),
                        },
                        quote: (*quote).into(),
                    },
                    replacement: None,
                    body: Some("作者的话".into()),
                    finding: None,
                    round: Some(id),
                    source: Source::Author {
                        name: "自拟".into(),
                    },
                    created_at: None,
                }],
            };
            ai7_marks::add(write, &add)?;
        }
        Ok(id)
    })
    .unwrap()
}

impl Book {
    pub(super) fn removal(&self, round: RoundId) -> Result<RoundRemoval, ErrorKind> {
        let asked = ReadRoundRemoval {
            manuscript: self.manuscript,
            round,
        };
        let mut reader = self.fixture.book.read().unwrap();
        let read = versions::round_removal(&mut reader, &asked);
        read.map_err(|error| error.kind)
    }

    pub(super) fn remove(
        &self,
        round: RoundId,
        basis: wire::RestoreBasis,
    ) -> Result<(), ErrorKind> {
        let asked = RemoveRound {
            manuscript: self.manuscript,
            round,
            basis,
        };
        self.write(move |write| {
            let change = versions::remove_round(write, &asked)?;
            finish(write, change)
        })
    }

    fn rounds(&self) -> Vec<wire::Round> {
        let asked = ReadRounds {
            manuscript: self.manuscript,
            after: None,
        };
        let mut reader = self.fixture.book.read().unwrap();
        rounds::list(&mut reader, &asked).unwrap().0.items
    }

    /// 作者带来的那一条。
    fn author_mark(&self) -> MarkId {
        let reader = self.fixture.book.read().unwrap();
        let sql = "SELECT id FROM marks WHERE round IS NOT NULL";
        let id: String = reader.query_row(sql, [], |row| row.get(0)).unwrap();
        id.parse().unwrap()
    }

    /// 改一条标记，不动正文，照服务的样子记进操作日志。
    fn change_mark(&self, change: MarkChange) {
        let (manuscript, mark) = (self.manuscript, self.author_mark());
        self.write(move |write| {
            let before = ai7_marks::snapshot(write, mark)?;
            let edited = Edited::marks_only(write, manuscript, IntentId::random(), EditKind::Mark)?;
            let asked = ai7_marks::ChangeMarks {
                manuscript,
                base: version(write, None, Area::Marks)?,
                changes: vec![change.clone()],
            };
            ai7_marks::change(write, &asked)?;
            let step = edit::MarkStep {
                mark,
                paragraph: ai7_marks::get(write, mark)?.position.paragraph,
                before,
                after: ai7_marks::snapshot(write, mark)?,
            };
            edit::log(write, &edited, &[step])
        })
        .unwrap();
    }

    pub(super) fn count(&self, sql: &str) -> i64 {
        let reader = self.fixture.book.read().unwrap();
        reader.query_row(sql, [], |row| row.get(0)).unwrap()
    }
}

const IN_USE: ErrorKind = ErrorKind::VersionRefused(VersionRefused::RoundInUse);

/// 两稿：头一稿里写过批注，改过字；第二稿导错了。
fn two_rounds() -> (Book, Vec<Paragraph>, Vec<Paragraph>, RoundId, RoundId) {
    let first = body(&["第一章", "秋夜。", "春风。"]);
    let book = Book::new(&first);
    let one = import(&book, &first, vec![]);
    book.retype(first[1].id, "秋夜", "冬夜");
    book.mark(first[2].id, "春风", None);
    // 导错的是另一本书的稿子，只有头一段碰巧认成同一段。
    let mut wrong = body(&["第一章", "别的书。"]);
    wrong[0] = first[0].clone();
    let two = import(&book, &wrong, vec![(wrong[1].id, "别的书")]);
    (book, first, wrong, one, two)
}

#[test]
fn a_wrong_round_is_removed_and_the_text_comes_back() {
    let (book, first, wrong, one, two) = two_rounds();
    assert_eq!(book.everything().paragraphs, wrong);
    let found = book.removal(two).unwrap();
    assert_eq!((found.versions, found.marks), (1, 1));
    let back_to = book.content(found.back_to);
    book.remove(two, found.basis.clone()).unwrap();
    let now = book.everything();
    assert_eq!(now.paragraphs, back_to);
    assert_eq!(now.texts(), ["第一章", "冬夜。", "春风。"]);
    assert_eq!(now.paragraphs[2].id, first[2].id);
    // 头一稿上的批注还在原来的字上，这一稿带来的没有了。
    assert_eq!(now.marks.len(), 1);
    assert_eq!(book.count("SELECT placed FROM marks"), 1);
    assert!(book.versions(None).iter().all(|one| one.round != Some(two)));
    // 三样都有删除记号，合并时不会从别的电脑再带回来。
    for kind in ["round", "version", "mark"] {
        let sql = format!("SELECT count(*) FROM tombstones WHERE kind = '{kind}'");
        assert_eq!(book.count(&sql), 1, "{kind}");
    }
    assert_eq!(book.history().undo, None);
    // 点两下，或者再问一次。
    let again = book.remove(two, found.basis);
    assert!(matches!(again.unwrap_err(), ErrorKind::EditStale(_)));
    assert_eq!(
        book.removal(two).unwrap_err(),
        ErrorKind::NotFound(NotFound::Round)
    );
    let only = ErrorKind::VersionRefused(VersionRefused::OnlyRound);
    assert_eq!(book.removal(one).unwrap_err(), only);
}

/// 作者带来的加字，和编辑先前的一条加字，回到导入以前会落在同一处：作者那条是要跟着稿次删的，不许占住
/// 位置，把编辑的那条挤成位置待确认。
#[test]
fn a_mark_that_goes_with_the_round_does_not_take_the_place_of_one_that_stays() {
    let first = body(&["第一章", "天黑人散。"]);
    let book = Book::new(&first);
    import(&book, &first, vec![]);
    let paragraph = first[1].id;
    let gap = move |start| Position {
        paragraph,
        start,
        end: start,
    };
    let own = book.mark_at(gap(2), Some("了".into()));
    let mut wrong = first.clone();
    wrong[1].text = "黑，人散。".into();
    let two = import(&book, &wrong, vec![]);
    let manuscript = book.manuscript;
    book.write(move |write| {
        let add = ai7_marks::AddMarks {
            manuscript,
            text: version(write, None, Area::Text)?,
            marks: vec![NewMark {
                id: MarkId::random(),
                kind: ai7_marks::Kind::Suggestion,
                anchor: Place::At(gap(1)),
                replacement: Some("透".into()),
                body: None,
                finding: None,
                round: Some(two),
                source: Source::Author {
                    name: "自拟".into(),
                },
                created_at: None,
            }],
        };
        ai7_marks::add(write, &add).map(drop)
    })
    .unwrap();
    let found = book.removal(two).unwrap();
    assert_eq!(found.marks, 1);
    book.remove(two, found.basis).unwrap();
    let now = book.everything();
    assert_eq!((now.texts()[1], now.marks.len()), ("天黑人散。", 1));
    assert_eq!(look(&book.get(own)), (State::Open, true, 2, 2));
}

/// 收下以后做过的事，一件也不能跟着删没了。
#[test]
fn a_round_that_was_worked_on_cannot_be_removed() {
    type Work = fn(&Book, &[Paragraph]);
    let works: [(&str, Work); 9] = [
        ("改过字", |book, wrong| {
            book.retype(wrong[1].id, "别的", "旁的")
        }),
        ("处置过作者的批注", |book, _| {
            book.decide(book.author_mark(), State::Resolved, None)
                .unwrap();
        }),
        ("改写过作者的批注", |book, _| {
            let mark = book.author_mark();
            book.change_mark(MarkChange::Rewrite {
                mark,
                kind: ai7_marks::Kind::Comment,
                replacement: None,
                body: Some("编辑补的话".into()),
            });
        }),
        ("把作者的批注转成了建议", |book, _| {
            let mark = book.author_mark();
            book.change_mark(MarkChange::Rewrite {
                mark,
                kind: ai7_marks::Kind::Suggestion,
                replacement: Some("旁的书".into()),
                body: None,
            });
        }),
        ("给作者的批注另指过位置", |book, wrong| {
            let mark = book.author_mark();
            book.change_mark(MarkChange::Place {
                mark,
                position: Position {
                    paragraph: wrong[0].id,
                    start: 0,
                    end: 2,
                },
                text: book.at(Area::Text),
            });
        }),
        ("自己写了批注", |book, wrong| {
            book.mark(wrong[1].id, "书", None);
        }),
        ("改了又退回，留过一版", |book, wrong| {
            book.retype(wrong[1].id, "别的", "旁的");
            book.save("改过的");
            book.undo_last().unwrap();
        }),
        ("定过发稿", |book, _| {
            let id = book.save("发稿");
            book.fixture.sql(&format!(
                "INSERT INTO final_versions (id, version, at) VALUES ('甲', '{id}', 5)"
            ));
        }),
        ("导出过", |book, _| {
            let received = book.versions(None)[0].id;
            book.fixture.sql(&format!(
                "INSERT INTO exports (id, manuscript, version)
                 SELECT '甲', manuscript, id FROM versions WHERE id = '{received}'"
            ));
        }),
    ];
    for (what, work) in works {
        let (book, _, wrong, one, two) = two_rounds();
        let basis = book.removal(two).unwrap().basis;
        work(&book, &wrong);
        assert_eq!(book.removal(two), Err(IN_USE), "{what}");
        let before = book.everything();
        // 拿着旧的依据硬删也不行。
        book.remove(two, basis).unwrap_err();
        assert_eq!(book.everything(), before, "{what}");
        assert_eq!(book.removal(one), Err(IN_USE), "后面还有一稿的不能删");
    }
}

/// 起名存过、字和收到时一样的版本，跟着这一稿一起删，事先说清一共几版。
#[test]
fn versions_without_new_words_go_with_the_round() {
    let (book, _, _, _, two) = two_rounds();
    book.save("刚打开就存的");
    let found = book.removal(two).unwrap();
    assert_eq!(found.versions, 2);
    book.remove(two, found.basis).unwrap();
    assert_eq!(book.versions(None).len(), 2);
}

/// 旧库带来的多稿书（FR-MS-074）：最后一稿删得掉，回到上一稿的字，标记和别的稿次都不动。
#[test]
fn the_last_round_of_an_old_book_can_be_removed() {
    let mut found = 0;
    for sample in ["0.7.0.zip", "0.8.2.zip"] {
        let old = ai7_tests::new_data_dir();
        let archive = File::open(ai7_tests::fixture("legacy").join(sample)).unwrap();
        zip::ZipArchive::new(archive)
            .unwrap()
            .extract(&old)
            .unwrap();
        let path = ai7_tests::new_data_dir();
        let dir = Arc::new(DataDir::lock(&path).unwrap());
        let mut shelf = Shelf::open(dir, |_| Ok(()));
        ai7_legacy_import::core::import(&shelf, &old).unwrap();
        let books: Vec<(String, String)> = {
            let reader = shelf.library().read().unwrap();
            let sql = "SELECT id, manuscript FROM books WHERE state = 'ready'";
            let mut query = reader.prepare(sql).unwrap();
            let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)));
            rows.unwrap().map(Result::unwrap).collect()
        };
        for (id, manuscript) in books {
            let id: BookId = id.parse().unwrap();
            let book = Book::of(Fixture {
                book: shelf.book(id),
                path: path.clone(),
                shelf,
                id,
                manuscript: manuscript.parse().unwrap(),
            });
            let rounds = book.rounds();
            if let [one, last] = &rounds[..] {
                found += 1;
                let before = book.everything();
                let removal = book.removal(last.id).unwrap();
                // 旧库没有操作日志，在这一稿上处置过什么，只看得出时间。
                if sample == "0.7.0.zip" {
                    let open = "SELECT id FROM marks WHERE state = 'open' LIMIT 1";
                    let mark: String = {
                        let reader = book.fixture.book.read().unwrap();
                        reader.query_row(open, [], |row| row.get(0)).unwrap()
                    };
                    book.clock.set(Some(last.received_at + 1));
                    book.decide(mark.parse().unwrap(), State::Rejected, None)
                        .unwrap();
                    book.fixture.sql("DELETE FROM edits");
                    assert_eq!(book.removal(last.id), Err(IN_USE));
                } else {
                    let back_to = book.content(removal.back_to);
                    assert_ne!(before.paragraphs, back_to);
                    book.remove(last.id, removal.basis).unwrap();
                    let now = book.everything();
                    assert_eq!(now.paragraphs, back_to);
                    // 旧库的批注都不是这一稿带来的，一条不少，处置也都在。
                    let states = |all: &Everything| -> Vec<(Value, Value)> {
                        let marks = all.marks.iter();
                        let marks = marks.map(|one| serde_json::from_str::<Value>(one).unwrap());
                        marks.map(|one| (one[0].clone(), one[9].clone())).collect()
                    };
                    assert_eq!(states(&now), states(&before));
                    let left: Vec<_> = book.rounds().iter().map(|one| one.id).collect();
                    assert_eq!(left, [one.id]);
                    let gone = "SELECT count(*) FROM tombstones WHERE kind = 'round'";
                    assert_eq!(book.count(gone), 1);
                }
            }
            shelf = book.fixture.shelf;
        }
    }
    assert_eq!(found, 3);
}
