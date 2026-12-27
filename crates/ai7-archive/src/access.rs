//! 谁能读档案。普通模式里没有任何页面或入口显示它的内容（ADR 0011 第 2 条、NFR-UX-03）。
//!
//! 读档案内容的函数都要一张 [`Reading`]。它只有两种做法：给模型干活的工单，或者开发者模式开着。
//! 普通模式下两样都没有。读出来的东西包在 [`Held`] 里：它不能序列化，放不进发给前端的消息、导出和
//! 交付包；打印出来只有一个占位，进不了日志。
//!
//! 外面造不出 [`Reading`]：
//!
//! ```compile_fail,E0451
//! let reading = ai7_archive::Reading { _private: () };
//! ```
//!
//! 读出来的不能序列化：
//!
//! ```compile_fail,E0277
//! fn send(held: &ai7_archive::Held<Vec<String>>) -> String {
//!     serde_json::to_string(held).unwrap()
//! }
//! ```
//!
//! 同样的写法，换成普通的值是编得过的：
//!
//! ```
//! fn send(held: &Vec<String>) -> String {
//!     serde_json::to_string(held).unwrap()
//! }
//! assert_eq!(send(&Vec::new()), "[]");
//! ```

use std::fmt;

use ai7_protocol::work::order::WorkOrder;

/// 读档案内容的凭据。
#[derive(Debug)]
pub struct Reading {
    _private: (),
}

impl Reading {
    /// 给模型干的一张工单。内容只拿去组这张单的请求。
    pub fn for_step(_order: &WorkOrder) -> Self {
        Self { _private: () }
    }

    /// 开发者模式下的只读查看。没开的给不出。
    pub fn developer(developer_mode: bool) -> Option<Self> {
        developer_mode.then_some(Self { _private: () })
    }
}

/// 档案里读出来的内容。
pub struct Held<T>(T);

impl<T> Held<T> {
    pub(crate) fn new(content: T) -> Self {
        Self(content)
    }

    /// 只拿去组给模型的请求，或者给开发者看。
    pub fn get(&self) -> &T {
        &self.0
    }
}

impl<T> fmt::Debug for Held<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Held(档案内容)")
    }
}
