//! 第三阶段各域的操作：任务、审阅、文档、改写和提问、规则、设置。
//!
//! 现在都是空桩。找库、排队和回话已经接好，每一种都答“还没有做好”，读不到东西，也写不下东西。
//! 哪一域做好了，就在它自己的文件里把 [`stub`] 换成真的，别处不用动。

pub(crate) mod asides;
pub(crate) mod documents;
pub(crate) mod findings;
pub(crate) mod review;
pub(crate) mod rules;
pub(crate) mod settings;
pub(crate) mod tasks;
pub(crate) mod usage;

use ai7_protocol::error::{ErrorKind, NotImplemented, ServiceError};

fn stub<T>() -> Result<T, ServiceError> {
    Err(ErrorKind::NotImplemented(NotImplemented::Stub).into())
}
