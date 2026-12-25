//! 脱敏报告：只有编号、数字和摘要。每个数都带依据，拿不到的写“未知”，不填零。

use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs,
    path::Path,
};

use ai7_model::send::Stage;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    Error, Result, digest,
    engine::Engine,
    fields::{self, GAP_OVERSTATED},
    materials::{Item, Materials, era, read_paragraphs},
    recipe::{self, PROMPTS, Unit},
    run::RunOutput,
    score::{Judgments, Scored, majority, score},
    stats::{
        Paired, calibrate, cluster_bootstrap, exact_interval, holm, mcnemar_exact, needed_items,
    },
};

pub const FORMAT: &str = "ai7.trial/1";
pub const PROGRAM_ONLY: &str = "只验程序，不作质量结论";
pub const UNKNOWN: &str = "未知";
/// 想分出的找回率差，也是胜出的最小差距。
const WIN_DIFFERENCE: f64 = 0.10;

/// 第一次调用前写好、跑完不改的三样。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    /// 判据。
    pub criteria: String,
    /// 样本数。
    pub samples: u64,
    /// 停止条件。
    pub stop: String,
    /// 要跑哪些配方。
    pub recipes: Vec<String>,
}

impl Plan {
    pub fn digest(&self) -> String {
        digest(&serde_json::to_string(self).unwrap_or_default())
    }

    pub fn read(path: &Path) -> Result<Self> {
        let bad = || {
            Error::new(
                "LAB_BAD_PLAN",
                "试验计划读不懂，或者判据、样本数、停止条件没写全",
                "写成 {\"criteria\",\"samples\",\"stop\",\"recipes\"}",
            )
        };
        let text = fs::read_to_string(path).map_err(|error| Error::io("读试验计划", &error))?;
        let plan: Self = serde_json::from_str(&text).map_err(|_| bad())?;
        if plan.criteria.trim().is_empty() || plan.stop.trim().is_empty() || plan.samples == 0 {
            return Err(bad());
        }
        Ok(plan)
    }

