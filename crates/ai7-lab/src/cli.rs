//! 命令行。参数都写成 `--名字 值`，只有 `--real` 是开关。

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::ExitCode,
};

use ai7_model::{
    cli::OfficialClient,
    http::{Format, Secret},
};
use ai7_replay::{FakeClock, Library, Player};
use serde::Deserialize;

use crate::{
    Error, Result,
    engine::{Channel, Engine, FileJournal},
    ledger::FileLedger,
    materials::{Materials, read_paragraphs},
    recipe, repeats,
    report::{self, Plan, RunResult, Sides},
    run::{self, Extras, PoolEntry},
    score::{Finding, Judgments, candidate, score},
    update,
};

const USAGE: &str = "子命令：
  recipes                       列出配方
  materials --manuscripts        核对素材目录，打印读到多少条
  run      --recipe --group --plan --manuscripts --work --out [--repeats 3] [--rules] [--skills] [通道]
  report   --result --manuscripts --out [--judgments]
  compare  --pair a.json,b.json（可多次） --manuscripts --out [--judgments]
  pool     --result（可多次） --manuscripts --work [--judgments]
  judge    --pool --plan --work [通道]
  update   --group --plan --old --new --expected 编号.expected.json --work --out [通道]
  repeats  --work --out
  report-check 目录 [--corpus 目录（可多次）]
分支因同错停下后，修好原因可加 --resume-stopped 继续；发过的键照旧不重发。
通道：默认回放，用 --replay 录制.json（可多次）和 --model；
      真实调用要 --real --channel 配置.json，且工作目录里有授权标记 real-calls.authorized（内容是计划指纹）。
--manuscripts 是 T-302 的 tool.py build 写出的目录。--work 必须在 .runtime/ 下面。";

struct Args {
    values: BTreeMap<String, Vec<String>>,
    plain: Vec<String>,
    real: bool,
    resume: bool,
}

fn usage(why: &str) -> Error {
    Error::new("LAB_USAGE", why.to_owned(), "不带参数运行可看用法")
}

impl Args {
    fn read(words: &[String]) -> Result<Self> {
        let mut args = Self {
            values: BTreeMap::new(),
            plain: Vec::new(),
            real: false,
            resume: false,
        };
        let mut words = words.iter();
        while let Some(word) = words.next() {
            if word == "--real" {
                args.real = true;
            } else if word == "--resume-stopped" {
                args.resume = true;
            } else if let Some(name) = word.strip_prefix("--") {
                let value = words.next().ok_or_else(|| usage("有参数缺值"))?;
                args.values
                    .entry(name.to_owned())
                    .or_default()
                    .push(value.clone());
            } else {
                args.plain.push(word.clone());
            }
        }
        Ok(args)
    }

    fn one(&self, name: &str) -> Result<&str> {
        self.values
            .get(name)
            .and_then(|v| v.last())
            .map(String::as_str)
            .ok_or_else(|| usage(&format!("缺 --{name}")))
    }

    fn all(&self, name: &str) -> &[String] {
        self.values.get(name).map_or(&[], Vec::as_slice)
    }

    fn path(&self, name: &str) -> Result<PathBuf> {
        Ok(PathBuf::from(self.one(name)?))
    }

    /// 书稿的衍生内容只许落在 `.runtime/` 下面。
    fn work(&self) -> Result<PathBuf> {
        let path = std::path::absolute(self.path("work")?)
            .map_err(|error| Error::io("解析工作目录", &error))?;
        let inside = path.components().any(|part| part.as_os_str() == ".runtime")
            && !path.components().any(|part| part.as_os_str() == "..");
        if !inside {
            return Err(usage("--work 必须在 .runtime/ 下面"));
        }
        Ok(path)
    }

    fn materials(&self) -> Result<Materials> {
        Materials::load(&self.path("manuscripts")?)
    }
}

