//! 照配方跑一遍。这里只管组请求和收结果，发不发由 [`crate::engine`] 定。

use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

use ai7_text::{Grounding, QuoteForm, QuoteMatch, find_quote, ground_quote};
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

/// 带着审阅标准审的，拿不准是当时的写法还是错字就写这个。
pub const CHECK_SOURCE: &str = "待对底本";
/// 带短标准审的，照报但在“说明”里注明这几个字。
const MAYBE_PERIOD: &str = "当时写法";

/// 规则和检查技能：(编号, 正文)。
#[derive(Default)]
pub struct Extras {
    pub rules: Vec<(String, String)>,
    pub skills: Vec<(String, String)>,
    /// 加票的试验接着这些发现往下问，不重读一遍正文。
    pub given: Option<Vec<Finding>>,
    /// 每本书的审阅标准，已经写成给模型看的样子。
    pub standards: BTreeMap<String, String>,
    /// 截短的那一份。
    pub short: BTreeMap<String, String>,
}

#[derive(Debug, Default, serde::Serialize, Deserialize)]
pub struct RunOutput {
    pub findings: Vec<Finding>,
    /// 引文在原稿上核不到的条数。
    pub ungrounded: u64,
    /// 每条引文是怎样对上或没对上的，用来定宽松核对该放过哪些差异。
    #[serde(default)]
    pub quotes: BTreeMap<String, u64>,
    /// 交稿读不懂的次数。
    pub bad_format: u64,
    /// 没拿到完整结果的请求，按原因数。
    pub failed: BTreeMap<String, u64>,
    /// 打分配方：书和版本到分数。
    pub scores: BTreeMap<String, f64>,
    /// 交稿类配方：书和版本到整篇交稿。只留在工作目录里。
    #[serde(default)]
    pub drafts: BTreeMap<String, String>,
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
    #[serde(default, rename = "复核")]
    pub checks: Vec<Value>,
    /// 夹在里面读不懂、丢开的条数。
    #[serde(skip)]
    pub unreadable: u64,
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
    #[serde(default, rename = "说明")]
    remark: Value,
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
/// 一条写坏了只丢那一条，不能连累同一份里别的。
pub(crate) fn parse(text: &str) -> Option<Answered> {
    let mut value = body(text)?;
    let mut unreadable = 0;
    let mut sift = |name: &str, fits: fn(&Value) -> bool| {
        if let Some(list) = value.get_mut(name).and_then(Value::as_array_mut) {
            let before = list.len();
            list.retain(fits);
            unreadable += (before - list.len()) as u64;
        }
    };
    sift("发现", |one| RawFinding::deserialize(one).is_ok());
    sift("事实", |one| Fact::deserialize(one).is_ok());
    let answered: Answered = serde_json::from_value(value).ok()?;
    Some(Answered {
        unreadable,
        ..answered
    })
}

fn body(text: &str) -> Option<Value> {
    let (from, to) = (text.find('{')?, text.rfind('}')?);
    let value: Value = serde_json::from_str(text.get(from..=to)?).ok()?;
    value.is_object().then_some(value)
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
    // 空段没有可审的，不送。
    range
        .filter(|&i| !paragraphs[i].trim().is_empty())
        .map(|i| format!("[{}] {}\n", i + SHOWN_FIRST, paragraphs[i]))
        .collect()
}

struct Book<'a> {
    book: &'a str,
    variant: &'a str,
    paragraphs: &'a [String],
    spans: &'a [Range<usize>],
}

