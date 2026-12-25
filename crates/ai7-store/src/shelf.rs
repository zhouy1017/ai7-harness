//! 本社库加上打开着的各本书，和建书的顺序。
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
    sync::{Arc, Mutex},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::BookId,
    message::Area,
};
use rusqlite::{OptionalExtension, params};

use crate::{
    digest::Hash,
    files,
    migrate::{self, Stage},
    not_written, parse,
    queue::{DataDir, Store, Write, Writer},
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
    books: Mutex<HashMap<BookId, Arc<Store>>>,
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
            books: Mutex::default(),
        }
    }

    pub fn dir(&self) -> &Arc<DataDir> {
        &self.dir
    }

    pub fn library(&self) -> &Store {
        &self.library
    }

    /// 一本书的库。没开就开始打开，马上返回；上次没开成的再试一次。
    pub fn book(&self, book: BookId) -> Arc<Store> {
        let mut books = self.books.lock().unwrap();
        if let Some(open) = books.get(&book).filter(|open| !open.cannot_open()) {
            return open.clone();
        }
        let dir = self.dir.clone();
        let store = Store::start(dir.book(book), move || dir.open_book(book, &mut |_| {}));
        let store = Arc::new(store);
        books.insert(book, store.clone());
        store
    }

    /// 建一本书，次序见本模块开头。
    ///
    /// `register` 在本社库里加这本书的 `books` 一行，状态留着“准备中”；`fill` 往书库里写内容。
    /// `original` 是 Word 原件，没有就不存。中途出错会当场清掉。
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
        self.library.run(move |write| {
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
        if let Err(error) = placed {
            let dir = self.dir.clone();
            // 清不掉也不要紧，下次打开时再清。
            let _ = self.library.finish(move |write| abandon(&dir, write, book));
            return Err(error);
        }
        self.library.finish(move |write| publish(write, book))?;
        on(Making::Published);
        Ok(())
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
        let books = std::mem::take(&mut *self.books.lock().unwrap());
        books.values().for_each(|book| book.close());
        let done = self.library.finish(last);
        self.library.close();
        done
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

fn publish(write: &mut Write<'_>, book: BookId) -> Result<(), ServiceError> {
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
            .query_row(
                "SELECT 1 FROM original_uses WHERE original = ?1 AND book <> ?2",
                params![original, id],
                |_| Ok(()),
            )
            .optional()
            .map_err(not_written)?;
        if shared.is_none() {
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
