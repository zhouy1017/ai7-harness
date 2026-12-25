//! 测试用的发送记录：只在内存里，可以指定哪一步写不成。

use std::{collections::HashMap, sync::Mutex};

use super::{
    AfterRestart, Attempt, Ledger, LedgerError, Outcome, SendKey, Stage, after_restart,
    may_register,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    Register,
    MaybeSent,
    Receipt,
}

#[derive(Default)]
pub(crate) struct FakeLedger {
    records: Mutex<HashMap<SendKey, (Attempt, Stage)>>,
    broken: Mutex<Option<Step>>,
    /// 现在活着的进程代号。别的都当作已经不在。
    alive: Mutex<String>,
}

impl std::fmt::Debug for FakeLedger {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FakeLedger")
    }
}

impl FakeLedger {
    pub(crate) fn new(alive: &str) -> Self {
        let ledger = Self::default();
        ledger.restart_as(alive);
        ledger
    }

    pub(crate) fn break_at(&self, step: Option<Step>) {
        *self.broken.lock().unwrap() = step;
    }

    pub(crate) fn restart_as(&self, process: &str) {
        *self.alive.lock().unwrap() = process.to_owned();
    }

    pub(crate) fn stage(&self, key: &SendKey) -> Option<Stage> {
        self.records
            .lock()
            .unwrap()
            .get(key)
            .map(|(_, stage)| stage.clone())
    }

    pub(crate) fn after_restart(&self, key: &SendKey) -> AfterRestart {
        let records = self.records.lock().unwrap();
        let (attempt, stage) = &records[key];
        after_restart(stage, attempt.process != *self.alive.lock().unwrap())
    }

    fn write(&self, step: Step) -> Result<(), LedgerError> {
        if *self.broken.lock().unwrap() == Some(step) {
            return Err(LedgerError::NotSaved);
        }
        Ok(())
    }

    fn step_on(&self, attempt: &Attempt, from: Stage, to: Stage) -> Result<(), LedgerError> {
        match self.records.lock().unwrap().get_mut(&attempt.key) {
            Some((holder, stage)) if holder == attempt && *stage == from => {
                *stage = to;
                Ok(())
            }
            _ => Err(LedgerError::Occupied),
        }
    }
}

impl Ledger for FakeLedger {
    async fn register(&self, attempt: &Attempt) -> Result<(), LedgerError> {
        self.write(Step::Register)?;
        let mut records = self.records.lock().unwrap();
        let last = records.get(&attempt.key);
        let gone = last.is_some_and(|(one, _)| one.process != *self.alive.lock().unwrap());
        if !may_register(last.map(|(_, stage)| stage), gone) {
            return Err(LedgerError::Occupied);
        }
        records.insert(attempt.key.clone(), (attempt.clone(), Stage::Registered));
        Ok(())
    }

    async fn cancelled(&self, attempt: &Attempt) -> Result<(), LedgerError> {
        self.step_on(attempt, Stage::Registered, Stage::Cancelled)
    }

    async fn maybe_sent(&self, attempt: &Attempt) -> Result<(), LedgerError> {
        self.write(Step::MaybeSent)?;
        self.step_on(attempt, Stage::Registered, Stage::MaybeSent)
    }

    async fn receipt(&self, attempt: &Attempt, outcome: &Outcome) -> Result<(), LedgerError> {
        self.write(Step::Receipt)?;
        self.step_on(attempt, Stage::MaybeSent, Stage::Received(outcome.clone()))
    }
}

pub(crate) fn attempt(process: &str, number: u32) -> Attempt {
    Attempt {
        key: SendKey("键-1".into()),
        step: "步骤-1".into(),
        process: process.into(),
        number,
    }
}
