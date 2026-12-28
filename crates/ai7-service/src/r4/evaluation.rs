//! 评估方案、出版以后的实际结果，和两者的对照。都在本社库里。

use ai7_protocol::{
    error::ServiceError,
    ops::evaluation::{
        BookOutcomes, Calibration, ChangeEvaluation, EvaluationVersion, Evaluations,
        ReadCalibration, ReadEvaluationVersions, ReadOutcomes, SaveEvaluation, SaveOutcomes,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, Reading};

pub(crate) fn page(_: &Reading, (): &()) -> Found<Evaluations> {
    stub()
}

pub(crate) fn versions(_: &Reading, _: &ReadEvaluationVersions) -> Found<Page<EvaluationVersion>> {
    stub()
}

pub(crate) fn outcomes(_: &Reading, _: &ReadOutcomes) -> Found<BookOutcomes> {
    stub()
}

pub(crate) fn calibration(_: &Reading, _: &ReadCalibration) -> Found<Page<Calibration>> {
    stub()
}

pub(crate) fn save(_: &mut Write<'_>, _: &SaveEvaluation) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeEvaluation) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn save_outcomes(_: &mut Write<'_>, _: &SaveOutcomes) -> Result<(), ServiceError> {
    stub()
}
