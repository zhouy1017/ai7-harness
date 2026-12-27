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

/// 这几项由程序按来处和过手的步骤决定，声明里写了也不能算，所以见到就拒。
pub(super) const FORGED: [&str; 7] = [
    "tags", "tag", "seals", "seal", "origin", "approval", "version",
];

/// 换行和开头的字节序标记不算内容。
fn normalized(text: &str) -> String {
    text.trim_start_matches('\u{feff}').replace("\r\n", "\n")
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

    /// 必填项。缺了记一条，交空串。
    pub fn required(&self, key: &str, report: &mut Report) -> String {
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
