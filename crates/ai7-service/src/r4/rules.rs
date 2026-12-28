//! 三层规则。本书一层的在这本书自己的库里，本社和书系的在本社库里。

use ai7_protocol::{
    error::ServiceError,
    ops::rules::{
        LayerRule, ReadLayerRules, ReadRuleClashes, ReadRuleVersions, RemoveLayerRules, RuleClash,
        RuleVersion, SaveLayerRules,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook, Reading};

pub(crate) fn layer(_: &Reading, _: &ReadLayerRules) -> Found<Page<LayerRule>> {
    stub()
}

pub(crate) fn layer_in_book(_: &InBook, _: &ReadLayerRules) -> Found<Page<LayerRule>> {
    stub()
}

pub(crate) fn versions(_: &Reading, _: &ReadRuleVersions) -> Found<Page<RuleVersion>> {
    stub()
}

pub(crate) fn versions_in_book(_: &InBook, _: &ReadRuleVersions) -> Found<Page<RuleVersion>> {
    stub()
}

pub(crate) fn clashes(_: &Reading, _: &ReadRuleClashes) -> Found<Page<RuleClash>> {
    stub()
}

pub(crate) fn clashes_in_book(_: &InBook, _: &ReadRuleClashes) -> Found<Page<RuleClash>> {
    stub()
}

pub(crate) fn save_layer(_: &mut Write<'_>, _: &SaveLayerRules) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn remove_layer(_: &mut Write<'_>, _: &RemoveLayerRules) -> Result<(), ServiceError> {
    stub()
}
