//! 任务：清单、详情、外发记录、开始和之后的每一步。
//!
//! 任务在各本书自己的库里。书库那一页列各本书的，读的是本社库里照书库重算的摘要；
//! 两边差着的一小会儿，以书库为准。

use ai7_protocol::{
    error::ServiceError,
    ops::tasks::{
        ChangeTask, PreviewTask, ReadSends, ReadTask, ReadTaskCounts, ReadTaskOrders, ReadTasks,
        SendRecord, StartTask, TaskCounts, TaskDetail, TaskPreview, TaskSummary,
    },
    page::Page,
    work::status::OrderStatus,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook, Reading};

/// 各本书的任务，读本社库的摘要。
pub(crate) fn everywhere(_: &Reading, _: &ReadTasks) -> Found<Page<TaskSummary>> {
    stub()
}

/// 各本书一共几个，读本社库的摘要。
pub(crate) fn counts_everywhere(_: &Reading, _: &ReadTaskCounts) -> Found<TaskCounts> {
    stub()
}

/// 这本书的任务。
pub(crate) fn page(_: &InBook, _: &ReadTasks) -> Found<Page<TaskSummary>> {
    stub()
}

pub(crate) fn counts(_: &InBook, _: &ReadTaskCounts) -> Found<TaskCounts> {
    stub()
}

pub(crate) fn one(_: &InBook, _: &ReadTask) -> Found<TaskDetail> {
    stub()
}

pub(crate) fn orders(_: &InBook, _: &ReadTaskOrders) -> Found<Page<OrderStatus>> {
    stub()
}

pub(crate) fn preview(_: &InBook, _: &PreviewTask) -> Found<TaskPreview> {
    stub()
}

pub(crate) fn sends(_: &InBook, _: &ReadSends) -> Found<Page<SendRecord>> {
    stub()
}

/// 只记下这个任务。写成以后才轮到服务接着做，不在写线程里外发。
pub(crate) fn start(_: &mut Write<'_>, _: &StartTask) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeTask) -> Result<(), ServiceError> {
    stub()
}