#[derive(Deserialize)]
#[serde(tag = "track", rename_all = "snake_case", deny_unknown_fields)]
enum ChannelFile {
    Http {
        format: String,
        endpoint: String,
        model: String,
        provider: String,
        /// 放密钥的环境变量名。密钥本身不写进任何文件。
        key_env: String,
        max_output_tokens: u32,
    },
    Cli {
        client: String,
        program: PathBuf,
        model: String,
    },
}

/// 两样都有才开真实调用：`--real` 和内容等于计划指纹的授权标记。
fn channel(args: &Args, plan: &Plan, work: &Path) -> Result<Channel> {
    if !args.real {
        if args.values.contains_key("channel") {
            return Err(usage("给了 --channel 但没给 --real，不知道要不要真发"));
        }
        let mut library = Library::default();
        for path in args.all("replay") {
            let text = fs::read_to_string(path).map_err(|error| Error::io("读录制", &error))?;
            library.load(&text).map_err(|error| {
                Error::new("LAB_NO_RECORDING", error.to_string(), "修好录制文件")
            })?;
        }
        if library.is_empty() {
            return Err(usage("没有录制。回放要给 --replay；真实调用默认关闭"));
        }
        return Ok(Channel::Replay {
            player: Box::new(Player::new(library, FakeClock::at(crate::now()))),
            model: args.one("model")?.to_owned(),
        });
    }
    let marked = fs::read_to_string(work.join("real-calls.authorized"))
        .is_ok_and(|text| text.trim() == plan.digest());
    if !marked {
        return Err(Error::new(
            "LAB_NOT_AUTHORIZED",
            "工作目录里没有和这份计划对得上的授权标记",
            "主指挥确认授权后，把计划指纹写进 real-calls.authorized",
        ));
    }
    let text = fs::read_to_string(args.path("channel")?)
        .map_err(|error| Error::io("读通道配置", &error))?;
    let file: ChannelFile = serde_json::from_str(&text).map_err(|_| usage("通道配置读不懂"))?;
    Ok(match file {
        ChannelFile::Http {
            format,
            endpoint,
            model,
            provider,
            key_env,
            max_output_tokens,
        } => Channel::Http {
            format: match format.as_str() {
                "chat" => Format::ChatCompletions,
                "anthropic" => Format::AnthropicMessages,
                _ => return Err(usage("format 只认 chat 或 anthropic")),
            },
            endpoint,
            model,
            provider,
            key: Secret::new(std::env::var(&key_env).map_err(|_| usage("放密钥的环境变量没有设"))?),
            max_output_tokens,
        },
        ChannelFile::Cli {
            client,
            program,
            model,
        } => Channel::Cli {
            client: match client.as_str() {
                "claude" => OfficialClient::Claude,
                "codex" => OfficialClient::Codex,
                "agy" => OfficialClient::Agy,
                _ => return Err(usage("client 只认 claude、codex、agy")),
            },
            program,
            model,
            work_root: work.join("cli"),
            environment: std::env::vars_os().collect(),
        },
    })
}

fn engine(args: &Args, plan: &Plan, work: &Path, group: &str, version: u32) -> Result<Engine> {
    let channel = channel(args, plan, work)?;
    // 回放的应答永远不能被当成真实应答复用。
    let mode = if args.real { "real" } else { "replay" };
    let ledger = FileLedger::open(work)?;
    let journal = Box::new(FileJournal(work.join("usage.jsonl")));
    let mut engine = Engine::new(
        ledger,
        channel,
        journal,
        &format!("{mode}:{group}"),
        version,
    );
    if args.resume {
        engine.resume_stopped();
    }
    Ok(engine)
}

/// 结果键不含服务商和模型，所以一个分组只许用一个配方、一个通道、一个模型，
/// 不然换了模型会拿到旧模型的应答。第一次调用前就钉住。
fn pin_group(work: &Path, group: &str, recipe: &str, engine: &Engine) -> Result<()> {
    let now = crate::digest(&format!("{recipe} {:?}", engine.channel.identity()));
    let path = work.join(format!("group-{group}.lock"));
    match fs::read_to_string(&path) {
        Ok(held) if held == now => Ok(()),
        Ok(_) => Err(usage("这个分组名已经给别的配方、通道或模型用过了")),
        Err(_) => fs::write(&path, now).map_err(|error| Error::io("记分组", &error)),
    }
}

