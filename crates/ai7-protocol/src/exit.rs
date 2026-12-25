//! 服务自己退出时用的码。
//!
//! 别的码都不是它自己给的，是系统或者别的程序把它结束了：Windows 上被结束的进程也有退出码，
//! 任务管理器给的是 1，内存访问出错是一个很大的负数。所以这里不用 1。

pub const NORMAL: i32 = 0;
/// 启动的参数不对。
pub const USAGE: i32 = 2;
/// 两边版本不同，拒绝了对方。
pub const REFUSED: i32 = 3;
/// 数据目录正被另一个服务用着。
pub const DATA_DIR_IN_USE: i32 = 4;
/// 数据目录用不了。
pub const DATA_DIR_UNUSABLE: i32 = 5;
/// 收到了读不懂的内容，或者通道读写出错。
pub const CHANNEL_BROKEN: i32 = 6;
/// 出了没处理的错误。
pub const UNHANDLED_ERROR: i32 = 101;

/// 是不是服务自己退出的。
pub fn is_own(code: i32) -> bool {
    matches!(code, NORMAL | USAGE..=CHANNEL_BROKEN | UNHANDLED_ERROR)
}
