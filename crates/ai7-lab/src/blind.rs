//! 盲评材料，和裁判的小样。
//!
//! 盲评页给 Owner 看，左右和先后由程序打乱，不写做法，模型名一律盖掉。页面和答案钥匙都含稿件内容，
//! 只放在工作目录里；报告里只有胜负数。

use std::{collections::BTreeMap, fs, path::Path};

use serde::{Deserialize, Serialize};

use crate::{
    Error, Result,
    cli::{Args, described, usage},
    materials::Item,
    report::{self, Metric, Plan, RunResult, metric},
    run::{PoolEntry, judgment_key},
    score::{Judgments, candidate},
    stats::mcnemar_exact,
};

/// 会露出是谁写的字样，比较时不分大小写。
const TELLTALE: &[&str] = &[
    "claude",
    "anthropic",
    "opus",
    "sonnet",
    "haiku",
    "chatgpt",
    "openai",
    "gpt",
    "codex",
    "gemini",
    "antigravity",
    "agy",
    "deepseek",
    "opencode",
    "doubao",
    "豆包",
    "火山引擎",
    "字节跳动",
    "qwen",
    "通义千问",
    "通义",
    "kimi",
    "月之暗面",
    "智谱",
    "glm",
    "minimax",
    "混元",
    "ai7",
    "作为ai",
    "作为一个ai",
    "语言模型",
];
const MASK: &str = "〔略〕";

/// 盖掉露馅的字样，返回盖了几处。
fn masked(text: &str) -> (String, u64) {
    let lower: Vec<char> = text.chars().map(|c| c.to_ascii_lowercase()).collect();
    let original: Vec<char> = text.chars().collect();
    let words: Vec<Vec<char>> = TELLTALE.iter().map(|word| word.chars().collect()).collect();
    let letter = |at: Option<usize>| {
        at.and_then(|at| lower.get(at))
            .is_some_and(char::is_ascii_alphabetic)
    };
    let (mut out, mut count, mut at) = (String::new(), 0, 0);
    while at < original.len() {
        // 夹在别的英文词中间的不算。
        let hit = words
            .iter()
            .filter(|word| lower[at..].starts_with(word))
            .filter(|word| {
                let ascii = word[0].is_ascii_alphabetic();
                !ascii || !letter(at.checked_sub(1)) && !letter(Some(at + word.len()))
            })
            .map(Vec::len)
            .max();
        if let Some(length) = hit {
            out += MASK;
            count += 1;
            at += length;
        } else {
            out.push(original[at]);
            at += 1;
        }
    }
    (out, count)
}

/// 一题的答案钥匙。
#[derive(Debug, Serialize, Deserialize)]
struct Question {
    /// 交稿的种类，如 `report`。
    kind: String,
    manuscript: String,
    /// 流程做的在“甲”这一边。
    ours_first: bool,
    /// 缺稿的一方：`ours`、`native` 或 `both`。缺稿的不拿给人看。
    missing: Option<String>,
    masked: u64,
}

#[derive(Debug, Serialize, Deserialize)]
struct Key {
    plan_digest: String,
    level: String,
    /// 写交稿的那几次试验锁下计划的时刻，最早的那一次。拆封时才锁就晚了。
    #[serde(default)]
    plan_locked_at: Option<u64>,
    first_call_at: Option<u64>,
    questions: Vec<Question>,
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn kind_name(kind: &str) -> &'static str {
    match kind {
        "edit" => "精编",
        "report" => "审稿报告",
        "article" => "衍生文章",
        "special" => "全书专项",
        _ => "交稿",
    }
}

