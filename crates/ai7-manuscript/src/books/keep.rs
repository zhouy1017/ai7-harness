//! 合并备份时，没有选上的、和别处掺在一起以前的正文存成一个版本。

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, VersionId},
    message::Area,
};
use ai7_store::{
    parse,
    queue::{Write, version},
    unreadable,
};
use rusqlite::{Connection, params};
use serde_json::Map;

use crate::{
    paragraphs::{self, Paragraph},
    versions::{self, Content, NewVersion, VersionInfo, VersionKind},
};

/// 把 `from` 那个书库里这部稿件现在的正文、脚注和分章，存成 `write` 这个书库的一个版本。
/// 一个字也没有的、已经起名存过或者合并时存过一样的，不存。给 [`BookWork`](ai7_store::restore::BookWork) 用。
pub fn keep_text(
    write: &mut Write<'_>,
    from: &Connection,
    manuscript: ManuscriptId,
    name: &str,
) -> Result<(), ServiceError> {
    let text = paragraphs::all(from, manuscript)?;
    if text.is_empty() || kept(write, manuscript, &text)? {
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

/// 有没有一个版本和它一模一样。自动留的以后可能会清，不算。只逐段比字数和段数都相同的那几个。
fn kept(
    connection: &Connection,
    manuscript: ManuscriptId,
    text: &[Paragraph],
) -> Result<bool, ServiceError> {
    let (characters, count) = paragraphs::count(text);
    let versions: Vec<String> = connection
        .prepare(
            "SELECT id FROM versions WHERE manuscript = ?1 AND characters = ?2 AND paragraphs = ?3
                 AND kind = 'milestone'",
        )
        .and_then(|mut query| {
            query
                .query_map(params![manuscript.to_string(), characters, count], |row| {
                    row.get(0)
                })?
                .collect()
        })
        .map_err(unreadable)?;
    for version in versions {
        if same(connection, parse(&version)?, text)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn same(
    connection: &Connection,
    version: VersionId,
    text: &[Paragraph],
) -> Result<bool, ServiceError> {
    let (mut rest, mut after) = (text, None);
    loop {
        let page = versions::content(connection, version, after.as_ref())?;
        let Some(left) = rest.strip_prefix(&page.items[..]) else {
            return Ok(false);
        };
        rest = left;
        after = page.next;
        if after.is_none() {
            return Ok(rest.is_empty());
        }
    }
}
