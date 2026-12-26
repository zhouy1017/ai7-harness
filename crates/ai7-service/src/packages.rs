//! 打开的备份包：看预览、恢复、合并。写和核对备份包在 `backup.rs`。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::restore::{
        ApplyMerge, BackupPreview, ClosePackage, MergeBook, MergeConflict, MergePreview,
        MergeReport, OpenBackup, OpenMerge, ReadMerge, RestoreBackup, RestoredBackup,
    },
    page::Page,
};

use crate::{
    act::{Job, not_implemented},
    reads::Found,
};

/// 打开着的备份包，和比出来的合并。读的和办事的看的是同一份，服务一停就没有了。
#[derive(Default)]
pub(crate) struct Packages;

pub(crate) fn open(
    _job: &mut Job,
    _packages: &Packages,
    _asked: &OpenBackup,
    _file: &Path,
) -> Result<BackupPreview, ServiceError> {
    Err(not_implemented())
}

pub(crate) fn restore(
    _job: &mut Job,
    _packages: &Packages,
    _asked: &RestoreBackup,
) -> Result<RestoredBackup, ServiceError> {
    Err(not_implemented())
}

pub(crate) fn close(_packages: &Packages, _asked: &ClosePackage) -> Result<(), ServiceError> {
    Err(not_implemented())
}

pub(crate) fn open_merge(
    _job: &mut Job,
    _packages: &Packages,
    _asked: &OpenMerge,
) -> Result<MergePreview, ServiceError> {
    Err(not_implemented())
}

pub(crate) fn apply_merge(
    _job: &mut Job,
    _packages: &Packages,
    _asked: &ApplyMerge,
) -> Result<MergeReport, ServiceError> {
    Err(not_implemented())
}

pub(crate) fn merge_books(_packages: &Packages, _asked: &ReadMerge) -> Found<Page<MergeBook>> {
    Err(not_implemented())
}

pub(crate) fn merge_conflicts(
    _packages: &Packages,
    _asked: &ReadMerge,
) -> Found<Page<MergeConflict>> {
    Err(not_implemented())
}
