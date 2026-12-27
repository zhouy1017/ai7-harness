//! 打开旧库。
//!
//! 旧目录里的文件只当普通文件读，从不交给数据库打开：打开一次也可能改掉 `-wal`、`-shm`。
//! 整个目录抄进数据目录的 `legacy/<旧库号>/<这一刻的摘要>/`，再从抄好的那份另抄库文件来打开。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::Duration,
};

use ai7_store::{
    digest::{Digest, Hash},
    queue::DataDir,
};
use rusqlite::{Connection, OpenFlags, Params, types::Value};
use sha2::{Digest as _, Sha256};

use super::{Alive, ImportError, check, map};

/// 认得的库修订号。
pub const OLDEST: u32 = 113;
pub const NEWEST: u32 = 125;

const DATABASE: &str = "store/ai7.sqlite";
/// 把书稿和文档分开的临时视图，和去向表一起定的。
const VIEWS: &str = include_str!("../../../../docs/0.9/legacy-map/views.sql");

/// 叫停时从读写文件的深处带出来的记号，[`ImportError::files`] 认它。
#[derive(Debug)]
pub(super) struct Halted;

impl std::fmt::Display for Halted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("halted")
    }
}

impl std::error::Error for Halted {}

fn ask(alive: Alive<'_>) -> io::Result<()> {
    if alive() {
        Ok(())
    } else {
        Err(io::Error::other(Halted))
    }
}

/// 改名、删除碰上别的程序（杀毒、索引、同步）正占着：隔这么久再试一次，最多再试这么多次，约一秒半。
const PAUSE: Duration = Duration::from_millis(50);
const TRIES: u32 = 30;

/// 做 `how`，被占着就等一会儿再做，等的时候叫得停；一直占着就照原来的错误报。
///
/// 5、32、33 是 Windows 上别的程序开着文件时报的。别的系统上开着也能改名、删除。
fn patiently(alive: Alive<'_>, how: impl Fn() -> io::Result<()>) -> io::Result<()> {
    let held =
        |error: &io::Error| cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33));
    for _ in 0..TRIES {
        match how() {
            Err(error) if held(&error) => {
                ask(alive)?;
                thread::sleep(PAUSE);
            }
            done => return done,
        }
    }
    how()
}

/// 打开着的旧库。
pub struct Old {
    db: Connection,
    tables: BTreeSet<String>,
    /// 旧库号。由库里最早的记录定，换一台电脑再导、旧版又用过一阵再导，都认得是同一个。
    pub source: String,
    /// 导入这一刻旧目录内容的摘要。
    pub snapshot: String,
    pub revision: i64,
    /// 抄进数据目录的那一份原件。
    pub preserved: PathBuf,
    /// 没有抄的：链接。
    pub skipped_links: u64,
    /// 打开的那一份所在的目录，跟着这个值一起删。
    _work: Scratch,
}

/// 用完就删的目录。
struct Scratch(PathBuf);

impl Scratch {
    /// 每次一个自己的目录。导入和预览在进程里排着队做，上次没删掉的可以一起清掉。
    fn new(data: &Path, alive: Alive<'_>) -> Result<Self, ImportError> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let all = data.join("legacy-incoming");
        match patiently(alive, || fs::remove_dir_all(&all)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                return Err(ImportError::files(error));
            }
            _ => {}
        }
        let nth = NEXT.fetch_add(1, Ordering::Relaxed);
        let this = all.join(format!("{}-{nth}", std::process::id()));
        fs::create_dir_all(&this).map_err(ImportError::files)?;
        Ok(Self(this))
    }
}