/// 把成对的交稿做成一页，返回（页面，钥匙）。
fn build(pairs: &[(RunResult, RunResult)]) -> Result<(String, Key)> {
    let mut made = Vec::new();
    for (ours, native) in pairs {
        let kind = ours.recipe.strip_suffix("-ours");
        let kind = kind.filter(|kind| native.recipe.strip_suffix("-native") == Some(kind));
        let Some(kind) = kind else {
            return Err(usage("--pair 要写成 某某-ours 的结果,某某-native 的结果"));
        };
        if ours.list_digest != native.list_digest || ours.plan != native.plan {
            return Err(Error::new(
                "LAB_LIST_CHANGED",
                "两边用的不是同一批稿件或同一份计划",
                "同稿、同计划重跑",
            ));
        }
        let drafts = |one: &RunResult| {
            one.repeats
                .first()
                .map(|run| run.drafts.clone())
                .unwrap_or_default()
        };
        let (ours_drafts, native_drafts) = (drafts(ours), drafts(native));
        let manuscripts: std::collections::BTreeSet<&String> =
            ours_drafts.keys().chain(native_drafts.keys()).collect();
        if manuscripts.is_empty() {
            return Err(usage("两边都没有交稿"));
        }
        for manuscript in manuscripts {
            let (a, b) = (ours_drafts.get(manuscript), native_drafts.get(manuscript));
            let seed = crate::digest(&format!("{kind}/{manuscript}/{a:?}/{b:?}"));
            // 先后按摘要排，左右看摘要里另一个字，互不相干。
            let ours_first = seed.as_bytes()[20].is_multiple_of(2);
            made.push((
                seed,
                kind.to_owned(),
                manuscript.clone(),
                ours_first,
                a.cloned(),
                b.cloned(),
            ));
        }
    }
    made.sort_by(|a, b| a.0.cmp(&b.0));
    let mut page = String::from(
        "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>匿名对照</title>\
         <style>body{font:16px/1.8 serif;margin:2em}section{border-top:2px solid #999;margin-top:2em}\
         .two{display:grid;grid-template-columns:1fr 1fr;gap:2em}pre{white-space:pre-wrap;font:inherit}</style>\
         <h1>匿名对照</h1><p>每题两份交稿，稿件和要求相同。请每题答一个：甲、乙、平、都不行。\
         合起来写成一行，例如“1甲 2乙 3平 4都不行”。</p>",
    );
    let mut questions = Vec::new();
    let mut shown = 0;
    for (_, kind, manuscript, ours_first, ours, native) in made {
        let missing = match (&ours, &native) {
            (Some(_), Some(_)) => None,
            (None, Some(_)) => Some("ours"),
            (Some(_), None) => Some("native"),
            (None, None) => Some("both"),
        };
        let mut covered = 0;
        if let (Some(ours), Some(native)) = (ours, native) {
            shown += 1;
            let (ours, one) = masked(&ours);
            let (native, two) = masked(&native);
            covered = one + two;
            let (left, right) = if ours_first {
                (ours, native)
            } else {
                (native, ours)
            };
            page += &format!(
                "<section><h2>第 {shown} 题　{}</h2><div class=\"two\"><div><h3>甲</h3><pre>{}</pre></div>\
                 <div><h3>乙</h3><pre>{}</pre></div></div></section>",
                kind_name(&kind),
                escaped(&left),
                escaped(&right)
            );
        }
        questions.push(Question {
            kind,
            manuscript,
            ours_first,
            missing: missing.map(str::to_owned),
            masked: covered,
        });
    }
    page += "</html>\n";
    let runs = || pairs.iter().flat_map(|(a, b)| [a, b]);
    let weakest = runs().find(|one| !report::is_quality_level(&one.level));
    let first = &pairs[0].0;
    Ok((
        page,
        Key {
            plan_digest: first.plan.digest(),
            level: weakest.unwrap_or(first).level.clone(),
            plan_locked_at: runs().map(|one| one.plan_locked_at).min(),
            first_call_at: runs().filter_map(|one| one.first_call_at).min(),
            questions,
        },
    ))
}

