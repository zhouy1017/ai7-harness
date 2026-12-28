//! 写盘：写进同一个目录的临时文件、读回来核对、换名。哪一步出错都不留半份，原有的文件不动。

use std::{
    cell::Cell,
    fs::{self, File, OpenOptions},
    io::{self, Write as _},
    path::{Path, PathBuf},
    thread,
    time::Duration,
};

use ai7_protocol::ids::ExportId;

use super::{ExportFailed, Failed};

/// 一次写多少。两次之间问一下取消。
const CHUNK: usize = 1 << 20;

/// 换名碰上文件被占着，隔多久再试、一次导出里最多再试几回。
const PAUSE: Duration = Duration::from_millis(50);
const TRIES: u32 = 30;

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
    let write = |file: &mut File, chunk: &[u8]| file.write_all(chunk);
    let link = |from: &Path, to: &Path| fs::hard_link(from, to);
    save_with(bytes, to, export, overwrite, cancelled, write, link)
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
    link: impl Fn(&Path, &Path) -> io::Result<()>,
) -> Result<(), Failed> {
    if !overwrite && to.symlink_metadata().is_ok() {
        return Err(Failed::refused(
            ExportFailed::CannotWrite,
            "那里已经有一个同名文件",
        ));
    }
    let temporary = temporary(to, export);
    let tries = Cell::new(TRIES);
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
        if cancelled() {
            return Err(Failed::Cancelled);
        }
        let back = patiently(&tries, cancelled, &|| fs::read(&temporary))?;
        if back.map_err(failed)? != bytes {
            return Err(Failed::broken("写到盘上的和做好的不一样"));
        }
        if cancelled() {
            return Err(Failed::Cancelled);
        }
        let put = |how: &dyn Fn() -> io::Result<()>| {
            patiently(&tries, cancelled, how)?.map_err(|error| explain(&error, to, bytes.len()))
        };
        if overwrite {
            return put(&|| fs::rename(&temporary, to));
        }
        // 硬链接在目标已经有了时会失败，不会盖掉别人刚放进去的文件。
        match link(&temporary, to) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                return Err(failed(error));
            }
            Err(_) => {}
        }
        // 有的盘不支持硬链接。先用一个空文件占住名字：同时来的几个，系统只让一个占到。
        // 占到了再换名盖掉它；空文件里已经有了东西的，是别人放的，不盖。
        File::create_new(to).map_err(failed)?;
        let own = || to.symlink_metadata().is_ok_and(|one| one.len() == 0);
        let done = put(&|| match own() {
            true => fs::rename(&temporary, to),
            false => Err(io::ErrorKind::AlreadyExists.into()),
        });
        if done.is_err() && own() {
            let _ = patiently(&tries, &|| false, &|| fs::remove_file(to));
        }
        done
    })();
    // 成了的话临时文件已经换了名，或者只是多出来的一个链接。它也可能还被占着。
    let _ = patiently(&tries, &|| false, &|| fs::remove_file(&temporary));
    done
}

/// 刚写好的文件，杀毒软件可能要占住看一眼，过一会儿就放开：隔几十毫秒再试，等不到就照实报。
/// 等着的时候取消了，就不做了。
fn patiently<T>(
    tries: &Cell<u32>,
    cancelled: &dyn Fn() -> bool,
    how: &dyn Fn() -> io::Result<T>,
) -> Result<io::Result<T>, Failed> {
    loop {
        let done = how();
        // 拒绝访问、别人开着、别人锁着一段。
        let held = |error: &io::Error| matches!(error.raw_os_error(), Some(5 | 32 | 33));
        let busy = cfg!(windows) && done.as_ref().is_err_and(held);
        if !busy || tries.get() == 0 {
            return Ok(done);
        }
        tries.set(tries.get() - 1);
        thread::sleep(PAUSE);
        if cancelled() {
            return Err(Failed::Cancelled);
        }
    }
}

