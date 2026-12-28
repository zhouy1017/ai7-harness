//! 从备份恢复和合并：半路被杀、停下、盘满、包坏了、合并的各种撞车。书稿都是自拟的。
//!
//! 强杀和随机改动在这里留几个代表，逐步的、多轮的和大库的计时在 `tests/extended/restore/`。

mod bodies;
mod held;
mod kill;
mod merging;
mod random;
mod restoring;
mod support;
mod undoing;

pub use support::*;
