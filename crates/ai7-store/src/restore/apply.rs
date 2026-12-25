//! 在 `incoming/` 里备好要换上去的库，再换。备的时候现在的库照常能用，随时能停。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    ops::ControlFlow,
    path::{Path, PathBuf},
    time::Duration,
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::BookId,
    message::Area,
    ops::{
        backup::BackupScope,
        restore::{MergeChoice, MergeReport, MergeSide, RestoredBackup},
    },
};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension,
    backup::{Backup, StepResult},
    params,
};

use super::{
    Merge, On, Package, Step, book_files, data_folder, exclusive, keep_replaced,
    merge::{self, Among, BookPlan, Plan},
    new_kept_folder,
    package::{read_only, upgrade},
    report,
};
use crate::{
    backup::{self, IfDamaged, LEGACY_DIR, Scope},
    digest, files, history,
    migrate::{self, BOOK, Format, LIBRARY},
    not_written,
    shelf::Shelf,
    title, unreadable,
};

/// 换库以前留的那个备份包叫什么。
const KEPT_PACKAGE: &str = "换库前的备份.zip";
/// 一次抄多少页，抄一次问一次要不要停。
const COPY_PAGES: i32 = 1024;

fn sql(error: rusqlite::Error) -> ServiceError {
    not_written(error)
}

fn open(path: &Path) -> rusqlite::Result<Connection> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.busy_timeout(Duration::from_secs(30))?;
    connection.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL;")?;
    digest::register(&connection)?;
    title::register(&connection)?;
    Ok(connection)
}

fn format_of(book: Option<BookId>) -> &'static Format {
    if book.is_some() { &BOOK } else { &LIBRARY }
}

/// 抄一个库（连同日志里还没并回去的），抄出来的只有一个文件。
fn copy_database(from: &Path, to: &Path, on: &mut On<'_>, step: Step) -> Result<(), ServiceError> {
    let source = read_only(from).map_err(unreadable)?;
    source
        .busy_timeout(Duration::from_secs(30))
        .map_err(unreadable)?;
    let mut copy = Connection::open(to).map_err(sql)?;
    let backup = Backup::new(&source, &mut copy).map_err(unreadable)?;
    loop {
        match backup.step(COPY_PAGES).map_err(unreadable)? {
            StepResult::Done => break,
            StepResult::More => report(on, step)?,
            _ => return Err(files::failed(io::ErrorKind::ResourceBusy.into())),
        }
    }
    drop(backup);
    copy.pragma_update(None, "journal_mode", "DELETE")
        .map_err(sql)?;
    copy.close().map_err(|(_, error)| sql(error))
}

/// 现在库里的一个库，给比较用的那一份：格式是现在的就直接读，旧的抄出来升级。
pub(super) fn view(
    path: PathBuf,
    package: &Package,
    book: Option<BookId>,
) -> Result<PathBuf, ServiceError> {
    let version: u32 = read_only(&path)
        .and_then(|connection| {
            connection.query_row("SELECT user_version FROM pragma_user_version", [], |row| {
                row.get(0)
            })
        })
        .map_err(unreadable)?;
    if version >= format_of(book).latest() {
        return Ok(path);
    }
    let folder = package.folder.join("view");
    fs::create_dir_all(&folder).map_err(files::failed)?;
    let copy = folder.join(path.file_name().expect("库文件有名字"));
    let go: &mut On<'_> = &mut |_| ControlFlow::Continue(());
    let _ = fs::remove_file(&copy);
    copy_database(&path, &copy, go, Step::Saving)?;
    upgrade(&copy, format_of(book), &folder, go)?;
    Ok(copy)
}

/// 现在用着的库到哪一步了：备的途中有人写过，数就变了。
fn fingerprint(path: &Path) -> Option<(i64, i64)> {
    read_only(path)
        .and_then(|connection| {
            connection.query_row(
                "SELECT (SELECT total(version) FROM partition_versions),
                        (SELECT count(*) FROM writes)",
                [],
                |row| Ok((row.get::<_, f64>(0)? as i64, row.get(1)?)),
            )
        })
        .ok()
}

