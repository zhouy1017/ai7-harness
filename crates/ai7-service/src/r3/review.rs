//! 审阅标准和方案。方案、哪本书选了哪一套，都在本社库里。

use ai7_protocol::{
    error::ServiceError,
    ops::review::{ChooseScheme, ReadSchemes, Schemes},
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, Reading};

pub(crate) fn schemes(_: &Reading, _: &ReadSchemes) -> Found<Schemes> {
    stub()
}

pub(crate) fn choose(_: &mut Write<'_>, _: &ChooseScheme) -> Result<(), ServiceError> {
    stub()
}
