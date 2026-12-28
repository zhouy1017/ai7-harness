//! 技能：清单、各版、草稿、在哪一层启用。只有本书的启用在这本书自己的库里。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::skills::{
        CaptureSkill, ChangeSkill, DiscardSkillDraft, ExportSkill, KeepSkill, OpenSkill,
        OpenedSkill, ReadSkill, ReadSkillDraft, ReadSkillDrafts, ReadSkillVersions, ReadSkills,
        SaveSkillDraft, SetSkillUse, SkillDetail, SkillDraft, SkillDraftSummary, SkillImpact,
        SkillSummary, SkillVersion,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    act::Job,
    books::Books,
    reads::{Found, Reading},
};

pub(crate) fn page(_: &Reading, _: &ReadSkills) -> Found<Page<SkillSummary>> {
    stub()
}

pub(crate) fn one(_: &Reading, _: &ReadSkill) -> Found<SkillDetail> {
    stub()
}

pub(crate) fn versions(_: &Reading, _: &ReadSkillVersions) -> Found<Page<SkillVersion>> {
    stub()
}

/// 停用、删除以前看一眼。
pub(crate) fn impact(_: &Reading, _: &ReadSkill) -> Found<SkillImpact> {
    stub()
}

pub(crate) fn drafts(_: &Reading, _: &ReadSkillDrafts) -> Found<Page<SkillDraftSummary>> {
    stub()
}

pub(crate) fn draft(_: &Reading, _: &ReadSkillDraft) -> Found<SkillDraft> {
    stub()
}

pub(crate) fn save_draft(_: &mut Write<'_>, _: &SaveSkillDraft) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn discard_draft(_: &mut Write<'_>, _: &DiscardSkillDraft) -> Result<(), ServiceError> {
    stub()
}

/// 存成一版。存了不等于启用。
pub(crate) fn keep(_: &mut Write<'_>, _: &KeepSkill) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn set_use(_: &mut Write<'_>, _: &SetSkillUse) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeSkill) -> Result<(), ServiceError> {
    stub()
}

/// 从外面收一份，成为草稿。给网址的，只把这个网址发给那个网站。
pub(crate) fn open(
    _: &mut Job,
    _: &OpenSkill,
    _: Option<&Path>,
) -> Result<OpenedSkill, ServiceError> {
    stub()
}

pub(crate) fn export(_: &Books, _: &ExportSkill, _: &Path) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn capture(_: &Books, _: &CaptureSkill) -> Result<(), ServiceError> {
    stub()
}
