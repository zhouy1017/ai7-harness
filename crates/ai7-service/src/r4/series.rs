//! 书系：各卷、冲突、授权复用、旧卷更正。都在本社库里。

use ai7_protocol::{
    error::ServiceError,
    ops::series::{
        ChangeMembers, CorrectVolume, Correction, GrantReuse, ReadCorrections, ReadOneSeries,
        ReadSeriesConflicts, ReadSeriesImpact, RemoveSeries, ReuseGrant, SaveSeries,
        SeriesConflict, SeriesDetail, SeriesImpact, SettleConflict,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, Reading};

pub(crate) fn one(_: &Reading, _: &ReadOneSeries) -> Found<SeriesDetail> {
    stub()
}

pub(crate) fn impact(_: &Reading, _: &ReadSeriesImpact) -> Found<SeriesImpact> {
    stub()
}

pub(crate) fn conflicts(_: &Reading, _: &ReadSeriesConflicts) -> Found<Page<SeriesConflict>> {
    stub()
}

pub(crate) fn grants(_: &Reading, _: &ReadOneSeries) -> Found<Vec<ReuseGrant>> {
    stub()
}

pub(crate) fn corrections(_: &Reading, _: &ReadCorrections) -> Found<Page<Correction>> {
    stub()
}

pub(crate) fn save(_: &mut Write<'_>, _: &SaveSeries) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change_members(_: &mut Write<'_>, _: &ChangeMembers) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn remove(_: &mut Write<'_>, _: &RemoveSeries) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn settle(_: &mut Write<'_>, _: &SettleConflict) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn grant(_: &mut Write<'_>, _: &GrantReuse) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn correct(_: &mut Write<'_>, _: &CorrectVolume) -> Result<(), ServiceError> {
    stub()
}
