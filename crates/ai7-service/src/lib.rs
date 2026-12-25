//! 服务进程：握手、通道、心跳和启动时的一次装配。
//!
//! [`serve`] 只认一对读写口，正式程序里是标准输入输出，测试里是内存管道。
//!
//! - 收到一条就处理一条，从不在这里等业务：心跳当场回，读各走各的线程，写按到达先后交给那个库唯一的写线程。
//! - 超时和取消只停这一个请求。写入还在排队才停得下来；已经动手的一定做完，照实回回执。
//! - 打开库可能要换格式，要好几分钟。这期间照常握手、回心跳、报进度，等着的请求不算超时。
//! - 对方断开就是关闭：不再接新的，正在读的停下，把已接下的写入做完，记下“正常关闭”。
//! - 别的结局来不及自己记，由壳在下次握手时说明，见 `connection.rs` 的 `last_run`。

#[cfg(test)]
use ai7_tests as _;

mod act;
mod activity;
mod backup;
mod books;
mod connection;
mod counts;
mod events;
mod files;
mod legacy;
pub mod log;
mod machine;
mod reads;
mod startup;
mod trial;
mod writes;

pub use activity::Activity;
pub use ai7_store::queue::DataDirError;
pub use connection::{Options, Stopped, serve};
pub use legacy::default_old_libraries;
pub use trial::Trial;
