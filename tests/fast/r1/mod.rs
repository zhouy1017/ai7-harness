//! R1 集成：凭据、备份、导入接进服务以后的样子。每个操作都有办成、取消、出错。
//!
//! 保险箱一律用内存假实现；旧库只用封存的样本，解到新目录里。

mod backup;
mod chain;
pub mod client;
mod credential;
mod legacy;
mod refresh;

use std::path::Path;

use ai7_protocol::error::{Cancelled, ErrorKind, ServiceError};
use ai7_store::migrate::{self, Format, LIBRARY, Target};

fn cancelled() -> ServiceError {
    ErrorKind::Cancelled(Cancelled::NothingWritten).into()
}

/// 做一个旧格式的本社库：打开它要换格式，占着写锁就能让服务停在“正在准备”。
pub fn old_format(dir: &Path) {
    const OLD: Format = Format {
        migrations: &[LIBRARY.migrations[0], LIBRARY.migrations[1]],
        ..LIBRARY
    };
    let target = Target {
        path: &dir.join("library.sqlite"),
        copies: &dir.join("copies"),
        low_water: 0,
    };
    drop(migrate::open(&target, &OLD, Some("本社库"), &mut |_| {}).unwrap());
}
