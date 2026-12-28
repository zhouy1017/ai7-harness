//! ZIP 的写和读：清单、逐项摘要、整包封条。

use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::BookId,
};
use serde::Deserialize;
use sha2::{Digest as _, Sha256};
use zip::{CompressionMethod, ZipArchive, ZipWriter, result::ZipError, write::SimpleFileOptions};

use super::{
    Damage, Entry, FORMAT_VERSION, LEGACY_DIR, MANIFEST, Manifest, On, SEAL, Schema, Scope, Step,
    report, staging::Staged,
};
use crate::{
    files,
    migrate::{BOOK, Format, LIBRARY},
};

const PACKAGE: &str = "ai7-backup";
/// 清单最大多少。一本书一项几百字节，远用不到。
const MANIFEST_LIMIT: u64 = 16 * 1024 * 1024;
/// 封条的长度：记号加 64 个十六进制字符。
const SEAL_LENGTH: usize = SEAL.len() + 64;
const CHUNK: usize = 256 * 1024;

/// 写成 `to`，读回核对过才返回。
pub(super) fn pack(staged: &Staged, to: &Path, on: &mut On<'_>) -> Result<Manifest, ServiceError> {
    let total = staged.files.len() as u32;
    let mut zip = ZipWriter::new(File::create(to).map_err(files::place_failed)?);
    let options = SimpleFileOptions::default().large_file(true);
    let mut entries = Vec::with_capacity(staged.files.len());
    for (done, (name, from)) in (0..).zip(&staged.files) {
        // Word 原件本身已经压缩过。
        let method = if name.starts_with("originals/") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        zip.start_file(name.as_str(), options.compression_method(method))
            .map_err(zip_failed)?;
        let mut from = File::open(from).map_err(files::package_failed)?;
        let (size, sha256) = pour(&mut from, &mut zip, u64::MAX, &mut || {
            report(on, Step::Packed { done, total })
        })?;
        // 原件的名字就是它的摘要，对不上说明原件坏了。
        if name
            .strip_prefix("originals/")
            .is_some_and(|expected| expected != sha256)
        {
            return Err(damaged("original does not match its name"));
        }
        entries.push(Entry {
            path: name.clone(),
            size,
            sha256,
        });
        report(
            on,
            Step::Packed {
                done: done + 1,
                total,
            },
        )?;
    }
    let manifest = Manifest {
        package: PACKAGE.into(),
        version: FORMAT_VERSION,
        app: env!("CARGO_PKG_VERSION").into(),
        scope: staged.scope,
        created_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs() as i64),
        schema: Schema {
            library: LIBRARY.latest(),
            book: BOOK.latest(),
        },
        books: staged.books.clone(),
        missing: staged.missing.clone(),
        entries,
        omitted: staged.omitted.clone(),
    };
    zip.start_file(
        MANIFEST,
        options.compression_method(CompressionMethod::Deflated),
    )
    .map_err(zip_failed)?;
    let text = serde_json::to_vec(&manifest).expect("清单能写成 JSON");
    zip.write_all(&text).map_err(files::place_failed)?;
    zip.set_comment(format!("{SEAL}{}", "0".repeat(64)))
        .map_err(zip_failed)?;
    drop(zip.finish().map_err(zip_failed)?);
    seal(to).map_err(files::place_failed)?;

    let read = verify(to, on)?;
    if read != manifest {
        return Err(damaged("read back differs"));
    }
    Ok(manifest)
}

/// 算出注释以前全部字节的摘要，填进注释，写稳。
fn seal(path: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let sealed = file.metadata()?.len() - SEAL_LENGTH as u64;
    let mut digest = Sha256::new();
    io::copy(&mut (&file).take(sealed), &mut Hashing(&mut digest))?;
    file.seek(SeekFrom::Start(sealed))?;
    write!(file, "{SEAL}{}", hex(&digest.finalize()))?;
    file.sync_all()
}

struct Hashing<'a>(&'a mut Sha256);

impl Write for Hashing<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// 整个文件和封条对得上没有。
fn check_seal(path: &Path) -> Result<(), ServiceError> {
    let read = || -> io::Result<bool> {
        let mut file = File::open(path)?;
        let Some(sealed) = file.metadata()?.len().checked_sub(SEAL_LENGTH as u64) else {
            return Ok(false);
        };
        let mut digest = Sha256::new();
        io::copy(&mut (&file).take(sealed), &mut Hashing(&mut digest))?;
        let mut seal = Vec::with_capacity(SEAL_LENGTH);
        file.read_to_end(&mut seal)?;
        Ok(seal == format!("{SEAL}{}", hex(&digest.finalize())).into_bytes())
    };
    match read() {
        Ok(true) => Ok(()),
        Ok(false) => Err(damaged("seal does not match")),
        Err(error) => Err(unreadable_file(error)),
    }
}

