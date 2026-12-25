//! 合并备份时，没有选上的那份正文存成一个版本。

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, VersionId},
    message::Area,
};
use ai7_store::queue::{Write, version};
use rusqlite::Connection;
use serde_json::Map;

use crate::{
    paragraphs,
    versions::{self, Content, NewVersion, VersionInfo, VersionKind},
};

/// 把 `from` 那个书库里这部稿件现在的正文、脚注和分章，存成 `write` 这个书库的一个版本。
/// 一个字也没有的不存。给 [`BookWork`](ai7_store::restore::BookWork) 用。
pub fn keep_text(
    write: &mut Write<'_>,
    from: &Connection,
    manuscript: ManuscriptId,
    name: &str,
) -> Result<(), ServiceError> {
    let text = paragraphs::all(from, manuscript)?;
    if text.is_empty() {
        return Ok(());
    }
    let new = NewVersion {
        manuscript,
        base: version(write, None, Area::Versions)?,
        info: VersionInfo {
            id: VersionId::random(),
            // 自动留的以后可能会清，编辑起名存的不会。
            kind: VersionKind::Milestone,
            name: name.to_owned(),
            note: None,
            previous: None,
            round: None,
            detail: Map::new(),
        },
        content: Content::Given(text),
        created_at: None,
    };
    versions::save(write, &new)
}
