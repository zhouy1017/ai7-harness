//! Word 导入的验收：照 `tests/fixtures09/word/expected.json` 逐项对，坏文件各说各的原因。

mod expected;
mod hostile;
mod nothing_lost;
mod old_doc;
mod preview;
mod round_three;
mod round_two;

use std::{fs, path::PathBuf};

use ai7_docx::import::{self, ImportRefused, Preview};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn sample(path: &str) -> Vec<u8> {
    fs::read(root().join(path)).unwrap()
}

fn open(name: &str) -> Result<Preview, ImportRefused> {
    import::open(name, &sample(&format!("tests/fixtures09/word/{name}")))
}

fn import_id() -> ai7_protocol::ids::ImportId {
    serde_json::from_str("\"00000000-0000-4000-8000-000000000001\"").unwrap()
}
