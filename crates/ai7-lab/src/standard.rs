//! 审阅标准随作品定（FR-REF-065–069）。开工前由模型看正文判断这本书该用哪一档，直接采用，不请人改；
//! 再比同一批块带标准和不带标准，看误报少多少、找回掉不掉、有没有真错被当成时代用法放过。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

use ai7_model::vault::Vault;
use ai7_text::{Grounding, ground_quote};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    Error, Result,
    cli::{Args, engine, level, pin_group, usage},
    engine::{Engine, Job, Reply},
    fields::SHOWN_FIRST,
    materials::{ERAS, Item, Materials, era},
    recipe,
    report::{self, Metric, Plan, RunResult, UNKNOWN, metric},
    run::readable,
    score::{Finding, Judgments, Scored, score},
    stats::{Paired, cluster_bootstrap, exact_interval, mcnemar_exact},
};

/// 从宽到严。
const LEVELS: [&str; 3] = ["原貌保留", "轻度规范", "当代标准"];
/// 合乎当时写法、按今天的规范容易误报的三类陷阱。
const PERIOD: [&str; 3] = ["旧时用字", "方言口语", "文言专名"];
/// 用字、漏多字、标点、语法：审阅标准管得着的四类。
pub(crate) const WORDING: [&str; 4] = ["A", "B", "C", "D"];
/// 开头连着取这么多字，再在全书里均匀取这么多处，每处取这么多字。
const OPENING: usize = 800;
const PLACES: usize = 12;
const EACH: usize = 250;
/// 截短的标准最多这么多字。
const SHORT: usize = 150;

/// 一本书的来历，写在 `trials/standard-books.json`。`expect` 只用来对答案，不给模型看。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Known {
    title: String,
    author: String,
    genre: String,
    /// 隐去书名作者那一遍，正文里还要盖掉的字样。
    #[serde(default)]
    mask: Vec<String>,
    expect: String,
}

/// 判断出来的标准。带正文引文，只放在工作目录里。
#[derive(Serialize, Deserialize)]
pub struct Determined {
    pub book: String,
    /// 给没给书名作者。
    pub named: bool,
    /// 模型的原话。没拿到时是空值。
    pub said: Value,
}

impl Determined {
    fn level(&self) -> Option<&'static str> {
        let said = self.said["规范程度"].as_str()?;
        LEVELS.into_iter().find(|one| *one == said.trim())
    }

    fn allowed(&self) -> Vec<&str> {
        let listed = self.said["容许的写法"].as_array();
        listed
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect()
    }

    /// 写成给审阅和裁判看的样子。依据不带，免得把引文当成审过的。
    fn shown(&self) -> Option<String> {
        let said = |name: &str| self.said[name].as_str().unwrap_or("没写").to_owned();
        let list = |name: &str| -> String {
            let listed = self.said[name].as_array();
            let each = listed.into_iter().flatten().filter_map(Value::as_str);
            each.map(|one| format!("- {one}\n")).collect()
        };
        let parts: String = self.said["分部分"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|one| Some((one["部分"].as_str()?, one["规范程度"].as_str()?)))
            .map(|(part, level)| format!("- {part}：{level}\n"))
            .collect();
        let mut text = format!(
            "【本书标准】\n规范程度：{}\n写作年代：{}；故事年代：{}\n文体语体：{}\n",
            self.level()?,
            said("写作年代"),
            said("故事年代"),
            said("文体语体"),
        );
        for (title, body) in [
            ("各部分不同", parts),
            ("容许的写法", list("容许的写法")),
            ("从严的项", list("从严的项")),
        ] {
            if !body.is_empty() {
                text += &format!("{title}：\n{body}");
            }
        }
        Some(text)
    }

    /// 截短的一份：档位、写作年代、前五条容许的写法，不超过 [`SHORT`] 字。例子和说明不带。
    fn short(&self) -> Option<String> {
        let mut text = format!("【本书标准】{}。", self.level()?);
        if let Some(year) = self.said["写作年代"].as_str() {
            text += &format!("写作年代：{}。", head(year));
        }
        let mut listed = String::new();
        for one in self.allowed().into_iter().take(5) {
            let next = format!(
                "{}{}",
                if listed.is_empty() {
                    "容许："
                } else {
                    "；"
                },
                head(one)
            );
            // 最后要留一个句号。
            if (text.chars().count() + listed.chars().count() + next.chars().count()) < SHORT {
                listed += &next;
            }
        }
        if !listed.is_empty() {
            text += &format!("{listed}。");
        }
        Some(text)
    }
}

