//! 库外文件：写稳、换名、查余量。错误里只有系统的错误号，没有路径。

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
};

use ai7_protocol::error::{ErrorKind, ServiceError, StorageFailed};
use sha2::{Digest, Sha256};

use crate::digest::Hash;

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

/// 换成正式的名字，原来有就替换掉。两个名字要在同一个目录里。
pub(crate) fn put_in_place(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)?;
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
    match fs::remove_file(path) {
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
