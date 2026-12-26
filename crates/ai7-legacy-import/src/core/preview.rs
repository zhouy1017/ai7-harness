//! 导入以前给编辑看的：要占多少磁盘，有多少书、稿件、标记，哪些会带、哪些不带和原因（FR-LIB-035）。
//!
//! 只读：新库里一个字也不写，旧库只抄库文件出来看，看完删掉。

use std::path::Path;

use ai7_protocol::ids::BookId;
use ai7_store::shelf::Shelf;
use serde::Serialize;

use super::{
    Alive, ImportError, Report, STAGE, Tally, check, house, map, old::Old, report::left_over, turn,
    wait,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PreviewLine {
    /// 旧表名。
    pub table: String,
    /// 会带的说是什么，不带的说为什么。
    pub what: String,
    /// 空的是不许诺条数：并进别处的、只摘几样的，实际带多少要看内容。
    pub count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preview {
    pub revision: i64,
    /// 这次会新建的书，和其中的稿件、标记。
    pub books: u64,
    pub manuscripts: u64,
    pub marks: u64,
    /// 新库里已经有的书，这次不动。
    pub books_present: u64,
    /// 在新版里删掉了的书，这次不再建。
    pub books_deleted: u64,
    /// 新库和原件副本一共要用的磁盘字节数。
    pub needed_bytes: u64,
    /// 现在的磁盘够不够。
    pub enough_room: bool,
    pub coming: Vec<PreviewLine>,
    pub staying: Vec<PreviewLine>,
}

pub fn preview(shelf: &Shelf, folder: &Path) -> Result<Preview, ImportError> {
    preview_watched(shelf, folder, &|| true)
}

/// 同 [`preview`]，做的中间问 `alive`，停下什么也不留。
pub fn preview_watched(
    shelf: &Shelf,
    folder: &Path,
    alive: Alive<'_>,
) -> Result<Preview, ImportError> {
    let turn = turn(shelf);
    let _running = wait(&turn, alive)?;
    let (old, needed_bytes) = Old::peek_watched(shelf.dir(), folder, alive)?;
    // 什么都还没导时的对账：要导的那几类总数就是会带的条数。
    let report = Report::build(&old, &Tally::new(STAGE))?;
    check(alive())?;
    let books = books(shelf, &old)?;
    let new = serde_json::to_string(&books.new).expect("旧号都能写成 JSON");
    let manuscripts = old.rows(
        "manuscripts",
        "WHERE role = 'primary' AND book_id IN (SELECT value FROM json_each(?1))
         GROUP BY book_id",
        [&new],
    )?;
    let marks = old.rows(
        "editorial_marks",
        "WHERE mark_id IN (SELECT mark_id FROM legacy_mark WHERE stage = 'core')
             AND book_id IN (SELECT value FROM json_each(?1))",
        [&new],
    )?;
    let mut preview = Preview {
        revision: old.revision,
        books: books.new.len() as u64,
        manuscripts: manuscripts.len() as u64,
        marks: marks.len() as u64,
        books_present: books.present,
        books_deleted: books.deleted,
        needed_bytes,
        enough_room: shelf.dir().check_room(needed_bytes).is_ok(),
        coming: Vec::new(),
        staying: Vec::new(),
    };
    // 有的书已经在新库里时，旧库的总数不再是这次会带的数。
    let all_new = books.present + books.deleted == 0;
    for one in report.categories {
        if one.total == 0 || one.action == "重建" {
            continue;
        }
        let mut line = PreviewLine {
            table: one.table.clone(),
            what: one.what.clone(),
            count: Some(one.total),
        };
        if one.stage != STAGE {
            line.what = one.kept.keys().next().cloned().unwrap_or_default();
            preview.staying.push(line);
            continue;
        }
        if none_coming(&old, &one.table, &one.action)? {
            line.what = left_over(&one.table).unwrap_or_default().to_owned();
            preview.staying.push(line);
            continue;
        }
        line.count = match one.table.as_str() {
            _ if one.action != "导入" => None,
            "books" => Some(preview.books),
            "manuscripts" => Some(preview.manuscripts),
            "editorial_marks" => Some(preview.marks),
            _ => line.count.filter(|_| all_new),
        };
        // 一本新书也没有，就不说书里的东西会带过来；数出来是零的也不列。
        if line.count != Some(0) && (preview.books > 0 || all_new) {
            preview.coming.push(line);
        }
    }
    Ok(preview)
}

/// 不读正文就能确定一条也不带的类别。
fn none_coming(old: &Old, table: &str, action: &str) -> Result<bool, ImportError> {
    Ok(match (table, action) {
        ("word_revision_sources", _) => true,
        // 自带的字表只有停用过、改过的才带。
        ("standard_tables", "并入") => {
            let touched = "origin = 'preinstalled' AND (enabled = 0 OR EXISTS (
                SELECT 1 FROM standard_table_versions AS v
                WHERE v.table_id = standard_tables.table_id AND v.ordinal > 1))";
            old.count(table, touched)? == 0
        }
        _ => false,
    })
}

/// 旧库里的书，照新库现在的样子分。
struct Books {
    /// 这次会建的，旧号。
    new: Vec<String>,
    present: u64,
    deleted: u64,
}

fn books(shelf: &Shelf, old: &Old) -> Result<Books, ImportError> {
    let mut found = Books {
        new: Vec::new(),
        present: 0,
        deleted: 0,
    };
    for row in old.rows("books", "", [])? {
        let (Some(old_id), Some(_), false) = (row.get("book_id"), row.get("title"), row.broken)
        else {
            continue;
        };
        let id: BookId = map::id(&old.source, "books", old_id);
        let finished = {
            let reader = shelf.library().read()?;
            let unit = format!("core/catalog:{old_id}");
            map::finished(&reader, &old.source, &unit)
                .map_err(ai7_store::unreadable)?
                .is_some()
        };
        match house::book_state(shelf, id)? {
            Some(_) => found.present += 1,
            None if finished || house::book_deleted(shelf, id)? => found.deleted += 1,
            None => found.new.push(old_id.to_owned()),
        }
    }
    Ok(found)
}