/// 读出清单，核对格式版本、每个名字，和包里实际有的文件一一对应。不核内容，要核用 [`verify`]。
///
/// 更新的格式报“是更新的软件存的”；清单外的文件、绝对路径、`..` 一律拒绝。
pub fn read_manifest(package: &Path) -> Result<Manifest, ServiceError> {
    open(package).map(|(manifest, _)| manifest)
}

fn open(package: &Path) -> Result<(Manifest, ZipArchive<File>), ServiceError> {
    let file = File::open(package).map_err(unreadable_file)?;
    let mut zip = ZipArchive::new(file).map_err(zip_damaged)?;
    let mut text = Vec::new();
    zip.by_name(MANIFEST)
        .map_err(|error| match error {
            ZipError::FileNotFound => unknown_format(),
            other => zip_damaged(other),
        })?
        .take(MANIFEST_LIMIT)
        .read_to_end(&mut text)
        .map_err(unreadable_file)?;

    // 先只看是什么、第几版：更新的格式别处可能全变了。
    #[derive(Deserialize)]
    struct Head {
        package: String,
        version: u32,
    }
    let head: Head = serde_json::from_slice(&text).map_err(|_| unknown_format())?;
    if head.package != PACKAGE {
        return Err(unknown_format());
    }
    newer(head.version, FORMAT_VERSION)?;
    let manifest: Manifest = serde_json::from_slice(&text).map_err(|_| unknown_format())?;
    newer(manifest.schema.library, LIBRARY.latest())?;
    newer(manifest.schema.book, BOOK.latest())?;

    check_names(&manifest)?;
    let listed: BTreeSet<&str> = manifest
        .entries
        .iter()
        .map(|entry| entry.path.as_str())
        .chain([MANIFEST])
        .collect();
    if zip.len() != listed.len()
        || zip
            .file_names()
            .any(|name| !name.is_ok_and(|name| listed.contains(&*name)))
    {
        return Err(damaged("files differ from the manifest"));
    }
    Ok((manifest, zip))
}

/// 清单里只许有这几种名字，每个只许一次，该有的都有。
fn check_names(manifest: &Manifest) -> Result<(), ServiceError> {
    // 有的系统上大小写不同也是同一个文件。
    let mut seen = BTreeSet::new();
    let file = |book: BookId| format!("books/{book}.sqlite");
    let books: BTreeSet<String> = manifest.books.iter().map(|book| file(book.id)).collect();
    // 本社那一本不列在 `books` 里，只有整库包可以带。
    let house = file(BookId::HOUSE);
    if books.contains(&house) {
        return Err(damaged("the house book is listed"));
    }
    let mut found = 0;
    for entry in &manifest.entries {
        let path = entry.path.as_str();
        let allowed = match path.split_once('/') {
            None => path == "library.sqlite",
            Some(("books", _)) => {
                books.contains(path) || (path == house && manifest.scope == Scope::Library)
            }
            Some(("originals", name)) => {
                name.len() == 64
                    && name
                        .bytes()
                        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
                    && name == entry.sha256
            }
            Some((LEGACY_DIR, rest)) => {
                manifest.scope == Scope::Library && rest.split('/').all(portable)
            }
            Some(_) => false,
        };
        if !allowed || !seen.insert(path.to_lowercase()) {
            return Err(damaged("a name that must not be there"));
        }
        found += usize::from(path == "library.sqlite" || books.contains(path));
    }
    // 写明缺了的就真的不在包里。
    let absent = manifest.missing.iter().all(|damage| match damage {
        Damage::Book { book, .. } => {
            manifest.scope == Scope::Library
                && !books.contains(&file(book.id))
                && !seen.contains(&file(book.id))
        }
        Damage::Original { sha256, .. } => !seen.contains(&format!("originals/{sha256}")),
    });
    if !absent {
        return Err(damaged("listed as missing but present"));
    }
    let only = match manifest.scope {
        Scope::Library => true,
        Scope::Book { book } => manifest.books.iter().map(|one| one.id).eq([book]),
    };
    if found != 1 + books.len() || !only {
        return Err(damaged("a database is missing or extra"));
    }
    Ok(())
}

/// 两种系统上都能用的一段文件名。
pub(super) fn portable(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|last: char| last.is_ascii_digit()));
    !name.is_empty()
        && !device
        && !name.ends_with(['.', ' '])
        && !name.contains(|one: char| one.is_control() || r#"/\:*?"<>|"#.contains(one))
}