/// 旧目录和数据目录的实际位置，两个不许套在一起。
fn places(dir: &DataDir, folder: &Path) -> Result<(PathBuf, PathBuf), ImportError> {
    let data = dir.library();
    let data = data.parent().expect("本社库在数据目录里");
    let data = fs::canonicalize(data).map_err(ImportError::files)?;
    let Ok(folder) = fs::canonicalize(folder) else {
        return Err(
            match fs::symlink_metadata(folder).is_ok_and(|found| found.is_symlink()) {
                true => unplugged("选中的文件夹"),
                false => ImportError::not_found(),
            },
        );
    };
    if folder.starts_with(&data) || data.starts_with(&folder) {
        return Err(ImportError::overlapping());
    }
    // 链接先查：指错了地方的，后面看起来会像库坏了或没有库。
    for name in KNOWN {
        let link = folder.join(name);
        if fs::symlink_metadata(&link).is_ok_and(|found| found.is_symlink()) {
            check_link(&link, &folder, &data).map_err(ImportError::files)?;
        }
    }
    // 断了的链接先认出来：往下看只会像没有库，或者原件丢了。
    for relative in [DATABASE, "objects"] {
        unbroken(&folder, relative)?;
    }
    if !folder.join(DATABASE).is_file() {
        return Err(ImportError::not_found());
    }
    Ok((folder, data))
}

/// 这两个目录里的链接顺着走：有人把库或原件挪到了别的盘。
const KNOWN: [&str; 2] = ["store", "objects"];

/// 链接指回了旧目录里面（含 `store`），或指进了现在放书的目录。
#[derive(Debug)]
pub(super) struct BadLink;

impl std::fmt::Display for BadLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("bad link")
    }
}

impl std::error::Error for BadLink {}

fn check_link(link: &Path, folder: &Path, data: &Path) -> io::Result<()> {
    // 指向的东西不在了的，当没有。
    let Ok(target) = fs::canonicalize(link) else {
        return Ok(());
    };
    let back = target.starts_with(folder) || folder.starts_with(&target);
    if back || target.starts_with(data) || data.starts_with(&target) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, BadLink));
    }
    Ok(())
}

/// `relative` 这条路上不许有解不开的链接：指向的盘没插、文件夹搬走了。
///
/// 当成文件缺失接着导，编辑会以为原件丢了，所以整个停下，接回去再导。
fn unbroken(folder: &Path, relative: &str) -> Result<(), ImportError> {
    let mut at = String::new();
    for part in relative.split('/') {
        if !at.is_empty() {
            at.push('/');
        }
        at.push_str(part);
        let path = folder.join(&at);
        let Ok(found) = fs::symlink_metadata(&path) else {
            break;
        };
        if found.is_symlink() && fs::canonicalize(&path).is_err() {
            return Err(unplugged(&format!("旧版数据文件夹里的“{at}”")));
        }
    }
    Ok(())
}

fn unplugged(what: &str) -> ImportError {
    ImportError {
        code: "LEGACY_BROKEN_LINK",
        reason: format!(
            "{what}是一个指向别处的链接，现在打不开，可能是放它的移动盘或网络盘没有接上。这次什么也没有导入。"
        ),
        next: "请把盘接回去，确认打得开这个位置，再导一次。",
        detail: None,
    }
}

/// 顺着链接能抄的文件：旧库自己指着的，别的一概不碰。
///
/// 库文件也可能在链接后面，所以先只抄它出来问。问不出来（库是坏的）就只有库文件，后面打开时会报。
fn referred(
    folder: &Path,
    data: &Path,
    first: &Path,
    alive: Alive<'_>,
) -> Result<BTreeSet<String>, ImportError> {
    let mut found: BTreeSet<String> = ["", "-wal", "-journal"]
        .iter()
        .map(|suffix| format!("{DATABASE}{suffix}"))
        .chain(["store/ai7-data-version.json".to_owned()])
        .collect();
    let database = |relative: &str| relative.starts_with(DATABASE);
    copy_tree(folder, data, &found, first, database, alive)?;
    // 库里记的相对位置，不许跳出原件目录。
    let inside = |key: &str| {
        key.split('/')
            .all(|part| !part.is_empty() && part != ".." && !part.contains(['\\', ':']))
    };
    let mut keys = || -> rusqlite::Result<()> {
        let db = Connection::open(first.join(DATABASE))?;
        let mut query = db.prepare("SELECT relative_key FROM content_objects")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            // 一条地址读不出来只少这一个原件，导书时按缺失报。
            if let Ok(key) = row.get::<_, String>(0)
                && inside(&key)
            {
                found.insert(format!("objects/{key}"));
            }
        }
        Ok(())
    };
    let _ = keys();
    for relative in &found {
        if !folder.join(relative).is_file() {
            unbroken(folder, relative)?;
        }
    }
    Ok(found)
}