/// 这次试验整链的级别。复用了旧结果又不知道当时的级别，就写“未知”。
fn level(engine: &Engine, earlier: Option<&str>) -> String {
    match &engine.channel {
        Channel::Replay { player, .. } => {
            // 从不能当依据的到能当依据的排，取最前的那个。
            const WEAKEST_FIRST: [&str; 6] = [
                "没有可用录制（合成应答）",
                "派生",
                "经过格式升级",
                "提示词有改动",
                "未知",
                "逐字相同",
            ];
            let reused = engine.decisions.iter().any(|d| d.ends_with("复用"));
            let unsure = (reused && earlier.is_none()).then_some("未知");
            let now = player.report().chain.map(|level| level.label());
            let seen = [now, earlier, unsure];
            WEAKEST_FIRST
                .into_iter()
                .find(|one| seen.contains(&Some(one)))
                .unwrap_or("未知")
                .to_owned()
        }
        // 指向本机的一定是假接口，跑出来的不能当质量依据。
        Channel::Http { endpoint, .. }
            if ["http://127.0.0.1", "http://localhost", "http://[::1]"]
                .iter()
                .any(|local| endpoint.starts_with(local)) =>
        {
            "本机假接口".to_owned()
        }
        _ => "真实调用".to_owned(),
    }
}

fn read_pairs(path: &str) -> Result<Vec<(String, String)>> {
    let text = fs::read_to_string(path).map_err(|error| Error::io("读规则文件", &error))?;
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let value: serde_json::Value =
                serde_json::from_str(line).map_err(|_| usage("规则和技能文件是 JSONL"))?;
            match (value["id"].as_str(), value["text"].as_str()) {
                (Some(id), Some(text)) => Ok((id.to_owned(), text.to_owned())),
                _ => Err(usage("规则和技能每行要有 id 和 text")),
            }
        })
        .collect()
}

fn judgments(args: &Args) -> Result<Judgments> {
    let mut out = Judgments::new();
    for path in args.all("judgments") {
        let text = fs::read_to_string(path).map_err(|error| Error::io("读裁判结论", &error))?;
        let one: Judgments = serde_json::from_str(&text).map_err(|_| usage("裁判结论读不懂"))?;
        out.extend(one);
    }
    Ok(out)
}

/// 配方要在计划里写过才许跑。
fn planned(plan: &Plan, recipe: &str) -> Result<()> {
    if plan.recipes.iter().any(|one| one == recipe) {
        Ok(())
    } else {
        Err(Error::new(
            "LAB_NOT_PLANNED",
            "这个配方不在试验计划里",
            "另开一次试验，把它写进计划",
        ))
    }
}

