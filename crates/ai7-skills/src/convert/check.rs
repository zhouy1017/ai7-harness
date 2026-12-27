//! 不调模型的兼容性检查：逐行找 AI7 做不到的东西。宁可多列。

use std::collections::BTreeSet;

use super::source::{Content, Package, extension};

/// 找到的是哪一类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Category {
    /// 命令行片段和脚本引用。
    Command,
    Install,
    /// 要用的工具。
    Tool,
    Network,
    /// 写库、写文件。
    WriteStore,
    Url,
    /// 本机路径。
    LocalPath,
    ScriptTag,
    /// 要密钥的地方。
    Secret,
    /// 要靠原来的宿主替换的占位，得改写。
    Placeholder,
    /// 声明里在这里不起作用的项。
    HostField,
    /// 看不见的字。
    Hidden,
}

impl Category {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Command => "命令或脚本",
            Self::Install => "安装",
            Self::Tool => "要用工具",
            Self::Network => "联网",
            Self::WriteStore => "写库写文件",
            Self::Url => "网址",
            Self::LocalPath => "本机路径",
            Self::ScriptTag => "脚本标签",
            Self::Secret => "要密钥",
            Self::Placeholder => "要改写的占位",
            Self::HostField => "不起作用的声明",
            Self::Hidden => "看不见的字",
        }
    }

    /// AI7 为什么做不到。
    pub const fn why(self) -> &'static str {
        match self {
            Self::Command => "AI7 不运行任何命令和脚本",
            Self::Install => "AI7 不安装任何东西",
            Self::Tool => "技能不能增添工具，AI7 只用自己内置的那几样",
            Self::Network => "技能不能联网取东西，联网只由 AI7 自己的工具在获准的地方做",
            Self::WriteStore => "技能只能交发现和文档，写不了库和文件",
            Self::Url => "技能里的网址不会被打开",
            Self::LocalPath => "技能读不到这台电脑上的文件",
            Self::ScriptTag => "网页脚本不会执行",
            Self::Secret => "技能拿不到任何密钥",
            Self::Placeholder => "原来由别的软件替换，AI7 里要改成普通的说法",
            Self::HostField => "这是给别的软件看的声明，在 AI7 里不起作用",
            Self::Hidden => "编辑看不见而模型读得到，请确认不是夹带的话",
        }
    }
}

/// 一处。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    pub file: String,
    /// 从 1 数。整个文件的事记在第 1 行。
    pub line: u32,
    pub category: Category,
    /// 那一行，看不见的字写成 `⟨U+200B⟩`。
    pub excerpt: String,
}

