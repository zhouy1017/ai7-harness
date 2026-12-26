//! 在 `incoming/` 里备好要换上去的库，再换。备的时候现在的库照常能用，随时能停。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs, io,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::mpsc,
    time::Duration,
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, ParagraphId},
    message::Area,
    ops::{
        backup::BackupScope,
        restore::{MergeChoice, MergeReport, MergeSide, RestoredBackup},
    },
};
use rusqlite::{
    Connection, ErrorCode, OpenFlags, OptionalExtension,
    backup::{Backup, StepResult},
    params, params_from_iter,
    types::Value,
};

use super::{
    BookWork, KEPT_PACKAGE, Merge, On, Package, Step, book_files, data_folder, exclusive,
    keep_replaced,
    merge::{self, Among, BookDiff, BookPlan, Plan},
    package::{read_only, upgrade},
    report, taken_out,
};
use crate::{
    backup::{self, IfDamaged, LEGACY_DIR, Scope},
    digest, files, history,
    migrate::{self, BOOK, Format, LIBRARY},
    not_written, parse,
    queue::Write,
    shelf::Shelf,
    title, unreadable,
};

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
            _ => return Err(files::package_failed(io::ErrorKind::ResourceBusy.into())),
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
    fs::create_dir_all(&folder).map_err(files::package_failed)?;
    let copy = folder.join(path.file_name().expect("库文件有名字"));
    let go: &mut On<'_> = &mut |_| ControlFlow::Continue(());
    let _ = fs::remove_file(&copy);
    copy_database(&path, &copy, go, Step::Preparing { done: 0, total: 1 })?;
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

/// 正在备的一套，都在 `incoming/` 里，连同换库以前给现在的库留的备份包。真换了，那个包才跟着换下来的
/// 旧库收进 `backups/`；没换成，不论是报错、叫停还是进程被杀，删掉 `incoming/` 就什么也没多留。
struct Staging<'a> {
    shelf: &'a Shelf,
    data: PathBuf,
    incoming: PathBuf,
    /// 开始换以前现在的库各到哪一步。
    marks: Marks,
    /// 换下来的收在哪个文件夹。
    kept: Option<PathBuf>,
}

impl Drop for Staging<'_> {
    fn drop(&mut self) {
        // 换到一半的、旧库还没收走的，下次启动时还要用到里面的东西，见 [`tidy`](super::tidy)。
        let unfinished =
            self.data.join("switching").exists() || taken_out(self.shelf.dir()).unwrap_or(true);
        if !unfinished {
            let _ = fs::remove_dir_all(&self.incoming);
        }
    }
}

