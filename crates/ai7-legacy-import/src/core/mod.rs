//! 第一批：书、稿件、标记和处置，还有本书简报、规则、字表和模型设置。
//!
//! 从 [`import`] 用起。旧库的原件只读不开：整个目录抄进数据目录的 `legacy/`，打开的是另抄的一份，
//! 所以旧目录里一个字节也不会变。
//!
//! 重来靠两样：一本书连同它的稿次、标记和规则在一个事务里写；每一条旧记录写过就记进对照表
//! （[`map`]）。写过的不再写，编辑在新库里改过的自然不会被盖掉。
//!
//! 后面两批接着用：[`map`] 定编号、记对照，[`report`] 记数，[`old`] 读旧库。

mod book;
mod error;
mod house;
pub mod map;
pub mod old;
mod preview;
pub mod report;

use std::{
    path::Path,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};
use ai7_store::{
    history,
    queue::{Store, Write},
    shelf::Shelf,
};

pub use error::ImportError;
pub use preview::{Preview, PreviewLine, preview};
pub use report::{Category, Report, Tally};

/// 这一批在对照表和数目里用的阶段名，和 `docs/0.9/legacy-map/tables.tsv` 一致。
const STAGE: &str = "core";

/// 导入和预览一个一个做：两个同时做会互相删掉临时目录，也会抢着写同一本书。
fn one_at_a_time() -> MutexGuard<'static, ()> {
    static RUNNING: Mutex<()> = Mutex::new(());
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 这个旧库上次整个导完时记的记号。
const DONE: &str = "core/done";

/// 导到了哪一步。给界面显示进度，测试也在这些地方打断。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// 旧库原件抄好了。
    Preserved,
    /// 本社一层的规则、字表和设置写好了。
    HouseWritten,
    /// 第几本书的事务正要提交，内容都写进去了但还没有算数。
    BookFilled(u32),
    /// 第几本书建好了，书目上的作者、时间还没写。
    BookWritten(u32),
    /// 第几本书整个导完了。
    BookDone(u32),
}

/// 把 `folder` 里的旧库导进来。`folder` 是旧版的数据目录，里面有 `store/ai7.sqlite`。
///
/// 中途出错或被取消，再叫一次就接着做，结果和一次做完相同。
pub fn import(shelf: &Shelf, folder: &Path) -> Result<Report, ImportError> {
    import_with(shelf, folder, &mut |_| true)
}

/// 同 [`import`]，每走到一步问一声 `go_on`，回 `false` 就停下。
pub fn import_with(
    shelf: &Shelf,
    folder: &Path,
    go_on: &mut dyn FnMut(Step) -> bool,
) -> Result<Report, ImportError> {
    let _running = one_at_a_time();
    shelf.library().opened()?;
    let old = old::Old::open(shelf.dir(), folder)?;
    check(go_on(Step::Preserved))?;

    let mut tally = Tally::new(STAGE);
    house::register(shelf, &old)?;
    // 整个导完过、旧版后来又变了：这时对不上的多半是新增的。
    let finished = {
        let reader = shelf.library().read()?;
        map::finished(&reader, &old.source, DONE).map_err(ai7_store::unreadable)?
    };
    let reused = finished.is_some_and(|done| !done.noted(&old.snapshot));
    tally.add(house::import(shelf, &old)?);
    check(go_on(Step::HouseWritten))?;

    let books = old.rows("books", "ORDER BY created_at, book_id", [])?;
    for (nth, row) in (1..).zip(&books) {
        book::import(shelf, &old, row, nth, go_on, &mut tally)?;
    }
    // 本社库和每一个带过来的书库各记一次。
    note_copy(shelf.library())?;
    for book in house::imported_books(shelf, &old.source)? {
        note_copy(&book_store(shelf, book))?;
    }
    let report = Report::build(&old, &tally, reused)?;
    let (source, snapshot) = (old.source.clone(), old.snapshot.clone());
    shelf.library().run(move |write| {
        let mut done = Tally::new(STAGE);
        done.note(&snapshot, 1);
        map::finish(write, &source, DONE, &done)
    })?;
    Ok(report)
}

fn check(go_on: bool) -> Result<(), ImportError> {
    if go_on {
        Ok(())
    } else {
        Err(ImportError::cancelled())
    }
}

/// 3.5 节：旧库导完记一次，以后清理来历时靠它。
fn note_copy(store: &Store) -> Result<(), ServiceError> {
    store.finish(|write| {
        history::last_seq(write)
            .and_then(|seq| history::note_copy(write, seq))
            .map_err(ai7_store::not_written)
    })
}

/// 写一条记录，写不进去只丢这一条。返回写没写成。
///
/// 只有这条记录自己的毛病才丢这一条；磁盘满、读写失败照常报上去，整个中止。
fn attempt(
    write: &mut Write<'_>,
    one: impl FnOnce(&mut Write<'_>) -> Result<(), ServiceError>,
) -> Result<bool, ServiceError> {
    write
        .execute_batch("SAVEPOINT item")
        .map_err(ai7_store::not_written)?;
    match one(write) {
        Ok(()) => {
            write
                .execute_batch("RELEASE item")
                .map_err(ai7_store::not_written)?;
            Ok(true)
        }
        Err(error) if write.is_autocommit() || !about_the_record(&error) => Err(error),
        Err(_) => {
            write
                .execute_batch("ROLLBACK TO item; RELEASE item")
                .map_err(ai7_store::not_written)?;
            Ok(false)
        }
    }
}

/// 按错误的类别分：不合约束、值太大、类型不对，是这条记录的事；别的数据库错误和磁盘不够不是。
fn about_the_record(error: &ServiceError) -> bool {
    // SQLITE_ERROR、TOOBIG、CONSTRAINT、MISMATCH、RANGE。
    match error::sqlite_code(error) {
        Some(code) => matches!(code, 1 | 18 | 19 | 20 | 25),
        None => !matches!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::DiskLow { .. })
        ),
    }
}

/// 这个库的“规则和本书简报”“标记”这类分区现在的版本，写接口要它当依据。
fn base(
    write: &Write<'_>,
    area: ai7_protocol::message::Area,
) -> Result<ai7_protocol::message::DataVersion, ServiceError> {
    ai7_store::queue::version(write, None, area)
}

fn book_store(shelf: &Shelf, book: ai7_protocol::ids::BookId) -> Arc<Store> {
    shelf.book(book)
}
