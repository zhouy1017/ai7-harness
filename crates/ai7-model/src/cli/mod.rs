//! 官方客户端。
//!
//! 只认写死在这里的三家和它们的固定参数，参数里能变的只有模型名。
//! 稿件只从标准输入进去，一次请求一个新进程、一个空的工作目录。
//! 应答格式和参数的出处写在各解析文件的开头。
//!
//! 正式任务照这个顺序走，前一步没过，后一步的东西就拿不到：
//!
//! 1. [`find`]：这台电脑上装了哪几个，全部列出来，由编辑选。装好、升级以后做 [`check_installed`]。
//! 2. [`Seat::take`]：占住一个登录槽，等的时候可以丢掉不等。
//! 3. [`Seat::check_login`]：问它登录了没有、是谁，和登记的不符就停。
//! 4. [`SignedIn::prepare_self_test`] 或 [`SignedIn::prepare_manuscript`]。
//!    没有证明过“没有任何自带工具”的，后一个一律不给。
//! 5. 登记、取放行条，再 [`Prepared::run_and_watch`]。

mod agy;
mod ask;
mod behaviour;
mod check;
mod claude;
mod codex;
mod environment;
mod find;
mod login;
mod proven;
mod room;
mod tree;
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
    thread,
    time::Duration,
};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    time::timeout,
};

#[cfg(any(test, feature = "lab-raw-cli"))]
use crate::send::{Arrived, Departure};
use crate::send::{
    Lines, Outcome, Refusal, Returned, Timeouts, Tokens, UnknownReason, Watch, chars,
};
use ai7_runtime::guard::Departed;
use tree::Tree;

pub use ask::{NoAnswer, Surroundings};
pub use behaviour::{Behaviour, Compaction, ToolKind};
pub use check::{Answer, Report, Step, What, check_installed, check_signed_in};
pub use find::{Channel, Fingerprint, Installed, Version, find};
pub use login::{
    Account, Billing, Identity, Login, LoginProblem, Manuscript, NoSeat, NotGiven, Registered,
    Seat, SignedIn,
};
pub use proven::{NotProven, may_receive_manuscript};
pub use room::{DoesNotFit, Room, check_room};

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

    pub fn for_editor(self) -> &'static str {
        match self {
            Self::Claude => "Claude 客户端",
            Self::Codex => "Codex 客户端",
            Self::Agy => "Antigravity 客户端",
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
    ConflictingEnvironment,
    /// 模型名里有不该有的字符。
    BadModelName,
    /// 内容超过客户端肯收的大小。
    TooLong,
    /// 建不了工作目录。
    NoWorkDirectory,
}

impl NotRunnable {
    pub fn for_editor(self, client: OfficialClient) -> String {
        let name = client.for_editor();
        match self {
            Self::WrongProgram => format!("{name}不在原来的地方了。请重新检查一遍。"),
            Self::ConflictingEnvironment => {
                format!("{name}的启动设置有冲突。请清理重复的环境变量后再试。")
            }
            Self::BadModelName => "这个模型的名字不对。请在设置里重新选一个。".into(),
            Self::TooLong => format!("内容太长，{name}收不下。请分成几段。"),
            Self::NoWorkDirectory => "建不了临时文件夹。看看磁盘是不是满了，再试一次。".into(),
        }
    }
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
    /// 占着的登录槽，跑完才让。
    turn: Option<login::Turn>,
    /// 只有带稿请求保存证明对应的安装记录，启动前再核对。
    verified: Option<Installed>,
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

/// 只管参数、环境和大小，不看登录，也不看证没证明过没有自带工具。
/// 正式任务不走这里，走 [`SignedIn::prepare_manuscript`]；直接用的只有拿样书做实测的实验台。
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
    let environment = environment::for_client(client, &request.program, &request.environment)
        .ok_or(NotRunnable::ConflictingEnvironment)?;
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
        turn: None,
        verified: None,
    })
}

