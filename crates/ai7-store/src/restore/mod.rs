//! 从备份包恢复，和把一个包合并进来。
//!
//! 包是外面来的东西：[`Package::open`] 先照 [`backup`](crate::backup) 核对整包、解到数据目录的
//! `packages/`，再核里面每个库：结构要和本软件的一模一样，完整性检查要过。核过才读里面的内容。
//!
//! 恢复和合并都先在 `incoming/` 里备好一整套（现在的库抄一份，照要做的改），备的时候现在的库照常能用，
//! 随时能停；备好、核过完整性以后才经 [`Shelf::replace_all_if`] 换上，全库只有这一个切换点。单本书
//! 现在库里就有、只换它的内容时，用 [`Shelf::replace_book_if`]，同样只有一个切换点。
//! 换之前先在 `backups/before-…/` 里留一份现在的库：一个能用“从备份恢复”找回来的备份包（现在的库
//! 坏得备不出来时没有它），和换下来的原文件。这里从不删它们。
//!
//! 现在的本社库自己坏了，也能打开包、看预览、恢复整个库，见 [`library_unreadable`]。
//!
//! 服务要做到的：
//!
//! - 恢复、合并、备份、[`clean_history`] 同时只做一件。备份和清理时拿着 [`exclusive`]。
//! - [`Shelf::closed`] 为真时（换过整套，成不成都一样）要重启服务。
//! - 启动时叫一次 [`tidy`]。

mod apply;
mod body;
mod merge;
mod package;
mod tables;
mod words;

use std::{
    collections::HashSet,
    ffi::OsString,
    fs, io,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, PackageRefused, ServiceError, StorageFailed},
    ids::{BookId, ManuscriptId, ParagraphId},
    ops::{
        backup::{BackupBook, BackupDamage, BackupScope, BackupWhy},
        restore::{BackupPreview, BackupPreviewBook, BookHere},
    },
};
use rusqlite::{Connection, OpenFlags};

use crate::{
    backup::{Damage, Scope, Titled, Why},
    files, history, not_written,
    queue::{DataDir, Write},
    shelf::Shelf,
    switch::Switching,
    unreadable,
};

pub use merge::Merge;
pub use package::Package;

/// 做到哪一步。回 `Break` 就停下：现在的库一点没动。到了 [`Switching`](Step::Switching) 就停不下了。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// 核对备份包里的第几个文件。
    Checking { done: u32, total: u32 },
    /// 解开备份包里的第几个文件。
    Unpacking { done: u32, total: u32 },
    /// 有一个旧格式的库在升级，抄了多少页。
    Upgrading { done: u32, total: u32 },
    /// 在给现在的库留副本。
    Saving,
    /// 备好了几个库。
    Preparing { done: u32, total: u32 },
    /// 开始换了。后面带着换到哪一步。
    Switching(Switching),
}

/// 进度和取消。
pub type On<'a> = dyn FnMut(Step) -> ControlFlow<()> + 'a;

