//! 工作区：对话、工作文件、等同意的修改建议。

use ai7_protocol::{
    error::ServiceError,
    ops::workspace::{
        AllowSearch, ChangeConversation, ConfirmOrders, Conversation, FolderNow, Proposal,
        ReadConversations, ReadFolders, ReadProposals, ReadTurns, ReadWorkFile, ReadWorkFiles,
        SettleProposals, Turn, WorkFile, WorkFileText,
    },
    page::Page,
};
use ai7_store::queue::Write;

use super::stub;
use crate::reads::{Found, InBook};

pub(crate) fn conversations(_: &InBook, _: &ReadConversations) -> Found<Page<Conversation>> {
    stub()
}

pub(crate) fn turns(_: &InBook, _: &ReadTurns) -> Found<Page<Turn>> {
    stub()
}

pub(crate) fn folders(_: &InBook, _: &ReadFolders) -> Found<Vec<FolderNow>> {
    stub()
}

pub(crate) fn files(_: &InBook, _: &ReadWorkFiles) -> Found<Page<WorkFile>> {
    stub()
}

pub(crate) fn file(_: &InBook, _: &ReadWorkFile) -> Found<WorkFileText> {
    stub()
}

pub(crate) fn proposals(_: &InBook, _: &ReadProposals) -> Found<Page<Proposal>> {
    stub()
}

pub(crate) fn change(_: &mut Write<'_>, _: &ChangeConversation) -> Result<(), ServiceError> {
    stub()
}

/// 同意的成为稿件上的标记，接受还是在标记上做。
pub(crate) fn settle(_: &mut Write<'_>, _: &SettleProposals) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn allow_search(_: &mut Write<'_>, _: &AllowSearch) -> Result<(), ServiceError> {
    stub()
}

pub(crate) fn confirm_orders(_: &mut Write<'_>, _: &ConfirmOrders) -> Result<(), ServiceError> {
    stub()
}
