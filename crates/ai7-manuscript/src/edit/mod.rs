//! 提交编辑和撤销。
//!
//! 改稿和挪标记在同一次写入里，由服务依次做三件事：
//!
//! 1. 这里改正文，交出 [`Edited`]：动了哪些段，原来的位置现在在哪里；
//! 2. `ai7_marks::follow` 拿它把标记推过去，对不上的记成位置待确认，交出动过的标记；
//! 3. [`log`] 把两样一起记进操作日志，撤销就能一起放回去。
//!
//! 这里不依赖 `ai7-marks`，是它依赖这里。眼下只会改段内的字；别的几种改动、撤销、全部替换由 T-201 做，
//! 各自也交出 [`Edited`]，后两件事不用再接。

use ai7_protocol::{
    error::{EditInvalid, ErrorKind, NotImplemented, ServiceError},
    ids::{EditId, IntentId, ManuscriptId, MarkId, ParagraphId},
    message::{Area, DataVersion},
    ops::manuscript::{Anchored, CommitEdit, EditChange, EditKind, TextChange},
    position::Position,
};
use ai7_store::{
    not_written,
    queue::{Write, version},
};
use ai7_text::{Edit, PositionError, TextRange, carry};
use rusqlite::{Connection, params};
use serde_json::Value;

use crate::{
    books::book_of,
    paragraphs::{self, Paragraph},
    record::{expect, name, position_problem},
};

/// 一次改稿的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edited {
    pub manuscript: ManuscriptId,
    pub intent: IntentId,
    pub kind: EditKind,
    /// 撤销的是哪一步。
    pub undoes: Option<IntentId>,
    steps: Vec<Step>,
}

/// 依次做的一件事，记得下前后两边。
#[derive(Debug, Clone, PartialEq, Eq)]
enum Step {
    Text {
        paragraph: ParagraphId,
        start: u32,
        removed: String,
        inserted: String,
    },
}

/// 一条标记跟着动了：前后各是什么样子，没有就是空的（刚加上，或者删掉了）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkStep {
    pub mark: MarkId,
    /// 动之前挂在哪一段；刚加上的，是加在哪一段。
    pub paragraph: ParagraphId,
    pub before: Option<Value>,
    pub after: Option<Value>,
}

impl Edited {
    /// 动过的段，包括停用的，不重复。
    pub fn paragraphs(&self) -> Vec<ParagraphId> {
        let mut touched = Vec::new();
        for Step::Text { paragraph, .. } in &self.steps {
            if !touched.contains(paragraph) {
                touched.push(*paragraph);
            }
        }
        touched
    }

    /// 改之前的一处位置，改完以后在哪里。被改动碰到的说不清去了哪里，是空的，不猜。
    pub fn follow(&self, position: Position) -> Option<Position> {
        let mut range = TextRange::new(position.start, position.end);
        for step in &self.steps {
            let Step::Text { paragraph, .. } = step;
            if *paragraph == position.paragraph {
                range = carry(&[step.edit()], range)?;
            }
        }
        Some(Position {
            start: range.start,
            end: range.end,
            ..position
        })
    }
}

impl Step {
    fn edit(&self) -> Edit {
        let Self::Text {
            start,
            removed,
            inserted,
            ..
        } = self;
        let end = start + removed.encode_utf16().count() as u32;
        Edit::replace(TextRange::new(*start, end), inserted)
    }
}

/// 撤销历史现在是第几版：正文和标记两个分区的版本之和。读 `manuscript.history` 时答的，和撤销时要核对的，
/// 都是它。
///
/// 只看正文不够：打了字，再成批拒绝几条建议，正文没有变，最后一步却已经是拒绝，照旧的历史撤销会撤掉打的字。
/// 不用操作日志的行号，因为前端得知道什么时候该重读，通知里只有各个分区的版本。
pub fn history_version(connection: &Connection) -> Result<DataVersion, ServiceError> {
    let text = version(connection, None, Area::Text)?;
    Ok(DataVersion(
        text.0 + version(connection, None, Area::Marks)?.0,
    ))
}

/// 核对依据版本，再按顺序做完全部改动。任何一项用不上就报错，由调用方退回整个事务。
pub fn commit_edit(write: &mut Write<'_>, edit: &CommitEdit) -> Result<Edited, ServiceError> {
    let book = book_of(write, edit.manuscript)?;
    expect(write, Area::Text, edit.base)?;
    if edit.changes.is_empty() {
        return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
    }
    let mut steps = Vec::with_capacity(edit.changes.len());
    for change in &edit.changes {
        let EditChange::Text(change) = change else {
            return Err(ErrorKind::NotImplemented(NotImplemented::Stub).into());
        };
        steps.push(change_text(write, edit.manuscript, change)?);
    }
    write.touch(book, Area::Text)?;
    Ok(Edited {
        manuscript: edit.manuscript,
        intent: edit.intent,
        kind: EditKind::Type,
        undoes: None,
        steps,
    })
}