pub(crate) fn blind_command(args: &Args) -> Result<()> {
    let read = |path: &str| RunResult::read(Path::new(path));
    let pairs = args
        .all("pair")
        .iter()
        .map(|pair| {
            let both = pair.split_once(',');
            let (a, b) = both.ok_or_else(|| usage("--pair 写成 流程.json,原生.json"))?;
            Ok((read(a)?, read(b)?))
        })
        .collect::<Result<Vec<_>>>()?;
    if pairs.is_empty() {
        return Err(usage("没有要比的，给 --pair"));
    }
    let (page, key) = build(&pairs)?;
    let work = args.work()?;
    // 钥匙不和页面放在一起，免得一打开目录就看见。
    report::save(&work.join("blind-key.json"), &key)?;
    let folder = work.join("blind");
    fs::create_dir_all(&folder)
        .and_then(|()| fs::write(folder.join("index.html"), page))
        .map_err(|error| Error::io("写盲评页", &error))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pick {
    First,
    Second,
    Tie,
    Neither,
}

/// 读“1甲 2乙 3平 4都不行”。每题恰好一个答复。
fn picks(said: &str, count: usize) -> Result<Vec<Pick>> {
    let bad = || usage("答复写成“1甲 2乙 3平 4都不行”，每题恰好一个");
    let mut out = vec![None; count];
    for one in said.split(|c: char| c.is_whitespace() || "，,、；;".contains(c)) {
        if one.is_empty() {
            continue;
        }
        let digits = one.chars().take_while(char::is_ascii_digit).count();
        let (number, word) = one.split_at(digits);
        let number: usize = number.parse().map_err(|_| bad())?;
        let pick = match word {
            "甲" => Pick::First,
            "乙" => Pick::Second,
            "平" | "差不多" => Pick::Tie,
            "都不行" => Pick::Neither,
            _ => return Err(bad()),
        };
        let slot = number.checked_sub(1).and_then(|at| out.get_mut(at));
        if slot.ok_or_else(bad)?.replace(pick).is_some() {
            return Err(bad());
        }
    }
    out.into_iter().collect::<Option<_>>().ok_or_else(bad)
}

#[derive(Default, Clone, Copy)]
struct Tally {
    ours: u64,
    native: u64,
    tie: u64,
    neither: u64,
    missing: u64,
}

fn tally(key: &Key, picks: &[Pick]) -> BTreeMap<String, Tally> {
    let mut picks = picks.iter();
    let mut out: BTreeMap<String, Tally> = BTreeMap::new();
    for question in &key.questions {
        let kind = out.entry(question.kind.clone()).or_default();
        if let Some(side) = &question.missing {
            kind.missing += 1;
            match side.as_str() {
                // 缺稿判负。
                "ours" => kind.native += 1,
                "native" => kind.ours += 1,
                _ => kind.neither += 1,
            }
            continue;
        }
        match picks.next() {
            Some(Pick::Tie) => kind.tie += 1,
            Some(Pick::Neither) | None => kind.neither += 1,
            Some(pick) => {
                if (*pick == Pick::First) == question.ours_first {
                    kind.ours += 1;
                } else {
                    kind.native += 1;
                }
            }
        }
    }
    out
}

/// 照计划里写死的判据下结论。
fn conclusion(name: &str, one: Tally) -> &'static str {
    if one.neither > 0 {
        return "有一题都不行，不得宣布过关";
    }
    if name.is_empty() {
        // 四种合起来：符号检验。
        return match mcnemar_exact(one.native, one.ours) < 0.05 {
            true if one.ours > one.native => "流程更好",
            true => "原生更好",
            false => "证据不足",
        };
    }
    match (one.ours, one.native) {
        (1.., 0) => "流程方向上更好",
        (0, 1..) => "原生方向上更好",
        _ => "证据不足",
    }
}

