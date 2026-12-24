//! 提交编辑和撤销。撤销由 R2 做。

use ai7_protocol::{
    error::{EditInvalid, EditStale, ErrorKind, PositionProblem, ServiceError},
    message::Area,
    ops::manuscript::{CommitEdit, TextChange},
};
use ai7_store::{
    not_written,
    queue::{Write, version},
};
use ai7_text::{PositionError, TextRange};
use rusqlite::{OptionalExtension, params};

use crate::books::book_of;

/// 核对依据版本，再按顺序改完全部文字。任何一项用不上就报错，由调用方退回整个事务。
pub fn commit_edit(write: &mut Write<'_>, edit: &CommitEdit) -> Result<(), ServiceError> {
    let book = book_of(write, edit.manuscript)?;
    let current = version(write, book, Area::Text)?;
    if edit.base != current {
        return Err(ErrorKind::EditStale(EditStale::TextChanged {
            base: edit.base,
            current,
        })
        .into());
    }
    if edit.changes.is_empty() {
        return Err(ErrorKind::EditInvalid(EditInvalid::NoChanges).into());
    }
    for change in &edit.changes {
        let key = params![change.paragraph.to_string(), edit.manuscript.to_string()];
        let text: Option<String> = write
            .query_row(
                "SELECT text FROM paragraphs WHERE id = ?1 AND manuscript = ?2",
                key,
                |row| row.get(0),
            )
            .optional()
            .map_err(not_written)?;
        let text = text.ok_or(ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph))?;
        let changed = replace(&text, change).map_err(bad_position)?;
        write
            .execute(
                "UPDATE paragraphs SET text = ?2 WHERE id = ?1",
                params![change.paragraph.to_string(), changed],
            )
            .map_err(not_written)?;
    }
    write.touch(book, Area::Text)
}

fn replace(text: &str, change: &TextChange) -> Result<String, PositionError> {
    TextRange::new(change.start, change.end).slice(text)?;
    let before = TextRange::new(0, change.start).slice(text)?;
    let through = TextRange::new(0, change.end).slice(text)?;
    Ok([before, &change.text, &text[through.len()..]].concat())
}

fn bad_position(error: PositionError) -> ServiceError {
    let problem = match error {
        PositionError::Reversed => PositionProblem::Reversed,
        PositionError::OutOfBounds => PositionProblem::OutOfBounds,
        PositionError::SplitsSurrogate => PositionProblem::SplitsSurrogate,
    };
    ErrorKind::EditInvalid(EditInvalid::BadPosition { problem }).into()
}
