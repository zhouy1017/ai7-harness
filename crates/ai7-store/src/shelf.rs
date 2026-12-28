//! 本社库加上打开着的各本书，建书的顺序，和换库的入口。
//!
//! 建书跨两个库，还有库外的文件，没有一个事务管得住，靠先后次序：
//!
//! 1. 本社库登记“准备中”，连同要用的 Word 原件的摘要。
//! 2. 书库先写进临时文件，建表、填内容、核完整、写稳。
//! 3. Word 原件抄进临时文件，核摘要、写稳、换名。
//! 4. 书库换成正式的名字。
//! 5. 本社库把“准备中”改成“建好了”，书目里才看得见它。
//!
//! 书库的正式名字在第 4 步才出现，所以重新打开时看它在不在：在，前面都做完了，补上第 5 步；
//! 不在，把临时文件和登记都清掉，当作没有建过。

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

use ai7_protocol::{
    error::{ErrorKind, OutcomeUnknown, ServiceError, ServiceInterrupted, StorageFailed},
    ids::BookId,
    message::Area,
};
use rusqlite::params;

use crate::{
    digest::Hash,
    files,
    migrate::{self, Stage},
    not_written, parse,
    queue::{DataDir, Store, Write, Writer},
    restore::or_in_use,
    switch::{Switching, What},
    unreadable,
};

/// 建书走到了哪一步。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Making {
    Registered,
    /// 书库的临时文件写稳了。
    BookWritten,
    /// Word 原件放好了。没有原件的书也会走到。
    OriginalPlaced,
    BookPlaced,
    Published,
}

pub struct Shelf {
    dir: Arc<DataDir>,
    library: Store,
    /// 打开着的各本书。整个关掉以后是 `None`，不再打开。
    books: Mutex<Option<HashMap<BookId, Arc<Store>>>>,
    /// 只换这一本，换到一半：换不完，也退不回去。换库的标记还在，下次占住数据目录时会接着换完，
    /// 这以前再写进去的字都会被换走，所以不再打开它。
    half_switched: Arc<OnceLock<BookId>>,
    /// 正在建本社那一本。
    pub(crate) house: Mutex<()>,
}

