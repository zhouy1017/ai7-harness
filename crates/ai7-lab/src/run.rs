//! 照配方跑一遍。这里只管组请求和收结果，发不发由 [`crate::engine`] 定。

use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

use ai7_text::{Grounding, ground_quote};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    Result,
    engine::{Engine, Job, Reply},
    fields::{self, SHOWN_FIRST},
    materials::Materials,
    recipe::{Recipe, Step, Unit, prompt},
    score::{Finding, Judgments},
};

/// 规则和检查技能：(编号, 正文)。
#[derive(Default)]
pub struct Extras {
    pub rules: Vec<(String, String)>,
    pub skills: Vec<(String, String)>,
}

#[derive(Debug, Default, serde::Serialize, Deserialize)]
pub struct RunOutput {
    pub findings: Vec<Finding>,
    /// 引文在原稿上核不到的条数。
    pub ungrounded: u64,
    /// 交稿读不懂的次数。
    pub bad_format: u64,
    /// 没拿到完整结果的请求，按原因数。
    pub failed: BTreeMap<String, u64>,
    /// 打分配方：书和版本到分数。
    pub scores: BTreeMap<String, f64>,
}

#[derive(Deserialize, Default)]
pub(crate) struct Answered {
    #[serde(default, rename = "发现")]
    pub found: Vec<RawFinding>,
    #[serde(default, rename = "记录")]
    pub note: Option<Value>,
    #[serde(default, rename = "事实")]
    pub facts: Vec<Fact>,
    #[serde(default, rename = "评分")]
    pub marks: Vec<Value>,
    #[serde(default, rename = "判定")]
    pub verdicts: Vec<Value>,
}

#[derive(Deserialize, Clone)]
pub(crate) struct RawFinding {
    #[serde(rename = "段")]
    paragraph: usize,
    #[serde(rename = "引文")]
    quote: String,
    #[serde(default, rename = "改为")]
    replacement: Option<String>,
    #[serde(default, rename = "处理")]
    action: String,
    #[serde(default, rename = "类别")]
    category: String,
    #[serde(default, rename = "把握")]
    confidence: String,
    #[serde(default, rename = "另一处")]
    other: Option<RawPlace>,
}

#[derive(Deserialize, Clone)]
struct RawPlace {
    #[serde(rename = "段")]
    paragraph: usize,
    #[serde(rename = "引文")]
    quote: String,
}

#[derive(Deserialize, Clone)]
pub(crate) struct Fact {
    #[serde(rename = "段")]
    paragraph: usize,
    #[serde(rename = "主体")]
    subject: String,
    #[serde(rename = "属性")]
    attribute: String,
    #[serde(rename = "值")]
    value: String,
    #[serde(rename = "引文")]
    quote: String,
}

/// 模型常在 JSON 前后加话或代码围栏，只取最外层的大括号。
pub(crate) fn parse(text: &str) -> Option<Answered> {
    let (from, to) = (text.find('{')?, text.rfind('}')?);
    serde_json::from_str(text.get(from..=to)?).ok()
}

/// 按段落凑块，每块不超过 `size` 字；单段就超过的自成一块。
pub fn chunks(paragraphs: &[String], size: usize) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let (mut from, mut length) = (0, 0);
    for (index, paragraph) in paragraphs.iter().enumerate() {
        let chars = paragraph.chars().count();
        if index > from && length + chars > size {
            out.push(from..index);
            (from, length) = (index, 0);
        }
        length += chars;
    }
    if from < paragraphs.len() {
        out.push(from..paragraphs.len());
    }
    out
}

pub(crate) fn numbered(paragraphs: &[String], range: Range<usize>) -> String {
    range
        .map(|i| format!("[{}] {}\n", i + SHOWN_FIRST, paragraphs[i]))
        .collect()
}

struct Book<'a> {
    book: &'a str,
    variant: &'a str,
    paragraphs: &'a [String],
}