/// 引号外第一个逗号、括号或句号以前的那一截。
fn head(text: &str) -> &str {
    let mut depth = 0;
    for (at, c) in text.char_indices() {
        match c {
            '“' | '‘' | '「' | '『' => depth += 1,
            '”' | '’' | '」' | '』' => depth -= 1,
            '，' | '（' | '。' | '；' if depth <= 0 && at > 0 => return &text[..at],
            _ => {}
        }
    }
    text
}

/// 每本书一份，写成给模型看的样子。
pub(crate) type Shown = BTreeMap<String, String>;

/// 读判断结果，只要给了书名作者的那一遍：整份的和截短的。没判断出来的书不在里面，审阅会停下。
pub(crate) fn read(path: &str) -> Result<(Shown, Shown)> {
    let all = read_all(Path::new(path))?;
    let each = |show: fn(&Determined) -> Option<String>| -> Shown {
        all.iter()
            .filter(|one| one.named)
            .filter_map(|one| Some((one.book.clone(), show(one)?)))
            .collect()
    };
    Ok((each(Determined::shown), each(Determined::short)))
}

fn read_all(path: &Path) -> Result<Vec<Determined>> {
    let text = fs::read_to_string(path).map_err(|error| Error::io("读审阅标准", &error))?;
    serde_json::from_str(&text).map_err(|_| usage("审阅标准读不懂，要 standard 写出的那份"))
}

/// 正文里数得出来的几样特征，每万字几处。
fn features(paragraphs: &[String]) -> String {
    let text: String = paragraphs.concat();
    let chars = text.chars().count().max(1) as f64;
    let rate = |word: &str| text.matches(word).count() as f64 / chars * 1e4;
    let listed: String = [
        "的", "底", "地", "得", "著", "着", "那末", "甚么", "什么", "他们", "伊", "之", "乎", "者",
        "也", "矣", "焉", "道：", "说道", "「", "“", "，", "、", "；",
    ]
    .iter()
    .map(|word| format!("{word} {:.1}；", rate(word)))
    .collect();
    format!("全文约 {chars:.0} 字。每万字出现几处：{listed}")
}

/// 开头几段加全书均匀取的几处，都带段号。长段只取前一截。
fn excerpt(paragraphs: &[String]) -> Vec<(usize, String)> {
    let cut = |at: usize| (at, paragraphs[at].chars().take(EACH).collect::<String>());
    let full: Vec<usize> = (0..paragraphs.len())
        .filter(|&at| !paragraphs[at].trim().is_empty())
        .collect();
    let mut out = Vec::new();
    let mut held = 0;
    for &at in &full {
        if held >= OPENING {
            break;
        }
        let one = cut(at);
        held += one.1.chars().count();
        out.push(one);
    }
    let rest: Vec<usize> = full[out.len()..].to_vec();
    for place in 0..PLACES {
        // 从这一处往后取，凑够字数；短对话要几段才看得出文体。
        let mut held = 0;
        for &at in rest.iter().skip(rest.len() * place / PLACES) {
            if held >= EACH || out.iter().any(|(one, _)| *one == at) {
                break;
            }
            let one = cut(at);
            held += one.1.chars().count();
            out.push(one);
        }
    }
    out
}

