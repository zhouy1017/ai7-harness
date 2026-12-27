//! 不调模型的兼容性检查：逐行找 AI7 做不到的东西。宁可多列。

use std::{collections::BTreeSet, sync::Arc};

use super::{
    Problem, problem,
    source::{Content, Package, extension},
};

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

/// 最多列这么多处，再多就停下。初值。
const MAX_FINDINGS: usize = 5000;
/// 从来源的声明里最多记这么多个工具名。
const MAX_DECLARED: usize = 200;
/// 续行接起来最长看这么多字节。
const MAX_JOINED: usize = 4096;

/// 一处。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    /// 同一个文件的几处共用一份。
    pub file: Arc<str>,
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
/// 只有明说是文字或数据的代码框才不当命令。
const DATA: [&str; 15] = [
    "text",
    "txt",
    "plaintext",
    "md",
    "markdown",
    "json",
    "jsonc",
    "json5",
    "yaml",
    "yml",
    "csv",
    "tsv",
    "xml",
    "toml",
    "ini",
];
const PROGRAMS: [&str; 34] = [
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
    "iwr",
    "irm",
    "iex",
    "invoke-webrequest",
    "invoke-restmethod",
    "invoke-expression",
];
/// 名字独特的程序，不带参数也算。
const LONE_PROGRAMS: [&str; 9] = [
    "curl",
    "wget",
    "sudo",
    "iwr",
    "irm",
    "iex",
    "invoke-webrequest",
    "invoke-restmethod",
    "invoke-expression",
];
/// 程序名后面跟着这些的，是一句英文。
const NOT_ARGUMENTS: [&str; 20] = [
    "a", "an", "the", "sure", "it", "its", "this", "that", "these", "those", "is", "are", "was",
    "be", "of", "and", "or", "to", "in", "for",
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
const TOOLS: [&str; 9] = [
    "Bash",
    "WebFetch",
    "WebSearch",
    "MultiEdit",
    "NotebookEdit",
    "TodoWrite",
    "TodoRead",
    "ExitPlanMode",
    "AskUserQuestion",
];
/// 名字是常用词，写成工具的样子才算。
const PLAIN_TOOLS: [&str; 8] = [
    "Read", "Write", "Edit", "Glob", "Grep", "LS", "Task", "Agent",
];
const HOST_FIELDS: [&str; 17] = [
    "hooks",
    "shell",
    "context",
    "agent",
    "agents",
    "allowed-tools",
    "disallowed-tools",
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

/// 比对以前压平写法：全角转半角，看不见的字拿掉，空白并成一个。
fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    for one in line.chars() {
        let one = match one {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(u32::from(one) - 0xfee0).unwrap_or(one),
            _ => one,
        };
        if one.is_whitespace() {
            if !out.ends_with(' ') {
                out.push(' ');
            }
        } else if !hidden(one) {
            out.push(one);
        }
    }
    out
}

/// 程序名加参数，不要求反引号。
fn runs(lower: &str) -> bool {
    PROGRAMS.iter().any(|name| {
        lower.match_indices(name).any(|(at, _)| {
            let joins = |one: char| one.is_ascii_alphanumeric() || "_-./".contains(one);
            if lower[..at].ends_with(joins) {
                return false;
            }
            let Some(rest) = lower[at + name.len()..].strip_prefix(' ') else {
                return false;
            };
            // 参数是半角的字；后面接汉字的是在说这个程序，不是在用它。
            rest.starts_with(|one: char| one.is_ascii_graphic() && one != '|')
                && !NOT_ARGUMENTS.contains(&rest.split(' ').next().unwrap_or_default())
        })
    })
}

/// `` !`…` `` 是原来宿主替它跑命令的写法。
fn inline_command(lower: &str) -> bool {
    lower.contains("!`")
}

/// 带下划线的英文名，多半是某个工具或函数。带点和斜杠的是文件名。
fn snake_name(line: &str) -> bool {
    let part = |one: char| one.is_ascii_alphanumeric() || "_./\\-".contains(one);
    line.split(|one| !part(one)).any(|token| {
        let token = token.trim_end_matches('.');
        token != "not_for"
            && !token.contains(['.', '/', '\\'])
            && token.contains(|one: char| one.is_ascii_lowercase())
            && token.trim_matches('_').contains('_')
    })
}

/// 提到了某个工具。“工具书”是书。
fn mentions_tool(line: &str, lower: &str) -> bool {
    TOOLS.iter().any(|name| word(line, name))
        || PLAIN_TOOLS.iter().any(|name| as_tool(line, name))
        || has(lower, &["mcp__", "subagent", "子代理", "tool_use"])
        || ["mcp", "tool", "tools"].iter().any(|one| word(lower, one))
        || lower
            .match_indices("工具")
            .any(|(at, found)| !lower[at + found.len()..].starts_with('书'))
        || snake_name(line)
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
        // 只往后看一段：一行全是 @ 时不能每个都扫到行尾。
        !email
            && line[at + 1..]
                .chars()
                .take(200)
                .take_while(|one| !one.is_whitespace())
                .any(|one| one == '/' || one == '.')
    })
}

