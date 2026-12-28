//! 备份包的生成和核对。整库恢复和合并不在这里。
//!
//! 一个包是一个 ZIP 文件，名字一律用 `/`：
//!
//! | 名字 | 整库包 | 单书包 |
//! | --- | --- | --- |
//! | `manifest.json` | 有 | 有 |
//! | `library.sqlite` | 整个本社库，去掉只留本机的东西 | 新建的库，只逐行放进这本书的书目条目 |
//! | `books/<书号>.sqlite` | 每本书，和本社那一本（见 [`house`](crate::house)） | 这一本 |
//! | `originals/<SHA-256>` | 各书用着的 Word 原件 | 这本书的 |
//! | `legacy/…` | 数据目录 `legacy/` 里的旧库原件 | 不带 |
//!
//! ZIP 的注释是 [`SEAL`] 加上注释以前全部字节的 SHA-256，所以改动任何一个字节都查得出来。
//! 它和清单里的逐项摘要都只能发现损坏和无心的改动，拦不住有意篡改。
//!
//! 哪张表进哪种包，见 [`LIBRARY_TABLES`] 和 [`BOOK_TABLES`]。
//!
//! 取同一时点的办法：占住本社库的写锁，把本社库和每本书的读事务都开好，马上放开。
//! 书库不锁：本社库停着的时候，跨库的事只会“对方做了、来源还没标记”，重新送一遍就对上。
//!
//! 有书库或 Word 原件坏了，默认不写包，把坏的一次全列出来。编辑明确同意后备份其余的，
//! 缺什么、为什么写在清单的 `missing` 里。缺了书库的书，本社库里的登记和它的好原件照样带着：
//! 恢复后书目里仍有这本书，打开时报“它自己的文件不在”，不会悄悄少一本。
//! 单书包里这本书自己的库坏了，直接失败。本社库坏了也直接失败。
//!
//! 清单的 `books` 是给编辑数本数的，本社那一本不列在里面。包里的本社库登记着它，就必须带着它的文件，或者在
//! `missing` 里写明缺了。

mod package;
mod staging;

use std::{
    fs, io,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::PoisonError,
};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, NotFound, ServiceError},
    ids::BookId,
};
use serde::{Deserialize, Serialize};

pub use package::{read_manifest, unpack, verify};
pub use staging::{BOOK_TABLES, InPackage, LIBRARY_TABLES};

use crate::{files, queue::DataDir, shelf::Shelf};

/// 这个程序写得出、读得懂的最新包格式。
pub const FORMAT_VERSION: u32 = 1;
/// ZIP 注释开头的记号。
pub const SEAL: &str = "ai7-sha256:";
/// 清单在包里的名字。
pub const MANIFEST: &str = "manifest.json";
/// 数据目录里放旧库原件的子目录。整库包把它整个带上。
pub const LEGACY_DIR: &str = "legacy";
/// 数据目录里备份时放临时副本的子目录。被杀留下的，下次启动或者下次备份时清掉。
pub(crate) const STAGING_DIR: &str = "staging";

/// 备份哪些。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Scope {
    Library,
    Book { book: BookId },
}

/// 包里没有带的。清单里写明，恢复时照着告诉编辑。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Omitted {
    /// 只留这台电脑的设置。
    LocalSettings,
    /// 服务运行记录。
    ServiceRuns,
    /// 旧库原件，里面可能有别的书。
    LegacyOriginals,
    /// 几本书共用的东西：本社和书系的规则、字表、设置。
    SharedLibrary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    /// 固定是 `ai7-backup`。
    pub package: String,
    pub version: u32,
    /// 写包的程序版本。
    pub app: String,
    pub scope: Scope,
    /// Unix 秒。
    pub created_at: i64,
    /// 写包的程序认得的最新库格式号。包里的库不会比它新。
    pub schema: Schema,
    /// 包里有书库的书。本社那一本不列。
    pub books: Vec<Included>,
    /// 因为坏了没带上的。恢复时要照着告诉编辑。
    pub missing: Vec<Damage>,
    pub entries: Vec<Entry>,
    pub omitted: Vec<Omitted>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Schema {
    pub library: u32,
    pub book: u32,
}

/// 包里的一本书。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Included {
    pub id: BookId,
    pub title: String,
    /// `ready`，或者 `removed`（删掉了、还能恢复）。
    pub state: String,
}

/// 包里的一个文件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub path: String,
    pub size: u64,
    /// 十六进制。
    pub sha256: String,
}

/// 一样坏了的东西。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "what", rename_all = "snake_case")]
pub enum Damage {
    /// 一本书的书库。
    Book {
        #[serde(flatten)]
        book: Titled,
        why: Why,
    },
    /// 一份 Word 原件，和用着它的书。
    Original {
        sha256: String,
        books: Vec<Titled>,
        why: Why,
    },
}

/// 书号和书名。书名只给编辑看，不进日志和错误细节。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Titled {
    pub id: BookId,
    pub title: String,
}

/// 为什么带不上。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// 文件不在。
    Missing,
    /// 读不出来，或者根本不是这本书的库。
    Unreadable,
    /// 原件内容和它的摘要对不上。
    DigestMismatch,
    /// 书库的完整性检查不过。
    Corrupt,
}

/// 发现坏的怎么办。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IfDamaged {
    /// 不写包，把坏的列出来。
    Stop,
    /// 编辑明确同意了：备份其余的，清单里写明缺了什么。
    BackUpTheRest,
}

