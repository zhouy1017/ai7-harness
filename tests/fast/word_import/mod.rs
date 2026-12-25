//! Word 导入的验收：照 `tests/fixtures09/word/expected.json` 逐项对，坏文件各说各的原因。

mod expected;
mod hostile;
mod nothing_lost;
mod old_doc;
mod preview;
mod round_four;
mod round_three;
mod round_two;

use std::{fs, path::PathBuf};

use ai7_docx::import::{self, ImportRefused, Manuscript, Preview, RevisionChoice};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn sample(path: &str) -> Vec<u8> {
    fs::read(root().join(path)).unwrap()
}

fn open(name: &str) -> Result<Preview, ImportRefused> {
    import::open(name, &sample(&format!("tests/fixtures09/word/{name}")))
}

/// 转为建议的稿子。每一处建议：底稿里它盖住的字就是它引的原文。
fn marked(preview: &Preview) -> Manuscript {
    let stored = preview.manuscript(RevisionChoice::AsMarks);
    for one in &stored.suggestions {
        let text = stored.paragraphs[one.paragraph].text.encode_utf16();
        let under: Vec<u16> = text
            .skip(one.start as usize)
            .take((one.end - one.start) as usize)
            .collect();
        let under = String::from_utf16_lossy(&under);
        assert!(
            under == one.quote,
            "建议盖住的字和引的原文对不上：第 {} 段 {}..{}",
            one.paragraph,
            one.start,
            one.end
        );
    }
    stored
}

fn import_id() -> ai7_protocol::ids::ImportId {
    serde_json::from_str("\"00000000-0000-4000-8000-000000000001\"").unwrap()
}
