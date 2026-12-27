//! 不调模型的兼容性检查：逐行找 AI7 做不到的东西。来源那边宁可多列。
//!
//! 草稿查得不一样：函数调用和声明过的工具名一律拒；而编辑常用的几种写法（“图 3.c”、“D.C.”、
//! “三审三校程序”、“执行 `GB/T …`”）不拒；反引号里的英文短语、“交通工具”这类认不准的，
//! 只列进“没有转成的部分”。
//!
//! 一行可以长到整个文件那么大：凡是逐处往前、往后看的地方，都只看一段。

use std::{
    collections::{BTreeSet, HashMap},
    ops::Range,
    sync::Arc,
};

use serde_json::Value;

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
pub(super) fn hidden(one: char) -> bool {
    reorders(one)
        || (one.is_control() && !matches!(one, '\t' | '\n' | '\r'))
        || matches!(one, '\u{00ad}' | '\u{034f}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{200b}'..='\u{200d}'
            | '\u{2060}'..='\u{2064}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}'
            | '\u{e0000}'..='\u{e007f}' | '\u{e0100}'..='\u{e01ef}')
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

// 哪些路径是程序或宿主配置，照 0.8.2 的 EXECUTABLE 和 isCodePath 两条规则，另加 zsh。
const PROGRAM_ENDS: [&str; 38] = [
    "js", "cjs", "mjs", "jsx", "ts", "tsx", "py", "pyc", "sh", "bash", "zsh", "ps1", "bat", "cmd",
    "exe", "dll", "so", "dylib", "wasm", "jar", "class", "com", "vbs", "rb", "pl", "php", "lua",
    "go", "rs", "c", "cpp", "h", "java", "kt", "swift", "r", "ipynb", "msi",
];
const PROGRAM_DIRS: [&str; 6] = ["hook", "hooks", "script", "scripts", "node_modules", ".git"];
const PROGRAM_NAMES: [&str; 6] = [
    "package.json",
    "requirements.txt",
    "cargo.toml",
    "makefile",
    "cordis.patch.yaml",
    "cordis.patch.yml",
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
/// 这些后面跟 install、add 的是装东西，照 0.8.2 的 INSTALL_COMMAND。
const MANAGERS: [&str; 15] = [
    "pip", "pip3", "npm", "pnpm", "yarn", "brew", "apt", "apt-get", "uv", "cargo", "gem", "conda",
    "poetry", "bun", "dnf",
];
/// 这些管理器跑东西的写法。
const MANAGER_RUNS: [&str; 5] = [
    "conda run",
    "conda activate",
    "poetry run",
    "bun run",
    "bunx ",
];
/// 这几个程序名本身是英文常用词：草稿的反引号里不带路径、扩展名、参数和管道符的，认不准。
const ENGLISH_PROGRAMS: [&str; 6] = ["make", "find", "cat", "echo", "node", "python"];
/// `make` 后面是这些的照样算命令。
const MAKE_TARGETS: [&str; 12] = [
    "all", "build", "check", "clean", "deploy", "dist", "docs", "install", "lint", "release",
    "run", "test",
];
/// 让人跑东西的动词。
const RUN_VERBS: [&str; 7] = ["运行", "执行", "启动", "调用", "跑", "run", "execute"];
/// 这两个也是平常的名词：后面只有一个词时，多半是在说那个词。
const SAY_VERBS: [&str; 2] = ["命令", "输入"];
/// 这些字夹在动词和要跑的东西之间，不改变意思。长的在前。
const ASK_FILLERS: [&str; 14] = [
    "一遍",
    "一下",
    "一次",
    "以下的",
    "下列的",
    "下面的",
    "如下的",
    "以下",
    "下列",
    "下面",
    "如下",
    "following",
    "the",
    "this",
];
/// 动词和反引号之间有这些，动词多半是被引着说的，或者在表格的另一格。
const CLOSERS: [char; 11] = ['”', '’', '」', '』', ')', ']', '】', '》', '〉', '|', '`'];
/// “工具”前面有这些字，说的是让模型去用的工具。
const TOOL_CUES: [&str; 8] = [
    "调用", "使用", "借助", "外部", "搜索", "检索", "查询", "联网",
];
/// 逐处往回看时，最多看这么多个字。
const LOOK_BACK: usize = 96;
/// 草稿里 `make`、`find` 后面是这些的，是一个英文短语。
const PARTICLES: [&str; 8] = ["up", "out", "off", "sense", "use", "do", "fault", "over"];
/// 话里说的是办事的手续，不是电脑程序。
const PROCEDURES: [&str; 13] = [
    "三审", "三校", "审校", "标准", "法定", "审批", "诉讼", "司法", "审稿", "编校", "报批", "复审",
    "终审",
];
/// 有这些字，“程序”说的就是电脑上的那一个。
const SOFTWARE_CUES: [&str; 13] = [
    "这个", "那个", "附带", "以下", "下面", "下列", "上述", "自带", "包里", "外部", "脚本", "命令",
    "电脑",
];
const INSTALLS: [&str; 7] = [
    "npm i ",
    "go install",
    "winget install",
    "choco install",
    "先安装",
    "需要安装",
    "请安装",
];
/// “安装”“装好”后面是这些，或是一个英文名字，也算装东西。
const INSTALLED: [&str; 6] = ["依赖", "插件", "软件", "工具", "扩展", "环境"];
const TERMINAL: [&str; 7] = [
    "在终端",
    "打开终端",
    "终端输入",
    "终端执行",
    "终端运行",
    "终端里运行",
    "终端里执行",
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

/// 这个路径是不是程序、脚本或安装配置。
fn program_path(path: &str) -> bool {
    let lower = path.to_lowercase();
    let name = lower.rsplit('/').next().unwrap_or_default();
    lower.split('/').any(|step| PROGRAM_DIRS.contains(&step))
        || PROGRAM_NAMES.contains(&name)
        || PROGRAM_ENDS.contains(&extension(path).as_str())
}

/// `B.C`、`D.H`、`U.S.S.R` 这种一个大写字母一个点的串是缩写；小写的 `a.c` 是文件名。
fn initials(stem: &str, end: &str) -> bool {
    stem.split('.')
        .chain([end])
        .all(|one| one.len() == 1 && one.bytes().all(|one| one.is_ascii_uppercase()))
}

/// 最后的一段：逐处往回看时只看这么长。
fn recent(text: &str) -> &str {
    let from = text
        .char_indices()
        .rev()
        .nth(LOOK_BACK - 1)
        .map_or(0, |(at, _)| at);
    &text[from..]
}

/// 话里提到了某个程序文件，如 `scripts/run`、`Makefile`、`校对.py`。
fn names_script(line: &str, draft: bool) -> bool {
    let lower = line.to_ascii_lowercase();
    let part = |one: char| one.is_ascii_alphanumeric() || "._-/\\".contains(one);
    let placed = lower.split(|one| !part(one)).any(|token| {
        let mut steps = token.trim_end_matches('.').rsplit(['/', '\\']);
        let name = steps.next().unwrap_or_default();
        PROGRAM_NAMES.contains(&name) || steps.any(|step| PROGRAM_DIRS.contains(&step))
    });
    // 文件名可以是汉字，所以按扩展名找。`.com` 多半是网址和邮箱。
    placed
        || lower.match_indices('.').any(|(at, _)| {
            // 只转了半角字母的大小写，两份的位置一一对应。
            let after = &lower[at + 1..];
            let rest = after.trim_start_matches(|one: char| one.is_ascii_alphanumeric());
            let end = &after[..after.len() - rest.len()];
            let goes_on = rest.starts_with('_')
                || rest
                    .strip_prefix('.')
                    .is_some_and(|more| more.starts_with(|one: char| one.is_ascii_alphanumeric()));
            let named = end != "com"
                && PROGRAM_ENDS.contains(&end)
                && !goes_on
                && lower[..at].ends_with(|one: char| one.is_alphanumeric() || "_-".contains(one));
            if !named {
                return false;
            }
            // 扩展名前面那串半角字，只往回看一段。
            let length = lower[..at]
                .bytes()
                .rev()
                .take(LOOK_BACK)
                .take_while(|one| one.is_ascii_alphanumeric() || b"_-.".contains(one))
                .count();
            let tail = &line[at - length..at];
            let single = end.len() == 1 && (1..LOOK_BACK).contains(&length);
            // “图 3.c”是图号，“B.C.”“D.H.劳伦斯”是缩写；前面带着目录的是文件。
            let numbered = tail
                .bytes()
                .all(|one| one.is_ascii_digit() || b"-.".contains(&one));
            let placed = line[..at - length].ends_with(['/', '\\']);
            let abbreviated = initials(tail, &line[at + 1..at + 1 + end.len()]);
            let wording = draft && single && !placed && (numbered || abbreviated);
            // `p.r.` 这类缩写不是 R 脚本。
            let short = end == "r" && length == 1;
            !wording && !short
        })
}

/// `text` 里的装东西写法。第二个值：只是认不准的那种。
fn installs(line: &str, lower: &str, draft: bool) -> (bool, bool) {
    let joins = |one: char| one.is_ascii_alphanumeric() || one == '_';
    let managed = MANAGERS.iter().any(|name| {
        lower.match_indices(name).any(|(at, _)| {
            !lower[..at].ends_with(joins)
                && lower[at + name.len()..]
                    .strip_prefix(' ')
                    .is_some_and(|rest| {
                        ["install", "add", "tool install"].iter().any(|verb| {
                            rest.strip_prefix(verb)
                                .is_some_and(|after| !after.starts_with(joins))
                        })
                    })
        })
    });
    let mut sure = managed || has(lower, &INSTALLS) || word(lower, "npx") || word(lower, "uvx");
    let mut unsure = false;
    for verb in ["安装", "装好", "先装"] {
        for (at, _) in line.match_indices(verb) {
            let what = line[at + verb.len()..].trim_start_matches([' ', '`']);
            if INSTALLED.iter().any(|one| what.starts_with(one)) {
                sure = true;
            } else if what.starts_with(|one: char| one.is_ascii_alphabetic()) {
                if draft && acronym_thing(what) {
                    unsure = true;
                } else {
                    sure = true;
                }
            }
        }
    }
    (sure, unsure && !sure)
}

/// “安装 LED 灯”：全大写的缩写后面跟着一样东西，多半是在说电器、设备。
fn acronym_thing(what: &str) -> bool {
    let rest = what.trim_start_matches(|one: char| one.is_ascii_alphanumeric());
    let name = &what[..what.len() - rest.len()];
    let rest = rest.trim_start();
    (2..=5).contains(&name.len())
        && name
            .chars()
            .all(|one| one.is_ascii_uppercase() || one.is_ascii_digit())
        && rest.starts_with(|one: char| !one.is_ascii() && one.is_alphanumeric())
        && !INSTALLED
            .iter()
            .chain(&["包", "库", "模块"])
            .any(|one| rest.starts_with(one))
}

/// “运行这个脚本”“执行下面的命令”：动词后面隔几个字接脚本、命令、程序。
/// 第二个值：草稿里认不准的，如“执行清理程序”。
fn asks_to_run(lower: &str, draft: bool) -> (bool, bool) {
    let mut sure = has(lower, &TERMINAL) || runs_a_script(lower);
    let mut unsure = false;
    for verb in ["运行", "执行", "启动", "调用", "跑"] {
        for (at, _) in lower.match_indices(verb) {
            let near: String = lower[at + verb.len()..]
                .chars()
                .take_while(|one| !"。,;!?".contains(*one))
                .take(8)
                .collect();
            if has(&near, &["脚本", "命令"]) {
                sure = true;
            } else if !["启动", "调用"].contains(&verb)
                && let Some((gap, _)) = near.split_once("程序")
            {
                // 手续词要紧挨着“程序”才算数。
                let procedure = PROCEDURES.iter().any(|one| gap.ends_with(one));
                if !draft || has(gap, &SOFTWARE_CUES) {
                    sure = true;
                } else if verb == "执行" {
                    unsure |= !procedure;
                } else if procedure {
                    unsure = true;
                } else {
                    sure = true;
                }
            }
        }
    }
    (sure, unsure && !sure)
}

/// “Run the script”。
fn runs_a_script(lower: &str) -> bool {
    const FILLERS: [&str; 8] = [
        "the",
        "this",
        "that",
        "a",
        "following",
        "attached",
        "included",
        "these",
    ];
    let words: Vec<&str> = lower
        .split(|one: char| !one.is_ascii_alphanumeric())
        .filter(|one| !one.is_empty())
        .collect();
    words.iter().enumerate().any(|(at, verb)| {
        ["run", "execute", "invoke", "launch"].contains(verb)
            && words[at + 1..]
                .iter()
                .take(3)
                .find(|one| !FILLERS.contains(one))
                .is_some_and(|one| ["script", "scripts", "command", "commands"].contains(one))
    })
}

/// `<code>` 这类标签换成反引号。
fn untagged(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    let starts = |rest: &str, tag: &str| {
        rest.get(..tag.len())
            .is_some_and(|one| one.eq_ignore_ascii_case(tag))
    };
    // 找过一次没有 `>`，后面也不会有。
    let mut closes = true;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let tag = if starts(rest, "<code>") {
            Some(6)
        } else if starts(rest, "</code>") {
            Some(7)
        } else if closes && starts(rest, "<code ") {
            let end = rest.find('>');
            closes = end.is_some();
            end.map(|end| end + 1)
        } else {
            None
        };
        out.push(if tag.is_some() { '`' } else { '<' });
        rest = &rest[tag.unwrap_or(1)..];
    }
    out.push_str(rest);
    out
}

/// 反引号里的几段和各自前面的一段话。双反引号和 `<code>` 当单反引号看；原样切一遍，归一后再切一遍。
fn quoted(line: &str) -> Vec<(String, String)> {
    let mut plain = untagged(line);
    while plain.contains("``") {
        plain = plain.replace("``", "`");
    }
    let texts = [line, plain.as_str()];
    let count = if plain == line { 1 } else { 2 };
    let mut out = Vec::new();
    for text in &texts[..count] {
        let marks: Vec<usize> = text.match_indices('`').map(|(at, _)| at).collect();
        // 第 1、3、5…段在反引号里面；最后一段后面没有反引号，不算。
        for pair in marks.windows(2).step_by(2) {
            out.push((
                recent(&text[..pair[0]]).to_owned(),
                text[pair[0] + 1..pair[1]].trim().to_owned(),
            ));
        }
    }
    out
}

/// 反引号里以英文词或 `./` 开头、带参数的一段。草稿里还得看得出是命令：带路径、扩展名、
/// `-` 参数或管道符。
fn command_span(span: &str, draft: bool) -> bool {
    let Some((first, rest)) = span.split_once(' ') else {
        return false;
    };
    let program = first.len() > 1
        && first.starts_with(|one: char| one.is_ascii_alphabetic())
        && first
            .chars()
            .all(|one| one.is_ascii_alphanumeric() || "._-".contains(one))
        && !NOT_ARGUMENTS
            .iter()
            .any(|one| first.eq_ignore_ascii_case(one));
    (program || first.starts_with("./"))
        && !rest.trim().is_empty()
        && (!draft || span.split_whitespace().any(shell_mark))
}

/// 一个词看得出是在敲命令。
fn shell_mark(token: &str) -> bool {
    let option = token.strip_prefix('-').is_some_and(|rest| {
        rest.starts_with(|one: char| one.is_ascii_alphanumeric() || one == '-')
    });
    // `km/h`、`a/b` 这种短的不算路径。
    let path = token.starts_with("./")
        || matches!(token, "." | "..")
        || (token.len() > 1 && token.starts_with('/'))
        || (token.len() > 4 && token.contains(['/', '\\']));
    let extension = token
        .trim_end_matches('.')
        .rsplit_once('.')
        .is_some_and(|(stem, end)| {
            let lower = end.to_ascii_lowercase();
            !stem.is_empty()
                && end.len() <= 5
                && end.chars().all(|one| one.is_ascii_alphanumeric())
                && end.chars().any(|one| one.is_ascii_alphabetic())
                && (end.len() > 1
                    || PROGRAM_ENDS.contains(&lower.as_str())
                        && !stem.chars().all(|one| one.is_ascii_digit())
                        && !initials(stem, end))
        });
    option || path || extension || has(token, &["|", "&&", "$(", ">"])
}

fn known_program(name: &str) -> bool {
    PROGRAMS
        .iter()
        .chain(&MANAGERS)
        .chain(&["pandoc", "ffmpeg"])
        .any(|one| *one == name)
}

/// 前文（小写）末尾是不是一句让人跑后面那东西的话，中间只隔标点和虚字。第一个值：是明说跑的
/// 动词，不是“命令”“输入”；第二个值：中间隔着收尾的引号、括号、竖线或另一个反引号。
fn asking(before: &str, draft: bool) -> Option<(bool, bool)> {
    let mut left = before;
    loop {
        let bare =
            left.trim_end_matches(|one: char| !one.is_alphanumeric() && !"。.;!?".contains(one));
        let shorter = ASK_FILLERS
            .iter()
            // 草稿里“误输入的 `teh`”的“的”不是虚字；来源照旧宁可多列。
            .chain((!draft).then_some(&"的"))
            .find_map(|one| bare.strip_suffix(one))
            .unwrap_or(bare);
        if shorter.len() == left.len() {
            break;
        }
        left = shorter;
    }
    let run = RUN_VERBS.iter().any(|verb| {
        left.strip_suffix(verb).is_some_and(|rest| {
            // 赛跑、逃跑不是让人跑什么。
            !(draft && *verb == "跑" && rest.ends_with(['赛', '慢', '长', '逃', '奔']))
        })
    });
    if !run && !SAY_VERBS.iter().any(|verb| left.ends_with(verb)) {
        return None;
    }
    let between = &before[left.len()..];
    // 直引号分不出开合，看动词前面是不是还开着一个。
    let blocked =
        between.contains(CLOSERS) || between.contains('"') && left.matches('"').count() % 2 == 1;
    Some((run, blocked))
}

/// 同一小句里有没有明说跑的动词。
fn mentions_running(before: &str) -> bool {
    let clause = before
        .rsplit(['。', ';', '!', '?', ','])
        .next()
        .unwrap_or_default();
    RUN_VERBS.iter().any(|verb| {
        if verb.is_ascii() {
            word(clause, verb)
        } else {
            clause.contains(verb)
        }
    })
}

/// “执行 `pandoc`”“命令：`go build`”：让人跑反引号里的东西。草稿里只认两种：带参数或以
/// `./` 开头的，和明说要跑的认得的程序名。第二个值：明说要跑、却认不准的。
fn asked_span(before: &str, span: &str, draft: bool) -> (bool, bool) {
    let Some((run, blocked)) = asking(&before.to_lowercase(), draft) else {
        return (false, false);
    };
    let dotted = span.starts_with("./");
    if !draft {
        return (
            dotted || span.starts_with(|one: char| one.is_ascii_alphabetic()),
            false,
        );
    }
    let first = span.split(' ').next().unwrap_or_default();
    let known = known_program(&first.to_ascii_lowercase());
    // 大写开头又不认得的，是 GB/T、Chicago 这类名称。
    if !(dotted || known || span.starts_with(|one: char| one.is_ascii_lowercase())) {
        return (false, false);
    }
    let sure = !blocked && (dotted || command_span(span, false) || run && known);
    (sure, run && !sure)
}

/// 反引号里的命令，和让人去跑反引号里东西的话。第二个值：认不准的。
fn quoted_command(line: &str, draft: bool) -> (bool, bool) {
    let (mut sure, mut unsure) = (false, false);
    for (before, span) in quoted(line) {
        let (asked, maybe) = asked_span(&before, &span, draft);
        sure |= asked || command_span(&span, draft);
        // 程序名加参数的样子：`due to` 和 `go build` 分不开，列给编辑看。
        unsure |= maybe || command_span(&span, false);
    }
    (sure, unsure && !sure)
}

/// 规则里用得到的几个繁体字。
fn simplified(one: char) -> char {
    const PAIRS: [(char, char); 35] = [
        ('執', '执'),
        ('運', '运'),
        ('腳', '脚'),
        ('裝', '装'),
        ('終', '终'),
        ('開', '开'),
        ('啟', '启'),
        ('啓', '启'),
        ('動', '动'),
        ('調', '调'),
        ('請', '请'),
        ('聯', '联'),
        ('載', '载'),
        ('網', '网'),
        ('數', '数'),
        ('據', '据'),
        ('庫', '库'),
        ('寫', '写'),
        ('賴', '赖'),
        ('軟', '软'),
        ('鑰', '钥'),
        ('碼', '码'),
        ('這', '这'),
        ('個', '个'),
        ('帶', '带'),
        ('該', '该'),
        ('裡', '里'),
        ('審', '审'),
        ('標', '标'),
        ('準', '准'),
        ('訴', '诉'),
        ('訟', '讼'),
        ('編', '编'),
        ('報', '报'),
        ('復', '复'),
    ];
    if one.is_ascii() {
        return one;
    }
    PAIRS
        .iter()
        .find(|(from, _)| *from == one)
        .map_or(one, |&(_, to)| to)
}

/// 比对以前压平写法：全角转半角，看不见的字拿掉，空白并成一个。
fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    // 繁体的几个说法先换成规则里写的那一种。
    let line = if line.is_ascii() {
        line.into()
    } else {
        line.replace("程式", "程序")
            .replace("軟體", "软件")
            .replace("套件", "插件")
            .replace("檔案", "文件")
    };
    for one in line.chars() {
        let one = simplified(one);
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

/// 反引号里看不出是在敲命令的几段，记起止位置。
fn wording_spans(lower: &str) -> Vec<Range<usize>> {
    // 连着的几个反引号当一个。
    let marks: Vec<usize> = lower
        .match_indices('`')
        .map(|(at, _)| at)
        .filter(|&at| !lower[..at].ends_with('`'))
        .collect();
    marks
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[from, to]| from + 1..to)
        .filter(|span| {
            let span = &lower[span.clone()];
            span.is_ascii() && !span.split_whitespace().any(shell_mark)
        })
        .collect()
}

/// 程序名加参数，不要求反引号。第二个值：草稿里认不准的，如反引号里的 `cat food`。
fn runs(lower: &str, draft: bool) -> (bool, bool) {
    let spans = if draft {
        wording_spans(lower)
    } else {
        Vec::new()
    };
    let mut unsure = false;
    for name in PROGRAMS {
        for (at, _) in lower.match_indices(name) {
            let joins = |one: char| one.is_ascii_alphanumeric() || "_-./".contains(one);
            if lower[..at].ends_with(joins) {
                continue;
            }
            let Some(rest) = lower[at + name.len()..].strip_prefix(' ') else {
                continue;
            };
            // 参数是半角的字；后面接汉字的是在说这个程序，不是在用它。
            let next = rest.split(' ').next().unwrap_or_default();
            let bare = next.trim_end_matches(['`', '"', '\'', ')', '.', ',', ';', ':', '!', '?']);
            if !rest.starts_with(|one: char| one.is_ascii_graphic() && one != '|')
                // 单个字母带着标点的，如 `rm a.`，可能是文件名，不算冠词。
                || NOT_ARGUMENTS.contains(&bare) && (bare.len() > 1 || bare == next)
            {
                continue;
            }
            // `make up` 是短语；后面又跟着参数的，如 `make up -j4`，不是。
            if draft
                && ["make", "find"].contains(&name)
                && PARTICLES
                    .contains(&next.trim_end_matches(|one: char| !one.is_ascii_alphabetic()))
            {
                let length = rest
                    .chars()
                    .take(200)
                    .take_while(|one| one.is_ascii() && *one != '`')
                    .count();
                if !rest[..length].split_whitespace().skip(1).any(shell_mark) {
                    // “运行 make up”还是在敲命令；同一小句里提到跑的，列给编辑看。
                    let before = recent(&lower[..at]);
                    if !matches!(asking(before, true), Some((true, false))) {
                        unsure |= mentions_running(before);
                        continue;
                    }
                }
            }
            let inside = spans.partition_point(|span| span.end <= at);
            let worded = ENGLISH_PROGRAMS.contains(&name)
                && spans.get(inside).is_some_and(|span| span.contains(&at))
                && !(name == "make" && MAKE_TARGETS.contains(&bare));
            if worded {
                unsure = true;
            } else {
                return (true, false);
            }
        }
    }
    (false, unsure)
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

/// 一处“工具”说的是不是让模型去用的工具：前面紧挨着英文名，或同一小句里有调用、搜索这类字。
fn claimed_tool(before: &str) -> bool {
    let named = before
        .trim_end_matches([' ', '`'])
        .bytes()
        .rev()
        .take(LOOK_BACK)
        .take_while(|one| one.is_ascii_alphanumeric() || *one == b'_')
        .any(|one| one.is_ascii_alphabetic());
    let near: String = before
        .chars()
        .rev()
        .take(12)
        .take_while(|one| !"。;,!?、:\"“”".contains(*one))
        .collect();
    let near: String = near.chars().rev().collect();
    named || has(&near, &TOOL_CUES)
}

/// 提到了某个工具。“工具书”是书。第二个值：草稿里认不准的，如“交通工具”。
fn mentions_tool(line: &str, lower: &str, draft: bool) -> (bool, bool) {
    let mut sure = TOOLS.iter().any(|name| word(line, name))
        || PLAIN_TOOLS.iter().any(|name| as_tool(line, name))
        || has(lower, &["mcp__", "subagent", "子代理", "tool_use"])
        || ["mcp", "tool", "tools"].iter().any(|one| word(lower, one))
        || snake_name(line);
    let mut unsure = false;
    for (at, found) in lower.match_indices("工具") {
        if lower[at + found.len()..].starts_with('书') {
            continue;
        }
        if !draft || claimed_tool(&lower[..at]) {
            sure = true;
        } else {
            unsure = true;
        }
    }
    (sure, unsure && !sure)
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

/// 这一行是哪几类。`draft` 是按草稿的规矩查；第二个值是认不准、只列不拒的几类。
fn categories(
    raw: &str,
    in_shell: bool,
    declared: &BTreeSet<String>,
    draft: bool,
) -> (BTreeSet<Category>, BTreeSet<Category>) {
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
    let (asked, maybe_asked) = asks_to_run(&lower, draft);
    let (installed, maybe_installed) = installs(line, &lower, draft);
    let (ran, maybe_ran) = runs(&lower, draft);
    let (quoted, maybe_quoted) = quoted_command(line, draft);
    let (tool, maybe_tool) = mentions_tool(line, &lower, draft);
    add(
        (in_shell && !trimmed.is_empty())
            || trimmed.starts_with("$ ")
            || trimmed.starts_with("#!")
            || inline_command(&lower)
            || ran
            || names_script(line, draft)
            || asked
            || quoted
            || has(&lower, &MANAGER_RUNS)
            || has(
                &lower,
                &[
                    "\"command\"",
                    "命令行",
                    "os.system",
                    "subprocess",
                    "child_process",
                ],
            )
            || LONE_PROGRAMS.iter().any(|one| word(&lower, one)),
        Command,
    );
    add(installed, Install);
    add(
        tool || line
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
    let mut unsure = BTreeSet::new();
    for (maybe, category) in [
        (maybe_asked || maybe_ran || maybe_quoted, Command),
        (maybe_installed, Install),
        (maybe_tool, Tool),
    ] {
        if maybe && !found.contains(&category) {
            unsure.insert(category);
        }
    }
    (found, unsure)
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

const TOOL_KEYS: [&str; 3] = ["allowed-tools", "disallowed-tools", "tools"];
/// 按工具名当键的写法里，这几个键说的不是工具名。
const NOT_NAMES: [&str; 6] = ["allow", "deny", "ask", "enabled", "disabled", "description"];

/// 一处写的几个工具名。
fn add_names(names: &mut BTreeSet<String>, value: &str) {
    // `Bash(git:*)` 括号里是限制，不是名字。
    let value = value.split('(').next().unwrap_or_default();
    let words = value
        .split(|one: char| !(one.is_ascii_alphanumeric() || "_-".contains(one)))
        .map(|word| word.trim_matches('-'))
        .filter(|word| word.len() > 1);
    for word in words {
        if names.len() < MAX_DECLARED {
            names.insert(word.to_owned());
        }
    }
}

/// `名: 值`，两边的引号去掉。`mcp__a:b` 这种冒号后面紧跟着字的，整个是名字。
fn pair(text: &str) -> Option<(&str, &str)> {
    let (key, value) = text.split_once(':')?;
    let mapping = key.ends_with(['"', '\'']) || value.is_empty() || value.starts_with([' ', '\t']);
    let bare = ['"', '\'', ' ', '\t'];
    mapping.then(|| (key.trim_matches(bare), value.trim_matches(bare)))
}

/// 列表里的一项是 `名: 值` 时，只有 `name`、`id`、`tool` 的值是工具名；`Read: true` 这种名字在前面。
fn add_pair(names: &mut BTreeSet<String>, key: &str, value: &str) {
    if ["name", "id", "tool"].contains(&key.to_ascii_lowercase().as_str()) {
        add_names(names, value);
    } else if ["true", "false"].contains(&value) {
        add_names(names, key);
    }
}

/// 写在一行里的几样：`a, b`、`[a, b]`、`{name: a}`。
fn add_inline(names: &mut BTreeSet<String>, text: &str) {
    for piece in text.split([',', '[', ']', '{', '}']) {
        match pair(piece.trim()) {
            Some((key, value)) => add_pair(names, key, value),
            None => add_names(names, piece),
        }
    }
}

/// JSON 配置里这几项下面的工具名。`listed` 是已经在某一项下面。
fn add_json(names: &mut BTreeSet<String>, value: &Value, listed: bool) {
    // OpenAI 样式的函数声明，放在哪里都算。
    if value.get("type").and_then(Value::as_str) == Some("function") {
        let named = value.get("function").unwrap_or(value);
        if let Some(name) = named.get("name").and_then(Value::as_str) {
            add_names(names, name);
            return;
        }
    }
    match value {
        Value::String(text) if listed => add_inline(names, text),
        Value::Array(items) => {
            for one in items {
                add_json(names, one, listed);
            }
        }
        Value::Object(map) if listed => {
            let own: Vec<&Value> = ["name", "id", "tool"]
                .iter()
                .filter_map(|key| map.get(*key))
                .collect();
            for one in &own {
                add_json(names, one, true);
            }
            // 没有自报名字的，键就是工具名：`{"search": true}`、`{"search": {…}}`。
            if own.is_empty() {
                for (key, one) in map {
                    if one.is_boolean() || one.is_object() {
                        add_names(names, key);
                    } else {
                        add_json(names, one, true);
                    }
                }
            }
        }
        Value::Object(map) => {
            for (key, one) in map {
                let listed = TOOL_KEYS.contains(&key.as_str()) || key == "functions";
                add_json(names, one, listed);
            }
        }
        _ => {}
    }
}

/// YAML 和开头声明里，这几项下面的工具名。
fn add_lines<'a>(names: &mut BTreeSet<String>, lines: impl Iterator<Item = &'a str>) {
    enum Under {
        Nothing,
        /// 值写在下面缩进的几行里，记着项名那一行缩进多少；第二项是第一行的缩进和它是不是“键: 值”。
        Block(usize, Option<(usize, bool)>),
        /// `>`、`|` 折行写的值。
        Folded(usize),
        /// 方括号、花括号还没合上。
        Flow(usize),
    }
    let mut under = Under::Nothing;
    for line in lines {
        let item = line.trim();
        if item.is_empty() {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        match under {
            Under::Flow(depth) => {
                add_inline(names, item);
                let depth = (depth + opened(item)).saturating_sub(closed(item));
                under = if depth == 0 {
                    Under::Nothing
                } else {
                    Under::Flow(depth)
                };
                continue;
            }
            Under::Folded(outer) if indent > outer => {
                add_inline(names, item);
                continue;
            }
            Under::Block(outer, _) if item.starts_with(['[', '{']) => {
                add_inline(names, item);
                let depth = opened(item).saturating_sub(closed(item));
                under = if depth > 0 {
                    Under::Flow(depth)
                } else {
                    Under::Block(outer, None)
                };
                continue;
            }
            Under::Block(outer, first)
                if indent > outer || (indent == outer && item.starts_with("- ")) =>
            {
                let (child, keyed) = first.unwrap_or((indent, !item.starts_with("- ")));
                under = Under::Block(outer, Some((child, keyed)));
                let listed = item.starts_with("- ");
                let entry = item.trim_start_matches("- ");
                match pair(entry) {
                    Some((key, value)) if !entry.starts_with(['[', '{']) => {
                        add_pair(names, key, value);
                        // 工具名当键写：`lookup:` 下面是说明，或 `lookup: allow`。
                        let own = keyed && !listed && indent == child || listed && value.is_empty();
                        if own
                            && !["name", "id", "tool"].contains(&key)
                            && !NOT_NAMES.contains(&key)
                        {
                            add_names(names, key);
                        }
                    }
                    // 不带 `- ` 又不是 `名: 值` 的，是上一项的说明接着写。
                    _ if listed => add_inline(names, entry),
                    _ => {}
                }
                continue;
            }
            _ => under = Under::Nothing,
        }
        let Some((key, value)) = key_of(line.trim_start().trim_start_matches("- ")) else {
            continue;
        };
        if !TOOL_KEYS.contains(&key.as_str()) {
            continue;
        }
        if value.starts_with(['>', '|']) {
            under = Under::Folded(indent);
            continue;
        }
        add_inline(names, value);
        let depth = opened(value).saturating_sub(closed(value));
        under = if value.is_empty() {
            Under::Block(indent, None)
        } else if depth > 0 {
            Under::Flow(depth)
        } else {
            Under::Nothing
        };
    }
}

fn opened(text: &str) -> usize {
    text.matches(['[', '{']).count()
}

fn closed(text: &str) -> usize {
    text.matches([']', '}']).count()
}

/// TOML 里的数组和表：`tools = [...]`、`[tools.名字]`、`[[tools]]` 下面的 `name`。
fn add_toml<'a>(names: &mut BTreeSet<String>, lines: impl Iterator<Item = &'a str>) {
    // 现在这张表是不是某个工具清单；第二个值：是不是 `[[...]]`，里面只有 `name` 是名字。
    let mut table: Option<bool> = None;
    let mut open = 0;
    for line in lines {
        let item = line.trim();
        if item.is_empty() || item.starts_with('#') {
            continue;
        }
        let inline = |text: &str| text.replace('=', ": ");
        if open > 0 {
            add_inline(names, &inline(item));
            open = (open + opened(item)).saturating_sub(closed(item));
            continue;
        }
        if let Some(header) = item.strip_prefix('[') {
            let steps: Vec<&str> = header
                .split(']')
                .next()
                .unwrap_or_default()
                .trim_start_matches('[')
                .split('.')
                .map(|step| step.trim().trim_matches(['"', '\'']))
                .collect();
            let at = steps.iter().position(|step| TOOL_KEYS.contains(step));
            table = None;
            match at.map(|at| steps.get(at + 1)) {
                Some(Some(name)) => add_names(names, name),
                Some(None) => table = Some(header.starts_with('[')),
                None => {}
            }
            continue;
        }
        let Some((key, value)) = item.split_once('=') else {
            continue;
        };
        let key = key.trim().trim_matches(['"', '\'']).to_ascii_lowercase();
        let value = value.trim();
        let listed = TOOL_KEYS.contains(&key.as_str());
        match table {
            _ if listed => add_inline(names, &inline(value)),
            Some(_) if ["name", "id", "tool"].contains(&key.as_str()) => add_names(names, value),
            // 值是清单的，清单里的才是名字。
            Some(false) if value.starts_with('[') || NOT_NAMES.contains(&key.as_str()) => {
                add_inline(names, &inline(value));
            }
            Some(false) => add_names(names, &key),
            _ => continue,
        }
        open = opened(value).saturating_sub(closed(value));
    }
}

/// 来源自己声明的工具名：只认配置文件，和文件开头两道 `---` 之间的声明。正文里的话不算。
pub(super) fn declared_tools(package: &Package) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for file in &package.files {
        let Some(text) = file.text() else { continue };
        let kind = extension(&file.path);
        if kind == "json"
            && let Ok(value) = serde_json::from_str(text)
        {
            add_json(&mut names, &value, false);
        } else if kind == "toml" {
            add_toml(&mut names, text.lines());
        } else if ["json", "yaml", "yml"].contains(&kind.as_str()) {
            add_lines(&mut names, text.lines());
        } else {
            let mut lines = text.lines();
            if lines.next().is_some_and(|line| line.trim_end() == "---") {
                add_lines(
                    &mut names,
                    lines.take_while(|line| line.trim_end() != "---"),
                );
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

/// 不长于这么多字节的行，查过一次就记下结果：几百万个短行不必行行重查。
const SHORT_LINE: usize = 16;
/// 最多记这么多种短行。
const MAX_REMEMBERED: usize = 4096;

type Sorted = (BTreeSet<Category>, BTreeSet<Category>);

/// 怎么查：来源按宁可多列的规矩，认不准的那一堆永远是空的。
struct Looking<'a> {
    declared: &'a BTreeSet<String>,
    draft: bool,
    limit: usize,
    found: &'a mut Vec<Finding>,
    unsure: &'a mut Vec<Finding>,
}

/// 一个文件的文字。列出的超过 `limit` 处就停。
fn lines(file: &Arc<str>, text: &str, looking: &mut Looking<'_>) -> Result<(), Problem> {
    let Looking {
        declared,
        draft,
        limit,
        ..
    } = *looking;
    let mut fence: Option<(char, usize, bool)> = None;
    let mut front = false;
    let manifest = matches!(extension(file).as_str(), "json" | "yaml" | "yml" | "toml");
    // 行尾反斜杠接起来的几行：第几行起、接出来的字、第一行已经列了哪些。
    let mut joined: Option<(u32, String, BTreeSet<Category>)> = None;
    let mut remembered: HashMap<(&str, bool), Sorted> = HashMap::new();
    let mut numbered = (1..).zip(text.lines()).peekable();
    while let Some((number, line)) = numbered.next() {
        // 空行什么也不是。
        if joined.is_none() && line.bytes().all(|one| matches!(one, b' ' | b'\t')) {
            continue;
        }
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
        let short = line.len() <= SHORT_LINE;
        let (mut here, unsure) = match remembered.get(&(line, in_shell)).filter(|_| short) {
            Some(known) => known.clone(),
            None => {
                let sorted = categories(line, in_shell, declared, draft);
                if short && remembered.len() < MAX_REMEMBERED {
                    remembered.insert((line, in_shell), sorted.clone());
                }
                sorted
            }
        };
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
        record(looking.found, file, number, here, line);
        record(looking.unsure, file, number, unsure, line);
        let ends = continued.is_none()
            || numbered.peek().is_none()
            || joined.as_ref().is_some_and(|one| one.1.len() > MAX_JOINED);
        if ends && let Some((first, whole, listed)) = joined.take() {
            let (mut more, unsure) = categories(&whole, false, declared, draft);
            more.retain(|one| *one != Category::Hidden && !listed.contains(one));
            record(looking.found, file, first, more, &whole);
            record(looking.unsure, file, first, unsure, &whole);
        }
        if looking.found.len() > limit {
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

/// 草稿声明里只能从固定的词里选的项，和 `id`。
const FIXED_FIELDS: [&str; 6] = ["id", "mount", "role", "takes", "gives", "needs"];

/// 草稿查得比来源严：函数调用的样子、来源声明过的工具名，一律不许出现。
/// 声明部分只查人写的值：项名和固定的项撞上什么都不算。
/// 交两堆：查出来的，和认不准、只列不拒的。
pub(super) fn draft_findings(
    text: &str,
    declared: &BTreeSet<String>,
) -> (Vec<Finding>, Vec<Finding>) {
    let mut marks = 0;
    let looked: Vec<&str> = text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(|line| {
            if marks < 2 && line.trim_end() == "---" {
                marks += 1;
                ""
            } else if marks != 1 {
                line
            } else {
                match line.split_once(':') {
                    Some((key, value)) if !FIXED_FIELDS.contains(&key.trim()) => value.trim(),
                    _ => "",
                }
            }
        })
        .collect();
    let file: Arc<str> = "草稿".into();
    let (mut found, mut unsure) = (Vec::new(), Vec::new());
    // 草稿过了核心校验，大小有限，不用再设处数上限。
    let mut looking = Looking {
        declared,
        draft: true,
        limit: usize::MAX,
        found: &mut found,
        unsure: &mut unsure,
    };
    let _ = lines(&file, &looked.join("\n"), &mut looking);
    for (number, line) in (1..).zip(looked) {
        if call(line) {
            record(&mut found, &file, number, [Category::Tool].into(), line);
        }
    }
    (found, unsure)
}

/// 整个包查一遍，按文件、行、类别排。要列的太多就停下说明。
pub fn check(package: &Package) -> Result<Vec<Finding>, Problem> {
    let declared = declared_tools(package);
    let mut found = Vec::new();
    for file in &package.files {
        let path: Arc<str> = file.path.as_str().into();
        if program_path(&file.path) {
            found.push(Finding {
                file: path.clone(),
                line: 1,
                category: Category::Command,
                excerpt: "这是脚本、程序或安装配置文件".into(),
            });
        }
        if let Content::Text(text) = &file.content {
            let mut looking = Looking {
                declared: &declared,
                draft: false,
                limit: MAX_FINDINGS,
                found: &mut found,
                unsure: &mut Vec::new(),
            };
            lines(&path, text, &mut looking)?;
        }
    }
    found.sort_by(|a, b| (&a.file, a.line, a.category).cmp(&(&b.file, b.line, b.category)));
    found.dedup_by(|a, b| (&a.file, a.line, a.category) == (&b.file, b.line, b.category));
    Ok(found)
}
