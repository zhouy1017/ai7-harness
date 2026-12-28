//! 工单：审阅、写作这些要做很久、断了能接着做的活。
//!
//! 任务页、审阅页要看的那几种挂在 [`ops`](crate::ops) 里，别的只在服务内部用，不生成前端类型。
//!
//! - [`terms`]：算子、材料、挂载点和标签的名字，出处是 `docs/0.9/operators-and-recipes.md`。
//! - [`standard`]：本书简报和审阅标准。
//! - [`order`]：工单和回执。
//! - [`status`]：任务、步骤、外发走到了哪里，为什么停。
//! - [`keys`]：发送键和结果键。
//! - [`inputs`]：一条结果是看着什么得出来的。
//! - [`archive`]：档案里要让程序对账的条目。
//! - [`norm`]：那些条目里读好的值怎么写。
//! - [`samples`]：样例工单和应有的回执，后端和页面共用。

pub mod archive;
pub mod inputs;
pub mod keys;
pub mod norm;
pub mod order;
pub mod samples;
pub mod standard;
pub mod status;
pub mod terms;

#[cfg(test)]
mod tests;