fn database_size(folder: &Path) -> u64 {
    ["", "-wal", "-journal"]
        .iter()
        .filter_map(|suffix| fs::metadata(folder.join(format!("{DATABASE}{suffix}"))).ok())
        .map(|file| file.len())
        .sum::<u64>()
        * 2
}

/// 导入要用的磁盘：原件副本一份，打开用的库一份，新库里的原件和内容至多再一份。
fn room_for(
    folder: &Path,
    data: &Path,
    through: &BTreeSet<String>,
    alive: Alive<'_>,
) -> io::Result<u64> {
    let (files, _) = list(folder, data, through)?;
    let mut all = 0;
    for relative in files {
        ask(alive)?;
        all += fs::metadata(folder.join(relative))?.len();
    }
    Ok(all * 2 + database_size(folder))
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // 删不掉下次开头再删。
        let _ = fs::remove_dir_all(&self.0);
        // 上一层空了才删得掉。
        let _ = self.0.parent().map(fs::remove_dir);
    }
}

impl Old {
    /// 抄一份原件进数据目录，打开它。旧库不对劲时什么也不留。
    pub fn open(dir: &DataDir, folder: &Path) -> Result<Self, ImportError> {
        Self::open_watched(dir, folder, &|| true)
    }

    /// 同 [`Old::open`]，抄和读的中间问 `alive`。
    pub fn open_watched(
        dir: &DataDir,
        folder: &Path,
        alive: Alive<'_>,
    ) -> Result<Self, ImportError> {
        let (folder, data) = places(dir, folder)?;
        dir.check_room(database_size(&folder))?;
        let scratch = Scratch::new(&data, alive)?;
        let through = referred(&folder, &data, &scratch.0.join("first"), alive)?;
        // 原样留一份，打开的又是一份，新库里还要放下原件和内容。
        let room = room_for(&folder, &data, &through, alive).map_err(ImportError::files)?;
        dir.check_room(room)?;
        let copy = scratch.0.join("copy");
        let (snapshot, renamed, skipped_links) =
            copy_tree(&folder, &data, &through, &copy, |_| true, alive)?;
        let mut old = Self::read(scratch, &copy, skipped_links, alive)?;
        old.source = old.identify(&snapshot)?;
        old.preserved = keep(&data, &old.source, &snapshot, &renamed, &copy, alive)?;
        old.snapshot = snapshot;
        Ok(old)
    }

    /// 只看不导：只抄库文件，什么也不留下。返回打开的库和导入要用的磁盘字节数。
    pub fn peek(dir: &DataDir, folder: &Path) -> Result<(Self, u64), ImportError> {
        Self::peek_watched(dir, folder, &|| true)
    }

    /// 同 [`Old::peek`]，抄和读的中间问 `alive`。
    pub fn peek_watched(
        dir: &DataDir,
        folder: &Path,
        alive: Alive<'_>,
    ) -> Result<(Self, u64), ImportError> {
        let (folder, data) = places(dir, folder)?;
        dir.check_room(database_size(&folder))?;
        let scratch = Scratch::new(&data, alive)?;
        let through = referred(&folder, &data, &scratch.0.join("first"), alive)?;
        let room = room_for(&folder, &data, &through, alive).map_err(ImportError::files)?;
        let copy = scratch.0.join("copy");
        let database = |relative: &str| relative.starts_with(DATABASE);
        let (_, _, skipped_links) = copy_tree(&folder, &data, &through, &copy, database, alive)?;
        let mut old = Self::read(scratch, &copy, skipped_links, alive)?;
        old.source = old.identify("")?;
        Ok((old, room))
    }

