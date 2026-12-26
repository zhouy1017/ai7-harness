//! 桌面壳：开窗口、拉起服务、转发消息。
//!
//! 壳不存数据，也不替服务回答业务问题。它管五件事：
//!
//! - 放行：页面只叫得动 [`app`] 里的几个命令；要转给服务的，先按协议的类型读一遍，
//!   操作表里没有的读不出来，就转不出去。
//! - 看护：服务没了或者没有回应，就重启一次，再不行就停下（[`shell`]）。它是怎么没的，
//!   告诉新的服务，由服务记下来。
//! - 照实回话：服务没了时还没有回音的写入，一律说“说不准”，由页面用原来的写入标识再问。
//! - 文件：编辑选了、拖进来哪一个，由壳告诉服务，页面冒充不了（[`files`]）。
//! - 关窗口和另存：先让页面把没交的文字交出去；服务用不了也能把文字存成文件。

pub mod app;
pub mod browser;
pub mod close;
pub mod copy;
pub mod files;
pub mod limits;
mod log;
pub mod place;
mod pulse;
mod service;
pub mod shell;
pub mod single;
