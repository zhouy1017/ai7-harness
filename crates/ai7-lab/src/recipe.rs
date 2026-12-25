//! 工序配方是数据：`recipes/recipes.json` 加 `recipes/prompts/`。换试法改数据，不加分支代码。

use serde::Deserialize;

use crate::{Error, Result};

const RECIPES: &str = include_str!("../recipes/recipes.json");

macro_rules! prompts {
    ($($name:literal),* $(,)?) => {
        /// 全部提示词：(名字, 正文)。
        pub const PROMPTS: &[(&str, &str)] =
            &[$(($name, include_str!(concat!("../recipes/prompts/", $name, ".md")))),*];
    };
}

prompts![
    "read_whole",
    "read_block",
    "merge",
    "build_ledger",
    "adjudicate",
    "whole_judge",
    "proofread",
    "cross_together",
    "cross_extract",
    "recheck",
    "score_yesno",
    "score_grade",
    "update_changes",
    "update_reread",
    "judge",
    "determine_standard",
    "standard_use",
    "standard_short",
    "check_standard",
    "draft_ours",
    "draft_native",
    "deliver_edit",
    "deliver_report",
    "deliver_article",
    "deliver_special",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Unit {
    /// 按字数分块读。一块装得下整本就是整本读。
    Window,
    /// 把前面各块的发现分组合并。
    Group,
    /// 程序对账：同一主体同一属性说法不同的成为候选。
    Reconcile,
    /// 一次归并：读账本，不读正文。
    Digest,
    /// 取两端原文核对跨章矛盾。
    Verify,
    /// 拿不准的发现再问几票。
    Unsure,
    /// 把已有的发现照审阅标准复核一遍。
    Check,
    /// 写成文的交稿，拿去盲评。
    Draft,
    /// 只用于改稿后更新旧结论。
    Update,
    /// 只用于裁判待判池。
    Judge,
    /// 只用于开工前判断审阅标准。
    Standard,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    pub unit: Unit,
    #[serde(default)]
    pub prompt: String,
    /// `window`：每块多少字；`group`：几份一组；`unsure`：最多几票；`check`：几条一次。
    #[serde(default)]
    pub size: usize,
    /// 把上一块的交接单带给下一块。
    #[serde(default)]
    pub carry: bool,
    /// 带上账本（章记录和事实）。
    #[serde(default)]
    pub ledger: bool,
    /// 每次附带 `rules`、`skills`、`standard`（这本书的审阅标准）或 `standard-short`（截短的）。
    #[serde(default)]
    pub attach: String,
    /// 每次最多附带几条，多出的另分一批。
    #[serde(default)]
    pub per_request: usize,
    /// `verify`：候选从哪来。`found` 是前面步骤产出的；`list` 是清单里的跨章条目和陷阱。
    /// `unsure`、`check`：`given` 是接着别的试验的发现问。
    #[serde(default)]
    pub source: String,
    /// `check`：只复核这几类，空着是全部。
    #[serde(default)]
    pub only: String,
    /// `verify`：两端分开问。
    #[serde(default)]
    pub separate: bool,
    /// `draft`：交稿要求。同一种交稿的两种做法用同一份。
    #[serde(default)]
    pub deliver: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Recipe {
    pub id: String,
    pub version: u32,
    pub about: String,
    pub steps: Vec<Step>,
}

pub fn all() -> Result<Vec<Recipe>> {
    serde_json::from_str(RECIPES).map_err(|_| {
        Error::new(
            "LAB_BAD_RECIPE",
            "recipes.json 读不懂",
            "按 recipe.rs 的字段改",
        )
    })
}

pub fn find(id: &str) -> Result<Recipe> {
    all()?
        .into_iter()
        .find(|one| one.id == id)
        .ok_or_else(|| Error::new("LAB_NO_RECIPE", "没有这个配方", "用 recipes 子命令看有哪些"))
}

pub fn prompt(name: &str) -> Result<&'static str> {
    PROMPTS
        .iter()
        .find(|(one, _)| *one == name)
        .map(|(_, text)| *text)
        .ok_or_else(|| Error::new("LAB_BAD_RECIPE", "配方要的提示词没有", "补提示词文件"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_trial_the_card_asks_for_is_there_and_complete() {
        let recipes = all().unwrap();
        for id in [
            "read-a",
            "read-relay",
            "read-b",
            "read-c",
            "proofread-2000",
            "proofread-3000",
            "proofread-5000",
            "proofread-8000",
            "score-yesno",
            "score-grade",
            "cross-together",
            "cross-separate",
            "votes-1",
            "votes-3",
            "rules-12",
            "skills-3",
            "update-changes",
            "update-reread",
            "judge",
        ] {
            assert!(recipes.iter().any(|one| one.id == id), "缺配方 {id}");
        }
        for recipe in recipes {
            for step in recipe.steps {
                if step.unit == Unit::Draft {
                    prompt(&step.deliver).unwrap();
                }
                if !matches!(step.unit, Unit::Reconcile) {
                    prompt(&step.prompt).unwrap();
                }
            }
        }
    }
}
