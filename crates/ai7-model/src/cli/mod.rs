//! 官方客户端。
//!
//! 只认写死在这里的三家和它们的固定参数，参数里能变的只有模型名。
//! 稿件只从标准输入进去，一次请求一个新进程、一个空的工作目录。
//! 应答格式和参数的出处写在各解析文件的开头。

mod agy;
mod claude;
mod codex;
mod environment;
pub mod updater;

#[cfg(test)]
mod tests;

use std::{
    ffi::OsString,
    fmt, fs, io,
    path::{Path, PathBuf},
    pin::pin,
    process::Stdio,
    sync::atomic::{AtomicU32, Ordering},
};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{ChildStdin, ChildStdout, Command},
};

use crate::send::{
    Arrived, Departure, Lines, Outcome, Refusal, Timeouts, Tokens, UnknownReason, Watch, chars,
};

/// Claude 客户端的标准输入最多收 10 MB，其余两家没有写明，一并按这个数算。
const INPUT_LIMIT: usize = 10_000_000;

/// 认得的客户端。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OfficialClient {
    Claude,
    Codex,
    Agy,
}

impl OfficialClient {
    pub fn program_name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
        }
    }

    fn arguments(self, model: &str) -> Vec<String> {
        let (before, after) = match self {
            Self::Claude => (claude::BEFORE_MODEL, claude::AFTER_MODEL),
            Self::Codex => (codex::BEFORE_MODEL, codex::AFTER_MODEL),
            Self::Agy => (agy::BEFORE_MODEL, agy::AFTER_MODEL),
        };
        let before = before.iter().copied();
        before
            .chain([model])
            .chain(after.iter().copied())
            .map(str::to_owned)
            .collect()
    }

    fn extra_environment(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Claude => claude::ENVIRONMENT,
            Self::Codex | Self::Agy => &[],
        }
    }

    fn input(self, text: &str) -> Vec<u8> {
        match self {
            Self::Claude | Self::Codex => text.as_bytes().to_vec(),
            Self::Agy => format!(
                "{}\n",
                json!({"event": "user", "message": {"content": text}})
            )
            .into_bytes(),
        }
    }

    /// 写的过程中会不会一直有动静。不会的就不能按静默时限掐断，只看总时限。
    fn keeps_talking(self) -> bool {
        self == Self::Claude
    }

    fn reader(self, model: String) -> Box<dyn Read + Send> {
        match self {
            Self::Claude => Box::new(claude::Reader::new(model)),
            Self::Codex => Box::new(codex::Reader::default()),
            Self::Agy => Box::new(agy::Reader::new(model)),
        }
    }
}

pub struct Request {
    pub client: OfficialClient,
    /// 客户端程序的完整路径。
    pub program: PathBuf,
    /// 具体的模型名，不用别名。
    pub model: String,
    /// 说明和稿件文字，整份走标准输入。
    pub text: String,
    /// 在这里面建空的工作目录，用完删掉。要用完整路径。
    pub work_root: PathBuf,
    /// 本程序自己的环境变量，正式调用传 `std::env::vars_os()`。只会挑白名单里的用。
    /// 换登录槽时，把 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME` 换掉再传进来。
    pub environment: Vec<(OsString, OsString)>,
    pub timeouts: Timeouts,
}

/// 还没启动就能看出不行。这时什么都没登记，也没有出站。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotRunnable {
    /// 不是完整路径、文件不在，或者名字不是这家的。
    WrongProgram,
    /// 模型名里有不该有的字符。
    BadModelName,
    /// 内容超过客户端肯收的大小。
    TooLong,
    /// 建不了工作目录。
    NoWorkDirectory,
}

/// 准备好的一次调用。先准备，再登记和取放行条，最后运行。
pub struct Prepared {
    client: OfficialClient,
    program: PathBuf,
    model: String,
    input: Vec<u8>,
    sent_chars: u64,
    directory: EmptyDirectory,
    environment: Vec<(OsString, OsString)>,
    timeouts: Timeouts,
}

impl fmt::Debug for Prepared {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Prepared")
            .field("client", &self.client)
            .field("model", &self.model)
            .field("sent_chars", &self.sent_chars)
            .finish_non_exhaustive()
    }
}

pub fn prepare(request: Request) -> Result<Prepared, NotRunnable> {
    let client = request.client;
    if !is_program_of(client, &request.program) {
        return Err(NotRunnable::WrongProgram);
    }
    if !is_model_name(&request.model) {
        return Err(NotRunnable::BadModelName);
    }
    let input = client.input(&request.text);
    if input.len() > INPUT_LIMIT {
        return Err(NotRunnable::TooLong);
    }
    let directory =
        EmptyDirectory::create(&request.work_root).map_err(|_| NotRunnable::NoWorkDirectory)?;
    let mut environment = environment::keep_allowed(request.environment);
    for (name, value) in client.extra_environment() {
        environment.push((name.into(), value.into()));
    }
    let mut timeouts = request.timeouts;
    if !client.keeps_talking() {
        timeouts.silence = timeouts.total;
    }
    Ok(Prepared {
        client,
        program: request.program,
        model: request.model,
        input,
        sent_chars: chars(&request.text),
        directory,
        environment,
        timeouts,
    })
}

fn is_program_of(client: OfficialClient, program: &Path) -> bool {
    let name = program.file_name().and_then(|name| name.to_str());
    let expected = client.program_name();
    let named = name.is_some_and(|name| {
        let name = name.to_ascii_lowercase();
        name == expected
            || cfg!(windows)
                && [".exe", ".cmd"]
                    .iter()
                    .any(|end| name.strip_suffix(end) == Some(expected))
    });
    named && program.is_absolute() && program.is_file()
}

