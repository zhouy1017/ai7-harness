//! 编辑：错写、重写、写错地方都不行，撤销要一样不差地退回。
//!
//! 随机序列在 `random`，种子是固定的。前端推的位置和这里推的位置逐处核对，用同目录的 `carried.json`，
//! 由 `random` 生成并核对，前端的 `web/tests/manuscript/` 读同一份。

mod random;
mod steps;
mod undoing;

use ai7_manuscript::{
    edit::{self, Edited},
    paragraphs::{Paragraph, Part},
};
use ai7_marks::{Anchor as Place, MarkChange, NewMark, Source, State};
use ai7_protocol::{
    error::*,
    ids::*,
    message::{Area, DataVersion},
    ops::manuscript::{
        Chapter, CommitEdit, EditChange, EditHistory, EditKind, Half, NewParagraph,
        ReadEditHistory, TextChange, UndoEdit,
    },
    position::Position,
};
use ai7_store::queue::{Write, version};

use crate::manuscript::Fixture;

/// 一本书，照服务的样子写：改稿、推标记、记日志在同一次写入里。
struct Book {
    fixture: Fixture,
    manuscript: ManuscriptId,
}

/// 全部内容：每一段和它开的章，每一条标记，都按先后。两次一样，就是一样不差。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Everything {
    paragraphs: Vec<Paragraph>,
    marks: Vec<String>,
}

impl Book {
    fn new(paragraphs: &[Paragraph]) -> Self {
        let fixture = Fixture::new(paragraphs);
        let manuscript = fixture.manuscript;
        Self {
            fixture,
            manuscript,
        }
    }

    /// 在一次写入里做 `change`，拿回它的结果。报错就整个退回。
    fn write<T: Send + 'static>(
        &self,
        change: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Result<T, ErrorKind> {
        self.fixture.book.run(change).map_err(|error| error.kind)
    }

