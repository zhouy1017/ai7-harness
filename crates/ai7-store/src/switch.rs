//! 把备好的库换上来。整库恢复换全部，单书恢复换一本。
//!
//! 新的先在 `incoming/` 里备好，名字和数据目录里的一样。写下标记是唯一的切换点：
//!
//! 1. 写稳 `incoming/` 里的文件，再写下标记 `switching`，里面是换全部还是换哪一本。
//! 2. 每一件：旧的挪进 `replaced/`，新的挪到原位。
//! 3. 拿掉标记。
//!
//! 标记在，就说明决定换了。换到一半断了，下次占住数据目录时接着做完，做完以前谁也打不开里面的库。
//! `replaced/` 里的旧库这里不删，由恢复流程决定留多久。

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use ai7_protocol::{
    error::{ErrorKind, OutcomeUnknown, ServiceError},
    ids::BookId,
};

use crate::files;

const MARK: &str = "switching";
/// 旧库上次没有正常关掉时，日志还在旁边，要一起挪走，不然会被当成新库的。
const LOGS: [&str; 3] = ["-wal", "-shm", "-journal"];

/// 换全部，还是换一本书。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum What {
    Everything,
    Book(BookId),
}

/// 换到了哪一步。数字是第几件：换全部时第 0 件是本社库，第 1 件是全部书库。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switching {
    /// 标记写稳了。从这里起，断了会接着做完。
    Marked,
    /// 旧的挪走了。
    Out(usize),
    /// 新的到位了。
    In(usize),
    /// 标记拿掉了。
    Done,
}

impl What {
    fn name(self) -> String {
        match self {
            Self::Everything => "everything".into(),
            Self::Book(book) => book.to_string(),
        }
    }

    fn parse(name: &str) -> io::Result<Self> {
        match name {
            "everything" => Ok(Self::Everything),
            book => book
                .parse()
                .map(Self::Book)
                .map_err(|_| io::ErrorKind::InvalidData.into()),
        }
    }

    fn parts(self) -> Vec<PathBuf> {
        match self {
            Self::Everything => vec!["library.sqlite".into(), "books".into()],
            Self::Book(book) => vec![Path::new("books").join(format!("{book}.sqlite"))],
        }
    }
}

pub(crate) fn incoming(dir: &Path) -> PathBuf {
    dir.join("incoming")
}

pub(crate) fn replaced(dir: &Path) -> PathBuf {
    dir.join("replaced")
}

/// 上次换到一半的，接着换完。没有就什么也不做。
pub(crate) fn resume(dir: &Path) -> io::Result<()> {
    let name = match fs::read_to_string(dir.join(MARK)) {
        Ok(name) => name,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    forward(dir, &What::parse(&name)?.parts(), &mut |_| {})?;
    unmark(dir)
}

/// 换上来。要换的库必须已经关掉，也没有人在读。报“没有写成”就是原样没动。
pub(crate) fn switch(
    dir: &Path,
    what: What,
    on: &mut dyn FnMut(Switching),
) -> Result<(), ServiceError> {
    let parts = what.parts();
    prepare(dir, &parts).map_err(files::failed)?;
    mark(dir, what).map_err(files::failed)?;
    on(Switching::Marked);
    if let Err(error) = forward(dir, &parts, on) {
        // 挪不动，多半是文件正被别的程序占着。能退回原样就退；退不回，标记留着，下次打开时换完。
        return Err(match back(dir, &parts).and_then(|()| unmark(dir)) {
            Ok(()) => files::failed(error),
            Err(_) => unknown(&error),
        });
    }
    unmark(dir).map_err(|error| unknown(&error))?;
    on(Switching::Done);
    Ok(())
}

/// 该有的都有，也不会盖掉上次换下来的，才许开始。
fn prepare(dir: &Path, parts: &[PathBuf]) -> io::Result<()> {
    let (incoming, replaced) = (incoming(dir), replaced(dir));
    for part in parts {
        sync_all(&incoming.join(part))?;
        let old = replaced.join(part);
        fs::create_dir_all(old.parent().expect("都在 replaced 里面"))?;
        // 空目录可以拿掉，里面有东西就拿不掉。
        let _ = files::patiently(files::held, || fs::remove_dir(&old));
        if old.exists() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        let now = dir.join(part);
        fs::create_dir_all(now.parent().expect("都在数据目录里"))?;
    }
    files::sync_dir(&replaced)?;
    files::sync_dir(dir)
}

fn sync_all(path: &Path) -> io::Result<()> {
    if !path.is_dir() {
        // 旁边还有日志，说明备的时候没有关好。
        if LOGS.iter().any(|log| with(path, log).exists()) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        return files::sync(path);
    }
    for entry in fs::read_dir(path)? {
        sync_all(&entry?.path())?;
    }
    files::sync_dir(path)
}

fn mark(dir: &Path, what: What) -> io::Result<()> {
    let temporary = dir.join("switching.new");
    fs::write(&temporary, what.name())?;
    files::sync(&temporary)?;
    files::put_in_place(&temporary, &dir.join(MARK))
}

fn unmark(dir: &Path) -> io::Result<()> {
    files::remove(&dir.join(MARK))?;
    files::sync_dir(dir)
}

/// 从任何一步接着做都可以：新的还在 `incoming/`，这一件就还没换完。
fn forward(dir: &Path, parts: &[PathBuf], on: &mut dyn FnMut(Switching)) -> io::Result<()> {
    for (at, part) in parts.iter().enumerate() {
        let (new, now, old) = places(dir, part);
        if !new.exists() {
            continue;
        }
        for log in LOGS {
            move_if_there(&with(&now, log), &with(&old, log))?;
        }
        move_if_there(&now, &old)?;
        on(Switching::Out(at));
        move_if_there(&new, &now)?;
        on(Switching::In(at));
    }
    Ok(())
}

fn back(dir: &Path, parts: &[PathBuf]) -> io::Result<()> {
    for part in parts.iter().rev() {
        let (new, now, old) = places(dir, part);
        if !new.exists() {
            move_if_there(&now, &new)?;
        }
        move_if_there(&old, &now)?;
        for log in LOGS {
            move_if_there(&with(&old, log), &with(&now, log))?;
        }
    }
    Ok(())
}

fn places(dir: &Path, part: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let [new, now, old] = [&incoming(dir), dir, &replaced(dir)].map(|folder| folder.join(part));
    (new, now, old)
}

/// 挪过去并把两边的目录写稳，后一次挪动不会比前一次先落盘。
fn move_if_there(from: &Path, to: &Path) -> io::Result<()> {
    if !from.exists() {
        return Ok(());
    }
    files::put_in_place(from, to)?;
    files::sync_dir(from.parent().expect("都在数据目录里"))
}

fn with(path: &Path, tail: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(tail);
    name.into()
}

fn unknown(error: &io::Error) -> ServiceError {
    ServiceError {
        detail: error.raw_os_error().map(|code| format!("os {code}")),
        ..ErrorKind::OutcomeUnknown(OutcomeUnknown::NoReceipt).into()
    }
}
