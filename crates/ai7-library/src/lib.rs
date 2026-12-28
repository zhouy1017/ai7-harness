//! 资料库原件、全文提取和本机检索。

#[cfg(test)]
use ai7_tests as _;
// 取字用（`extract`，T-526），索引和请求用（T-521）。
use encoding_rs as _;
use pdf_oxide as _;
use quick_xml as _;
use rusqlite as _;
use serde as _;
use serde_json as _;
use zip as _;

pub mod extract;
pub mod tables;
pub mod translate;
