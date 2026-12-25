//! 请求快照：断言程序组出的请求没有意外变化。只存指纹，不存正文。
//!
//! 核对和更新是两个函数，没有自动更新：提示词被意外改动要靠它发现。

use std::{collections::BTreeMap, fs, path::Path};

use serde_json::{Value, json};

use crate::{Code, Error, RequestSnapshot};

const FORMAT: &str = "ai7.snapshot/1";

fn fingerprints(requests: &[(&str, &RequestSnapshot)]) -> Value {
    let requests: BTreeMap<&str, &str> = requests
        .iter()
        .map(|(name, one)| (*name, one.request.0.as_str()))
        .collect();
    json!({"format": FORMAT, "requests": requests})
}

/// 和存着的逐项比。多一条、少一条、变一条、文件没有，都算失败。
pub fn check_snapshot(path: &Path, requests: &[(&str, &RequestSnapshot)]) -> Result<(), Error> {
    let changed = |reason: String| Error::new(Code::SnapshotChanged, reason);
    let stored = fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(|stored| stored["format"] == FORMAT)
        .ok_or_else(|| changed("请求快照文件没有或读不懂".into()))?;
    let now = fingerprints(requests);
    let empty = serde_json::Map::new();
    let before = stored["requests"].as_object().unwrap_or(&empty);
    let after = now["requests"].as_object().unwrap_or(&empty);
    let mut names: Vec<&String> = before
        .keys()
        .chain(after.keys())
        .filter(|name| before.get(*name) != after.get(*name))
        .collect();
    names.sort();
    names.dedup();
    if names.is_empty() {
        return Ok(());
    }
    let names: Vec<&str> = names.iter().map(|name| name.as_str()).collect();
    Err(changed(format!(
        "这些请求和快照不一样：{}",
        names.join("、")
    )))
}

/// 覆盖写入。只在人看过改动以后调。
pub fn update_snapshot(path: &Path, requests: &[(&str, &RequestSnapshot)]) -> std::io::Result<()> {
    fs::write(path, format!("{:#}\n", fingerprints(requests)))
}