type Marks = BTreeMap<PathBuf, Option<(i64, i64)>>;

/// 正在备的一套。没换成就连临时文件和多留的那一份一起删掉。
struct Staging<'a> {
    shelf: &'a Shelf,
    data: PathBuf,
    incoming: PathBuf,
    /// 换库以前留的那一份放在哪个文件夹，和里面的备份包。
    kept: PathBuf,
    kept_package: Option<PathBuf>,
    /// 开始换以前现在的库各到哪一步。
    marks: Marks,
    switched: bool,
}

impl Drop for Staging<'_> {
    fn drop(&mut self) {
        if !self.data.join("switching").exists() {
            let _ = fs::remove_dir_all(&self.incoming);
            if !self.switched {
                if let Some(package) = &self.kept_package {
                    let _ = fs::remove_file(package);
                }
                let _ = fs::remove_dir(&self.kept);
            }
        }
    }
}

impl<'a> Staging<'a> {
    /// 查空间，清出 `incoming/`，给现在的库留一份，记下它到了哪一步。
    fn begin(
        shelf: &'a Shelf,
        package: &Package,
        keep: Scope,
        on: &mut On<'_>,
    ) -> Result<Self, ServiceError> {
        let dir = shelf.dir();
        let data = data_folder(dir);
        // 上一次换到一半的，重启接着换完以前什么也不能动。
        if data.join("switching").exists() {
            return Err(ErrorKind::StorageFailed(StorageFailed::NothingWritten).into());
        }
        shelf.library().opened()?;
        keep_replaced(dir, None).map_err(files::failed)?;
        let books: Vec<_> = book_files(&data.join("books"))?.collect();
        let here: u64 = std::iter::once(dir.library())
            .chain(books.iter().map(|(path, _)| path.clone()))
            .map(|path| size(&path))
            .sum();
        let theirs: u64 = package
            .manifest
            .entries
            .iter()
            .map(|entry| entry.size)
            .sum();
        // 现在的库抄一套、留一份备份，包里的再抄一套。
        dir.check_room(2 * here + 2 * theirs)?;
        let incoming = dir.incoming();
        match fs::remove_dir_all(&incoming) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                return Err(files::failed(error));
            }
            _ => fs::create_dir_all(incoming.join("books")).map_err(files::failed)?,
        }
        let kept = new_kept_folder(&data).map_err(files::failed)?;
        let mut staging = Self {
            shelf,
            data,
            incoming,
            kept,
            kept_package: None,
            marks: Marks::new(),
            switched: false,
        };
        staging.keep(keep, on)?;
        for path in std::iter::once(dir.library()).chain(books.into_iter().map(|(path, _)| path)) {
            let mark = fingerprint(&path);
            staging.marks.insert(path, mark);
        }
        Ok(staging)
    }

    /// 写一个能用“从备份恢复”找回来的备份包。现在的库坏得备不出来，就只靠换下来的原文件。
    fn keep(&mut self, scope: Scope, on: &mut On<'_>) -> Result<(), ServiceError> {
        report(on, Step::Saving)?;
        let to = self.kept.join(KEPT_PACKAGE);
        let mut stopped = false;
        let written = backup::write(
            self.shelf,
            scope,
            &to,
            IfDamaged::BackUpTheRest,
            &mut |_| {
                let go = on(Step::Saving);
                stopped |= go.is_break();
                go
            },
        );
        match written {
            Ok(_) => {
                self.kept_package = Some(to);
                Ok(())
            }
            Err(error) if !stopped && is_damage(&error) => Ok(()),
            Err(error) => Err(error),
        }
    }

    fn library(&self) -> PathBuf {
        self.incoming.join("library.sqlite")
    }

    fn book(&self, book: BookId) -> PathBuf {
        self.incoming.join("books").join(format!("{book}.sqlite"))
    }

    /// 把现在的库原样抄进来。返回读不出来、只能照原文件抄的书。
    fn copy_current(&self, on: &mut On<'_>) -> Result<BTreeSet<BookId>, ServiceError> {
        let dir = self.shelf.dir();
        let books: Vec<_> = book_files(&self.data.join("books"))?.collect();
        let total = 1 + books.len() as u32;
        let step = Step::Preparing { done: 0, total };
        report(on, step)?;
        copy_database(&dir.library(), &self.library(), on, step)?;
        upgrade(
            &self.library(),
            &LIBRARY,
            &self.data.join("restore-work"),
            on,
        )?;
        let mut broken = BTreeSet::new();
        for (done, (path, book)) in (1..).zip(books) {
            let to = self.book(book);
            let step = Step::Preparing { done, total };
            report(on, step)?;
            let copied = copy_database(&path, &to, on, step)
                .and_then(|()| upgrade(&to, &BOOK, &self.data.join("restore-work"), on));
            match copied {
                Ok(()) => {}
                Err(error) if is_damage(&error) => {
                    // 坏的那一本原样带过去，不能因为换库就没了。日志里还有东西的带不全，就不换。
                    let mut log = path.clone().into_os_string();
                    log.push("-wal");
                    if fs::metadata(&log).is_ok_and(|log| log.len() > 0) {
                        return Err(error);
                    }
                    fs::copy(&path, &to).map_err(files::failed)?;
                    broken.insert(book);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(broken)
    }

    /// 从包里抄一本书进来。
    fn take_book(
        &self,
        package: &Package,
        book: BookId,
        on: &mut On<'_>,
    ) -> Result<(), ServiceError> {
        let to = self.book(book);
        files::remove(&to).map_err(files::failed)?;
        let step = Step::Preparing { done: 0, total: 1 };
        copy_database(&package.book(book), &to, on, step)
    }

    /// 全部关好、只剩一个文件，才能换。
    fn seal(&self) -> Result<(), ServiceError> {
        let books: Vec<_> = book_files(&self.incoming.join("books"))?
            .map(|(path, _)| path)
            .collect();
        for path in std::iter::once(self.library()).chain(books) {
            // 原样带过来的坏书打不开，它本来就只有一个文件。
            let _ = Connection::open(&path)
                .and_then(|connection| connection.pragma_update(None, "journal_mode", "DELETE"));
        }
        Ok(())
    }

    fn unchanged(&self) -> Result<(), ServiceError> {
        let dir = self.shelf.dir();
        let now = std::iter::once(dir.library())
            .chain(book_files(&self.data.join("books"))?.map(|(path, _)| path));
        let now: Marks = now
            .map(|path| {
                let mark = fingerprint(&path);
                (path, mark)
            })
            .collect();
        if now == self.marks {
            Ok(())
        } else {
            Err(merge::outdated())
        }
    }

    /// 换整套。这以后 `shelf` 不能再用。
    fn switch_all(&mut self, on: &mut On<'_>) -> Result<(), ServiceError> {
        self.seal()?;
        // 能在关库以前发现的，就不必让编辑重启一次。
        self.unchanged()?;
        report(on, Step::Preparing { done: 1, total: 1 })?;
        let library = self.library();
        let here = self.shelf.dir().library();
        let switched = self.shelf.replace_all_if(
            || {
                self.unchanged()?;
                carry_local(&library, &here)
            },
            &mut |step| {
                let _ = on(Step::Switching(step));
            },
        );
        self.finish(switched)
    }

    fn finish(&mut self, switched: Result<(), ServiceError>) -> Result<(), ServiceError> {
        // 换上去以后打不开，旧库也已经挪走了：多留的那一份更不能删。所以看旧库动没动，不只看成没成。
        // 换到一半的（标记还在）什么也不动。旧库收不走就留在 `replaced/`，下次启动时收。
        let moved = !self.data.join("switching").exists()
            && keep_replaced(self.shelf.dir(), Some(&self.kept)).unwrap_or(true);
        self.switched = moved || switched.is_ok();
        switched
    }

    fn replaced(&self) -> String {
        self.kept_package
            .as_ref()
            .unwrap_or(&self.kept)
            .display()
            .to_string()
    }
}

/// 是库本身坏了，不是盘满、被人停下之类。
fn is_damage(error: &ServiceError) -> bool {
    matches!(
        error.kind,
        ErrorKind::StorageFailed(
            StorageFailed::Unreadable | StorageFailed::UnknownFormat | StorageFailed::BookMissing
        )
    )
}

fn size(path: &Path) -> u64 {
    let mut log = path.as_os_str().to_owned();
    log.push("-wal");
    [path, Path::new(&log)]
        .iter()
        .filter_map(|path| fs::metadata(path).ok())
        .map(|file| file.len())
        .sum()
}

/// 包里没有只留本机的设置和服务运行记录，从现在的库抄过去。
fn carry_local(library: &Path, here: &Path) -> Result<(), ServiceError> {
    let carry = || -> rusqlite::Result<()> {
        let connection = open(library)?;
        connection.execute(
            "ATTACH DATABASE ?1 AS here",
            [here.to_str().ok_or(rusqlite::Error::InvalidQuery)?],
        )?;
        connection.execute_batch(
            "BEGIN;
             INSERT OR REPLACE INTO main.settings SELECT * FROM here.settings WHERE local = 1;
             INSERT OR REPLACE INTO main.service_runs SELECT * FROM here.service_runs;
             COMMIT;",
        )?;
        connection.close().map_err(|(_, error)| error)
    };
    carry().map_err(sql)
}

/// 分区版本提到比现在用着的和换上来的都高，本机草稿不会误以为基线没变。
fn raise(incoming: &Path, current: Option<&Path>) -> Result<(), ServiceError> {
    const AREAS: [Area; 5] = [
        Area::Text,
        Area::Marks,
        Area::Versions,
        Area::Rules,
        Area::Catalog,
    ];
    let raise = || -> rusqlite::Result<()> {
        let connection = open(incoming)?;
        let current = current.map(read_only);
        for area in AREAS {
            let name = serde_json::to_value(area).expect("分区名能写成 JSON");
            let name = name.as_str().expect("分区名是字符串");
            let read = |connection: &Connection| {
                connection
                    .query_row(
                        "SELECT version FROM partition_versions WHERE area = ?1",
                        [name],
                        |row| row.get::<_, i64>(0),
                    )
                    .optional()
                    .map(|version| version.unwrap_or(0))
            };
            // 现在那一份读不出来，不知道它到了几，跳过一大截。
            let now = match &current {
                None => 0,
                Some(Ok(current)) => read(current).unwrap_or(1 << 32),
                Some(Err(_)) => 1 << 32,
            };
            let version = now.max(read(&connection)?) + 1;
            connection.execute(
                "INSERT INTO partition_versions (area, version) VALUES (?1, ?2)
                 ON CONFLICT DO UPDATE SET version = excluded.version",
                params![name, version],
            )?;
        }
        Ok(())
    };
    raise().map_err(sql)
}

/// 包里的原件放进 `originals/`：内容相同名字就相同，这边缺的或者坏了的补上。
fn keep_originals(shelf: &Shelf, package: &Package) -> Result<(), ServiceError> {
    for entry in &package.manifest.entries {
        let Some(name) = entry.path.strip_prefix("originals/") else {
            continue;
        };
        let mut hash = [0; 32];
        for (at, byte) in hash.iter_mut().enumerate() {
            let two = name.get(2 * at..2 * at + 2).unwrap_or_default();
            *byte = u8::from_str_radix(two, 16).map_err(|_| super::package::damaged("a name"))?;
        }
        shelf.keep_original(&package.files().join("originals").join(name), &hash)?;
    }
    Ok(())
}

/// 旧库原件只添不改：同一个位置已经有不一样的，包里那一份另起一个名字放着。
fn keep_legacy(shelf: &Shelf, package: &Package) -> Result<(), ServiceError> {
    let data = data_folder(shelf.dir());
    for entry in &package.manifest.entries {
        if !entry.path.starts_with(LEGACY_DIR) {
            continue;
        }
        let from = package.files().join(&entry.path);
        let mut to = data.join(&entry.path);
        if to.exists() {
            if files::hash(&to).map_err(files::failed)?
                == files::hash(&from).map_err(files::failed)?
            {
                continue;
            }
            let mut name = to.into_os_string();
            name.push(format!(".from-backup-{}", package.manifest.created_at));
            to = name.into();
        }
        fs::create_dir_all(to.parent().expect("在 legacy 里面")).map_err(files::failed)?;
        let mut temporary = to.clone().into_os_string();
        temporary.push(".new");
        let temporary = PathBuf::from(temporary);
        files::copy_checked(&from, &temporary).map_err(files::failed)?;
        files::put_in_place(&temporary, &to).map_err(files::failed)?;
    }
    Ok(())
}

impl Package {
    /// 恢复。`scope` 是整库时换掉现在的全部书和书目；是一本书时只换这一本。
    ///
    /// 整库包里写明缺了的书，现在库里那一本还读得出来就留着。报错时现在的库没有变
    /// （报“结果不明”的除外，重启时接着换完）。
    pub fn restore(
        &self,
        shelf: &Shelf,
        scope: BackupScope,
        on: &mut On<'_>,
    ) -> Result<RestoredBackup, ServiceError> {
        self.check_scope(scope)?;
        let _one = exclusive();
        match scope {
            BackupScope::Library => self.restore_library(shelf, on),
            BackupScope::Book { book } => self.restore_book(shelf, book, on),
        }
    }

    fn restore_library(
        &self,
        shelf: &Shelf,
        on: &mut On<'_>,
    ) -> Result<RestoredBackup, ServiceError> {
        let mut staging = Staging::begin(shelf, self, Scope::Library, on)?;
        let dir = shelf.dir();
        let total = 1 + self.manifest.books.len() as u32;
        let step = Step::Preparing { done: 0, total };
        report(on, step)?;
        copy_database(&self.library(), &staging.library(), on, step)?;
        for (done, book) in (1..).zip(&self.manifest.books) {
            report(on, Step::Preparing { done, total })?;
            staging.take_book(self, book.id, on)?;
        }
        let mut books = self.manifest.books.len() as u32;
        // 包里缺了、现在还好的书留下来。
        for book in self.missing_books() {
            let here = dir.book(book.id);
            let Ok(current) = view(here.clone(), self, Some(book.id)) else {
                continue;
            };
            let good = read_only(&current).and_then(|connection| {
                migrate::check(&connection)?;
                connection.query_row("SELECT id FROM store_identity", [], |row| {
                    row.get::<_, String>(0)
                })
            });
            if good.is_ok_and(|id| id == book.id.to_string()) {
                let step = Step::Preparing { done: 0, total };
                copy_database(&current, &staging.book(book.id), on, step)?;
                keep_entry(
                    &staging.library(),
                    &view(dir.library(), self, None)?,
                    book.id,
                )?;
                books += 1;
            }
        }
        keep_originals(shelf, self)?;
        keep_legacy(shelf, self)?;
        let here = dir.library();
        raise(&staging.library(), Some(&here))?;
        let incoming: Vec<_> = book_files(&staging.incoming.join("books"))?.collect();
        for (path, book) in incoming {
            let here = dir.book(book);
            raise(&path, here.exists().then_some(&*here))?;
        }
        staging.switch_all(on)?;
        Ok(RestoredBackup {
            books,
            replaced: staging.replaced(),
            restarting: true,
        })
    }

    fn restore_book(
        &self,
        shelf: &Shelf,
        book: BookId,
        on: &mut On<'_>,
    ) -> Result<RestoredBackup, ServiceError> {
        let state: Option<String> = shelf
            .library()
            .read()?
            .query_row(
                "SELECT state FROM books WHERE id = ?1",
                [book.to_string()],
                |row| row.get(0),
            )
            .optional()
            .map_err(unreadable)?;
        let here = shelf.dir().book(book);
        // 书目里在用着的书只换它的书库，别的书照常用。
        let alone = state.as_deref() == Some("ready");
        let keep = if state.is_some() {
            Scope::Book { book }
        } else {
            Scope::Library
        };
        let mut staging = Staging::begin(shelf, self, keep, on)?;
        if !alone {
            staging.copy_current(on)?;
        }
        staging.take_book(self, book, on)?;
        raise(&staging.book(book), here.exists().then_some(&*here))?;
        keep_originals(shelf, self)?;
        if alone {
            self.register_originals(shelf, book)?;
            report(on, Step::Preparing { done: 1, total: 1 })?;
            let (send, steps) = std::sync::mpsc::channel();
            let upgrading = send.clone();
            let store = shelf.replace_book_reporting(
                book,
                move |step| {
                    let _ = send.send(Step::Switching(step));
                },
                move |stage| {
                    if let migrate::Stage::Copying { done, total } = stage {
                        let _ = upgrading.send(Step::Upgrading { done, total });
                    }
                },
            );
            // 换在那本书的写线程上做，进度收回到这里报。
            for step in steps {
                let _ = on(step);
            }
            let opened = store.opened();
            staging.finish(opened)?;
        } else {
            let library = staging.library();
            merge::restore_entry(&library, &self.library(), book)?;
            raise(&library, Some(&shelf.dir().library()))?;
            staging.switch_all(on)?;
        }
        Ok(RestoredBackup {
            books: 1,
            replaced: staging.replaced(),
            restarting: !alone,
        })
    }

    /// 包里这本书用着、现在的书目里还没登记的原件，先登记上。
    fn register_originals(&self, shelf: &Shelf, book: BookId) -> Result<(), ServiceError> {
        let theirs: Vec<Vec<u8>> = read_only(&self.library())
            .and_then(|connection| {
                connection
                    .prepare("SELECT original FROM original_uses WHERE book = ?1")?
                    .query_map([book.to_string()], |row| row.get(0))?
                    .collect()
            })
            .map_err(unreadable)?;
        shelf.library().run(move |write| {
            for original in &theirs {
                write
                    .execute(
                        "INSERT INTO original_uses (original, book) VALUES (?1, ?2)
                         ON CONFLICT DO NOTHING",
                        params![original, book.to_string()],
                    )
                    .map_err(not_written)?;
            }
            Ok(())
        })
    }

    /// 比出合并会改什么。只读，现在的库不动。
    pub fn preview_merge(&self, shelf: &Shelf, on: &mut On<'_>) -> Result<Merge, ServiceError> {
        if self.manifest.books.is_empty() && self.manifest.scope != Scope::Library {
            return Err(super::refused(ai7_protocol::error::PackageRefused::NoBooks));
        }
        let dir = shelf.dir();
        let library = view(dir.library(), self, None)?;
        let total = self.manifest.books.len() as u32;
        let mut views = BTreeMap::new();
        for (done, book) in (0..).zip(&self.manifest.books) {
            report(on, Step::Preparing { done, total })?;
            if let Ok(found) = view(dir.book(book.id), self, Some(book.id))
                && readable(&found)
            {
                views.insert(book.id, found);
            }
        }
        let ours = |book: BookId| views.get(&book).cloned();
        let plan = merge::plan(&library, &ours, self)?;
        merge::describe(&plan, &library, &ours, self, self.id)
    }

    /// 照预览合并。`seen` 是编辑看过的那一份预览：这以后两边要选的地方变了，就不做，请编辑重看。
    pub fn apply_merge(
        &self,
        shelf: &Shelf,
        seen: &Merge,
        choices: &[MergeChoice],
        others: Option<MergeSide>,
        on: &mut On<'_>,
    ) -> Result<MergeReport, ServiceError> {
        let chosen = seen.choose(choices, others)?;
        let _one = exclusive();
        if !seen.changes {
            return Ok(MergeReport {
                lines: seen.preview.lines.clone(),
                replaced: String::new(),
                restarting: false,
            });
        }
        let mut staging = Staging::begin(shelf, self, Scope::Library, on)?;
        let broken = staging.copy_current(on)?;
        let library = staging.library();
        let paths: BTreeMap<BookId, PathBuf> = self
            .manifest
            .books
            .iter()
            .map(|book| (book.id, staging.book(book.id)))
            .filter(|(id, path)| !broken.contains(id) && readable(path))
            .collect();
        let ours = |book: BookId| paths.get(&book).cloned();
        let plan: Plan = merge::plan(&library, &ours, self)?;
        let merge = merge::describe(&plan, &library, &ours, self, self.id)?;
        if !seen.same_conflicts(&merge) {
            return Err(merge::outdated());
        }
        let skip = plan.left_alone();
        merge::apply_library(
            &library,
            &self.library(),
            &plan.library,
            &chosen,
            Among::Without(&skip),
        )?;
        let total = plan.books.len() as u32;
        for (done, (book, what)) in (0..).zip(&plan.books) {
            report(on, Step::Preparing { done, total })?;
            let id = book.id;
            match what {
                BookPlan::Added => {
                    staging.take_book(self, id, on)?;
                    raise(&staging.book(id), None)?;
                }
                BookPlan::Merge(db) if db.changes() => {
                    let path = staging.book(id);
                    merge::apply_book(&path, &self.book(id), db, id, &chosen)?;
                    seal_merged(&path)?;
                    raise(&path, Some(&shelf.dir().book(id)))?;
                }
                BookPlan::Broken
                    if chosen.get(&format!("{id}/database/{id}")) == Some(&MergeSide::Theirs) =>
                {
                    staging.take_book(self, id, on)?;
                    raise(&staging.book(id), Some(&shelf.dir().book(id)))?;
                }
                _ => {}
            }
        }
        keep_originals(shelf, self)?;
        keep_legacy(shelf, self)?;
        seal_merged(&library)?;
        raise(&library, Some(&shelf.dir().library()))?;
        staging.switch_all(on)?;
        Ok(MergeReport {
            lines: merge.preview.lines,
            replaced: staging.replaced(),
            restarting: true,
        })
    }
}

fn readable(path: &Path) -> bool {
    read_only(path)
        .and_then(|connection| migrate::check(&connection))
        .is_ok()
}

/// 并完的库记下“这一份和别处一样”，整库核一遍。
fn seal_merged(path: &Path) -> Result<(), ServiceError> {
    let seal = || -> rusqlite::Result<()> {
        let connection = open(path)?;
        let seq = history::last_seq(&connection)?;
        history::note_copy(&connection, seq)?;
        migrate::check(&connection)
    };
    seal().map_err(sql)
}

/// 包里缺了、现在留下来的书：书目里要有它，它用着的原件要登记着。
fn keep_entry(library: &Path, here: &Path, book: BookId) -> Result<(), ServiceError> {
    let listed = read_only(library)
        .and_then(|connection| {
            connection
                .prepare("SELECT 1 FROM books WHERE id = ?1")?
                .exists([book.to_string()])
        })
        .map_err(sql)?;
    if !listed {
        merge::restore_entry(library, here, book)?;
    }
    let register = || -> rusqlite::Result<()> {
        let connection = open(library)?;
        connection.execute(
            "ATTACH DATABASE ?1 AS here",
            [here.to_str().ok_or(rusqlite::Error::InvalidQuery)?],
        )?;
        connection.execute(
            "INSERT OR IGNORE INTO main.original_uses
             SELECT * FROM here.original_uses WHERE book = ?1",
            [book.to_string()],
        )?;
        Ok(())
    };
    register().map_err(sql)
}