fn is_program_of(client: OfficialClient, program: &Path) -> bool {
    let name = program.file_name().and_then(|name| name.to_str());
    let expected = client.program_name();
    let named = name.is_some_and(|name| {
        if !cfg!(windows) {
            return name == expected;
        }
        let name = name.to_ascii_lowercase();
        name == expected
            || [".exe", ".cmd"]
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
    /// 启动客户端，等它退出。中途丢掉这个 future 会连同它起的进程一起杀掉，盘上停在“可能已出站”。
    pub async fn run(self, departure: Departed) -> Returned {
        self.run_and_watch(departure).await.0
    }

    pub async fn run_and_watch(self, departure: Departed) -> (Returned, Behaviour) {
        let sent_chars = self.sent_chars;
        let mut watch = Watch::start(self.timeouts);
        let through = departure.through();
        let (outcome, tokens, behaviour) = if through.route.track
            == ai7_protocol::ops::settings::Track::OfficialClient
            && through.route.model == self.model
            && through.site == self.client.program_name()
        {
            self.launch(&mut watch).await
        } else {
            (
                Outcome::unknown(UnknownReason::ClientNotStarted),
                Tokens::default(),
                Behaviour {
                    tools_left_on: None,
                    tools_used: Default::default(),
                    compaction: Compaction::CannotTell,
                },
            )
        };
        (
            Returned::new(departure, outcome, sent_chars, watch.elapsed(), tokens),
            behaviour,
        )
    }

    #[cfg(any(test, feature = "lab-raw-cli"))]
    pub async fn run_lab<L>(self, departure: Departure<'_, L>) -> Arrived<'_, L> {
        self.run_lab_and_watch(departure).await.0
    }

    /// 同上，另外交回它自己做了什么。动用过工具的，结果已经作废，调用方再把这一条记进运行记录。
    #[cfg(any(test, feature = "lab-raw-cli"))]
    pub async fn run_lab_and_watch<L>(
        self,
        departure: Departure<'_, L>,
    ) -> (Arrived<'_, L>, Behaviour) {
        let sent_chars = self.sent_chars;
        let mut watch = Watch::start(self.timeouts);
        let (outcome, tokens, behaviour) = self.launch(&mut watch).await;
        let arrived = departure.arrive(outcome, sent_chars, watch.elapsed(), tokens);
        (arrived, behaviour)
    }

    async fn launch(self, watch: &mut Watch) -> (Outcome, Tokens, Behaviour) {
        // 先拿的后放：客户端收干净、目录删掉以后，才把登录槽让给下一个。
        let _turn = self.turn;
        let directory = self.directory;
        let mut reader = self.client.reader(self.model.clone());
        if let Some(verified) = self.verified {
            let around = Surroundings {
                work_root: directory.0.clone(),
                environment: self.environment.clone(),
            };
            if verified.recheck(&around).await.is_err() {
                return (
                    Outcome::unknown(UnknownReason::ClientNotStarted),
                    Tokens::default(),
                    reader.behaviour(),
                );
            }
            reader = Box::new(NoToolsLeftOn(reader));
        }
        let mut command = Command::new(self.program);
        command
            .args(self.client.arguments(&self.model))
            .env_clear()
            .envs(self.environment)
            .current_dir(&directory.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 客户端往这里写的话可能带账号和路径，不收。
            .stderr(Stdio::null());
        let Ok((child, tree)) = Tree::spawn(&mut command) else {
            let outcome = Outcome::unknown(UnknownReason::ClientNotStarted);
            return (outcome, Tokens::default(), reader.behaviour());
        };
        let outcome = match talk(child, tree, self.input, reader.as_mut(), watch).await {
            Ok(code) => check_exit(code, reader.outcome()),
            Err(reason) => Outcome::unknown(reason),
        };
        (outcome, reader.tokens(), reader.behaviour())
    }
}

/// 边喂边读，直到客户端关掉输出、退出。返回退出码，被杀掉的没有。
async fn talk(
    mut child: Child,
    mut tree: Tree,
    input: Vec<u8>,
    reader: &mut (dyn Read + Send),
    watch: &mut Watch,
) -> Result<Option<i32>, UnknownReason> {
    let (Some(mut stdin), Some(mut stdout)) = (child.stdin.take(), child.stdout.take()) else {
        unreachable!("两个管道刚刚才要的");
    };
    let mut feed = pin!(async move {
        // 离开这里就关掉输入，客户端才知道内容到此为止。
        stdin.write_all(&input).await?;
        stdin.shutdown().await
    });
    let mut fed = None;
    let mut code = None;
    let mut lines = Lines::default();
    let mut piece = vec![0; 64 * 1024];
    let heard = loop {
        let size = {
            let mut reading = pin!(watch.next(stdout.read(&mut piece)));
            loop {
                tokio::select! {
                    done = &mut feed, if fed.is_none() => fed = Some(done.is_ok()),
                    status = child.wait(), if code.is_none() => {
                        code = Some(status.ok().and_then(|status| status.code()));
                        // 它走了，留下的进程也不许占着输出不放。
                        tree.kill();
                    }
                    size = &mut reading => break size,
                }
            }
        };
        let told = match size {
            Ok(Ok(0)) => match lines.finish() {
                Ok(last) => break hear(reader, last),
                Err(_) => break Err(UnknownReason::Malformed),
            },
            Ok(Ok(size)) => match lines.push(&piece[..size]) {
                Ok(ready) => hear(reader, ready),
                Err(_) => Err(UnknownReason::Malformed),
            },
            Ok(Err(_)) => Err(UnknownReason::NoEnding),
            Err(reason) => Err(reason),
        };
        if told == Err(UnknownReason::ToolUsed) {
            // 马上停掉，再把它已经说出来的听完，好数清动用了几次。
            tree.kill();
            let _ = timeout(LAST_WORDS, async {
                while let Ok(size @ 1..) = stdout.read(&mut piece).await
                    && let Ok(ready) = lines.push(&piece[..size])
                {
                    let _ = hear(reader, ready);
                }
            })
            .await;
        }
        if told.is_err() {
            break told;
        }
    };
    let ended = async {
        heard?;
        let fed = match fed {
            Some(fed) => fed,
            None => watch.next(feed).await?.is_ok(),
        };
        // 没把内容收全，说什么都不算数。
        if !fed {
            return Err(UnknownReason::AbnormalExit);
        }
        match code {
            Some(code) => Ok(code),
            None => {
                let status = watch.next(child.wait()).await?;
                Ok(status.ok().and_then(|status| status.code()))
            }
        }
    }
    .await;
    // 不管怎么结束的，都不留下。
    tree.kill();
    let _ = timeout(LAST_WORDS, child.wait()).await;
    ended
}

/// 停掉以后，管道里剩下的话最多听这么久。
const LAST_WORDS: Duration = Duration::from_secs(5);

/// 一行一行交给读法。出了错也把这一截交完，返回头一个错。
fn hear(
    reader: &mut (dyn Read + Send),
    lines: impl IntoIterator<Item = String>,
) -> Result<(), UnknownReason> {
    let mut first = Ok(());
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        let told = serde_json::from_str(&line)
            .map_err(|_| UnknownReason::Malformed)
            .and_then(|line: Value| reader.line(&line));
        first = first.and(told);
    }
    first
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
    /// 返回了错，后面的行仍可能接着交进来，只为数清动用了几次工具。
    fn line(&mut self, line: &Value) -> Result<(), UnknownReason>;
    /// 输出全部收完以后，判定结局。
    fn outcome(&mut self) -> Outcome;
    /// 客户端说了自己重试过几次的，记进内部请求数；没说的留空，不当作只发了一次。
    fn tokens(&self) -> Tokens;
    fn behaviour(&self) -> Behaviour;
}

/// 验过没有工具的才拿得到书稿。它这一次却说还有，不等它去用。
struct NoToolsLeftOn(Box<dyn Read + Send>);

impl Read for NoToolsLeftOn {
    fn line(&mut self, line: &Value) -> Result<(), UnknownReason> {
        self.0.line(line)?;
        match self.0.behaviour().tools_left_on {
            None | Some(0) => Ok(()),
            Some(_) => Err(UnknownReason::ToolUsed),
        }
    }

    fn outcome(&mut self) -> Outcome {
        self.0.outcome()
    }

    fn tokens(&self) -> Tokens {
        self.0.tokens()
    }

    fn behaviour(&self) -> Behaviour {
        self.0.behaviour()
    }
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
        // 刚停掉的进程，Windows 还要一小会儿才放手，机器忙的时候更久。
        // 两秒还删不掉，也只是留下一个空目录，不影响结果。
        for _ in 0..200 {
            match fs::remove_dir_all(&self.0) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {
                    thread::sleep(Duration::from_millis(10));
                }
                _ => return,
            }
        }
    }
}