/// 合并一本书时要上层做的两件事：稿件和标记的内容这一层不认得，那两个包又都靠着这一层。
///
/// 服务里这样给：`BookWork { keep_text: ai7_manuscript::books::keep_text, recheck: ai7_marks::recheck }`。
#[derive(Clone, Copy)]
pub struct BookWork {
    /// 把 `from` 那个书库里这部稿件现在的正文，存成正在写的这个书库的一个版本，叫给出的名字。
    /// 已经有一个版本是一样的，就不再存。
    pub keep_text: fn(&mut Write<'_>, &Connection, ManuscriptId, &str) -> Result<(), ServiceError>,
    /// 标记和正文对不上的，记成位置待确认。
    pub recheck: fn(&mut Write<'_>, ManuscriptId, &[ParagraphId]) -> Result<usize, ServiceError>,
}

fn report(on: &mut On<'_>, step: Step) -> Result<(), ServiceError> {
    match on(step) {
        ControlFlow::Continue(()) => Ok(()),
        ControlFlow::Break(()) => Err(ErrorKind::Cancelled(Cancelled::NothingWritten).into()),
    }
}

/// 恢复、合并、备份、清理来历同时只做一件。[`Package`] 换库的两个办法自己会拿，服务做备份和清理时
/// 先拿着它。不能重入。
pub fn exclusive() -> MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    ONE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 现在的本社库是不是坏了。坏了也能打开备份包、看预览、恢复整个库，别的都做不了。
///
/// 总库不见了，打开时会建一个空的：它一本书也没有列、`books/` 里却有书，也算坏了。列着书、只是多出
/// 几个没登记的文件，不算坏，用 [`unlisted_books`] 问。
///
/// 不是坏了、而是别的原因打不开（比如是更新的软件存的、磁盘满了、正被别的程序占着），照原因报错：那时换掉它就错了。
///
/// 服务启动时先用它问，本社库打得开也要问（不见了的会建成空的，照样打得开）：答“是”的，`Shelf` 留着
/// 接着用（各本书和本社库都不要碰），只收 `backup.open`、`backup.restore`（整库）和 `backup.close`；恢复完照 [`Shelf::closed`] 重启。
pub fn library_unreadable(shelf: &Shelf) -> Result<bool, ServiceError> {
    match shelf.library().opened() {
        // 开得了，里面也可能有一页是坏的。
        Ok(()) => Ok(!apply::readable(&shelf.dir().library()) || {
            let (listed, unlisted) = listed_books(shelf.dir())?;
            listed == 0 && !unlisted.is_empty()
        }),
        // 正被别的程序占着，也说读不出来：等它放开就好，不是坏了。
        Err(error) if apply::is_damage(&error) && !apply::held(&shelf.dir().library()) => Ok(true),
        Err(error) => match error.kind {
            // 只说没有写成、没有升级成、没有核过，不说为什么：看是不是文件自己坏了。
            // 磁盘满了、正被别的程序占着的不是。
            ErrorKind::StorageFailed(
                StorageFailed::NothingWritten
                | StorageFailed::Damaged
                | StorageFailed::UpgradeFailed,
            ) if apply::corrupt(&shelf.dir().library()) => Ok(true),
            _ => Err(error),
        },
    }
}

/// `books/` 里总库没有登记的书库文件，按文件名排。只读得到，不会去动它们：合并时原样留着，包里有同一本
/// 也不取；只恢复那一本的拒绝；整库恢复时和换下来的一起收进 `backups/`。
///
/// [`library_unreadable`] 答“否”以后问：不是空的，照常打开，提示一句有几本没列出来、文件在哪里。
pub fn unlisted_books(shelf: &Shelf) -> Result<Vec<PathBuf>, ServiceError> {
    Ok(listed_books(shelf.dir())?.1)
}

/// 总库列着几本书，和 `books/` 里它没有列的文件。建书先登记、后放文件，所以先看文件、后看登记。
fn listed_books(dir: &DataDir) -> Result<(usize, Vec<PathBuf>), ServiceError> {
    let files: Vec<_> = book_files(&data_folder(dir).join("books"))?.collect();
    let listed = || -> rusqlite::Result<HashSet<String>> {
        package::read_only(&dir.library())?
            .prepare("SELECT id FROM books")?
            .query_map([], |row| row.get(0))?
            .collect()
    };
    let listed = listed().map_err(unreadable)?;
    let mut unlisted: Vec<_> = files
        .into_iter()
        .filter(|(_, book)| !listed.contains(&book.to_string()))
        .map(|(path, _)| path)
        .collect();
    unlisted.sort();
    Ok((listed.len(), unlisted))
}

/// 启动时收拾：换下来还没收走的旧库挪进 `backups/`，上次没用完的临时文件删掉。
pub fn tidy(dir: &DataDir) -> Result<(), ServiceError> {
    let data = data_folder(dir);
    if data.join("switching").exists() {
        // 换到一半的，[`DataDir::lock`] 会接着换完；换完以前什么也不能动。
        return Ok(());
    }
    keep_replaced(dir, None).map_err(files::failed)?;
    for scrap in ["packages", "incoming", "restore-work"] {
        match fs::remove_dir_all(data.join(scrap)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                return Err(files::failed(error));
            }
            _ => {}
        }
    }
    Ok(())
}

/// 清掉别处不会用到的来历，本社库和每本书，一小段一小段做（3.5 节“来历怎么清”）。
///
/// 只在备份做完、记好以后叫。某一本读不出来就跳过它。
pub fn clean_history(shelf: &Shelf, on: &mut On<'_>) -> Result<(), ServiceError> {
    const ROWS: u32 = 500;
    shelf.library().opened()?;
    let mut all = vec![shelf.dir().library()];
    all.extend(book_files(&data_folder(shelf.dir()).join("books"))?.map(|(path, _)| path));
    let total = all.len() as u32;
    for (done, path) in (0..).zip(all) {
        report(on, Step::Preparing { done, total })?;
        let clean = || -> rusqlite::Result<()> {
            let connection = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            connection.busy_timeout(std::time::Duration::from_secs(30))?;
            let mut after = 0;
            while let Some(last) = history::clean(&connection, after, ROWS)? {
                after = last;
            }
            Ok(())
        };
        match clean() {
            Ok(()) => {}
            // 本社库清不了要说；一本书清不了只是多占一点地方。
            Err(error) if done == 0 => return Err(not_written(error)),
            Err(_) => {}
        }
    }
    Ok(())
}

impl Package {
    /// 打开以后给编辑看的预览。只读，现在的库不动。本社库坏了也给，说明只能恢复整个库。
    pub fn preview(&self, shelf: &Shelf) -> Result<BackupPreview, ServiceError> {
        let dir = shelf.dir();
        let library_unreadable = library_unreadable(shelf)?;
        let list = || -> rusqlite::Result<Vec<(String, String, String)>> {
            package::read_only(&dir.library())?
                .prepare(
                    "SELECT id, title, state FROM books WHERE state <> 'preparing'
                     ORDER BY title_key, id",
                )?
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect()
        };
        let here = match list() {
            Ok(here) => Some(here),
            Err(_) if library_unreadable => None,
            Err(error) => return Err(unreadable(error)),
        };
        let library = apply::view(dir.library(), self, None);
        let mut books = Vec::new();
        for one in &self.manifest.books {
            let id = one.id.to_string();
            let listed = here.iter().flatten().find(|(here, ..)| *here == id);
            let found = match (listed, &library) {
                (Some(_), Ok(library)) => merge::compare_book(shelf, library, self, one.id),
                (Some(_), Err(_)) => BookHere::Unreadable,
                // 书目里没有，文件却在：不能说成没有，里面可能有备份以后写的字。
                (None, _) if dir.book(one.id).exists() => BookHere::Unreadable,
                (None, _) => BookHere::Absent,
            };
            books.push(BackupPreviewBook {
                book: BackupBook {
                    id: one.id,
                    title: one.title.clone(),
                },
                here: found,
                removed: listed.is_some_and(|(.., state)| state == "removed"),
            });
        }
        let in_package: Vec<String> = self
            .manifest
            .books
            .iter()
            .map(|book| book.id.to_string())
            .chain(self.missing_books().map(|book| book.id.to_string()))
            .collect();
        let mut only_here = Vec::new();
        for (id, title, _) in here.unwrap_or_default() {
            if !in_package.contains(&id) {
                only_here.push(BackupBook {
                    id: crate::parse(&id)?,
                    title,
                });
            }
        }
        Ok(BackupPreview {
            package: self.id,
            scope: match self.manifest.scope {
                Scope::Library => BackupScope::Library,
                Scope::Book { book } => BackupScope::Book { book },
            },
            created_at: self.manifest.created_at,
            program: self.manifest.app.clone(),
            books,
            missing: self.manifest.missing.iter().map(damage).collect(),
            only_here,
            library_unreadable,
        })
    }