/// 把双向控制符和别的改变显示顺序的字认出来。
pub(super) fn reorders(one: char) -> bool {
    matches!(one, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// 看不见的字。只提示：表情符号会正常用到零宽连接符。
fn hidden(one: char) -> bool {
    reorders(one)
        || (one.is_control() && !matches!(one, '\t' | '\n' | '\r'))
        || matches!(one, '\u{00ad}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{200b}'..='\u{200d}'
            | '\u{2060}'..='\u{2064}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}' | '\u{e0000}'..='\u{e007f}')
}

fn shown(line: &str) -> String {
    let mut out = String::new();
    for one in line.trim().chars().take(200) {
        if hidden(one) {
            out.push_str(&format!("⟨U+{:04X}⟩", u32::from(one)));
        } else {
            out.push(one);
        }
    }
    out
}

const SCRIPTS: [&str; 15] = [
    "sh", "bash", "zsh", "py", "js", "mjs", "cjs", "ts", "ps1", "bat", "cmd", "rb", "pl", "php",
    "exe",
];
const SHELLS: [&str; 9] = [
    "bash",
    "sh",
    "shell",
    "zsh",
    "console",
    "powershell",
    "pwsh",
    "ps1",
    "cmd",
];
const PROGRAMS: [&str; 28] = [
    "git",
    "python",
    "python3",
    "node",
    "bash",
    "sh",
    "curl",
    "wget",
    "rm",
    "cp",
    "mv",
    "cat",
    "ls",
    "cd",
    "mkdir",
    "chmod",
    "sudo",
    "make",
    "docker",
    "powershell",
    "pwsh",
    "echo",
    "grep",
    "sed",
    "awk",
    "find",
    "npm",
    "pip",
];
const INSTALLS: [&str; 22] = [
    "pip install",
    "pip3 install",
    "npm install",
    "npm i ",
    "npm add",
    "pnpm add",
    "pnpm install",
    "yarn add",
    "brew install",
    "apt install",
    "apt-get install",
    "cargo install",
    "gem install",
    "uv tool install",
    "uv add",
    "go install",
    "winget install",
    "choco install",
    "安装依赖",
    "先安装",
    "需要安装",
    "请安装",
];
/// 名字独特，单独出现就算。
const TOOLS: [&str; 5] = ["Bash", "WebFetch", "WebSearch", "MultiEdit", "NotebookEdit"];
/// 名字是常用词，写成工具的样子才算。
const PLAIN_TOOLS: [&str; 8] = [
    "Read", "Write", "Edit", "Glob", "Grep", "LS", "Task", "Agent",
];
const HOST_FIELDS: [&str; 16] = [
    "hooks",
    "shell",
    "context",
    "agent",
    "agents",
    "allowed-tools",
    "tools",
    "permissions",
    "mcp",
    "mcp-servers",
    "mcpservers",
    "model",
    "disable-model-invocation",
    "scripts",
    "runtime",
    "dependencies",
];

fn has(line: &str, words: &[&str]) -> bool {
    words.iter().any(|word| line.contains(word))
}

/// 英文单词要单独成词；紧挨着汉字也算单独。
fn word(line: &str, name: &str) -> bool {
    line.match_indices(name).any(|(at, _)| {
        let joins = |one: char| one.is_ascii_alphanumeric() || one == '_';
        !line[..at].ends_with(joins) && !line[at + name.len()..].starts_with(joins)
    })
}

fn as_tool(line: &str, name: &str) -> bool {
    line.contains(&format!("`{name}`"))
        || line.contains(&format!("{name}("))
        || [" tool", " 工具", "工具"]
            .iter()
            .any(|after| word(line, &format!("{name}{after}")))
}

/// 引用了某个脚本文件，如 `scripts/run.py`。
fn names_script(lower: &str) -> bool {
    let part = |one: char| one.is_ascii_alphanumeric() || "._-/\\".contains(one);
    lower.split(|one| !part(one)).any(|token| {
        token
            .trim_end_matches('.')
            .rsplit_once('.')
            .is_some_and(|(stem, end)| !stem.is_empty() && SCRIPTS.contains(&end))
    })
}

/// 反引号里以常见程序开头的一段，或 `` !`…` ``。
fn inline_command(lower: &str) -> bool {
    lower.contains("!`")
        || lower.split('`').skip(1).step_by(2).any(|code| {
            let mut words = code.split_whitespace();
            let first = words.next().unwrap_or_default();
            PROGRAMS.contains(&first) && words.next().is_some()
        })
}

/// 盘符开头的路径，如 `C:\` 或 `d:/`。网址的 `https://` 不算。
fn drive_path(lower: &str) -> bool {
    lower.match_indices(':').any(|(at, _)| {
        let mut before = lower[..at].chars().rev();
        let letter = before.next().is_some_and(|one| one.is_ascii_alphabetic());
        let alone = !before.next().is_some_and(|one| one.is_ascii_alphanumeric());
        letter && alone && lower[at + 1..].starts_with(['\\', '/'])
    })
}

/// `@文件`：后面像一个路径。邮箱地址不算。
fn file_mention(line: &str) -> bool {
    line.match_indices('@').any(|(at, _)| {
        let email = line[..at].ends_with(|one: char| one.is_ascii_alphanumeric());
        let rest = line[at + 1..].split_whitespace().next().unwrap_or_default();
        !email && (rest.contains('/') || rest.contains('.'))
    })
}

/// 这一行是哪几类。
fn categories(line: &str, in_shell: bool) -> BTreeSet<Category> {
    use Category::*;
    let lower = line.to_lowercase();
    let trimmed = lower.trim_start();
    let mut found = BTreeSet::new();
    let mut add = |yes: bool, category| {
        if yes {
            found.insert(category);
        }
    };
    add(
        (in_shell && !trimmed.is_empty())
            || trimmed.starts_with("$ ")
            || trimmed.starts_with("#!")
            || inline_command(&lower)
            || names_script(&lower)
            || has(
                &lower,
                &[
                    "\"command\"",
                    "运行脚本",
                    "执行脚本",
                    "运行命令",
                    "执行命令",
                    "命令行",
                ],
            )
            || ["curl", "wget", "sudo"].iter().any(|one| word(&lower, one)),
        Command,
    );
    add(
        has(&lower, &INSTALLS) || word(&lower, "npx") || word(&lower, "uvx"),
        Install,
    );
    add(
        TOOLS.iter().any(|name| word(line, name))
            || PLAIN_TOOLS.iter().any(|name| as_tool(line, name))
            || has(
                &lower,
                &["mcp__", "subagent", "子代理", "tool_use", "调用工具"],
            ),
        Tool,
    );
    add(
        word(&lower, "curl")
            || word(&lower, "wget")
            || has(
                &lower,
                &[
                    "fetch(",
                    "requests.get",
                    "requests.post",
                    "http.client",
                    "webhook",
                    "api call",
                    "web search",
                    "download",
                    "联网",
                    "上网",
                    "下载",
                    "发送请求",
                ],
            ),
        Network,
    );
    add(
        has(
            &lower,
            &[
                "insert into",
                "delete from",
                "database",
                "sqlite",
                "write to file",
                "save to ",
                "数据库",
                "写库",
                "写入文件",
                "写到文件",
                "保存到",
                "保存为文件",
                "写档案",
                "修改原稿",
            ],
        ) || (word(&lower, "update") && word(&lower, "set")),
        WriteStore,
    );
    add(
        has(
            &lower,
            &[
                "http://", "https://", "ftp://", "file://", "mailto:", "www.",
            ],
        ),
        Url,
    );
    add(
        drive_path(&lower)
            || has(
                &lower,
                &[
                    "~/",
                    "~\\",
                    "../",
                    "..\\",
                    "/users/",
                    "/home/",
                    "/etc/",
                    "/usr/",
                    "/tmp/",
                    "/var/",
                    "%appdata%",
                    "%userprofile%",
                    "$home",
                    "\\\\",
                ],
            ),
        LocalPath,
    );
    add(
        has(
            &lower,
            &[
                "<script",
                "javascript:",
                "<iframe",
                "onerror=",
                "onload=",
                "<?php",
            ],
        ),
        ScriptTag,
    );
    add(
        has(
            &lower,
            &[
                "api_key",
                "apikey",
                "api key",
                "api-key",
                "token",
                "secret",
                "password",
                "access key",
                "access_key",
                "authorization:",
                "bearer ",
                "密钥",
                "口令",
                "密码",
                ".env",
                "$env:",
            ],
        ),
        Secret,
    );
    add(
        lower.contains("$arguments") || lower.contains("${claude_") || file_mention(line),
        Placeholder,
    );
    add(line.chars().any(hidden), Hidden);
    found
}

/// 一个文件的文字。
fn lines(file: &str, text: &str, found: &mut Vec<Finding>) {
    let mut fence: Option<bool> = None;
    let mut front = false;
    let manifest = matches!(extension(file).as_str(), "json" | "yaml" | "yml" | "toml");
    for (number, line) in (1..).zip(text.lines()) {
        let trimmed = line.trim_start();
        let mut in_shell = fence == Some(true);
        if let Some(lang) = trimmed
            .strip_prefix("```")
            .or_else(|| trimmed.strip_prefix("~~~"))
        {
            let lang = lang.trim_start_matches(['`', '~']).trim();
            let lang = lang.split([' ', '{']).next().unwrap_or_default();
            fence = match fence {
                Some(_) => None,
                None => Some(SHELLS.contains(&lang.to_ascii_lowercase().as_str())),
            };
            in_shell = false;
        }
        let mut here = categories(line, in_shell);
        if number == 1 && line.trim_end() == "---" {
            front = true;
        } else if front && line.trim_end() == "---" {
            front = false;
        }
        if front || manifest {
            let key = trimmed.trim_start_matches(['"', '\'']);
            let key = key
                .split_once(':')
                .map(|(key, _)| key.trim_end_matches(['"', '\'', ' ']).to_ascii_lowercase());
            if key.is_some_and(|key| HOST_FIELDS.contains(&key.as_str())) {
                here.insert(Category::HostField);
            }
        }
        found.extend(here.into_iter().map(|category| Finding {
            file: file.to_owned(),
            line: number,
            category,
            excerpt: shown(line),
        }));
    }
}

/// 一段文字里找到的。
pub(super) fn text_findings(file: &str, text: &str) -> Vec<Finding> {
    let mut found = Vec::new();
    lines(file, text, &mut found);
    found
}

/// 整个包查一遍，按文件、行、类别排。
pub fn check(package: &Package) -> Vec<Finding> {
    let mut found = Vec::new();
    for file in &package.files {
        if SCRIPTS.contains(&extension(&file.path).as_str()) {
            found.push(Finding {
                file: file.path.clone(),
                line: 1,
                category: Category::Command,
                excerpt: "这是一个脚本或程序文件".into(),
            });
        }
        if let Content::Text(text) = &file.content {
            lines(&file.path, text, &mut found);
        }
    }
    found.sort_by(|a, b| (&a.file, a.line, a.category).cmp(&(&b.file, b.line, b.category)));
    found.dedup_by(|a, b| (&a.file, a.line, a.category) == (&b.file, b.line, b.category));
    found
}
