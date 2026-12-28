//! 第四阶段各域的操作：资料、交付、规则、技能、学习、书系、返稿、核查、客户端、工作区。
//!
//! 和 `r3/` 一样先是空桩：找库、排队和回话已经接好，每一种都答“还没有做好”，不留下东西。
//! 分层的读有两个：`…_in_book` 读这本书自己的库，没有后缀的读本社库。

pub(crate) mod clients;
pub(crate) mod delivery;
pub(crate) mod documents;
pub(crate) mod evaluation;
pub(crate) mod factcheck;
pub(crate) mod inspect;
pub(crate) mod learning;
pub(crate) mod materials;
pub(crate) mod norms;
pub(crate) mod release;
pub(crate) mod returned;
pub(crate) mod review;
pub(crate) mod rules;
pub(crate) mod search;
pub(crate) mod series;
pub(crate) mod settings;
pub(crate) mod skills;
pub(crate) mod upkeep;
pub(crate) mod words;
pub(crate) mod workspace;

use ai7_protocol::error::{ErrorKind, NotImplemented, ServiceError};

fn stub<T>() -> Result<T, ServiceError> {
    Err(ErrorKind::NotImplemented(NotImplemented::Stub).into())
}
