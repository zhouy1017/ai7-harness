//! 审稿报告里只算的那一半：算分、对编号、统计和填引文。
//!
//! 这里只收普通值，不碰数据库、网络、模型和时钟；同样的输入永远得同样的输出。
//! 分一律按十分之一分记（200 是 20 分）。

mod claims;
mod evidence;
mod itemized;
mod judge;
mod merge;
mod quotes;
mod rewrite;
mod scale;
mod score;
mod tuning;

pub use claims::absence_claims;
pub use evidence::{Cited, PriorEvidence, Seen};
pub use itemized::{Itemized, itemize};
pub use judge::{ItemState, KeptCrucial};
pub use merge::{Merged, PlacedTwice, Point, merge};
pub use quotes::{Filled, fill};
pub(crate) use quotes::{assembled, placeholders};
pub use rewrite::{
    Changed, Relies, Spliced, Update, Updated, affected, changed, recomment, splice, updated,
};
pub use scale::{Fine, Tenths, from_sheet, median_offset, points, to_sheet};
pub use score::{
    Answer, CrucialNo, ItemAnswer, Method, MethodItem, MethodRisk, Note, Refusal, RiskAnswer,
    Scored, change, score, withdraw_rejected,
};
