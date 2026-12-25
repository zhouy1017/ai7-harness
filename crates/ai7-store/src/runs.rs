//! 每个服务进程怎么开始、怎么结束的，记在本社库。只记原因和退出码，没有稿件文字。

use ai7_protocol::{error::ServiceError, handshake::LastExit, ids::ServiceEpoch};
use rusqlite::params;

use crate::{not_written, queue::Write};

/// 未处理错误时的退出码，`main.rs` 里照它退出。
pub const PANIC_EXIT_CODE: i32 = 101;

/// 记下这个进程开始了，并给上一个没有正常关闭的补上原因。
pub fn begin(
    write: &mut Write<'_>,
    epoch: ServiceEpoch,
    last: Option<&LastExit>,
) -> Result<(), ServiceError> {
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
pub fn end(write: &mut Write<'_>, epoch: ServiceEpoch) -> Result<(), ServiceError> {
    write
        .execute(
            "UPDATE service_runs SET ending = 'normal', code = 0 WHERE epoch = ?1",
            [epoch.to_string()],
        )
        .map(drop)
        .map_err(not_written)
}