fn change_text(
    write: &Write<'_>,
    manuscript: ManuscriptId,
    change: &TextChange,
) -> Result<Step, ServiceError> {
    let no_such = || ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph).into();
    if !paragraphs::belongs(write, manuscript, change.paragraph)? {
        return Err(no_such());
    }
    let mut paragraph = paragraphs::get(write, change.paragraph)?;
    let (text, removed) = replace(&paragraph.text, change).map_err(bad_position)?;
    let step = Step::Text {
        paragraph: change.paragraph,
        start: change.start,
        removed,
        inserted: change.text.clone(),
    };
    move_anchors(&mut paragraph, &step.edit())?;
    paragraph.text = text;
    paragraphs::replace(write, manuscript, &paragraph)?;
    Ok(step)
}

/// 新的文字，和换掉的文字。
fn replace(text: &str, change: &TextChange) -> Result<(String, String), PositionError> {
    let removed = TextRange::new(change.start, change.end).slice(text)?;
    let before = TextRange::new(0, change.start).slice(text)?;
    let through = TextRange::new(0, change.end).slice(text)?;
    let changed = [before, &change.text, &text[through.len()..]].concat();
    Ok((changed, removed.to_owned()))
}

/// 段内锚点跟着字走。换掉的字里夹着的，留在换上的字后面，不悄悄丢掉一个脚注或一张图。
fn move_anchors(paragraph: &mut Paragraph, edit: &Edit) -> Result<(), ServiceError> {
    let mut anchors = paragraph.anchors()?;
    if anchors.is_empty() {
        return Ok(());
    }
    let moved = |at: u32| match at {
        at if at <= edit.old.start => at,
        at if at >= edit.old.end => at - edit.old.end + edit.new.end,
        _ => edit.new.end,
    };
    for anchor in &mut anchors {
        anchor.at = moved(anchor.at);
        if let Anchored::Field { end } = &mut anchor.what {
            *end = moved(*end);
        }
    }
    paragraph.set_anchors(&anchors)
}

fn bad_position(error: PositionError) -> ServiceError {
    let problem = position_problem(error);
    ErrorKind::EditInvalid(EditInvalid::BadPosition { problem }).into()
}

/// 把这次改稿和跟着动的标记记进操作日志。放在这次写入的最后，两个分区的版本都定了再记。
pub fn log(write: &mut Write<'_>, edited: &Edited, marks: &[MarkStep]) -> Result<(), ServiceError> {
    let marks_version = (!marks.is_empty())
        .then(|| version(write, None, Area::Marks))
        .transpose()?;
    write
        .execute(
            "INSERT INTO edits (id, manuscript, intent, kind, undoes, text_version, marks_version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                EditId::random().to_string(),
                edited.manuscript.to_string(),
                edited.intent.to_string(),
                name(&edited.kind),
                edited.undoes.map(|undone| undone.to_string()),
                version(write, None, Area::Text)?.0 as i64,
                marks_version.map(|version| version.0 as i64)
            ],
        )
        .map_err(not_written)?;
    let edit = write.last_insert_rowid();
    for (nth, step) in edited.steps.iter().enumerate() {
        let Step::Text {
            paragraph,
            start,
            removed,
            inserted,
        } = step;
        write
            .prepare_cached(
                "INSERT INTO edit_steps (edit, step, kind, paragraph, range_start, removed, inserted)
                 VALUES (?1, ?2, 'text', ?3, ?4, ?5, ?6)",
            )
            .and_then(|mut insert| {
                insert.execute(params![
                    edit,
                    nth as i64 + 1,
                    paragraph.to_string(),
                    start,
                    removed,
                    inserted
                ])
            })
            .map_err(not_written)?;
    }
    for (nth, step) in marks.iter().enumerate() {
        write
            .prepare_cached(
                "INSERT INTO edit_steps (edit, step, kind, paragraph, mark, before, after)
                 VALUES (?1, ?2, 'mark', ?3, ?4, ?5, ?6)",
            )
            .and_then(|mut insert| {
                insert.execute(params![
                    edit,
                    (edited.steps.len() + nth) as i64 + 1,
                    step.paragraph.to_string(),
                    step.mark.to_string(),
                    step.before.as_ref().map(Value::to_string),
                    step.after.as_ref().map(Value::to_string)
                ])
            })
            .map_err(not_written)?;
    }
    Ok(())
}
