//! 全书底账和口语豁免。
//!
//! 这里现在只有不碰数据库、不碰模型的计算部分：改动怎么分级（[`assess`]）、旧结论留不留、
//! 同一个人的事实怎么归并（[`resolve`]）。比对、分词和段落配对全部用 `ai7-text`。
//! 相同的输入得到相同的结果；存取和刷新由调用方做。
//!
//! # 三个起点
//!
//! 判级要和哪一稿比，由调用方拼好放进 [`Baselines`]：各章条目上次更新时依据的章、上次整章读过的章、
//! 上次通读全书的整本。小改和内容有变和第一个比；要不要重读、是不是大改和后两个比，
//! 所以多次小步更新绕不过去。

mod assess;
mod compare;
mod merge;
mod names;
mod tuning;
mod types;

pub use crate::{
    assess::{assess, assess_chapters},
    compare::counted_change,
    merge::resolve,
    names::lexicon,
    types::*,
};

#[cfg(test)]
use ai7_tests as _;
