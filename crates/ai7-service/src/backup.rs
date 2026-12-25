//! 写和核对备份包：把进度、结果和错误换成协议里的样子。格式和取舍都在 [`ai7_store::backup`]。

use std::{ops::ControlFlow, path::Path};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ops::{
        ActData,
        backup::{
            BackupBook, BackupDamage, BackupResult, BackupScope, BackupWhy, CheckedBackup,
            VerifyBackup, WriteBackup,
        },
    },
};
use ai7_store::backup::{self, Damage, IfDamaged, Included, Outcome, Scope, Step, Titled, Why};

use crate::act::Job;

/// 抄库、装包、读回核对各占一段，每段这么多格。
const PART: u32 = 100;

pub(crate) fn write(job: &mut Job, request: &WriteBackup) -> Result<ActData, ServiceError> {
    let scope = match request.scope {
        BackupScope::Library => Scope::Library,
        BackupScope::Book { book } => Scope::Book { book },
    };
    let if_damaged = if request.back_up_damaged {
        IfDamaged::BackUpTheRest
    } else {
        IfDamaged::Stop
    };
    let books = job.books.clone();
    let done = backup::write(
        &books.shelf,
        scope,
        Path::new(&request.to),
        if_damaged,
        &mut |step| {
            let (part, done, total) = match step {
                Step::Snapshot => (0, 0, 1),
                Step::Copied { done, total } => (0, done, total),
                Step::Packed { done, total } => (1, done, total),
                Step::Checked { done, total } => (2, done, total),
                Step::Noted => (2, 1, 1),
            };
            let within = u64::from(done) * u64::from(PART) / u64::from(total.max(1));
            job.progress(part * PART + within as u32, Some(3 * PART));
            stop_if(job.stopped())
        },
    );
    // 刚写的包读回来对不上：是没写成，不是编辑手里有一个坏包。
    let done = done.map_err(|error| match package_fault(&error) {
        true => as_reason(error, StorageFailed::NothingWritten),
        false => error,
    })?;
    Ok(ActData::BackupWrite(match done {
        Outcome::Written(manifest) => BackupResult::Written {
            books: manifest.books.len() as u32,
            missing: manifest.missing.into_iter().map(damage).collect(),
        },
        Outcome::Damaged(missing) => BackupResult::Damaged {
            missing: missing.into_iter().map(damage).collect(),
        },
    }))
}

pub(crate) fn verify(job: &mut Job, request: &VerifyBackup) -> Result<ActData, ServiceError> {
    let checked = backup::verify(Path::new(&request.package), &mut |step| {
        if let Step::Checked { done, total } = step {
            job.progress(done, Some(total));
        }
        stop_if(job.stopped())
    });
    let manifest = checked.map_err(|error| match error.kind {
        // 打不开、读不出、认不出：对编辑都是换一份包。更新的软件做的包另有说法。
        ErrorKind::StorageFailed(StorageFailed::Unreadable | StorageFailed::UnknownFormat) => {
            as_reason(error, StorageFailed::PackageDamaged)
        }
        _ => error,
    })?;
    Ok(ActData::BackupVerify(CheckedBackup {
        scope: match manifest.scope {
            Scope::Library => BackupScope::Library,
            Scope::Book { book } => BackupScope::Book { book },
        },
        created_at: manifest.created_at,
        books: manifest
            .books
            .into_iter()
            .map(|Included { id, title, .. }| BackupBook { id, title })
            .collect(),
        missing: manifest.missing.into_iter().map(damage).collect(),
    }))
}

fn stop_if(stopped: bool) -> ControlFlow<()> {
    if stopped {
        ControlFlow::Break(())
    } else {
        ControlFlow::Continue(())
    }
}

/// 备份包这一层自己认出的毛病，技术细节以它开头。
fn package_fault(error: &ServiceError) -> bool {
    let detail = error.detail.as_deref().unwrap_or_default();
    detail.starts_with("backup package:")
}

fn as_reason(error: ServiceError, reason: StorageFailed) -> ServiceError {
    ServiceError {
        detail: error.detail,
        ..ErrorKind::StorageFailed(reason).into()
    }
}

fn damage(damage: Damage) -> BackupDamage {
    let titled = |Titled { id, title }| BackupBook { id, title };
    let why = |why| match why {
        Why::Missing => BackupWhy::Missing,
        Why::Unreadable => BackupWhy::Unreadable,
        Why::DigestMismatch => BackupWhy::DigestMismatch,
        Why::Corrupt => BackupWhy::Corrupt,
    };
    match damage {
        Damage::Book { book, why: what } => BackupDamage::Book {
            book: titled(book),
            why: why(what),
        },
        Damage::Original {
            books, why: what, ..
        } => BackupDamage::Original {
            books: books.into_iter().map(titled).collect(),
            why: why(what),
        },
    }
}
