//! 录制文件。读进来先核来源和密钥样式，有一处不合格就整份不要。
//!
//! 格式 `ai7.replay/1`：
//! `{"format", "source": {"kind": "synthetic"} 或 {"kind": "public_sample", "sha256"},`
//! ` "recordings": [{"id", "request": 请求快照, "answer", "truncated", "derived"}]}`

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Code, Error, RequestSnapshot};

const FORMAT: &str = "ai7.replay/1";

/// 准入的五本公开样书：文件名和整个文件的 sha256。
pub const ADMITTED: [(&str, &str); 5] = [
    (
        "sample1.docx",
        "b8a3dbde0aa8a1ec7265f9ae3fe47877759e7947c5ab69682cd0a8f424a8d483",
    ),
    (
        "liue-laocan-youji.docx",
        "db25d1a9afe8d3672a789ae8d37a84bc1f8464b014d8621f2403795814cacb8f",
    ),
    (
        "luxun-nahan.docx",
        "13afe4783cd2c82f77c99582c62df0fcf13e3aa72ef562fe1d023bf11f1182d3",
    ),
    (
        "luxun-zhaohua-xishi.docx",
        "9d515a2245a158bbbcbdb8139e3877d5ee36437ce25a0924b92516c90f973cc7",
    ),
    (
        "wujingzi-rulin-waishi.docx",
        "2d59edf22ecdb3dbcb7a62c0d7b56daadd066c3349dbeee78bf92f7d59074581",
    ),
];

/// 录制用的稿件从哪来。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Source {
    /// 公开样书。录制工具要从实际读的那个文件算摘要，不要照抄。
    PublicSample { sha256: String },
    /// 自拟内容和手写应答。回放时一律按合成算。
    Synthetic,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Recording {
    pub id: String,
    pub request: RequestSnapshot,
    /// 模型的原始应答。
    pub answer: String,
    /// 当时写到上限被截断了。
    #[serde(default)]
    pub truncated: bool,
    /// 离线转换出来的，不是模型对这个请求给的。
    #[serde(default)]
    pub derived: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordingFile {
    pub format: String,
    pub source: Source,
    pub recordings: Vec<Recording>,
}

#[derive(Default)]
pub struct Library {
    pub(crate) entries: Vec<(Recording, bool)>,
}

impl Library {
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// 读一份录制。出错时这份里一条也不收。
    pub fn load(&mut self, text: &str) -> Result<(), Error> {
        let value: Value = serde_json::from_str(text).map_err(|error| bad_json(&error))?;
        if has_secret(&value) {
            return Err(Error::new(Code::SecretFound, "录制里有像密钥的字串"));
        }
        if value["format"] != FORMAT {
            return Err(bad(format!("格式版本不是 {FORMAT}")));
        }
        let file: RecordingFile = serde_json::from_str(text).map_err(|error| bad_json(&error))?;
        let synthetic = match &file.source {
            Source::Synthetic => true,
            Source::PublicSample { sha256 } => {
                if !ADMITTED.iter().any(|(_, digest)| digest == sha256) {
                    return Err(Error::new(Code::NotAdmitted, "来源不是准入的公开样书"));
                }
                false
            }
        };
        for (index, one) in file.recordings.iter().enumerate() {
            check(one).map_err(|field| bad(format!("第 {} 条的 {field} 写法不对", index + 1)))?;
            let earlier = self
                .entries
                .iter()
                .map(|(recording, _)| recording)
                .chain(&file.recordings[..index]);
            for other in earlier {
                if other.id == one.id {
                    return Err(bad(format!("编号 {} 重复", one.id)));
                }
                if other.request == one.request {
                    return Err(bad(format!("{} 和 {} 是同一个请求", other.id, one.id)));
                }
            }
        }
        let recordings = file.recordings.into_iter();
        self.entries
            .extend(recordings.map(|recording| (recording, synthetic)));
        Ok(())
    }
}

fn bad(reason: String) -> Error {
    Error::new(Code::BadFile, reason)
}

/// 解析库的原话可能引用文件里的内容，只取行列号。
fn bad_json(error: &serde_json::Error) -> Error {
    bad(format!(
        "第 {} 行第 {} 列读不懂，或者字段不对",
        error.line(),
        error.column()
    ))
}

/// 编号和名字会出现在错误说明里，只许短的英文写法，稿件文字混不进来。
fn is_name(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 100
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:/[]".contains(&b))
}

fn check(one: &Recording) -> Result<(), &'static str> {
    let request = &one.request;
    let digests = request
        .content
        .iter()
        .chain(&request.upstream)
        .chain([&request.prompt, &request.request]);
    if !is_name(&one.id) {
        Err("id")
    } else if !is_name(&request.kind) {
        Err("kind")
    } else if !request.skills.iter().all(|skill| is_name(skill)) || !request.skills.is_sorted() {
        Err("skills")
    } else if !is_name(&request.model) {
        Err("model")
    } else if !digests.into_iter().all(|digest| digest.is_well_formed()) {
        Err("摘要")
    } else {
        Ok(())
    }
}

/// 查解析后的字串，转义写法也躲不过。
fn has_secret(value: &Value) -> bool {
    match value {
        Value::String(text) => looks_secret(text),
        Value::Array(items) => items.iter().any(has_secret),
        Value::Object(fields) => fields
            .iter()
            .any(|(name, value)| looks_secret(name) || has_secret(value)),
        _ => false,
    }
}

/// 常见密钥的开头，和后面至少要跟多少个字符。
const SECRET_PREFIXES: [(&str, usize); 9] = [
    ("sk-", 20),
    ("Bearer ", 20),
    ("AKIA", 16),
    ("AIza", 30),
    ("ghp_", 30),
    ("github_pat_", 30),
    ("tvly-", 20),
    ("xoxb-", 20),
    ("eyJ", 40),
];

fn looks_secret(text: &str) -> bool {
    if text.contains("-----BEGIN ") && text.contains("PRIVATE KEY-----") {
        return true;
    }
    let token = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
    SECRET_PREFIXES.iter().any(|&(prefix, least)| {
        text.match_indices(prefix).any(|(at, _)| {
            // 夹在单词中间的不算，例如 risk-。
            let inside_word = text[..at].ends_with(|c: char| c.is_ascii_alphanumeric());
            let rest = &text[at + prefix.len()..];
            !inside_word && rest.chars().take_while(|&c| token(c)).count() >= least
        })
    })
}