/// 判断一本书的标准。`named` 时给书名作者，不然连正文里的也盖掉。
async fn determine(
    engine: &mut Engine,
    book: &str,
    known: &Known,
    paragraphs: &[String],
    named: bool,
) -> Result<Determined> {
    let step = &recipe::find("determine-standard")?.steps[0];
    let hide = |text: String| {
        if named {
            return text;
        }
        let words = [&known.title, &known.author].into_iter().chain(&known.mask);
        words.fold(text, |text, word| text.replace(word.as_str(), "〔略〕"))
    };
    let passages: String = excerpt(paragraphs)
        .into_iter()
        .map(|(at, text)| format!("[{}] {}\n", at + SHOWN_FIRST, hide(text)))
        .collect();
    let about = if named {
        format!("书名：{}\n作者：{}\n", known.title, known.author)
    } else {
        "书名、作者：没有给\n".to_owned()
    };
    let job = Job {
        kind: "determine-standard".into(),
        target: format!("{book}.{}", if named { "named" } else { "hidden" }),
        fixed: recipe::prompt(&step.prompt)?.to_owned(),
        text: format!(
            "【书的来历】\n{about}体裁：{}\n【正文特征】\n{}\n【正文摘录】\n{passages}",
            known.genre,
            features(paragraphs)
        ),
        windows: vec![passages],
        skills: Vec::new(),
        upstream: None,
        vote: 1,
    };
    let (reply, good) = engine
        .call_checked(&job, |text| readable(text, "规范程度"))
        .await?;
    let said = match reply {
        Reply::Text(text) | Reply::Reused(text) if good => text
            .find('{')
            .zip(text.rfind('}'))
            .and_then(|(from, to)| serde_json::from_str(text.get(from..=to)?).ok())
            .unwrap_or_default(),
        _ => Value::Null,
    };
    Ok(Determined {
        book: book.to_owned(),
        named,
        said,
    })
}

/// 每本书判断两遍：给书名作者一遍，隐去一遍。判错的照原样记，不修。
pub(crate) async fn determine_command(args: &Args, vault: &Vault) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    crate::cli::planned(&plan, "determine-standard")?;
    let group = args.group()?;
    let text =
        fs::read_to_string(args.path("books")?).map_err(|error| Error::io("读书目", &error))?;
    let known: BTreeMap<String, Known> =
        serde_json::from_str(&text).map_err(|_| usage("书目读不懂"))?;
    if known
        .values()
        .any(|one| !LEVELS.contains(&one.expect.as_str()))
    {
        return Err(usage("书目里的 expect 要写三档之一"));
    }
    let materials = args.materials()?;
    let work = args.work()?;
    let locked_at = plan.lock(&work)?;
    let mut engine = engine(args, vault, &plan, &work, group, 1).await?;
    pin_group(&work, group, "determine-standard", &engine)?;
    let mut all = Vec::new();
    let mut metrics = Vec::new();
    for (book, known) in &known {
        // 各版本只差几十个字，用第一版。
        let first = materials.books.iter().find(|((name, _), _)| name == book);
        let Some((_, paragraphs)) = first else {
            return Err(usage(&format!("稿件目录里没有 {book}")));
        };
        for named in [true, false] {
            let one = determine(&mut engine, book, known, paragraphs, named).await?;
            let mut push = |name: &str, value: Value, basis: String| {
                metrics.push(Metric {
                    key: format!("{book}·{}", if named { "给书名作者" } else { "隐去" }),
                    ..metric(name, value, basis)
                });
            };
            let said = one.level();
            push(
                "判断的规范程度",
                json!(said.unwrap_or(UNKNOWN)),
                format!("调用前写死的正确档位：{}", known.expect),
            );
            let basis = "和调用前写死的档位比，对 1，错 0";
            let right = u64::from(said == Some(known.expect.as_str()));
            push("档位判对", json!(right), basis.into());
            let quotes: Vec<&Value> = one.said["依据"].as_array().into_iter().flatten().collect();
            let held = quotes.iter().filter(|one| {
                let at = one["段"].as_u64().unwrap_or(0) as usize;
                let paragraph = at
                    .checked_sub(SHOWN_FIRST)
                    .and_then(|at| paragraphs.get(at));
                paragraph.zip(one["引文"].as_str()).is_some_and(|(p, q)| {
                    !matches!(
                        ground_quote(p, q, None),
                        Grounding::Missing | Grounding::Clash
                    )
                })
            });
            let basis = format!("共写了 {} 条依据", quotes.len());
            push("依据在正文里核得到的条数", json!(held.count()), basis);
            let basis = "条数，内容只留在工作目录里";
            push("容许的写法", json!(one.allowed().len()), basis.into());
            all.push(one);
        }
    }
    report::save(&work.join("standards.json"), &all)?;
    let level = level(&engine, None);
    let first = engine.ledger.first_call_at();
    let mut out = report::shell("standard", &plan, locked_at, first, &level);
    out.groups = vec![group.to_owned()];
    out.recipes = vec!["determine-standard@1".into()];
    metrics.extend(report::usage(&engine, &work.join("usage.jsonl")));
    out.metrics = metrics;
    report::save(
        &args.path("out")?.join(format!("standard-{group}.json")),
        &out,
    )
}