impl Book<'_> {
    /// 在要读的那几段里凑块，不跨过没选的章。
    fn chunks(&self, size: usize) -> Vec<Range<usize>> {
        let within = |span: &Range<usize>| {
            let start = span.start;
            chunks(&self.paragraphs[span.clone()], size)
                .into_iter()
                .map(move |one| one.start + start..one.end + start)
        };
        self.spans.iter().flat_map(within).collect()
    }

    /// 这条引文是怎样对上的。
    fn quote_form(&self, raw: &RawFinding) -> &'static str {
        let paragraph = raw
            .paragraph
            .checked_sub(SHOWN_FIRST)
            .and_then(|index| self.paragraphs.get(index));
        let grounded =
            paragraph.map(|text| ground_quote(text, &raw.quote, raw.replacement.as_deref()));
        match grounded {
            Some(Grounding::Found { form, .. }) => match form {
                QuoteForm::Verbatim => "逐字",
                QuoteForm::Loose => "宽松",
            },
            Some(Grounding::NotUnique(_)) => "段内不唯一",
            Some(Grounding::Clash) => "走样处正要改",
            Some(Grounding::Missing) | None => {
                let elsewhere = !raw.quote.is_empty()
                    && self
                        .paragraphs
                        .iter()
                        .any(|text| find_quote(text, &raw.quote) != QuoteMatch::Missing);
                if elsewhere {
                    "段号写错"
                } else {
                    "全书都没有"
                }
            }
        }
    }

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
        let check_source = raw.action == CHECK_SOURCE
            || raw
                .remark
                .as_str()
                .is_some_and(|said| said.contains(MAYBE_PERIOD));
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
            must_fix: raw.action != "提醒" && !check_source,
            check_source,
            unsure: raw.confidence == "低",
            confidence: if ["高", "中", "低"].contains(&raw.confidence.as_str()) {
                raw.confidence.clone()
            } else {
                String::new()
            },
            quote: raw.quote.clone(),
            replacement: raw.replacement.clone().unwrap_or_default(),
        };
        finding.make_id();
        Some(finding)
    }

    /// 交去复核的一条。不带原来报的处理和把握，免得跟着它答。
    fn asked(&self, number: usize, finding: &Finding) -> Value {
        let mut said = serde_json::json!({
            "编号": number,
            "段": finding.paragraph + SHOWN_FIRST,
            "引文": finding.quote,
            "类别": finding.category,
        });
        if !finding.replacement.is_empty() {
            said["改为"] = finding.replacement.clone().into();
        }
        if let Some((at, start, end)) = finding.other {
            // 位置按 UTF-16 数。
            let units: Vec<u16> = self.paragraphs[at].encode_utf16().collect();
            let quote = units.get(start as usize..end as usize).unwrap_or_default();
            said["另一处"] = serde_json::json!({"段": at + SHOWN_FIRST, "引文": String::from_utf16_lossy(quote)});
        }
        said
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

/// 交稿里得有要的那一项，而且不是每一条都读不懂，不然算格式坏。
pub(crate) fn readable(text: &str, wanted: &str) -> bool {
    let Some((asked, answered)) = body(text).zip(parse(text)) else {
        return false;
    };
    let kept = match wanted {
        "发现" => answered.found.len(),
        "事实" => answered.facts.len(),
        _ => return !asked[wanted].is_null(),
    };
    asked[wanted]
        .as_array()
        .is_some_and(|list| list.is_empty() || kept > 0)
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
    let answered = parse(&text);
    let unreadable = answered.as_ref().map_or(0, |one| one.unreadable);
    if unreadable > 0 {
        *out.quotes.entry("条目读不懂".into()).or_default() += unreadable;
    }
    Ok(answered)
}

fn keep(book: &Book, raw: &[RawFinding], out: &mut RunOutput) -> Vec<Finding> {
    let mut kept = Vec::new();
    for one in raw {
        *out.quotes.entry(book.quote_form(one).into()).or_default() += 1;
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

fn ledger_text(step: &Step, state: &State) -> Option<String> {
    step.ledger.then(|| {
        let facts: String = state
            .facts
            .iter()
            .map(|f| {
                let at = f.paragraph;
                format!("[{at}] {} {}：{}\n", f.subject, f.attribute, f.value)
            })
            .collect();
        format!("【账本】\n{}\n{facts}", state.notes.join("\n"))
    })
}

/// 写成文的交稿：精编、报告、文章、专项。交回的是文字，不是 JSON。
async fn draft_step(
    engine: &mut Engine,
    book: &Book<'_>,
    step: &Step,
    tag: &str,
    state: &State,
    out: &mut RunOutput,
) -> Result<()> {
    let ledger = ledger_text(step, state).unwrap_or_default();
    let mut whole = Vec::new();
    for (i, range) in book.chunks(step.size).into_iter().enumerate() {
        let body = book.paragraphs[range].join("\n");
        let mut one = job(
            step,
            format!("{tag}.w{i}"),
            format!("{ledger}【正文】\n{body}"),
            vec![body],
        )?;
        // 两种做法的交稿要求是同一份文件，只有前面的做法不同。
        one.fixed = format!("{}\n{}", one.fixed, prompt(&step.deliver)?);
        match engine.call(&one).await? {
            Reply::Text(text) | Reply::Reused(text) => whole.push(text),
            Reply::Truncated(_) => {
                *out.failed.entry("写到上限被截断".into()).or_default() += 1;
                return Ok(());
            }
            other => {
                let why = match other {
                    Reply::Failed(why) => why,
                    Reply::Suspended => "上次结果不明，挂起",
                    _ => "分支已停",
                };
                *out.failed.entry(why.into()).or_default() += 1;
                return Ok(());
            }
        }
    }
    // 少一块就不成稿，当作缺稿。
    out.drafts
        .insert(format!("{}.{}", book.book, book.variant), whole.join("\n"));
    Ok(())
}

/// 这本书的审阅标准，照配方要整份的还是截短的。
fn standard_for<'a>(extras: &'a Extras, book: &Book<'_>, step: &Step) -> Result<&'a str> {
    let held = if step.attach == "standard-short" {
        &extras.short
    } else {
        &extras.standards
    };
    held.get(book.book).map(String::as_str).ok_or_else(|| {
        crate::Error::new(
            "LAB_NO_STANDARD",
            format!("{} 还没有定审阅标准", book.book),
            "先跑 standard，再用 --standards 给它写出的文件",
        )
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
    let usage = match step.attach.as_str() {
        "standard" => Some("standard_use"),
        "standard-short" => Some("standard_short"),
        _ => None,
    };
    let standard = match usage {
        Some(usage) => {
            let held = standard_for(extras, book, step)?;
            format!("{held}\n{}\n", prompt(usage)?.trim())
        }
        None => String::new(),
    };
    if !step.attach.is_empty() && standard.is_empty() && attached.is_empty() {
        return Err(crate::Error::new(
            "LAB_NO_ATTACHMENT",
            "这个配方要带规则或检查项，没有给",
            "用 --rules 或 --skills 给文件",
        ));
    }
    let ledger = ledger_text(step, state);
    // 超出的另分一批，一条不丢。
    let groups: Vec<&[(String, String)]> = if attached.is_empty() {
        vec![&[]]
    } else {
        attached.chunks(step.per_request.max(1)).collect()
    };
    let mut handover = String::new();
    for (i, range) in book.chunks(step.size).into_iter().enumerate() {
        let body = numbered(book.paragraphs, range);
        for (b, group) in groups.iter().enumerate() {
            let mut text = standard.clone() + ledger.as_deref().unwrap_or_default();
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
        // 陷阱在各版本里一字不差，只在第一版问一次。
        let first = materials.books.keys().find(|(name, _)| name == book.book);
        let first = first.is_some_and(|(_, variant)| variant == book.variant);
        for item in &materials.items {
            if item.book == book.book
                && item.variant == book.variant
                && (item.cross || item.trap && first)
            {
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
                remark: Value::Null,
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
    if step.source == "given" && state.batches.is_empty() {
        return Err(crate::Error::new(
            "LAB_NO_ATTACHMENT",
            "这个配方接着别的试验往下问，没有给那一次的结果",
            "用 --from 给 result-….json",
        ));
    }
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

/// 照审阅标准复核已有的发现：合乎标准的去掉，待对底本的单列，没答上来的照旧留着。
async fn check_step(
    engine: &mut Engine,
    book: &Book<'_>,
    step: &Step,
    tag: &str,
    extras: &Extras,
    state: &mut State,
    out: &mut RunOutput,
) -> Result<()> {
    if state.batches.is_empty() {
        return Err(crate::Error::new(
            "LAB_NO_ATTACHMENT",
            "这个配方接着别的试验往下问，没有给那一次的结果",
            "用 --from 给 result-….json",
        ));
    }
    let asked = |one: &Finding| {
        step.only.is_empty() || !one.category.is_empty() && step.only.contains(&one.category)
    };
    let (mut waiting, mut kept): (Vec<Finding>, Vec<Finding>) =
        state.findings().into_iter().partition(asked);
    waiting.sort_by_key(|one| (one.paragraph, one.start));
    let standard = standard_for(extras, book, step)?;
    for (i, group) in waiting.chunks(step.size.max(1)).enumerate() {
        let mut shown = BTreeSet::new();
        for one in group {
            shown.insert(one.paragraph);
            shown.extend(one.other.map(|(at, _, _)| at));
        }
        let passages: String = shown
            .into_iter()
            .map(|at| numbered(book.paragraphs, at..at + 1))
            .collect();
        let listed: String = group
            .iter()
            .enumerate()
            .map(|(n, one)| format!("{}\n", book.asked(n + 1, one)))
            .collect();
        let text = format!("{standard}\n【原文】\n{passages}【意见】\n{listed}");
        let one = job(step, format!("{tag}.c{i}"), text, vec![passages])?;
        let checks = ask(engine, one, "复核", out)
            .await?
            .map(|answered| answered.checks)
            .unwrap_or_default();
        for (n, finding) in group.iter().enumerate() {
            let number = (n + 1).to_string();
            let said = checks
                .iter()
                .find(|one| one["编号"].to_string().trim_matches('"') == number)
                .and_then(|one| one["结论"].as_str());
            let mut finding = finding.clone();
            let (counted, stays) = match said {
                Some("真错") => ("复核·真错", true),
                Some("合乎本书标准") => ("复核·合乎本书标准", false),
                Some(CHECK_SOURCE) => {
                    finding.check_source = true;
                    finding.must_fix = false;
                    ("复核·待对底本", true)
                }
                _ => ("复核·没答，照旧保留", true),
            };
            *out.quotes.entry(counted.into()).or_default() += 1;
            if stays {
                kept.push(finding);
            }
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
        let spans = &materials.spans[&(book.clone(), variant.clone())];
        if spans.is_empty() {
            continue;
        }
        let book = Book {
            book,
            variant,
            paragraphs,
            spans,
        };
        let mut state = State::default();
        if let Some(given) = &extras.given {
            let mine = |one: &&Finding| one.book == book.book && one.variant == book.variant;
            state.batches = vec![given.iter().filter(mine).cloned().collect()];
        }
        for (n, step) in recipe.steps.iter().enumerate() {
            let tag = format!("{}.{}.s{n}", book.book, book.variant);
            let (engine, state, out) = (&mut *engine, &mut state, &mut out);
            match step.unit {
                Unit::Window if step.prompt.starts_with("score_") => {
                    let body = numbered(book.paragraphs, 0..book.paragraphs.len());
                    let one = job(step, tag, body.clone(), vec![body])?;
                    let answered = ask(engine, one, "评分", out).await?;
                    let marks = answered.map(|a| a.marks).unwrap_or_default();
                    // 是非题附的依据也要核得到。
                    for one in &marks {
                        if let Some(quote) = one["引文"].as_str() {
                            let at = one["段"].as_u64().unwrap_or(0) as usize;
                            let held = book.locate(at, quote, None).is_some();
                            let said = if held {
                                "评分依据核到"
                            } else {
                                "评分依据核不到"
                            };
                            *out.quotes.entry(said.into()).or_default() += 1;
                        }
                    }
                    if let Some(score) = mark(&marks) {
                        out.scores
                            .insert(format!("{}.{}", book.book, book.variant), score);
                    }
                }
                Unit::Window => {
                    window_step(engine, &book, step, &tag, extras, state, out).await?;
                }
                Unit::Draft => draft_step(engine, &book, step, &tag, state, out).await?,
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
                Unit::Check => {
                    check_step(engine, &book, step, &tag, extras, state, out).await?;
                }
                Unit::Update | Unit::Judge | Unit::Standard => {
                    return Err(crate::Error::new(
                        "LAB_WRONG_COMMAND",
                        "这个配方不能用 run 跑",
                        "改用 update、judge 或 standard 子命令",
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
    /// 说的是两处矛盾时，另一处所在的整段；只看一段判不了。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub other_text: String,
    pub quote: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub replacement: String,
    pub category: String,
    /// 配到了埋错，问“是不是这处”。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub known: Option<String>,
    /// 这本书的审阅标准。一次请求里相同的只写一遍。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub standard: String,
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
        // 标准列在开头，条目只写用哪一份。
        let mut standards: Vec<&str> = group.iter().map(|one| one.standard.as_str()).collect();
        standards.sort_unstable();
        standards.dedup();
        standards.retain(|one| !one.is_empty());
        let mut text: String = standards
            .iter()
            .enumerate()
            .map(|(n, one)| format!("【标准 {}】\n{one}\n", n + 1))
            .collect();
        let entries = group.iter().map(|one| {
            let at = standards.iter().position(|held| *held == one.standard);
            let which = at.map_or(String::new(), |n| format!("适用标准：{}\n", n + 1));
            let known = one
                .known
                .as_ref()
                .map_or(String::new(), |known| format!("已知的错：{known}\n"));
            let line = |name: &str, text: &str| {
                if text.is_empty() {
                    String::new()
                } else {
                    format!("{name}：{text}\n")
                }
            };
            format!(
                "编号：{}\n{which}原文段落：{}\n{}意见指向：{}（类别 {}）\n{}{known}\n",
                one.id,
                one.paragraph_text,
                line("与之矛盾的另一段", &one.other_text),
                one.quote,
                one.category,
                line("建议改为", &one.replacement),
            )
        });
        text.extend(entries);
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
    fn one_unreadable_entry_does_not_sink_the_rest() {
        let ledger = r#"{"记录":"要点","事实":[
            {"段":1,"主体":"他","属性":"年龄","值":"三十","引文":"三十岁"},
            {"段":"二","主体":"他"}],"发现":["段1与段2对不上"]}"#;
        assert!(readable(ledger, "记录"));
        let answered = parse(ledger).unwrap();
        assert_eq!((answered.facts.len(), answered.found.len()), (1, 0));
        assert_eq!(answered.unreadable, 2);
        // 要的就是发现，却一条都读不懂，还是格式坏。
        assert!(!readable(ledger, "发现"));
        assert!(readable(r#"{"发现":[]}"#, "发现"));
        assert!(!readable(r#"{"发现":"没有"}"#, "发现"));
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
