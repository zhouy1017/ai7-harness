//! 导出 Word：先看会带什么、哪些带不出去，再写文件、记账。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::export::{ExportPreview, ExportWord, ExportedWord, PreviewExport},
};

use crate::act::{Job, not_implemented};

/// 整本照样做一遍，只看不写。
pub(crate) fn preview(
    _job: &mut Job,
    _asked: &PreviewExport,
) -> Result<ExportPreview, ServiceError> {
    Err(not_implemented())
}

/// `to` 是编辑在保存对话框里选好的地方，有同名的已经答应过覆盖。
pub(crate) fn word(
    _job: &mut Job,
    _asked: &ExportWord,
    _to: &Path,
) -> Result<ExportedWord, ServiceError> {
    Err(not_implemented())
}
