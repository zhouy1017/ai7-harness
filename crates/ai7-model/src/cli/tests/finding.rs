//! 找客户端。每条测试自己搭一台“电脑”，不看本机真的 `PATH` 和用户目录。

use super::*;
use find::{find_with, fingerprint};

/// 一台空“电脑”。
struct Computer {
    home: PathBuf,
    path: Vec<PathBuf>,
}

impl Computer {
    fn new() -> Self {
        Self {
            home: ai7_tests::new_data_dir(),
            path: Vec::new(),
        }
    }

    fn user(&self, rest: &str) -> PathBuf {
        self.home.join("某人").join(rest)
    }

    fn around(&self) -> Surroundings {
        let path = std::env::join_paths(&self.path).unwrap();
        let mut environment = vec![
            ("PATH".into(), path),
            ("ANTHROPIC_API_KEY".into(), SECRET.into()),
        ];
        for (name, rest) in [
            ("HOME", ""),
            ("USERPROFILE", ""),
            ("APPDATA", "Roaming"),
            ("LOCALAPPDATA", "Local"),
            ("PROGRAMFILES", "Programs"),
        ] {
            environment.push((name.into(), self.user(rest).into()));
        }
        Surroundings {
            work_root: self.home.join("work"),
            environment,
        }
    }

    async fn find(&self, client: OfficialClient) -> Vec<Installed> {
        find_with(client, &self.around(), &[self.home.join("shared")]).await
    }
}

/// 照同目录的吩咐报版本。
fn says_version(directory: &Path, version: &str) {
    let script = directory.join("script/short/--version");
    fs::create_dir_all(&script).unwrap();
    fs::write(script.join("output"), version).unwrap();
    fs::write(script.join("code"), "0").unwrap();
}

fn install(program: &Path, version: &str) {
    fake::put(program);
    says_version(program.parent().unwrap(), version);
}

fn write(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
}

fn list(found: &[Installed]) -> Vec<(&Path, Channel, bool, &str)> {
    found
        .iter()
        .map(|one| {
            let version = one.version.as_ref().unwrap();
            (
                one.program.as_path(),
                one.channel,
                one.is_shell,
                version.text.as_str(),
            )
        })
        .collect()
}

/// npm 在 Windows 上装的样子：外壳在外面，包在旁边的 `node_modules` 里。
#[cfg(windows)]
fn install_by_npm(directory: &Path, version: &str) -> PathBuf {
    let inner = r"node_modules\@anthropic-ai\claude-code\bin\claude.exe";
    install(&directory.join(inner), version);
    let shell = directory.join("claude.cmd");
    // 照 npm 生成的外壳写。
    let text = format!("@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n\"%dp0%\\{inner}\"   %*\r\n");
    fs::write(&shell, text).unwrap();
    shell
}