async fn run_command(args: &Args) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    let recipe = recipe::find(args.one("recipe")?)?;
    planned(&plan, &recipe.id)?;
    let group = args.one("group")?;
    if !crate::materials::is_name(group) {
        return Err(usage("分组名只许字母数字和 -_."));
    }
    let repeats: u32 = match args.all("repeats").last() {
        Some(n) => n.parse().map_err(|_| usage("--repeats 要是数"))?,
        None => 3,
    };
    let materials = args.materials()?;
    let mut extras = Extras::default();
    if let Some(path) = args.all("rules").last() {
        extras.rules = read_pairs(path)?;
    }
    if let Some(path) = args.all("skills").last() {
        extras.skills = read_pairs(path)?;
    }
    let work = args.work()?;
    let locked_at = plan.lock(&work)?;
    let saved = work.join(format!("result-{group}.json"));
    let earlier = saved
        .is_file()
        .then(|| RunResult::read(&saved))
        .transpose()?;
    let mut engine = engine(args, &plan, &work, group, recipe.version)?;
    pin_group(&work, group, &recipe.id, &engine)?;
    let mut runs = Vec::new();
    for repeat in 1..=repeats.max(1) {
        // 每次重复单独分组，不然第二遍会直接复用第一遍。
        let mode = if args.real { "real" } else { "replay" };
        engine.group = format!("{mode}:{group}:{repeat}");
        runs.push(run::run_once(&mut engine, &recipe, &materials, &extras).await?);
    }
    let result = RunResult {
        group: group.to_owned(),
        recipe: recipe.id.clone(),
        version: recipe.version,
        list_digest: materials.list_digest.clone(),
        plan,
        plan_locked_at: locked_at,
        first_call_at: engine.ledger.first_call_at(),
        level: level(&engine, earlier.as_ref().map(|e| e.level.as_str())),
        repeats: runs,
        usage: report::usage(&engine, &work.join("usage.jsonl")),
    };
    report::save(&saved, &result)?;
    let out = args.path("out")?.join(format!("run-{group}.json"));
    report::save(
        &out,
        &report::run_report(&materials, &result, &Judgments::new())?,
    )?;
    if let Some(stopped) = engine.stopped() {
        eprintln!("分支已停（{stopped}），报告里记了没拿到结果的请求数。");
    }
    Ok(())
}

/// 把几次试验里要裁判的东西混在一起、去掉出处，写到工作目录里：
/// 每一对（发现, 埋错）问“是不是这处”，没配上的问“算什么”。判过的不再问。
fn pool_command(args: &Args) -> Result<()> {
    let materials = args.materials()?;
    let said = judgments(args)?;
    let mut entries = BTreeMap::new();
    for path in args.all("result") {
        let result = RunResult::read(Path::new(path))?;
        for one in &result.repeats {
            let scored = score(&materials.items, &one.findings, &said);
            let mut add = |id: String, finding: &Finding, known: Option<String>| {
                let key = (finding.book.clone(), finding.variant.clone());
                let text = materials
                    .books
                    .get(&key)
                    .and_then(|p| p.get(finding.paragraph))
                    .cloned()
                    .unwrap_or_default();
                entries.insert(
                    id.clone(),
                    PoolEntry {
                        id,
                        paragraph_text: text,
                        quote: finding.quote.clone(),
                        category: finding.category.clone(),
                        known,
                    },
                );
            };
            for finding in &one.findings {
                for (_, item) in scored.candidates.iter().filter(|(f, _)| *f == finding.id) {
                    let id = candidate(&finding.id, item);
                    let Some(item) = materials.items.iter().find(|i| i.id == *item) else {
                        continue;
                    };
                    if !said.contains_key(&id) {
                        let known = format!(
                            "“{}”被改成了“{}”。{}",
                            item.original, item.changed, item.expected
                        );
                        add(id, finding, Some(known));
                    }
                }
            }
            for finding in &scored.pending {
                if !said.contains_key(&format!("pool:{}", finding.id)) {
                    add(finding.id.clone(), finding, None);
                }
            }
        }
    }
    // 编号是摘要打头，按它排就打乱了先后。
    let pool: Vec<PoolEntry> = entries.into_values().collect();
    report::save(&args.work()?.join("pool.json"), &pool)
}

fn materials_command(args: &Args) -> Result<()> {
    let materials = args.materials()?;
    let count = |trap: bool| {
        materials
            .items
            .iter()
            .filter(|i| i.trap == trap)
            .map(|i| &i.id)
            .collect::<std::collections::BTreeSet<_>>()
            .len()
    };
    let cross = materials.items.iter().filter(|i| i.cross).count();
    println!(
        "稿件 {} 份，埋错 {} 条（跨章 {cross}），陷阱 {} 条",
        materials.books.len(),
        count(false),
        count(true)
    );
    Ok(())
}