impl Book<'_> {
    fn locate(&self, shown: usize, quote: &str, new: Option<&str>) -> Option<(usize, u32, u32)> {
        let index = shown.checked_sub(SHOWN_FIRST)?;
        match ground_quote(self.paragraphs.get(index)?, quote, new) {
            Grounding::Found { range, .. } => Some((index, range.start, range.end)),
            // 不唯一、抄走样、没有：都不猜。
            _ => None,
        }
    }

    fn finding(&self, raw: &RawFinding) -> Option<Finding> {
        let (paragraph, start, end) =
            self.locate(raw.paragraph, &raw.quote, raw.replacement.as_deref())?;
        let other = match &raw.other {
            Some(other) => Some(self.locate(other.paragraph, &other.quote, None)?),
            None => None,
        };
        let mut finding = Finding {
            id: String::new(),
            book: self.book.to_owned(),
            variant: self.variant.to_owned(),
            paragraph,
            start,
            end,
            other,
            // 类别是模型写的，超长的当没写，免得稿件文字混进编号和报告。
            category: if raw.category.chars().count() > 4 {
                String::new()
            } else {
                raw.category.clone()
            },
            must_fix: raw.action != "提醒",
            unsure: raw.confidence == "低",
            quote: raw.quote.clone(),
        };
        finding.make_id();
        Some(finding)
    }

    /// 把一条发现写回模型看得懂的样子。
    fn show(&self, finding: &Finding) -> Value {
        serde_json::json!({
            "段": finding.paragraph + SHOWN_FIRST,
            "引文": finding.quote,
            "处理": if finding.must_fix { "应改" } else { "提醒" },
            "类别": finding.category,
        })
    }
}

/// 交稿里得有要的那一项，不然算格式坏。
pub(crate) fn readable(text: &str, wanted: &str) -> bool {
    let Some((from, to)) = text.find('{').zip(text.rfind('}')) else {
        return false;
    };
    text.get(from..=to)
        .and_then(|body| serde_json::from_str::<Value>(body).ok())
        .is_some_and(|value| !value[wanted].is_null())
        && parse(text).is_some()
}

/// 发一次并读懂。读不懂、没拿到都记数，返回 `None`。
async fn ask(
    engine: &mut Engine,
    job: Job,
    wanted: &str,
    out: &mut RunOutput,
) -> Result<Option<Answered>> {
    let (reply, good) = engine
        .call_checked(&job, |text| readable(text, wanted))
        .await?;
    let (text, whole) = match reply {
        Reply::Text(text) | Reply::Reused(text) => (text, true),
        Reply::Truncated(text) => (text, false),
        Reply::Failed(why) => {
            *out.failed.entry(why.to_owned()).or_default() += 1;
            return Ok(None);
        }
        Reply::Suspended => {
            *out.failed.entry("上次结果不明，挂起".into()).or_default() += 1;
            return Ok(None);
        }
        Reply::Stopped => {
            *out.failed.entry("分支已停".into()).or_default() += 1;
            return Ok(None);
        }
    };
    if !whole {
        *out.failed.entry("写到上限被截断".into()).or_default() += 1;
    }
    if !good {
        out.bad_format += 1;
        *out.failed
            .entry("格式坏，重问仍坏，记缺口".into())
            .or_default() += 1;
        return Ok(None);
    }
    // 截断的那一份可能读不全，能读出来就用。
    Ok(parse(&text))
}

fn keep(book: &Book, raw: &[RawFinding], out: &mut RunOutput) -> Vec<Finding> {
    let mut kept = Vec::new();
    for one in raw {
        match book.finding(one) {
            Some(finding) => kept.push(finding),
            None => out.ungrounded += 1,
        }
    }
    kept
}

#[derive(Default)]
struct State {
    /// 每次读块的发现分开放，合并时按份分组。
    batches: Vec<Vec<Finding>>,
    notes: Vec<String>,
    facts: Vec<Fact>,
    candidates: Vec<[(usize, String); 2]>,
}