impl<'a> Staging<'a> {
    /// 查空间，清出 `incoming/`，记下现在的库到了哪一步，给它留一份。
    ///
    /// `whole` 是整个换掉：这时现在的本社库读不出来也照做，它正是要换掉的那一个。
    /// 它读得出来、却没列着 `books/` 里的书也一样。
    fn begin(
        shelf: &'a Shelf,
        package: &Package,
        keep: Scope,
        whole: bool,
        on: &mut On<'_>,
    ) -> Result<Self, ServiceError> {
        let dir = shelf.dir();
        let data = data_folder(dir);
        // 上一次换到一半的，重启接着换完以前什么也不能动。
        if data.join("switching").exists() {
            return Err(ErrorKind::StorageFailed(StorageFailed::NothingWritten).into());
        }
        let broken = super::library_unreadable(shelf)?;
        if broken && !whole {
            return Err(ErrorKind::StorageFailed(StorageFailed::Unreadable).into());
        }
        keep_replaced(dir).map_err(files::package_failed)?;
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
                return Err(files::package_failed(error));
            }
            _ => fs::create_dir_all(incoming.join("books")).map_err(files::package_failed)?,
        }
        let mut staging = Self {
            shelf,
            data,
            incoming,
            marks: Marks::new(),
            kept: None,
        };
        // 先记再留副本：留副本的途中又写了的，不在那一份里，也要认得出来。
        for path in std::iter::once(dir.library()).chain(books.into_iter().map(|(path, _)| path)) {
            let mark = fingerprint(&path);
            staging.marks.insert(path, mark);
        }
        // 照坏了的总库备不出有用的包，就只靠换下来的原文件。
        if !broken {
            staging.keep(keep, on)?;
        }
        Ok(staging)
    }

    /// 写一个能用“从备份恢复”找回来的备份包。要换的那本书坏得备不出来，就只靠换下来的原文件。
    fn keep(&self, scope: Scope, on: &mut On<'_>) -> Result<(), ServiceError> {
        // 抄库、装包、读回核对各占一段。
        const PART: u32 = 100;
        let total = 3 * PART;
        report(on, Step::Saving { done: 0, total })?;
        let to = self.incoming.join(KEPT_PACKAGE);
        let mut stopped = false;
        let written = backup::write_anywhere(
            self.shelf,
            scope,
            &to,
            IfDamaged::BackUpTheRest,
            &mut |step| {
                let (part, done, of) = match step {
                    backup::Step::Snapshot => (0, 0, 1),
                    backup::Step::Copied { done, total } => (0, done, total),
                    backup::Step::Packed { done, total } => (1, done, total),
                    backup::Step::Checked { done, total } => (2, done, total),
                    backup::Step::Noted => (2, 1, 1),
                };
                let done = part * PART + done * PART / of.max(1);
                let go = on(Step::Saving { done, total });
                stopped |= go.is_break();
                go
            },
        );
        match written {
            Ok(_) => Ok(()),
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
                    fs::copy(&path, &to).map_err(files::package_failed)?;
                    broken.insert(book);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(broken)
    }

    /// 从包里抄一本书进来。途中报的都是 `step`。
    fn take_book(
        &self,
        package: &Package,
        book: BookId,
        on: &mut On<'_>,
        step: Step,
    ) -> Result<(), ServiceError> {
        let to = self.book(book);
        files::remove(&to).map_err(files::package_failed)?;
        report(on, step)?;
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

    /// 换完了，换下来的收好。换上去以后打不开的，旧库也已经挪走了，一样要收，所以不看成没成。
    /// 换到一半的（标记还在）什么也不动。收不走就留着，下次启动时收。
    fn finish(&mut self, switched: Result<(), ServiceError>) -> Result<(), ServiceError> {
        if !self.data.join("switching").exists() {
            self.kept = keep_replaced(self.shelf.dir()).unwrap_or(None);
        }
        switched
    }

    /// 换下来的收在哪个文件夹。还没收走的，下次启动时也会收到 `backups/` 里。
    fn folder(&self) -> PathBuf {
        let kept = self.kept.clone();
        kept.unwrap_or_else(|| self.data.join("backups"))
    }

    /// 换下来的放在哪里：有备份包就说备份包，现在的库坏得备不出来就只有文件夹。
    fn replaced(&self) -> PathBuf {
        let folder = self.folder();
        let package = folder.join(KEPT_PACKAGE);
        if package.exists() { package } else { folder }
    }
}

/// 是库本身坏了，不是盘满、被人停下之类。
pub(super) fn is_damage(error: &ServiceError) -> bool {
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

/// 包里没有只留本机的设置和服务运行记录，从现在的库抄过去。现在的库坏了，读得出几行抄几行，
/// 不能为了它们恢复不成。
fn carry_local(library: &Path, here: &Path) -> Result<(), ServiceError> {
    let connection = open(library).map_err(sql)?;
    for (table, which) in [("settings", "local = 1"), ("service_runs", "1")] {
        let (columns, rows) = rows(here, table, which);
        if rows.is_empty() {
            continue;
        }
        let insert = format!(
            "INSERT OR REPLACE INTO {table} ({}) VALUES ({})",
            columns.join(", "),
            vec!["?"; columns.len()].join(", ")
        );
        connection
            .execute_batch("BEGIN")
            .and_then(|()| {
                let mut insert = connection.prepare(&insert)?;
                for row in rows {
                    insert.execute(params_from_iter(row))?;
                }
                connection.execute_batch("COMMIT")
            })
            .map_err(sql)?;
    }
    connection.close().map_err(|(_, error)| sql(error))
}

/// 一张表里读得出来的行。
fn rows(path: &Path, table: &str, which: &str) -> (Vec<String>, Vec<Vec<Value>>) {
    let (mut columns, mut found) = (Vec::new(), Vec::new());
    let mut read = || -> rusqlite::Result<()> {
        let connection = read_only(path)?;
        let mut query = connection.prepare(&format!("SELECT * FROM {table} WHERE {which}"))?;
        columns = query.column_names().map(str::to_owned).collect();
        let count = columns.len();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            found.push((0..count).map(|at| row.get(at)).collect::<Result<_, _>>()?);
        }
        Ok(())
    };
    // 读到坏的地方就停，前面的留着。
    let _ = read();
    (columns, found)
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
            if files::hash(&to).map_err(files::package_failed)?
                == files::hash(&from).map_err(files::package_failed)?
            {
                continue;
            }
            let mut name = to.into_os_string();
            name.push(format!(".from-backup-{}", package.manifest.created_at));
            to = name.into();
        }
        fs::create_dir_all(to.parent().expect("在 legacy 里面")).map_err(files::package_failed)?;
        let mut temporary = to.clone().into_os_string();
        temporary.push(".new");
        let temporary = PathBuf::from(temporary);
        files::copy_checked(&from, &temporary).map_err(files::package_failed)?;
        files::put_in_place(&temporary, &to).map_err(files::package_failed)?;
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
        let _one = exclusive(shelf, on)?;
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
        // 没登记的书不在换库以前留的备份包里，只在换下来的原文件里：有的话就说文件夹。
        let strays = !super::unlisted_books(shelf).is_ok_and(|strays| strays.is_empty());
        let mut staging = Staging::begin(shelf, self, Scope::Library, true, on)?;
        let dir = shelf.dir();
        let total = 1 + self.manifest.books.len() as u32;
        let step = Step::Preparing { done: 0, total };
        report(on, step)?;
        copy_database(&self.library(), &staging.library(), on, step)?;
        for (done, book) in (1..).zip(&self.manifest.books) {
            staging.take_book(self, book.id, on, Step::Preparing { done, total })?;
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
                let step = Step::Preparing { done: total, total };
                // 本社库读不出来也留：包里的书目照样列着这本书。
                let entries = view(dir.library(), self, None).ok();
                keep_entry(&staging.library(), entries.as_deref(), book.id)?;
                copy_database(&current, &staging.book(book.id), on, step)?;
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
        let replaced = if strays {
            staging.folder()
        } else {
            staging.replaced()
        };
        Ok(RestoredBackup {
            books,
            replaced: replaced.display().to_string(),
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
        if state.is_none() && here.exists() {
            // 书目里没有它，文件却在：里面可能有备份以后写的字，换掉了编辑也不知道。先挪走再来。
            return Err(ServiceError {
                detail: Some("a file of this book is there but not listed".into()),
                ..ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
            });
        }
        // 书目里在用着的书只换它的书库，别的书照常用。
        let alone = state.as_deref() == Some("ready");
        let keep = if state.is_some() {
            Scope::Book { book }
        } else {
            Scope::Library
        };
        let mut staging = Staging::begin(shelf, self, keep, false, on)?;
        if !alone {
            staging.copy_current(on)?;
        }
        // 不是只换这一本的，前面已经把现在的库都抄好了。
        let done = u32::from(!alone);
        staging.take_book(self, book, on, Step::Preparing { done, total: 1 })?;
        keep_originals(shelf, self)?;
        if alone {
            self.register_originals(shelf, book)?;
            report(on, Step::Preparing { done: 1, total: 1 })?;
            // 换在那本书的写线程上做，进度收回到这里报，报完它才接着做。
            let (send, steps) = mpsc::channel();
            let say = move |step: Step| {
                let (reported, wait) = mpsc::channel();
                if send.send((step, reported)).is_ok() {
                    let _ = wait.recv();
                }
            };
            let upgrading = say.clone();
            let (incoming, was) = (staging.book(book), staging.marks.get(&here).copied());
            let store = shelf.replace_book_if(
                book,
                move || {
                    // 这时旧的已经关掉，没有人能再写。备的途中写过的不在换库前留的那一份里，就不换。
                    if fingerprint(&here) != was.flatten() {
                        return Err(merge::outdated());
                    }
                    raise(&incoming, here.exists().then_some(&*here))
                },
                move |step| say(Step::Switching(step)),
                move |stage| {
                    if let migrate::Stage::Copying { done, total } = stage {
                        upgrading(Step::Upgrading { done, total });
                    }
                },
            );
            for (step, reported) in steps {
                let _ = on(step);
                let _ = reported.send(());
            }
            let opened = store.opened();
            staging.finish(opened)?;
        } else {
            raise(&staging.book(book), here.exists().then_some(&*here))?;
            let library = staging.library();
            merge::restore_entry(&library, &self.library(), book)?;
            raise(&library, Some(&shelf.dir().library()))?;
            staging.switch_all(on)?;
        }
        Ok(RestoredBackup {
            books: 1,
            replaced: staging.replaced().display().to_string(),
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
        if super::library_unreadable(shelf)? {
            return Err(ErrorKind::StorageFailed(StorageFailed::Unreadable).into());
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
        let placed = |book: BookId| dir.book(book).exists();
        let plan = merge::plan(&library, &ours, &placed, self)?;
        merge::describe(&plan, &library, &ours, self, self.id)
    }

    /// 照预览合并。`seen` 是编辑看过的那一份预览：这以后要选的地方多了、少了、内容变了，就不做，请编辑重看。
    pub fn apply_merge(
        &self,
        shelf: &Shelf,
        seen: &Merge,
        choices: &[MergeChoice],
        others: Option<MergeSide>,
        work: BookWork,
        on: &mut On<'_>,
    ) -> Result<MergeReport, ServiceError> {
        let chosen = seen.choose(choices, others)?;
        let _one = exclusive(shelf, on)?;
        if !seen.changes {
            return Ok(MergeReport {
                lines: seen.preview.lines.clone(),
                replaced: String::new(),
                restarting: false,
            });
        }
        let mut staging = Staging::begin(shelf, self, Scope::Library, false, on)?;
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
        let placed = |book: BookId| staging.book(book).exists();
        let plan: Plan = merge::plan(&library, &ours, &placed, self)?;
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
            let step = Step::Merging { done, total };
            report(on, step)?;
            let id = book.id;
            match what {
                BookPlan::Added { .. } => {
                    staging.take_book(self, id, on, step)?;
                    raise(&staging.book(id), None)?;
                }
                BookPlan::Merge(diff) if diff.changes() => {
                    let path = staging.book(id);
                    self.merge_book(shelf, &path, id, diff, &chosen, work)?;
                    seal_merged(&path)?;
                    raise(&path, Some(&shelf.dir().book(id)))?;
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
            replaced: staging.replaced().display().to_string(),
            restarting: true,
        })
    }
}

impl Package {
    /// 合一本书。`path` 是备换的那一份。
    fn merge_book(
        &self,
        shelf: &Shelf,
        path: &Path,
        book: BookId,
        diff: &BookDiff,
        chosen: &HashMap<String, MergeSide>,
        work: BookWork,
    ) -> Result<(), ServiceError> {
        let theirs = self.book(book);
        let write = |body: &dyn Fn(&mut Write<'_>) -> Result<(), ServiceError>| {
            let mut writer = shelf.dir().open_writer(path, &BOOK, None, &mut |_| {})?;
            writer.transaction(body)?;
            writer.close()
        };
        let keep = |from: &Path, name: &str| {
            let from = read_only(from).map_err(unreadable)?;
            let manuscripts = strings(&from, "SELECT id FROM manuscripts")?;
            write(&|write| {
                for manuscript in &manuscripts {
                    (work.keep_text)(write, &from, parse(manuscript)?, name)?;
                }
                Ok(())
            })
        };
        let [keep_ours, keep_theirs] = diff.to_keep(book, chosen);
        let before = self.folder.join("before.sqlite");
        if keep_ours {
            files::remove(&before).map_err(files::package_failed)?;
            fs::copy(path, &before).map_err(files::package_failed)?;
        }
        let changed = merge::apply_book(path, &theirs, book, diff, chosen)?;
        // 合完再存，包里带来的版本里已经有一样的就不用存了。
        // 名字跟着书走到别的电脑上，所以不说“这台”。
        if keep_ours {
            keep(&before, "合并备份以前的正文")?;
        }
        if keep_theirs {
            keep(&theirs, "合并备份时没有选上的正文（备份包里的）")?;
        }
        if changed {
            write(&|write| {
                for manuscript in &strings(write, "SELECT DISTINCT manuscript FROM marks")? {
                    let on: Vec<ParagraphId> = write
                        .prepare(
                            "SELECT DISTINCT paragraph FROM marks
                             WHERE manuscript = ?1 AND placed = 1",
                        )
                        .and_then(|mut query| {
                            query
                                .query_map([manuscript], |row| row.get::<_, String>(0))?
                                .collect::<rusqlite::Result<Vec<_>>>()
                        })
                        .map_err(unreadable)?
                        .iter()
                        .map(|id| parse(id))
                        .collect::<Result<_, _>>()?;
                    (work.recheck)(write, parse(manuscript)?, &on)?;
                }
                Ok(())
            })?;
        }
        Ok(())
    }
}

fn strings(connection: &Connection, sql: &str) -> Result<Vec<String>, ServiceError> {
    connection
        .prepare(sql)
        .and_then(|mut query| query.query_map([], |row| row.get(0))?.collect())
        .map_err(unreadable)
}

pub(super) fn readable(path: &Path) -> bool {
    read_only(path)
        .and_then(|connection| migrate::check(&connection))
        .is_ok()
}

/// 核一遍，读不下去是因为什么。打开时已经等过占着它的程序，这里不再等。
fn trouble(path: &Path) -> Option<ErrorCode> {
    let checked = read_only(path).and_then(|connection| {
        connection.busy_timeout(Duration::ZERO)?;
        migrate::check(&connection)
    });
    checked.err().and_then(|error| error.sqlite_error_code())
}

/// 是文件自己坏了。不是盘满、被占着、没有权限这些一时读不了的。
pub(super) fn corrupt(path: &Path) -> bool {
    let trouble = trouble(path);
    matches!(
        trouble,
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)
    )
}

/// 打开时报了 `error`，是因为正被别的程序占着。
pub(super) fn held(path: &Path, error: &ServiceError) -> bool {
    // 5 是占着，6 是锁着，高位是更细的原因。写锁被占着时照样读得到，要看打开时说的。
    let detail = error.detail.as_deref();
    let code = detail.and_then(|detail| detail.strip_prefix("sqlite ")?.parse::<i32>().ok());
    code.is_some_and(|code| matches!(code & 0xff, 5 | 6))
        || refused_by_system(path).is_some_and(|code| cfg!(windows) && matches!(code, 32 | 33))
        || matches!(
            trouble(path),
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
        )
}

/// 系统不让打开：文件好不好还不知道，不能说成坏了。
pub(super) fn forbidden(path: &Path) -> bool {
    let denied: &[i32] = if cfg!(windows) { &[5] } else { &[1, 13] };
    refused_by_system(path).is_some_and(|code| denied.contains(&code))
}

/// 照写库那样打开这个文件，系统不答应的话给出错误号。Windows 上别的程序可以独占着文件不让人开
/// （32、33），数据库只说打不开，认不出来。
fn refused_by_system(path: &Path) -> Option<i32> {
    let opened = fs::OpenOptions::new().read(true).write(true).open(path);
    opened.err().and_then(|error| error.raw_os_error())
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
///
/// `here` 是现在的本社库，读不出来的是空的：这时只能靠包里的书目。
fn keep_entry(library: &Path, here: Option<&Path>, book: BookId) -> Result<(), ServiceError> {
    let listed = read_only(library)
        .and_then(|connection| {
            connection
                .prepare("SELECT 1 FROM books WHERE id = ?1")?
                .exists([book.to_string()])
        })
        .map_err(sql)?;
    let Some(here) = here else {
        return if listed {
            Ok(())
        } else {
            Err(ErrorKind::StorageFailed(StorageFailed::Unreadable).into())
        };
    };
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
