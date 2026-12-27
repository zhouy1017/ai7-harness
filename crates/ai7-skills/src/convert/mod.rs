//! 把别人的技能包、插件包读成文字，查一遍，备好请求，把模型的答复验成草稿。
//!
//! 这里只读文字：不启动进程、不联网、不往磁盘写，也没有执行任何内容的入口。
//! 顺序是 [`read`] 收包，[`check`] 查兼容，[`request`] 备给模型的请求，[`accept`] 验答复。

mod answer;
mod check;
mod export;
mod request;
mod source;

pub use answer::{Alike, Answer, Draft, Likeness, Missing, Origin, accept};
pub use check::{Category, Finding, check};
pub use export::export;
pub use request::{Request, request};
pub use source::{
    Content, MAX_ARCHIVE_BYTES, MAX_ENTRIES, MAX_FILE_BYTES, MAX_TOTAL_BYTES, Package, Refused,
    SourceFile, Why, name_refusal, read, read_folder, read_zip,
};

use super::core::Problem;

fn problem(
    code: &'static str,
    at: impl Into<String>,
    why: impl Into<String>,
    next: &'static str,
) -> Problem {
    Problem {
        code,
        at: at.into(),
        why: why.into(),
        next,
    }
}
