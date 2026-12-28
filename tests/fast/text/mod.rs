//! 文字位置与身份规则（T-003）。样例在 `tests/fixtures09/text/`，前端读同一份 `positions.json`。

mod identity;
pub(crate) mod novels;
mod pairing;
mod positions;
mod quotes;
mod reflow;
mod words;

use serde_json::Value;

fn json(name: &str) -> Value {
    let path = ai7_tests::fixture("text").join(name);
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().unwrap()
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap()
}
