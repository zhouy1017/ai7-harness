//! 导入以前给编辑看的：要占多少磁盘，有多少书、稿件、标记，哪些会带、哪些不带和原因（FR-LIB-035）。
//!
//! 只读：新库里一个字也不写，旧库只抄库文件出来看，看完删掉。

use std::path::Path;

use ai7_store::shelf::Shelf;
use serde::Serialize;

use super::{ImportError, Report, STAGE, Tally, old::Old, one_at_a_time};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PreviewLine {
    /// 旧表名。
    pub table: String,
    /// 会带的说是什么，不带的说为什么。
    pub what: String,
    pub count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preview {
    pub revision: i64,
    pub books: u64,
    pub manuscripts: u64,
    pub marks: u64,
    /// 新库和原件副本一共要用的磁盘字节数。
    pub needed_bytes: u64,
    /// 现在的磁盘够不够。
    pub enough_room: bool,
    pub coming: Vec<PreviewLine>,
    pub staying: Vec<PreviewLine>,
}

pub fn preview(shelf: &Shelf, folder: &Path) -> Result<Preview, ImportError> {
    let _running = one_at_a_time();
    let (old, needed_bytes) = Old::peek(shelf.dir(), folder)?;
    // 什么都还没导时的对账：要导的那几类总数就是会带的条数。
    let report = Report::build(&old, &Tally::new(STAGE), false)?;
    let mut preview = Preview {
        revision: old.revision,
        books: 0,
        manuscripts: 0,
        marks: 0,
        needed_bytes,
        enough_room: shelf.dir().check_room(needed_bytes).is_ok(),
        coming: Vec::new(),
        staying: Vec::new(),
    };
    for one in report.categories {
        if one.total == 0 || one.action == "重建" {
            continue;
        }
        let comes = one.stage == STAGE;
        if comes && one.action == "导入" {
            match one.table.as_str() {
                "books" => preview.books = one.total,
                "manuscripts" => preview.manuscripts = one.total,
                "editorial_marks" => preview.marks = one.total,
                _ => {}
            }
        }
        let line = |what: String| PreviewLine {
            table: one.table.clone(),
            what,
            count: one.total,
        };
        if comes {
            preview.coming.push(line(one.what.clone()));
        } else {
            let why = one.kept.keys().next().cloned().unwrap_or_default();
            preview.staying.push(line(why));
        }
    }
    Ok(preview)
}
