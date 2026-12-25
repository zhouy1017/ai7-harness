//! 开机要做的：打开本社库、记下开始、补投，上次没有正常关闭就核对一遍。

use std::{
    fs,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, ServiceEpoch},
    operation::{OperationEnd, OperationKind},
};
use ai7_store::{
    migrate::Stage,
    queue::{DataDir, Reader, Store},
    runs,
    shelf::Shelf,
    unreadable,
};

use crate::{
    books::Books,
    events::{Events, Running},
};

pub(crate) struct Opened {
    pub books: Arc<Books>,
    /// 上次没有正常关闭的话，要核对哪几本书。本社库总要核对，不在里面。
    pub to_check: Option<Vec<BookId>>,
}

/// 打开本社库，并记下这个进程开始了。
pub(crate) fn open(
    dir: Arc<DataDir>,
    epoch: ServiceEpoch,
    last: Option<runs::LastRun>,
    events: &Arc<Events>,
) -> Result<Opened, ServiceError> {
    let left = left_open(&dir);
    // `Shelf` 自己开库时不报进度，所以先开一次：要换格式的在这时换好，随后就关掉。
    upgrading(events, None, |on| dir.open_library(on)).map(drop)?;

    let clean = Arc::new(AtomicBool::new(last.is_none()));
    let known = clean.clone();
    let shelf = Shelf::open(dir, move |write| {
        let unexplained: bool = write
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM service_runs WHERE ending IS NULL)",
                [],
                |row| row.get(0),
            )
            .map_err(unreadable)?;
        known.fetch_and(!unexplained, Ordering::Relaxed);
        runs::begin(write, epoch, last.as_ref())
    });
    shelf.library().opened()?;
    let books = Arc::new(Books::new(shelf, events.clone()));
    deliver_waiting(&books.shelf);
    Ok(Opened {
        books,
        to_check: (!clean.load(Ordering::Relaxed)).then_some(left),
    })
}

/// 补投的位置：跨库的事上次没送完的，在接别的读写以前送完。
///
/// 现在还没有哪个操作会发跨库的事。第一个用到的任务在这里对每一对库调用 `ai7_store::relay::deliver`；
/// 送不成只记日志，不能因此打不开书目。
fn deliver_waiting(_: &Shelf) {}

/// 上次没有关好的书：正常关掉的，日志会并回库里，旁边没有日志文件，或者是空的。
fn left_open(dir: &DataDir) -> Vec<BookId> {
    let library = dir.library();
    let books = library.with_file_name("books");
    let Ok(files) = fs::read_dir(books) else {
        return Vec::new();
    };
    files
        .filter_map(|file| {
            let file = file.ok()?;
            let name = file.file_name().into_string().ok()?;
            let book = name.strip_suffix(".sqlite-wal")?.parse().ok()?;
            (file.metadata().ok()?.len() > 0).then_some(book)
        })
        .collect()
}

/// 打开一个库。要换成新格式的，边换边报进度。
pub(crate) fn upgrading<T>(
    events: &Arc<Events>,
    book: Option<BookId>,
    open: impl FnOnce(&mut dyn FnMut(Stage)) -> Result<T, ServiceError>,
) -> Result<T, ServiceError> {
    let mut running = None;
    // 抄副本、核副本、改格式、再核一遍，各算一份，每份都按库的页数算。
    let mut pages = 1;
    let opened = open(&mut |stage| {
        let running = running.get_or_insert_with(|| {
            let kind = OperationKind::UpgradeStore { book };
            Running::start(events.clone(), kind, None)
        });
        let done = match stage {
            Stage::Copying { done, total } => {
                pages = total.max(1);
                done
            }
            Stage::CopyWritten | Stage::CopyKept => pages.saturating_mul(2),
            Stage::Applied(_) => pages.saturating_mul(3),
            Stage::Checked | Stage::Committed => pages.saturating_mul(4),
        };
        running.progress(done, pages.saturating_mul(4));
    });
    if let Some(running) = running {
        running.end(opened.as_ref().map(drop).map_err(Clone::clone));
    }
    opened
}

/// 逐个核对有没有损坏：本社库，再是上次没有关好的书。库照常能用。要停就叫停它。
pub(crate) fn check(books: &Arc<Books>, events: &Arc<Events>, left: Vec<BookId>) {
    // 打不开的，用到它时自然会说，这里不管。
    if !check_one(books.shelf.library(), None, events) {
        return;
    }
    for book in left {
        let (tell, told) = std::sync::mpsc::channel();
        books.with(book, move |using| {
            let _ = tell.send(using);
        });
        let Ok(using) = told.recv().expect("开得成开不成都会说") else {
            continue;
        };
        if !check_one(&using.store(), Some(book), events) {
            return;
        }
    }
}

/// 返回还要不要接着核对下一个：被叫停了就不用了。
fn check_one(store: &Store, book: Option<BookId>, events: &Arc<Events>) -> bool {
    let Ok(reader) = store.read() else {
        return true;
    };
    let kind = OperationKind::CheckStore { book };
    let stop = reader.get_interrupt_handle();
    let running = Running::start(events.clone(), kind, Some(stop));
    // 说完了才还连接：叫停的办法要先扔掉，免得打断下一个借它的人。
    running.end(intact(&reader)) != OperationEnd::Cancelled
}

fn intact(reader: &Reader<'_>) -> Result<(), ServiceError> {
    let found: String = reader
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|error| {
            // 11 是内容损坏，26 是不像数据库。别的错误，比如磁盘读不了，不能说成损坏。
            let code = error
                .sqlite_error()
                .map(|error| error.extended_code.get() & 0xff);
            let unreadable = unreadable(error);
            match code {
                Some(11 | 26) => ServiceError {
                    detail: unreadable.detail,
                    ..damaged()
                },
                _ => unreadable,
            }
        })?;
    if found == "ok" {
        Ok(())
    } else {
        Err(damaged())
    }
}

fn damaged() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::Damaged).into()
}