impl State {
    fn findings(&self) -> Vec<Finding> {
        self.batches.concat()
    }
}

fn job(step: &Step, target: String, text: String, windows: Vec<String>) -> Result<Job> {
    Ok(Job {
        kind: step.prompt.replace('_', "-"),
        target,
        fixed: prompt(&step.prompt)?.to_owned(),
        text,
        windows,
        skills: Vec::new(),
        upstream: None,
        vote: 1,
    })
}

async fn window_step(
    engine: &mut Engine,
    book: &Book<'_>,
    step: &Step,
    tag: &str,
    extras: &Extras,
    state: &mut State,
    out: &mut RunOutput,
) -> Result<()> {
    let attached: &[(String, String)] = match step.attach.as_str() {
        "rules" => &extras.rules,
        "skills" => &extras.skills,
        _ => &[],
    };
    if !step.attach.is_empty() && attached.is_empty() {
        return Err(crate::Error::new(
            "LAB_NO_ATTACHMENT",
            "这个配方要带规则或检查项，没有给",
            "用 --rules 或 --skills 给文件",
        ));
    }
    let ledger = step.ledger.then(|| {
        let facts: String = state
            .facts
            .iter()
            .map(|f| {
                let at = f.paragraph;
                format!("[{at}] {} {}：{}\n", f.subject, f.attribute, f.value)
            })
            .collect();
        format!("【账本】\n{}\n{facts}", state.notes.join("\n"))
    });
    // 超出的另分一批，一条不丢。
    let groups: Vec<&[(String, String)]> = if attached.is_empty() {
        vec![&[]]
    } else {
        attached.chunks(step.per_request.max(1)).collect()
    };
    let mut handover = String::new();
    for (i, range) in chunks(book.paragraphs, step.size).into_iter().enumerate() {
        let body = numbered(book.paragraphs, range);
        for (b, group) in groups.iter().enumerate() {
            let mut text = ledger.clone().unwrap_or_default();
            if step.carry && !handover.is_empty() {
                text += &format!("【交接单】\n{handover}\n");
            }
            if !group.is_empty() {
                let title = if step.attach == "rules" {
                    "规则"
                } else {
                    "检查项"
                };
                text += &format!("【{title}】\n");
                for (id, body) in *group {
                    text += &format!("- {id}：{body}\n");
                }
            }
            text += &format!("【正文】\n{body}");
            let mut one = job(step, format!("{tag}.w{i}.b{b}"), text, vec![body.clone()])?;
            if step.attach == "skills" {
                one.skills = group.iter().map(|(id, _)| id.clone()).collect();
            }
            if step.carry && !handover.is_empty() {
                one.upstream = Some(handover.clone());
            }
            // 建账那一步要的是记录和事实。
            let wanted = if step.prompt == "build_ledger" {
                "记录"
            } else {
                "发现"
            };
            let Some(answered) = ask(engine, one, wanted, out).await? else {
                state.batches.push(Vec::new());
                continue;
            };
            state.batches.push(keep(book, &answered.found, out));
            state.facts.extend(answered.facts);
            if let Some(note) = answered.note {
                handover = note
                    .as_str()
                    .map_or_else(|| note.to_string(), str::to_owned);
                state.notes.push(handover.clone());
            }
        }
    }
    Ok(())
}