    /// 打开抄好的库文件。打开的是另一份：数据库会并日志、改 `-shm`，抄下来的原件那一份不能动。
    fn read(
        scratch: Scratch,
        copy: &Path,
        skipped_links: u64,
        alive: Alive<'_>,
    ) -> Result<Self, ImportError> {
        let work = scratch.0.join("open");
        fs::create_dir_all(&work).map_err(ImportError::files)?;
        for suffix in ["", "-wal", "-journal"] {
            let from = copy.join(format!("{DATABASE}{suffix}"));
            if from.is_file() {
                copy_file(&from, &work.join(format!("ai7.sqlite{suffix}")), alive)
                    .map_err(ImportError::files)?;
            }
        }
        let mut db = Connection::open_with_flags(
            work.join("ai7.sqlite"),
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let revision: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        let tables: BTreeSet<String> = db
            .prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table'")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        if revision == 0 || !tables.contains("books") || !tables.contains("manuscripts") {
            return Err(ImportError::not_found());
        }
        if !(i64::from(OLDEST)..=i64::from(NEWEST)).contains(&revision) {
            return Err(ImportError::revision(revision));
        }
        // 个别行的值不合旧库自己的约束或类型不算整库损坏：那几条逐条处理，报进对账（FR-LIB-042）。
        let one_row = |line: &str| {
            ["CHECK constraint failed", "NULL value in", "non-"]
                .iter()
                .any(|start| line.starts_with(start))
        };
        let damaged = quick_check(&mut db, alive)?
            .iter()
            .any(|line| line != "ok" && !one_row(line));
        if damaged {
            return Err(ImportError::corrupt("quick_check"));
        }
        db.execute_batch(VIEWS)?;
        db.execute_batch("PRAGMA query_only = ON")?;
        Ok(Self {
            db,
            tables,
            source: String::new(),
            snapshot: String::new(),
            revision,
            preserved: PathBuf::new(),
            skipped_links,
            _work: scratch,
        })
    }

    fn identify(&self, snapshot: &str) -> Result<String, ImportError> {
        for (table, sql) in [
            (
                "service_lifetimes",
                "SELECT lifetime_id FROM service_lifetimes ORDER BY started_at, lifetime_id",
            ),
            (
                "books",
                "SELECT book_id FROM books ORDER BY created_at, book_id",
            ),
        ] {
            if self.tables.contains(table) {
                let mut query = self.db.prepare(sql)?;
                let mut rows = query.query([])?;
                // 号读不出来的行跳过，不让一行坏掉整库。
                while let Some(row) = rows.next()? {
                    if let Ok(first) = row.get::<_, String>(0) {
                        return Ok(map::derived("", table, &first));
                    }
                }
            }
        }
        Ok(map::derived("", "snapshot", snapshot))
    }

    pub fn has(&self, table: &str) -> bool {
        self.tables.contains(table)
    }

    pub fn tables(&self) -> impl Iterator<Item = &str> {
        self.tables.iter().map(String::as_str)
    }

