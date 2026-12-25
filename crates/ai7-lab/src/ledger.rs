//! 落盘的发送登记：一行一个状态，写稳（fsync）才算数。重启后照着它决定能不能再发。
//!
//! 同一个工作目录同一时间只许一个进程用。里面有模型原话，不许进仓库。

use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use ai7_model::send::{Attempt, Ledger, LedgerError, Outcome, Stage, may_register};
use serde::{Deserialize, Serialize};

use crate::Error;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Record {
    pub attempt: Attempt,
    #[serde(flatten)]
    pub stage: Stage,
    pub at: u64,
}

/// 哪一步写不成。只用来演练本机存储故障。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Broken {
    Register,
    MaybeSent,
    Receipt,
}

struct State {
    file: File,
    records: Vec<Record>,
    broken: Option<Broken>,
}

pub struct FileLedger {
    state: Mutex<State>,
    process: String,
    /// 握着不放，别的进程就开不了这本账。
    _lock: File,
    path: PathBuf,
}

impl std::fmt::Debug for FileLedger {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FileLedger")
    }
}

fn damaged() -> Error {
    Error::new(
        "LAB_LEDGER_DAMAGED",
        "发送登记读不懂，不敢接着发",
        "人工核对这个工作目录，不要删了重跑",
    )
}

impl FileLedger {
    pub fn open(work: &Path) -> Result<Self, Error> {
        fs::create_dir_all(work).map_err(|error| Error::io("建工作目录", &error))?;
        let lock =
            File::create(work.join("sends.lock")).map_err(|error| Error::io("建锁文件", &error))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                return Err(Error::new(
                    "LAB_BUSY",
                    "另一个进程正在用这个工作目录",
                    "等它跑完",
                ));
            }
            Err(TryLockError::Error(error)) => return Err(Error::io("上锁", &error)),
        }
        let path = work.join("sends.jsonl");
        let written = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(Error::io("读发送登记", &error)),
        };
        // 最后半行说明那次写入没返回成功，当时也就没有接着往下走，可以丢掉。
        let whole = written.rfind('\n').map_or(0, |end| end + 1);
        let records = written[..whole]
            .lines()
            .map(|line| serde_json::from_str(line).map_err(|_| damaged()))
            .collect::<Result<Vec<Record>, Error>>()?;
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|error| Error::io("打开发送登记", &error))?;
        if whole < written.len() {
            OpenOptions::new()
                .write(true)
                .open(&path)
                .and_then(|file| file.set_len(whole as u64))
                .map_err(|error| Error::io("截掉半行", &error))?;
        }
        static OPENED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let count = OPENED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(Self {
            state: Mutex::new(State {
                file,
                records,
                broken: None,
            }),
            process: format!("{}-{}-{count}", std::process::id(), crate::now()),
            _lock: lock,
            path,
        })
    }

    /// 这次打开的进程代号。
    pub fn process(&self) -> &str {
        &self.process
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn break_at(&self, broken: Option<Broken>) {
        self.state.lock().unwrap().broken = broken;
    }

    /// 按先后的全部记录。
    pub fn records(&self) -> Vec<Record> {
        self.state.lock().unwrap().records.clone()
    }

    /// 第一次“可能已出站”之前登记的时间。
    pub fn first_call_at(&self) -> Option<u64> {
        let state = self.state.lock().unwrap();
        state.records.first().map(|record| record.at)
    }

    fn append(state: &mut State, attempt: &Attempt, stage: Stage) -> Result<(), LedgerError> {
        let record = Record {
            attempt: attempt.clone(),
            stage,
            at: crate::now(),
        };
        let mut line = serde_json::to_string(&record).map_err(|_| LedgerError::NotSaved)?;
        line.push('\n');
        state
            .file
            .write_all(line.as_bytes())
            .and_then(|()| state.file.sync_all())
            .map_err(|_| LedgerError::NotSaved)?;
        state.records.push(record);
        Ok(())
    }

    fn step(&self, attempt: &Attempt, from: &Stage, to: Stage) -> Result<(), LedgerError> {
        let mut state = self.state.lock().unwrap();
        let broken = match to {
            Stage::MaybeSent => Some(Broken::MaybeSent),
            Stage::Received(_) => Some(Broken::Receipt),
            _ => None,
        };
        if broken.is_some() && state.broken == broken {
            return Err(LedgerError::NotSaved);
        }
        let last = state
            .records
            .iter()
            .rfind(|one| one.attempt.key == attempt.key);
        if !last.is_some_and(|one| one.attempt == *attempt && one.stage == *from) {
            return Err(LedgerError::Occupied);
        }
        Self::append(&mut state, attempt, to)
    }
}

impl Ledger for FileLedger {
    async fn register(&self, attempt: &Attempt) -> Result<(), LedgerError> {
        let mut state = self.state.lock().unwrap();
        if state.broken == Some(Broken::Register) {
            return Err(LedgerError::NotSaved);
        }
        let last = state
            .records
            .iter()
            .rfind(|one| one.attempt.key == attempt.key);
        let gone = last.is_some_and(|one| one.attempt.process != self.process);
        if !may_register(last.map(|one| &one.stage), gone) {
            return Err(LedgerError::Occupied);
        }
        Self::append(&mut state, attempt, Stage::Registered)
    }

    async fn cancelled(&self, attempt: &Attempt) -> Result<(), LedgerError> {
        self.step(attempt, &Stage::Registered, Stage::Cancelled)
    }

    async fn maybe_sent(&self, attempt: &Attempt) -> Result<(), LedgerError> {
        self.step(attempt, &Stage::Registered, Stage::MaybeSent)
    }

    async fn receipt(&self, attempt: &Attempt, outcome: &Outcome) -> Result<(), LedgerError> {
        self.step(attempt, &Stage::MaybeSent, Stage::Received(outcome.clone()))
    }
}