/// 模型名要进命令行，只许这些字符，而且不能像一个参数。
fn is_model_name(model: &str) -> bool {
    model.len() <= 100
        && model.starts_with(|first: char| first.is_ascii_alphanumeric())
        && model
            .chars()
            .all(|one| one.is_ascii_alphanumeric() || "-_.:/[]".contains(one))
}

impl Prepared {
    /// 启动客户端，等它退出。中途丢掉这个 future 会杀掉客户端，盘上停在“可能已出站”。
    pub async fn run<L>(self, departure: Departure<'_, L>) -> Arrived<'_, L> {
        let sent_chars = self.sent_chars;
        let mut watch = Watch::start(self.timeouts);
        let (outcome, tokens) = self.launch(&mut watch).await;
        departure.arrive(outcome, sent_chars, watch.elapsed(), tokens)
    }

    async fn launch(self, watch: &mut Watch) -> (Outcome, Tokens) {
        let mut command = Command::new(&self.program);
        command
            .args(self.client.arguments(&self.model))
            .env_clear()
            .envs(self.environment)
            .current_dir(&self.directory.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 客户端往这里写的话可能带账号和路径，不收。
            .stderr(Stdio::null())
            .kill_on_drop(true);
        // 不弹黑窗口。
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let Ok(mut child) = command.spawn() else {
            return (
                Outcome::unknown(UnknownReason::ClientNotStarted),
                Tokens::default(),
            );
        };
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            unreachable!("两个管道刚刚才要的");
        };

        let mut reader = self.client.reader(self.model);
        let talked = talk(stdin, self.input, stdout, reader.as_mut(), watch).await;
        let exit = match talked {
            Ok(()) => watch.next(child.wait()).await,
            Err(reason) => Err(reason),
        };
        let code = match exit {
            Ok(Ok(status)) => status.code(),
            Ok(Err(_)) => None,
            Err(reason) => {
                // 等它真的退出，工作目录才删得掉。杀不掉也不影响结论。
                let _ = child.kill().await;
                return (Outcome::unknown(reason), reader.tokens());
            }
        };
        (check_exit(code, reader.outcome()), reader.tokens())
    }
}

/// 边喂边读，直到客户端关掉输出。
async fn talk(
    mut stdin: ChildStdin,
    input: Vec<u8>,
    mut stdout: ChildStdout,
    reader: &mut (dyn Read + Send),
    watch: &mut Watch,
) -> Result<(), UnknownReason> {
    let mut feed = pin!(async move {
        // 离开这里就关掉输入，客户端才知道内容到此为止。
        stdin.write_all(&input).await?;
        stdin.shutdown().await
    });
    let mut fed = None;
    let mut lines = Lines::default();
    let mut piece = vec![0; 64 * 1024];
    let mut read_line = |line: String| -> Result<(), UnknownReason> {
        if line.trim().is_empty() {
            return Ok(());
        }
        let line: Value = serde_json::from_str(&line).map_err(|_| UnknownReason::Malformed)?;
        reader.line(&line)
    };
    loop {
        let size = {
            let mut reading = pin!(watch.next(stdout.read(&mut piece)));
            loop {
                tokio::select! {
                    done = &mut feed, if fed.is_none() => fed = Some(done.is_ok()),
                    size = &mut reading => break size?.map_err(|_| UnknownReason::NoEnding)?,
                }
            }
        };
        if size == 0 {
            break;
        }
        let ready = lines
            .push(&piece[..size])
            .map_err(|_| UnknownReason::Malformed)?;
        ready.into_iter().try_for_each(&mut read_line)?;
    }
    let last = lines.finish().map_err(|_| UnknownReason::Malformed)?;
    last.map_or(Ok(()), read_line)?;
    let fed = match fed {
        Some(fed) => fed,
        None => watch.next(feed).await?.is_ok(),
    };
    // 没把内容收全，说什么都不算数。
    if fed {
        Ok(())
    } else {
        Err(UnknownReason::AbnormalExit)
    }
}

/// 退出码和应答要对得上。
fn check_exit(code: Option<i32>, outcome: Outcome) -> Outcome {
    let no_ending = Outcome::unknown(UnknownReason::NoEnding);
    let believable = match (code, &outcome) {
        // 被杀掉的，什么都不算数。
        (None, _) => false,
        (Some(0), _) => true,
        // 失败时客户端本来就用非零退出，但不能说自己写完了。
        (Some(_), Outcome::Refused(_)) => outcome != no_ending,
        (Some(_), Outcome::Completed(_)) => false,
    };
    if believable {
        outcome
    } else {
        Outcome::unknown(UnknownReason::AbnormalExit)
    }
}

/// 一家客户端的输出读法。每行一个 JSON。
trait Read {
    fn line(&mut self, line: &Value) -> Result<(), UnknownReason>;
    /// 输出全部收完以后，判定结局。
    fn outcome(&mut self) -> Outcome;
    /// 客户端内部发了几次请求不得而知，一律留空。
    fn tokens(&self) -> Tokens;
}

fn unknown(reason: UnknownReason) -> Refusal {
    Refusal::Unknown { reason }
}

/// 新建的空目录，丢掉时删除。
struct EmptyDirectory(PathBuf);

impl EmptyDirectory {
    fn create(root: &Path) -> io::Result<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        if !root.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        fs::create_dir_all(root)?;
        loop {
            let number = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = root.join(format!("call-{}-{number}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                // 以前同进程号留下的，换下一个。
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
    }
}

impl Drop for EmptyDirectory {
    fn drop(&mut self) {
        // 删不掉只是留下一个目录，不影响结果。
        let _ = fs::remove_dir_all(&self.0);
    }
}