    /// 一张旧表里的行。`rest` 接在 `FROM` 后面。这一代没有这张表，就是一行也没有。
    ///
    /// 五代之间列有出入，所以按列名取，没有的列就是空。
    pub fn rows(
        &self,
        table: &str,
        rest: &str,
        params: impl Params,
    ) -> Result<Vec<Row>, ImportError> {
        if !self.has(table) {
            return Ok(Vec::new());
        }
        let mut query = self
            .db
            .prepare_cached(&format!("SELECT * FROM main.\"{table}\" {rest}"))?;
        let names: Vec<String> = query.column_names().map(str::to_owned).collect();
        // 列声明的类型。旧表是严格类型的，对不上的值说明这一行坏了。
        let types: BTreeMap<String, String> = self
            .db
            .prepare_cached("SELECT name, type FROM pragma_table_info(?1, 'main')")?
            .query_map([table], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut rows = query.query(params)?;
        let mut found = Vec::new();
        while let Some(row) = rows.next()? {
            let mut one = Row::default();
            for (at, name) in names.iter().enumerate() {
                match row.get::<_, Value>(at) {
                    Ok(value) => {
                        one.broken |= match types.get(name).map(String::as_str) {
                            Some("TEXT") => !matches!(value, Value::Text(_) | Value::Null),
                            Some("INTEGER") => !matches!(value, Value::Integer(_) | Value::Null),
                            _ => false,
                        };
                        one.columns.insert(name.clone(), value);
                    }
                    Err(_) => one.broken = true,
                }
            }
            found.push(one);
        }
        Ok(found)
    }

    /// `which` 是去向表里“取哪些行”那一格。
    pub fn count(&self, table: &str, which: &str) -> Result<u64, ImportError> {
        if !self.has(table) {
            return Ok(0);
        }
        let filter = if which == "全部" {
            String::new()
        } else {
            format!(" WHERE {which}")
        };
        let count: i64 = self.db.query_row(
            &format!("SELECT count(*) FROM main.\"{table}\"{filter}"),
            [],
            |row| row.get(0),
        )?;
        Ok(count as u64)
    }

    /// 旧库的时间写法换成 Unix 秒。读不出来就是空，不编一个。
    pub fn seconds(&self, time: Option<&str>) -> Option<i64> {
        self.db
            .query_row("SELECT unixepoch(?1)", [time?], |row| row.get(0))
            .ok()
            .flatten()
    }
}

/// 大库核一遍要好几秒，中间没有地方能插话：放到另一个线程做，这边接着问，要停就打断它。
fn quick_check(db: &mut Connection, alive: Alive<'_>) -> Result<Vec<String>, ImportError> {
    let interrupt = db.get_interrupt_handle();
    thread::scope(|scope| {
        let checking = scope.spawn(move || -> rusqlite::Result<Vec<String>> {
            db.prepare("PRAGMA quick_check")?
                .query_map([], |row| row.get(0))?
                .collect()
        });
        let mut stopped = false;
        while !checking.is_finished() {
            stopped = stopped || !alive();
            if stopped {
                interrupt.interrupt();
            }
            thread::sleep(Duration::from_millis(2));
        }
        let found = checking.join().expect("核对的线程出了未处理的错误");
        check(!stopped)?;
        Ok(found?)
    })
}

/// 旧库里的一行。
#[derive(Debug, Default)]
pub struct Row {
    columns: BTreeMap<String, Value>,
    /// 有一格读不出来，如文字不是合法的编码。
    pub broken: bool,
}

impl Row {
    pub fn get(&self, column: &str) -> Option<&str> {
        match self.columns.get(column) {
            Some(Value::Text(text)) => Some(text),
            _ => None,
        }
    }

    /// 这一行的指纹，对账时认“这一条旧记录带过去了”。表有主键，没有两行一样。
    pub fn key(&self) -> String {
        hex(&Digest::default()
            .text(&format!("{:?}", self.columns))
            .done()[..16])
    }

    /// 没有就是空串。只给缺了也不要紧的列用。
    pub fn text(&self, column: &str) -> &str {
        self.get(column).unwrap_or_default()
    }

    pub fn int(&self, column: &str) -> Option<i64> {
        match self.columns.get(column) {
            Some(Value::Integer(number)) => Some(*number),
            _ => None,
        }
    }

    /// 这一列里的 JSON。读不出来是空的。
    pub fn json(&self, column: &str) -> Option<serde_json::Value> {
        serde_json::from_str(self.get(column)?).ok()
    }

