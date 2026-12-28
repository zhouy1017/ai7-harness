//! 在这台电脑上找客户端：在哪儿、怎么装的、什么版本、程序的指纹。
//!
//! 只认写死的名字，只看 `PATH` 和各家固定的安装位置，不满盘去搜。
//!
//! 安装位置的依据（2026-12-28 查）：
//! - `claude`：<https://code.claude.com/docs/en/setup>
//! - `codex`：<https://github.com/openai/codex> 的说明和 <https://chatgpt.com/codex/install.ps1>
//! - `agy`：<https://antigravity.google/docs/getting-started>
//! - npm 的包名：<https://www.npmjs.com/package/@anthropic-ai/claude-code>、
//!   <https://www.npmjs.com/package/@openai/codex>

use std::{
    env,
    ffi::OsString,
    fmt, fs,
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
};

use ai7_store::digest::Digest;

use super::{
    NoAnswer, OfficialClient, Surroundings,
    ask::{Question, ask},
    environment,
};

/// 怎么装上的。升级要走原来的路。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    /// 官方的安装脚本。
    OfficialScript,
    Winget,
    Homebrew,
    Npm,
    /// 认不出来，照样能用。
    Unknown,
}

impl Channel {
    pub fn for_editor(self) -> &'static str {
        match self {
            Self::OfficialScript => "用官方的安装命令装的",
            Self::Winget => "用 Windows 的 winget 装的",
            Self::Homebrew => "用 Homebrew 装的",
            Self::Npm => "用 npm 装的",
            Self::Unknown => "看不出是怎么装的",
        }
    }
}

/// 找到的一个。
#[derive(Clone)]
pub struct Installed {
    pub client: OfficialClient,
    /// 完整路径。里面多半有本机用户名，不进日志，打印时不露。
    pub program: PathBuf,
    pub channel: Channel,
    /// 是不是 `.cmd` 外壳，真正的程序在别处。
    pub is_shell: bool,
    pub version: Result<Version, NoAnswer>,
    /// 读不全的就没有。没有指纹的，证明不了是哪个程序，不给书稿。
    pub fingerprint: Option<Fingerprint>,
}

impl fmt::Debug for Installed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Installed")
            .field("client", &self.client)
            .field("channel", &self.channel)
            .field("is_shell", &self.is_shell)
            .field("version", &self.version)
            .field("fingerprint", &self.fingerprint)
            .finish_non_exhaustive()
    }
}

/// 版本。比新旧只看前三段。
#[derive(Clone, PartialEq, Eq)]
pub struct Version {
    pub numbers: [u32; 3],
    /// 完整的写法，如 `0.180.0-alpha.1`。
    pub text: String,
}

impl fmt::Debug for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}

impl Version {
    /// 从 `2.1.211 (Claude Code)`、`codex-cli 0.180.0` 这样的话里认出来。`agy` 怎么答文档没写。【待验】
    pub(super) fn read(said: &str) -> Option<Self> {
        said.split_whitespace().take(8).find_map(|word| {
            let word = word.strip_prefix('v').unwrap_or(word);
            let plain = |one: char| one.is_ascii_alphanumeric() || ".-+".contains(one);
            if word.len() > 40 || !word.chars().all(plain) {
                return None;
            }
            let main = word.split(['-', '+']).next()?;
            let mut parts = main.split('.').map(str::parse);
            let numbers = [
                parts.next()?.ok()?,
                parts.next()?.ok()?,
                parts.next()?.ok()?,
            ];
            parts.next().is_none().then(|| Self {
                numbers,
                text: word.to_owned(),
            })
        })
    }
}

/// 程序内容的指纹，十六进制。npm 装的连整个包一起算，因为名字对上的那个文件只是外壳。
#[derive(Clone, PartialEq, Eq)]
pub struct Fingerprint(String);