/// 备份的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// 写好了。`missing` 不空说明是缺着东西写的。
    Written(Manifest),
    /// 有坏的，什么也没写。
    Damaged(Vec<Damage>),
}

/// 做到哪一步。回 `Break` 就取消，什么也不留下；[`Noted`](Step::Noted) 以后取消不了。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// 快照都拿到了，本社库已经放开。
    Snapshot,
    /// 抄好了几个库。大库抄的途中会重复报同一个数。
    Copied { done: u32, total: u32 },
    /// 装进包里几个文件。大文件装的途中会重复报同一个数。
    Packed { done: u32, total: u32 },
    /// 读回核对了几个文件。
    Checked { done: u32, total: u32 },
    /// 原库里记下了“这一份抄出去了”，还没有换成正式的名字。
    Noted,
}

/// 进度和取消。
pub type On<'a> = dyn FnMut(Step) -> ControlFlow<()> + 'a;

fn report(on: &mut On<'_>, step: Step) -> Result<(), ServiceError> {
    match on(step) {
        ControlFlow::Continue(()) => Ok(()),
        ControlFlow::Break(()) => Err(ErrorKind::Cancelled(Cancelled::NothingWritten).into()),
    }
}

/// 写一个备份包到 `to`，已经有的换掉。没做成时 `to` 原样不动。编辑可以照常进行。
///
/// 先写 `to` 后面加 `.part` 的临时文件，读回核对过、原库记好了才换名。
pub fn write(
    shelf: &Shelf,
    scope: Scope,
    to: &Path,
    if_damaged: IfDamaged,
    on: &mut On<'_>,
) -> Result<Outcome, ServiceError> {
    refuse_data_files(&data_folder(shelf.dir()), folder_of(to))?;
    write_anywhere(shelf, scope, to, if_damaged, on)
}

/// 同上，不管 `to` 在哪里。恢复和合并自己定的地方在数据目录里，不是编辑选的。
pub(crate) fn write_anywhere(
    shelf: &Shelf,
    scope: Scope,
    to: &Path,
    if_damaged: IfDamaged,
    on: &mut On<'_>,
) -> Result<Outcome, ServiceError> {
    // 临时目录和 `.part` 同时只许一份用。
    let _one = shelf
        .dir()
        .backing_up
        .lock()
        .unwrap_or_else(PoisonError::into_inner);

    shelf.library().opened()?;
    let data = data_folder(shelf.dir());
    let staging = data.join(STAGING_DIR);
    let longest = format!("books/{}.sqlite-journal", BookId::random());
    files::check_length(&staging.join(longest))?;
    let staging = Scratch::folder(staging)?;
    let part = Scratch::file(part_of(to)?)?;
    let staged = staging::take(shelf, &data, scope, &staging.path, folder_of(to), on)?;
    if if_damaged == IfDamaged::Stop && !staged.missing.is_empty() {
        return Ok(Outcome::Damaged(staged.missing));
    }
    let manifest = package::pack(&staged, &part.path, on)?;
    staged.note_in_sources(shelf)?;
    // 这一步以后只剩换名，取消不再理会。
    let _ = on(Step::Noted);
    files::put_in_place(&part.path, to).map_err(files::place_failed)?;
    Ok(Outcome::Written(manifest))
}

pub(crate) fn data_folder(dir: &DataDir) -> PathBuf {
    let library = dir.library();
    library.parent().expect("本社库在数据目录里").to_owned()
}

/// `to` 在哪个文件夹里。
fn folder_of(to: &Path) -> &Path {
    match to.parent() {
        Some(folder) if !folder.as_os_str().is_empty() => folder,
        _ => Path::new("."),
    }
}

/// 不许把包写到数据目录里别处，免得盖掉正在用的库。`backups/` 可以。
fn refuse_data_files(data: &Path, folder: &Path) -> Result<(), ServiceError> {
    let data = fs::canonicalize(data).map_err(files::package_failed)?;
    let folder = fs::canonicalize(folder).map_err(files::place_failed)?;
    if folder.starts_with(&data) && !folder.starts_with(data.join("backups")) {
        return Err(files::package_failed(io::ErrorKind::InvalidInput.into()));
    }
    Ok(())
}

fn part_of(to: &Path) -> Result<PathBuf, ServiceError> {
    let mut name = to
        .file_name()
        .ok_or_else(|| files::package_failed(io::ErrorKind::InvalidInput.into()))?
        .to_owned();
    name.push(".part");
    Ok(to.with_file_name(name))
}

/// 用完就删的文件或目录。进程被杀留下的，下次开始时删。
struct Scratch {
    path: PathBuf,
}

impl Scratch {
    /// 在编辑选的地方。
    fn file(path: PathBuf) -> Result<Self, ServiceError> {
        files::remove(&path).map_err(files::place_failed)?;
        Ok(Self { path })
    }

    /// 在数据目录里。
    fn folder(path: PathBuf) -> Result<Self, ServiceError> {
        match fs::remove_dir_all(&path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => fs::create_dir(&path),
        }
        .map_err(files::package_failed)?;
        Ok(Self { path })
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // 删不掉不影响结果，下次再删。
        let _ = fs::remove_file(&self.path);
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn no_such_book() -> ServiceError {
    ErrorKind::NotFound(NotFound::Book).into()
}