    /// 整行，作为“其余信息”原样带走时用。本机路径的列不带。
    pub fn without(&self, columns: &[&str]) -> serde_json::Map<String, serde_json::Value> {
        self.columns
            .iter()
            .filter(|(name, _)| !columns.contains(&name.as_str()))
            .filter_map(|(name, value)| {
                let value = match value {
                    Value::Text(text) => text.as_str().into(),
                    Value::Integer(number) => (*number).into(),
                    _ => return None,
                };
                Some((name.clone(), value))
            })
            .collect()
    }
}

/// 文件内容的 SHA-256。
pub(super) fn file_hash(path: &Path, alive: Alive<'_>) -> io::Result<Hash> {
    let mut file = File::open(path)?;
    let (mut digest, mut chunk) = (Sha256::new(), vec![0; 256 * 1024]);
    loop {
        ask(alive)?;
        match file.read(&mut chunk)? {
            0 => return Ok(digest.finalize().into()),
            read => digest.update(&chunk[..read]),
        }
    }
}

pub(super) fn hex(hash: &[u8]) -> String {
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 要抄的全部文件，相对路径按 `/` 分，排好了序；还有没顺着走的链接数。
///
/// `-shm` 是进程间的临时索引，不是数据，不抄。链接后面的目录不翻，只按 `through` 里点名的去取。
fn list(folder: &Path, data: &Path, through: &BTreeSet<String>) -> io::Result<(Vec<String>, u64)> {
    let (mut found, mut links) = (Vec::new(), 0);
    let mut folders = vec![String::new()];
    while let Some(prefix) = folders.pop() {
        for entry in fs::read_dir(folder.join(&prefix))? {
            let entry = entry?;
            let name = entry.file_name();
            let name = name
                .to_str()
                .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidData))?;
            let relative = format!("{prefix}{name}");
            let kind = entry.file_type()?;
            if kind.is_symlink() {
                if !relative
                    .split('/')
                    .next()
                    .is_some_and(|top| KNOWN.contains(&top))
                {
                    links += 1;
                    continue;
                }
                check_link(&entry.path(), folder, data)?;
                let below = format!("{relative}/");
                for one in through {
                    if (*one == relative || one.starts_with(&below)) && folder.join(one).is_file() {
                        check_link(&folder.join(one), folder, data)?;
                        found.push(one.clone());
                    }
                }
            } else if kind.is_dir() {
                folders.push(format!("{relative}/"));
            } else if kind.is_file() && !name.ends_with("-shm") {
                found.push(relative);
            }
        }
    }
    found.sort();
    Ok((found, links))
}

/// 抄整个目录。返回这一刻的摘要、改过名的文件（新名到原名）和跳过的链接数。
///
/// 抄完把旧目录再读一遍：和抄的时候不一样，说明有程序正在写，这一份不能用。
fn copy_tree(
    from: &Path,
    data: &Path,
    through: &BTreeSet<String>,
    to: &Path,
    wanted: impl Fn(&str) -> bool,
    alive: Alive<'_>,
) -> Result<(String, BTreeMap<String, String>, u64), ImportError> {
    let list = || {
        list(from, data, through).map(|(mut found, links)| {
            found.retain(|relative| wanted(relative));
            (found, links)
        })
    };
    let (files, links) = list().map_err(ImportError::files)?;
    let (mut renamed, mut taken) = (BTreeMap::new(), BTreeSet::new());
    let mut hashes = Vec::with_capacity(files.len());
    let mut digest = Digest::default();
    for relative in &files {
        let kept = portable_path(relative, &mut taken);
        if kept != *relative {
            renamed.insert(kept.clone(), relative.clone());
        }
        let target = to.join(&kept);
        let parent = target.parent().expect("在抄的目录里");
        fs::create_dir_all(parent).map_err(ImportError::files)?;
        let hash = copy_file(&from.join(relative), &target, alive).map_err(ImportError::files)?;
        digest = digest.text(relative).hash(&hash);
        hashes.push(hash);
    }
    if list().map_err(ImportError::files)?.0 != files {
        return Err(ImportError::in_use());
    }
    for (relative, hash) in files.iter().zip(hashes) {
        if file_hash(&from.join(relative), alive).map_err(ImportError::files)? != hash {
            return Err(ImportError::in_use());
        }
    }
    Ok((hex(&digest.done())[..16].to_owned(), renamed, links))
}

