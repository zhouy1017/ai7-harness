//! 从旧版导入：找旧库、预览、导入。读旧库和写新库都在 [`ai7_legacy_import::core`]。
//!
//! 导入开了头、还没做完的，在本社库里记一项只留本机的设置，重启以后编辑看得到、接得上。

use std::{
    cell::RefCell,
    env, fs,
    path::{Path, PathBuf},
};

use ai7_legacy_import::core::{self, Category, ImportError, PreviewLine, Report, Step};
use ai7_protocol::{
    error::{Cancelled, ErrorKind, LegacyImport, ServiceError},
    message::{Area, DataVersion, PartitionVersion},
    ops::{
        ActData,
        legacy::{
            FindLegacy, LegacyCategory, LegacyFolder, LegacyFound, LegacyLine, LegacyPreview,
            LegacyReport,
        },
    },
};
use ai7_store::{not_written, queue, unreadable};
use rusqlite::{Connection, OptionalExtension};

use crate::{
    act::Job,
    log::{self, Entry},
    reads::{Found, Reading},
};

/// “上次没导完”记在这一项设置里。
const UNFINISHED: &str = "legacy.import.unfinished";
/// 旧版数据文件夹里的库。
const DATABASE: &str = "store/ai7.sqlite";

/// 旧版（0.8.2）默认放数据的地方。位置见 `docs/0.9/trials/r0-windows.md`。
pub fn default_old_libraries() -> Vec<PathBuf> {
    let under = |variable, folders: &[&str]| -> Vec<PathBuf> {
        let Some(base) = env::var_os(variable).map(PathBuf::from) else {
            return Vec::new();
        };
        folders.iter().map(|folder| base.join(folder)).collect()
    };
    if cfg!(windows) {
        under("LOCALAPPDATA", &["ai7/production"])
    } else if cfg!(target_os = "macos") {
        under(
            "HOME",
            &[
                "Library/Application Support/io.github.zhouy1017.ai7/production",
                "Library/Application Support/ai7/production",
            ],
        )
    } else {
        Vec::new()
    }
}

/// 旧库在哪里，上次有没有没导完的。每次都现看，版本号恒为 0。
pub(crate) fn look(reading: &Reading, asked: &FindLegacy) -> Found<LegacyFound> {
    let unfinished = reading.library(|library| unfinished(library))?;
    let found = find(asked.folder.as_deref(), &reading.machine.old_libraries);
    Ok((LegacyFound { found, unfinished }, DataVersion(0)))
}

/// 只看库文件在不在，不打开。给了文件夹就看它，没给就看默认的几处。
fn find(folder: Option<&str>, defaults: &[PathBuf]) -> Option<String> {
    let has = |root: &PathBuf| root.is_absolute() && root.join(DATABASE).is_file();
    let found = match folder {
        Some(folder) => Some(PathBuf::from(folder)).filter(has),
        None => defaults.iter().map(|root| moved(root)).find(has),
    };
    found.and_then(|found| found.into_os_string().into_string().ok())
}

/// 编辑在旧版里改过位置的话，默认位置旁边的记录指向新地方。
fn moved(root: &Path) -> PathBuf {
    let choice = root
        .parent()
        .and_then(|beside| fs::read(beside.join("startup-data-location.json")).ok())
        .and_then(|text| serde_json::from_slice::<serde_json::Value>(&text).ok())
        .filter(|choice| choice["version"] == 1)
        .and_then(|choice| choice["dataRoot"].as_str().map(PathBuf::from));
    choice.unwrap_or_else(|| root.to_owned())
}

/// 上次没导完的是哪个文件夹。
fn unfinished(library: &Connection) -> Result<Option<String>, ServiceError> {
    library
        .query_row(
            "SELECT json_extract(value, '$.folder') FROM settings WHERE id = ?1",
            [UNFINISHED],
            |row| row.get(0),
        )
        .optional()
        .map_err(unreadable)
}

