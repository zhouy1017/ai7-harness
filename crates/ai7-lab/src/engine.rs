//! 最小编排：所有外发都走 [`Engine::call`]，顺序固定为
//! 查结果能不能复用 → 查这个键能不能发 → `register → depart → send → settle`。
//!
//! 编排手里只有用量的写入口（[`Journal`]），读不到用量和额度，所以它们影响不了任何决定。

use std::{
    collections::BTreeSet,
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Write},
    path::PathBuf,
    time::Duration,
};

use ai7_model::{
    cli::{self, OfficialClient},
    http::{self, Format, Secret, Session},
    send::{
        Arrived, Attempt, LedgerError, Outcome, Refusal, RefusalText, SendKey, Stage, Timeouts,
        UnknownReason, UsageEntry, register,
    },
};
use ai7_replay::{Parts, Player, RequestSnapshot};
use serde_json::json;

use crate::{Error, Result, digest, ledger::FileLedger};

/// 明确未受理的短时限流，自动重试最多这么多次。重启不归零。
const RATE_LIMIT_RETRIES: usize = 1;
/// 同一种非瞬时错误连着出现这么多次，整条分支停下。初值，待验。
pub const SAME_ERROR_LIMIT: u32 = 2;

/// 只有这家的通道带会话编号。
const SESSION_DOMAIN: &str = "opencode.ai";
const SESSION_HEADER: &str = "x-opencode-session";

/// 用量只进不出。写不进去也不许影响别的事。
pub trait Journal {
    fn record(&mut self, entry: &UsageEntry);
}

pub struct FileJournal(pub PathBuf);

impl Journal for FileJournal {
    fn record(&mut self, entry: &UsageEntry) {
        let Ok(line) = serde_json::to_string(entry) else {
            return;
        };
        // 写失败就丢掉这一条，报告里按“未知”处理。
        let _ = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.0)
            .and_then(|mut file| writeln!(file, "{line}"));
    }
}

pub enum Channel {
    /// 回放录好的应答。
    Replay { player: Box<Player>, model: String },
    Http {
        format: Format,
        endpoint: String,
        model: String,
        provider: String,
        key: Secret,
        max_output_tokens: u32,
    },
    Cli {
        client: OfficialClient,
        program: PathBuf,
        model: String,
        work_root: PathBuf,
        environment: Vec<(OsString, OsString)>,
    },
}

impl Channel {
    pub(crate) fn identity(&self) -> [String; 3] {
        match self {
            Self::Replay { model, .. } => ["replay".into(), "replay".into(), model.clone()],
            Self::Http {
                provider,
                endpoint,
                model,
                ..
            } => [provider.clone(), endpoint.clone(), model.clone()],
            Self::Cli { client, model, .. } => {
                [client.program_name().into(), "cli".into(), model.clone()]
            }
        }
    }
}

