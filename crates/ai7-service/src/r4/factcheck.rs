//! 联网核查的断言、来源和处置。

use ai7_protocol::{
    error::ServiceError,
    ops::factcheck::{
        Claim, ClaimCounts, ClaimDetail, DecideClaims, ReadClaim, ReadClaimCounts, ReadClaims,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook};

pub(crate) fn counts(_: &InBook, _: &ReadClaimCounts) -> Found<ClaimCounts> {
    stub()
}

pub(crate) fn claims(_: &InBook, _: &ReadClaims) -> Found<Page<Claim>> {
    stub()
}

pub(crate) fn claim(_: &InBook, _: &ReadClaim) -> Found<ClaimDetail> {
    stub()
}

pub(crate) fn decide(_: &mut Write<'_>, _: &DecideClaims) -> Result<(), ServiceError> {
    stub()
}