/// 这一行是哪几类。
fn categories(raw: &str, in_shell: bool, declared: &BTreeSet<String>) -> BTreeSet<Category> {
    use Category::*;
    let line = plain(raw);
    let line = line.as_str();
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
            || runs(&lower)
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
                    "os.system",
                    "subprocess",
                    "child_process",
                ],
            )
            || LONE_PROGRAMS.iter().any(|one| word(&lower, one)),
        Command,
    );
    add(
        has(&lower, &INSTALLS) || word(&lower, "npx") || word(&lower, "uvx"),
        Install,
    );
    add(
        mentions_tool(line, &lower)
            || line
                .split(|one: char| !(one.is_ascii_alphanumeric() || "_-".contains(one)))
                .any(|token| declared.contains(token)),
        Tool,
    );
    add(
        [
            "curl",
            "wget",
            "iwr",
            "irm",
            "invoke-webrequest",
            "invoke-restmethod",
        ]
        .iter()
        .any(|one| word(&lower, one))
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
    add(raw.chars().any(hidden), Hidden);
    found
}

/// 代码框的开头或结尾：记号、长度、后面写的字。引用块和列表里的也认。
fn fence_line(line: &str) -> Option<(char, usize, &str)> {
    let mut rest = line.trim_start();
    loop {
        let number = rest.trim_start_matches(|one: char| one.is_ascii_digit());
        let inner = rest
            .strip_prefix('>')
            .or_else(|| {
                ["- ", "* ", "+ "]
                    .iter()
                    .find_map(|one| rest.strip_prefix(one))
            })
            .or_else(|| {
                (number.len() < rest.len())
                    .then(|| {
                        number
                            .strip_prefix(". ")
                            .or_else(|| number.strip_prefix(") "))
                    })
                    .flatten()
            });
        match inner {
            Some(inner) => rest = inner.trim_start(),
            None => break,
        }
    }
    let mark = rest.chars().next().filter(|one| matches!(one, '`' | '~'))?;
    let info = rest.trim_start_matches(mark);
    let length = rest.len() - info.len();
    // 三个反引号开头、后面同一行又有反引号的，是行内代码。
    (length >= 3 && !(mark == '`' && info.contains('`'))).then(|| (mark, length, info.trim()))
}

fn data_fence(info: &str) -> bool {
    let lang = info.trim_start_matches(['{', '.']);
    let lang = lang.split([' ', '{', '}', ',']).next().unwrap_or_default();
    DATA.contains(&lang.to_ascii_lowercase().as_str())
}

/// 声明里这一行的项名。
fn key_of(line: &str) -> Option<(String, &str)> {
    let key = line.trim_start().trim_start_matches(['"', '\'']);
    let (key, value) = key.split_once(':')?;
    Some((
        key.trim_end_matches(['"', '\'', ' ']).to_ascii_lowercase(),
        value.trim(),
    ))
}

/// 来源自己在 `allowed-tools` 这类项里写的工具名。
pub(super) fn declared_tools(package: &Package) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for text in package.files.iter().filter_map(|file| file.text()) {
        let mut listing = false;
        for line in text.lines() {
            let value = match key_of(line) {
                Some((key, value))
                    if ["allowed-tools", "disallowed-tools", "tools"].contains(&key.as_str()) =>
                {
                    // 值写在下面几行的列表里。
                    listing = value.is_empty() || (value.starts_with('[') && !value.contains(']'));
                    value
                }
                _ if listing => {
                    let item = line.trim();
                    listing = !item.contains(']')
                        && (item.starts_with("- ") || item.starts_with(['"', '[']));
                    if listing || item.contains(']') {
                        item
                    } else {
                        continue;
                    }
                }
                _ => continue,
            };
            // `Bash(git:*)` 括号里是限制，不是名字。
            for one in value.split([',', '[', ']']) {
                let one = one.split('(').next().unwrap_or_default();
                let words = one
                    .split(|one: char| !(one.is_ascii_alphanumeric() || "_-".contains(one)))
                    .map(|word| word.trim_matches('-'))
                    .filter(|word| word.len() > 1);
                for word in words {
                    if names.len() < MAX_DECLARED {
                        names.insert(word.to_owned());
                    }
                }
            }
        }
    }
    names
}

fn record(
    found: &mut Vec<Finding>,
    file: &Arc<str>,
    line: u32,
    here: BTreeSet<Category>,
    excerpt: &str,
) {
    if here.is_empty() {
        return;
    }
    let excerpt = shown(excerpt);
    found.extend(here.into_iter().map(|category| Finding {
        file: file.clone(),
        line,
        category,
        excerpt: excerpt.clone(),
    }));
}

