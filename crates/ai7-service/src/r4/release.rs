//! 新旧对照、升级卡、换过哪几次。都在本社库里。

use ai7_protocol::{
    error::ServiceError,
    ops::release::{
        Candidate, Comparison, DecideCard, ReadCards, ReadComparison, ReadReleases, ReadRollBack,
        Release, RollBack, RollBackImpact, UpgradeCard,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, Reading};

pub(crate) fn candidates(_: &Reading, (): &()) -> Found<Vec<Candidate>> {
    stub()
}

pub(crate) fn comparison(_: &Reading, _: &ReadComparison) -> Found<Comparison> {
    stub()
}

pub(crate) fn cards(_: &Reading, _: &ReadCards) -> Found<Page<UpgradeCard>> {
    stub()
}

pub(crate) fn history(_: &Reading, _: &ReadReleases) -> Found<Page<Release>> {
    stub()
}

/// 退回去以前看一眼。
pub(crate) fn impact(_: &Reading, _: &ReadRollBack) -> Found<RollBackImpact> {
    stub()
}

pub(crate) fn decide(_: &mut Write<'_>, _: &DecideCard) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn roll_back(_: &mut Write<'_>, _: &RollBack) -> Result<(), ServiceError> {
    stub()
}