    fn commit(&self, intent: IntentId, changes: Vec<EditChange>) -> Result<Edited, ErrorKind> {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let edit = CommitEdit {
                manuscript,
                base: version(write, None, Area::Text)?,
                intent,
                changes: changes.clone(),
            };
            let edited = edit::commit_edit(write, &edit)?;
            let marks = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &marks)?;
            Ok(edited)
        })
    }

    /// 单独一步，返回它的号。
    fn step(&self, changes: Vec<EditChange>) -> IntentId {
        let intent = IntentId::random();
        self.commit(intent, changes).unwrap();
        intent
    }

    /// 撤销指定的一步，返回这次撤销自己的号。
    fn undo(&self, undoes: IntentId) -> Result<IntentId, ErrorKind> {
        let (manuscript, intent) = (self.manuscript, IntentId::random());
        self.write(move |write| {
            let asked = UndoEdit {
                manuscript,
                base: edit::history_version(write)?,
                intent,
                undoes,
            };
            let (edited, back) = edit::undo(write, &asked, ai7_marks::snapshot)?;
            let mut marks = ai7_marks::follow(write, &edited)?;
            marks.extend(ai7_marks::put_back(write, manuscript, &back)?);
            edit::log(write, &edited, &marks)?;
            Ok(intent)
        })
    }

    fn history(&self) -> EditHistory {
        let read = ReadEditHistory {
            manuscript: self.manuscript,
        };
        let mut reader = self.fixture.book.read().unwrap();
        edit::history(&mut reader, &read).unwrap().0
    }

    /// 只动标记的一步。
    fn mark_step(&self, kind: EditKind, changes: Vec<MarkChange>) -> IntentId {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let edited = Edited::marks_only(write, manuscript, IntentId::random(), kind)?;
            let touched: Vec<MarkId> = changes
                .iter()
                .map(|change| match change {
                    MarkChange::Rewrite { mark, .. }
                    | MarkChange::Place { mark, .. }
                    | MarkChange::Remove(mark) => *mark,
                    MarkChange::Decide(decision) => decision.mark,
                    MarkChange::Reply(reply) => reply.mark,
                })
                .collect();
            let before = touched
                .iter()
                .map(|mark| ai7_marks::snapshot(write, *mark))
                .collect::<Result<Vec<_>, _>>()?;
            let change = ai7_marks::ChangeMarks {
                manuscript,
                base: version(write, None, Area::Marks)?,
                changes: changes.clone(),
            };
            ai7_marks::change(write, &change)?;
            let mut steps = Vec::new();
            for (mark, before) in touched.into_iter().zip(before) {
                let after = ai7_marks::snapshot(write, mark)?;
                let there = before.as_ref().unwrap();
                steps.push(edit::MarkStep {
                    mark,
                    paragraph: there["paragraph"].as_str().unwrap().parse().unwrap(),
                    before,
                    after,
                });
            }
            edit::log(write, &edited, &steps)?;
            Ok(edited.intent)
        })
        .unwrap()
    }

    /// 编辑加一条批注，也是一步。
    fn comment(&self, position: Position) -> (IntentId, MarkId) {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let mark = MarkId::random();
            let intent = IntentId::random();
            let edited = Edited::marks_only(write, manuscript, intent, EditKind::Mark)?;
            let add = ai7_marks::AddMarks {
                manuscript,
                text: version(write, None, Area::Text)?,
                marks: vec![comment(mark, position)],
            };
            ai7_marks::add(write, &add)?;
            let step = edit::MarkStep {
                mark,
                paragraph: position.paragraph,
                before: None,
                after: ai7_marks::snapshot(write, mark)?,
            };
            edit::log(write, &edited, &[step])?;
            Ok((intent, mark))
        })
        .unwrap()
    }

    fn mark(&self, mark: MarkId) -> ai7_marks::Mark {
        ai7_marks::get(&self.fixture.book.read().unwrap(), mark).unwrap()
    }

    fn everything(&self) -> Everything {
        let mut reader = self.fixture.book.read().unwrap();
        let mut paragraphs = Vec::new();
        for part in [Part::Body, Part::Footnote, Part::Endnote] {
            let page = ai7_manuscript::paragraphs::page(&mut reader, self.manuscript, part, None);
            let (page, _) = page.unwrap();
            assert_eq!((page.unreadable, page.next), (vec![], None));
            paragraphs.extend(page.items);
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

    fn now(&self, paragraph: ParagraphId) -> Result<Paragraph, ServiceError> {
        ai7_manuscript::paragraphs::get(&self.fixture.book.read().unwrap(), paragraph)
    }

    fn texts(&self) -> Vec<String> {
        let all = self.everything().paragraphs;
        all.into_iter().map(|one| one.text).collect()
    }

    fn text_version(&self) -> DataVersion {
        version(&self.fixture.book.read().unwrap(), None, Area::Text).unwrap()
    }
}

fn comment(mark: MarkId, position: Position) -> NewMark {
    NewMark {
        id: mark,
        kind: ai7_marks::Kind::Comment,
        anchor: Place::At(position),
        replacement: None,
        body: Some("再想想".into()),
        finding: None,
        round: None,
        source: Source::Editor,
        created_at: Some(1_700_000_000),
    }
}

fn decide(mark: MarkId, state: State) -> MarkChange {
    MarkChange::Decide(ai7_marks::Decision {
        id: DecisionId::random(),
        mark,
        state,
        reason: None,
        applied: None,
        at: None,
    })
}

fn body(texts: &[&str]) -> Vec<Paragraph> {
    texts.iter().map(|text| Paragraph::body(*text)).collect()
}

fn chapter(title: Option<&str>) -> Chapter {
    Chapter {
        id: ChapterId::random(),
        title: title.map(Into::into),
    }
}

fn at(paragraph: ParagraphId, start: u32, end: u32) -> Position {
    Position {
        paragraph,
        start,
        end,
    }
}

fn text(paragraph: ParagraphId, start: u32, end: u32, text: &str) -> EditChange {
    EditChange::Text(TextChange {
        paragraph,
        start,
        end,
        text: text.into(),
        before_anchors: false,
    })
}

/// 同 [`text`]，光标在注号和图片前面。
fn before(paragraph: ParagraphId, start: u32, end: u32, text: &str) -> EditChange {
    EditChange::Text(TextChange {
        paragraph,
        start,
        end,
        text: text.into(),
        before_anchors: true,
    })
}

fn split(paragraph: ParagraphId, at: u32, kept: Half) -> (EditChange, ParagraphId) {
    let new = ParagraphId::random();
    let split = EditChange::Split {
        paragraph,
        at,
        new,
        kept,
        before_anchors: false,
    };
    (split, new)
}

/// 同 [`split`]，光标在注号和图片前面：它们归后一半。
fn split_before(paragraph: ParagraphId, at: u32, kept: Half) -> (EditChange, ParagraphId) {
    let (mut change, new) = split(paragraph, at, kept);
    if let EditChange::Split { before_anchors, .. } = &mut change {
        *before_anchors = true;
    }
    (change, new)
}

fn merge(front: ParagraphId, rear: ParagraphId, kept: Half) -> EditChange {
    EditChange::Merge { front, rear, kept }
}

fn insert(after: Option<ParagraphId>, texts: &[&str]) -> (EditChange, Vec<ParagraphId>) {
    let paragraphs: Vec<_> = texts
        .iter()
        .map(|text| NewParagraph {
            id: ParagraphId::random(),
            text: (*text).into(),
            level: 0,
        })
        .collect();
    let ids = paragraphs.iter().map(|one| one.id).collect();
    (EditChange::Insert { after, paragraphs }, ids)
}

fn refused(why: UndoRefused) -> ErrorKind {
    ErrorKind::UndoRefused(why)
}

fn invalid(why: EditInvalid) -> ErrorKind {
    ErrorKind::EditInvalid(why)
}
