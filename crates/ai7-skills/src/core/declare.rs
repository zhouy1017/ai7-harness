//! 声明文件的读法和不合格的写法。

use std::{collections::BTreeMap, fmt};

use ai7_protocol::work::{keys::Digest, terms::Mount};

/// 一处不合格。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    /// 错误码，照 `docs/0.9/operators-and-recipes.md` 第 4.2 节的叫法。
    pub code: &'static str,
    /// 哪个文件，哪一步或哪一项。
    pub at: String,
    pub why: String,
    pub next: &'static str,
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self {
            code,
            at,
            why,
            next,
        } = self;
        write!(f, "{code} {at}：{why}。{next}")
    }
}

/// 现在认得的声明写法。
const FORMAT: &str = "1";

/// 一个声明文件最多多大（换行统一以后的字节数）。初值：内置技能都在几千字节。
pub const MAX_DECLARATION_BYTES: usize = 64 * 1024;

/// 这几项由程序按来处和过手的步骤决定，声明里写了也不能算，所以见到就拒。
pub(super) const FORGED: [&str; 7] = [
    "tags", "tag", "seals", "seal", "origin", "approval", "version",
];

/// 换行和开头的字节序标记不算内容。
fn normalized(text: &str) -> String {
    text.trim_start_matches('\u{feff}').replace("\r\n", "\n")
}

/// 有没有看得见的字。只有标点、空白和零宽字符的不算写了。
pub(crate) fn has_words(text: &str) -> bool {
    // 这几个在字符表里算字母，画出来却是空的。
    let blank = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}'];
    text.chars()
        .any(|one| one.is_alphanumeric() && !blank.contains(&one))
}

/// Windows 上当设备用的名字，带什么扩展名都一样。两种系统上都不收。
pub(crate) fn reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default();
    let stem = stem.trim_end_matches(' ').to_ascii_uppercase();
    let numbered = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|rest| {
            let mut rest = rest.chars();
            matches!(rest.next(), Some('0'..='9' | '¹' | '²' | '³')) && rest.next().is_none()
        });
    numbered || ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
}

/// 技能和配方的 id：以后要拿它当文件名。
pub(super) fn check_id(declared: &Declared, report: &mut Report) -> String {
    let id = declared.required_line("id", report);
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c);
    if !id.chars().all(plain) {
        report.add(
            "E_UNKNOWN_FIELD",
            "id 只能用小写字母、数字和 . _ -",
            "换一个 id",
        );
    } else if !id.is_empty() && (!has_words(&id) || reserved(&id) || id.ends_with('.')) {
        report.add(
            "E_UNKNOWN_FIELD",
            format!("id 不能是 {id}：它当不了文件名"),
            "换一个 id",
        );
    }
    id
}

/// 版本：内容一样就是同一版，差一个字就是新版本。
pub fn version_of(text: &str) -> Digest {
    let digest = ai7_store::digest::Digest::default().text(&normalized(text));
    Digest::from(digest.done())
}

/// 收集同一个文件里的问题。
pub(super) struct Report {
    pub at: String,
    pub problems: Vec<Problem>,
}

impl Report {
    pub fn new(at: &str) -> Self {
        Self {
            at: at.to_owned(),
            problems: Vec::new(),
        }
    }

    pub fn add(&mut self, code: &'static str, why: impl Into<String>, next: &'static str) {
        self.problems.push(Problem {
            code,
            at: self.at.clone(),
            why: why.into(),
            next,
        });
    }
}

/// 一个声明文件拆开后的样子。
pub(super) struct Declared {
    fields: BTreeMap<String, String>,
    pub body: String,
}

