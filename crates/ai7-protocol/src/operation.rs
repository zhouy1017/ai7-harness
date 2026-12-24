//! 长操作：编号、进度、取消、唯一的终态。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{error::ServiceError, ids::OperationId};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Operation {
    id: OperationId,
    progress: Progress,
    status: OperationStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Progress {
    pub done: u32,
    /// 总数还不知道时为空。
    pub total: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum OperationStatus {
    Running,
    /// 已要求取消，还没停下。
    Cancelling,
    Ended {
        end: OperationEnd,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum OperationEnd {
    /// 做完了。要求取消时已经做完的，也是这个结果。
    Succeeded,
    Cancelled,
    Failed {
        error: ServiceError,
    },
}

/// 操作已经结束，不能再改。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AlreadyEnded;

impl Operation {
    pub fn start(id: OperationId, total: Option<u32>) -> Self {
        Self {
            id,
            progress: Progress { done: 0, total },
            status: OperationStatus::Running,
        }
    }

    pub fn id(&self) -> OperationId {
        self.id
    }

    pub fn progress(&self) -> Progress {
        self.progress
    }

    pub fn status(&self) -> &OperationStatus {
        &self.status
    }

    pub fn set_progress(&mut self, progress: Progress) -> Result<(), AlreadyEnded> {
        self.check_not_ended()?;
        self.progress = progress;
        Ok(())
    }

    pub fn request_cancel(&mut self) -> Result<(), AlreadyEnded> {
        self.check_not_ended()?;
        self.status = OperationStatus::Cancelling;
        Ok(())
    }

    /// 写下终态。只有第一次算数。
    pub fn end(&mut self, end: OperationEnd) -> Result<(), AlreadyEnded> {
        self.check_not_ended()?;
        self.status = OperationStatus::Ended { end };
        Ok(())
    }

    fn check_not_ended(&self) -> Result<(), AlreadyEnded> {
        match self.status {
            OperationStatus::Ended { .. } => Err(AlreadyEnded),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_end_counts() {
        let mut operation = Operation::start(OperationId::random(), Some(3));
        operation.request_cancel().unwrap();
        // 取消来晚了，活已经干完：结果是做完，不是取消。
        operation.end(OperationEnd::Succeeded).unwrap();

        let ended = operation.clone();
        assert_eq!(operation.end(OperationEnd::Cancelled), Err(AlreadyEnded));
        assert_eq!(operation.request_cancel(), Err(AlreadyEnded));
        let late = Progress {
            done: 1,
            total: Some(3),
        };
        assert_eq!(operation.set_progress(late), Err(AlreadyEnded));
        assert_eq!(operation, ended);
    }
}