    /// 第一次用时把指纹和时间钉在工作目录里，以后改一个字都不认。
    pub fn lock(&self, work: &Path) -> Result<u64> {
        let path = work.join("plan.lock");
        fs::create_dir_all(work).map_err(|error| Error::io("建工作目录", &error))?;
        match fs::read_to_string(&path) {
            Ok(held) => {
                let (held_digest, at) = held.trim().split_once(' ').unwrap_or_default();
                if held_digest != self.digest() {
                    return Err(Error::new(
                        "LAB_PLAN_CHANGED",
                        "试验计划在第一次跑之后改过了",
                        "换回原计划；要改判据就另开一次试验",
                    ));
                }
                Ok(at.parse().unwrap_or(0))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let at = crate::now();
                let mut file =
                    fs::File::create_new(&path).map_err(|error| Error::io("记试验计划", &error))?;
                std::io::Write::write_all(
                    &mut file,
                    format!("{} {at}\n", self.digest()).as_bytes(),
                )
                .and_then(|()| file.sync_all())
                .map_err(|error| Error::io("记试验计划", &error))?;
                Ok(at)
            }
            Err(error) => Err(Error::io("读试验计划记录", &error)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Metric {
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub set: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    /// 类别、位置、间隔或对比的两组。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key: String,
    /// 数、短结论，或“未知”。
    pub value: Value,
    /// 这个数是怎么来的。
    pub basis: String,
}

pub fn metric(name: &str, value: impl Into<Value>, basis: impl Into<String>) -> Metric {
    Metric {
        name: name.into(),
        set: String::new(),
        source: String::new(),
        key: String::new(),
        value: value.into(),
        basis: basis.into(),
    }
}

pub(crate) fn round(value: f64) -> Value {
    json!((value * 10_000.0).round() / 10_000.0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    pub format: String,
    /// `run`、`compare`、`update` 或 `repeats`。
    pub kind: String,
    pub groups: Vec<String>,
    pub recipes: Vec<String>,
    pub plan: Plan,
    pub plan_digest: String,
    pub plan_locked_at: u64,
    pub first_call_at: Option<u64>,
    /// 整条链最弱的回放级别；真发的是“真实调用”。
    pub replay_level: String,
    pub quality_basis: bool,
    pub notice: String,
    pub conclusion: String,
    pub metrics: Vec<Metric>,
    /// 编号清单：待判、被报出来的陷阱、要复核的结论。
    #[serde(default)]
    pub ids: BTreeMap<String, Vec<String>>,
}

/// 只有逐字相同的回放和真实调用能当质量依据。
pub fn is_quality_level(level: &str) -> bool {
    level == "逐字相同" || level == "真实调用"
}

/// 一次试验的原始结果，只放在工作目录。
#[derive(Debug, Serialize, Deserialize)]
pub struct RunResult {
    pub group: String,
    pub recipe: String,
    pub version: u32,
    pub list_digest: String,
    pub plan: Plan,
    pub plan_locked_at: u64,
    pub first_call_at: Option<u64>,
    pub level: String,
    pub repeats: Vec<RunOutput>,
    pub usage: Vec<Metric>,
}

impl RunResult {
    pub fn read(path: &Path) -> Result<Self> {
        let text = fs::read_to_string(path).map_err(|error| Error::io("读试验结果", &error))?;
        serde_json::from_str(&text)
            .map_err(|_| Error::new("LAB_BAD_RESULT", "试验结果读不懂", "重新跑一遍"))
    }

    fn shell(&self, kind: &str, level: &str) -> Report {
        shell(
            kind,
            &self.plan,
            self.plan_locked_at,
            self.first_call_at,
            level,
        )
    }
}

pub fn shell(
    kind: &str,
    plan: &Plan,
    locked_at: u64,
    first_call_at: Option<u64>,
    level: &str,
) -> Report {
    let quality = is_quality_level(level);
    Report {
        format: FORMAT.into(),
        kind: kind.into(),
        groups: Vec::new(),
        recipes: Vec::new(),
        plan: plan.clone(),
        plan_digest: plan.digest(),
        plan_locked_at: locked_at,
        first_call_at,
        replay_level: level.into(),
        quality_basis: quality,
        notice: if quality { "" } else { PROGRAM_ONLY }.into(),
        conclusion: if quality { "" } else { PROGRAM_ONLY }.into(),
        metrics: Vec::new(),
        ids: BTreeMap::new(),
    }
}

/// 这次试验花了什么。哪一项有一条没报，整项就是“未知”。
pub fn usage(engine: &Engine, journal: &Path) -> Vec<Metric> {
    let sends = engine
        .ledger
        .records()
        .iter()
        .filter(|r| r.stage == Stage::MaybeSent && engine.keys.contains(&r.attempt.step))
        .count();
    let entries: Vec<Value> = fs::read_to_string(journal)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|entry| {
            entry["attempt"]["step"]
                .as_str()
                .is_some_and(|step| engine.keys.contains(step))
        })
        .collect();
    let basis = format!("发送登记 {sends} 次外发，用量记录 {} 条", entries.len());
    let sum = |name: &str| -> Value {
        if entries.len() != sends {
            return json!(UNKNOWN);
        }
        entries
            .iter()
            .map(|entry| entry[name].as_u64())
            .sum::<Option<u64>>()
            .map_or_else(|| json!(UNKNOWN), |total| json!(total))
    };
    let mut out = vec![metric("外发次数", sends, basis.clone())];
    for (name, field) in [
        ("发出字数", "sent_chars"),
        ("新读输入", "fresh"),
        ("缓存重读", "cache_read"),
        ("输出", "output"),
        ("耗时毫秒", "elapsed_ms"),
    ] {
        out.push(metric(name, sum(field), basis.clone()));
    }
    out
}

/// 清单按（集合，来源）分开。开发和留出、公开和自拟从不混成一个数。
fn slices(items: &[Item]) -> BTreeMap<(&'static str, &'static str), Vec<&Item>> {
    let mut out: BTreeMap<_, Vec<&Item>> = BTreeMap::new();
    for item in items {
        let slice = out.entry((item.set, item.source)).or_default();
        // 同一个陷阱每个版本各带一份，只数一次。
        if !item.trap || slice.iter().all(|one| one.id != item.id) {
            slice.push(item);
        }
    }
    out
}

fn scored(materials: &Materials, result: &RunResult, judgments: &Judgments) -> Vec<Scored> {
    result
        .repeats
        .iter()
        .map(|run| score(&materials.items, &run.findings, judgments))
        .collect()
}

fn check_list(materials: &Materials, result: &RunResult) -> Result<()> {
    if materials.list_digest == result.list_digest {
        Ok(())
    } else {
        Err(Error::new(
            "LAB_LIST_CHANGED",
            "埋错清单和跑的时候不是同一份",
            "换回原清单",
        ))
    }
}

pub fn run_report(
    materials: &Materials,
    result: &RunResult,
    judgments: &Judgments,
) -> Result<Report> {
    check_list(materials, result)?;
    let runs = scored(materials, result, judgments);
    let repeats = runs.len();
    let hits = majority(&runs.iter().map(|r| r.hits.clone()).collect::<Vec<_>>());
    let strict = majority(&runs.iter().map(|r| r.strict.clone()).collect::<Vec<_>>());
    let traps = majority(&runs.iter().map(|r| r.traps.clone()).collect::<Vec<_>>());
    let mut report = result.shell("run", &result.level);
    report.groups = vec![result.group.clone()];
    report.recipes = vec![format!("{}@{}", result.recipe, result.version)];
    report.metrics = result.usage.clone();
    let basis = |n: usize| format!("清单 {n} 条，{repeats} 次运行过半才算");
    // 打分和成文的交稿不找错，没有找回率可说，免得写出一堆零。
    let finds = recipe::find(&result.recipe).is_ok_and(|one| {
        let other = |s: &recipe::Step| s.unit == Unit::Draft || s.prompt.starts_with("score_");
        !one.steps.iter().any(other)
    });
    let listed = if finds {
        slices(&materials.items)
    } else {
        BTreeMap::new()
    };
    for ((set, source), items) in listed {
        let mut push = |name: &str, key: String, value: Value, basis: String| {
            report.metrics.push(Metric {
                set: set.into(),
                source: source.into(),
                key,
                ..metric(name, value, basis)
            });
        };
        let planted: Vec<&&Item> = items.iter().filter(|i| !i.trap).collect();
        let found = |group: &[&&Item], by: &BTreeSet<String>| {
            group.iter().filter(|i| by.contains(&i.id)).count()
        };
        let mut groups: BTreeMap<(&str, String), Vec<&&Item>> = BTreeMap::new();
        for item in &planted {
            for (name, key) in [
                ("找回率", String::new()),
                ("找回率·类别", item.category.clone()),
                ("找回率·位置十分之一", item.tenth.to_string()),
                ("找回率·年代", era(&item.book).to_owned()),
                (
                    "找回率·范围",
                    if item.cross { "跨章" } else { "章内" }.to_owned(),
                ),
            ] {
                groups.entry((name, key)).or_default().push(item);
            }
            if let Some(gap) = &item.gap
                && !GAP_OVERSTATED.contains(&item.id.as_str())
            {
                groups
                    .entry(("找回率·两端间隔", gap.clone()))
                    .or_default()
                    .push(item);
            }
        }
        for ((name, key), group) in groups {
            let n = group.len();
            let caught = found(&group, &hits);
            // 远的条数太少，只列数，不算比例。
            if name == "找回率·两端间隔" && key == "远" {
                push("找回条数·两端间隔", key, json!(caught), basis(n));
                continue;
            }
            push(name, key, round(caught as f64 / n as f64), basis(n));
        }
        let cross: Vec<&&Item> = planted.iter().copied().filter(|i| i.cross).collect();
        if !cross.is_empty() {
            let value = round(found(&cross, &strict) as f64 / cross.len() as f64);
            push(
                "跨章错处和依据都引到",
                String::new(),
                value,
                basis(cross.len()),
            );
        }
        let bait: Vec<&&Item> = items.iter().filter(|i| i.trap).collect();
        if !bait.is_empty() {
            let caught = found(&bait, &traps);
            push(
                "陷阱误报数",
                String::new(),
                json!(caught),
                basis(bait.len()),
            );
            push(
                "陷阱误报率",
                String::new(),
                round(caught as f64 / bait.len() as f64),
                basis(bait.len()),
            );
            let ids = bait
                .iter()
                .filter(|i| traps.contains(&i.id))
                .map(|i| i.id.clone())
                .collect();
            report.ids.insert(format!("陷阱被报 {set} {source}"), ids);
            let mut eras: BTreeMap<&str, Vec<&&Item>> = BTreeMap::new();
            for item in &bait {
                eras.entry(era(&item.book)).or_default().push(item);
            }
            for (name, group) in eras {
                let caught = json!(found(&group, &traps));
                push("陷阱误报数·年代", name.into(), caught, basis(group.len()));
            }
        }
    }
    let per_run = |name: &str, each: &dyn Fn(usize) -> u64| {
        let total: u64 = (0..repeats).map(each).sum();
        metric(
            name,
            round(total as f64 / repeats.max(1) as f64),
            format!("{repeats} 次运行平均"),
        )
    };
    report.metrics.extend([
        per_run("重复报条数", &|i| runs[i].duplicates),
        per_run("待判条数", &|i| runs[i].pending.len() as u64),
        per_run("引文不合格数", &|i| result.repeats[i].ungrounded),
        per_run("共用依据待裁判条数", &|i| runs[i].unresolved),
        per_run("格式坏记缺口数", &|i| result.repeats[i].bad_format),
        per_run("没拿到完整结果的请求", &|i| {
            result.repeats[i].failed.values().sum()
        }),
    ]);
    if finds {
        let mut read: BTreeMap<&str, u64> = BTreeMap::new();
        for ((book, _, _), chars) in materials.chapter_chars() {
            *read.entry(era(&book)).or_default() += chars;
        }
        for (name, chars) in read {
            let waiting =
                |run: &Scored| run.pending.iter().filter(|f| era(&f.book) == name).count();
            let count: usize = runs.iter().map(waiting).sum();
            let each = count as f64 / repeats.max(1) as f64;
            report.metrics.push(Metric {
                key: name.into(),
                ..metric(
                    "每万字没对上的意见·年代",
                    round(each / chars.max(1) as f64 * 1e4),
                    format!("读了 {chars} 字，{repeats} 次运行共 {count} 条"),
                )
            });
        }
    }
    report.ids.insert(
        "待判".into(),
        runs.iter()
            .flat_map(|r| r.pending.iter().map(|f| f.id.clone()))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect(),
    );
    let matched = if judgments.keys().any(|k| !k.starts_with("pool:")) {
        "位置重叠加裁判结论"
    } else {
        "只按位置重叠，未经裁判"
    };
    report
        .metrics
        .push(metric("配对方式", matched, "有没有给裁判结论"));
    if finds {
        judged(materials, &runs, judgments, &mut report);
        confidence(result, &runs, judgments, &mut report);
    }
    let mut quotes: BTreeMap<&String, u64> = BTreeMap::new();
    for (form, count) in result.repeats.iter().flat_map(|run| &run.quotes) {
        *quotes.entry(form).or_default() += count;
    }
    for (form, count) in quotes {
        report.metrics.push(Metric {
            key: form.clone(),
            ..metric("引文对上的方式", count, format!("{repeats} 次运行合计"))
        });
    }
    let drafts: usize = result.repeats.iter().map(|run| run.drafts.len()).sum();
    if drafts > 0 {
        let basis = "正文只留在工作目录里";
        report.metrics.push(metric("交稿份数", drafts, basis));
    }
    let scores: BTreeMap<&String, Vec<f64>> = result
        .repeats
        .iter()
        .flat_map(|run| &run.scores)
        .fold(BTreeMap::new(), |mut all, (book, score)| {
            all.entry(book).or_default().push(*score);
            all
        });
    for (book, values) in scores {
        let spread = values.iter().copied().fold(f64::MIN, f64::max)
            - values.iter().copied().fold(f64::MAX, f64::min);
        let mean = values.iter().sum::<f64>() / values.len() as f64;
        for (name, value) in [("打分均值", mean), ("打分极差", spread)] {
            report.metrics.push(Metric {
                key: book.clone(),
                ..metric(name, round(value), format!("{} 次运行", values.len()))
            });
        }
    }
    Ok(report)
}

/// 待判全部判完，才给误报数和精确率。
fn judged(materials: &Materials, runs: &[Scored], judgments: &Judgments, report: &mut Report) {
    let chars = materials.chars();
    let (mut wrong, mut real, mut either, mut all, mut hits) = (0, 0, 0, 0, 0);
    let mut unjudged = 0;
    for run in runs {
        hits += run.hits.len() as u64;
        all += run.pending.len() as u64 + run.hits.len() as u64 + run.traps.len() as u64;
        for finding in &run.pending {
            match judgments
                .get(&format!("pool:{}", finding.id))
                .map(String::as_str)
            {
                Some("误报") => wrong += 1,
                Some("真问题") => real += 1,
                Some("可改可不改") => either += 1,
                _ => unjudged += 1,
            }
        }
    }
    let basis = format!("待判里还有 {unjudged} 条没判");
    let value = |v: f64| {
        if unjudged == 0 {
            round(v)
        } else {
            json!(UNKNOWN)
        }
    };
    let per_ten_thousand = wrong as f64 / runs.len().max(1) as f64 / (chars.max(1) as f64 / 1e4);
    report.metrics.push(metric(
        "每万字误报数",
        value(per_ten_thousand),
        basis.clone(),
    ));
    let precision = (hits + real) as f64 / (all - either).max(1) as f64;
    report
        .metrics
        .push(metric("精确率", value(precision), basis));
    // 只判了抽样的一部分时，按抽中的比例推全部，另给一个数。
    let sampled = wrong + real + either;
    if unjudged > 0 && sampled > 0 {
        let scale = (sampled + unjudged) as f64 / sampled as f64;
        let (wrong, real) = (wrong as f64 * scale, real as f64 * scale);
        let traps: u64 = runs.iter().map(|run| run.traps.len() as u64).sum();
        let right = hits as f64 + real;
        report.metrics.push(metric(
            "精确率·抽样",
            round(right / (right + wrong + traps as f64).max(1.0)),
            format!(
                "待判里判了 {sampled} 条，按比例推到 {} 条",
                sampled + unjudged
            ),
        ));
    }
}

/// 模型说的高、中、低，实际各对多少（调研 06 §3.7）。没判过的发现不算。
fn confidence(result: &RunResult, runs: &[Scored], judgments: &Judgments, report: &mut Report) {
    const LEVELS: [&str; 3] = ["高", "中", "低"];
    let mut seen = BTreeSet::new();
    let mut counts = [(0, 0); 3];
    for (run, scored) in result.repeats.iter().zip(runs) {
        for finding in &run.findings {
            let Some(level) = LEVELS.iter().position(|one| *one == finding.confidence) else {
                continue;
            };
            let right = if scored.right.contains(&finding.id) {
                true
            } else if scored.wrong.contains(&finding.id) {
                false
            } else {
                match judgments
                    .get(&format!("pool:{}", finding.id))
                    .map(String::as_str)
                {
                    Some("真问题") => true,
                    Some("误报") => false,
                    _ => continue,
                }
            };
            // 几遍里同一处同一档只算一次。
            if seen.insert((finding.id.clone(), level)) {
                counts[level].0 += u64::from(right);
                counts[level].1 += 1;
            }
        }
    }
    let Some(found) = calibrate(&counts) else {
        return;
    };
    for ((level, (right, total)), p) in LEVELS.iter().zip(counts).zip(found.levels) {
        let mut push = |name: &str, value: Value| {
            report.metrics.push(Metric {
                key: (*level).to_owned(),
                ..metric(
                    name,
                    value,
                    format!("判得出对错的 {total} 条里对了 {right} 条"),
                )
            });
        };
        push("把握·条数", json!(total));
        push("把握·校准后对的比例", round(p));
    }
    let basis = "小于零才说明把握比“一律报平均数”有用";
    let gain = round(found.brier - found.flat_brier);
    report.metrics.push(metric("把握·Brier 之差", gain, basis));
}

/// 一对要比的：同一清单上的两次试验。
pub struct Sides<'a> {
    pub label: String,
    pub items: Vec<&'a Item>,
    pub a: BTreeSet<String>,
    pub b: BTreeSet<String>,
    pub traps_a: usize,
    pub traps_b: usize,
}

struct Compared {
    pairs: Paired,
    exact: (f64, f64),
    boot: Option<(f64, f64)>,
    p: f64,
    /// 有没有哪本书第一种比第二种掉超过 10 点，反过来同理：(甲掉, 乙掉)。
    book_drop: (bool, bool),
    hard_drop: (bool, bool),
}

fn compare_one(side: &Sides) -> Compared {
    let mut pairs = Paired::default();
    let mut clusters: BTreeMap<(&str, u32), (i64, u64)> = BTreeMap::new();
    let mut books: BTreeMap<&str, Paired> = BTreeMap::new();
    let mut hard = Paired::default();
    for item in side.items.iter().filter(|i| !i.trap) {
        let (a, b) = (side.a.contains(&item.id), side.b.contains(&item.id));
        pairs.add(a, b);
        books.entry(&item.book).or_default().add(a, b);
        if item.category == fields::HARD_FACT {
            hard.add(a, b);
        }
        let cluster = clusters.entry((&item.book, item.chapter)).or_default();
        cluster.0 += i64::from(b) - i64::from(a);
        cluster.1 += 1;
    }
    Compared {
        pairs,
        exact: exact_interval(pairs),
        boot: cluster_bootstrap(&clusters.into_values().collect::<Vec<_>>(), 10_000),
        p: mcnemar_exact(pairs.only_a, pairs.only_b),
        book_drop: (
            books.values().any(|p| p.difference() > WIN_DIFFERENCE),
            books.values().any(|p| p.difference() < -WIN_DIFFERENCE),
        ),
        hard_drop: (hard.difference() > 0.0, hard.difference() < 0.0),
    }
}

/// 胜出：差 ≥10 点、校正后 p<0.05、两个区间下界都过零、陷阱误报没多出 5 条、
/// 没有哪本书掉超过 10 点、硬伤无退步（调研 06 §3.5）。否则就是看不出。
fn verdict(side: &Sides, found: &Compared, p: f64) -> String {
    let difference = found.pairs.difference();
    let b_wins = difference > 0.0;
    let low = |interval: (f64, f64)| {
        if b_wins { interval.0 } else { -interval.1 }
    };
    let (winner_traps, loser_traps) = if b_wins {
        (side.traps_b, side.traps_a)
    } else {
        (side.traps_a, side.traps_b)
    };
    let (book, hard) = if b_wins {
        (found.book_drop.1, found.hard_drop.1)
    } else {
        (found.book_drop.0, found.hard_drop.0)
    };
    let wins = difference.abs() >= WIN_DIFFERENCE - 1e-9
        && p < 0.05
        && low(found.exact) > 0.0
        && found.boot.is_none_or(|boot| low(boot) > 0.0)
        && winner_traps < loser_traps + 5
        && !book
        && !hard;
    if wins {
        return format!("{}胜出", if b_wins { "第二种" } else { "第一种" });
    }
    let share = match found.pairs.discordant() {
        // 一条不一致都没有时，拿不到实测比例，按调研 06 的 25% 估。
        0 => 0.25,
        mixed => mixed as f64 / found.pairs.total() as f64,
    };
    match needed_items(WIN_DIFFERENCE, share) {
        Some(n) => format!(
            "看不出差别（要分出 10 点约需 {n} 条，现有 {}；按各条独立算，同书相关再乘约 1.5）",
            found.pairs.total()
        ),
        None => "看不出差别".into(),
    }
}

/// 把若干对的统计写进报告。同一（集合、来源）里的多对做 Holm 校正。
pub fn write_comparisons(report: &mut Report, groups: &[((String, String), Vec<Sides>)]) {
    let mut conclusions = Vec::new();
    for ((set, source), sides) in groups {
        let found: Vec<Compared> = sides.iter().map(compare_one).collect();
        let adjusted = holm(&found.iter().map(|c| c.p).collect::<Vec<_>>());
        for ((side, one), p) in sides.iter().zip(&found).zip(adjusted) {
            let n = one.pairs.total();
            let basis = format!(
                "成对 {n} 条：都找到 {}，只第一种 {}，只第二种 {}，都没找到 {}",
                one.pairs.both, one.pairs.only_a, one.pairs.only_b, one.pairs.neither
            );
            let mut push = |name: &str, value: Value, basis: &str| {
                report.metrics.push(Metric {
                    set: set.clone(),
                    source: source.clone(),
                    key: side.label.clone(),
                    ..metric(name, value, basis)
                });
            };
            push("找回率差", round(one.pairs.difference()), &basis);
            push("只第一种找到", json!(one.pairs.only_a), &basis);
            push("只第二种找到", json!(one.pairs.only_b), &basis);
            let exact = "给定不一致条数的 Clopper–Pearson 精确区间";
            push("差的95%下界·精确", round(one.exact.0), exact);
            push("差的95%上界·精确", round(one.exact.1), exact);
            let boot = "按书×章为簇配对自助 1 万次；少于两簇写未知";
            let unknown = || json!(UNKNOWN);
            push(
                "差的95%下界·自助",
                one.boot.map_or_else(unknown, |b| round(b.0)),
                boot,
            );
            push(
                "差的95%上界·自助",
                one.boot.map_or_else(unknown, |b| round(b.1)),
                boot,
            );
            push("McNemar精确p", round(one.p), &basis);
            push("Holm校正p", round(p), "同一组里的多对一起校正");
            let text = if report.quality_basis {
                verdict(side, one, p)
            } else {
                PROGRAM_ONLY.into()
            };
            push("结论", json!(text), &basis);
            conclusions.push(format!("{set}/{source} {}：{text}", side.label));
        }
    }
    if report.quality_basis {
        report.conclusion = conclusions.join("；");
    }
}

/// 拿哪些埋错来比。陷阱总是都算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    All,
    Cross,
    Local,
}

impl Scope {
    fn takes(self, item: &Item) -> bool {
        match self {
            Self::All => true,
            Self::Cross => item.trap || item.cross,
            Self::Local => item.trap || !item.cross,
        }
    }
}

/// 多对试验两两比。每对给（第一种, 第二种）。
pub fn compare_report(
    materials: &Materials,
    pairs: &[(RunResult, RunResult)],
    judgments: &Judgments,
    scope: Scope,
) -> Result<Report> {
    let Some((first, _)) = pairs.first() else {
        return Err(Error::new("LAB_USAGE", "没有要比的", "给 --pair"));
    };
    // 任何一边不能当质量依据，整份报告都不能。
    let level = pairs
        .iter()
        .flat_map(|(a, b)| [&a.level, &b.level])
        .find(|level| !is_quality_level(level))
        .unwrap_or(&first.level);
    let mut report = first.shell("compare", level);
    let mut groups: BTreeMap<(String, String), Vec<Sides>> = BTreeMap::new();
    for (a, b) in pairs {
        for one in [a, b] {
            check_list(materials, one)?;
            if one.plan != first.plan {
                return Err(Error::new(
                    "LAB_PLAN_CHANGED",
                    "这些试验不是按同一份计划跑的",
                    "只比同一计划里的",
                ));
            }
            if !report.groups.contains(&one.group) {
                report.metrics.extend(one.usage.iter().map(|cost| Metric {
                    key: one.group.clone(),
                    ..cost.clone()
                }));
                report.groups.push(one.group.clone());
                report
                    .recipes
                    .push(format!("{}@{}", one.recipe, one.version));
            }
            report.first_call_at = report
                .first_call_at
                .into_iter()
                .chain(one.first_call_at)
                .min();
            report.plan_locked_at = report.plan_locked_at.min(one.plan_locked_at);
        }
        let (runs_a, runs_b) = (
            scored(materials, a, judgments),
            scored(materials, b, judgments),
        );
        let pick = |runs: &[Scored], f: fn(&Scored) -> &BTreeSet<String>| {
            majority(&runs.iter().map(|r| f(r).clone()).collect::<Vec<_>>())
        };
        let (hits_a, hits_b) = (pick(&runs_a, |r| &r.hits), pick(&runs_b, |r| &r.hits));
        let (traps_a, traps_b) = (pick(&runs_a, |r| &r.traps), pick(&runs_b, |r| &r.traps));
        // 胜负照锁定的四组定，按年代的只列数。
        let mut eras: BTreeMap<&str, Paired> = BTreeMap::new();
        for item in materials.items.iter().filter(|i| !i.trap && scope.takes(i)) {
            let one = eras.entry(era(&item.book)).or_default();
            one.add(hits_a.contains(&item.id), hits_b.contains(&item.id));
        }
        for (name, pairs) in eras {
            let basis = format!(
                "成对 {} 条：都找到 {}，只第一种 {}，只第二种 {}，都没找到 {}",
                pairs.total(),
                pairs.both,
                pairs.only_a,
                pairs.only_b,
                pairs.neither
            );
            report.metrics.push(Metric {
                key: format!("{}→{}·{name}", a.group, b.group),
                ..metric("找回率差·年代", round(pairs.difference()), basis)
            });
        }
        for ((set, source), mut items) in slices(&materials.items) {
            items.retain(|item| scope.takes(item));
            if items.iter().all(|item| item.trap) {
                continue;
            }
            let caught =
                |traps: &BTreeSet<String>| items.iter().filter(|i| traps.contains(&i.id)).count();
            let side = Sides {
                label: format!("{}→{}", a.group, b.group),
                a: hits_a.clone(),
                b: hits_b.clone(),
                traps_a: caught(&traps_a),
                traps_b: caught(&traps_b),
                items,
            };
            groups
                .entry((set.into(), source.into()))
                .or_default()
                .push(side);
        }
    }
    write_comparisons(&mut report, &groups.into_iter().collect::<Vec<_>>());
    Ok(report)
}

pub fn save(path: &Path, value: &impl Serialize) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| Error::io("建目录", &error))?;
    }
    let text = serde_json::to_string_pretty(value)
        .map_err(|_| Error::new("LAB_IO", "结果写不成 JSON", "看程序"))?;
    fs::write(path, text + "\n").map_err(|error| Error::io("写文件", &error))
}

