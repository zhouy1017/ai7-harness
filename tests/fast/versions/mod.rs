//! 稿次、版本、比较、恢复、返回和删除导错的稿次：字不丢，处置对得上，只逆转该逆转的。
//!
//! 随机序列在 `random`、`recorded`、`turning` 和 `letters`，种子是固定的。

mod comparing;
mod exact;
mod exported;
mod following;
mod letters;
mod merged;
mod random;
mod recorded;
mod recording;
mod removing;
mod restoring;
mod returning;
mod saving;
mod turning;
mod words;

use std::{cell::Cell, sync::Arc};

use ai7_manuscript::{
    edit::{self, Edited},
    paragraphs::{Paragraph, Part},
    versions::{
        self, Change, Content, MarkThen, VersionKind,
        rounds::{self, NewRound, RoundInfo},
    },
};
use ai7_marks::{Anchor as Place, Decision, MarkChange, NewMark, Source, State};
use ai7_protocol::{
    error::*,
    ids::*,
    message::{Area, DataVersion},
    ops::{
        backup::BackupScope,
        manuscript::{
            Anchor, Anchored, Chapter, CommitEdit, EditChange, EditHistory, EditKind, Half,
            NewParagraph, ReadEditHistory, TextChange, UndoEdit,
        },
        restore::MergeSide,
        versions::{
            self as wire, ReadRestorePreview, ReadRestores, ReadReturnPreview, ReadVersions,
            RestorePreview, RestoreVersion, ReturnConflict, ReturnFromRestore, ReturnPreview,
            SaveVersion,
        },
    },
    position::Position,
};
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    not_written,
    queue::{DataDir, Write, version},
    restore::Package,
    shelf::Shelf,
};
use serde_json::Value;

use crate::{
    manuscript::Fixture,
    restore::{WORK, go},
};

/// 一本书，照服务的样子写：正文、标记和账在同一次写入里。
struct Book {
    fixture: Fixture,
    manuscript: ManuscriptId,
    /// 处置算在什么时候做的。空的是真的现在。
    clock: Cell<Option<i64>>,
}

/// 全部内容。两次一样，就是一样不差。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Everything {
    paragraphs: Vec<Paragraph>,
    marks: Vec<String>,
}

impl Everything {
    fn text(&self, paragraph: ParagraphId) -> Option<&str> {
        let mut all = self.paragraphs.iter();
        all.find(|one| one.id == paragraph)
            .map(|one| one.text.as_str())
    }

    fn texts(&self) -> Vec<&str> {
        self.paragraphs
            .iter()
            .map(|one| one.text.as_str())
            .collect()
    }
}

/// 恢复、返回、删稿次算好以后，服务接着做的几件事。
fn finish(write: &mut Write<'_>, change: Change) -> Result<(), ServiceError> {
    let manuscript = change.manuscript();
    let marks = ai7_marks::put_back(write, manuscript, change.marks())?;
    // 该标成位置待确认的都算到了，没有漏给这里兜底的。
    let missed = ai7_marks::recheck(write, manuscript, change.paragraphs())?;
    assert_eq!(missed, 0, "算出来的标记位置和正文对不上");
    versions::finish(write, change, &marks, ai7_marks::snapshot)
}

impl Book {
    fn new(paragraphs: &[Paragraph]) -> Self {
        Self::of(Fixture::new(paragraphs))
    }

    fn of(fixture: Fixture) -> Self {
        let manuscript = fixture.manuscript;
        Self {
            fixture,
            manuscript,
            clock: Cell::new(None),
        }
    }

    fn write<T: Send + 'static>(
        &self,
        change: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Result<T, ErrorKind> {
        self.fixture.book.run(change).map_err(|error| error.kind)
    }

