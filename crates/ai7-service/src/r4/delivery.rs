//! 发稿版本、交付包、出版以后的维护记录，和按看法导出的意见。

use std::path::Path;

use ai7_protocol::{
    error::ServiceError,
    ops::delivery::{
        DeliveryDetail, DeliveryPackage, DeliveryPreview, ExportDelivery, ExportFindings,
        ExportMaintenance, ExportedFindings, Finals, MaintenanceRecord, PrepareDelivery,
        PreviewDelivery, ReadDeliveries, ReadDelivery, ReadFinals, ReadMaintenance,
        SaveMaintenance, SetFinal,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::{
    act::Job,
    books::Books,
    reads::{Found, InBook},
};

pub(crate) fn finals(_: &InBook, _: &ReadFinals) -> Found<Finals> {
    stub()
}

pub(crate) fn preview(_: &InBook, _: &PreviewDelivery) -> Found<DeliveryPreview> {
    stub()
}

pub(crate) fn packages(_: &InBook, _: &ReadDeliveries) -> Found<Page<DeliveryPackage>> {
    stub()
}

pub(crate) fn package(_: &InBook, _: &ReadDelivery) -> Found<DeliveryDetail> {
    stub()
}

pub(crate) fn maintenance(_: &InBook, _: &ReadMaintenance) -> Found<Page<MaintenanceRecord>> {
    stub()
}

pub(crate) fn set_final(_: &mut Write<'_>, _: &SetFinal) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn save_maintenance(_: &mut Write<'_>, _: &SaveMaintenance) -> Result<(), ServiceError> {
    stub()
}

/// 重查一遍，冻结成包的一版。
pub(crate) fn prepare(_: &mut Job, _: &PrepareDelivery) -> Result<DeliveryPackage, ServiceError> {
    stub()
}

pub(crate) fn export(_: &mut Job, _: &ExportDelivery, _: &Path) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn export_findings(
    _: &mut Job,
    _: &ExportFindings,
    _: &Path,
) -> Result<ExportedFindings, ServiceError> {
    stub()
}

pub(crate) fn export_maintenance(
    _: &Books,
    _: &ExportMaintenance,
    _: &Path,
) -> Result<(), ServiceError> {
    stub()
}