/// 一次要问的东西。
pub struct Job {
    /// 调用种类，只用字母数字和 `-`。
    pub kind: String,
    /// 目标对象和范围的编号。
    pub target: String,
    pub fixed: String,
    pub text: String,
    /// 所读窗口的原文。
    pub windows: Vec<String>,
    pub skills: Vec<String>,
    pub upstream: Option<String>,
    /// 第几票，1 起。
    pub vote: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    Text(String),
    /// 同样的决定性输入以前已经拿到完整应答。
    Reused(String),
    /// 写到上限被截断，只有前一部分。
    Truncated(String),
    /// 这一次没拿到结果。
    Failed(&'static str),
    /// 上一次结果不明，挂起不发。
    Suspended,
    /// 分支已经停下，不发。
    Stopped,
}

pub struct Engine {
    pub ledger: FileLedger,
    pub channel: Channel,
    journal: Box<dyn Journal + Send>,
    /// 试验分组（含第几次运行）。不同分组互不复用。
    pub group: String,
    pub recipe_version: u32,
    streak: (String, u32),
    stopped: Option<String>,
    /// 每个自动决定记一行，用来比对用量变化前后是否一致。
    pub decisions: Vec<String>,
    /// 这次问过的结果键，记账时按它挑记录。
    pub keys: BTreeSet<String>,
    last: String,
    /// 开张时的分组名。会话编号按它存，一次运行一个。
    run: String,
}

fn storage_fault() -> Error {
    Error::new(
        "LAB_STORAGE",
        "本机存储故障，发送登记没写稳，已停止外发",
        "查磁盘；结果不明的那一次不要重发",
    )
}

/// 错误归类。`None` 表示不算失败。
fn error_class(outcome: &Outcome) -> Option<String> {
    match outcome {
        Outcome::Completed(_) | Outcome::Refused(Refusal::Truncated { .. }) => None,
        Outcome::Refused(Refusal::Unknown {
            reason: UnknownReason::OtherRefusal { status },
        }) => Some(format!("http-{}", status.unwrap_or(0))),
        Outcome::Refused(Refusal::Unknown { reason }) => Some(format!("{reason:?}")),
        Outcome::Refused(Refusal::ContextTooLong) => Some("too-long".into()),
        Outcome::Refused(Refusal::RateLimited { .. }) => Some("rate-limited".into()),
        Outcome::Refused(Refusal::BalanceExhausted | Refusal::WindowExhausted { .. }) => {
            Some("quota".into())
        }
    }
}

impl Engine {
    /// 人看过原因、修好以后放开停下的分支。发过的键照旧不重发。
    pub fn resume_stopped(&mut self) {
        self.stopped = None;
        self.streak = (String::new(), 0);
    }

    pub fn new(
        ledger: FileLedger,
        channel: Channel,
        journal: Box<dyn Journal + Send>,
        group: &str,
        recipe_version: u32,
    ) -> Self {
        let mut engine = Self {
            ledger,
            channel,
            journal,
            group: group.to_owned(),
            recipe_version,
            streak: (String::new(), 0),
            stopped: None,
            decisions: Vec::new(),
            keys: BTreeSet::new(),
            last: String::new(),
            run: group.to_owned(),
        };
        // 重启后失败记录照旧。
        let records = engine.ledger.records();
        let mut limited = std::collections::HashMap::new();
        for record in &records {
            let Stage::Received(outcome) = &record.stage else {
                continue;
            };
            if matches!(outcome, Outcome::Refused(Refusal::RateLimited { .. })) {
                let seen = limited.entry(record.attempt.key.clone()).or_insert(0);
                *seen += 1;
                if *seen <= RATE_LIMIT_RETRIES {
                    continue;
                }
            }
            // 额度用完是暂时的，重开以后由人决定继续，不带过来。
            if error_class(outcome).as_deref() != Some("quota") {
                engine.count_failure(outcome);
            }
        }
        engine
    }

    pub fn stopped(&self) -> Option<&str> {
        self.stopped.as_deref()
    }

    /// 最近问的那一次，登记里记的结局。实测客户端要看清是哪一种结果不明。
    pub fn last_outcome(&self) -> Option<Outcome> {
        let records = self.ledger.records();
        let mine = records.iter().rfind(|one| one.attempt.step == self.last)?;
        match &mine.stage {
            Stage::Received(outcome) => Some(outcome.clone()),
            _ => None,
        }
    }

    fn count_failure(&mut self, outcome: &Outcome) {
        let Some(class) = error_class(outcome) else {
            self.streak = (String::new(), 0);
            return;
        };
        if class == "quota" {
            self.stopped = Some(class);
            return;
        }
        if self.streak.0 == class {
            self.streak.1 += 1;
        } else {
            self.streak = (class.clone(), 1);
        }
        if self.streak.1 >= SAME_ERROR_LIMIT {
            self.stopped = Some(class);
        }
    }

