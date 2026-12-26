//! 四张样例工单，连同应有的回执：正常、越权、工具不可用、空来源。
//!
//! 后端用 [`sample`] 取，页面直接读 `samples/` 下的 JSON。内容是自拟的。

use serde::{Deserialize, Serialize};

use super::order::{Receipt, WorkOrder};

macro_rules! samples {
    ($($name:literal),+ $(,)?) => {
        /// 名字和 JSON。
        pub const SAMPLES: [(&str, &str); 4] =
            [$(($name, include_str!(concat!("samples/", $name, ".json")))),+];
    };
}

samples!["normal", "out_of_bounds", "tool_missing", "no_source"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sample {
    /// 是什么情形，照着它搭场面才得出这张回执。
    pub case: String,
    pub order: WorkOrder,
    pub receipt: Receipt,
}

/// 按名字取一张。
///
/// # Panics
///
/// 没有这个名字。
pub fn sample(name: &str) -> Sample {
    let found = SAMPLES.iter().find(|(known, _)| *known == name);
    let (_, text) = found.unwrap_or_else(|| panic!("没有这张样例：{name}"));
    serde_json::from_str(text).expect("样例和类型对不上")
}
