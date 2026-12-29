//! note: 加文档版号的私有行只存核查说明，不是验讫章。任何出口都不得据此放行。
//! 真正的验讫沿用运行时的协议章，只绑定成稿摘要和所依据的稿件版本。
use super::Notice;
use crate::check;
use ai7_protocol::{
    error::ServiceError,
    ids::VersionId,
    work::terms::{Artifact, Operator, Seal},
};
use ai7_runtime::exit;
use ai7_store::{not_written, queue::Write, unreadable};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

const NOTE: &str = "note:";

#[derive(Serialize, Deserialize)]
pub struct SavedChecks {
    pub lines: Vec<String>,
    pub notices: Vec<Notice>,
    /// 只供编辑核对，严禁转交作者或写作步骤。
    #[serde(default)]
    pub internal_notices: Vec<Notice>,
    pub spoiler_reviews: usize,
}

pub fn read_checks(book: &Connection, id: VersionId) -> Result<Option<SavedChecks>, ServiceError> {
    // 编辑只改了标题或版名时，沿来源链找最近一次核查；正文一变就在该处停止。
    let raw:Option<String>=book.query_row(
        "WITH RECURSIVE chain(id,document,from_version,made_by,digest,version) AS (
            SELECT id,document,from_version,made_by,digest,version FROM document_versions WHERE id=?1
            UNION
            SELECT p.id,p.document,p.from_version,p.made_by,p.digest,p.version
              FROM chain v JOIN document_versions p ON p.id=v.from_version
             WHERE v.made_by='editor' AND p.document=v.document AND p.digest=v.digest
        )
        SELECT c.report FROM chain v JOIN checks c ON c.seal=?2||v.id AND c.digest=v.digest
            AND c.version=coalesce(v.version,v.id) AND c.checker=1 LIMIT 1",
        params![id.to_string(),NOTE],|r|r.get(0)
    ).optional().map_err(unreadable)?;
    raw.map(|s| serde_json::from_str(&s).map_err(|_| ai7_manuscript::record::corrupt()))
        .transpose()
}

pub(super) fn stamp(
    write: &mut Write<'_>,
    id: VersionId,
    version: Option<VersionId>,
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
    write
        .execute(
            "INSERT INTO checks(digest,seal,version,checker,report)
        VALUES(ai7_digest(?1),?2,?3,1,?4)",
            params![
                body,
                format!("{NOTE}{id}"),
                version.unwrap_or(id).to_string(),
                serde_json::to_string(saved).expect("检查项目可存")
            ],
        )
        .map_err(not_written)?;
    let Some(version) = version else {
        return Ok(());
    };
    let content = exit::Content {
        kind: Artifact::DraftDoc,
        body: &body,
        version,
        replaces: false,
    };
    for stamp in report.stamps() {
        let op = match stamp.seal() {
            Seal::QuoteVerified => Operator::CheckQuoteVerify,
            Seal::FactScanned => Operator::CheckFactScan,
            Seal::SpoilerScanned => Operator::CheckSpoilerScan,
            _ => continue,
        };
        exit::stamp(write, op, &body, &content, "{}")?;
    }
    Ok(())
}