async fn judge_command(args: &Args) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    planned(&plan, "judge")?;
    let work = args.work()?;
    plan.lock(&work)?;
    let text =
        fs::read_to_string(args.path("pool")?).map_err(|error| Error::io("读待判池", &error))?;
    let pool: Vec<PoolEntry> = serde_json::from_str(&text).map_err(|_| usage("待判池读不懂"))?;
    let mut engine = engine(args, &plan, &work, "judge", 1)?;
    pin_group(&work, "judge", "judge", &engine)?;
    // 上一轮判过的留着。
    let path = work.join("judgments.json");
    let mut said: Judgments = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    said.extend(run::judge(&mut engine, &pool).await?);
    report::save(&path, &said)
}

async fn update_command(args: &Args) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    let group = args.one("group")?;
    if !crate::materials::is_name(group) {
        return Err(usage("分组名只许字母数字和 -_."));
    }
    let old = read_paragraphs(&args.path("old")?)?;
    let new = read_paragraphs(&args.path("new")?)?;
    let written = fs::read_to_string(args.path("expected")?)
        .map_err(|error| Error::io("读旧结论", &error))?;
    let conclusions = update::parse_conclusions(&written)?;
    let expected: BTreeMap<&str, &str> = conclusions
        .iter()
        .map(|c| (c.id.as_str(), c.expect.as_str()))
        .collect();
    // 两种问法都在计划里才开始，免得发了一半才发现。
    for name in ["update-reread", "update-changes"] {
        planned(&plan, name)?;
    }
    let work = args.work()?;
    let locked_at = plan.lock(&work)?;
    let (_, _, changed) = update::changes(&old, &new);
    let mut arms = Vec::new();
    let mut metrics = vec![report::metric("改动处数", changed, "新旧两稿段落配对")];
    let mut ids = BTreeMap::new();
    let mut levels = Vec::new();
    let mut first_call_at = None;
    for name in ["update-reread", "update-changes"] {
        let recipe = recipe::find(name)?;
        let mut engine = engine(args, &plan, &work, group, recipe.version)?;
        pin_group(&work, &format!("{group}.{name}"), name, &engine)?;
        let (got, gap) =
            update::update_once(&mut engine, &recipe, &conclusions, &old, &new).await?;
        levels.push(level(&engine, None));
        first_call_at = engine.ledger.first_call_at();
        let mut push = |what: &str, value: serde_json::Value, basis: String| {
            metrics.push(report::Metric {
                key: name.to_owned(),
                ..report::metric(what, value, basis)
            });
        };
        let listed = |wrong: &dyn Fn(&str, &str) -> bool| -> Vec<String> {
            got.iter()
                .filter(|(id, said)| wrong(expected[id.as_str()], said))
                .map(|(id, _)| id.clone())
                .collect()
        };
        let missed = listed(&|want, said| want != "维持" && said == "维持");
        let spoiled = listed(&|want, said| want == "维持" && (said == "修改" || said == "撤销"));
        let unsure = listed(&|want, said| said == "依据不足" && want != said);
        let basis = format!("旧结论 {} 条", got.len());
        push("漏掉的变化", missed.len().into(), basis.clone());
        push("误改的旧结论", spoiled.len().into(), basis.clone());
        push("依据不足", unsure.len().into(), basis.clone());
        let retried = "重问一次仍坏才记".to_owned();
        push("格式坏记缺口数", u64::from(gap).into(), retried);
        let insufficient = got.values().filter(|said| **said == "依据不足").count();
        push(
            "建议重新通读",
            if insufficient * 3 > got.len() {
                "是"
            } else {
                "否"
            }
            .into(),
            format!("依据不足 {insufficient} 条，超过三分之一才建议"),
        );
        for one in report::usage(&engine, &work.join("usage.jsonl")) {
            push(&one.name, one.value, one.basis);
        }
        ids.insert(format!("{name} 漏掉"), missed);
        ids.insert(format!("{name} 误改"), spoiled);
        arms.push(
            listed(&|want, said| want == said)
                .into_iter()
                .collect::<std::collections::BTreeSet<_>>(),
        );
    }
    let weakest = levels
        .iter()
        .find(|l| !report::is_quality_level(l))
        .unwrap_or(&levels[0]);
    let mut out = report::shell("update", &plan, locked_at, first_call_at, weakest);
    out.groups = vec![group.to_owned()];
    out.recipes = vec!["update-reread@1".into(), "update-changes@1".into()];
    out.metrics = metrics;
    out.ids = ids;
    // 把每条旧结论当一个条目，两种问法成对比。
    let items: Vec<crate::materials::Item> = conclusions
        .iter()
        .map(|c| crate::materials::Item::conclusion(&c.id))
        .collect();
    let side = Sides {
        label: "重新通读→按改动更新".into(),
        items: items.iter().collect(),
        a: arms[0].clone(),
        b: arms[1].clone(),
        traps_a: 0,
        traps_b: 0,
    };
    report::write_comparisons(&mut out, &[(Default::default(), vec![side])]);
    report::save(
        &args.path("out")?.join(format!("update-{group}.json")),
        &out,
    )
}

