//! 技能和配方的结构、版本、加载和静态校验。
//!
//! 技能和配方都只是一个文本文件：开头两道 `---` 之间是一行一项的声明，后面是正文或步骤。
//! 这里只读文字，没有可执行的入口。
//!
//! - 版本就是整个文件内容的摘要（换行统一以后），见 [`version_of`]。生效哪一版不归这里管。
//! - 清单由目录生成，见 [`load`]。
//! - 算子能收什么、交什么、能用在哪里，出处是 `ai7_runtime::ops::signature`。本包排在它前面，
//!   够不着它，所以由调用方照 [`Operators`] 传进来。
//! - 不合格的每一处各给一条 [`Problem`]，一次报全。

mod declare;
mod recipe;
mod skill;
#[cfg(test)]
mod tests;

pub use declare::{MAX_DECLARATION_BYTES, Problem, version_of};
pub(crate) use declare::{has_words, reserved};
pub use recipe::{Recipe, RecipeStep, check_recipe};
pub use skill::{
    CHECK_SKILLS_PER_REQUEST, Fit, Library, Loaded, Output, Role, Skill, Take, Trigger,
    check_batches, check_skill, load,
};

use ai7_protocol::work::{
    order::WorkKind,
    terms::{Artifact, Mount, Operator},
};

/// 算子表。产品里照 `ai7_runtime::ops::signature` 答，不另立一份名单。
pub trait Operators {
    /// 这一类工作能不能用它。
    fn allows(&self, op: Operator, work: WorkKind) -> bool;
    fn ports(&self, op: Operator) -> Ports;
}

/// 一个算子收什么、交什么。
#[derive(Debug, Clone)]
pub struct Ports {
    pub takes: Vec<(When, Accepts)>,
    pub gives: Vec<(When, Gives)>,
    /// 焊死在头上或尾上的：由程序按挂载点补，声明里不写。
    pub welded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum When {
    Always,
    Optional,
    In(Mount),
    /// 交条目式专项报告时直接收它，顶替必收的那几样。
    ItemizedReport,
}

#[derive(Debug, Clone)]
pub enum Accepts {
    Of(Vec<Artifact>),
    Anything,
    /// 带段号的材料。
    Located,
    /// 等着判定的条目。
    Undecided,
    /// 稿件原文，转述的不行。
    ExactText,
    /// 要修的那一步交出来的。
    StepOutput,
    AsSkillSays,
}

#[derive(Debug, Clone, Copy)]
pub enum Gives {
    A(Artifact),
    Same,
    AsSkillSays,
    LastOfBranch,
}

/// 这个挂载点上有没有哪一类工作能用它。
fn on_mount(ops: &dyn Operators, op: Operator, mount: Mount) -> bool {
    WorkKind::ALL
        .into_iter()
        .any(|work| work.mount() == mount && ops.allows(op, work))
}
