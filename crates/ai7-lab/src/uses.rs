//! 审阅标准怎么用，才能少报没问题的，又不丢真错。整份放进细查请求会连真错也少报（见 [`crate::standard`]），
//! 这里拿两遍不带标准的细查当基准，比短标准和先找后复核。

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use crate::{
    Result,
    cli::{Args, judgments, usage},
    materials::{ERAS, Item, Materials, era},
    report::{self, Metric, Report, RunResult, UNKNOWN, metric},
    score::{Finding, Judgments},
    standard::{Arm, WORDING, arm},
    stats::cluster_bootstrap,
};

/// 几遍的平均。
fn mean(each: &[usize]) -> f64 {
    each.iter().sum::<usize>() as f64 / each.len().max(1) as f64
}

/// 两遍基准（不带标准）对一种用法；用法有几遍就取平均。
pub fn compare(
    materials: &Materials,
    base: &[RunResult],
    uses: &[RunResult],
    said: &Judgments,
) -> Result<Report> {
    let [_, _] = base else {
        return Err(usage("--base 要给两遍"));
    };
    let Some(first) = uses.first() else {
        return Err(usage("缺 --arm"));
    };
    if base.iter().any(|one| one.recipe != "proofread-3000")
        || uses.iter().any(|one| one.recipe != first.recipe)
    {
        return Err(usage(
            "--base 要细查 3000 字的两遍，--arm 要同一个配方的几遍",
        ));
    }
    if uses
        .iter()
        .any(|one| one.list_digest != materials.list_digest)
    {
        return Err(usage("--manuscripts 不是这种用法跑的那一份"));
    }
    let arms = |all: &[RunResult]| -> Result<Vec<Arm>> {
        all.iter()
            .map(|one| {
                let held = one.repeats.first();
                held.map(|held| arm(materials, &held.findings, said))
                    .ok_or_else(|| usage("有一边一遍都没跑"))
            })
            .collect()
    };
    let (before, after) = (arms(base)?, arms(uses)?);
    let weakest = uses
        .iter()
        .chain(base)
        .map(|one| &one.level)
        .find(|level| !report::is_quality_level(level))
        .unwrap_or(&first.level);
    let mut out = report::shell(
        "standard-uses",
        &first.plan,
        first.plan_locked_at,
        first.first_call_at,
        weakest,
    );
    for one in base.iter().chain(uses) {
        out.groups.push(one.group.clone());
        out.recipes.push(format!("{}@{}", one.recipe, one.version));
        out.metrics.extend(one.usage.iter().map(|cost| Metric {
            key: one.group.clone(),
            ..cost.clone()
        }));
    }
    let chars = materials.chapter_chars();
    // 待对底本按没找到算、按找到算，各自有没有守住找回率。
    let mut held = [true, true];
    for name in ERAS {
        let planted: Vec<&Item> = materials
            .items
            .iter()
            .filter(|one| era(&one.book) == name && !one.trap && !one.cross)
            .collect();
        if planted.is_empty() {
            continue;
        }
        let mut push = |what: &str, value: Value, basis: String| {
            out.metrics.push(Metric {
                key: name.to_owned(),
                ..metric(what, value, basis)
            });
        };
        let hits = |arm: &Arm, aside: bool| {
            let found = |one: &&&Item| {
                arm.firm.hits.contains(&one.id) || aside && arm.aside.contains(&one.id)
            };
            planted.iter().filter(found).count()
        };
        let twice: Vec<usize> = before.iter().map(|one| hits(one, false)).collect();
        let swing = twice[0].abs_diff(twice[1]);
        let floor = mean(&twice) - swing as f64;
        let of = format!("章内埋错 {} 条", planted.len());
        for (n, one) in twice.iter().enumerate() {
            push(
                &format!("找回条数·基准第{}遍", n + 1),
                json!(one),
                of.clone(),
            );
        }
        push(
            "找回条数·至少要有",
            report::round(floor),
            format!("两遍基准的平均减去两遍的差 {swing}"),
        );
        for (aside, how) in [(false, "待对底本算没找到"), (true, "待对底本算找到")] {
            let each: Vec<usize> = after.iter().map(|one| hits(one, aside)).collect();
            let kept = mean(&each) >= floor - 1e-9;
            held[usize::from(aside)] &= kept;
            push(
                &format!("找回条数·{how}"),
                report::round(mean(&each)),
                format!(
                    "{of}；各遍 {each:?}；{}",
                    if kept { "没低过线" } else { "低过线" }
                ),
            );
        }
        let ids = |pick: &dyn Fn(&str) -> bool| -> Vec<String> {
            let picked = planted.iter().filter(|one| pick(&one.id));
            picked.map(|one| one.id.clone()).collect()
        };
        let hit = |arm: &Arm, id: &str| arm.firm.hits.contains(id);
        // 复核接在对应的那一遍后面，只和那一遍比；另跑的和两遍都比。
        let paired = after.len() == before.len();
        for (what, listed) in [
            (
                "基准第1遍找到、第2遍没找到",
                ids(&|id| hit(&before[0], id) && !hit(&before[1], id)),
            ),
            (
                "基准第2遍找到、第1遍没找到",
                ids(&|id| hit(&before[1], id) && !hit(&before[0], id)),
            ),
            (
                "基准找到、这种用法没报也没列待对底本",
                ids(&|id| {
                    let lost =
                        |b: &Arm, a: &Arm| hit(b, id) && !hit(a, id) && !a.aside.contains(id);
                    if paired {
                        before.iter().zip(&after).any(|(b, a)| lost(b, a))
                    } else {
                        after.iter().any(|a| before.iter().all(|b| lost(b, a)))
                    }
                }),
            ),
            (
                "埋错列为待对底本",
                ids(&|id| after.iter().any(|a| a.aside.contains(id))),
            ),
            (
                "两遍基准都没找到、这种用法找到",
                ids(&|id| !before.iter().any(|b| hit(b, id)) && after.iter().any(|a| hit(a, id))),
            ),
        ] {
            push(what, json!(listed.len()), "编号另列".into());
            out.ids.insert(format!("{name} {what}"), listed);
        }
        let read: u64 = chars
            .iter()
            .filter(|((book, _, _), _)| era(book) == name)
            .map(|(_, n)| n)
            .sum();
        for (what, arms, aside) in [
            ("基准", &before, false),
            ("这种用法", &after, false),
            ("这种用法·待对底本也算", &after, true),
        ] {
            for (kinds, only) in [("A到D", true), ("全部", false)] {
                let each: Vec<usize> = arms
                    .iter()
                    .map(|one| {
                        let mine = |f: &&&Finding| {
                            era(&f.book) == name
                                && (!only || WORDING.contains(&f.category.as_str()))
                        };
                        let mut n = one.firm.pending.iter().filter(|f| mine(&f)).count();
                        if aside {
                            n += one.aside_pending.iter().filter(|f| mine(&f)).count();
                        }
                        n
                    })
                    .collect();
                push(
                    &format!("每万字没对上的意见·{what}·{kinds}"),
                    report::round(mean(&each) / read.max(1) as f64 * 1e4),
                    format!("读了 {read} 字；各遍 {each:?} 条"),
                );
            }
        }
    }
    let mut fewer = [false, false];
    for aside in [false, true] {
        // 平均要除以遍数，先乘成整数再自助。
        let (na, nb) = (after.len() as i64, before.len() as i64);
        let mut clusters: BTreeMap<_, (i64, u64)> = chars
            .iter()
            .filter(|((book, _, _), _)| era(book) != ERAS[0])
            .map(|(key, n)| (key.clone(), (0, n * (na * nb) as u64)))
            .collect();
        let mut totals = [Vec::new(), Vec::new()];
        for (side, arms, step) in [(0, &before, -na), (1, &after, nb)] {
            for one in arms {
                let extra: &[Finding] = if aside { &one.aside_pending } else { &[] };
                let mut n = 0;
                for f in one.firm.pending.iter().chain(extra) {
                    let chapter = materials.chapter(&f.book, &f.variant, f.paragraph);
                    let key = (f.book.clone(), f.variant.clone(), chapter);
                    if WORDING.contains(&f.category.as_str())
                        && let Some(cluster) = clusters.get_mut(&key)
                    {
                        cluster.0 += step;
                        n += 1;
                    }
                }
                totals[side].push(n);
            }
        }
        let clusters: Vec<(i64, u64)> = clusters.into_values().collect();
        let boot = cluster_bootstrap(&clusters, 10_000);
        let (x, y) = (mean(&totals[0]), mean(&totals[1]));
        let less = if x == 0.0 { 0.0 } else { 1.0 - y / x };
        fewer[usize::from(aside)] = less >= 0.30 - 1e-9 && boot.is_some_and(|b| b.1 < 0.0);
        let how = if aside {
            "待对底本也算"
        } else {
            "待对底本不算"
        };
        let basis = format!(
            "早期白话和古典，A 到 D 类没对上的：基准各遍 {:?} 条，这种用法各遍 {:?} 条",
            totals[0], totals[1]
        );
        out.metrics.push(metric(
            &format!("没对上的用字类意见少了几成·{how}"),
            report::round(less),
            basis,
        ));
        for (what, value) in [("下界", boot.map(|b| b.0)), ("上界", boot.map(|b| b.1))] {
            out.metrics.push(metric(
                &format!("每万字差的95%{what}·自助·{how}"),
                value.map_or_else(|| json!(UNKNOWN), |v| report::round(v * 1e4)),
                "按书×章为簇配对自助 1 万次",
            ));
        }
    }
    if out.quality_basis {
        out.conclusion = match (fewer[0], held) {
            (true, [true, _]) => "可以这样用：没对上的用字类意见少三成以上，找回率没低过基准自己的波动。没对上的不都是误报".into(),
            (true, [false, true]) => {
                "有条件：要把待对底本单列给编辑看，找回率才没低过基准自己的波动；没对上的用字类意见少三成以上".into()
            }
            (down, [strict, _]) => {
                let mut why = BTreeSet::new();
                if !down {
                    why.insert("没对上的用字类意见没有明显减少");
                }
                if !strict {
                    why.insert("找回率低过了基准自己的波动");
                }
                format!("看不出：{}", why.into_iter().collect::<Vec<_>>().join("；"))
            }
        };
    }
    Ok(out)
}

pub(crate) fn command(args: &Args) -> Result<()> {
    let read = |name: &str| -> Result<Vec<RunResult>> {
        args.all(name)
            .iter()
            .map(|path| RunResult::read(path.as_ref()))
            .collect()
    };
    let (base, uses) = (read("base")?, read("arm")?);
    let report = compare(&args.materials()?, &base, &uses, &judgments(args)?)?;
    let name = format!("standard-uses-{}.json", uses[0].group);
    report::save(&args.path("out")?.join(name), &report)
}
