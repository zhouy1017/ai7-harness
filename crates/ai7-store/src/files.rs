//! 库外文件：写稳、换名、查余量。错误里只有系统的错误号，没有路径。

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
    thread,
    time::Duration,
};

use ai7_protocol::error::{ErrorKind, PackageRefused, ServiceError, StorageFailed};
use sha2::{Digest, Sha256};

use crate::digest::Hash;

/// 别的程序（杀毒、索引、同步）正好占着，多半一会儿就放开：隔这么久再试一次，最多再试这么多次，约一秒半。
const PAUSE: Duration = Duration::from_millis(50);
const TRIES: u32 = 30;

/// 做 `how`，被占着就等一会儿再做，一直占着就照最后一次的错误报。`how` 要小，只包住会碰上占用的那一下。
pub(crate) fn patiently<T, E>(
    held: impl Fn(&E) -> bool,
    how: impl Fn() -> Result<T, E>,
) -> Result<T, E> {
    for _ in 0..TRIES {
        match how() {
            Err(error) if held(&error) => thread::sleep(PAUSE),
            done => return done,
        }
    }
    how()
}

/// Windows 上别的程序开着文件时，改名、删除报的几个错误：5 拒绝访问，32 正被使用，33 有一段加了锁。
/// 别的系统上开着也能改名、删除，没有这回事。
pub(crate) fn held(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

/// 没有写成。
pub(crate) fn failed(error: io::Error) -> ServiceError {
    ServiceError {
        detail: Some(match error.raw_os_error() {
            Some(code) => format!("os {code}"),
            None => format!("io {:?}", error.kind()),
        }),
        ..ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
    }
}

/// 备份、恢复、合并里，数据目录里的文件没有写成：名字太长的有自己的说法，不能让编辑以为是盘满了
/// 或者库坏了。别的和 [`failed`] 一样。
pub(crate) fn package_failed(error: io::Error) -> ServiceError {
    unless_too_long(error, PackageRefused::DataFolderTooDeep)
}

/// 同上，写不成的是编辑选来放备份的地方：换个地方就成。
pub(crate) fn place_failed(error: io::Error) -> ServiceError {
    unless_too_long(error, PackageRefused::PathTooLong)
}

fn unless_too_long(error: io::Error, why: PackageRefused) -> ServiceError {
    // 系统说的才算。程序自己借这个错误说“名字两种系统不能通用”，那是另一回事。
    let too_long = error.raw_os_error().is_some() && error.kind() == io::ErrorKind::InvalidFilename;
    let failed = failed(error);
    if !too_long {
        return failed;
    }
    ServiceError {
        detail: failed.detail,
        ..ErrorKind::PackageRefused(why).into()
    }
}

/// 库的路径再长，数据库就打不开了：后面还要放得下 `-journal` 这八个字。
///
/// Windows 的路径最长 259（`MAX_PATH` 是 260，末尾的零占一个）。Mac 由 SQLite 定，它最多收 512
/// （`MAX_PATHNAME`），比系统的 1024 小。
const PATH_LIMIT: usize = if cfg!(windows) { 250 } else { 504 };

/// 路径多长，照系统和 SQLite 数的那样数：Windows 按 UTF-16，一个汉字算一个；Mac 按字节，算三个。
fn length(path: &Path) -> usize {
    #[cfg(windows)]
    return std::os::windows::ffi::OsStrExt::encode_wide(path.as_os_str()).count();
    #[cfg(not(windows))]
    return path.as_os_str().len();
}

/// 备份、恢复、合并动手以前先看：数据目录里要用到的最长的那个路径放得下没有。
pub(crate) fn check_length(longest: &Path) -> Result<(), ServiceError> {
    if length(longest) > PATH_LIMIT {
        return Err(ErrorKind::PackageRefused(PackageRefused::DataFolderTooDeep).into());
    }
    Ok(())
}

/// 抄一份并写稳，再从抄好的那份重新读一遍核对。返回摘要；核不上就报错。
pub(crate) fn copy_checked(from: &Path, to: &Path) -> io::Result<Hash> {
    let (mut from, mut out) = (File::open(from)?, File::create(to)?);
    let (mut digest, mut chunk) = (Sha256::new(), vec![0; 256 * 1024]);
    loop {
        let read = from.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        digest.update(&chunk[..read]);
        out.write_all(&chunk[..read])?;
    }
    out.sync_all()?;
    drop(out);
    let expected: Hash = digest.finalize().into();
    if hash(to)? != expected {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(expected)
}

pub(crate) fn hash(path: &Path) -> io::Result<Hash> {
    let (mut file, mut digest) = (File::open(path)?, Sha256::new());
    let mut chunk = vec![0; 256 * 1024];
    loop {
        match file.read(&mut chunk)? {
            0 => return Ok(digest.finalize().into()),
            read => digest.update(&chunk[..read]),
        }
    }
}

/// 把已经写完的文件落到盘上。
pub(crate) fn sync(path: &Path) -> io::Result<()> {
    // Windows 上要有写权限才能落盘。
    OpenOptions::new().write(true).open(path)?.sync_all()
}

/// 换成正式的名字，原来有就替换掉。只把新名字所在的目录写稳。
pub(crate) fn put_in_place(from: &Path, to: &Path) -> io::Result<()> {
    patiently(held, || fs::rename(from, to))?;
    sync_dir(to.parent().expect("正式的名字一定在某个目录里"))
}

/// 目录里的名字也要落盘，不然断电后文件可能又叫回原来的名字。
/// Windows 上没有这个操作，由文件系统自己的日志管。
pub(crate) fn sync_dir(dir: &Path) -> io::Result<()> {
    if cfg!(unix) {
        File::open(dir)?.sync_all()?;
    }
    Ok(())
}

/// 删掉，本来就没有也算删好了。
pub(crate) fn remove(path: &Path) -> io::Result<()> {
    gone(patiently(held, || fs::remove_file(path)))
}

/// 连同里面的一起删掉，本来就没有也算删好了。
pub(crate) fn remove_folder(path: &Path) -> io::Result<()> {
    gone(patiently(held, || fs::remove_dir_all(path)))
}

fn gone(removed: io::Result<()>) -> io::Result<()> {
    match removed {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

/// 所在的盘还能写多少字节。`path` 要存在。
#[cfg(unix)]
pub(crate) fn free_space(path: &Path) -> io::Result<u64> {
    let disk = rustix::fs::statvfs(path)?;
    Ok(disk.f_bavail.saturating_mul(disk.f_frsize))
}

/// 所在的盘还能写多少字节。`path` 要存在，而且是目录。
#[cfg(windows)]
pub(crate) fn free_space(path: &Path) -> io::Result<u64> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: 路径以零结尾，`free` 在调用期间一直有效，另外两个结果不要。
    match unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut free, null_mut(), null_mut()) } {
        0 => Err(io::Error::last_os_error()),
        _ => Ok(free),
    }
}

/// 这个文件夹所在的盘还剩多少 MB，给导出这类写到数据目录以外的用。查不出来是空的，不是 0。
pub fn free_mb(folder: &Path) -> Option<u32> {
    free_space(folder).ok().map(megabytes)
}

/// 不够 `needed` 字节就报“磁盘快满了”。查不出来就当作够用，真写满了系统会报。
pub(crate) fn check_room(folder: &Path, needed: u64) -> Result<(), ServiceError> {
    match free_space(folder) {
        Ok(free) if free < needed => Err(ErrorKind::StorageFailed(StorageFailed::DiskLow {
            free_mb: megabytes(free),
            needed_mb: megabytes(needed),
        })
        .into()),
        _ => Ok(()),
    }
}

pub(crate) fn megabytes(bytes: u64) -> u32 {
    u32::try_from(bytes / (1024 * 1024)).unwrap_or(u32::MAX)
}
