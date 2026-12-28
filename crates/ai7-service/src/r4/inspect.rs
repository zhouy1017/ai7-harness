//! 开发者模式：看档案、原始候选、抽样复核、诊断包。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::inspect::{
        ArchiveLine, ExportArchive, LocalCandidate, ReadArchive, ReadLocalCandidates,
        ReadSampleReview, SampleReview, WriteDiagnostics, WrittenDiagnostics,
    },
    page::Page,
};

use super::stub;
use crate::{
    act::Job,
    books::Books,
    reads::{Found, InBook, Reading},
};

pub(crate) fn archive(_: &Reading, _: &ReadArchive) -> Found<Page<ArchiveLine>> {
    stub()
}

pub(crate) fn archive_in_book(_: &InBook, _: &ReadArchive) -> Found<Page<ArchiveLine>> {
    stub()
}

pub(crate) fn candidates(_: &InBook, _: &ReadLocalCandidates) -> Found<Page<LocalCandidate>> {
    stub()
}

pub(crate) fn sample(_: &InBook, _: &ReadSampleReview) -> Found<SampleReview> {
    stub()
}

pub(crate) fn export_archive(_: &mut Job, _: &ExportArchive, _: &Path) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn diagnostics(
    _: &Books,
    _: &WriteDiagnostics,
    _: &Path,
) -> Result<WrittenDiagnostics, ServiceError> {
    stub()
}
