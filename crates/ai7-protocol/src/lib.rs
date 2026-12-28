//! 壳、前端和服务共用的消息、错误、标识和操作类型。
//!
//! 前端类型由 `tests/contract/` 生成到 `web/src/generated/`，改了协议要重新生成，命令见 `tests/contract/main.rs`。

#[cfg(test)]
use ai7_tests as _;

pub mod error;
pub mod exit;
pub mod fixed;
pub mod frame;
pub mod handshake;
pub mod ids;
pub mod initial;
pub mod message;
pub mod operation;
pub mod ops;
pub mod page;
pub mod position;
pub mod work;
pub mod write;

/// 协议版本。消息的形状有任何变化就加一，握手时两边必须相同。
pub const PROTOCOL_VERSION: u32 = 11;