async fn group_step(
    engine: &mut Engine,
    book: &Book<'_>,
    step: &Step,
    tag: &str,
    state: &mut State,
    out: &mut RunOutput,
) -> Result<()> {
    let size = step.size.max(2);
    let mut round = 0;
    let mut batches = std::mem::take(&mut state.batches);
    while batches.len() > 1 {
        let mut next = Vec::new();
        for (i, group) in batches.chunks(size).enumerate() {
            let held = group.concat();
            if held.is_empty() {
                next.push(held);
                continue;
            }
            let listed: Vec<Value> = held.iter().map(|one| book.show(one)).collect();
            let text = serde_json::json!({ "发现": listed }).to_string();
            let one = job(
                step,
                format!("{tag}.r{round}.g{i}"),
                text.clone(),
                vec![text],
            )?;
            // 合并没成就原样往上传，不许因此丢掉发现。
            next.push(match ask(engine, one, "发现", out).await? {
                Some(answered) => keep(book, &answered.found, out),
                None => held,
            });
        }
        batches = next;
        round += 1;
    }
    state.batches = batches;
    Ok(())
}

/// 同一主体同一属性，说法和第一条不同的，各成一组候选。
fn reconcile(state: &mut State) {
    let mut seen: BTreeMap<(&str, &str), Vec<&Fact>> = BTreeMap::new();
    for fact in &state.facts {
        let known = seen
            .entry((fact.subject.trim(), fact.attribute.trim()))
            .or_default();
        if known
            .iter()
            .all(|one| one.value.trim() != fact.value.trim())
        {
            known.push(fact);
        }
    }
    for facts in seen.values() {
        for other in facts.iter().skip(1) {
            state.candidates.push([
                (facts[0].paragraph, facts[0].quote.clone()),
                (other.paragraph, other.quote.clone()),
            ]);
        }
    }
}

async fn verify_step(
    engine: &mut Engine,
    book: &Book<'_>,
    materials: &Materials,
    step: &Step,
    tag: &str,
    state: &mut State,
    out: &mut RunOutput,
) -> Result<()> {
    // 两端都是段下标。
    let mut pairs: BTreeSet<(usize, usize)> = BTreeSet::new();
    // 清单来源：跨章埋错和带依据的陷阱，每条依据各成一对。
    let mut others = Vec::new();
    if step.source == "list" {
        for item in &materials.items {
            if item.book == book.book && item.variant == book.variant && (item.cross || item.trap) {
                for other in &item.evidence {
                    pairs.insert((item.place.paragraph, other.paragraph));
                }
            }
        }
    } else {
        for finding in state.findings() {
            match finding.other {
                Some((other, _, _)) => {
                    pairs.insert((finding.paragraph, other));
                }
                None => others.push(finding),
            }
        }
        for [a, b] in &state.candidates {
            if let (Some(a), Some(b)) = (book.locate(a.0, &a.1, None), book.locate(b.0, &b.1, None))
            {
                pairs.insert((a.0, b.0));
            }
        }
    }
    let mut found = others;
    for (i, (a, b)) in pairs.into_iter().enumerate() {
        if a >= book.paragraphs.len() || b >= book.paragraphs.len() {
            continue;
        }
        let ends = [
            numbered(book.paragraphs, a..a + 1),
            numbered(book.paragraphs, b..b + 1),
        ];
        if !step.separate {
            let text = format!("【第一处】\n{}【第二处】\n{}", ends[0], ends[1]);
            let one = job(step, format!("{tag}.p{i}"), text, ends.to_vec())?;
            if let Some(answered) = ask(engine, one, "发现", out).await? {
                found.extend(keep(book, &answered.found, out));
            }
            continue;
        }
        let mut sides = Vec::new();
        for (end, passage) in ends.iter().enumerate() {
            let one = job(
                step,
                format!("{tag}.p{i}.e{end}"),
                passage.clone(),
                vec![passage.clone()],
            )?;
            sides.push(
                ask(engine, one, "事实", out)
                    .await?
                    .map_or(Vec::new(), |answered| answered.facts),
            );
        }
        let differ = sides[0].iter().find_map(|x| {
            sides[1]
                .iter()
                .find(|y| {
                    x.subject.trim() == y.subject.trim()
                        && x.attribute.trim() == y.attribute.trim()
                        && x.value.trim() != y.value.trim()
                })
                .map(|y| (x, y))
        });
        if let Some((x, y)) = differ {
            let raw = RawFinding {
                paragraph: x.paragraph,
                quote: x.quote.clone(),
                replacement: None,
                action: "应改".into(),
                category: "F".into(),
                confidence: "中".into(),
                other: Some(RawPlace {
                    paragraph: y.paragraph,
                    quote: y.quote.clone(),
                }),
            };
            found.extend(keep(book, &[raw], out));
        }
    }
    state.batches = vec![found];
    Ok(())
}

