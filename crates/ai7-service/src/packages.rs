//! 打开的备份包：看预览、恢复、合并。写和核对备份包在 `backup.rs`。
//!
//! 换过整套库，或者只换一本却换到了一半，这个进程就用不了那套库了，由 `act.rs` 看着，请壳重新启动。

use std::{
    collections::HashMap,
    ops::ControlFlow,
    path::Path,
    sync::{Arc, Mutex, MutexGuard, TryLockError},
    thread,
    time::Duration,
};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, NotFound, ServiceError},
    ids::PackageId,
    message::DataVersion,
    ops::{
        backup::BackupScope,
        restore::{
            ApplyMerge, BackupPreview, ClosePackage, MergeBook, MergeConflict, MergePreview,
            MergeReport, OpenBackup, OpenMerge, ReadMerge, RestoreBackup, RestoredBackup,
        },
    },
    page::Page,
};
use ai7_store::restore::{BookWork, Merge, Package, Step};

use crate::{act::Job, reads::Found};

/// 稿件和标记的内容，存库的那一层不认得，合并时由这两个包来办。
const WORK: BookWork = BookWork {
    keep_text: ai7_manuscript::books::keep_text,
    recheck: ai7_marks::recheck,
};

/// 打开着的备份包，和比出来的合并。读的和办事的看的是同一份，服务一停就没有了。
#[derive(Default)]
pub(crate) struct Packages {
    opened: Mutex<HashMap<PackageId, Opened>>,
    /// 打开、比较、恢复、合并一件一件来：它们共用包的临时文件，换库时也不能有别的正读着库。
    turn: Mutex<()>,
}

struct Opened {
    package: Arc<Package>,
    /// 最近一次比出来的合并，和是第几次比的。
    merge: Option<(Arc<Merge>, DataVersion)>,
}

impl Packages {
    /// 等轮到自己。等的时候叫得停。
    fn turn(&self, job: &Job) -> Result<MutexGuard<'_, ()>, ServiceError> {
        loop {
            match self.turn.try_lock() {
                Ok(turn) => return Ok(turn),
                Err(TryLockError::Poisoned(turn)) => return Ok(turn.into_inner()),
                Err(TryLockError::WouldBlock) if job.go().is_break() => {
                    return Err(ErrorKind::Cancelled(Cancelled::NothingWritten).into());
                }
                Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(20)),
            }
        }
    }

    fn with<T>(
        &self,
        id: PackageId,
        find: impl FnOnce(&mut Opened) -> Option<T>,
    ) -> Result<T, ServiceError> {
        let mut opened = self.opened.lock().unwrap();
        let found = opened.get_mut(&id).and_then(find);
        found.ok_or(ErrorKind::NotFound(NotFound::Package).into())
    }

    fn package(&self, id: PackageId) -> Result<Arc<Package>, ServiceError> {
        self.with(id, |opened| Some(opened.package.clone()))
    }

    /// 比过才有。
    fn merge(&self, id: PackageId) -> Result<(Arc<Merge>, DataVersion), ServiceError> {
        self.with(id, |opened| opened.merge.clone())
    }
}

pub(crate) fn open(
    job: &mut Job,
    packages: &Packages,
    asked: &OpenBackup,
    file: &Path,
) -> Result<BackupPreview, ServiceError> {
    let _turn = packages.turn(job)?;
    let books = job.books.clone();
    // 同一个号又来一次，是没等到上一次的回话：给已经打开的那一份，不能删了重解。
    if let Ok(package) = packages.package(asked.package) {
        return package.preview(&books.shelf);
    }
    // 核对、解开、再核里面的库。
    const PARTS: u32 = 3;
    let mut unpacked = false;
    let package = Package::open(&books.shelf, file, asked.package, &mut |step| {
        match step {
            Step::Checking { done, total } if unpacked => job.part((2, PARTS), done, total),
            Step::Checking { done, total } => job.part((0, PARTS), done, total),
            Step::Unpacking { done, total } => {
                unpacked = true;
                job.part((1, PARTS), done, total);
            }
            _ => {}
        }
        job.go()
    })?;
    let preview = package.preview(&books.shelf)?;
    let opened = Opened {
        package: Arc::new(package),
        merge: None,
    };
    let mut all = packages.opened.lock().unwrap();
    all.insert(asked.package, opened);
    Ok(preview)
}

