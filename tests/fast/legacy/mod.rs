//! 封存的旧库、Word 样例和逐表去向（T-002）。夹具只读，一律解到新目录里再打开。

#[cfg(windows)]
mod held;
mod import;
mod map;
mod repairs;
mod rework;
mod samples;
mod word;

use std::{fs, path::Path};

use serde_json::Value;
use sha2::{Digest, Sha256};

fn json(relative: &str) -> Value {
    serde_json::from_slice(&fs::read(ai7_tests::fixture(relative)).unwrap()).unwrap()
}

/// 五代旧库加一份异常退出的库，说明都在 manifest.json。
fn samples() -> Vec<Value> {
    json("legacy/manifest.json")["samples"]
        .as_array()
        .unwrap()
        .clone()
}

fn archive(sample: &Value) -> Vec<u8> {
    let name = sample["archive"].as_str().unwrap();
    fs::read(ai7_tests::fixture("legacy").join(name)).unwrap()
}

/// 把一份样本解到 `folder`。
fn unpack(sample: &Value, folder: &Path) {
    zip::ZipArchive::new(std::io::Cursor::new(archive(sample)))
        .unwrap()
        .extract(folder)
        .unwrap();
}

fn open(folder: &Path) -> rusqlite::Connection {
    rusqlite::Connection::open(folder.join("store/ai7.sqlite")).unwrap()
}

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
