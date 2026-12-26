//! 只给测试和骨架用的：放样书、故意变慢、故意出错。正式的服务程序不认这些参数，见 `main.rs`。

use std::{
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{BookId, ManuscriptId, RoundId},
    ops::{import::RevisionChoice, library::ReadBooks, manuscript::CommitEdit},
};
use ai7_store::{shelf::Shelf, unreadable};
use rusqlite::Connection;

use crate::import::{self, New, OpenFile};

#[derive(Debug, Clone, Default)]
pub struct Trial {
    /// 库里还没有稿件时，读进来当第一本的公开样书。
    pub sample_book: Option<PathBuf>,
    /// 每次读书目都先在库里磨蹭这么久，照样能打断。
    pub slow_list: Option<Duration>,
    /// 一有编辑就出一个没处理的错误，错误说明里带着编辑的内容。
    pub panic_on_edit: bool,
    /// 导入和备份每走一步、预览开始以前都磨蹭这么久，照样能叫停。
    pub slow_steps: Option<Duration>,
}

impl Trial {
    /// 一本书也没有，就把样书读进来当第一本，和编辑选文件导入是同一条路。
    pub(crate) fn import(&self, shelf: &Shelf) -> Result<(), ServiceError> {
        let Some(path) = &self.sample_book else {
            return Ok(());
        };
        let first = ReadBooks::default();
        let (existing, _) = ai7_manuscript::books::page(&mut *shelf.library().read()?, &first)?;
        if !existing.items.is_empty() || !existing.unreadable.is_empty() {
            return Ok(());
        }
        let file = OpenFile::read(path).map_err(|_| ServiceError {
            detail: Some("sample book".into()),
            ..ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
        })?;
        let new = New {
            book: BookId::random(),
            manuscript: ManuscriptId::random(),
            round: RoundId::random(),
            revisions: RevisionChoice::AsMarks,
        };
        let title = path.file_stem().unwrap_or_default().to_string_lossy();
        import::create(shelf, &file, &new, &title, || Ok(()))?;
        Ok(())
    }

    pub(crate) fn before_list(
        &self,
        library: &Connection,
        stopped: impl Fn() -> bool,
    ) -> Result<(), ServiceError> {
        let (began, slow) = (Instant::now(), self.slow_list.unwrap_or_default());
        while began.elapsed() < slow && !stopped() {
            library
                .query_row(
                    "WITH RECURSIVE n (x) AS (VALUES (1) UNION ALL SELECT x + 1 FROM n LIMIT 100000)
                     SELECT max(x) FROM n",
                    [],
                    |_| Ok(()),
                )
                .map_err(unreadable)?;
        }
        Ok(())
    }

    pub(crate) fn step(&self) {
        if let Some(slow) = self.slow_steps {
            thread::sleep(slow);
        }
    }

    pub(crate) fn before_edit(&self, edit: &CommitEdit) {
        if self.panic_on_edit {
            panic!("故意出错：{edit:?}");
        }
    }
}