pub(crate) fn restore(
    job: &mut Job,
    packages: &Packages,
    asked: &RestoreBackup,
) -> Result<RestoredBackup, ServiceError> {
    let _turn = packages.turn(job)?;
    let package = packages.package(asked.package)?;
    let books = job.books.clone();
    let done = package.restore(&books.shelf, asked.scope, &mut |step| working(job, step))?;
    if let BackupScope::Book { book } = asked.scope
        && !done.restarting
    {
        books.replaced(book);
    }
    Ok(done)
}

/// 恢复和合并走到了哪里。留副本、备好新的、合并、换上，各占一段；恢复没有合并那一段，直接跳过去。
fn working(job: &mut Job, step: Step) -> ControlFlow<()> {
    const PARTS: u32 = 4;
    match step {
        Step::Saving { done, total } => job.part((0, PARTS), done, total),
        Step::Preparing { done, total } => job.part((1, PARTS), done, total),
        Step::Merging { done, total } => job.part((2, PARTS), done, total),
        Step::Switching(_) => job.part((3, PARTS), 0, 1),
        // 等着的、升级一个旧库的，不知道占多少，到下一步再动。
        Step::Waiting | Step::Checking { .. } | Step::Unpacking { .. } | Step::Upgrading { .. } => {
        }
    }
    job.go()
}

pub(crate) fn close(packages: &Packages, asked: &ClosePackage) -> Result<(), ServiceError> {
    // 正在用它恢复或者合并的，用完才清掉临时文件。
    let closed = packages.opened.lock().unwrap().remove(&asked.package);
    drop(closed);
    Ok(())
}

pub(crate) fn open_merge(
    job: &mut Job,
    packages: &Packages,
    asked: &OpenMerge,
) -> Result<MergePreview, ServiceError> {
    let _turn = packages.turn(job)?;
    let package = packages.package(asked.package)?;
    let books = job.books.clone();
    let merge = package.preview_merge(&books.shelf, &mut |step| {
        if let Step::Preparing { done, total } = step {
            job.part((0, 1), done, total);
        }
        job.go()
    })?;
    let preview = merge.preview.clone();
    packages.with(asked.package, |opened| {
        let before = opened.merge.as_ref().map_or(0, |(_, version)| version.0);
        opened.merge = Some((Arc::new(merge), DataVersion(before + 1)));
        Some(preview)
    })
}

pub(crate) fn apply_merge(
    job: &mut Job,
    packages: &Packages,
    asked: &ApplyMerge,
) -> Result<MergeReport, ServiceError> {
    let _turn = packages.turn(job)?;
    let package = packages.package(asked.package)?;
    let (seen, _) = packages.merge(asked.package)?;
    let books = job.books.clone();
    package.apply_merge(
        &books.shelf,
        &seen,
        &asked.choices,
        asked.others,
        WORK,
        &mut |step| working(job, step),
    )
}

pub(crate) fn merge_books(packages: &Packages, asked: &ReadMerge) -> Found<Page<MergeBook>> {
    let (merge, version) = packages.merge(asked.package)?;
    Ok((merge.books(asked.after.as_ref()), version))
}

pub(crate) fn merge_conflicts(
    packages: &Packages,
    asked: &ReadMerge,
) -> Found<Page<MergeConflict>> {
    let (merge, version) = packages.merge(asked.package)?;
    Ok((merge.conflicts(asked.after.as_ref()), version))
}
