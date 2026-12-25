//! 改稿以后更新旧结论（ADR 0012 第 12 条）。两种问法对同一批旧结论：只给改动段落，或给整本新稿。

use std::collections::{BTreeMap, BTreeSet};

use ai7_text::{Grounding, LinkKind, ground_quote, pair};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    Error, Result,
    engine::{Engine, Job, Reply},
    fields::{self, SHOWN_FIRST},
    recipe::{Recipe, prompt},
    run::{numbered, parse, readable},
};

pub const VERDICTS: [&str; 4] = ["维持", "修改", "撤销", "依据不足"];

pub struct Conclusion {
    pub id: String,
    pub text: String,
    /// 依据的旧稿段落下标。
    pub paragraphs: Vec<usize>,
    /// 应当怎样判。只用来对答案，不给模型看。
    pub expect: String,
    /// 应判有争议，不计数。
    pub disputed: bool,
}

/// 一次更新的结果。
pub struct Updated {
    pub verdicts: BTreeMap<String, &'static str>,
    /// 重问一次仍读不懂。
    pub bad_format: bool,
    /// 没拿到应答。
    pub failed: bool,
}

/// 算分只看动没动：“修改”“撤销”“依据不足”的分别，两个人判也常常不一样。
pub fn moved(verdict: &str) -> bool {
    verdict != "维持"
}

/// 读 `<编号>.expected.json`。
pub fn parse_conclusions(written: &str) -> Result<Vec<Conclusion>> {
    let bad = |what: String| Error::new("LAB_BAD_LIST", what, "照 fields.rs 补齐");
    let value: Value =
        serde_json::from_str(written).map_err(|_| bad("旧结论文件不是合法的 JSON".into()))?;
    value[fields::CONCLUSIONS]
        .as_array()
        .filter(|listed| !listed.is_empty())
        .ok_or_else(|| bad(format!("缺字段 {}", fields::CONCLUSIONS)))?
        .iter()
        .map(|one| {
            let id = one[fields::ID]
                .as_str()
                .filter(|id| crate::materials::is_name(id))
                .ok_or_else(|| bad(format!("有一条缺字段 {}", fields::ID)))?;
            let missing = |name: &str| bad(format!("{id} 缺字段 {name}"));
            let expect = one[fields::CONCLUSION_VERDICT]
                .as_str()
                .filter(|said| VERDICTS.contains(said))
                .ok_or_else(|| missing(fields::CONCLUSION_VERDICT))?;
            Ok(Conclusion {
                id: id.to_owned(),
                text: one[fields::CONCLUSION_TEXT]
                    .as_str()
                    .ok_or_else(|| missing(fields::CONCLUSION_TEXT))?
                    .to_owned(),
                paragraphs: one[fields::OLD_PARAS]
                    .as_array()
                    .ok_or_else(|| missing(fields::OLD_PARAS))?
                    .iter()
                    .filter_map(|p| Some(p.as_u64()? as usize))
                    .collect(),
                expect: expect.to_owned(),
                // 旧夹具没有这一项，当作没有争议。
                disputed: one[fields::DISPUTED].as_bool().unwrap_or(false),
            })
        })
        .collect()
}

/// 改了什么：给模型看的成对文字，和被改、被删的旧段下标。
pub fn changes(old: &[String], new: &[String]) -> (String, BTreeSet<usize>, usize) {
    let old_refs: Vec<&str> = old.iter().map(String::as_str).collect();
    let new_refs: Vec<&str> = new.iter().map(String::as_str).collect();
    let pairing = pair(&old_refs, &new_refs);
    let (mut shown, mut touched, mut count) = (String::new(), BTreeSet::new(), 0);
    for link in pairing.links() {
        if link.kind == LinkKind::Same {
            continue;
        }
        count += 1;
        touched.extend(link.old.iter().copied());
        shown += "【改动】\n";
        for &i in &link.old {
            shown += &format!("旧[{}] {}\n", i + SHOWN_FIRST, old[i]);
        }
        for &i in &link.new {
            shown += &format!("新[{}] {}\n", i + SHOWN_FIRST, new[i]);
        }
    }
    (shown, touched, count)
}

#[derive(Deserialize)]
struct Verdict {
    #[serde(rename = "编号")]
    id: String,
    #[serde(rename = "结论")]
    verdict: String,
    #[serde(default, rename = "段")]
    paragraph: Option<usize>,
    #[serde(default, rename = "引文")]
    quote: Option<String>,
}