async fn unsure_step(
    engine: &mut Engine,
    book: &Book<'_>,
    step: &Step,
    tag: &str,
    state: &mut State,
    out: &mut RunOutput,
) -> Result<()> {
    let votes = step.size.max(1) as u32;
    let mut kept = Vec::new();
    for finding in state.findings() {
        if !finding.unsure {
            kept.push(finding);
            continue;
        }
        let passage = numbered(book.paragraphs, finding.paragraph..finding.paragraph + 1);
        let text = format!("【原文】\n{passage}【疑问】\n{}", book.show(&finding));
        let (mut yes, mut asked, mut lost) = (1, 1, false);
        // 过半定了就不再问。
        while asked < votes && yes * 2 <= votes && (asked - yes) * 2 < votes {
            let mut one = job(
                step,
                format!("{tag}.{}", finding.id),
                text.clone(),
                vec![passage.clone()],
            )?;
            asked += 1;
            one.vote = asked;
            match ask(engine, one, "发现", out).await? {
                Some(answered) => yes += u32::from(!answered.found.is_empty()),
                None => lost = true,
            }
        }
        // 票没问齐时保留原发现，不能因为没问到就当没有。
        if lost || yes * 2 > votes {
            kept.push(finding);
        }
    }
    state.batches = vec![kept];
    Ok(())
}

/// 是非题按“是”的占比，直接给档按固定分值取平均。
pub(crate) fn mark(marks: &[Value]) -> Option<f64> {
    let points: Vec<f64> = marks
        .iter()
        .filter_map(|one| match (one["答"].as_str(), one["档"].as_str()) {
            (Some("是"), _) => Some(100.0),
            (Some("否"), _) => Some(0.0),
            (_, Some("优")) => Some(90.0),
            (_, Some("良")) => Some(75.0),
            (_, Some("中")) => Some(60.0),
            (_, Some("差")) => Some(40.0),
            _ => None,
        })
        .collect();
    (!points.is_empty()).then(|| points.iter().sum::<f64>() / points.len() as f64)
}

pub async fn run_once(
    engine: &mut Engine,
    recipe: &Recipe,
    materials: &Materials,
    extras: &Extras,
) -> Result<RunOutput> {
    let mut out = RunOutput::default();
    for ((book, variant), paragraphs) in &materials.books {
        let book = Book {
            book,
            variant,
            paragraphs,
        };
        let mut state = State::default();
        for (n, step) in recipe.steps.iter().enumerate() {
            let tag = format!("{}.{}.s{n}", book.book, book.variant);
            let (engine, state, out) = (&mut *engine, &mut state, &mut out);
            match step.unit {
                Unit::Window if step.prompt.starts_with("score_") => {
                    let body = numbered(book.paragraphs, 0..book.paragraphs.len());
                    let one = job(step, tag, body.clone(), vec![body])?;
                    let answered = ask(engine, one, "评分", out).await?;
                    if let Some(score) = answered.and_then(|a| mark(&a.marks)) {
                        out.scores
                            .insert(format!("{}.{}", book.book, book.variant), score);
                    }
                }
                Unit::Window => {
                    window_step(engine, &book, step, &tag, extras, state, out).await?;
                }
                Unit::Group => group_step(engine, &book, step, &tag, state, out).await?,
                Unit::Reconcile => reconcile(state),
                Unit::Digest => {
                    let groups: String = state
                        .candidates
                        .iter()
                        .map(|[a, b]| format!("[{}] {} ↔ [{}] {}\n", a.0, a.1, b.0, b.1))
                        .collect();
                    let text = format!(
                        "【章节记录】\n{}\n【疑难组】\n{groups}",
                        state.notes.join("\n")
                    );
                    let one = job(step, tag, text.clone(), vec![text])?;
                    let answered = ask(engine, one, "记录", out).await?;
                    if let Some(note) = answered.and_then(|a| a.note) {
                        state.notes.push(note.to_string());
                    }
                }
                Unit::Verify => {
                    verify_step(engine, &book, materials, step, &tag, state, out).await?;
                }
                Unit::Unsure => unsure_step(engine, &book, step, &tag, state, out).await?,
                Unit::Update | Unit::Judge => {
                    return Err(crate::Error::new(
                        "LAB_WRONG_COMMAND",
                        "这个配方不能用 run 跑",
                        "改用 update 或 judge 子命令",
                    ));
                }
            }
        }
        out.findings.extend(state.findings());
    }
    Ok(out)
}