async fn dispatch(words: Vec<String>) -> Result<()> {
    let Some((command, rest)) = words.split_first() else {
        println!("{USAGE}");
        return Ok(());
    };
    let args = Args::read(rest)?;
    match command.as_str() {
        "recipes" => {
            for one in recipe::all()? {
                println!("{}@{}  {}", one.id, one.version, one.about);
            }
            Ok(())
        }
        "plan" => {
            let plan = Plan::read(&args.path("plan")?)?;
            println!("{}", plan.digest());
            Ok(())
        }
        "run" => run_command(&args).await,
        "report" => {
            let result = RunResult::read(&args.path("result")?)?;
            let report = report::run_report(&args.materials()?, &result, &judgments(&args)?)?;
            let name = format!("run-{}.json", result.group);
            report::save(&args.path("out")?.join(name), &report)
        }
        "compare" => {
            let pairs = args
                .all("pair")
                .iter()
                .map(|pair| {
                    let (a, b) = pair
                        .split_once(',')
                        .ok_or_else(|| usage("--pair 写成 a.json,b.json"))?;
                    Ok((
                        RunResult::read(Path::new(a))?,
                        RunResult::read(Path::new(b))?,
                    ))
                })
                .collect::<Result<Vec<_>>>()?;
            let report = report::compare_report(&args.materials()?, &pairs, &judgments(&args)?)?;
            let name = format!("compare-{}.json", report.groups.join("-"));
            report::save(&args.path("out")?.join(name), &report)
        }
        "pool" => pool_command(&args),
        "materials" => materials_command(&args),
        "judge" => judge_command(&args).await,
        "update" => update_command(&args).await,
        "repeats" => {
            let report = repeats::run(&args.work()?).await?;
            report::save(&args.path("out")?.join("repeats.json"), &report)
        }
        "report-check" => {
            let [dir] = args.plain.as_slice() else {
                return Err(usage("report-check 后面给一个目录"));
            };
            let mut corpus: Vec<PathBuf> = args.all("corpus").iter().map(PathBuf::from).collect();
            // 默认比对公开样书和评测素材。
            corpus.extend(["SampleBooks", "tests/fixtures09/eval"].map(PathBuf::from));
            let problems = report::check_dir(Path::new(dir), &corpus)?;
            if problems.is_empty() {
                println!("通过");
                return Ok(());
            }
            for one in &problems {
                eprintln!("{one}");
            }
            Err(Error::new(
                "LAB_REPORT",
                format!("有 {} 处问题", problems.len()),
                "照上面逐条改",
            ))
        }
        _ => Err(usage("没有这个子命令")),
    }
}

pub fn main(words: Vec<String>) -> ExitCode {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build();
    let done = match runtime {
        Ok(runtime) => runtime.block_on(dispatch(words)),
        Err(error) => Err(Error::io("启动", &error)),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests;