/// 程序复核模型的判定：漏答算依据不足；依据段落动过而没有新引文的，不许维持。
pub fn settle(
    conclusions: &[Conclusion],
    answered: &str,
    new: &[String],
    touched: &BTreeSet<usize>,
) -> BTreeMap<String, &'static str> {
    let verdicts: Vec<Verdict> = parse(answered)
        .map(|answer| {
            answer
                .verdicts
                .into_iter()
                .filter_map(|one| serde_json::from_value(one).ok())
                .collect()
        })
        .unwrap_or_default();
    conclusions
        .iter()
        .map(|conclusion| {
            let said = verdicts.iter().find(|one| one.id == conclusion.id);
            let mut verdict = said
                .and_then(|one| VERDICTS.iter().find(|v| **v == one.verdict))
                .copied()
                .unwrap_or("依据不足");
            let proven = said.is_some_and(|one| {
                let (Some(at), Some(quote)) = (one.paragraph, &one.quote) else {
                    return false;
                };
                at.checked_sub(SHOWN_FIRST)
                    .and_then(|i| new.get(i))
                    .is_some_and(|p| {
                        matches!(ground_quote(p, quote, None), Grounding::Found { .. })
                    })
            });
            if verdict == "维持"
                && !proven
                && conclusion.paragraphs.iter().any(|p| touched.contains(p))
            {
                verdict = "依据不足";
            }
            (conclusion.id.clone(), verdict)
        })
        .collect()
}

/// 跑一种问法。`reread` 由配方的提示词决定发什么。
pub async fn update_once(
    engine: &mut Engine,
    recipe: &Recipe,
    tag: &str,
    conclusions: &[Conclusion],
    old: &[String],
    new: &[String],
) -> Result<Updated> {
    let step = &recipe.steps[0];
    let (changed, touched, _) = changes(old, new);
    let body = if step.prompt == "update_reread" {
        format!("【新稿】\n{}", numbered(new, 0..new.len()))
    } else {
        changed
    };
    let listed: String = conclusions
        .iter()
        .map(|c| {
            let at: Vec<String> = c
                .paragraphs
                .iter()
                .map(|p| (p + SHOWN_FIRST).to_string())
                .collect();
            format!("{}（依据段 {}）：{}\n", c.id, at.join("、"), c.text)
        })
        .collect();
    let job = Job {
        kind: step.prompt.replace('_', "-"),
        target: tag.to_owned(),
        fixed: prompt(&step.prompt)?.to_owned(),
        text: format!("【旧结论】\n{listed}{body}"),
        windows: vec![body],
        skills: Vec::new(),
        upstream: Some(listed),
        vote: 1,
    };
    let (reply, good) = engine
        .call_checked(&job, |text| readable(text, "判定"))
        .await?;
    // 没拿到应答、重问仍坏的都是缺口：按漏答算，全部依据不足，旧结论不动。
    let (answered, failed) = match reply {
        Reply::Text(text) | Reply::Reused(text) | Reply::Truncated(text) => (text, false),
        _ => (String::new(), true),
    };
    let answered = if good { answered } else { String::new() };
    Ok(Updated {
        verdicts: settle(conclusions, &answered, new, &touched),
        bad_format: !good,
        failed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_or_unproven_keeping_is_not_keeping() {
        let listed: Vec<_> = [("C1", 0), ("C2", 1), ("C3", 1)]
            .iter()
            .map(|(id, at)| {
                serde_json::json!({"id": id, "text": "结论", "old_paras": [at], "verdict": "维持"})
            })
            .collect();
        let written = serde_json::json!({ "conclusions": listed }).to_string();
        let conclusions = parse_conclusions(&written).unwrap();
        assert!(conclusions.iter().all(|c| !c.disputed), "没写就是没争议");
        let old: Vec<String> = ["他今年三十岁，住在河东。", "门外种着两棵树。"]
            .map(String::from)
            .into();
        let new: Vec<String> = ["他今年五十岁，住在河东。", "门外种着两棵树。"]
            .map(String::from)
            .into();
        let (shown, touched, count) = changes(&old, &new);
        assert_eq!((count, touched.clone()), (1, BTreeSet::from([0])));
        assert!(!shown.contains("两棵树"), "没改的正文不发");
        // C1 依据段改了却没给新引文；C3 漏答。
        let answered = r#"{"判定":[{"编号":"C1","结论":"维持"},{"编号":"C2","结论":"维持"}]}"#;
        let out = settle(&conclusions, answered, &new, &touched);
        assert_eq!(out["C1"], "依据不足");
        assert_eq!(out["C2"], "维持");
        assert_eq!(out["C3"], "依据不足");
    }
}
