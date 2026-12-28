//! 唯一的模型出口。

#[cfg(test)]
use ai7_tests as _;
// 收干净客户端起的进程用（`cli`，T-559）。
#[cfg(unix)]
use rustix as _;
#[cfg(windows)]
use windows_sys as _;

pub mod cli;
pub mod http;
pub mod probe;
pub mod profile;
pub mod send;
pub mod vault;