    /// 这条通道要带的会话编号。头一回用时生成，存在工作目录里，续跑读回原来那个。
    fn session(&self, endpoint: &str) -> Result<Option<Session>> {
        if !http::served_by(endpoint, SESSION_DOMAIN) {
            return Ok(None);
        }
        let name = format!("session-{}.id", &digest(&self.run)[..16]);
        let path = self.ledger.path().with_file_name(name);
        match fs::read_to_string(&path) {
            Ok(id) => {
                if let Some(session) = Session::new(SESSION_HEADER, &id) {
                    return Ok(Some(session));
                }
                // 读不成样子的只会是没写完就断了，那时还没有请求带它出去。
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(Error::io("读会话编号", &error)),
        }
        let id = Session::random_id();
        File::create(&path)
            .and_then(|mut file| {
                file.write_all(id.as_bytes())?;
                file.sync_all()
            })
            .map_err(|error| Error::io("记会话编号", &error))?;
        Ok(Session::new(SESSION_HEADER, &id))
    }

    /// 拒单原话可能夹着稿件文字，只留在工作目录里，不进报告。写不进去不影响别的事。
    fn keep_refusal(&self, step: &str, number: u32, said: &RefusalText) {
        let line = json!({"step": step, "number": number, "text": said.reveal()});
        let path = self.ledger.path().with_file_name("refusals.jsonl");
        let _ = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .and_then(|mut file| writeln!(file, "{line}"));
    }

    fn result_key(&self, job: &Job, again: u32) -> String {
        digest(
            &json!([
                self.group,
                job.kind,
                job.target,
                job.windows
                    .iter()
                    .map(|one| digest(one))
                    .collect::<Vec<_>>(),
                digest(&job.fixed),
                digest(&job.text),
                job.upstream.as_deref().map(digest),
                job.skills,
                self.recipe_version,
                job.vote,
                again,
            ])
            .to_string(),
        )
    }

    fn decide(&mut self, key: &str, what: &str) {
        self.decisions.push(format!("{} {what}", &key[..12]));
    }

    /// 查这个结果键以前的记录。
    fn earlier(&self, result_key: &str) -> Option<Reply> {
        let records = self.ledger.records();
        let mine = || {
            records
                .iter()
                .filter(|record| record.attempt.step == result_key)
        };
        // 每个发送键只看最后一条。
        let mut latest = std::collections::HashMap::new();
        for record in mine() {
            latest.insert(&record.attempt.key, &record.stage);
        }
        for record in mine() {
            if let Stage::Received(Outcome::Completed(answer)) = &record.stage {
                return Some(Reply::Reused(answer.text.0.clone()));
            }
        }
        // 上一次结果不明的，换模型换线路也先挂起。
        for stage in latest.values() {
            match stage {
                Stage::MaybeSent | Stage::Received(Outcome::Refused(Refusal::Unknown { .. })) => {
                    return Some(Reply::Suspended);
                }
                Stage::Received(Outcome::Refused(Refusal::Truncated { partial })) => {
                    return Some(Reply::Truncated(partial.text.0.clone()));
                }
                _ => {}
            }
        }
        None
    }

    pub async fn call(&mut self, job: &Job) -> Result<Reply> {
        self.call_nth(job, 0).await
    }

    /// 回执完整成功、只是格式坏的，原样重问一次（ADR 0020 第 12 条）。重问是一次新的登记，
    /// 重启后靠登记认得出问过了，不会再多问。第二个值为假表示两次都坏，记缺口。
    /// 截断、断线、结果不明的不走这条路。
    pub async fn call_checked(
        &mut self,
        job: &Job,
        readable: impl Fn(&str) -> bool,
    ) -> Result<(Reply, bool)> {
        let good = |reply: &Reply| match reply {
            Reply::Text(text) | Reply::Reused(text) => readable(text),
            _ => true,
        };
        let first = self.call_nth(job, 0).await?;
        if good(&first) {
            return Ok((first, true));
        }
        let second = self.call_nth(job, 1).await?;
        let fine = good(&second);
        Ok((second, fine))
    }

    async fn call_nth(&mut self, job: &Job, again: u32) -> Result<Reply> {
        let result_key = self.result_key(job, again);
        self.keys.insert(result_key.clone());
        self.last.clone_from(&result_key);
        if let Some(reply) = self.earlier(&result_key) {
            let what = match reply {
                Reply::Reused(_) => "复用",
                Reply::Suspended => "挂起",
                _ => "截断复用",
            };
            self.decide(&result_key, what);
            return Ok(reply);
        }
        let [provider, channel, model] = self.channel.identity();
        let send_key = SendKey(digest(
            &json!([result_key, provider, channel, model]).to_string(),
        ));
        loop {
            if self.stopped.is_some() {
                self.decide(&result_key, "已停不发");
                return Ok(Reply::Stopped);
            }
            let records = self.ledger.records();
            let mine = records.iter().filter(|r| r.attempt.key == send_key);
            let limited = mine
                .clone()
                .filter(|r| {
                    matches!(
                        r.stage,
                        Stage::Received(Outcome::Refused(Refusal::RateLimited { .. }))
                    )
                })
                .count();
            if limited > RATE_LIMIT_RETRIES {
                self.decide(&result_key, "重试用完");
                return Ok(Reply::Failed("限流，自动重试已用完"));
            }
            let number = mine.map(|r| r.attempt.number).max().unwrap_or(0) + 1;
            let attempt = Attempt {
                key: send_key.clone(),
                step: result_key.clone(),
                process: self.ledger.process().to_owned(),
                number,
            };
            let Some(outcome) = self.send(job, attempt).await? else {
                self.decide(&result_key, "挂起");
                return Ok(Reply::Suspended);
            };
            self.decide(
                &result_key,
                &format!(
                    "发出 {number} {}",
                    error_class(&outcome).unwrap_or_else(|| "成功".into())
                ),
            );
            match &outcome {
                Outcome::Refused(Refusal::RateLimited { wait_seconds })
                    if limited < RATE_LIMIT_RETRIES =>
                {
                    std::thread::sleep(Duration::from_secs(wait_seconds.unwrap_or(5).min(600)));
                    continue;
                }
                _ => {}
            }
            self.count_failure(&outcome);
            return Ok(match outcome {
                Outcome::Completed(answer) => Reply::Text(answer.text.0),
                Outcome::Refused(Refusal::Truncated { partial }) => {
                    Reply::Truncated(partial.text.0)
                }
                Outcome::Refused(Refusal::Unknown { .. }) => Reply::Failed("结果不明，不重发"),
                Outcome::Refused(Refusal::RateLimited { .. }) => {
                    Reply::Failed("限流，自动重试已用完")
                }
                Outcome::Refused(Refusal::ContextTooLong) => Reply::Failed("装不下"),
                Outcome::Refused(_) => Reply::Failed("额度用完"),
            });
        }
    }

    /// 走一遍三步发送态。`None` 表示这个键不许发。
    async fn send(&mut self, job: &Job, attempt: Attempt) -> Result<Option<Outcome>> {
        enum Ready {
            Served(Box<ai7_replay::Served>, Box<http::Request>),
            Http(Box<http::Prepared>),
            Cli(Box<cli::Prepared>),
        }
        let not_sendable =
            |why: String| Error::new("LAB_NOT_SENDABLE", why, "改通道配置；什么都还没发出去");
        let number = attempt.number;
        let request =
            |format, endpoint: http::ConfirmedAddress, key: Secret, model: &str, max, session| {
                http::Request {
                    format,
                    endpoint,
                    key,
                    model: model.to_owned(),
                    fixed: job.fixed.clone(),
                    text: job.text.clone(),
                    max_output_tokens: max,
                    timeouts: Timeouts::default(),
                    session,
                }
            };
        // 发不了的在登记之前就要知道。
        let ready = match &self.channel {
            Channel::Replay { player, model } => {
                let windows: Vec<&str> = job.windows.iter().map(String::as_str).collect();
                let skills: Vec<&str> = job.skills.iter().map(String::as_str).collect();
                let snapshot = RequestSnapshot::new(Parts {
                    kind: &job.kind,
                    skills: &skills,
                    windows: &windows,
                    prompt: &job.fixed,
                    fixed: &job.fixed,
                    text: &job.text,
                    model,
                    output_format: 1,
                    upstream: job.upstream.as_deref(),
                    tools: false,
                });
                let served = player
                    .ask(&snapshot)
                    .map_err(|error| Error::new("LAB_NO_RECORDING", error.to_string(), "补录制"))?;
                let unused = request(
                    Format::ChatCompletions,
                    http::ConfirmedAddress::confirm("http://127.0.0.1").expect("回放占位地址"),
                    Secret::new(String::new()),
                    model,
                    8192,
                    None,
                );
                Ready::Served(Box::new(served), Box::new(unused))
            }
            Channel::Http {
                format,
                endpoint,
                model,
                key,
                max_output_tokens,
                ..
            } => Ready::Http(Box::new(
                http::prepare_lab(request(
                    *format,
                    http::ConfirmedAddress::confirm(endpoint.trim_end_matches("?alt=sse"))
                        .map_err(|_| not_sendable("地址不能用".into()))?,
                    key.clone(),
                    model,
                    *max_output_tokens,
                    self.session(endpoint)?,
                ))
                .map_err(|why| not_sendable(format!("{why:?}")))?,
            )),
            Channel::Cli {
                client,
                program,
                model,
                work_root,
                environment,
            } => Ready::Cli(Box::new(
                cli::prepare(cli::Request {
                    client: *client,
                    program: program.clone(),
                    model: model.clone(),
                    text: format!("{}\n\n{}", job.fixed, job.text),
                    work_root: work_root.clone(),
                    environment: environment.clone(),
                    timeouts: Timeouts::default(),
                })
                .map_err(|why| not_sendable(format!("{why:?}")))?,
            )),
        };
        let registered = match register(&self.ledger, attempt).await {
            Ok(registered) => registered,
            Err(LedgerError::Occupied) => return Ok(None),
            Err(LedgerError::NotSaved) => return Err(storage_fault()),
        };
        let departure = match registered.depart().await {
            Ok(departure) => departure,
            Err((LedgerError::Occupied, _)) => return Ok(None),
            Err((LedgerError::NotSaved, registered)) => {
                // 肯定没发出去，能记取消就记一笔。
                let _ = registered.cancel().await;
                return Err(storage_fault());
            }
        };
        let arrived: Arrived<'_, FileLedger> = match ready {
            Ready::Served(served, unused) => served
                .send(*unused, departure)
                .await
                .map_err(|error| Error::io("回放", &error))?,
            Ready::Http(prepared) => prepared.send_lab(departure).await,
            Ready::Cli(prepared) => prepared.run_lab(departure).await,
        };
        match arrived.settle().await {
            Ok(settled) => {
                self.journal.record(&settled.usage);
                if let Some(said) = &settled.refusal_text {
                    self.keep_refusal(&self.last, number, said);
                }
                Ok(Some(settled.outcome))
            }
            Err(_) => Err(storage_fault()),
        }
    }
}

#[cfg(test)]
mod tests {
    use ai7_replay::Player;

