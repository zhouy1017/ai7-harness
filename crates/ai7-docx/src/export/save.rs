//! 写盘：写进同一个目录的临时文件、读回来核对、换名。哪一步出错都不留半份，原有的文件不动。

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write as _},
    path::{Path, PathBuf},
};

use ai7_protocol::ids::ExportId;

use super::{ExportFailed, Failed};

/// 一次写多少。两次之间问一下取消。
const CHUNK: usize = 1 << 20;

/// 把做好的文件放到 `to`。
///
/// `export` 是这次导出的号，临时文件照它起名：文件被占用、编辑再试一次时用同一个号，
/// 上回剩下的会被盖掉。`overwrite` 只在编辑在对话框里确认过时为真。
pub fn save(
    bytes: &[u8],
    to: &Path,
    export: ExportId,
    overwrite: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), Failed> {
    save_with(bytes, to, export, overwrite, cancelled, |file, chunk| {
        file.write_all(chunk)
    })
}

fn temporary(to: &Path, export: ExportId) -> PathBuf {
    to.with_file_name(format!(".ai7-{export}.tmp"))
}

fn save_with(
    bytes: &[u8],
    to: &Path,
    export: ExportId,
    overwrite: bool,
    cancelled: &dyn Fn() -> bool,
    mut write: impl FnMut(&mut File, &[u8]) -> io::Result<()>,
) -> Result<(), Failed> {
    if !overwrite && to.symlink_metadata().is_ok() {
        return Err(Failed::refused(
            ExportFailed::CannotWrite,
            "那里已经有一个同名文件",
        ));
    }
    let temporary = temporary(to, export);
    let done = (|| {
        let failed = |error: io::Error| explain(&error, to, bytes.len());
        let mut file = File::create(&temporary).map_err(failed)?;
        for chunk in bytes.chunks(CHUNK) {
            if cancelled() {
                return Err(Failed::Cancelled);
            }
            write(&mut file, chunk).map_err(failed)?;
        }
        file.sync_all().map_err(failed)?;
        drop(file);
        if fs::read(&temporary).map_err(failed)? != bytes {
            return Err(Failed::broken("写到盘上的和做好的不一样"));
        }
        if cancelled() {
            return Err(Failed::Cancelled);
        }
        if overwrite {
            return fs::rename(&temporary, to).map_err(failed);
        }
        // 硬链接在目标已经有了时会失败，不会盖掉别人刚放进去的文件。
        match fs::hard_link(&temporary, to) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(failed(error)),
            // 有的盘不支持硬链接。
            Err(_) if to.symlink_metadata().is_err() => fs::rename(&temporary, to).map_err(failed),
            Err(error) => Err(failed(error)),
        }
    })();
    // 成了的话临时文件已经换了名，或者只是多出来的一个链接。
    let _ = fs::remove_file(&temporary);
    done
}

fn explain(error: &io::Error, to: &Path, size: usize) -> Failed {
    use io::ErrorKind as Kind;
    let why = match error.kind() {
        Kind::StorageFull | Kind::QuotaExceeded => ExportFailed::DiskFull {
            // 剩多少这里查不到，服务要显示的话自己查。
            free_mb: 0,
            needed_mb: u32::try_from(size.div_ceil(1 << 20)).unwrap_or(u32::MAX),
        },
        Kind::InvalidFilename => ExportFailed::PathTooLong,
        Kind::ResourceBusy => ExportFailed::FileInUse,
        // Windows：别的软件开着这个文件。
        _ if cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33)) => {
            ExportFailed::FileInUse
        }
        _ if cfg!(windows) && error.raw_os_error() == Some(206) => ExportFailed::PathTooLong,
        // 换名盖一个开着的文件，Windows 报的是“拒绝访问”。只读的另说。
        Kind::PermissionDenied if cfg!(windows) && writable_file(to) => ExportFailed::FileInUse,
        _ => ExportFailed::CannotWrite,
    };
    Failed::refused(why, format!("写文件出错：{}", error.kind()))
}

/// 目标是一个没有设成只读的现成文件。
fn writable_file(to: &Path) -> bool {
    let plain = to
        .metadata()
        .is_ok_and(|one| one.is_file() && !one.permissions().readonly());
    let opened = OpenOptions::new().write(true).open(to);
    plain && !matches!(opened, Err(error) if error.raw_os_error() == Some(5))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = ai7_tests::new_data_dir().join(name);
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn files(folder: &Path) -> Vec<String> {
        let entries = fs::read_dir(folder).unwrap();
        entries
            .map(|one| one.unwrap().file_name().into_string().unwrap())
            .collect()
    }

    fn why(result: Result<(), Failed>) -> ExportFailed {
        match result {
            Err(Failed::Refused { why, .. }) => why,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_full_disk_leaves_nothing_and_touches_nothing() {
        let folder = folder("full");
        let to = folder.join("稿.docx");
        fs::write(&to, b"old").unwrap();
        let mut written = 0;
        let result = save_with(
            &vec![7; CHUNK * 3],
            &to,
            ExportId::random(),
            true,
            &|| false,
            |file, chunk| {
                written += 1;
                match written {
                    2 => Err(io::ErrorKind::StorageFull.into()),
                    _ => file.write_all(chunk),
                }
            },
        );
        assert!(matches!(
            why(result),
            ExportFailed::DiskFull { needed_mb: 3, .. }
        ));
        assert_eq!(fs::read(&to).unwrap(), b"old");
        assert_eq!(files(&folder), ["稿.docx"]);
    }

    #[test]
    fn cancelled_half_way_leaves_nothing() {
        let folder = folder("cancel");
        let to = folder.join("稿.docx");
        let asked = std::cell::Cell::new(0);
        let cancelled = || {
            asked.set(asked.get() + 1);
            asked.get() > 2
        };
        let result = save(
            &vec![7; CHUNK * 4],
            &to,
            ExportId::random(),
            false,
            &cancelled,
        );
        assert_eq!(result, Err(Failed::Cancelled));
        assert!(files(&folder).is_empty());
    }

    #[test]
    fn an_existing_file_stays_unless_the_editor_agreed() {
        let folder = folder("exists");
        let to = folder.join("稿.docx");
        let export = ExportId::random();
        save(b"one", &to, export, false, &|| false).unwrap();
        assert_eq!(files(&folder), ["稿.docx"]);
        let again = save(b"two", &to, export, false, &|| false);
        assert_eq!(why(again), ExportFailed::CannotWrite);
        assert_eq!(fs::read(&to).unwrap(), b"one");
        // 上回剩下的临时文件不妨碍同一个号再来一次。
        fs::write(temporary(&to, export), b"half").unwrap();
        save(b"two", &to, export, true, &|| false).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"two");
        assert_eq!(files(&folder), ["稿.docx"]);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_held_open_is_reported_as_in_use() {
        use std::os::windows::fs::OpenOptionsExt as _;

        let folder = folder("held");
        let to = folder.join("稿.docx");
        fs::write(&to, b"old").unwrap();
        // 和 Word 一样：只让别人读。
        let held = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&to)
            .unwrap();
        let export = ExportId::random();
        let result = save(b"new", &to, export, true, &|| false);
        assert_eq!(why(result), ExportFailed::FileInUse);
        assert_eq!(files(&folder), ["稿.docx"]);
        drop(held);
        save(b"new", &to, export, true, &|| false).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"new");
    }
}
