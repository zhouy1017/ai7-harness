//! 字表：清单、条目、草稿、确认。都在本社库里。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::words::{
        ChangeWordList, ConfirmWords, OpenWordFile, ReadWordDraft, ReadWordEntries, WordDraft,
        WordEntry, WordList,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    act::Job,
    reads::{Found, Reading},
};

pub(crate) fn lists(_: &Reading, (): &()) -> Found<Vec<WordList>> {
    stub()
}

pub(crate) fn entries(_: &Reading, _: &ReadWordEntries) -> Found<Page<WordEntry>> {
    stub()
}

pub(crate) fn draft(_: &Reading, _: &ReadWordDraft) -> Found<WordDraft> {
    stub()
}

pub(crate) fn confirm(_: &mut Write<'_>, _: &ConfirmWords) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeWordList) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn open(_: &mut Job, _: &OpenWordFile, _: &Path) -> Result<WordList, ServiceError> {
    stub()
}