    fn commit(&self, changes: Vec<EditChange>) -> Result<Edited, ErrorKind> {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let edit = CommitEdit {
                manuscript,
                base: version(write, None, Area::Text)?,
                intent: IntentId::random(),
                changes: changes.clone(),
            };
            let edited = edit::commit_edit(write, &edit)?;
            let marks = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &marks)?;
            Ok(edited)
        })
    }

    /// 把这一段里头一处 `old` 换成 `new`。
    fn retype(&self, paragraph: ParagraphId, old: &str, new: &str) {
        let now = self.everything();
        let text = now.text(paragraph).unwrap();
        let start = ai7_text::utf16_len(&text[..text.find(old).unwrap()]);
        let change = EditChange::Text(TextChange {
            paragraph,
            start,
            end: start + ai7_text::utf16_len(old),
            text: new.into(),
            before_anchors: false,
        });
        self.commit(vec![change]).unwrap();
    }

    fn undo_last(&self) -> Result<(), ErrorKind> {
        self.step_back(self.history().undo.unwrap().intent)
    }

    fn redo_last(&self) -> Result<(), ErrorKind> {
        self.step_back(self.history().redo.unwrap().intent)
    }

    fn step_back(&self, undoes: IntentId) -> Result<(), ErrorKind> {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let asked = UndoEdit {
                manuscript,
                base: edit::history_version(write)?,
                intent: IntentId::random(),
                undoes,
            };
            let (edited, back) = edit::undo(write, &asked, ai7_marks::snapshot)?;
            let mut marks = ai7_marks::follow(write, &edited)?;
            marks.extend(ai7_marks::put_back(write, manuscript, &back)?);
            edit::log(write, &edited, &marks)
        })
    }

    fn history(&self) -> EditHistory {
        let read = ReadEditHistory {
            manuscript: self.manuscript,
        };
        let mut reader = self.fixture.book.read().unwrap();
        edit::history(&mut reader, &read).unwrap().0
    }

    /// 加一条标记。`replacement` 不空的是修改建议。
    fn mark(&self, paragraph: ParagraphId, quote: &str, replacement: Option<&str>) -> MarkId {
        let now = self.everything();
        let text = now.text(paragraph).unwrap();
        let start = ai7_text::utf16_len(&text[..text.find(quote).unwrap()]);
        let position = Position {
            paragraph,
            start,
            end: start + ai7_text::utf16_len(quote),
        };
        self.mark_at(position, replacement.map(Into::into))
    }

    fn mark_at(&self, position: Position, replacement: Option<String>) -> MarkId {
        self.mark_as(MarkId::random(), position, replacement)
    }

    fn mark_as(&self, id: MarkId, position: Position, replacement: Option<String>) -> MarkId {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let mark = NewMark {
                id,
                kind: match replacement {
                    Some(_) => ai7_marks::Kind::Suggestion,
                    None => ai7_marks::Kind::Comment,
                },
                anchor: Place::At(position),
                replacement: replacement.clone(),
                body: Some("自拟的意见".into()),
                finding: None,
                round: None,
                source: Source::Editor,
                created_at: None,
            };
            let add = ai7_marks::AddMarks {
                manuscript,
                text: version(write, None, Area::Text)?,
                marks: vec![mark],
            };
            let edited = Edited::marks_only(write, manuscript, IntentId::random(), EditKind::Mark)?;
            ai7_marks::add(write, &add)?;
            let step = edit::MarkStep {
                mark: id,
                paragraph: position.paragraph,
                before: None,
                after: ai7_marks::snapshot(write, id)?,
            };
            edit::log(write, &edited, &[step])?;
            Ok(id)
        })
        .unwrap()
    }

    /// 改写一条建议的改法，处置不动。
    fn rewrite(&self, mark: MarkId, words: &str) {
        self.turn(mark, Some(words));
    }

    /// 改成换成 `words` 的建议；空的是改成批注。
    fn turn(&self, mark: MarkId, words: Option<&str>) {
        let (manuscript, words) = (self.manuscript, words.map(str::to_owned));
        self.write(move |write| {
            let now = ai7_marks::get(write, mark)?;
            let before = ai7_marks::snapshot(write, mark)?;
            let edited = Edited::marks_only(write, manuscript, IntentId::random(), EditKind::Mark)?;
            let change = ai7_marks::ChangeMarks {
                manuscript,
                base: version(write, None, Area::Marks)?,
                changes: vec![MarkChange::Rewrite {
                    mark,
                    kind: match words {
                        Some(_) => ai7_marks::Kind::Suggestion,
                        None => ai7_marks::Kind::Comment,
                    },
                    replacement: words.clone(),
                    body: now.body,
                }],
            };
            ai7_marks::change(write, &change)?;
            let step = edit::MarkStep {
                mark,
                paragraph: now.position.paragraph,
                before,
                after: ai7_marks::snapshot(write, mark)?,
            };
            edit::log(write, &edited, &[step])
        })
        .unwrap();
    }

    /// 处置一条。接受修改建议的，在同一次写入里改稿，和标记栏将来的做法一样。
    fn decide(&self, mark: MarkId, state: State, applied: Option<&str>) -> Result<(), ErrorKind> {
        let manuscript = self.manuscript;
        let applied = applied.map(str::to_owned);
        let at = self.clock.get();
        self.write(move |write| {
            let now = ai7_marks::get(write, mark)?;
            let before = ai7_marks::snapshot(write, mark)?;
            let text = match (state, &now.replacement) {
                (State::Accepted, Some(replacement)) if now.state != State::Accepted => {
                    if !now.placed {
                        return Err(
                            ErrorKind::PositionInvalid(PositionInvalid::NoSuchParagraph).into()
                        );
                    }
                    Some(applied.clone().unwrap_or_else(|| replacement.clone()))
                }
                _ => None,
            };
            let mut steps = Vec::new();
            let edited = match text {
                Some(text) => {
                    let edit = CommitEdit {
                        manuscript,
                        base: version(write, None, Area::Text)?,
                        intent: IntentId::random(),
                        changes: vec![EditChange::Text(TextChange {
                            paragraph: now.position.paragraph,
                            start: now.position.start,
                            end: now.position.end,
                            text,
                            before_anchors: false,
                        })],
                    };
                    let edited = edit::change(write, &edit, EditKind::Decide)?;
                    let moved = ai7_marks::follow(write, &edited)?;
                    steps = ai7_marks::clash(write, mark, moved)?;
                    edited
                }
                None => {
                    Edited::marks_only(write, manuscript, IntentId::random(), EditKind::Decide)?
                }
            };
            let change = ai7_marks::ChangeMarks {
                manuscript,
                base: version(write, None, Area::Marks)?,
                changes: vec![MarkChange::Decide(Decision {
                    id: DecisionId::random(),
                    mark,
                    state,
                    reason: None,
                    applied: applied.clone(),
                    at,
                })],
            };
            let middle = ai7_marks::snapshot(write, mark)?;
            ai7_marks::change(write, &change)?;
            steps.push(edit::MarkStep {
                mark,
                paragraph: now.position.paragraph,
                before: if steps.iter().any(|step| step.mark == mark) {
                    middle
                } else {
                    before
                },
                after: ai7_marks::snapshot(write, mark)?,
            });
            edit::log(write, &edited, &steps)
        })
    }

    fn get(&self, mark: MarkId) -> ai7_marks::Mark {
        ai7_marks::get(&self.fixture.book.read().unwrap(), mark).unwrap()
    }

    fn everything(&self) -> Everything {
        let mut reader = self.fixture.book.read().unwrap();
        let mut paragraphs = Vec::new();
        for part in [Part::Body, Part::Footnote, Part::Endnote] {
            let mut after = None;
            loop {
                let page = ai7_manuscript::paragraphs::page(
                    &mut reader,
                    self.manuscript,
                    part,
                    after.as_ref(),
                );
                let (page, _) = page.unwrap();
                assert!(page.unreadable.is_empty());
                paragraphs.extend(page.items);
                after = page.next;
                if after.is_none() {
                    break;
                }
            }
        }
        let marks = "SELECT json_array(id, kind, paragraph, range_start, range_end, placed, quote,
                                       replacement, body, state, source, created_at)
                     FROM marks ORDER BY id";
        let mut marks = reader.prepare(marks).unwrap();
        let marks = marks.query_map([], |row| row.get(0)).unwrap();
        Everything {
            paragraphs,
            marks: marks.collect::<Result<_, _>>().unwrap(),
        }
    }

    fn at(&self, area: Area) -> DataVersion {
        version(&self.fixture.book.read().unwrap(), None, area).unwrap()
    }

    /// 起名存一版。
    fn save(&self, name: &str) -> VersionId {
        let (text, versions) = (self.at(Area::Text), self.at(Area::Versions));
        self.save_from(name, text, versions).unwrap()
    }

    fn save_from(
        &self,
        name: &str,
        text: DataVersion,
        base: DataVersion,
    ) -> Result<VersionId, ErrorKind> {
        let asked = SaveVersion {
            manuscript: self.manuscript,
            base,
            text,
            version: VersionId::random(),
            name: name.into(),
            note: None,
        };
        self.write(move |write| versions::save_named(write, &asked).map(|()| asked.version))
    }

    fn versions(&self, round: Option<RoundId>) -> Vec<wire::Version> {
        let asked = ReadVersions {
            manuscript: self.manuscript,
            round,
            after: None,
        };
        let mut reader = self.fixture.book.read().unwrap();
        versions::list(&mut reader, &asked).unwrap().0.items
    }

    fn content(&self, version: VersionId) -> Vec<Paragraph> {
        let reader = self.fixture.book.read().unwrap();
        let (mut all, mut after) = (Vec::new(), None);
        loop {
            let page = versions::content(&reader, version, after.as_ref()).unwrap();
            assert!(page.unreadable.is_empty());
            all.extend(page.items);
            after = page.next;
            if after.is_none() {
                return all;
            }
        }
    }

    fn preview(&self, version: VersionId) -> RestorePreview {
        self.try_preview(version).unwrap()
    }

    fn try_preview(&self, version: VersionId) -> Result<RestorePreview, ErrorKind> {
        let asked = ReadRestorePreview {
            manuscript: self.manuscript,
            version,
        };
        let mut reader = self.fixture.book.read().unwrap();
        let read = versions::restore_preview(&mut reader, &asked);
        read.map_err(|error| error.kind)
    }

    fn restore(&self, version: VersionId) -> RestoreId {
        self.restore_from(version, self.preview(version).basis)
            .unwrap()
    }

    fn restore_from(
        &self,
        version: VersionId,
        basis: wire::RestoreBasis,
    ) -> Result<RestoreId, ErrorKind> {
        let asked = RestoreVersion {
            manuscript: self.manuscript,
            restore: RestoreId::random(),
            version,
            basis,
        };
        self.write(move |write| {
            let change = versions::restore(write, &asked)?;
            finish(write, change)?;
            Ok(asked.restore)
        })
    }

    fn restores(&self) -> Vec<RestoreId> {
        let asked = ReadRestores {
            manuscript: self.manuscript,
        };
        let mut reader = self.fixture.book.read().unwrap();
        let (all, version) = versions::restores(&mut reader, &asked).unwrap();
        assert_eq!(version, self.at(Area::Versions));
        all.into_iter().map(|one| one.restore).collect()
    }

    fn return_preview(&self, restore: RestoreId) -> Result<ReturnPreview, ErrorKind> {
        let asked = ReadReturnPreview {
            manuscript: self.manuscript,
            restore,
        };
        let mut reader = self.fixture.book.read().unwrap();
        let read = versions::return_preview(&mut reader, &asked);
        read.map_err(|error| error.kind)
    }

    fn go_back(&self, restore: RestoreId) -> RestoreId {
        self.go_back_from(restore, self.return_preview(restore).unwrap().basis)
            .unwrap()
    }

    fn go_back_from(
        &self,
        returns: RestoreId,
        basis: wire::RestoreBasis,
    ) -> Result<RestoreId, ErrorKind> {
        let asked = ReturnFromRestore {
            manuscript: self.manuscript,
            restore: RestoreId::random(),
            returns,
            basis,
        };
        self.write(move |write| {
            let change = versions::return_back(write, &asked)?;
            finish(write, change)?;
            Ok(asked.restore)
        })
    }

    /// 照导入的次序收下现在的稿件：先记这一稿和收到时的那一版，再写作者带来的修订，
    /// 最后把标记补记到那一版里。返回那一版。
    fn received(&self, revisions: &[(MarkId, Position, String)]) -> VersionId {
        let (manuscript, id) = (self.manuscript, VersionId::random());
        let round = RoundId::random();
        let marks: Vec<_> = revisions
            .iter()
            .map(|(mark, position, words)| NewMark {
                id: *mark,
                kind: ai7_marks::Kind::Suggestion,
                anchor: Place::At(*position),
                replacement: Some(words.clone()),
                body: None,
                finding: None,
                round: Some(round),
                source: Source::Author {
                    name: "自拟".into(),
                },
                created_at: None,
            })
            .collect();
        self.write(move |write| {
            let text = version(write, None, Area::Text)?;
            let new = NewRound {
                manuscript,
                base: version(write, None, Area::Versions)?,
                info: RoundInfo {
                    id: round,
                    name: None,
                    source: None,
                    version: id,
                    report: serde_json::Map::new(),
                },
                number: None,
                content: Content::Current { text },
                received_at: None,
                origins: vec![],
            };
            rounds::add(write, &new)?;
            let add = ai7_marks::AddMarks {
                manuscript,
                text,
                marks: marks.clone(),
            };
            ai7_marks::add(write, &add)?;
            versions::record_marks(write, manuscript, id)
        })
        .unwrap();
        id
    }

    /// 这台现在的整个库，打成一个包。
    fn package(&self) -> std::path::PathBuf {
        let to = ai7_tests::new_data_dir().join("包.zip");
        let shelf = &self.fixture.shelf;
        backup::write(shelf, Scope::Library, &to, IfDamaged::Stop, &mut |_| {
            std::ops::ControlFlow::Continue(())
        })
        .unwrap();
        to
    }

    /// 另一台电脑：把这台现在的库整个恢复过去。
    fn copy(&self) -> Self {
        let path = ai7_tests::new_data_dir();
        let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
        let package = self.package();
        let opened = Package::open(&shelf, &package, PackageId::random(), &mut go).unwrap();
        let done = opened.restore(&shelf, BackupScope::Library, &mut go);
        done.unwrap();
        let there = Fixture {
            path,
            book: shelf.book(self.fixture.id),
            shelf,
            id: self.fixture.id,
            manuscript: self.manuscript,
        };
        drop(opened);
        Self::of(there).restarted()
    }

    /// 合并另一台的备份，两边都改过的照 `side` 选。
    fn merged(self, other: &Self, side: MergeSide) -> Self {
        let (shelf, package) = (&self.fixture.shelf, other.package());
        let opened = Package::open(shelf, &package, PackageId::random(), &mut go).unwrap();
        let seen = opened.preview_merge(shelf, &mut go).unwrap();
        let done = opened.apply_merge(shelf, &seen, &[], Some(side), WORK, &mut go);
        done.unwrap();
        drop(opened);
        self.restarted()
    }

    /// 换过整套以后，像服务重启那样重新打开。
    fn restarted(self) -> Self {
        let Fixture {
            path,
            shelf,
            book,
            id,
            manuscript,
        } = self.fixture;
        drop((book, shelf));
        let shelf = Shelf::open(Arc::new(DataDir::lock(&path).unwrap()), |_| Ok(()));
        Self::of(Fixture {
            path,
            book: shelf.book(id),
            shelf,
            id,
            manuscript,
        })
    }

    /// 装作过了这么多秒：已经写下的处置、恢复、版本和稿次都往前挪。
    fn wait(&self, seconds: i64) {
        self.write(move |write| {
            for (table, column) in [
                ("mark_decisions", "at"),
                ("restores", "at"),
                ("versions", "created_at"),
                ("rounds", "received_at"),
            ] {
                // 账不能改，先把拦着的触发器拿掉，改完照原样装回去。
                let guards: Vec<(String, String)> = write
                    .prepare(
                        "SELECT name, sql FROM sqlite_master
                         WHERE type = 'trigger' AND tbl_name = ?1 AND sql LIKE '%BEFORE UPDATE%'",
                    )
                    .and_then(|mut query| {
                        let rows =
                            query.query_map([table], |row| Ok((row.get(0)?, row.get(1)?)))?;
                        rows.collect()
                    })
                    .map_err(not_written)?;
                for (name, _) in &guards {
                    write
                        .execute_batch(&format!("DROP TRIGGER {name}"))
                        .map_err(not_written)?;
                }
                write
                    .execute_batch(&format!(
                        "UPDATE {table} SET {column} = {column} - {seconds}"
                    ))
                    .map_err(not_written)?;
                for (_, guard) in &guards {
                    write.execute_batch(guard).map_err(not_written)?;
                }
            }
            Ok(())
        })
        .unwrap();
    }

    /// 装作这一版是早先的程序存的：没有记过标记。
    fn forget(&self, version: VersionId) {
        self.fixture.sql(&format!(
            "UPDATE version_chapters SET marks = NULL WHERE version = '{version}'"
        ));
    }

    /// 这一版每一章记着的标记，照章的先后。没有记过的是空的。
    fn records(&self, version: VersionId) -> Vec<Option<Vec<Value>>> {
        let reader = self.fixture.book.read().unwrap();
        let sql = "SELECT marks FROM version_chapters WHERE version = ?1 ORDER BY place";
        let mut query = reader.prepare(sql).unwrap();
        let rows = query
            .query_map([version.to_string()], |row| row.get::<_, Option<String>>(0))
            .unwrap();
        let read = |text: String| serde_json::from_str(&text).unwrap();
        rows.map(|row| row.unwrap().map(read)).collect()
    }

    /// 恢复到这一版以后每条标记会是什么样子，只看不做。
    fn foreseen(&self, version: VersionId) -> Vec<MarkThen> {
        let reader = self.fixture.book.read().unwrap();
        versions::marks_once_restored(&reader, self.manuscript, version).unwrap()
    }

    /// 那一次恢复或返回以前留下的一版。
    fn kept(&self, restore: RestoreId) -> VersionId {
        let reader = self.fixture.book.read().unwrap();
        let kept: String = reader
            .query_row(
                "SELECT kept FROM restores WHERE id = ?1",
                [restore.to_string()],
                |row| row.get(0),
            )
            .unwrap();
        kept.parse().unwrap()
    }

    /// 那一次动过的标记：各算哪一种，前后各是什么样子。
    fn effects(&self, restore: RestoreId) -> Vec<(MarkId, String, Value, Value)> {
        let reader = self.fixture.book.read().unwrap();
        let mut query = reader
            .prepare("SELECT mark, effect, before, after FROM restore_marks WHERE restore = ?1")
            .unwrap();
        let rows = query
            .query_map([restore.to_string()], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .unwrap();
        rows.map(|row| {
            let (mark, effect, before, after) = row.unwrap();
            let json = |text: String| serde_json::from_str(&text).unwrap();
            (mark.parse().unwrap(), effect, json(before), json(after))
        })
        .collect()
    }

    fn effect(&self, restore: RestoreId, mark: MarkId) -> Option<String> {
        let all = self.effects(restore).into_iter();
        all.into_iter().find(|one| one.0 == mark).map(|one| one.1)
    }
}

/// 一条标记的样子：处置、认没认得位置、在哪里。
fn look(mark: &ai7_marks::Mark) -> (State, bool, u32, u32) {
    let Position { start, end, .. } = mark.position;
    (mark.state, mark.placed, start, end)
}

fn at(paragraph: ParagraphId, start: u32, end: u32) -> Position {
    Position {
        paragraph,
        start,
        end,
    }
}

/// 几段普通的正文，头一段开一章。
fn body(texts: &[&str]) -> Vec<Paragraph> {
    let mut all: Vec<_> = texts.iter().map(|text| Paragraph::body(*text)).collect();
    all[0].level = 1;
    all[0].chapter = Some(Chapter {
        id: ChapterId::random(),
        title: None,
    });
    all
}

fn note(text: &str) -> Paragraph {
    Paragraph {
        part: Part::Footnote,
        ..Paragraph::body(text)
    }
}

fn noted(paragraph: &mut Paragraph, at: u32, note: ParagraphId) {
    let mut anchors = paragraph.anchors().unwrap();
    anchors.push(Anchor {
        at,
        what: Anchored::Note { note },
    });
    anchors.sort_by_key(|anchor| anchor.at);
    paragraph.set_anchors(&anchors).unwrap();
}