    use super::*;

    /// 只问编号，什么都不发。
    fn engine(work: &std::path::Path, group: &str) -> Engine {
        let channel = Channel::Replay {
            player: Box::new(Player::new(
                ai7_replay::Library::default(),
                ai7_replay::FakeClock::at(1),
            )),
            model: "m".into(),
        };
        let journal = Box::new(FileJournal(work.join("usage.jsonl")));
        Engine::new(FileLedger::open(work).unwrap(), channel, journal, group, 1)
    }

    #[test]
    fn only_opencode_gets_a_session_and_a_resumed_run_keeps_it() {
        const GO: &str = "https://opencode.ai/zen/go/v1/chat/completions";
        let work = ai7_tests::new_data_dir();
        let first = {
            let mut engine = engine(&work, "real:a");
            for elsewhere in [
                "https://api.deepseek.com/chat/completions",
                "https://notopencode.ai/v1",
                "https://opencode.ai.example.com/v1",
                "http://127.0.0.1:1/v1",
            ] {
                assert_eq!(engine.session(elsewhere).unwrap(), None, "{elsewhere}");
            }
            let first = engine.session(GO).unwrap().unwrap();
            // 同一次运行里换第几遍，编号不变。
            engine.group = "real:a:2".into();
            assert_eq!(engine.session(GO).unwrap().unwrap(), first);
            first
        };
        assert_eq!(engine(&work, "real:a").session(GO).unwrap().unwrap(), first);
        assert_ne!(engine(&work, "real:b").session(GO).unwrap().unwrap(), first);
    }
}
