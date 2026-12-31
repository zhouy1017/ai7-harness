//! Word 导出的验收。核对用 [`reader`] 自己的读法，不用产品的导入器自证。

mod again;
mod away;
mod between;
mod book;
mod boxes;
pub mod dice;
mod edits;
mod hidden;
mod layers;
pub mod library;
pub mod make;
mod marks;
mod moved;
mod parted;
mod places;
mod quiet;
mod random;
pub mod reader;
mod refusals;
pub mod returned;
mod reworded;
mod rings;
mod round_trip;
pub mod said;
mod stuck;
pub mod sweep;
mod swept;
mod tables;
mod thrice;
mod toggle;
mod twins;
pub mod veils;
pub mod wrote;

pub use book::{AT, Book};

use std::{fs, path::PathBuf};

pub fn sample(path: &str) -> Vec<u8> {
    fs::read(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(path),
    )
    .unwrap()
}

pub fn book_id() -> ai7_protocol::ids::ImportId {
    "00000000-0000-4000-8000-000000000001".parse().unwrap()
}