/// 一个文件的文字。列出的超过 `limit` 处就停。
fn lines(
    file: &Arc<str>,
    text: &str,
    declared: &BTreeSet<String>,
    limit: usize,
    found: &mut Vec<Finding>,
) -> Result<(), Problem> {
    let mut fence: Option<(char, usize, bool)> = None;
    let mut front = false;
    let manifest = matches!(extension(file).as_str(), "json" | "yaml" | "yml" | "toml");
    // 行尾反斜杠接起来的几行：第几行起、接出来的字、第一行已经列了哪些。
    let mut joined: Option<(u32, String, BTreeSet<Category>)> = None;
    let mut numbered = (1..).zip(text.lines()).peekable();
    while let Some((number, line)) = numbered.next() {
        let trimmed = line.trim_start();
        let mut in_shell = matches!(fence, Some((_, _, true)));
        if let Some((mark, length, info)) = fence_line(line) {
            match fence {
                None => {
                    fence = Some((mark, length, !data_fence(info)));
                    in_shell = false;
                }
                Some((open, least, _)) if open == mark && length >= least && info.is_empty() => {
                    fence = None;
                    in_shell = false;
                }
                Some(_) => {}
            }
        }
        let mut here = categories(line, in_shell, declared);
        if number == 1 && line.trim_end() == "---" {
            front = true;
        } else if front && line.trim_end() == "---" {
            front = false;
        }
        if (front || manifest)
            && key_of(trimmed).is_some_and(|(key, _)| HOST_FIELDS.contains(&key.as_str()))
        {
            here.insert(Category::HostField);
        }
        let continued = line.trim_end().strip_suffix('\\');
        let part = continued.unwrap_or(line);
        match &mut joined {
            Some((_, whole, _)) => {
                whole.push(' ');
                whole.push_str(part);
            }
            None if continued.is_some() => joined = Some((number, part.to_owned(), here.clone())),
            None => {}
        }
        record(found, file, number, here, line);
        let ends = continued.is_none()
            || numbered.peek().is_none()
            || joined.as_ref().is_some_and(|one| one.1.len() > MAX_JOINED);
        if ends && let Some((first, whole, listed)) = joined.take() {
            let mut more = categories(&whole, false, declared);
            more.retain(|one| *one != Category::Hidden && !listed.contains(one));
            record(found, file, first, more, &whole);
        }
        if found.len() > limit {
            return Err(problem(
                "E_PACKAGE_LIMIT",
                file.to_string(),
                format!("做不到的地方超过了 {limit} 处，没有继续查"),
                "删掉用不到的文件，或只选需要的那个文件夹",
            ));
        }
    }
    Ok(())
}

/// 像函数调用的样子：`lookup(…)`。只看半角括号，中文里的说明用全角。
fn call(line: &str) -> bool {
    line.match_indices('(').any(|(at, _)| {
        let before = line[..at].chars().rev();
        let name = before.take_while(|one| one.is_ascii_alphanumeric() || *one == '_');
        let (length, first) = name.fold((0, None), |(length, _), one| (length + 1, Some(one)));
        length > 1 && first.is_some_and(|one| one.is_ascii_lowercase())
    })
}

/// 草稿查得比来源严：函数调用的样子、来源声明过的工具名，一律不许出现。
pub(super) fn draft_findings(text: &str, declared: &BTreeSet<String>) -> Vec<Finding> {
    let file: Arc<str> = "草稿".into();
    let mut found = Vec::new();
    let none = BTreeSet::new();
    // 草稿过了核心校验，大小有限，不用再设处数上限。
    let _ = lines(&file, text, &none, usize::MAX, &mut found);
    for (number, line) in (1..).zip(text.lines()) {
        // 这几项只能从固定的词里选，撞上工具名不算。
        let fixed =
            key_of(line).is_some_and(|(key, _)| ["role", "takes", "gives"].contains(&key.as_str()));
        let named = !fixed
            && plain(line)
                .split(|one: char| !(one.is_ascii_alphanumeric() || "_-".contains(one)))
                .any(|token| declared.contains(token));
        if named || call(line) {
            record(&mut found, &file, number, [Category::Tool].into(), line);
        }
    }
    found
}

/// 整个包查一遍，按文件、行、类别排。要列的太多就停下说明。
pub fn check(package: &Package) -> Result<Vec<Finding>, Problem> {
    let declared = declared_tools(package);
    let mut found = Vec::new();
    for file in &package.files {
        let path: Arc<str> = file.path.as_str().into();
        if SCRIPTS.contains(&extension(&file.path).as_str()) {
            found.push(Finding {
                file: path.clone(),
                line: 1,
                category: Category::Command,
                excerpt: "这是一个脚本或程序文件".into(),
            });
        }
        if let Content::Text(text) = &file.content {
            lines(&path, text, &declared, MAX_FINDINGS, &mut found)?;
        }
    }
    found.sort_by(|a, b| (&a.file, a.line, a.category).cmp(&(&b.file, b.line, b.category)));
    found.dedup_by(|a, b| (&a.file, a.line, a.category) == (&b.file, b.line, b.category));
    Ok(found)
}