#[cfg(windows)]
#[tokio::test]
async fn every_install_is_listed_with_how_it_was_installed() {
    let mut computer = Computer::new();
    let official = computer.user(r".local\bin\claude.exe");
    let winget = computer.user(r"Local\Microsoft\WinGet\Links\claude.exe");
    let other = computer.home.join("tools").join("claude.exe");
    install(&official, "2.1.300 (Claude Code)\n");
    install(&winget, "2.1.301 (Claude Code)\n");
    install(&other, "2.1.302 (Claude Code)\n");
    let npm = install_by_npm(&computer.user(r"Roaming\npm"), "2.1.303 (Claude Code)\n");
    // 官方那个从 `PATH` 也找得到，写法还不一样，只算一个。
    computer.path = vec![
        other.parent().unwrap().to_owned(),
        computer.user(r".LOCAL\Bin\"),
    ];
    let found = computer.find(OfficialClient::Claude).await;
    let official_again = computer.user(r".LOCAL\Bin\claude.exe");
    assert_eq!(
        list(&found),
        [
            (other.as_path(), Channel::Unknown, false, "2.1.302"),
            (
                official_again.as_path(),
                Channel::OfficialScript,
                false,
                "2.1.300"
            ),
            (winget.as_path(), Channel::Winget, false, "2.1.301"),
            (npm.as_path(), Channel::Npm, true, "2.1.303"),
        ]
    );
    assert!(found.iter().all(|one| one.fingerprint.is_some()));

    // 另两家各有自己的位置。
    let codex = computer.user(r"Local\Programs\OpenAI\Codex\bin\codex.exe");
    let agy = computer.user(r"Local\agy\bin\agy.exe");
    install(&codex, "codex-cli 0.180.0-alpha.1\n");
    install(&agy, "1.6.1\n");
    for (client, program, version) in [
        (OfficialClient::Codex, codex, "0.180.0-alpha.1"),
        (OfficialClient::Agy, agy, "1.6.1"),
    ] {
        let found = computer.find(client).await;
        assert_eq!(
            list(&found),
            [(program.as_path(), Channel::OfficialScript, false, version)]
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn every_install_is_listed_with_how_it_was_installed() {
    use std::os::unix::fs::symlink;

    let mut computer = Computer::new();
    let official = computer.user(".local/bin/claude");
    let other = computer.home.join("tools/claude");
    install(&official, "2.1.300 (Claude Code)\n");
    install(&other, "2.1.302 (Claude Code)\n");
    // 链接到包里的。有的系统按链接报自己的位置，有的按实物报，两边都放上吩咐。
    let linked = |link: &Path, real: &Path, version: &str| {
        install(real, version);
        says_version(link.parent().unwrap(), version);
        symlink(real, link).unwrap();
    };
    let brew = computer.home.join("shared/claude");
    let cask = computer.home.join("Caskroom/claude-code/2.1.301/claude");
    linked(&brew, &cask, "2.1.301 (Claude Code)\n");
    let npm = computer.home.join("node/bin/claude");
    let package = "node/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe";
    linked(
        &npm,
        &computer.home.join(package),
        "2.1.303 (Claude Code)\n",
    );
    computer.path = [&other, &npm, &official]
        .map(|program| program.parent().unwrap().to_owned())
        .to_vec();
    let found = computer.find(OfficialClient::Claude).await;
    assert_eq!(
        list(&found),
        [
            (other.as_path(), Channel::Unknown, false, "2.1.302"),
            (npm.as_path(), Channel::Npm, false, "2.1.303"),
            (
                official.as_path(),
                Channel::OfficialScript,
                false,
                "2.1.300"
            ),
            (brew.as_path(), Channel::Homebrew, false, "2.1.301"),
        ]
    );
    assert!(found.iter().all(|one| one.fingerprint.is_some()));
}

#[tokio::test]
async fn finding_only_asks_for_the_version() {
    for client in ALL {
        let fake = Fake::new(client, "", 0).versioned("9.8.7");
        let mut around = fake.around();
        around
            .environment
            .push(("OPENAI_API_KEY".into(), SECRET.into()));
        let found = find_with(client, &around, &[]).await;
        assert_eq!(found.len(), 1);
        assert_eq!(fake.seen("asked"), "--version\n");
        let environment = fake.seen("env --version");
        assert!(!environment.contains(SECRET));
        // 测试程序自己一定有这个变量。它跟过去了，就是没有先清空。
        assert!(!environment.contains("AI7_TASK_ID"));
        // 只问了一句，没有真正调用。
        assert!(!fake.home.join("seen/args").exists());
        let left = fs::read_dir(fake.home.join("work")).unwrap().count();
        assert_eq!(left, 0);
    }
}

#[tokio::test]
async fn nothing_installed_finds_nothing() {
    let mut computer = Computer::new();
    // 名字差一点的不算，目录也不算。
    write(&computer.home.join("tools/claude-2.exe"), "x");
    write(&computer.home.join("tools/claude.bat"), "x");
    fs::create_dir(computer.home.join("tools/claude.exe")).unwrap();
    fs::create_dir(computer.home.join("tools/codex")).unwrap();
    computer.path = vec![computer.home.join("tools"), computer.home.join("没有")];
    for client in ALL {
        assert!(computer.find(client).await.is_empty());
        // 正式的那个在 Mac 上还会看几个公用目录，那里可能有真的，不在那儿叫。
        #[cfg(not(target_os = "macos"))]
        assert!(
            super::super::find(client, &computer.around())
                .await
                .is_empty()
        );
    }
}

/// `PATH` 里写着相对目录的，跟着当前目录变，不能信。
#[tokio::test]
async fn a_relative_directory_is_not_searched() {
    let mut computer = Computer::new();
    let name = "claude".to_owned() + std::env::consts::EXE_SUFFIX;
    write(&computer.home.join("tools").join(&name), "x");
    let here = std::env::current_dir().unwrap();
    let shared = here
        .ancestors()
        .find(|above| computer.home.starts_with(above));
    let Some(shared) = shared else {
        return; // 测试目录在另一个盘上，写不成相对的。
    };
    let up = here.components().count() - shared.components().count();
    let relative = PathBuf::from("../".repeat(up))
        .join(computer.home.strip_prefix(shared).unwrap())
        .join("tools");
    assert!(relative.join(&name).is_file());
    computer.path = vec![relative];
    assert!(computer.find(OfficialClient::Claude).await.is_empty());
}

/// 坏掉的也列出来，不替编辑藏着。
#[tokio::test]
async fn a_broken_install_is_still_listed() {
    let mut computer = Computer::new();
    let name = "claude".to_owned() + std::env::consts::EXE_SUFFIX;
    write(&computer.home.join("tools").join(&name), "不是程序");
    let silent = computer.home.join("silent").join(&name);
    fake::put(&silent);
    computer.path = vec![computer.home.join("tools"), computer.home.join("silent")];
    let found = computer.find(OfficialClient::Claude).await;
    let versions: Vec<_> = found.iter().map(|one| one.version.clone()).collect();
    assert_eq!(
        versions,
        [Err(NoAnswer::NotStarted), Err(NoAnswer::Unreadable)]
    );
}

/// 自己写的外壳，看不出背后是哪个程序：照列，没有指纹。
#[cfg(windows)]
#[tokio::test]
async fn an_unknown_wrapper_has_no_fingerprint() {
    let mut computer = Computer::new();
    install(
        &computer.home.join("real/claude.exe"),
        "2.1.300 (Claude Code)\n",
    );
    let shell = computer.home.join("tools/claude.cmd");
    write(&shell, "@\"%~dp0..\\real\\claude.exe\" %*\r\n");
    computer.path = vec![computer.home.join("tools")];
    let found = computer.find(OfficialClient::Claude).await;
    assert_eq!(
        list(&found),
        [(shell.as_path(), Channel::Unknown, true, "2.1.300")]
    );
    assert_eq!(found[0].fingerprint, None);
}

#[test]
fn versions_are_read_from_each_clients_words() {
    let read = |said: &str| {
        let version = Version::read(said)?;
        Some((version.numbers, version.text))
    };
    let is = |numbers, text: &str| Some((numbers, text.to_owned()));
    assert_eq!(read("2.1.211 (Claude Code)\n"), is([2, 1, 211], "2.1.211"));
    assert_eq!(
        read("codex-cli 0.180.0-alpha.1"),
        is([0, 180, 0], "0.180.0-alpha.1")
    );
    assert_eq!(read("agy version v1.6.1"), is([1, 6, 1], "1.6.1"));
    for said in [
        "",
        "claude",
        "2.1",
        "2.1.2.3",
        "2.1.x",
        "2.1.2/某人",
        "2.1.99999999999",
    ] {
        assert_eq!(read(said), None, "{said}");
    }
    let old = Version::read("2.1.99").unwrap();
    let new = Version::read("2.1.285").unwrap();
    assert!(old.numbers < new.numbers, "不能按文字比");
}

async fn print(client: OfficialClient, program: &Path) -> Option<String> {
    let print = fingerprint(client, program).await?;
    Some(print.as_str().to_owned())
}

#[tokio::test]
async fn a_changed_program_has_another_fingerprint() {
    let home = ai7_tests::new_data_dir();
    let program = home.join("claude.exe");
    // 比一截的大小还长，改的是最后一个字。
    let long = "x".repeat(1024 * 1024 + 7);
    write(&program, &long);
    let first = print(OfficialClient::Claude, &program).await.unwrap();
    assert_eq!(first.len(), 64);
    assert_eq!(
        print(OfficialClient::Claude, &program).await,
        Some(first.clone())
    );
    write(&program, &(long + "y"));
    let second = print(OfficialClient::Claude, &program).await.unwrap();
    assert_ne!(first, second);
    fs::remove_file(&program).unwrap();
    assert_eq!(print(OfficialClient::Claude, &program).await, None);
}

/// npm 装的，外壳从来不变，变的是里面。
#[tokio::test]
async fn an_npm_update_has_another_fingerprint() {
    let home = ai7_tests::new_data_dir();
    let scope = home.join("node_modules/@openai");
    let program = if cfg!(windows) {
        let shell = home.join("codex.cmd");
        write(
            &shell,
            "\"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*",
        );
        shell
    } else {
        scope.join("codex/bin/codex.js")
    };
    write(&scope.join("codex/bin/codex.js"), "启动真正的程序");
    write(&scope.join("codex/package.json"), "0.179.0");
    write(&scope.join("codex-win32-x64/vendor/codex.exe"), "真正的");
    write(&scope.join("别的包/a.js"), "x");

    let mut seen = vec![print(OfficialClient::Codex, &program).await.unwrap()];
    // 旁边别的包变了，不关它的事。
    write(&scope.join("别的包/a.js"), "y");
    assert_eq!(
        print(OfficialClient::Codex, &program).await.as_ref(),
        seen.last()
    );
    for (file, text) in [
        ("codex/package.json", "0.180.0"),
        ("codex-win32-x64/vendor/codex.exe", "换过的"),
        ("codex/bin/多出来的.js", ""),
    ] {
        write(&scope.join(file), text);
        let now = print(OfficialClient::Codex, &program).await.unwrap();
        assert!(!seen.contains(&now), "{file}");
        seen.push(now);
    }
}

#[tokio::test]
async fn the_path_is_not_printed() {
    let mut computer = Computer::new();
    let program = computer.user("tools").join("claude.exe");
    install(&program, "2.1.300 (Claude Code)\n");
    computer.path = vec![computer.user("tools")];
    if cfg!(unix) {
        let plain = computer.user("tools").join("claude");
        fs::rename(&program, plain).unwrap();
    }
    let found = computer.find(OfficialClient::Claude).await;
    let shown = format!("{found:?}");
    assert!(shown.contains("2.1.300"));
    assert!(
        !shown.contains("某人") && !shown.contains("tools"),
        "{shown}"
    );
}
