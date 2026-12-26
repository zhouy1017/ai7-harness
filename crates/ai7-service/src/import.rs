//! 导入 Word：打开、预览、调整章节、确认。确认以前不写库。

use std::{collections::HashSet, path::Path, sync::Mutex};

use ai7_protocol::{
    error::ServiceError,
    ids::ImportId,
    ops::import::{
        AdjustImport, CloseImport, ConfirmImport, ImportChapter, ImportIssue, ImportPreview,
        ImportReceipt, ImportText, OpenImport, ReadImport, ReadImportReceipt, ReadImportText,
    },
    page::Page,
};

use crate::{
    act::{Job, not_implemented},
    reads::{Found, InBook},
};

/// 打开了还没有确认的导入。读的和办事的看的是同一份，服务一停就没有了。
#[derive(Default)]
pub(crate) struct Imports(Mutex<HashSet<ImportId>>);

/// 读编辑选好的文件。在办事的线程里，可以慢慢读。
pub(crate) fn open(
    _job: &mut Job,
    _imports: &Imports,
    _asked: &OpenImport,
    _file: &Path,
) -> Result<ImportPreview, ServiceError> {
    Err(not_implemented())
}

pub(crate) fn chapters(_imports: &Imports, _asked: &ReadImport) -> Found<Page<ImportChapter>> {
    Err(not_implemented())
}

pub(crate) fn issues(_imports: &Imports, _asked: &ReadImport) -> Found<Page<ImportIssue>> {
    Err(not_implemented())
}

pub(crate) fn text(_imports: &Imports, _asked: &ReadImportText) -> Found<ImportText> {
    Err(not_implemented())
}

pub(crate) fn adjust(
    _imports: &Imports,
    _asked: &AdjustImport,
) -> Result<ImportPreview, ServiceError> {
    Err(not_implemented())
}

pub(crate) fn confirm(
    _job: &mut Job,
    _imports: &Imports,
    _asked: &ConfirmImport,
) -> Result<ImportReceipt, ServiceError> {
    Err(not_implemented())
}

pub(crate) fn close(imports: &Imports, asked: &CloseImport) -> Result<(), ServiceError> {
    imports.0.lock().unwrap().remove(&asked.import);
    Ok(())
}

/// 导入过的一稿的回执，在那本书的库里。
pub(crate) fn receipt(_book: &InBook, _asked: &ReadImportReceipt) -> Found<ImportReceipt> {
    Err(not_implemented())
}