pub(crate) fn preview(job: &mut Job, request: &LegacyFolder) -> Result<ActData, ServiceError> {
    job.trial.step();
    let books = job.books.clone();
    let job = RefCell::new(job);
    let alive = || job.borrow_mut().alive();
    let preview = core::preview_watched(&books.shelf, Path::new(&request.folder), &alive).map_err(
        // 预览什么也不写，叫停就是叫停，不用提接着做。
        |error| match error.code {
            "LEGACY_CANCELLED" => ErrorKind::Cancelled(Cancelled::NothingWritten).into(),
            _ => stopped(error),
        },
    )?;
    let core::Preview {
        revision,
        books,
        manuscripts,
        marks,
        books_present,
        books_deleted,
        needed_bytes,
        enough_room,
        coming,
        staying,
    } = preview;
    let line = |PreviewLine { table, what, count }| LegacyLine { table, what, count };
    Ok(ActData::LegacyPreview(LegacyPreview {
        revision,
        books,
        manuscripts,
        marks,
        books_present,
        books_deleted,
        needed_bytes,
        enough_room,
        coming: coming.into_iter().map(line).collect(),
        staying: staying.into_iter().map(line).collect(),
    }))
}

pub(crate) fn import(job: &mut Job, request: &LegacyFolder) -> Result<ActData, ServiceError> {
    let books = job.books.clone();
    let value = serde_json::json!({ "folder": request.folder }).to_string();
    let mut unrecorded = None;
    let shared = RefCell::new(&mut *job);
    let alive = || shared.borrow_mut().alive();
    let mut go_on = |step| {
        // 旧库打得开、原件抄好了才算开了头。
        if step == Step::Preserved {
            let value = value.clone();
            let recorded = books.shelf.library().run(move |write| {
                write
                    .execute(
                        "INSERT INTO settings (id, value, local) VALUES (?1, ?2, 1)
                         ON CONFLICT (id) DO UPDATE SET value = excluded.value",
                        [UNFINISHED, &value],
                    )
                    .map(drop)
                    .map_err(not_written)
            });
            if let Err(error) = recorded {
                unrecorded = Some(error);
                return false;
            }
        }
        let mut job = shared.borrow_mut();
        job.beat();
        !job.stopped()
    };
    let folder = Path::new(&request.folder);
    let done = core::import_watched(&books.shelf, folder, &mut go_on, &alive);
    // 导了一半停下的也要让界面去读新的。
    changed(job);
    if let Some(error) = unrecorded {
        return Err(error);
    }
    let report = done.map_err(stopped)?;
    books.shelf.library().finish(|write| {
        write
            .execute("DELETE FROM settings WHERE id = ?1", [UNFINISHED])
            .map(drop)
            .map_err(not_written)
    })?;
    Ok(ActData::LegacyImport(converted(report)))
}

/// 书目和本社规则变了。读不出版本号就不通知，界面下次读时自然看到。
fn changed(job: &Job) {
    let library = job.books.shelf.library();
    for area in [Area::Catalog, Area::Rules] {
        let version = library
            .read()
            .and_then(|reader| queue::version(&reader, None, area));
        match version {
            Ok(version) => job.events.data_changed(PartitionVersion {
                book: None,
                area,
                version,
            }),
            Err(error) => log::write(&Entry::NotRecorded(&error)),
        }
    }
}

/// 导入的错误原样带过去。
fn stopped(error: ImportError) -> ServiceError {
    let ImportError {
        code,
        reason,
        next,
        detail,
    } = error;
    let stopped = LegacyImport::Stopped {
        code: code.into(),
        why: reason,
        next: next.into(),
    };
    ServiceError {
        detail,
        ..ErrorKind::LegacyImport(stopped).into()
    }
}

fn converted(report: Report) -> LegacyReport {
    let Report {
        source,
        revision,
        categories,
        notes,
    } = report;
    LegacyReport {
        source,
        revision,
        categories: categories.into_iter().map(category).collect(),
        notes,
    }
}

fn category(category: Category) -> LegacyCategory {
    let Category {
        table,
        stage,
        action,
        what,
        total,
        imported,
        merged,
        rebuilt,
        gone,
        kept,
        unmapped,
    } = category;
    LegacyCategory {
        table,
        stage,
        action,
        what,
        total,
        imported,
        merged,
        rebuilt,
        gone,
        kept,
        unmapped,
    }
}
