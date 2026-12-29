//! 交稿检查与最终正文、依据稿和文档版关联。同稿不同版的未查全说明分别保留。
use ai7_protocol::{
    error::ServiceError,
    ids::VersionId,
    work::terms::{Artifact, Operator},
};
use ai7_runtime::exit;
use ai7_store::{queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::Notice;
use crate::check;

#[derive(Serialize, Deserialize)]
pub struct SavedChecks {
    pub lines: Vec<String>,
    pub notices: Vec<Notice>,
    pub spoiler_reviews: usize,
}

pub fn read_checks(book: &Connection, id: VersionId) -> Result<Option<SavedChecks>, ServiceError> {
    let raw: Option<String> = book
        .query_row(
            "SELECT json_extract(c.report,'$.documents.' || v.id)
         FROM document_versions v JOIN checks c ON c.version=v.version AND c.digest=v.digest
         WHERE v.id=?1 AND json_type(c.report,'$.documents.' || v.id)='object' LIMIT 1",
            [id.to_string()],
            |r| r.get(0),
        )
        .optional()
        .map_err(unreadable)?;
    raw.map(|s| serde_json::from_str(&s).map_err(|_| ai7_manuscript::record::corrupt()))
        .transpose()
}

pub(super) fn stamp(
    write: &mut Write<'_>,
    id: VersionId,
    version: VersionId,
    report: &check::Report,
    saved: &SavedChecks,
) -> Result<(), ServiceError> {
    let body: String = write
        .query_row(
            "SELECT content FROM document_versions WHERE id=?1",
            [id.to_string()],
            |r| r.get(0),
        )
        .map_err(unreadable)?;
    let content = exit::Content {
        kind: Artifact::DraftDoc,
        body: &body,
        version,
        replaces: false,
    };
    let mut record: serde_json::Value = serde_json::json!({"documents":{}});
    // checks 的主键没有文档号。同一稿件、相同正文可能属于多版。
    let mut query = write
        .prepare(
            "SELECT report FROM checks
         WHERE digest=ai7_digest(?1) AND version=?2 AND json_type(report,'$.documents')='object'",
        )
        .map_err(unreadable)?;
    let rows = query
        .query_map(params![body, version.to_string()], |r| {
            r.get::<_, String>(0)
        })
        .map_err(unreadable)?;
    for row in rows {
        let old: serde_json::Value = serde_json::from_str(&row.map_err(unreadable)?)
            .map_err(|_| ai7_manuscript::record::corrupt())?;
        if let Some(entries) = old["documents"].as_object() {
            for (key, value) in entries {
                record["documents"][key] = value.clone();
            }
        }
    }
    drop(query);
    record["documents"][id.to_string()] = serde_json::to_value(saved).expect("检查项目可存");
    let record = record.to_string();
    for (check, op) in [
        (check::Check::Quotes, Operator::CheckQuoteVerify),
        (check::Check::Grounds, Operator::CheckFactScan),
        (check::Check::Spoilers, Operator::CheckSpoilerScan),
    ] {
        if matches!(
            report.items.get(&check),
            Some(check::State::Done(_) | check::State::Partly(_))
        ) {
            exit::stamp(write, op, &body, &content, &record)?;
        }
    }
    Ok(())
}