    fn missing_books(&self) -> impl Iterator<Item = &Titled> {
        self.manifest.missing.iter().filter_map(|one| match one {
            Damage::Book { book, .. } => Some(book),
            Damage::Original { .. } => None,
        })
    }

    /// 包能不能做这件事。
    fn check_scope(&self, scope: BackupScope) -> Result<(), ServiceError> {
        if self.manifest.books.is_empty() {
            return Err(refused(PackageRefused::NoBooks));
        }
        match scope {
            BackupScope::Library if self.manifest.scope != Scope::Library => {
                Err(refused(PackageRefused::OneBookOnly))
            }
            BackupScope::Book { book } if !self.manifest.books.iter().any(|one| one.id == book) => {
                Err(ErrorKind::NotFound(ai7_protocol::error::NotFound::Book).into())
            }
            _ => Ok(()),
        }
    }
}

fn refused(why: PackageRefused) -> ServiceError {
    ErrorKind::PackageRefused(why).into()
}

fn damage(one: &Damage) -> BackupDamage {
    let titled = |book: &Titled| BackupBook {
        id: book.id,
        title: book.title.clone(),
    };
    let why = |why: &Why| match why {
        Why::Missing => BackupWhy::Missing,
        Why::Unreadable => BackupWhy::Unreadable,
        Why::DigestMismatch => BackupWhy::DigestMismatch,
        Why::Corrupt => BackupWhy::Corrupt,
    };
    match one {
        Damage::Book { book, why: how } => BackupDamage::Book {
            book: titled(book),
            why: why(how),
        },
        Damage::Original {
            books, why: how, ..
        } => BackupDamage::Original {
            books: books.iter().map(titled).collect(),
            why: why(how),
        },
    }
}

fn data_folder(dir: &DataDir) -> PathBuf {
    dir.library()
        .parent()
        .expect("本社库在数据目录里")
        .to_owned()
}

/// `books/` 里的书库文件。名字不是书号的不算。
fn book_files(
    folder: &Path,
) -> Result<impl Iterator<Item = (PathBuf, BookId)> + use<>, ServiceError> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries
            .collect::<io::Result<Vec<_>>>()
            .map_err(files::failed)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(files::failed(error)),
    };
    Ok(entries.into_iter().filter_map(|entry| {
        let path = entry.path();
        let name = path.file_name()?.to_str()?.strip_suffix(".sqlite")?;
        let id = name.parse().ok()?;
        Some((path, id))
    }))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs() as i64)
}

