//! 从备份包恢复，和把一个包合并进来。
//!
//! 包是外面来的东西：[`Package::open`] 先照 [`backup`](crate::backup) 核对整包、解到数据目录的
//! `packages/`，再核里面每个库：结构要和本软件的一模一样，完整性检查要过。核过才读里面的内容。
//!
//! 恢复和合并都先在 `incoming/` 里备好一整套（现在的库抄一份，照要做的改），备的时候现在的库照常能用，
//! 随时能停；备好、核过完整性以后才经 [`Shelf::replace_all_if`] 换上，全库只有这一个切换点。单本书
//! 现在库里就有、只换它的内容时，用 [`Shelf::replace_book_reporting`]，同样只有一个切换点。
//! 换之前先在 `backups/before-…/` 里留一份现在的库：一个能用“从备份恢复”找回来的备份包（现在的库
//! 坏得备不出来时没有它），和换下来的原文件。这里从不删它们。
//!
//! 服务要做到的：
//!
//! - 恢复、合并、备份、[`clean_history`] 同时只做一件。备份和清理时拿着 [`exclusive`]。
//! - [`Shelf::closed`] 为真时（换过整套，成不成都一样）要重启服务。
//! - 启动时叫一次 [`tidy`]。

mod apply;
mod merge;
mod package;
mod tables;

use std::{
    ffi::OsString,
    fs, io,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, PackageRefused, ServiceError},
    ids::BookId,
    ops::{
        backup::{BackupBook, BackupDamage, BackupScope, BackupWhy},
        restore::{BackupPreview, BackupPreviewBook, BookHere},
    },
};
use rusqlite::{Connection, OpenFlags};

use crate::{
    backup::{Damage, Scope, Titled, Why},
    files, history, not_written,
    queue::DataDir,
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
    /// 打开以后给编辑看的预览。只读，现在的库不动。
    pub fn preview(&self, shelf: &Shelf) -> Result<BackupPreview, ServiceError> {
        let ours = shelf.library().read()?;
        let here: Vec<(String, String, String)> = ours
            .prepare("SELECT id, title, state FROM books WHERE state <> 'preparing' ORDER BY title_key, id")
            .and_then(|mut query| {
                query
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                    .collect()
            })
            .map_err(unreadable)?;
        drop(ours);
        let mut books = Vec::new();
        for one in &self.manifest.books {
            let id = one.id.to_string();
            let state = here.iter().find(|(here, ..)| *here == id).map(|one| &one.2);
            let found = match state {
                Some(state) if state == "ready" => merge::compare_book(shelf, self, one.id)?,
                _ => BookHere::Absent,
            };
            books.push(BackupPreviewBook {
                book: BackupBook {
                    id: one.id,
                    title: one.title.clone(),
                },
                here: found,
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
        for (id, title, _) in here {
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
