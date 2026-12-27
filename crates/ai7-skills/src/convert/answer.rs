//! 把模型的答复验成四种之一。不合格的不算转成。

use std::collections::BTreeSet;

use serde::Deserialize;

use ai7_protocol::work::{keys::Digest, order::Need, terms::Mount};

use super::{
    Problem,
    check::{Category, Finding, declared_tools, draft_findings},
    problem,
    source::{Content, Package},
};
use crate::core::{Operators, Skill, check_skill, has_words};

/// 四种结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    Full(Draft),
    Partial(Draft),
    /// 要编辑先回答。
    Question(String),
    /// 无法转成，和原因。
    Impossible(String),
}

/// 草稿从哪儿来。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Origin {
    /// 包名。
    pub name: String,
    pub digest: Digest,
    /// 包里有没有许可文字。
    pub license: bool,
}

/// 没有转成的一部分。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Missing {
    pub part: String,
    pub why: String,
    /// 来源里的哪个文件哪一行，知道才有。
    pub at: Option<(String, u32)>,
}

/// 转出来的草稿。这里拿不到能启用的技能和版本：要保存，得由编辑确认后另走一步。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Draft {
    text: String,
    skill: Skill,
    origin: Origin,
    originals: Vec<(String, String)>,
    missing: Vec<Missing>,
}

/// 和哪一项已有的技能像。只提示，不合并也不拦。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alike {
    pub id: String,
    pub name: String,
    pub how: Likeness,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Likeness {
    /// 正文一样。
    Same,
    /// 做同一件事。
    SameJob,
    /// 可能相近。
    Close,
}

impl Draft {
    /// 草稿的全文。
    pub fn text(&self) -> &str {
        &self.text
    }
    pub fn name(&self) -> &str {
        self.skill.name()
    }
    pub fn summary(&self) -> &str {
        self.skill.summary()
    }
    pub fn mount(&self) -> Mount {
        self.skill.mount()
    }
    pub fn origin(&self) -> &Origin {
        &self.origin
    }
    /// 对照用的原文：路径和文字。
    pub fn originals(&self) -> &[(String, String)] {
        &self.originals
    }
    pub fn missing(&self) -> &[Missing] {
        &self.missing
    }

