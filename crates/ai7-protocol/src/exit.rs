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
/// 恢复或者合并换过了库，请壳马上再启动一次服务。不是出错，不算连续崩溃。
pub const RESTART: i32 = 7;
/// 出了没处理的错误。
pub const UNHANDLED_ERROR: i32 = 101;

/// 是不是服务自己退出的。
pub fn is_own(code: i32) -> bool {
    matches!(code, NORMAL | USAGE..=RESTART | UNHANDLED_ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每一个自己的码都认得，系统和别的程序给的都不认。
    #[test]
    fn only_its_own_codes_count_as_its_own() {
        for code in [
            NORMAL,
            USAGE,
            REFUSED,
            DATA_DIR_IN_USE,
            DATA_DIR_UNUSABLE,
            CHANNEL_BROKEN,
            RESTART,
            UNHANDLED_ERROR,
        ] {
            assert!(is_own(code), "{code}");
        }
        for code in [1, 8, 100, -1, -1_073_741_819] {
            assert!(!is_own(code), "{code}");
        }
    }
}