// ---- report-check ----

/// 这么多个连续的字（不算空白）和稿件或提示词一样，就算带了原文。
const SHINGLE: usize = 16;

fn squeezed(text: &str) -> Vec<char> {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

fn strings(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) => out.push(text.clone()),
        Value::Array(items) => items.iter().for_each(|one| strings(one, out)),
        Value::Object(fields) => {
            for (name, one) in fields {
                out.push(name.clone());
                strings(one, out);
            }
        }
        _ => {}
    }
}

/// 密钥、账号、路径的样子。返回问题名。
fn leaks(text: &str) -> Option<&'static str> {
    let token = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
    let secret = [
        ("sk-", 16),
        ("Bearer ", 16),
        ("AKIA", 16),
        ("AIza", 30),
        ("ghp_", 30),
        ("github_pat_", 30),
        ("tvly-", 16),
        ("eyJ", 40),
    ]
    .iter()
    .any(|&(prefix, least)| {
        text.match_indices(prefix).any(|(at, _)| {
            !text[..at].ends_with(|c: char| c.is_ascii_alphanumeric())
                && text[at + prefix.len()..]
                    .chars()
                    .take_while(|&c| token(c))
                    .count()
                    >= least
        })
    });
    if secret || text.contains("PRIVATE KEY") {
        return Some("像密钥的字串");
    }
    let email = text.match_indices('@').any(|(at, _)| {
        let before = text[..at].chars().next_back().is_some_and(token);
        let after: String = text[at + 1..].chars().take_while(|&c| token(c)).collect();
        before
            && after
                .rsplit_once('.')
                .is_some_and(|(_, end)| end.len() >= 2 && end.chars().all(char::is_alphabetic))
    });
    if email {
        return Some("像账号（邮箱）的字串");
    }
    let drive = text.match_indices(':').any(|(at, _)| {
        let before: Vec<char> = text[..at].chars().rev().take(2).collect();
        before.first().is_some_and(char::is_ascii_alphabetic)
            && !before.get(1).is_some_and(char::is_ascii_alphanumeric)
            && text[at + 1..].starts_with(['\\', '/'])
    });
    if drive
        || ["/Users/", "/home/", "\\Users\\"]
            .iter()
            .any(|p| text.contains(p))
    {
        return Some("本机路径");
    }
    None
}

