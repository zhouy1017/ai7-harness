//! 在 `incoming/` 里备好要换上去的库，再换。备的时候现在的库照常能用，随时能停。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::{self, Read, Seek},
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
    Connection, OpenFlags, OptionalExtension,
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
    switch::Switching,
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

/// 要换上去的库最后这样关好：只剩一个文件，日志已经是服务平时用的那一种。
///
/// 不然换上去以后，头一次打开还要改写它，改的时候先写一份回滚日志。那一下断了，旁边留着没退回去的日志，
/// 只读的连接打不开它，好好的库会被说成坏了。
fn seal(path: &Path) -> rusqlite::Result<()> {
    let connection = open(path)?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.close().map_err(|(_, error)| error)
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
            let _ = files::remove_folder(&self.incoming);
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
        // 回滚日志留在原地的话，会被当成换上来的那一份的。
        super::roll_back(dir)?;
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
        files::remove_folder(&incoming)
            .and_then(|()| fs::create_dir_all(incoming.join("books")))
            .map_err(files::package_failed)?;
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

    /// 写一个能用“从备份恢复”找回来的备份包。要换的那本书坏得备不出来，就只靠换下来的原文件；正被别的程序
    /// 占着的不是坏了，不换。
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
        let Err(error) = written else {
            return Ok(());
        };
        if stopped {
            return Err(error);
        }
        // 总库刚刚还是好的。不留副本就换，只许是要换的那本书自己坏了。
        let (kept, may_be_broken) = match scope {
            // 哪一本书被占着，都抄不成。
            Scope::Library => (self.marks.keys().cloned().collect(), false),
            Scope::Book { book } => (vec![self.shelf.dir().book(book)], true),
        };
        match kept.iter().find_map(|path| in_use(path, &error)) {
            Some(in_use) => Err(in_use),
            None if may_be_broken && is_damage(&error) => Ok(()),
            None => Err(error),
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
        copy_database(&dir.library(), &self.library(), on, step)
            .map_err(|error| or_in_use(&dir.library(), error))?;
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
                    if let Some(in_use) = in_use(&path, &error) {
                        return Err(in_use);
                    }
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

    /// 全部关好才能换，见 [`seal`]。
    fn seal(&self) -> Result<(), ServiceError> {
        let books: Vec<_> = book_files(&self.incoming.join("books"))?
            .map(|(path, _)| path)
            .collect();
        for path in std::iter::once(self.library()).chain(books) {
            // 原样带过来的坏书打不开，它本来就只有一个文件。
            let _ = seal(&path);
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

/// 包里没有只留本机的设置、服务运行记录和官方客户端的登录，从现在的库抄过去。现在的库坏了，读得出几行抄几行，
/// 不能为了它们恢复不成。没有坏、只是这会儿读不了的要报错：少抄几行，这台上的设置就悄悄没了。
fn carry_local(library: &Path, here: &Path) -> Result<(), ServiceError> {
    let connection = open(library).map_err(sql)?;
    for (table, key, which) in [
        ("settings", "id", "local = 1"),
        ("service_runs", "epoch", "1"),
        ("login_slots", "id", "1"),
    ] {
        let select = format!("SELECT * FROM {table} WHERE {which}");
        let (Rows { columns, rows }, _) = salvage(here, &select)?;
        if rows.is_empty() {
            continue;
        }
        let set: Vec<_> = columns
            .iter()
            .map(|column| format!("{column} = excluded.{column}"))
            .collect();
        let insert = format!(
            "{} ON CONFLICT ({key}) DO UPDATE SET {}",
            insert_into(table, &columns),
            set.join(", ")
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

/// 加一次撤回，已经记着的不动。没有写的几列从头来：第一步还没有做，也没有做完。
const NOTE_REVOKED: &str = "INSERT INTO revocations (id, kind, target, reason, at, format)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (id) DO NOTHING";
const REVOKED: &str = "SELECT id, kind, target, reason, at, format FROM revocations ORDER BY seq";

/// 备份以后在这台上撤回过的，恢复以后仍算撤回，从头处理，每本书都排上待修。指着撤回了的包的指针换掉：换成
/// 这台上现在用着的那个，它要的东西一起带过去；没有就用备份里最近一个没有撤回的，再没有就停用。
///
/// 现在的库坏了，读得出几条算几条，不能为了它们恢复不成。没有坏、只是这会儿读不了的要报错：少一条，撤回过的就
/// 又能用了。
fn keep_revoked(library: &Path, here: &Path) -> Result<(), ServiceError> {
    let (revoked, _) = salvage(here, REVOKED)?;
    if revoked.rows.is_empty() {
        return Ok(());
    }
    let connection = open(library).map_err(sql)?;
    let note = || -> rusqlite::Result<Vec<String>> {
        connection.execute_batch("BEGIN")?;
        for one in revoked.rows {
            if connection.execute(NOTE_REVOKED, params_from_iter(&one))? > 0 {
                connection.execute(
                    "INSERT INTO repair_queue (revocation, book) SELECT ?1, id FROM books",
                    [&one[0]],
                )?;
            }
        }
        connection.execute_batch("COMMIT")?;
        connection
            .prepare(
                "SELECT purpose FROM recipe_pointers
                 WHERE bundle IN (SELECT bundle FROM revoked_bundles)",
            )?
            .query_map([], |row| row.get(0))?
            .collect()
    };
    let stale = note().map_err(sql)?;
    if stale.is_empty() {
        return Ok(());
    }
    let (in_use, _) = salvage(here, "SELECT purpose, bundle FROM recipe_pointers")?;
    match merge::bring_bundles(library, here) {
        // 坏了，带不过来：不用它，后面往回找。
        Err(error) if !spoiled(here, &error) => return Err(or_in_use(here, error)),
        _ => {}
    }
    let switch = || -> rusqlite::Result<()> {
        connection.execute_batch("BEGIN")?;
        for purpose in &stale {
            let mut used = in_use.rows.iter();
            let used = used.find(|row| row[0] == Value::Text(purpose.clone()));
            let used = used.map_or(&Value::Null, |row| &row[1]);
            connection.execute(
                "UPDATE recipe_pointers SET epoch = epoch + 1, at = unixepoch(), bundle = coalesce(
                     (SELECT bundle FROM bundle_versions
                      WHERE bundle = ?2 AND bundle NOT IN (SELECT bundle FROM revoked_bundles)),
                     (SELECT to_bundle FROM switch_events
                      WHERE purpose = ?1 AND to_bundle IN (SELECT bundle FROM bundle_versions)
                          AND to_bundle NOT IN (SELECT bundle FROM revoked_bundles)
                      ORDER BY epoch DESC LIMIT 1))
                 WHERE purpose = ?1",
                params![purpose, used],
            )?;
            connection.execute(
                "INSERT INTO switch_events (id, purpose, from_bundle, to_bundle, epoch, reason)
                 SELECT lower(hex(randomblob(16))), purpose,
                     (SELECT to_bundle FROM switch_events WHERE purpose = ?1 ORDER BY epoch DESC LIMIT 1),
                     bundle, epoch, '恢复了备份，备份里用着的这一版后来撤回了'
                 FROM recipe_pointers WHERE purpose = ?1",
                [purpose],
            )?;
        }
        connection.execute_batch("COMMIT")
    };
    switch().map_err(sql)
}

/// 一条查询的行。
#[derive(Default)]
struct Rows {
    columns: Vec<String>,
    rows: Vec<Vec<Value>>,
}

/// 读到坏的地方就停，前面的照样给，另说读全了没有。
fn read_rows(path: &Path, select: &str) -> (Rows, rusqlite::Result<()>) {
    let mut found = Rows::default();
    let mut read = || -> rusqlite::Result<()> {
        let connection = read_only(path)?;
        let mut query = connection.prepare(select)?;
        found.columns = query.column_names().map(str::to_owned).collect();
        let count = found.columns.len();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let row = (0..count).map(|at| row.get(at)).collect::<Result<_, _>>()?;
            found.rows.push(row);
        }
        Ok(())
    };
    let whole = read();
    (found, whole)
}

/// 现在的库里的几行，另说读全了没有。真的坏了，读得出几行算几行；没有坏、只是这会儿读不了的要报错，不能当成
/// 没有。
fn salvage(path: &Path, select: &str) -> Result<(Rows, bool), ServiceError> {
    let (rows, whole) = read_rows(path, select);
    match whole.map_err(unreadable) {
        Ok(()) => Ok((rows, true)),
        Err(error) if spoiled(path, &error) => Ok((rows, false)),
        Err(error) => Err(or_in_use(path, error)),
    }
}

/// 把读来的行加进一张表。
fn insert_into(table: &str, columns: &[String]) -> String {
    let places = vec!["?"; columns.len()].join(", ");
    format!(
        "INSERT INTO {table} ({}) VALUES ({places})",
        columns.join(", ")
    )
}

/// 分区版本提到比现在用着的和换上来的都高，本机草稿不会误以为基线没变。
fn raise(incoming: &Path, current: Option<&Path>) -> Result<(), ServiceError> {
    let raise = || -> rusqlite::Result<()> {
        let connection = open(incoming)?;
        let current = current.map(read_only);
        for area in Area::ALL {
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
        let packed = self.books();
        let total = 1 + packed.len() as u32;
        let step = Step::Preparing { done: 0, total };
        report(on, step)?;
        copy_database(&self.library(), &staging.library(), on, step)?;
        for (done, book) in (1..).zip(&packed) {
            staging.take_book(self, book.id, on, Step::Preparing { done, total })?;
        }
        let mut books = self.manifest.books.len() as u32;
        // 包里缺了、现在还好的书留下来。
        for book in self.missing_books() {
            let here = dir.book(book.id);
            let current = match view(here.clone(), self, Some(book.id)) {
                Ok(current) => current,
                Err(error) => match in_use(&here, &error) {
                    // 占着的不是坏了，不能当成没有就丢下它。
                    Some(in_use) => return Err(in_use),
                    None => continue,
                },
            };
            let good = read_only(&current).and_then(|connection| {
                migrate::check(&connection)?;
                connection.query_row("SELECT id FROM store_identity", [], |row| {
                    row.get::<_, String>(0)
                })
            });
            if good.is_ok_and(|id| id == book.id.to_string()) {
                let step = Step::Preparing { done: total, total };
                let entries = match view(dir.library(), self, None) {
                    Ok(entries) => Some(entries),
                    // 本社库坏了也留：包里的书目照样列着这本书。
                    Err(error) if spoiled(&dir.library(), &error) => None,
                    Err(error) => return Err(or_in_use(&dir.library(), error)),
                };
                keep_entry(&staging.library(), entries.as_deref(), book.id)?;
                copy_database(&current, &staging.book(book.id), on, step)?;
                books += u32::from(book.id != BookId::HOUSE);
            }
        }
        // 本社那一本包里缺了、这边也没有好的：登记一起去掉，下次用到时重新建，不留一本打不开的。
        if self.missing_books().any(|book| book.id == BookId::HOUSE)
            && !staging.book(BookId::HOUSE).exists()
        {
            let forget = || -> rusqlite::Result<()> {
                let library = open(&staging.library())?;
                library.pragma_update(None, "foreign_keys", true)?;
                library.execute(
                    "DELETE FROM books WHERE id = ?1",
                    [BookId::HOUSE.to_string()],
                )?;
                Ok(())
            };
            forget().map_err(sql)?;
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
        keep_revoked(&staging.library(), &here)?;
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
            let tasks = self.listed(book)?;
            // 能叫停的最后一处。下面就往现在的本社库里写了，叫停的话说的是什么都没有写。
            report(on, Step::Preparing { done: 1, total: 1 })?;
            self.register_originals(shelf, book)?;
            // 换以前先排上：做到一半断了，只会多修一遍，不会漏。
            self.requeue_repairs(shelf, book)?;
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
                    raise(&incoming, here.exists().then_some(&*here))?;
                    seal(&incoming).map_err(sql)
                },
                move |step| say(Step::Switching(step)),
                move |stage| {
                    if let migrate::Stage::Copying { done, total } = stage {
                        upgrading(Step::Upgrading { done, total });
                    }
                },
            );
            let mut switched = false;
            for (step, reported) in steps {
                switched |= step == Step::Switching(Switching::Done);
                let _ = on(step);
                let _ = reported.send(());
            }
            let opened = store.opened();
            // 换上去了、接着打不开的（多半是正被别的程序占着），也是恢复好了：报错的话编辑会以为没有恢复。
            // 用到这本书时会再打开，打不开的原因那时照实说。
            staging.finish(if switched { Ok(()) } else { opened })?;
            // 书已经换好了，摘要没有写成也不算没有恢复：它以后照书库重算就对上了。
            let _ = relist(shelf, book, tasks);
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

    /// 退回来的是旧内容，里面可能有撤回以前做的结果：包里记着、这里没有的撤回补上，每一次撤回都给这本书重新
    /// 排上待修。
    fn requeue_repairs(&self, shelf: &Shelf, book: BookId) -> Result<(), ServiceError> {
        let (theirs, whole) = read_rows(&self.library(), REVOKED);
        whole.map_err(unreadable)?;
        shelf.library().run(move |write| {
            let queue = || -> rusqlite::Result<()> {
                for one in &theirs.rows {
                    write.execute(NOTE_REVOKED, params_from_iter(one))?;
                }
                requeue(write, &book.to_string())
            };
            queue().map_err(not_written)
        })
    }

    /// 包里的任务页上，这本书的那几行。
    fn listed(&self, book: BookId) -> Result<Rows, ServiceError> {
        let select = format!("SELECT * FROM task_list WHERE book = '{book}'");
        let (tasks, whole) = read_rows(&self.library(), &select);
        whole.map(|()| tasks).map_err(unreadable)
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
        let library =
            view(dir.library(), self, None).map_err(|error| or_in_use(&dir.library(), error))?;
        let packed = self.books();
        let total = packed.len() as u32;
        let mut views = BTreeMap::new();
        for (done, book) in (0..).zip(&packed) {
            report(on, Step::Preparing { done, total })?;
            let here = dir.book(book.id);
            let found = view(here.clone(), self, Some(book.id))
                .and_then(|found| check(&found).map(|()| found));
            match found {
                Ok(found) => {
                    views.insert(book.id, found);
                }
                // 正被占着的不是读不出来：报成读不出来，编辑会以为这本书坏了，合并也会漏掉它。
                Err(error) => {
                    if let Some(in_use) = in_use(&here, &error) {
                        return Err(in_use);
                    }
                }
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
            .books()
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

/// 任务页上这本书的那几行，换成 `tasks`。书退回去了，并进书系的那一份说的是退回以前的，要重新并。
fn relist(shelf: &Shelf, book: BookId, tasks: Rows) -> Result<(), ServiceError> {
    shelf.library().run(move |write| {
        let book = book.to_string();
        replace_tasks(write, &book, &tasks)
            .and_then(|()| {
                write.execute(
                    "UPDATE series_volumes SET stale = 1 WHERE book = ?1",
                    [&book],
                )
            })
            .map(drop)
            .map_err(not_written)
    })
}

fn strings(connection: &Connection, sql: &str) -> Result<Vec<String>, ServiceError> {
    connection
        .prepare(sql)
        .and_then(|mut query| query.query_map([], |row| row.get(0))?.collect())
        .map_err(unreadable)
}

pub(super) fn readable(path: &Path) -> bool {
    check(path).is_ok()
}

pub(super) fn check(path: &Path) -> Result<(), ServiceError> {
    read_only(path)
        .and_then(|connection| migrate::check(&connection))
        .map_err(unreadable)
}

/// 打开、核对一个库时报了 `error`：是因为内容坏了。数据库或者我们自己认出内容不对的才算。
///
/// 读不了、打不开、没有权限、盘满了，都说明不了它坏没坏，不能算：编辑会照着提示拿旧备份换掉一份好的。
pub(super) fn spoiled(path: &Path, error: &ServiceError) -> bool {
    match error.kind {
        ErrorKind::StorageFailed(StorageFailed::UnknownFormat) => true,
        // 没有错误码的，是读出来的东西不像我们写的。1 是少表少列。
        ErrorKind::StorageFailed(StorageFailed::Unreadable)
            if code(error).is_none_or(|code| code == 1 || is_content(code)) =>
        {
            true
        }
        // 只说读不出、没有写成、没有升级成，没说是内容不对：现在看一眼是不是。
        ErrorKind::StorageFailed(
            StorageFailed::Unreadable
            | StorageFailed::NothingWritten
            | StorageFailed::Damaged
            | StorageFailed::UpgradeFailed,
        ) => check(path).is_err_and(|error| code(&error).is_some_and(is_content)),
        _ => false,
    }
}

/// 数据库给的错误码，低八位是大类。
fn code(error: &ServiceError) -> Option<i32> {
    let detail = error.detail.as_deref()?;
    detail.strip_prefix("sqlite ")?.parse().ok()
}

/// 11 是内容损坏，26 是不像数据库。
fn is_content(code: i32) -> bool {
    matches!(code & 0xff, 11 | 26)
}

/// 打开、核对、抄一个库时报了 `error`：是因为正被别的程序占着，就给出 [`StorageFailed::InUse`]。
pub(super) fn in_use(path: &Path, error: &ServiceError) -> Option<ServiceError> {
    let held = match error.kind {
        ErrorKind::StorageFailed(
            StorageFailed::Unreadable
            | StorageFailed::NothingWritten
            | StorageFailed::Damaged
            | StorageFailed::UpgradeFailed,
        )
        | ErrorKind::OutcomeUnknown(_) => {
            // 5 是占着，6 是锁着。
            code(error).is_some_and(|code| matches!(code & 0xff, 5 | 6)) || occupied(path)
        }
        _ => false,
    };
    held.then(|| ServiceError {
        detail: error.detail.clone(),
        ..ErrorKind::StorageFailed(StorageFailed::InUse).into()
    })
}

/// 同上，不是被占着的就还是原来的错误。
pub(crate) fn or_in_use(path: &Path, error: ServiceError) -> ServiceError {
    in_use(path, &error).unwrap_or(error)
}

/// Windows 上别的程序能让我们打不开一个文件（32），或者打得开、读不了（33）。占的是库自己，还是旁边的日志，
/// 数据库都只说读不了、打不开，所以每个文件都照它那样打开、读一遍。别的系统上没有这种占法。
fn occupied(path: &Path) -> bool {
    // 在 Mac 上开了再关，会把我们自己在这个文件上的锁也放掉。
    if !cfg!(windows) {
        return false;
    }
    // 数据库自己加锁的那几个字节不读：我们正在写、正在并日志的时候也锁着，不是别的程序。
    // 库的在 1 GB 那一处，`-shm` 的在第 120 个字节起的九个，里面都不放内容。
    let files = [
        ("", 0x4000_0000..0x4000_0200),
        ("-wal", 0..0),
        ("-shm", 120..129),
        ("-journal", 0..0),
    ];
    files.into_iter().any(|(tail, locks)| {
        let mut name = path.as_os_str().to_owned();
        name.push(tail);
        let read = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(Path::new(&name))
            .and_then(|mut file| {
                io::copy(&mut (&mut file).take(locks.start), &mut io::sink())?;
                file.seek(io::SeekFrom::Start(locks.end))?;
                io::copy(&mut file, &mut io::sink())
            });
        read.is_err_and(|error| matches!(error.raw_os_error(), Some(32 | 33)))
    })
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

/// 包里缺了、现在留下来的书：书目里要有它，它用着的原件要登记着，任务页上是它现在的任务，每一次撤回都要重新修它。
///
/// `here` 是现在的本社库，读不出来的是空的：这时只能靠包里的书目。
fn keep_entry(library: &Path, here: Option<&Path>, book: BookId) -> Result<(), ServiceError> {
    let id = book.to_string();
    let listed = |path: &Path| -> rusqlite::Result<bool> {
        read_only(path)?
            .prepare("SELECT 1 FROM books WHERE id = ?1")?
            .exists([&id])
    };
    if !listed(library).map_err(sql)? {
        let Some(here) = here else {
            return Err(ErrorKind::StorageFailed(StorageFailed::Unreadable).into());
        };
        merge::restore_entry(library, here, book)?;
    }
    // 包里那几行是备份时的，书留下来的是现在的。现在的本社库没有列着这本书、或者坏了读不全，才用包里的。
    let mut tasks = None;
    if let Some(here) = here {
        let (known, _) = salvage(here, &format!("SELECT 1 FROM books WHERE id = '{id}'"))?;
        let select = format!("SELECT * FROM task_list WHERE book = '{id}'");
        let (rows, whole) = salvage(here, &select)?;
        tasks = (whole && !known.rows.is_empty()).then_some(rows);
    }
    let register = || -> rusqlite::Result<()> {
        let connection = open(library)?;
        if let Some(here) = here {
            connection.execute(
                "ATTACH DATABASE ?1 AS here",
                [here.to_str().ok_or(rusqlite::Error::InvalidQuery)?],
            )?;
            connection.execute(
                "INSERT OR IGNORE INTO main.original_uses
                 SELECT * FROM here.original_uses WHERE book = ?1",
                [&id],
            )?;
        }
        if let Some(tasks) = tasks {
            replace_tasks(&connection, &id, &tasks)?;
        }
        // 包里写着修过了的，说的是备份时的那一份。这一份修到哪里不知道，每一次撤回都重新排上。
        requeue(&connection, &id)
    };
    register().map_err(sql)
}

/// 每一次撤回都给这本书重新排上待修，修过的也从头来。
fn requeue(library: &Connection, book: &str) -> rusqlite::Result<()> {
    library
        .execute(
            "INSERT INTO main.repair_queue (revocation, book) SELECT id, ?1 FROM main.revocations WHERE 1
             ON CONFLICT DO UPDATE SET state = excluded.state, body = excluded.body, at = excluded.at",
            [book],
        )
        .map(drop)
}

/// 任务页上这本书的那几行，换成 `tasks`。
fn replace_tasks(library: &Connection, book: &str, tasks: &Rows) -> rusqlite::Result<()> {
    library.execute("DELETE FROM main.task_list WHERE book = ?1", [book])?;
    let mut insert = library.prepare(&insert_into("main.task_list", &tasks.columns))?;
    for row in &tasks.rows {
        insert.execute(params_from_iter(row))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::migrate::Target;

    fn library(dir: &Path, name: &str, sql: &str) -> PathBuf {
        let path = dir.join(name);
        let target = Target {
            path: &path,
            copies: dir,
            low_water: 0,
        };
        let connection = migrate::open(&target, &LIBRARY, Some("号"), &mut |_| {}).unwrap();
        connection.execute_batch(sql).unwrap();
        connection.close().unwrap();
        path
    }

    /// 只留本机的设置：读得全的抄过去；坏了的不拦着恢复；没有坏、这会儿打不开的要报错，不能当成一条也没有。
    #[test]
    fn local_settings_are_carried_or_the_restore_stops() {
        let dir = ai7_tests::new_data_dir();
        let mine = "INSERT INTO settings (id, value, local) VALUES ('窗口', '自拟', 1);
             INSERT INTO login_slots (id, client, own, name) VALUES ('本机', 'claude', 1, '自拟')";
        let here = library(&dir, "here.sqlite", mine);
        let incoming = library(&dir, "incoming.sqlite", "");
        let carried = || -> i64 {
            let connection = open(&incoming).unwrap();
            let count = "SELECT (SELECT count(*) FROM settings WHERE local = 1)
                 + (SELECT count(*) FROM login_slots)";
            connection.query_row(count, [], |row| row.get(0)).unwrap()
        };
        // 一个文件夹：打不开，可是说不上内容坏了。
        let error = carry_local(&incoming, &dir).unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::Unreadable)
        );
        let broken = dir.join("broken.sqlite");
        fs::write(&broken, [7; 4096]).unwrap();
        carry_local(&incoming, &broken).unwrap();
        assert_eq!(carried(), 0);
        carry_local(&incoming, &here).unwrap();
        assert_eq!(carried(), 2);
    }
}