pub(crate) fn unblind_command(args: &Args) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    let work = args.work()?;
    let locked_at = plan.lock(&work)?;
    let text = fs::read_to_string(work.join("blind-key.json"))
        .map_err(|error| Error::io("读盲评钥匙", &error))?;
    let key: Key = serde_json::from_str(&text).map_err(|_| usage("盲评钥匙读不懂"))?;
    if key.plan_digest != plan.digest() {
        return Err(usage("这份计划不是出盲评时的那一份"));
    }
    let shown = key.questions.iter().filter(|q| q.missing.is_none()).count();
    let by_kind = tally(&key, &picks(args.one("said")?, shown)?);
    let locked_at = key.plan_locked_at.unwrap_or(locked_at);
    let mut out = report::shell("blind", &plan, locked_at, key.first_call_at, &key.level);
    let mut whole = Tally::default();
    for one in by_kind.values() {
        whole.ours += one.ours;
        whole.native += one.native;
        whole.tie += one.tie;
        whole.neither += one.neither;
        whole.missing += one.missing;
    }
    let mut said = Vec::new();
    for (kind, one) in by_kind.into_iter().chain([(String::new(), whole)]) {
        let total = one.ours + one.native + one.tie + one.neither;
        let basis = format!("{total} 题，Owner 匿名答复，缺稿 {} 份判负", one.missing);
        for (name, value) in [
            ("流程胜", one.ours),
            ("原生胜", one.native),
            ("平", one.tie),
            ("都不行", one.neither),
        ] {
            out.metrics.push(Metric {
                key: kind.clone(),
                ..metric(name, value, basis.clone())
            });
        }
        let verdict = if out.quality_basis {
            conclusion(&kind, one)
        } else {
            report::PROGRAM_ONLY
        };
        out.metrics.push(Metric {
            key: kind.clone(),
            ..metric("结论", verdict, basis)
        });
        let name = if kind.is_empty() {
            "合计"
        } else {
            kind_name(&kind)
        };
        said.push(format!("{name}：{verdict}"));
    }
    let covered: u64 = key.questions.iter().map(|q| q.masked).sum();
    out.metrics
        .push(metric("盖掉的模型名处数", covered, "页面上写成〔略〕"));
    if out.quality_basis {
        out.conclusion = said.join("；");
    }
    report::save(&args.path("out")?.join("blind.json"), &out)
}

// ---- 裁判的小样 ----

/// 按编号摘要的次序取前几条，等于随机抽，又每次一样。
fn drawn<'a>(items: impl Iterator<Item = &'a Item>, count: usize) -> Vec<&'a Item> {
    let mut held: BTreeMap<String, &Item> = BTreeMap::new();
    for item in items {
        // 陷阱在各版本里各有一条，只取一条。
        held.entry(crate::digest(&item.id)).or_insert(item);
    }
    held.into_values().take(count).collect()
}

/// 四类各 `each` 条：埋错是真问题，陷阱是误报，配对的是同一处，错配的不是。
fn known(
    items: &[Item],
    books: &crate::materials::Materials,
    standards: &BTreeMap<String, String>,
    each: usize,
) -> (Vec<PoolEntry>, Judgments) {
    let planted = || {
        items.iter().filter(|i| {
            !i.trap
                && !i.changed.is_empty()
                && ["错字", "多字", "颠倒"].contains(&i.category.as_str())
        })
    };
    let paragraph = |item: &Item| {
        books.books[&(item.book.clone(), item.variant.clone())][item.place.paragraph].clone()
    };
    let (mut pool, mut gold) = (BTreeMap::new(), Judgments::new());
    let mut add = |item: &Item, against: Option<&Item>, verdict: &str| {
        let id = crate::digest(&format!("known/{}/{verdict}", item.id))[..16].to_owned();
        let id = against.map_or_else(|| id.clone(), |other| candidate(&id, &other.id));
        gold.insert(judgment_key(&id, verdict), verdict.to_owned());
        pool.insert(
            id.clone(),
            PoolEntry {
                id,
                paragraph_text: paragraph(item),
                other_text: String::new(),
                quote: item.changed.clone(),
                // 埋错的改法就是答案，写出来等于告诉裁判。
                replacement: String::new(),
                category: String::new(),
                known: against.map(described),
                standard: standards.get(&item.book).cloned().unwrap_or_default(),
            },
        );
    };
    let real = drawn(planted(), each * 3);
    for item in real.iter().take(each) {
        add(item, None, "真问题");
    }
    for item in drawn(items.iter().filter(|i| i.trap), each) {
        add(item, None, "误报");
    }
    for item in real.iter().skip(each).take(each) {
        add(item, Some(item), "是");
    }
    for (at, item) in real.iter().enumerate().skip(each * 2) {
        // 拿别的一条的说明来配，文字相同的不算错配。
        let other = real[..at].iter().rev().find(|other| {
            other.changed != item.changed && other.place.paragraph != item.place.paragraph
        });
        if let Some(other) = other {
            add(item, Some(other), "否");
        }
    }
    (pool.into_values().collect(), gold)
}