/// 整个核一遍：封条、清单、每个文件的大小和摘要。
pub fn verify(package: &Path, on: &mut On<'_>) -> Result<Manifest, ServiceError> {
    let (manifest, mut zip) = open(package)?;
    check_seal(package)?;
    let total = manifest.entries.len() as u32;
    for (done, entry) in (0..).zip(&manifest.entries) {
        take_out(&mut zip, entry, &mut io::sink(), &mut || {
            report(on, Step::Checked { done, total })
        })?;
        report(
            on,
            Step::Checked {
                done: done + 1,
                total,
            },
        )?;
    }
    Ok(manifest)
}

/// 核对过再解到 `into`，里面的名字和包里一样（清单不写出来）。
///
/// `into` 必须还不存在；没解成就整个删掉。
pub fn unpack(package: &Path, into: &Path, on: &mut On<'_>) -> Result<Manifest, ServiceError> {
    verify(package, on)?;
    let (manifest, mut zip) = open(package)?;
    let parent = match into.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    };
    let size = manifest
        .entries
        .iter()
        .fold(0, |sum: u64, entry| sum.saturating_add(entry.size));
    files::check_room(parent, size)?;
    fs::create_dir(into).map_err(files::package_failed)?;

    let mut write = || -> Result<(), ServiceError> {
        // 换整套要有这个目录，一本书的库都没带时也一样。
        if manifest.scope == Scope::Library {
            fs::create_dir(into.join("books")).map_err(files::package_failed)?;
        }
        let total = manifest.entries.len() as u32;
        for (done, entry) in (0..).zip(&manifest.entries) {
            let path = entry
                .path
                .split('/')
                .fold(into.to_owned(), |path, part| path.join(part));
            fs::create_dir_all(path.parent().expect("在解包目录里"))
                .map_err(files::package_failed)?;
            let mut file = File::create_new(path).map_err(files::package_failed)?;
            take_out(&mut zip, entry, &mut file, &mut || {
                report(on, Step::Packed { done, total })
            })?;
            file.sync_all().map_err(files::package_failed)?;
            report(
                on,
                Step::Packed {
                    done: done + 1,
                    total,
                },
            )?;
        }
        Ok(())
    };
    let written = write();
    if written.is_err() {
        let _ = fs::remove_dir_all(into);
    }
    written.map(|()| manifest)
}

/// 取出一个文件，最多读清单写的那么多，大小和摘要都要对。
fn take_out(
    zip: &mut ZipArchive<File>,
    entry: &Entry,
    to: &mut dyn Write,
    each: &mut dyn FnMut() -> Result<(), ServiceError>,
) -> Result<(), ServiceError> {
    let mut from = zip.by_name(&entry.path).map_err(zip_damaged)?;
    let (size, sha256) = pour(&mut from, to, entry.size, each)?;
    if size != entry.size || sha256 != entry.sha256 {
        return Err(damaged("a file differs from the manifest"));
    }
    Ok(())
}

/// 边抄边算摘要。超过 `limit` 就停。
fn pour(
    from: &mut dyn Read,
    to: &mut dyn Write,
    limit: u64,
    each: &mut dyn FnMut() -> Result<(), ServiceError>,
) -> Result<(u64, String), ServiceError> {
    let (mut digest, mut size, mut chunk) = (Sha256::new(), 0u64, vec![0; CHUNK]);
    loop {
        let read = from.read(&mut chunk).map_err(unreadable_file)?;
        if read == 0 {
            return Ok((size, hex(&digest.finalize())));
        }
        size += read as u64;
        if size > limit {
            return Err(damaged("a file is longer than listed"));
        }
        digest.update(&chunk[..read]);
        to.write_all(&chunk[..read])
            .map_err(files::package_failed)?;
        each()?;
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 库的标记要对，格式号不能比程序新。
pub(super) fn known_format(
    application_id: i32,
    version: u32,
    format: &Format,
) -> Result<(), ServiceError> {
    if application_id != format.application_id {
        return Err(unknown_format());
    }
    newer(version, format.latest())
}

fn newer(found: u32, supported: u32) -> Result<(), ServiceError> {
    if found > supported {
        return Err(
            ErrorKind::StorageFailed(StorageFailed::NewerFormat { found, supported }).into(),
        );
    }
    Ok(())
}

fn unknown_format() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::UnknownFormat).into()
}

/// 包坏了。细节里不带路径和文字。
fn damaged(what: &str) -> ServiceError {
    ServiceError {
        detail: Some(format!("backup package: {what}")),
        ..ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
    }
}

fn unreadable_file(error: io::Error) -> ServiceError {
    ServiceError {
        detail: files::failed(error).detail,
        ..ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
    }
}

fn zip_damaged(_: ZipError) -> ServiceError {
    damaged("not a readable zip")
}

/// 往编辑选的地方写包时出的错。
fn zip_failed(error: ZipError) -> ServiceError {
    match error {
        ZipError::Io(error) => files::place_failed(error),
        _ => files::place_failed(io::ErrorKind::InvalidData.into()),
    }
}
