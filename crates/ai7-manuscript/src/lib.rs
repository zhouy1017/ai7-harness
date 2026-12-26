//! 书、稿件、稿次、版本和段落。
//!
//! 写的函数都在一次写入（[`ai7_store::queue::Write`]）里做，参数里带着依据的分区版本：对不上就报冲突，
//! 什么也不写。参数能写成 JSON，直接当 [`ai7_store::queue::Request`] 的 `op`；写号由写队列判重，
//! 新的分区版本在回执里。读的函数把数据和分区版本一起给出，取自同一时刻。

#[cfg(test)]
use ai7_tests as _;

pub mod books;
pub mod edit;
pub mod exports;
pub mod paragraphs;
pub mod record;
pub mod returned;
pub mod tally;
pub mod versions;

#[cfg(test)]
mod tests;