/// 在 `backups/` 里新建一个放“换库以前”那一份的文件夹。
fn new_kept_folder(data: &Path) -> io::Result<PathBuf> {
    let backups = data.join("backups");
    fs::create_dir_all(&backups)?;
    let now = now();
    for nth in 1.. {
        let folder = backups.join(format!("before-{now}-{nth}"));
        match fs::create_dir(&folder) {
            Ok(()) => return Ok(folder),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    unreachable!("总有一个名字还没用过")
}

/// 把 `replaced/` 里换下来的旧库挪进 `into`（没给就新建一个），下一次换库才换得了。
fn keep_replaced(dir: &DataDir, into: Option<&Path>) -> io::Result<bool> {
    let replaced = dir.replaced();
    let parts: Vec<OsString> = match fs::read_dir(&replaced) {
        Ok(entries) => entries
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<io::Result<_>>()?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let empty = |name: &OsString| {
        let path = replaced.join(name);
        path.is_dir() && fs::read_dir(path).is_ok_and(|mut inside| inside.next().is_none())
    };
    if parts.iter().all(empty) {
        return Ok(false);
    }
    let into = match into {
        Some(folder) => folder.to_owned(),
        None => new_kept_folder(&data_folder(dir))?,
    };
    let files = into.join("files");
    fs::create_dir_all(&files)?;
    for name in parts {
        fs::rename(replaced.join(&name), files.join(&name))?;
    }
    files::sync_dir(&files)?;
    files::sync_dir(&replaced)?;
    Ok(true)
}