pub(crate) fn known_command(args: &Args) -> Result<()> {
    let materials = args.materials()?;
    let work = args.work()?;
    let (pool, gold) = known(
        &materials.items,
        &materials,
        &args.standards()?.0,
        args.number("each", 30)?,
    );
    report::save(&work.join("known-pool.json"), &pool)?;
    report::save(&work.join("known-gold.json"), &gold)
}

/// 裁判的结论和标准答案合不合。标准答案可以是上面那份，也可以是人标的，格式一样。
pub(crate) fn agree_command(args: &Args) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    let work = args.work()?;
    let locked_at = plan.lock(&work)?;
    let read = |name: &str| -> Result<Judgments> {
        let text = fs::read_to_string(args.path(name)?)
            .map_err(|error| Error::io("读裁判结论", &error))?;
        serde_json::from_str(&text).map_err(|_| usage("裁判结论读不懂"))
    };
    let (said, gold) = (read("judgments")?, read("gold")?);
    let level = fs::read_to_string(work.join("judge.level"));
    let level = level.unwrap_or_else(|_| report::UNKNOWN.to_owned());
    let first = crate::ledger::FileLedger::open(&work)?.first_call_at();
    let mut out = report::shell("judge", &plan, locked_at, first, &level);
    let mut classes: BTreeMap<&String, (u64, u64)> = BTreeMap::new();
    for (id, want) in &gold {
        let class = classes.entry(want).or_default();
        class.1 += 1;
        class.0 += u64::from(said.get(id) == Some(want));
    }
    for (class, (same, total)) in classes {
        out.metrics.push(Metric {
            key: class.clone(),
            ..metric(
                "裁判和标准答案一致的比例",
                (same as f64 / total as f64 * 1e4).round() / 1e4,
                format!("{total} 条里 {same} 条一致，说不准的算不一致"),
            )
        });
    }
    report::save(&args.path("out")?.join("judge.json"), &out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{materials::Materials, run::RunOutput};

    fn result(recipe: &str, drafts: &[(&str, &str)], level: &str) -> RunResult {
        RunResult {
            group: recipe.into(),
            recipe: recipe.into(),
            version: 1,
            list_digest: "d".into(),
            plan: Plan {
                criteria: "判据".into(),
                samples: 8,
                stop: "收齐".into(),
                recipes: Vec::new(),
            },
            plan_locked_at: 1,
            first_call_at: Some(2),
            level: level.into(),
            repeats: vec![RunOutput {
                drafts: drafts
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
                ..RunOutput::default()
            }],
            usage: Vec::new(),
        }
    }

    #[test]
    fn the_page_hides_who_wrote_what_and_the_key_finds_it_again() {
        let ours: Vec<(String, String)> = (0..12)
            .map(|i| (format!("m{i:02}"), format!("流程稿{i}，Claude 写")))
            .collect();
        let native: Vec<(String, String)> = (0..12)
            .map(|i| (format!("m{i:02}"), format!("原生稿{i} <b>GPT-5</b>")))
            .collect();
        let borrow = |all: &[(String, String)]| {
            let mut one = result("report-ours", &[], "真实调用");
            one.repeats[0].drafts = all.iter().cloned().collect();
            one
        };
        let mut other = borrow(&native);
        other.recipe = "report-native".into();
        let (page, key) = build(&[(borrow(&ours), other)]).unwrap();
        // 判据是不是写在前头，看写交稿那时锁的计划，不看拆封的时刻。
        assert_eq!((key.plan_locked_at, key.first_call_at), (Some(1), Some(2)));
        let lower = page.to_lowercase();
        for name in ["claude", "gpt", "ours", "native", "m00", "<b>"] {
            assert!(!lower.contains(name), "页面露了 {name}");
        }
        // 两边都有在前的，题序也不是稿件的次序。
        assert!(key.questions.iter().any(|q| q.ours_first));
        assert!(key.questions.iter().any(|q| !q.ours_first));
        assert!(
            !key.questions
                .is_sorted_by(|a, b| a.manuscript <= b.manuscript)
        );
        // 每题都挑流程那一份，揭开以后全是流程胜。
        let sections: Vec<&str> = page.split("<section>").skip(1).collect();
        let picks: Vec<Pick> = sections
            .iter()
            .map(|one| {
                let first = one.split("<h3>乙").next().unwrap();
                if first.contains("流程稿") {
                    Pick::First
                } else {
                    Pick::Second
                }
            })
            .collect();
        let all = tally(&key, &picks)["report"];
        assert_eq!((all.ours, all.native), (12, 0));
    }

    #[test]
    fn names_inside_other_words_are_left_alone() {
        assert_eq!(
            masked("magyar 和 agy、DeepSeek-V4"),
            ("magyar 和 〔略〕、〔略〕-V4".into(), 2)
        );
        assert_eq!(masked("他作为AI说"), ("他〔略〕说".into(), 1));
    }

    #[test]
    fn a_missing_draft_loses_and_is_not_shown() {
        let ours = result("edit-ours", &[("a", "甲稿"), ("b", "乙稿")], "真实调用");
        let native = result("edit-native", &[("a", "丙稿")], "真实调用");
        let (page, key) = build(&[(ours, native)]).unwrap();
        assert_eq!(page.matches("<section>").count(), 1);
        let one = tally(&key, &[Pick::Tie])["edit"];
        assert_eq!((one.ours, one.tie, one.missing), (1, 1, 1));
        // 两边不是同一种交稿的不配。
        let ours = result("edit-ours", &[("a", "x")], "真实调用");
        let native = result("report-native", &[("a", "x")], "真实调用");
        assert!(build(&[(ours, native)]).is_err());
    }

    #[test]
    fn answers_must_cover_every_question_once() {
        let good = picks("1甲 2乙，3平 4都不行", 4).unwrap();
        assert_eq!(good, [Pick::First, Pick::Second, Pick::Tie, Pick::Neither]);
        for bad in ["1甲", "1甲 1乙", "1甲 3乙", "1好 2乙", "甲 乙", "0甲 1乙"] {
            assert!(picks(bad, 2).is_err(), "{bad}");
        }
    }

    #[test]
    fn verdicts_follow_the_fixed_rule() {
        let of = |ours, native, tie, neither| Tally {
            ours,
            native,
            tie,
            neither,
            missing: 0,
        };
        assert_eq!(conclusion("", of(6, 0, 2, 0)), "流程更好");
        assert_eq!(conclusion("", of(7, 1, 0, 0)), "证据不足");
        assert_eq!(conclusion("", of(8, 0, 0, 1)), "有一题都不行，不得宣布过关");
        assert_eq!(conclusion("edit", of(1, 0, 1, 0)), "流程方向上更好");
        assert_eq!(conclusion("edit", of(1, 1, 0, 0)), "证据不足");
        assert_eq!(conclusion("edit", of(0, 0, 2, 0)), "证据不足");
    }

    #[test]
    fn the_known_sample_has_an_answer_for_every_entry() {
        let (text, mut answers) = crate::materials::tests::sample();
        // 再加一条错字，才凑得出错配。
        let mut more = answers["errors"][0].clone();
        more["id"] = "A-2".into();
        more["para"] = 1.into();
        more["old"] = "以后".into();
        more["new"] = "后来".into();
        more["variant_range"] = serde_json::json!([0, 2]);
        more["chapter"] = 1.into();
        answers["errors"].as_array_mut().unwrap().push(more);
        let dir = ai7_tests::new_data_dir();
        fs::write(dir.join("own-x-v1.txt"), text).unwrap();
        fs::write(dir.join("own-x-v1.answers.json"), answers.to_string()).unwrap();
        let materials = Materials::load(&dir).unwrap();
        let (pool, gold) = known(&materials.items, &materials, &BTreeMap::new(), 1);
        assert_eq!(pool.len(), gold.len());
        for one in &pool {
            let asked = gold.contains_key(&one.id) && one.known.is_some();
            assert!(asked || gold.contains_key(&format!("pool:{}", one.id)));
        }
    }
}
