//! 规划工作单：验模型交来的计划，看要不要重排，拼状态卡，算回单。
//!
//! 只算，不调模型、不碰库、不看钟。要的东西都由调用方取好放进 [`Desk`]，同样的输入永远得同样的结果。
//!
//! 接模型、库和服务的一方照这个次序用：
//!
//! 1. 还没有审阅标准的，[`first_standard`] 给出定标准的那一张，单独做完。
//! 2. 拼请求：固定说明，[`menu`]（能挑的片段和范围），[`card`]（编辑的话、进度、未决项、缺口、约定的返回）。
//!    要计划时约定的返回用 [`PLAN_RETURNS`]。
//! 3. 答复交给 [`check`]：合格的得到 [`Plan`]，不合格的得到退回去说的话，退过两轮的让编辑选起手式。
//!    [`Plan::basis`] 和工单一起存下。[`Planned::stopped`] 有回执的不要发，把回执存下。
//!    [`Planned::continues`] 不空的，停滞数从那几张接着数，取最大的。[`Plan::withdrawn`] 的几张作废，
//!    连同它们的缺口，以后不要再放进 [`Desk::orders`] 和 [`Desk::gaps`]。
//! 4. 每发完一批、数过一次停滞，调 [`look`]：先把要停的停下，再看要不要重排，要的回到第 2 步；
//!    要提醒的把话交给总管。
//! 5. 一张单收尾时用 [`slip`] 算回单。
//! 6. 装满了要换场：[`card`] 的 `taken` 给空的，重新开始一轮。标准改了用 [`restandard`]。
//!
//! 派子任务的一方用 [`dispatch`] 查这类活怎么派，工人写的留言和库里的数一起交给 [`slip`]。

mod branch;
mod card;
mod desk;
mod fragment;
mod layout;
mod look;
mod plan;
mod read;
mod slip;
pub mod tuning;
mod words;

#[cfg(test)]
mod tests;

pub use card::{Material, More, Page, TooLong, card};
pub use desk::{Basis, Desk, Existing, Lack, OnStandard, OpenGap, Place, Question, Ref, Request};
pub use fragment::{Dispatch, Fragment, dispatch, menu};
pub use layout::{Block, Layout};
pub use look::{Halt, Look, Reminder, look};
pub use plan::{Outcome, PLAN_RETURNS, Plan, Planned, check, first_standard, restandard};
pub use slip::{Counts, Facts, NoSlip, Note, Slip, slip};
