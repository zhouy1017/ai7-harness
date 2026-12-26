//! 每个服务进程怎么开始、怎么结束的，记在本社库。没有稿件文字：操作只留名字，像文字的一律不收。

use ai7_protocol::{error::ServiceError, exit, handshake::LastExit, ids::ServiceEpoch};
use rusqlite::params;
use serde::Serialize;

use crate::{not_written, queue::Write};

/// 未处理错误时的退出码，`main.rs` 里照它退出。
pub const PANIC_EXIT_CODE: i32 = 101;

/// 上一个没有正常关闭的进程，由看着它的壳说明。不知道的留空，不猜。
#[derive(Debug, Clone)]
pub struct LastRun {
    pub exit: LastExit,
    /// 什么时候没的，Unix 秒。运行了多久由它和开始的时间算。
    pub ended_at: Option<i64>,
    pub detail: Detail,
}

impl LastRun {
    /// 换了库、请壳重新启动的。各个库都关好了才走，不是出了事。
    pub fn asked_to_restart(&self) -> bool {
        !self.exit.unresponsive && self.exit.code == Some(exit::RESTART)
    }
}

impl From<LastExit> for LastRun {
    fn from(exit: LastExit) -> Self {
        Self {
            exit,
            ended_at: None,
            detail: Detail::default(),
        }
    }
}

/// 结束时在做什么。操作一律用协议里的名字，如 `manuscript.commit_edit`。
#[derive(Debug, Clone, Default, Serialize)]
pub struct Detail {
    /// 最后在做的操作。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_op: Option<String>,
    /// 还没回话的请求各是什么操作，几个就写几遍。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub in_flight: Vec<String>,
    /// 到结束时，已经多久没有心跳。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub silent_ms: Option<u64>,
}

impl Detail {
    /// 存库的样子。不像操作名的换成 `other`：宁可少记，不能把别的文字带进来。
    fn json(&self) -> String {
        let name = |op: &String| {
            let plain = |byte: u8| {
                byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"_.".contains(&byte)
            };
            if !op.is_empty() && op.len() <= 64 && op.bytes().all(plain) {
                op.clone()
            } else {
                "other".into()
            }
        };
        let clean = Self {
            last_op: self.last_op.as_ref().map(name),
            in_flight: self.in_flight.iter().map(name).collect(),
            silent_ms: self.silent_ms,
        };
        serde_json::to_string(&clean).expect("都能写成 JSON")
    }
}

/// 记下这个进程开始了，并给上一个没有正常关闭的补上原因。
pub fn begin(
    write: &mut Write<'_>,
    epoch: ServiceEpoch,
    last: Option<&LastRun>,
) -> Result<(), ServiceError> {
    if let Some(last) = last {
        let LastRun {
            exit,
            ended_at,
            detail,
        } = last;
        let ending = match exit.code {
            _ if exit.unresponsive => "unresponsive",
            _ if last.asked_to_restart() => "restart",
            Some(PANIC_EXIT_CODE) => "unhandled_error",
            // 没有退出码，是被系统结束的。
            None => "killed",
            Some(_) => "unknown",
        };
        write
            .execute(
                // 它可能还没来得及记下自己开始过就没了，所以没有就补一行。
                "INSERT INTO service_runs (epoch, started_at, ended_at, ending, code, detail)
                 VALUES (?1, NULL, ?2, ?3, ?4, ?5)
                 ON CONFLICT DO UPDATE SET
                     ended_at = excluded.ended_at, ending = excluded.ending,
                     code = excluded.code, detail = excluded.detail
                 WHERE service_runs.ending IS NULL",
                params![
                    exit.epoch.to_string(),
                    ended_at,
                    ending,
                    exit.code,
                    detail.json()
                ],
            )
            .map_err(not_written)?;
    }
    write
        .execute(
            "UPDATE service_runs SET ending = 'unknown' WHERE ending IS NULL",
            [],
        )
        .and_then(|_| {
            write.execute(
                "INSERT INTO service_runs (epoch) VALUES (?1)",
                [epoch.to_string()],
            )
        })
        .map(drop)
        .map_err(not_written)
}

/// 记下这个进程是正常关闭的。
pub fn end(
    write: &mut Write<'_>,
    epoch: ServiceEpoch,
    detail: &Detail,
) -> Result<(), ServiceError> {
    write
        .execute(
            "UPDATE service_runs
             SET ending = 'normal', code = 0, ended_at = unixepoch(), detail = ?2
             WHERE epoch = ?1",
            params![epoch.to_string(), detail.json()],
        )
        .map(drop)
        .map_err(not_written)
}
