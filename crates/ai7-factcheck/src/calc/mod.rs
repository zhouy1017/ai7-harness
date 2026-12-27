//! 只算不发的那一半：打分、归并、来源分级、证据合成、旧结论能不能接着用。
//!
//! 全按表算，同样的输入永远同样的结果。不联网、不读库、不看钟：网页正文、判断的应答、
//! 今天是哪一天、跨书准不准，都由调用方给。要靠实测校准的数值在 [`tables`]。
//!
//! 检索词能不能发出去在 `ai7_search::query`。

mod evidence;
mod key;
mod queue;
mod reuse;
mod score;
mod sources;
pub mod tables;

pub use self::{
    evidence::{Channel, Conclusion, Evidence, Stance, Undecided, Verdict, conclude, same_article},
    key::ClaimKey,
    queue::{Claim, Coverage, Occurrence, Volatility, merge, select},
    reuse::{Reuse, Stored},
    score::{Attribution, Checkability, ClaimKind, Consequence, Grades, Lines},
    sources::{Graded, Source, SourceTable, Tier},
};
