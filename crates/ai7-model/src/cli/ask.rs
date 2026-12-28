//! 问客户端一句短话：版本、帮助、登录状态。不带稿件，也不会去找模型。
//!
//! 命令写死在这里。它答的原话可能有账号和半截密钥，只在本模块几处当场认几个字，不往外交。

use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    time::timeout,
};

use super::{EmptyDirectory, OfficialClient, environment, tree::Tree};

/// 刚装好的程序第一次运行要被杀毒软件查一遍，给足时间。【待验】
const LONGEST: Duration = Duration::from_secs(30);
/// 再多就不是一句短话了。
const MOST: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Question {
    Version,
    /// 真正调用时那条命令的帮助。
    Help,
    Login,
}

impl Question {
    /// 出处见各解析文件的开头。
    fn arguments(self, client: OfficialClient) -> &'static [&'static str] {
        use OfficialClient::{Agy, Claude, Codex};
        match (self, client) {
            (Self::Version, _) => &["--version"],
            (Self::Help, Claude | Agy) => &["--help"],
            (Self::Help, Codex) => &["exec", "--help"],
            (Self::Login, Claude) => &["auth", "status"],
            (Self::Login, Codex) => &["login", "status"],
            (Self::Login, Agy) => &["login", "--status"],
        }
    }
}

/// 在什么样的环境里启动客户端。
#[derive(Clone)]
pub struct Surroundings {
    /// 在这里面建空的工作目录，用完删掉。要用完整路径。
    pub work_root: PathBuf,
    /// 本程序自己的环境变量，正式调用传 `std::env::vars_os()`。只会挑白名单里的用。
    pub environment: Vec<(OsString, OsString)>,
}

/// 没问成。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoAnswer {
    /// 没启动起来。
    NotStarted,
    /// 等了很久没有答完。
    TooSlow,
    /// 答了，但读不懂。
    Unreadable,
}

impl NoAnswer {
    pub fn for_editor(self) -> &'static str {
        match self {
            Self::NotStarted => "启动不了它。重新安装一遍再试。",
            Self::TooSlow => "等了半分钟它也没有回答。稍后再试，还是这样就重新安装一遍。",
            Self::Unreadable => "它的回答看不懂。把它升级到最新版再试。",
        }
    }
}

/// 它答的原话。故意不能打印。
pub(super) struct Said {
    pub(super) code: Option<i32>,
    pub(super) output: String,
    /// 有的客户端把正经话也写在报错那一路里。
    pub(super) aside: String,
}

pub(super) async fn ask(
    client: OfficialClient,
    program: &Path,
    question: Question,
    around: &Surroundings,
) -> Result<Said, NoAnswer> {
    if !super::is_program_of(client, program) {
        return Err(NoAnswer::NotStarted);
    }
    let environment = environment::for_client(client, program, &around.environment)
        .ok_or(NoAnswer::NotStarted)?;
    let directory = EmptyDirectory::create(&around.work_root).map_err(|_| NoAnswer::NotStarted)?;
    let mut command = Command::new(program);
    command
        .args(question.arguments(client))
        .env_clear()
        .envs(environment)
        .current_dir(&directory.0)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (mut child, mut tree) = Tree::spawn(&mut command).map_err(|_| NoAnswer::NotStarted)?;
    let (Some(output), Some(aside)) = (child.stdout.take(), child.stderr.take()) else {
        unreachable!("两个管道刚刚才要的");
    };
    let ended = async {
        let status = child.wait().await;
        // 它起的别的进程占着输出不放，就永远读不完。
        tree.kill();
        status.ok().and_then(|status| status.code())
    };
    let answered = async { tokio::join!(read(output), read(aside), ended) };
    let (output, aside, code) = timeout(LONGEST, answered)
        .await
        .map_err(|_| NoAnswer::TooSlow)?;
    Ok(Said {
        code,
        output: output?,
        aside: aside?,
    })
}

async fn read(from: impl AsyncRead + Unpin) -> Result<String, NoAnswer> {
    let mut words = Vec::new();
    let size = from.take(MOST + 1).read_to_end(&mut words).await;
    match size {
        Ok(size) if size as u64 <= MOST => {
            String::from_utf8(words).map_err(|_| NoAnswer::Unreadable)
        }
        _ => Err(NoAnswer::Unreadable),
    }
}