fn files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            files(&path, out);
        } else {
            out.push(path);
        }
    }
}

fn check_json(report: &Report, problems: &mut Vec<String>, name: &str) {
    let mut problem = |what: &str| problems.push(format!("{name}：{what}"));
    let plan = &report.plan;
    if report.format != FORMAT {
        problem("格式版本不对");
    }
    if plan.criteria.trim().is_empty() {
        problem("缺判据");
    }
    if plan.samples == 0 {
        problem("缺样本数");
    }
    if plan.stop.trim().is_empty() {
        problem("缺停止条件");
    }
    if report.plan_digest != plan.digest() {
        problem("判据、样本数、停止条件在钉住之后改过");
    }
    if report.plan_locked_at == 0 {
        problem("没有记下计划写好的时间");
    }
    match report.first_call_at {
        Some(at) if at < report.plan_locked_at => problem("计划是在第一次调用之后才写的"),
        None if report.replay_level == "真实调用" => problem("没有第一次调用的时间"),
        _ => {}
    }
    if report.quality_basis != is_quality_level(&report.replay_level) {
        problem("回放级别和能不能当质量依据对不上");
    }
    let concluded = |text: &str| text != PROGRAM_ONLY;
    if !report.quality_basis
        && (report.notice != PROGRAM_ONLY
            || concluded(&report.conclusion)
            || report
                .metrics
                .iter()
                .any(|m| m.name == "结论" && m.value.as_str().is_some_and(concluded)))
    {
        problem("不能当质量依据的报告里写了质量结论");
    }
    if report.metrics.is_empty() {
        problem("一个数也没有");
    }
    for one in &report.metrics {
        if one.basis.trim().is_empty() {
            problem(&format!("“{}”没写依据", one.name));
        }
        let fine = one.value.is_number() || one.value.as_str().is_some_and(|v| !v.is_empty());
        if !fine {
            problem(&format!("“{}”没有值；拿不到要写未知", one.name));
        }
    }
}