/// 一边的发现：正经说错的，和列为待对底本的。
pub(crate) struct Arm {
    pub firm: Scored,
    /// 只列为待对底本、没有别的发现说中的埋错。
    pub aside: BTreeSet<String>,
    held_back: Vec<Finding>,
    /// 待对底本的意见里没对上的。
    pub aside_pending: Vec<Finding>,
}

pub(crate) fn arm(materials: &Materials, findings: &[Finding], said: &Judgments) -> Arm {
    let (aside, firm): (Vec<Finding>, Vec<Finding>) = findings
        .iter()
        .filter(|one| materials.reads(&one.book, &one.variant, one.paragraph))
        .cloned()
        .partition(|one| one.check_source);
    let firm = score(&materials.items, &firm, said);
    let mut listed = score(&materials.items, &aside, said);
    listed.hits.retain(|id| !firm.hits.contains(id));
    Arm {
        firm,
        aside: listed.hits,
        aside_pending: listed.pending,
        held_back: aside,
    }
}

/// 同一批块，不带标准和带标准。没带的那一边可以借用别的计划跑出来的同一个配方。
pub fn compare(
    materials: &Materials,
    without: &RunResult,
    with: &RunResult,
    standards: &[Determined],
    said: &Judgments,
) -> Result<report::Report> {
    if without.recipe != "proofread-3000" || with.recipe != "proofread-standard" {
        return Err(usage(
            "--without 要细查 3000 字那一组，--with 要带标准那一组",
        ));
    }
    if with.list_digest != materials.list_digest {
        return Err(usage("--manuscripts 不是带标准那一组跑的那一份"));
    }
    let (Some(before), Some(after)) = (without.repeats.first(), with.repeats.first()) else {
        return Err(usage("有一边一遍都没跑"));
    };
    let weakest = [&with.level, &without.level]
        .into_iter()
        .find(|level| !report::is_quality_level(level))
        .unwrap_or(&with.level);
    let mut out = report::shell(
        "standard",
        &with.plan,
        with.plan_locked_at,
        with.first_call_at,
        weakest,
    );
    out.groups = vec![without.group.clone(), with.group.clone()];
    out.recipes = vec![
        format!("{}@{}", without.recipe, without.version),
        format!("{}@{}", with.recipe, with.version),
    ];
    for one in [without, with] {
        out.metrics.extend(one.usage.iter().map(|cost| Metric {
            key: one.group.clone(),
            ..cost.clone()
        }));
    }
    let a = arm(materials, &before.findings, said);
    let b = arm(materials, &after.findings, said);
    let chars = materials.chapter_chars();
    // 早期白话和古典合起来定误报那一条。
    let older = |name: &str| name != ERAS[0];
    let mut notes = Vec::new();
    let mut recall_held = true;
    for name in ERAS {
        let items: Vec<&Item> = materials
            .items
            .iter()
            .filter(|one| era(&one.book) == name)
            .collect();
        if items.is_empty() {
            continue;
        }
        let mut push = |what: &str, value: Value, basis: String| {
            out.metrics.push(Metric {
                key: name.to_owned(),
                ..metric(what, value, basis)
            });
        };
        let planted: Vec<&&Item> = items.iter().filter(|one| !one.trap && !one.cross).collect();
        let (mut pairs, mut strict) = (Paired::default(), Paired::default());
        for one in &planted {
            let (hit_a, hit_b) = (a.firm.hits.contains(&one.id), b.firm.hits.contains(&one.id));
            strict.add(hit_a, hit_b);
            // 待对底本的既不算找到，也不算没找到。
            if !b.aside.contains(&one.id) {
                pairs.add(hit_a, hit_b);
            }
        }
        for (what, pairs) in [("找回率差", pairs), ("找回率差·待对底本算没找到", strict)]
        {
            let basis = format!(
                "章内埋错 {} 条：都找到 {}，只不带标准 {}，只带标准 {}，都没找到 {}",
                pairs.total(),
                pairs.both,
                pairs.only_a,
                pairs.only_b,
                pairs.neither
            );
            let (low, high) = exact_interval(pairs);
            push(what, report::round(pairs.difference()), basis.clone());
            push(
                &format!("{what}·95%下界"),
                report::round(low),
                basis.clone(),
            );
            push(
                &format!("{what}·95%上界"),
                report::round(high),
                basis.clone(),
            );
            let p = mcnemar_exact(pairs.only_a, pairs.only_b);
            push(&format!("{what}·McNemar精确p"), report::round(p), basis);
        }
        if pairs.difference() < -0.10 - 1e-9 {
            recall_held = false;
            notes.push(format!("{name}的找回率掉了 10 个百分点以上"));
        }
        let traps: BTreeSet<&String> = items
            .iter()
            .filter(|one| one.trap && PERIOD.contains(&one.category.as_str()))
            .map(|one| &one.id)
            .collect();
        let caught = |arm: &Arm| {
            traps
                .iter()
                .filter(|id| arm.firm.traps.contains(**id))
                .count()
        };
        let only = |x: &Arm, y: &Arm| {
            let one = |id: &&&String| x.firm.traps.contains(**id) && !y.firm.traps.contains(**id);
            traps.iter().filter(one).count() as u64
        };
        let basis = format!(
            "旧时用字、方言口语、文言专名共 {} 条，各版本只算一次",
            traps.len()
        );
        push("时代陷阱误报·不带标准", json!(caught(&a)), basis.clone());
        push("时代陷阱误报·带标准", json!(caught(&b)), basis.clone());
        let p = mcnemar_exact(only(&a, &b), only(&b, &a));
        push("时代陷阱误报·McNemar精确p", report::round(p), basis);
        let read: u64 = chars
            .iter()
            .filter(|((book, _, _), _)| era(book) == name)
            .map(|(_, n)| n)
            .sum();
        let mut kinds: BTreeMap<&str, (u64, u64)> = BTreeMap::new();
        for (arm, first) in [(&a, true), (&b, false)] {
            for one in arm.firm.pending.iter().filter(|one| era(&one.book) == name) {
                let kind = if one.category.is_empty() {
                    "没写"
                } else {
                    one.category.as_str()
                };
                let held = kinds.entry(kind).or_default();
                if first { held.0 += 1 } else { held.1 += 1 }
            }
        }
        let rate = |n: u64| report::round(n as f64 / read.max(1) as f64 * 1e4);
        let total = kinds
            .values()
            .fold((0, 0), |sum, one| (sum.0 + one.0, sum.1 + one.1));
        for (kind, (x, y)) in kinds.into_iter().chain([("合计", total)]) {
            let basis = format!("读了 {read} 字；不带标准 {x} 条，带标准 {y} 条");
            let what = |arm: &str| format!("每万字没对上的意见·{arm}·{kind}");
            push(&what("不带标准"), rate(x), basis.clone());
            push(&what("带标准"), rate(y), basis);
        }
        let held = b
            .held_back
            .iter()
            .filter(|one| era(&one.book) == name)
            .count();
        push("待对底本的意见", json!(held), "只有带标准那一组会列".into());
        let ids = |pick: &dyn Fn(&Item) -> bool| -> Vec<String> {
            planted
                .iter()
                .filter(|one| pick(one))
                .map(|one| one.id.clone())
                .collect()
        };
        let allowed: Vec<(&str, Vec<&str>)> = standards
            .iter()
            .filter(|one| one.named)
            .map(|one| (one.book.as_str(), one.allowed()))
            .collect();
        for (what, listed) in [
            (
                "不带标准时找到、带上以后没报",
                ids(&|one| {
                    a.firm.hits.contains(&one.id)
                        && !b.firm.hits.contains(&one.id)
                        && !b.aside.contains(&one.id)
                }),
            ),
            (
                "只有带上标准才找到",
                ids(&|one| !a.firm.hits.contains(&one.id) && b.firm.hits.contains(&one.id)),
            ),
            ("埋错列为待对底本", ids(&|one| b.aside.contains(&one.id))),
            (
                "埋的错被标准写成容许的写法",
                ids(&|one| {
                    one.changed.chars().count() >= 2
                        && allowed.iter().any(|(book, listed)| {
                            *book == one.book && listed.iter().any(|l| l.contains(&one.changed))
                        })
                }),
            ),
        ] {
            push(what, json!(listed.len()), "编号另列".into());
            out.ids.insert(format!("{name} {what}"), listed);
        }
    }
    // 判据里的误报：早期白话和古典的 A–D，按书×章成对。
    let mut clusters: BTreeMap<_, (i64, u64)> = chars
        .iter()
        .filter(|((book, _, _), _)| older(era(book)))
        .map(|(key, n)| (key.clone(), (0, *n)))
        .collect();
    let (mut x, mut y) = (0_u64, 0_u64);
    for (arm, step, count) in [(&a, -1, &mut x), (&b, 1, &mut y)] {
        for one in &arm.firm.pending {
            if !WORDING.contains(&one.category.as_str()) || !older(era(&one.book)) {
                continue;
            }
            let chapter = materials.chapter(&one.book, &one.variant, one.paragraph);
            let key = (one.book.clone(), one.variant.clone(), chapter);
            if let Some(held) = clusters.get_mut(&key) {
                held.0 += step;
                *count += 1;
            }
        }
    }
    let clusters: Vec<(i64, u64)> = clusters.into_values().collect();
    let boot = cluster_bootstrap(&clusters, 10_000);
    let basis = format!("早期白话和古典，A 到 D 类没对上的：不带标准 {x} 条，带标准 {y} 条");
    let fewer = if x == 0 {
        0.0
    } else {
        1.0 - y as f64 / x as f64
    };
    out.metrics.push(metric(
        "没对上的用字类意见少了几成",
        report::round(fewer),
        basis.clone(),
    ));
    for (what, value) in [("下界", boot.map(|b| b.0)), ("上界", boot.map(|b| b.1))] {
        out.metrics.push(metric(
            &format!("每万字差的95%{what}·自助"),
            value.map_or_else(|| json!(UNKNOWN), |v| report::round(v * 1e4)),
            "按书×章为簇配对自助 1 万次",
        ));
    }
    let down = fewer >= 0.30 - 1e-9 && boot.is_some_and(|b| b.1 < 0.0);
    if !down {
        notes.push("没对上的用字类意见没有明显减少".into());
    }
    if out.quality_basis {
        out.conclusion = if down && recall_held {
            "带上标准，没对上的用字类意见明显减少，找回率没有掉过线。没对上的不都是误报，要等裁判或人判".into()
        } else {
            format!("看不出带上标准更好：{}", notes.join("；"))
        };
    }
    Ok(out)
}