    pub fn alike<'a>(&self, existing: impl IntoIterator<Item = &'a Skill>) -> Vec<Alike> {
        let mine = &self.skill;
        let flat = |text: &str| {
            text.chars()
                .filter(|one| !one.is_whitespace())
                .collect::<String>()
        };
        let pairs = |skill: &Skill| {
            let text: Vec<char> = flat(&format!("{}{}", skill.name(), skill.summary()))
                .chars()
                .collect();
            text.windows(2)
                .map(|pair| (pair[0], pair[1]))
                .collect::<BTreeSet<_>>()
        };
        existing
            .into_iter()
            .filter_map(|other| {
                let same_scope = mine
                    .triggers()
                    .intersection(other.triggers())
                    .next()
                    .is_some()
                    || [mine, other]
                        .iter()
                        .any(|one| one.triggers().contains(&crate::core::Trigger::Always));
                let how = if flat(mine.body()) == flat(other.body()) {
                    Likeness::Same
                } else if mine.name() == other.name()
                    || (mine.mount() == other.mount()
                        && mine.category() == other.category()
                        && mine.takes() == other.takes()
                        && mine.gives() == other.gives()
                        && same_scope)
                {
                    Likeness::SameJob
                } else {
                    let (a, b) = (pairs(mine), pairs(other));
                    let both = a.intersection(&b).count();
                    // 二字组相似度过一半。初值。
                    if both == 0 || 4 * both < a.len() + b.len() {
                        return None;
                    }
                    Likeness::Close
                };
                Some(Alike {
                    id: other.id().to_owned(),
                    name: other.name().to_owned(),
                    how,
                })
            })
            .collect()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Full,
    Partial,
    Question,
    Impossible,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Raw {
    result: Kind,
    skill: Option<String>,
    handled: Option<Vec<Handled>>,
    missing: Option<Vec<RawMissing>>,
    question: Option<String>,
    reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Handled {
    finding: usize,
    how: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawMissing {
    finding: Option<usize>,
    part: String,
    why: String,
}

fn invalid(why: impl Into<String>) -> Vec<Problem> {
    vec![problem(
        "E_ANSWER_INVALID",
        "模型的答复",
        why,
        "这次不算转成，可以重新转一次",
    )]
}

/// 有的模型爱在外面套一层代码框。
fn unfenced(text: &str) -> &str {
    let text = text.trim();
    text.strip_prefix("```")
        .and_then(|rest| rest.strip_suffix("```"))
        .and_then(|rest| rest.split_once('\n'))
        .map_or(text, |(_, inner)| inner.trim())
}

/// 验答复。`findings` 要和发请求时的是同一份，编号照它。
pub fn accept(
    reply: &str,
    package: &Package,
    findings: &[Finding],
    ops: &dyn Operators,
) -> Result<Answer, Vec<Problem>> {
    let raw: Raw = serde_json::from_str(unfenced(reply))
        .map_err(|error| invalid(format!("格式不对：{error}")))?;
    let extra = || invalid("带了这种结果不该有的项");
    let said = |text: Option<String>| {
        text.filter(|text| has_words(text))
            .ok_or_else(|| invalid("缺少要说的话"))
    };
    let drafted = raw.skill.is_some() || raw.handled.is_some() || raw.missing.is_some();
    match raw.result {
        Kind::Question if drafted || raw.reason.is_some() => return Err(extra()),
        Kind::Question => return Ok(Answer::Question(said(raw.question)?)),
        Kind::Impossible if drafted || raw.question.is_some() => return Err(extra()),
        Kind::Impossible => return Ok(Answer::Impossible(said(raw.reason)?)),
        Kind::Full | Kind::Partial if raw.question.is_some() || raw.reason.is_some() => {
            return Err(extra());
        }
        Kind::Full | Kind::Partial => {}
    }
    let text = raw.skill.ok_or_else(|| invalid("没有交技能文件"))?;
    let skill = check_skill("草稿", &text, ops)?;

    // 说明里自称会用工具、跑命令、装东西的，不算转成。
    let (claims, doubtful) = draft_findings(&text, &declared_tools(package));
    let claimed: Vec<Problem> = claims
        .iter()
        .filter(|one| {
            matches!(
                one.category,
                Category::Command | Category::Install | Category::Tool | Category::ScriptTag
            )
        })
        .map(|one| {
            problem(
                "E_CAPABILITY_MISMATCH",
                format!("草稿第 {} 行", one.line),
                format!("{}：{}", one.category.why(), one.excerpt),
                "这次不算转成，可以重新转一次",
            )
        })
        .collect();
    if !claimed.is_empty() {
        return Err(claimed);
    }

    let mut told = BTreeSet::new();
    let mut known = |number: usize| {
        let finding = number.checked_sub(1).and_then(|at| findings.get(at));
        told.insert(number);
        finding.ok_or_else(|| invalid(format!("检查结果里没有第 {number} 条")))
    };
    for one in raw.handled.unwrap_or_default() {
        if !has_words(&one.how) {
            return Err(invalid("改写办法是空的"));
        }
        known(one.finding)?;
    }
    let mut missing = Vec::new();
    for one in raw.missing.unwrap_or_default() {
        if !has_words(&one.part) || !has_words(&one.why) {
            return Err(invalid("没转成的部分没有写清是什么、为什么"));
        }
        let at = match one.finding {
            Some(number) => {
                let found = known(number)?;
                Some((found.file.to_string(), found.line))
            }
            None => None,
        };
        missing.push(Missing {
            part: one.part,
            why: one.why,
            at,
        });
    }
    // 检查列出而答复没交代的，一条不少地补上。
    for (number, one) in (1..).zip(findings) {
        if !told.contains(&number) {
            missing.push(Missing {
                part: one.excerpt.clone(),
                why: format!("草稿没有交代这一处。{}", one.category.why()),
                at: Some((one.file.to_string(), one.line)),
            });
        }
    }
    // 模型没看到内容的，也算没转成。
    for one in &package.refused {
        missing.push(Missing {
            part: one.path.clone(),
            why: format!("没有读进来：{}", one.why.text()),
            at: None,
        });
    }
    for one in &package.files {
        let why = match one.content {
            Content::Text(_) => continue,
            Content::Binary(_) => "不是文字，只记了名字和大小，内容没有读",
            Content::UnknownEncoding(_) => "没有读进来：文字编码认不出",
        };
        missing.push(Missing {
            part: one.path.clone(),
            why: why.into(),
            at: None,
        });
    }
    // 草稿自己还提到联网、写库、网址、路径、密钥，或带着看不见的字的，照列。
    let listed = |one: &Finding, why: String| Missing {
        part: format!("草稿第 {} 行：{}", one.line, one.excerpt),
        why,
        at: None,
    };
    for one in &claims {
        missing.push(listed(one, one.category.why().into()));
    }
    for one in &doubtful {
        let why = format!(
            "认不准，请看一下是不是要电脑去做的事。{}",
            one.category.why()
        );
        missing.push(listed(one, why));
    }
    // 要搜索、要多轮查找的做法，让编辑看见。
    for need in skill.needs() {
        let (part, why) = match need {
            Need::WebSearch => ("needs: WebSearch", "这份草稿要联网搜索"),
            Need::ToolLoop => ("needs: ToolLoop", "这份草稿要多轮查找"),
        };
        missing.push(Missing {
            part: part.into(),
            why: format!("{why}，是否做得到要看启用时选的模型和授权"),
            at: None,
        });
    }

    let license = package.files.iter().any(|file| {
        let name = file.path.rsplit('/').next().unwrap_or_default();
        let name = name.to_ascii_uppercase();
        ["LICENSE", "LICENCE", "COPYING", "NOTICE"]
            .iter()
            .any(|known| name.starts_with(known))
            || file.text().is_some_and(|text| {
                text.strip_prefix("---")
                    .and_then(|rest| rest.split_once("\n---"))
                    .is_some_and(|(head, _)| head.lines().any(|line| line.starts_with("license:")))
            })
    });
    let whole = matches!(raw.result, Kind::Full) && missing.is_empty();
    let draft = Draft {
        text,
        skill,
        origin: Origin {
            name: package.name.clone(),
            digest: package.digest(),
            license,
        },
        originals: package
            .files
            .iter()
            .filter_map(|file| Some((file.path.clone(), file.text()?.to_owned())))
            .collect(),
        missing,
    };
    Ok(if whole {
        Answer::Full(draft)
    } else {
        Answer::Partial(draft)
    })
}
