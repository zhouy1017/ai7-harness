//! 文档的结构、版本和防泄底。

mod checks;
mod publication;
mod revision;
mod scan;
mod scores;
mod scoring;
mod versions;
mod writing;

pub use checks::{SavedChecks, read_checks};
pub use publication::{Delivery, Published, Rating, publish, publish_itemized};
pub use revision::{Refresh, Revision, refresh, revise, rewrite_comments};
pub use scan::{commit_window, dispose_finding, group_findings, itemized_report, register_volumes};
pub use scores::{read_score, record_score};
pub use scoring::{
    CrucialReply, EvidenceLink, EvidenceReply, GradeReply, Origin, RiskReply, SCORE_INSTRUCTIONS,
    ScoreInput, ScoreReply, calculate, score_material, score_request,
};
pub use versions::{
    Draft, Goal, Latest, ListedVersion, Made, Started, Written, begin, can_resume, latest, pending,
    result_version, save_edit, save_version, version_for_task, versions, writing_changed,
};
pub use writing::{
    ARTICLE_DIRECTIONS, ChangedParagraph, DraftReply, DraftSection, Notice, PreparedDraft,
    SpoilerQuestion, WritingInput, WritingMaterial, prepare_draft, screen_draft, spoiler_questions,
    update_material, writing_material,
};

#[cfg(test)]
mod tests;
