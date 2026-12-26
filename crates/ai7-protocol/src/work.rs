//! 工单：审阅、写作这些要做很久、断了能接着做的活。
//!
//! 只有类型和四张样例。眼下还没有挂进操作，也没有生成前端类型。
//!
//! - [`terms`]：算子、材料、挂载点和标签的名字，出处是 `docs/0.9/operators-and-recipes.md`。
//! - [`standard`]：本书简报和审阅标准。
//! - [`order`]：工单和回执。
//! - [`keys`]：发送键和结果键。
//! - [`samples`]：样例工单和应有的回执，后端和页面共用。

pub mod keys;
pub mod order;
pub mod samples;
pub mod standard;
pub mod terms;

#[cfg(test)]
mod tests;
