//! 审阅找到了什么，哪些地方查过、哪些没有。

use ai7_protocol::{
    ops::findings::{
        ChapterCoverage, Coverage, CoverageGap, Finding, FindingCounts, ReadChapterCoverage,
        ReadCoverage, ReadFindingCounts, ReadFindings, ReadGaps,
    },
    page::Page,
};

use super::stub;
use crate::reads::{Found, InBook};

pub(crate) fn page(_: &InBook, _: &ReadFindings) -> Found<Page<Finding>> {
    stub()
}

pub(crate) fn counts(_: &InBook, _: &ReadFindingCounts) -> Found<FindingCounts> {
    stub()
}

pub(crate) fn coverage(_: &InBook, _: &ReadCoverage) -> Found<Coverage> {
    stub()
}

pub(crate) fn chapters(_: &InBook, _: &ReadChapterCoverage) -> Found<Page<ChapterCoverage>> {
    stub()
}

pub(crate) fn gaps(_: &InBook, _: &ReadGaps) -> Found<Page<CoverageGap>> {
    stub()
}
