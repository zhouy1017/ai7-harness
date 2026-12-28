//! 校验过的起手式。

use ai7_protocol::work::{order::WorkKind, terms::Operator};
use ai7_skills::core::{
    Accepts, Gives, Library, Operators, Ports, Problem, Recipe, When, check_recipe,
};

use crate::ops::{self, Give, Place, Take, signature};

/// 过了全部静态校验的一张起手式。只能从 [`validate`] 来。
///
/// 自己包一张：
///
/// ```compile_fail,E0423
/// use ai7_runtime::recipe::ValidatedRecipe;
/// use ai7_skills::core::Recipe;
/// fn forge(recipe: Recipe) -> ValidatedRecipe {
///     ValidatedRecipe(recipe)
/// }
/// ```
///
/// 从收到的数据里读：
///
/// ```compile_fail,E0277
/// let forged: ai7_runtime::recipe::ValidatedRecipe = serde_json::from_str("{}").unwrap();
/// ```
///
/// 校验过以后再改：
///
/// ```compile_fail,E0594
/// fn change(recipe: ai7_runtime::recipe::ValidatedRecipe) {
///     recipe.recipe().steps = Vec::new();
/// }
/// ```
///
/// 都编译不过。
#[derive(Debug)]
pub struct ValidatedRecipe(Recipe);

impl ValidatedRecipe {
    pub const fn recipe(&self) -> &Recipe {
        &self.0
    }
}

/// 校验一张起手式。`at` 是哪个文件，写在问题里。算子能不能用、怎么接，照 [`signature`]。
pub fn validate(at: &str, text: &str, skills: &Library) -> Result<ValidatedRecipe, Vec<Problem>> {
    check_recipe(at, text, skills, &Catalogue).map(ValidatedRecipe)
}

/// 把算子签名原样递给校验。哪一边多出一种，这里编不过。
struct Catalogue;

impl Operators for Catalogue {
    fn allows(&self, op: Operator, work: WorkKind) -> bool {
        signature(op).allows(work)
    }

    fn ports(&self, op: Operator) -> Ports {
        let its = signature(op);
        let takes = its.takes.iter().map(|&(at, take)| {
            let accepts = match take {
                Take::Of(kinds) => Accepts::Of(kinds.to_vec()),
                Take::Anything => Accepts::Anything,
                Take::Located => Accepts::Located,
                Take::Undecided => Accepts::Undecided,
                Take::ExactText => Accepts::ExactText,
                Take::StepOutput => Accepts::StepOutput,
                Take::AsSkillSays => Accepts::AsSkillSays,
            };
            (when(at), accepts)
        });
        let gives = its.gives.iter().map(|&(at, give)| {
            let gives = match give {
                Give::A(kind) => Gives::A(kind),
                Give::Same => Gives::Same,
                Give::AsSkillSays => Gives::AsSkillSays,
                Give::LastOfBranch => Gives::LastOfBranch,
            };
            (when(at), gives)
        });
        Ports {
            takes: takes.collect(),
            gives: gives.collect(),
            welded: its.place != Place::Free,
        }
    }
}

const fn when(at: ops::When) -> When {
    match at {
        ops::When::Always => When::Always,
        ops::When::Optional => When::Optional,
        ops::When::In(mount) => When::In(mount),
        ops::When::ItemizedReport => When::ItemizedReport,
    }
}