/// 抄一个文件并落盘，返回内容摘要。抄好的那份再读一遍核对。
fn copy_file(from: &Path, to: &Path, alive: Alive<'_>) -> io::Result<Hash> {
    let mut source = File::open(from)?;
    let mut out = File::create(to)?;
    let (mut digest, mut chunk) = (Sha256::new(), vec![0; 256 * 1024]);
    loop {
        ask(alive)?;
        let read = source.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        digest.update(&chunk[..read]);
        out.write_all(&chunk[..read])?;
    }
    out.sync_all()?;
    drop(out);
    let hash: Hash = digest.finalize().into();
    if file_hash(to, alive)? != hash {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(hash)
}

/// 每一截都换成 Windows 和 Mac 上都能用、并且不和别的只差大小写的名字。
fn portable_path(relative: &str, taken: &mut BTreeSet<String>) -> String {
    let mut kept = String::new();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        let mut name = portable_name(part);
        kept.push_str(&name);
        if parts.peek().is_some() {
            kept.push('/');
            continue;
        }
        // 目录名只差大小写时两边的文件会并到一处，文件名再撞上就在这里改掉。
        let start = kept.len() - name.len();
        let mut nth = 1;
        while !taken.insert(kept.to_lowercase()) {
            nth += 1;
            name = format!("{nth}_{}", portable_name(part));
            kept.truncate(start);
            kept.push_str(&name);
        }
    }
    kept
}

fn portable_name(name: &str) -> String {
    let mut kept: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    if kept.ends_with(['.', ' ']) {
        kept.push('_');
    }
    let stem = kept.split('.').next().unwrap_or_default().trim_end();
    let stem = stem.to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix)
            .is_some_and(|rest| rest.len() == 1 && "123456789".contains(rest))
    };
    if ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT") {
        kept.insert(0, '_');
    }
    kept
}

/// 把抄好的一份放到正式的位置。同一个摘要已经有了、内容也没坏，就用原来的。
fn keep(
    data: &Path,
    source: &str,
    snapshot: &str,
    renamed: &BTreeMap<String, String>,
    copy: &Path,
    alive: Alive<'_>,
) -> Result<PathBuf, ImportError> {
    let parent = data.join("legacy").join(source);
    fs::create_dir_all(&parent).map_err(ImportError::files)?;
    if !renamed.is_empty() {
        let names = serde_json::to_vec(renamed).expect("名字都能写成 JSON");
        fs::write(parent.join(format!("{snapshot}.names.json")), names)
            .map_err(ImportError::files)?;
    }
    let kept = parent.join(snapshot);
    if kept.exists() {
        if same_tree(&kept, copy, alive).map_err(ImportError::files)? {
            return Ok(kept);
        }
        // 原来那份缺了或坏了，挪开留着，放上这一份好的。
        let aside = (1..)
            .map(|nth| parent.join(format!("{snapshot}.damaged-{nth}")))
            .find(|path| !path.exists())
            .expect("总有没用过的号");
        patiently(alive, || fs::rename(&kept, &aside)).map_err(ImportError::files)?;
    }
    patiently(alive, || fs::rename(copy, &kept)).map_err(ImportError::files)?;
    Ok(kept)
}

fn same_tree(kept: &Path, fresh: &Path, alive: Alive<'_>) -> io::Result<bool> {
    // 副本里没有链接。
    let files = |folder: &Path| list(folder, folder, &BTreeSet::new()).map(|found| found.0);
    let wanted = files(fresh)?;
    if files(kept)? != wanted {
        return Ok(false);
    }
    for relative in wanted {
        if file_hash(&kept.join(&relative), alive)? != file_hash(&fresh.join(&relative), alive)? {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::{portable_name, portable_path};

    #[test]
    fn names_work_on_both_systems() {
        for (old, new) in [
            ("a:b?.docx", "a_b_.docx"),
            ("尾点.", "尾点._"),
            ("con.txt", "_con.txt"),
            ("LPT1", "_LPT1"),
            ("common.txt", "common.txt"),
        ] {
            assert_eq!(portable_name(old), new);
        }
        let mut taken = BTreeSet::new();
        assert_eq!(portable_path("o/A.txt", &mut taken), "o/A.txt");
        assert_eq!(portable_path("o/a.txt", &mut taken), "o/2_a.txt");
    }
}