impl Declared {
    /// `known` 是这种文件认得的项。拆不开的交 `None`。
    pub fn read(text: &str, known: &[&str], report: &mut Report) -> Option<Self> {
        let text = normalized(text);
        if text.len() > MAX_DECLARATION_BYTES {
            report.add(
                "E_SCHEMA_VERSION",
                format!(
                    "这个文件有 {} 字节，超过上限 {MAX_DECLARATION_BYTES} 字节",
                    text.len()
                ),
                "删减正文，或拆成几项",
            );
            return None;
        }
        let split = text
            .strip_prefix("---\n")
            .and_then(|rest| rest.split_once("\n---\n"));
        let Some((head, body)) = split else {
            report.add(
                "E_SCHEMA_VERSION",
                "开头没有两道 --- 围起来的声明",
                "照内置技能的样子写声明",
            );
            return None;
        };
        let mut fields = BTreeMap::new();
        for line in head.lines().filter(|line| !line.trim().is_empty()) {
            let Some((key, value)) = line.split_once(':') else {
                report.add(
                    "E_UNKNOWN_FIELD",
                    format!("声明里这一行不是“名字: 内容”：{line}"),
                    "一行写一项",
                );
                continue;
            };
            let key = key.trim();
            if FORGED.contains(&key) {
                report.add(
                    "E_FORGED_LABEL",
                    format!("声明里写了 {key}，标签、验讫章、来处、确认和版本都由程序决定"),
                    "删掉这一行",
                );
            } else if !known.contains(&key) {
                report.add("E_UNKNOWN_FIELD", format!("认不得的项 {key}"), "删掉这一行");
            } else if fields
                .insert(key.to_owned(), value.trim().to_owned())
                .is_some()
            {
                report.add("E_UNKNOWN_FIELD", format!("{key} 写了两次"), "只留一行");
            }
        }
        let declared = Self {
            fields,
            body: body.trim().to_owned(),
        };
        if declared.get("format") != Some(FORMAT) {
            report.add(
                "E_SCHEMA_VERSION",
                "format 要写 1",
                "按这一版的写法改过再装",
            );
        }
        Some(declared)
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.fields
            .get(key)
            .map(String::as_str)
            .filter(|value| !value.is_empty())
    }

    /// 必填项。缺了记一条，交空串。没有一个看得见的字也算缺。
    pub fn required(&self, key: &str, report: &mut Report) -> String {
        let value = self.required_line(key, report);
        if !value.is_empty() && !has_words(&value) {
            report.add("E_MISSING_FIELD", format!("缺少 {key}"), "把这一项补上再装");
        }
        value
    }

    /// 只看这一行写没写。
    fn required_line(&self, key: &str, report: &mut Report) -> String {
        let value = self.get(key);
        if value.is_none() {
            report.add("E_MISSING_FIELD", format!("缺少 {key}"), "把这一项补上再装");
        }
        value.unwrap_or_default().to_owned()
    }

    /// 必填的几样。整行没写和只写了逗号、顿号一样，都是缺。
    pub fn required_list(&self, key: &str, report: &mut Report) -> Vec<&str> {
        let items: Vec<&str> = list(self.get(key).unwrap_or_default()).collect();
        if items.is_empty() {
            report.add("E_MISSING_FIELD", format!("缺少 {key}"), "把这一项补上再装");
        }
        items
    }
}

/// 逗号隔开的几样。
pub(super) fn list(value: &str) -> impl Iterator<Item = &str> {
    value
        .split([',', '，', '、'])
        .map(str::trim)
        .filter(|one| !one.is_empty())
}

/// 从固定的几样里按名字认一样。
pub(super) fn named<T: Copy + fmt::Debug>(all: &[T], name: &str) -> Option<T> {
    all.iter().copied().find(|one| format!("{one:?}") == name)
}

pub(super) fn code_of(mount: Mount) -> String {
    let at = Mount::ALL.iter().position(|one| *one == mount);
    format!("M{}", at.map_or(0, |at| at + 1))
}

pub(super) fn mount_of(code: &str) -> Option<Mount> {
    Mount::ALL.into_iter().find(|mount| code_of(*mount) == code)
}
