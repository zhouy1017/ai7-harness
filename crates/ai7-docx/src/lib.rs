//! Word 文件与中间结构互转。不依赖数据库。

#[cfg(test)]
use ai7_tests as _;

pub mod export;
pub mod import;
pub mod model;
