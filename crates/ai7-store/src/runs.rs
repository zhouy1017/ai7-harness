//! 每个服务进程怎么开始、怎么结束的。只记原因和退出码，没有稿件文字。

use ai7_protocol::{error::ServiceError, handshake::LastExit, ids::ServiceEpoch};
use rusqlite::params;

use crate::{not_written, queue::Writer};

/// 未处理错误时的退出码，`main.rs` 里照它退出。
pub const PANIC_EXIT_CODE: i32 = 101;

impl Writer {
    /// 记下这个进程开始了，并给上一个没有正常关闭的补上原因。
    pub fn begin_run(
        &mut self,
        epoch: ServiceEpoch,
        last: Option<&LastExit>,
    ) -> Result<(), ServiceError> {
        self.transaction(|write| {
            if let Some(last) = last {
                let ending = match last.code {
                    _ if last.unresponsive => "unresponsive",
                    Some(PANIC_EXIT_CODE) => "unhandled_error",
                    // 没有退出码，是被系统结束的。
                    None => "killed",
                    Some(_) => "unknown",
                };
                write
                    .execute(
                        // 它可能还没来得及记下自己开始过就没了，所以没有就补一行。
                        "INSERT INTO service_runs (epoch, ending, code) VALUES (?1, ?2, ?3)
                         ON CONFLICT DO UPDATE SET ending = excluded.ending, code = excluded.code
                         WHERE service_runs.ending IS NULL",
                        params![last.epoch.to_string(), ending, last.code],
                    )
                    .map_err(not_written)?;
            }
            write
                .execute(
                    "UPDATE service_runs SET ending = 'unknown' WHERE ending IS NULL",
                    [],
                )
                .map_err(not_written)?;
            write
                .execute(
                    "INSERT INTO service_runs (epoch) VALUES (?1)",
                    [epoch.to_string()],
                )
                .map_err(not_written)?;
            Ok(())
        })
    }

    /// 记下这个进程是正常关闭的。
    pub fn end_run(&mut self, epoch: ServiceEpoch) -> Result<(), ServiceError> {
        self.transaction(|write| {
            write
                .execute(
                    "UPDATE service_runs SET ending = 'normal', code = 0 WHERE epoch = ?1",
                    [epoch.to_string()],
                )
                .map_err(not_written)?;
            Ok(())
        })
    }
}
