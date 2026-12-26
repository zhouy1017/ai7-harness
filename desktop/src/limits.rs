//! 心跳、重启和关闭的数值。都是初值，由 R0 实测校准（ADR 0005 第 13 条）。

use std::time::Duration;

#[derive(Debug, Clone)]
pub struct Limits {
    /// 从启动到握手最多等多久。这时服务可能在等杀毒软件放开文件、接着换完上次没换完的库，还不会答心跳。
    /// 要比 `restart_window` 短，不然起不来的服务会一直重启下去。
    pub start_within: Duration,
    /// 隔多久问一次服务还在不在。
    pub heartbeat_every: Duration,
    /// 连续几次没有回应，就当它挂死，结束它。
    pub heartbeats_lost: u32,
    /// 自动重启过一次以后，这段时间里又没了，就不再重启。
    pub restart_window: Duration,
    /// 关闭时最多等服务收尾多久；页面没有回应时，再点一次关闭要隔多久才直接关。
    pub close_grace: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            start_within: Duration::from_secs(30),
            heartbeat_every: Duration::from_secs(2),
            heartbeats_lost: 5,
            restart_window: Duration::from_secs(60),
            close_grace: Duration::from_secs(5),
        }
    }
}