impl Fingerprint {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// 找出这台电脑上这家客户端的每一个安装。找到几个就列几个，不替编辑挑。
///
/// 每找到一个都会启动它问一次版本，不登录，也不发请求。
pub async fn find(client: OfficialClient, around: &Surroundings) -> Vec<Installed> {
    #[cfg(target_os = "macos")]
    let shared = ["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from);
    #[cfg(not(target_os = "macos"))]
    let shared = [];
    find_with(client, around, &shared).await
}

/// `shared` 是不看环境变量就写死的公用位置。测试给自己的目录。
pub(super) async fn find_with(
    client: OfficialClient,
    around: &Surroundings,
    shared: &[PathBuf],
) -> Vec<Installed> {
    let mut found = Vec::new();
    let Some(environment) = environment::normalize(&around.environment) else {
        return found;
    };
    for program in look(client, &environment, shared) {
        found.push(inspect(client, program, around).await);
    }
    found
}

/// 只看文件在不在，不启动。同一个程序从几条路找到的，只算一个。
fn look(
    client: OfficialClient,
    environment: &[(OsString, OsString)],
    shared: &[PathBuf],
) -> Vec<PathBuf> {
    let path = environment::value(environment, "PATH").unwrap_or_default();
    let endings: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd"]
    } else {
        &[""]
    };
    let mut seen = Vec::new();
    let mut found = Vec::new();
    for directory in env::split_paths(path)
        .chain(usual_places(client, environment))
        .chain(shared.iter().cloned())
        // `PATH` 里的相对目录跟着当前目录变，谁都能塞一个进来。
        .filter(|directory| directory.is_absolute())
    {
        for ending in endings {
            let program = directory.join(format!("{}{ending}", client.program_name()));
            if !program.is_file() {
                continue;
            }
            let real = fs::canonicalize(&program).unwrap_or_else(|_| program.clone());
            if !seen.contains(&real) {
                seen.push(real);
                found.push(program);
            }
        }
    }
    found
}

/// 官方安装脚本放程序的地方。
fn official_place(client: OfficialClient, environment: &[(OsString, OsString)]) -> Option<PathBuf> {
    let under = |name: &str, rest: &str| {
        environment::value(environment, name).map(|root| Path::new(root).join(rest))
    };
    if cfg!(windows) {
        match client {
            OfficialClient::Claude => under("USERPROFILE", r".local\bin"),
            OfficialClient::Codex => under("LOCALAPPDATA", r"Programs\OpenAI\Codex\bin"),
            OfficialClient::Agy => under("LOCALAPPDATA", r"agy\bin"),
        }
    } else {
        under("HOME", ".local/bin")
    }
}

fn usual_places(client: OfficialClient, environment: &[(OsString, OsString)]) -> Vec<PathBuf> {
    let mut places: Vec<_> = official_place(client, environment).into_iter().collect();
    if cfg!(windows) {
        for (name, rest) in [
            ("LOCALAPPDATA", r"Microsoft\WinGet\Links"),
            ("PROGRAMFILES", r"WinGet\Links"),
            ("APPDATA", "npm"),
        ] {
            let root = environment::value(environment, name);
            places.extend(root.map(|root| Path::new(root).join(rest)));
        }
    }
    places
}

async fn read_version(
    client: OfficialClient,
    program: &Path,
    around: &Surroundings,
) -> Result<Version, NoAnswer> {
    match ask(client, program, Question::Version, around).await {
        Ok(said) if said.code == Some(0) => Version::read(&said.output).ok_or(NoAnswer::Unreadable),
        Ok(_) => Err(NoAnswer::Unreadable),
        Err(why) => Err(why),
    }
}

impl Installed {
    /// 只接受原来证明过的那一份。先挡住替换，再防止问版本期间程序自行升级。
    pub(super) async fn recheck(&self, around: &Surroundings) -> Result<(), super::NotProven> {
        use super::NotProven;
        let expected = self.version.as_ref().map_err(|_| NotProven::CannotTell)?;
        let print = self.fingerprint.as_ref().ok_or(NotProven::CannotTell)?;
        let unchanged = async || {
            let current = fingerprint(self.client, &self.program)
                .await
                .ok_or(NotProven::CannotTell)?;
            if &current != print {
                return Err(NotProven::OtherProgram);
            }
            Ok(())
        };
        unchanged().await?;
        let version = read_version(self.client, &self.program, around)
            .await
            .map_err(|_| NotProven::CannotTell)?;
        if &version != expected {
            return Err(NotProven::OtherVersion);
        }
        unchanged().await
    }
}

async fn inspect(client: OfficialClient, program: PathBuf, around: &Surroundings) -> Installed {
    let version = read_version(client, &program, around).await;
    let fingerprint = fingerprint(client, &program).await;
    Installed {
        client,
        channel: channel(client, &program, &around.environment),
        is_shell: is_shell(&program),
        version,
        fingerprint,
        program,
    }
}

fn is_shell(program: &Path) -> bool {
    program
        .extension()
        .is_some_and(|end| end.eq_ignore_ascii_case("cmd"))
}

fn channel(
    client: OfficialClient,
    program: &Path,
    environment: &[(OsString, OsString)],
) -> Channel {
    if npm_package(client, program).is_some() {
        return Channel::Npm;
    }
    // 链接要看它指到哪儿。
    let real = fs::canonicalize(program).unwrap_or_else(|_| program.to_owned());
    let goes_through = |wanted: &[&str]| {
        [program, &real].iter().any(|path| {
            path.components().any(|part| {
                wanted
                    .iter()
                    .any(|wanted| part.as_os_str().eq_ignore_ascii_case(wanted))
            })
        })
    };
    if goes_through(&["WinGet"]) {
        Channel::Winget
    } else if goes_through(&["Caskroom", "Cellar"]) {
        Channel::Homebrew
    } else if program.parent().is_some_and(|directory| {
        official_place(client, environment).is_some_and(|official| same(directory, &official))
    }) {
        Channel::OfficialScript
    } else {
        Channel::Unknown
    }
}

fn same(one: &Path, other: &Path) -> bool {
    one == other
        || matches!((fs::canonicalize(one), fs::canonicalize(other)), (Ok(one), Ok(other)) if one == other)
}

/// npm 装的，返回包的目录。
///
/// Windows 上是 `.cmd` 外壳，包在它旁边的 `node_modules` 里；外壳里写的也得是这个包。
/// Mac 上是一个指进包里去的链接。
fn npm_package(client: OfficialClient, program: &Path) -> Option<PathBuf> {
    let (scope, name) = match client {
        OfficialClient::Claude => ("@anthropic-ai", "claude-code"),
        OfficialClient::Codex => ("@openai", "codex"),
        OfficialClient::Agy => return None,
    };
    let inside = Path::new("node_modules").join(scope).join(name);
    if is_shell(program) {
        let shell = fs::read_to_string(program).ok()?.replace('\\', "/");
        let package = program.parent()?.join(&inside);
        let starts = format!("/node_modules/{scope}/{name}/");
        return (shell.contains(&starts) && package.is_dir()).then_some(package);
    }
    let real = fs::canonicalize(program).ok()?;
    real.ancestors()
        .find(|directory| directory.ends_with(&inside))
        .map(Path::to_owned)
}

/// 重新算一遍指纹。读不全就没有：认不得的 `.cmd` 外壳，背后是哪个程序看不出来。
pub(super) async fn fingerprint(client: OfficialClient, program: &Path) -> Option<Fingerprint> {
    let program = program.to_owned();
    // 程序有两三百 MB，不占着别人的线程。
    tokio::task::spawn_blocking(move || {
        let package = npm_package(client, &program);
        if package.is_none() && is_shell(&program) {
            return None;
        }
        read_through(&program, package.as_deref()).ok()
    })
    .await
    .ok()
    .flatten()
}

fn read_through(program: &Path, package: Option<&Path>) -> io::Result<Fingerprint> {
    let mut digest = add_file(Digest::default(), program)?;
    if let Some(package) = package {
        digest = add_directory(digest, package, "")?;
        // 真正的程序常在另一个按系统分的包里，不一定装在里面，也可能并排放着，如 `codex-win32-x64`。
        let name = package.file_name().and_then(|name| name.to_str());
        let (Some(name), Some(scope)) = (name, package.parent()) else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        let start = format!("{name}-");
        for entry in sorted(scope)? {
            let (entry, name) = entry;
            if name.starts_with(&start) && entry.is_dir() {
                digest = add_directory(digest, &entry, &name)?;
            }
        }
    }
    let hash = digest.done();
    Ok(Fingerprint(
        hash.iter().map(|byte| format!("{byte:02x}")).collect(),
    ))
}

fn sorted(directory: &Path) -> io::Result<Vec<(PathBuf, String)>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        let name = path.file_name().and_then(|name| name.to_str());
        let name = name.ok_or(io::ErrorKind::InvalidData)?.to_owned();
        entries.push((path, name));
    }
    entries.sort_by(|one, other| one.1.cmp(&other.1));
    Ok(entries)
}

fn add_directory(mut digest: Digest, directory: &Path, at: &str) -> io::Result<Digest> {
    for (path, name) in sorted(directory)? {
        let at = format!("{at}/{name}");
        let kind = fs::symlink_metadata(&path)?.file_type();
        digest = digest.text(&at);
        digest = if kind.is_symlink() {
            // 只记指到哪儿，不跟着走，免得绕圈。
            digest.text(&fs::read_link(&path)?.to_string_lossy())
        } else if kind.is_dir() {
            add_directory(digest, &path, &at)?
        } else {
            add_file(digest, &path)?
        };
    }
    Ok(digest)
}

fn add_file(mut digest: Digest, path: &Path) -> io::Result<Digest> {
    const CHUNK: u64 = 1024 * 1024;
    let mut file = File::open(path)?;
    let mut chunk = Vec::new();
    loop {
        chunk.clear();
        // 每一截都读满，指纹才不随磁盘快慢变。
        if file.by_ref().take(CHUNK).read_to_end(&mut chunk)? == 0 {
            return Ok(digest);
        }
        digest = digest.hash(&chunk);
    }
}
