//! 资料和范例。本书的资料在这本书自己的库里，别的都在本社库里。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::materials::{
        AddExample, AddMaterial, ChangeExample, ChangeMaterial, Example, ExampleDetail,
        FindMaterials, Material, MaterialChunk, MaterialCited, MaterialHit, PlaceMaterial,
        ReadExample, ReadExamples, ReadMaterialText, ReadMaterialUses, ReadMaterials,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    act::Job,
    books::Books,
    reads::{Found, InBook, Reading},
};

pub(crate) fn page(_: &Reading, _: &ReadMaterials) -> Found<Page<Material>> {
    stub()
}

pub(crate) fn page_in_book(_: &InBook, _: &ReadMaterials) -> Found<Page<Material>> {
    stub()
}

pub(crate) fn text(_: &Reading, _: &ReadMaterialText) -> Found<Page<MaterialChunk>> {
    stub()
}

pub(crate) fn text_in_book(_: &InBook, _: &ReadMaterialText) -> Found<Page<MaterialChunk>> {
    stub()
}

/// 只找本社库里的。
pub(crate) fn find(_: &Reading, _: &FindMaterials) -> Found<Page<MaterialHit>> {
    stub()
}

/// 找这本书看得到的三层。
pub(crate) fn find_in_book(_: &InBook, _: &FindMaterials) -> Found<Page<MaterialHit>> {
    stub()
}

pub(crate) fn uses(_: &Reading, _: &ReadMaterialUses) -> Found<Page<MaterialCited>> {
    stub()
}

pub(crate) fn uses_in_book(_: &InBook, _: &ReadMaterialUses) -> Found<Page<MaterialCited>> {
    stub()
}

pub(crate) fn examples(_: &Reading, _: &ReadExamples) -> Found<Page<Example>> {
    stub()
}

pub(crate) fn example(_: &Reading, _: &ReadExample) -> Found<ExampleDetail> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeMaterial) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change_example(_: &mut Write<'_>, _: &ChangeExample) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn add(
    _: &mut Job,
    _: &AddMaterial,
    _: Option<&Path>,
) -> Result<Material, ServiceError> {
    stub()
}

/// 可能要从一个库搬到另一个库，所以不是一次写入。
pub(crate) fn place(_: &Books, _: &PlaceMaterial) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn add_example(_: &Books, _: &AddExample, _: &Path) -> Result<Example, ServiceError> {
    stub()
}