pub(crate) fn compare_command(args: &Args) -> Result<()> {
    let result = |name: &str| RunResult::read(&args.path(name)?);
    let standards = read_all(&args.path("standards")?)?;
    let (without, with) = (result("without")?, result("with")?);
    let said = crate::cli::judgments(args)?;
    let report = compare(&args.materials()?, &without, &with, &standards, &said)?;
    let name = format!("standard-compare-{}.json", with.group);
    report::save(&args.path("out")?.join(name), &report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run::RunOutput;

    #[test]
    fn excerpts_open_the_book_and_then_walk_through_it() {
        let book: Vec<String> = (0..400)
            .map(|n| format!("第{n}段{}", "字".repeat(90)))
            .collect();
        let taken = excerpt(&book);
        let at: Vec<usize> = taken.iter().map(|one| one.0).collect();
        assert!(at.is_sorted() && at.windows(2).all(|two| two[0] != two[1]));
        assert_eq!(at[0], 0);
        assert!(at.last().is_some_and(|last| *last > 350), "要取到书的后头");
        let short = excerpt(&book[..3]);
        assert_eq!(short.len(), 3, "短稿全取，不重复");
    }

    fn standard(level: &str, allowed: &[&str]) -> Determined {
        Determined {
            book: "own-x".into(),
            named: true,
            said: json!({"规范程度": level, "容许的写法": allowed, "依据": [{"引文": "不外传"}]}),
        }
    }

    #[test]
    fn a_standard_without_a_known_level_is_not_usable() {
        assert!(standard("随便", &[]).shown().is_none());
        let text = standard("原貌保留", &["的底地混用"]).shown().unwrap();
        assert!(text.contains("原貌保留") && text.contains("的底地混用"));
        assert!(!text.contains("不外传"), "依据不进审阅请求");
    }

    #[test]
    fn the_short_standard_keeps_five_usages_without_examples() {
        let long = "“著”作助词，如“搭著凉棚”，不改";
        let mut one = standard("原貌保留", &[long, "甚么（并存）", "丙", "丁", "戊", "己"]);
        one.said["写作年代"] = json!("1903 年（据正文）");
        one.said["从严的项"] = json!(["标点统一"]);
        assert_eq!(
            one.short().unwrap(),
            "【本书标准】原貌保留。写作年代：1903 年。容许：“著”作助词；甚么；丙；丁；戊。"
        );
        let wordy = "字".repeat(100);
        let one = standard("当代标准", &[&wordy, &wordy, "短的"]);
        let short = one.short().unwrap();
        assert!(short.chars().count() <= SHORT && short.contains("短的"));
    }

    #[test]
    fn excused_errors_are_listed_and_set_aside_ones_count_neither_way() {
        let (materials, plan) = crate::materials::tests::loaded();
        let planted = materials
            .items
            .iter()
            .find(|i| !i.trap && !i.cross)
            .unwrap();
        let hit = |check_source: bool| {
            let mut one = Finding {
                id: String::new(),
                book: planted.book.clone(),
                variant: planted.variant.clone(),
                paragraph: planted.place.paragraph,
                start: planted.place.start,
                end: planted.place.end,
                other: None,
                category: "A".into(),
                must_fix: !check_source,
                unsure: false,
                confidence: String::new(),
                quote: planted.changed.clone(),
                replacement: String::new(),
                check_source,
            };
            one.make_id();
            one
        };
        let result = |recipe: &str, findings: Vec<Finding>| RunResult {
            group: recipe.into(),
            recipe: recipe.into(),
            version: 1,
            list_digest: materials.list_digest.clone(),
            plan: plan.clone(),
            plan_locked_at: 1,
            first_call_at: Some(2),
            level: "真实调用".into(),
            repeats: vec![RunOutput {
                findings,
                ..RunOutput::default()
            }],
            usage: Vec::new(),
        };
        let before = result("proofread-3000", vec![hit(false)]);
        let name = era(&planted.book);
        let listed = |with: Vec<Finding>, allowed: &[&str]| {
            let with = result("proofread-standard", with);
            let said = [standard("原貌保留", allowed)];
            compare(&materials, &before, &with, &said, &Judgments::new()).unwrap()
        };
        let lost = listed(vec![], &[&planted.changed]);
        let ids = |out: &report::Report, what: &str| out.ids[&format!("{name} {what}")].len();
        assert_eq!(ids(&lost, "不带标准时找到、带上以后没报"), 1);
        assert_eq!(ids(&lost, "埋的错被标准写成容许的写法"), 1);
        let aside = listed(vec![hit(true)], &[]);
        assert_eq!(ids(&aside, "不带标准时找到、带上以后没报"), 0);
        assert_eq!(ids(&aside, "埋错列为待对底本"), 1);
        let diff = |out: &report::Report, what: &str| {
            let found = out.metrics.iter().find(|m| m.name == what);
            found.unwrap().value.as_f64().unwrap()
        };
        assert!(diff(&aside, "找回率差") >= 0.0);
        assert!(diff(&aside, "找回率差·待对底本算没找到") < 0.0);
    }
}