impl Shelf {
    /// 开始打开本社库，马上返回，用 [`library`](Self::library) 时才等。
    ///
    /// 上次没建完的书先收拾好，再做 `first`，然后才接别的读写。
    pub fn open(
        dir: Arc<DataDir>,
        first: impl FnOnce(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
    ) -> Self {
        let place = dir.clone();
        let library = Store::start(dir.library(), move || {
            let mut writer = place.open_library(&mut |_| {})?;
            recover(&place, &mut writer)?;
            writer.transaction(first)?;
            Ok(writer)
        });
        Self {
            dir,
            library,
            books: Mutex::new(Some(HashMap::new())),
            half_switched: Arc::default(),
            house: Mutex::default(),
        }
    }

    pub fn dir(&self) -> &Arc<DataDir> {
        &self.dir
    }

    pub fn library(&self) -> &Store {
        &self.library
    }

    /// 一本书的库。没开就开始打开，马上返回；上次没开成的、已经关掉的，重新打开。
    pub fn book(&self, book: BookId) -> Arc<Store> {
        self.open_book(book, |_| {})
    }

    /// 和 [`book`](Self::book) 一样，打开时要换成新格式的，进度从 `upgrading` 报出来。打开完了、或者早就开着，
    /// 它就被丢掉。
    ///
    /// 要看进度也从这里开，不另开一条连接：换这本书以前要等到没有人开着它，不经过这里的等不到。
    pub fn open_book(
        &self,
        book: BookId,
        upgrading: impl FnMut(Stage) + Send + 'static,
    ) -> Arc<Store> {
        let mut books = self.books.lock().unwrap();
        let open = books.as_ref().and_then(|books| books.get(&book));
        if let Some(open) = open.filter(|open| !open.cannot_open() && !open.closed()) {
            return open.clone();
        }
        self.reopen(&mut books, book, |_| Ok(()), upgrading)
    }

    /// 用 `incoming/` 里备好的那一份换掉这本书的库，再打开。马上返回，换没换成看
    /// [`Store::opened`]：没换成的，下次用这本书时打开的还是原来的。
    ///
    /// 已经排上的写入先做完，正在读的先读完。后来的读写都落在返回的这个库上，等它换好才做。
    /// 手里还留着旧的 [`Store`] 的，会被告知没有写，重新从 [`book`](Self::book) 拿。
    /// 报“结果不明”的是换到了一半，这本书不再打开，见 [`must_restart`](Self::must_restart)。
    pub fn replace_book(
        &self,
        book: BookId,
        on: impl FnMut(Switching) + Send + 'static,
    ) -> Arc<Store> {
        self.replace_book_if(book, || Ok(()), on, |_| {})
    }

    /// 和 [`replace_book`](Self::replace_book) 一样，关掉原来的以后、换以前先做 `ready`：这时没有人在写，
    /// 该最后核对的放在这里，它报错就不换。换上来的是旧格式时，打开要升级，进度从 `upgrading` 报出来。
    pub fn replace_book_if(
        &self,
        book: BookId,
        ready: impl FnOnce() -> Result<(), ServiceError> + Send + 'static,
        mut on: impl FnMut(Switching) + Send + 'static,
        upgrading: impl FnMut(Stage) + Send + 'static,
    ) -> Arc<Store> {
        let mut books = self.books.lock().unwrap();
        let half_switched = self.half_switched.clone();
        let between = move |dir: &DataDir| {
            ready()?;
            dir.switch(What::Book(book), &mut on).inspect_err(|error| {
                // 要在有人知道没换成以前记下，不然那一刻又会把原来的打开。
                if matches!(error.kind, ErrorKind::OutcomeUnknown(_)) {
                    let _ = half_switched.set(book);
                }
            })
        };
        self.reopen(&mut books, book, between, upgrading)
    }

    /// 关掉这本书现在开着的，做完 `between` 再打开。关和换都在新库的写线程里做，不耽误别的书。
    fn reopen(
        &self,
        books: &mut Option<HashMap<BookId, Arc<Store>>>,
        book: BookId,
        between: impl FnOnce(&DataDir) -> Result<(), ServiceError> + Send + 'static,
        mut upgrading: impl FnMut(Stage) + Send + 'static,
    ) -> Arc<Store> {
        let dir = self.dir.clone();
        let stopped = self.half_switched.get() == Some(&book);
        let Some(books) = books.as_mut().filter(|_| !stopped) else {
            return Arc::new(Store::start(dir.book(book), || {
                Err(ErrorKind::ServiceInterrupted(ServiceInterrupted::NothingWritten).into())
            }));
        };
        let old = books.remove(&book);
        let store = Arc::new(Store::start(dir.book(book), move || {
            if let Some(old) = old {
                old.close_for_good()?;
            }
            between(&dir)?;
            // 正被别的程序占着的要说清：说成读不出来，编辑会去拿旧备份换掉它。
            dir.open_book(book, &mut upgrading)
                .map_err(|error| or_in_use(&dir.book(book), error))
        }));
        books.insert(book, store.clone());
        store
    }

    /// 建一本书，次序见本模块开头。
    ///
    /// `register` 在本社库里加这本书的 `books` 一行，状态留着“准备中”；`fill` 往书库里写内容。
    /// `original` 是 Word 原件，没有就不存。中途出错会当场清掉，用同一个号再建一次就是从头来。
    /// 同一本不能两处同时建。
    pub fn create_book(
        &self,
        book: BookId,
        original: Option<&Path>,
        register: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
        fill: impl FnOnce(&mut Write<'_>) -> Result<(), ServiceError>,
        on: &mut dyn FnMut(Making),
    ) -> Result<(), ServiceError> {
        let hash = original
            .map(files::hash)
            .transpose()
            .map_err(|error| ServiceError {
                detail: files::failed(error).detail,
                ..ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
            })?;
        let dir = self.dir.clone();
        self.library.run(move |write| {
            // 上次建它没有成，当场又没能清掉的：书目里没有列过它，清掉从头来。
            let left = write
                .prepare("SELECT 1 FROM books WHERE id = ?1 AND state = 'preparing'")
                .and_then(|mut query| query.exists([book.to_string()]))
                .map_err(not_written)?;
            if left {
                abandon(&dir, write, book)?;
            }
            register(write)?;
            if let Some(hash) = &hash {
                write
                    .execute(
                        "INSERT INTO original_uses (original, book) VALUES (?1, ?2)",
                        params![hash, book.to_string()],
                    )
                    .map_err(not_written)?;
            }
            Ok(())
        })?;
        on(Making::Registered);

        let placed = self.place_files(book, original.zip(hash), fill, on);
        placed.map_err(|error| self.give_up(book, error))?;
        let published = self.library.finish(move |write| publish(write, book));
        published.map_err(|error| match error.kind {
            // 说不准写没写成的，书可能已经列出来了，不能删它的文件。没有列出来的，下次打开时补上。
            ErrorKind::OutcomeUnknown(_) => error,
            _ => self.give_up(book, error),
        })?;
        on(Making::Published);
        Ok(())
    }

    /// 没有建成的，当场清掉，再照 `error` 报。
    fn give_up(&self, book: BookId, error: ServiceError) -> ServiceError {
        let dir = self.dir.clone();
        let cleaned = self.library.finish(move |write| abandon(&dir, write, book));
        // 本社库这时写不进去，登记就下次打开时再清。书库的文件要先删：留着它，下次打开会当成建好了，
        // 编辑却以为没有建成，已经另建了一本。整套库这时已经换过的，那里的同一本是恢复回来的，不能动。
        let path = self.dir.book(book);
        if cleaned.is_err() && !self.closed() && files::remove(&path).is_err() && path.is_file() {
            // 两样都清不掉：下次打开时会列出来，不能说没有建成。
            return ServiceError {
                detail: error.detail,
                ..ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt).into()
            };
        }
        error
    }

    fn place_files(
        &self,
        book: BookId,
        original: Option<(&Path, Hash)>,
        fill: impl FnOnce(&mut Write<'_>) -> Result<(), ServiceError>,
        on: &mut dyn FnMut(Making),
    ) -> Result<(), ServiceError> {
        let path = self.dir.book(book);
        let temporary = temporary(&path);
        make_parent(&path)?;
        let id = book.to_string();
        let mut writer =
            self.dir
                .open_writer(&temporary, &migrate::BOOK, Some(&id), &mut |_: Stage| {})?;
        writer.transaction(|write| {
            fill(write)?;
            migrate::check(write).map_err(not_written)
        })?;
        // 关掉时日志并回库里，只剩一个文件。
        writer.close()?;
        files::sync(&temporary).map_err(files::failed)?;
        on(Making::BookWritten);

        if let Some((from, hash)) = original {
            self.keep_original(from, &hash)?;
        }
        on(Making::OriginalPlaced);

        files::put_in_place(&temporary, &path).map_err(files::failed)?;
        on(Making::BookPlaced);
        Ok(())
    }

    /// 存一份 Word 原件。同样内容的已经有了，就不再存。要先在 `original_uses` 里登记。
    pub fn keep_original(&self, from: &Path, hash: &Hash) -> Result<(), ServiceError> {
        let kept = self.dir.original(hash);
        if files::hash(&kept).is_ok_and(|found| found == *hash) {
            return Ok(());
        }
        let size = fs::metadata(from).map_err(files::failed)?.len();
        self.dir.check_room(size)?;
        make_parent(&kept)?;
        let temporary = temporary(&kept);
        let copied = files::copy_checked(from, &temporary).map_err(files::failed)?;
        if copied != *hash {
            // 登记以后原来的文件又变了。
            let _ = files::remove(&temporary);
            return Err(files::failed(std::io::ErrorKind::InvalidData.into()));
        }
        files::put_in_place(&temporary, &kept).map_err(files::failed)
    }

    /// 把排着的写入都做完，关掉各本书，做完 `last` 再关本社库。
    pub fn close(
        &self,
        last: impl Fn(&mut Write<'_>) -> Result<(), ServiceError> + Send + 'static,
    ) -> Result<(), ServiceError> {
        let books = self.books.lock().unwrap().take().unwrap_or_default();
        books.values().for_each(|book| book.close());
        let done = self.library.finish(last);
        self.library.close();
        done
    }

    /// 全部关掉，把 `incoming/` 里备好的本社库和全部书库一起换上来。
    ///
    /// 成不成，这个 `Shelf` 都不能再用，要重新 [`open`](Self::open)：报“没有写成”时打开的还是原来的一套。
    /// 换到一半断了，下次占住数据目录时接着换完，所以要么全旧，要么全新。
    /// `originals/` 不换：同样内容同样名字，先把缺的放进去就行。
    pub fn replace_all(&self, on: &mut dyn FnMut(Switching)) -> Result<(), ServiceError> {
        self.replace_all_if(|| Ok(()), on)
    }

    /// 和 [`replace_all`](Self::replace_all) 一样，全部关掉以后、换以前先做 `ready`：这时没有人在写，
    /// 该从现在的库抄走的、该最后核对的，都放在这里。它报错就不换。
    pub fn replace_all_if(
        &self,
        ready: impl FnOnce() -> Result<(), ServiceError>,
        on: &mut dyn FnMut(Switching),
    ) -> Result<(), ServiceError> {
        let books = self.books.lock().unwrap().take().unwrap_or_default();
        for book in books.values() {
            book.close_for_good()?;
        }
        self.library.close_for_good()?;
        ready()?;
        self.dir.switch(What::Everything, on)
    }

    /// 整个关掉了：整套换过，或者换到一半。
    pub fn closed(&self) -> bool {
        self.books.lock().unwrap().is_none()
    }

    /// 要重启服务：整个关掉了，或者只换一本、换到了一半。后一种别的书还开着，照常关好再走。
    pub fn must_restart(&self) -> bool {
        self.closed() || self.half_switched.get().is_some()
    }
}

/// 上次没建完的书：能续的续上，不能续的清掉。
fn recover(dir: &DataDir, library: &mut Writer) -> Result<(), ServiceError> {
    let preparing: Vec<String> = library.transaction(|write| {
        write
            .prepare("SELECT id FROM books WHERE state = 'preparing'")
            .and_then(|mut query| query.query_map([], |row| row.get(0))?.collect())
            .map_err(unreadable)
    })?;
    for book in preparing {
        let book = parse(&book)?;
        // 收拾不了（比如文件正被别的程序占着）就留到下次，不能因此打不开书目。它没有列出来。
        let _ = library.transaction(|write| {
            if dir.book(book).exists() {
                publish(write, book)
            } else {
                abandon(dir, write, book)
            }
        });
    }
    Ok(())
}

pub(crate) fn publish(write: &mut Write<'_>, book: BookId) -> Result<(), ServiceError> {
    if book == BookId::HOUSE {
        // 书目里不列它，也就没有变。
        return write
            .execute(
                "UPDATE books SET state = 'house' WHERE id = ?1",
                [book.to_string()],
            )
            .map(drop)
            .map_err(not_written);
    }
    write
        .execute(
            "UPDATE books SET state = 'ready' WHERE id = ?1",
            [book.to_string()],
        )
        .map_err(not_written)?;
    write.touch(None, Area::Catalog)
}

/// 先删文件再删登记：删到一半断了，下次还知道要删什么。只有这本书在用的原件也删。
fn abandon(dir: &DataDir, write: &mut Write<'_>, book: BookId) -> Result<(), ServiceError> {
    let id = book.to_string();
    let originals: Vec<Hash> = write
        .prepare("SELECT original FROM original_uses WHERE book = ?1")
        .and_then(|mut query| query.query_map([&id], |row| row.get(0))?.collect())
        .map_err(not_written)?;
    for original in originals {
        let kept = dir.original(&original);
        files::remove(&temporary(&kept)).map_err(files::failed)?;
        let shared = write
            .prepare(
                "SELECT 1 FROM original_uses WHERE original = ?1 AND book <> ?2
                 UNION ALL SELECT 1 FROM standard_versions WHERE original = ?1
                 UNION ALL SELECT 1 FROM materials WHERE original = ?1",
            )
            .and_then(|mut query| query.exists(params![original, id]))
            .map_err(not_written)?;
        if !shared {
            files::remove(&kept).map_err(files::failed)?;
        }
    }
    let path = dir.book(book);
    let temporary = temporary(&path);
    for left in ["-wal", "-shm", "-journal", ""] {
        let mut name = temporary.clone().into_os_string();
        name.push(left);
        files::remove(Path::new(&name)).map_err(files::failed)?;
    }
    // 换名以后没落稳目录这类错误，正式的名字可能已经在了。
    files::remove(&path).map_err(files::failed)?;
    write
        .execute("DELETE FROM books WHERE id = ?1", [&id])
        .map(drop)
        .map_err(not_written)
}

fn temporary(path: &Path) -> PathBuf {
    path.with_extension("new")
}

fn make_parent(path: &Path) -> Result<(), ServiceError> {
    let parent = path.parent().expect("一定在数据目录里");
    if parent.exists() {
        return Ok(());
    }
    fs::create_dir_all(parent)
        .and_then(|()| files::sync_dir(parent.parent().expect("数据目录也有上级")))
        .map_err(files::failed)
}