/// 查一个报告目录。`corpus` 是拿来比对原文的稿件目录；提示词总在比对里。
pub fn check_dir(dir: &Path, corpus: &[std::path::PathBuf]) -> Result<Vec<String>> {
    let mut found = Vec::new();
    files(dir, &mut found);
    found.sort();
    let mut problems = Vec::new();
    let mut reports = 0;
    // 片段到它所在的文件。
    let mut pieces: HashSet<(Vec<char>, String)> = HashSet::new();
    for path in &found {
        let name = path
            .file_name()
            .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
        let Ok(text) = fs::read_to_string(path) else {
            problems.push(format!("{name}：不是文字文件，查不了"));
            continue;
        };
        let mut texts = vec![text.clone()];
        if path.extension().is_some_and(|end| end == "json") {
            match serde_json::from_str::<Value>(&text) {
                Ok(value) => {
                    texts.clear();
                    strings(&value, &mut texts);
                    match serde_json::from_value::<Report>(value) {
                        Ok(report) => {
                            reports += 1;
                            check_json(&report, &mut problems, &name);
                        }
                        Err(_) => problems.push(format!("{name}：缺项或有认不得的项")),
                    }
                }
                Err(_) => problems.push(format!("{name}：JSON 读不懂")),
            }
        }
        let mut leaked = BTreeSet::new();
        for text in &texts {
            if let Some(what) = leaks(text) {
                leaked.insert(what);
            }
            for piece in squeezed(text).windows(SHINGLE) {
                pieces.insert((piece.to_vec(), name.clone()));
            }
        }
        problems.extend(leaked.iter().map(|what| format!("{name}：带了{what}")));
    }
    if reports == 0 {
        problems.push("目录里没有一份试验报告".into());
    }
    let mut by_piece: std::collections::HashMap<Vec<char>, Vec<String>> = Default::default();
    for (piece, name) in pieces {
        by_piece.entry(piece).or_default().push(name);
    }
    let mut originals: Vec<(&str, String)> = PROMPTS
        .iter()
        .map(|(_, text)| ("提示词", (*text).to_owned()))
        .collect();
    let mut manuscripts = Vec::new();
    for root in corpus {
        files(root, &mut manuscripts);
    }
    for path in manuscripts {
        if let Some("docx" | "txt") = path.extension().and_then(|end| end.to_str()) {
            originals.push(("稿件", read_paragraphs(&path)?.join("\n")));
        }
    }
    let mut copied = BTreeSet::new();
    for (what, text) in originals {
        for piece in squeezed(&text).windows(SHINGLE) {
            for name in by_piece.get(piece).into_iter().flatten() {
                copied.insert(format!("{name}：带了{what}原文"));
            }
        }
    }
    problems.extend(copied);
    Ok(problems)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> Plan {
        Plan {
            criteria: "差至少十个百分点".into(),
            samples: 320,
            stop: "跑完三遍".into(),
            recipes: vec!["read-a".into()],
        }
    }

    fn good() -> Report {
        let mut report = shell("run", &plan(), 100, Some(200), "真实调用");
        report.metrics.push(metric("外发次数", 3, "发送登记"));
        report
    }

    fn check(report: &Report, extra: &str) -> Vec<String> {
        let dir = ai7_tests::new_data_dir();
        save(&dir.join("r.json"), report).unwrap();
        if !extra.is_empty() {
            fs::write(dir.join("notes.md"), extra).unwrap();
        }
        let manuscripts = ai7_tests::new_data_dir();
        fs::write(
            manuscripts.join("a.txt"),
            "那一年的秋天来得特别早，河水也比往常凉了许多。",
        )
        .unwrap();
        check_dir(&dir, &[manuscripts]).unwrap()
    }

    #[test]
    fn a_complete_report_passes() {
        assert_eq!(check(&good(), ""), Vec::<String>::new());
    }

    #[test]
    fn only_a_clear_paired_gain_wins() {
        let ids: Vec<String> = (0..40).map(|i| format!("p{i}")).collect();
        let items: Vec<Item> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                let mut item = Item::conclusion(id);
                item.chapter = (i % 10) as u32;
                item
            })
            .collect();
        let judged = |more: usize| {
            let side = Sides {
                label: "甲→乙".into(),
                items: items.iter().collect(),
                a: ids[..10].iter().cloned().collect(),
                b: ids[..10 + more].iter().cloned().collect(),
                traps_a: 0,
                traps_b: 0,
            };
            let mut report = good();
            write_comparisons(&mut report, &[(Default::default(), vec![side])]);
            report.conclusion
        };
        assert!(judged(20).contains("第二种胜出"), "{}", judged(20));
        // 多找到 2 条：差只有 5 点。
        assert!(judged(2).contains("看不出差别") && judged(2).contains("约需"));
        // 多找到 5 条：差 12.5 点，但精确 p = 0.0625，不算。
        assert!(judged(5).contains("看不出差别"), "{}", judged(5));
    }

    #[test]
    fn missing_or_late_or_edited_plans_are_caught() {
        let mut report = good();
        report.plan.criteria = String::new();
        assert!(check(&report, "").iter().any(|p| p.contains("缺判据")));
        let mut report = good();
        report.plan.samples = 1;
        assert!(check(&report, "").iter().any(|p| p.contains("改过")));
        let mut report = good();
        report.first_call_at = Some(50);
        assert!(check(&report, "").iter().any(|p| p.contains("之后才写")));
        let mut report = good();
        report.metrics[0].basis = String::new();
        assert!(check(&report, "").iter().any(|p| p.contains("依据")));
    }

    #[test]
    fn weak_replay_may_not_conclude() {
        let mut report = shell("run", &plan(), 100, Some(200), "提示词有改动");
        report.metrics.push(metric("结论", "第二种胜出", "成对"));
        assert!(check(&report, "").iter().any(|p| p.contains("质量结论")));
    }

    #[test]
    fn originals_secrets_and_paths_are_caught() {
        for (extra, what) in [
            ("摘录：秋天来得特别早，河水也比往常凉了许多", "稿件原文"),
            (
                &PROMPTS[0].1.chars().take(40).collect::<String>(),
                "提示词原文",
            ),
            (&format!("key sk-{}", "a1".repeat(12)), "密钥"),
            ("联系 someone@example.com", "账号"),
            ("在 C:\\Users\\x\\a.txt", "路径"),
            ("在 /Users/x/a.txt", "路径"),
        ] {
            let problems = check(&good(), extra);
            assert!(
                problems.iter().any(|p| p.contains(what)),
                "{what}: {problems:?}"
            );
        }
        assert_eq!(
            check(&good(), "见 https://example.com/a"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn an_empty_directory_does_not_pass() {
        let problems = check_dir(&ai7_tests::new_data_dir(), &[]).unwrap();
        assert_eq!(problems.len(), 1);
    }

    #[test]
    fn a_plan_cannot_change_after_the_first_run() {
        let work = ai7_tests::new_data_dir();
        let at = plan().lock(&work).unwrap();
        assert_eq!(plan().lock(&work).unwrap(), at);
        let mut changed = plan();
        changed.stop = "看着差不多就停".into();
        assert_eq!(changed.lock(&work).unwrap_err().code, "LAB_PLAN_CHANGED");
    }
}