fn explain(error: &io::Error, to: &Path, size: usize) -> Failed {
    use io::ErrorKind as Kind;
    let why = match error.kind() {
        Kind::StorageFull | Kind::QuotaExceeded => ExportFailed::DiskFull {
            // 这里不量还剩多少。
            free_mb: None,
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
            |from, to| fs::hard_link(from, to),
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

    /// 不支持硬链接的盘上，同时往一个名字上存：只有一份存得成，另一份说没存成，谁也不盖谁。
    #[test]
    fn two_at_once_never_cover_each_other_without_hard_links() {
        let folder = folder("both");
        let to = folder.join("稿.docx");
        for round in 0..10 {
            let ready = std::sync::Barrier::new(2);
            let one = |words: &'static [u8]| {
                let link = |_: &Path, _: &Path| {
                    // 两边都走到这里了再一起往下。
                    ready.wait();
                    Err(io::ErrorKind::Unsupported.into())
                };
                let write = |file: &mut File, chunk: &[u8]| file.write_all(chunk);
                let export = ExportId::random();
                let done = save_with(words, &to, export, false, &|| false, write, link);
                done.map(|()| words)
            };
            let (one, two) = thread::scope(|scope| {
                let other = scope.spawn(|| one(b"one"));
                (one(b"two"), other.join().unwrap())
            });
            let words = match (one, two) {
                (Ok(words), Err(_)) | (Err(_), Ok(words)) => words,
                both => panic!("第 {round} 回：{both:?}"),
            };
            assert_eq!(fs::read(&to).unwrap(), words);
            assert_eq!(files(&folder), ["稿.docx"]);
            fs::remove_file(&to).unwrap();
        }
    }

    /// 占住名字以后没存成的，占名字的空文件也收走；中间别人放了东西进去的，不动它。
    #[test]
    fn a_name_taken_for_nothing_is_given_back() {
        let folder = folder("placeholder");
        let to = folder.join("稿.docx");
        let export = ExportId::random();
        let temporary = temporary(&to, export);
        let write = |file: &mut File, chunk: &[u8]| file.write_all(chunk);
        let link = |from: &Path, _: &Path| {
            // 换名时临时文件不见了。
            fs::remove_file(from).unwrap();
            Err(io::ErrorKind::Unsupported.into())
        };
        let result = save_with(b"new", &to, export, false, &|| false, write, link);
        assert_eq!(why(result), ExportFailed::CannotWrite);
        assert!(files(&folder).is_empty() && !temporary.exists());
        let link = |_: &Path, to: &Path| {
            fs::write(to, b"theirs").unwrap();
            Err(io::ErrorKind::Unsupported.into())
        };
        let result = save_with(b"new", &to, export, false, &|| false, write, link);
        assert_eq!(why(result), ExportFailed::CannotWrite);
        assert_eq!(fs::read(&to).unwrap(), b"theirs");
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
    /// 杀毒软件占住看一眼就放开：目标和刚写好的临时文件都可能碰上，等一等就好，不用编辑再来一次。
    #[cfg(windows)]
    #[test]
    fn a_file_held_for_a_moment_is_waited_for() {
        use std::os::windows::fs::OpenOptionsExt as _;

        // 别人能读能写，就是不能换名、不能删。
        let hold = |path: &Path| {
            let held = OpenOptions::new()
                .read(true)
                .share_mode(3)
                .open(path)
                .unwrap();
            assert_eq!(
                fs::rename(path, path.with_extension("新"))
                    .unwrap_err()
                    .raw_os_error(),
                Some(32)
            );
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(400));
                drop(held);
            })
        };
        let folder = folder("moment");
        let to = folder.join("稿.docx");
        fs::write(&to, b"old").unwrap();
        let release = hold(&to);
        save(b"new", &to, ExportId::random(), true, &|| false).unwrap();
        release.join().unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"new");
        assert_eq!(files(&folder), ["稿.docx"]);

        for overwrite in [true, false] {
            if !overwrite {
                fs::remove_file(&to).unwrap();
            }
            let export = ExportId::random();
            let mut release = None;
            save_with(
                b"newer",
                &to,
                export,
                overwrite,
                &|| false,
                |file, chunk| {
                    file.write_all(chunk)?;
                    release = Some(hold(&temporary(&to, export)));
                    Ok(())
                },
                |from, to| fs::hard_link(from, to),
            )
            .unwrap();
            release.unwrap().join().unwrap();
            assert_eq!(fs::read(&to).unwrap(), b"newer");
            assert_eq!(files(&folder), ["稿.docx"], "{overwrite}");
        }
    }

    /// 刚写好的临时文件，读回来核对的时候正被杀毒软件独占着：等一等再读。
    #[cfg(windows)]
    #[test]
    fn reading_back_waits_for_a_file_held_for_a_moment() {
        use std::os::windows::fs::OpenOptionsExt as _;

        let folder = folder("back");
        let to = folder.join("稿.docx");
        let export = ExportId::random();
        let release = Cell::new(None);
        // 我们自己写完、关上了，才独占得到。
        let cancelled = || {
            let one = release.take().or_else(|| {
                let mut alone = OpenOptions::new();
                let held = alone.read(true).share_mode(0).open(temporary(&to, export));
                let held = held.ok()?;
                Some(thread::spawn(move || {
                    thread::sleep(Duration::from_millis(400));
                    drop(held);
                }))
            });
            release.set(one);
            false
        };
        save(b"new", &to, export, false, &cancelled).unwrap();
        release.take().expect("没有占到").join().unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"new");
        assert_eq!(files(&folder), ["稿.docx"]);
    }

    /// 等着的时候取消了：原来的文件不动，临时文件也收走。
    #[cfg(windows)]
    #[test]
    fn cancelled_while_waiting_touches_nothing() {
        use std::os::windows::fs::OpenOptionsExt as _;

        let folder = folder("waiting");
        let to = folder.join("稿.docx");
        fs::write(&to, b"old").unwrap();
        let held = OpenOptions::new().read(true).share_mode(1).open(&to);
        let asked = Cell::new(0);
        let cancelled = || {
            asked.set(asked.get() + 1);
            asked.get() > 4
        };
        let result = save(b"new", &to, ExportId::random(), true, &cancelled);
        assert_eq!(result, Err(Failed::Cancelled));
        drop(held.unwrap());
        assert_eq!(fs::read(&to).unwrap(), b"old");
        assert_eq!(files(&folder), ["稿.docx"]);
    }
}