/// 待判池的一条：出处已经去掉。
#[derive(serde::Serialize, Deserialize)]
pub struct PoolEntry {
    pub id: String,
    pub paragraph_text: String,
    pub quote: String,
    pub category: String,
    /// 配到了埋错，问“是不是这处”。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub known: Option<String>,
}

/// 裁判结论的键：是否同一处和待判归类是两回事，分开存。
pub fn judgment_key(id: &str, said: &str) -> String {
    if matches!(said, "是" | "否" | "说不准") {
        id.to_owned()
    } else {
        format!("pool:{id}")
    }
}

/// 让模型判待判池。一次 20 条。
pub async fn judge(engine: &mut Engine, pool: &[PoolEntry]) -> Result<Judgments> {
    let recipe = crate::recipe::find("judge")?;
    let step = &recipe.steps[0];
    let mut out = RunOutput::default();
    let mut said = Judgments::new();
    for (i, group) in pool.chunks(20).enumerate() {
        let text: String = group
            .iter()
            .map(|one| {
                let known = one
                    .known
                    .as_ref()
                    .map_or(String::new(), |known| format!("已知的错：{known}\n"));
                format!(
                    "编号：{}\n原文段落：{}\n意见指向：{}（类别 {}）\n{known}\n",
                    one.id, one.paragraph_text, one.quote, one.category
                )
            })
            .collect();
        let one = job(step, format!("judge.{i}"), text.clone(), vec![text])?;
        let Some(answered) = ask(engine, one, "判定", &mut out).await? else {
            continue;
        };
        for verdict in answered.verdicts {
            if let (Some(id), Some(value)) = (
                verdict[fields::ID_IN_ANSWER].as_str(),
                verdict["结论"].as_str(),
            ) && group.iter().any(|one| one.id == id)
                && ["是", "否", "说不准", "真问题", "误报", "可改可不改"].contains(&value)
            {
                said.insert(judgment_key(id, value), value.to_owned());
            }
        }
    }
    Ok(said)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_cover_every_paragraph_once() {
        let paragraphs: Vec<String> = ["一二三", "四五", "六七八九十甲", "乙"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(chunks(&paragraphs, 5), [0..2, 2..3, 3..4]);
        assert!(chunks(&[], 5).is_empty());
    }

    #[test]
    fn answers_with_chatter_still_parse() {
        let answered =
            parse("好的\n```json\n{\"发现\":[{\"段\":1,\"引文\":\"甲\"}]}\n```").unwrap();
        assert_eq!(answered.found.len(), 1);
        assert!(parse("没有").is_none());
    }

    #[test]
    fn program_computes_the_score() {
        let marks = [
            serde_json::json!({"答": "是"}),
            serde_json::json!({"答": "否"}),
        ];
        assert_eq!(mark(&marks), Some(50.0));
        assert_eq!(mark(&[]), None);
    }
}
