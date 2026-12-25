//! 命令行。参数都写成 `--名字 值`，只有 `--real` 是开关。

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::ExitCode,
};

use ai7_model::{cli::OfficialClient, http::Format, vault::Vault};
use ai7_replay::{FakeClock, Library, Player};
use serde::Deserialize;

use crate::{
    Error, Result, blind,
    engine::{Channel, Engine, FileJournal},
    forecast, keys,
    ledger::FileLedger,
    materials::Materials,
    offline, probe, recipe, repeats,
    report::{self, Plan, RunResult, Scope, Sides},
    run::{self, Extras, PoolEntry},
    score::{Finding, Judgments, candidate, score},
    standard, update, uses,
};

const USAGE: &str = "子命令：
  recipes                       列出配方
  materials --manuscripts        核对素材目录，打印读到多少条
  key-status --slot              只回报有、没有、不可用；登记用 tools/enroll-dev-credential.mjs
  plan     --plan                打印计划指纹
  forecast --recipe --manuscripts --work [--rules] [--skills]   不外发，数一遍要发多少次、多少字
  run      --recipe --group --plan --manuscripts --work --out [--repeats 3] [--rules] [--skills] [--standards] [--from result.json] [通道]
  report   --result --manuscripts --out [--judgments]
  compare  --pair a.json,b.json（可多次） --manuscripts --out [--judgments] [--scope cross|local]
  pool     --result（可多次） --manuscripts --work [--judgments] [--standards] [--limit 每组抽几条]
  known    --manuscripts --work [--each 30] [--standards]   出一份答案已知的待判小样，验裁判用
  agree    --judgments --gold --plan --work --out   裁判和标准答案合不合
  judge    --pool --plan --work [通道]
  standard --group --plan --books 书目.json --manuscripts --work --out [通道]   开工前判断每本书的审阅标准，写 standards.json
  standard-compare --without 细查3000.json --with 带标准.json --standards --manuscripts --out [--judgments]
  standard-uses --base 细查3000.json（两遍各一份） --arm 要比的.json（可多次，取平均） --manuscripts --out [--judgments]   标准怎么用才不丢真错
  update   --group --plan --pairs 目录 --work --out [--repeats 3] [通道]
  capacity --group --plan --manuscripts --sizes 100000,300000 --work --out [通道]
  client   --group --plan --manuscripts --sizes … --work --out [通道]   官方客户端四条
  blind    --pair 流程.json,原生.json（可多次） --work
  unblind  --said '1甲 2乙 3平 4都不行' --plan --work --out
  offline  --manuscripts --pairs --plan --work --out --build 构建方式   段落配对、否定词和数字，不发调用
  repeats  --work --out
  report-check 目录 [--corpus 目录（可多次）]
--narrow：只读、只算有章内埋错的章；run、report、compare、pool、forecast 要一致地给。
分支因同错停下后，修好原因可加 --resume-stopped 继续；发过的键照旧不重发。
通道：默认回放，用 --replay 录制.json（可多次）和 --model；
      真实调用要 --real --channel 配置.json，且工作目录里有授权标记 real-calls.authorized（内容是计划指纹）。
--manuscripts 是 T-302 的 tool.py build 写出的目录。--work 必须在 .runtime/ 下面。";

pub(crate) struct Args {
    values: BTreeMap<String, Vec<String>>,
    plain: Vec<String>,
    real: bool,
    resume: bool,
    narrow: bool,
}

pub(crate) fn usage(why: &str) -> Error {
    Error::new("LAB_USAGE", why.to_owned(), "不带参数运行可看用法")
}

impl Args {
    fn read(words: &[String]) -> Result<Self> {
        let mut args = Self {
            values: BTreeMap::new(),
            plain: Vec::new(),
            real: false,
            resume: false,
            narrow: false,
        };
        let mut words = words.iter();
        while let Some(word) = words.next() {
            if word == "--real" {
                args.real = true;
            } else if word == "--narrow" {
                args.narrow = true;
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

    pub(crate) fn one(&self, name: &str) -> Result<&str> {
        self.values
            .get(name)
            .and_then(|v| v.last())
            .map(String::as_str)
            .ok_or_else(|| usage(&format!("缺 --{name}")))
    }

    pub(crate) fn all(&self, name: &str) -> &[String] {
        self.values.get(name).map_or(&[], Vec::as_slice)
    }

    pub(crate) fn number<T: std::str::FromStr>(&self, name: &str, otherwise: T) -> Result<T> {
        match self.all(name).last() {
            Some(text) => text.parse().map_err(|_| usage(&format!("--{name} 要是数"))),
            None => Ok(otherwise),
        }
    }

    pub(crate) fn path(&self, name: &str) -> Result<PathBuf> {
        Ok(PathBuf::from(self.one(name)?))
    }

    /// 书稿的衍生内容只许落在 `.runtime/` 下面。
    pub(crate) fn work(&self) -> Result<PathBuf> {
        let path = std::path::absolute(self.path("work")?)
            .map_err(|error| Error::io("解析工作目录", &error))?;
        let inside = path.components().any(|part| part.as_os_str() == ".runtime")
            && !path.components().any(|part| part.as_os_str() == "..");
        if !inside {
            return Err(usage("--work 必须在 .runtime/ 下面"));
        }
        Ok(path)
    }

    pub(crate) fn materials(&self) -> Result<Materials> {
        let whole = Materials::load(&self.path("manuscripts")?)?;
        Ok(if self.narrow { whole.narrowed() } else { whole })
    }

    /// 分组名。
    pub(crate) fn group(&self) -> Result<&str> {
        let group = self.one("group")?;
        if crate::materials::is_name(group) {
            Ok(group)
        } else {
            Err(usage("分组名只许字母数字和 -_."))
        }
    }

    /// 每本书的审阅标准，整份的和截短的，没给就是空的。
    pub(crate) fn standards(&self) -> Result<(standard::Shown, standard::Shown)> {
        let path = self.all("standards").last();
        path.map_or_else(|| Ok(Default::default()), |path| standard::read(path))
    }

    fn extras(&self) -> Result<Extras> {
        let read = |name| {
            self.all(name)
                .last()
                .map(|path| read_pairs(path))
                .transpose()
        };
        let (standards, short) = self.standards()?;
        Ok(Extras {
            rules: read("rules")?.unwrap_or_default(),
            skills: read("skills")?.unwrap_or_default(),
            given: None,
            standards,
            short,
        })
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
        /// 密钥的槽位名，先用 `tools/enroll-dev-credential.mjs` 登记。
        slot: String,
        max_output_tokens: u32,
    },
    Cli {
        client: String,
        program: PathBuf,
        model: String,
    },
}

/// 两样都有才开真实调用：`--real` 和内容等于计划指纹的授权标记。
async fn channel(args: &Args, vault: &Vault, plan: &Plan, work: &Path) -> Result<Channel> {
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
            slot,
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
            key: keys::secret(vault, &slot).await?,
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

pub(crate) async fn engine(
    args: &Args,
    vault: &Vault,
    plan: &Plan,
    work: &Path,
    group: &str,
    version: u32,
) -> Result<Engine> {
    let channel = channel(args, vault, plan, work).await?;
    open_engine(args, channel, work, group, version)
}

pub(crate) fn open_engine(
    args: &Args,
    channel: Channel,
    work: &Path,
    group: &str,
    version: u32,
) -> Result<Engine> {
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
pub(crate) fn pin_group(work: &Path, group: &str, recipe: &str, engine: &Engine) -> Result<()> {
    let now = crate::digest(&format!("{recipe} {:?}", engine.channel.identity()));
    let path = work.join(format!("group-{group}.lock"));
    match fs::read_to_string(&path) {
        Ok(held) if held == now => Ok(()),
        Ok(_) => Err(usage("这个分组名已经给别的配方、通道或模型用过了")),
        Err(_) => fs::write(&path, now).map_err(|error| Error::io("记分组", &error)),
    }
}

/// 这次试验整链的级别。复用了旧结果又不知道当时的级别，就写“未知”。
pub(crate) fn level(engine: &Engine, earlier: Option<&str>) -> String {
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

pub(crate) fn judgments(args: &Args) -> Result<Judgments> {
    let mut out = Judgments::new();
    for path in args.all("judgments") {
        let text = fs::read_to_string(path).map_err(|error| Error::io("读裁判结论", &error))?;
        let one: Judgments = serde_json::from_str(&text).map_err(|_| usage("裁判结论读不懂"))?;
        out.extend(one);
    }
    Ok(out)
}

/// 配方要在计划里写过才许跑。
pub(crate) fn planned(plan: &Plan, recipe: &str) -> Result<()> {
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

async fn run_command(args: &Args, vault: &Vault) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    let recipe = recipe::find(args.one("recipe")?)?;
    planned(&plan, &recipe.id)?;
    let group = args.group()?;
    let repeats: u32 = args.number("repeats", 3)?;
    let materials = args.materials()?;
    let mut extras = args.extras()?;
    let mut given = match args.all("from").last() {
        Some(path) => Some(RunResult::read(Path::new(path))?),
        None => None,
    };
    // 复核可以接着在更多稿件上跑出来的发现问，只取这次要读的那些章。
    if let Some(given) = &mut given
        && recipe
            .steps
            .iter()
            .all(|step| step.unit == recipe::Unit::Check)
    {
        for one in &mut given.repeats {
            one.findings
                .retain(|f| materials.reads(&f.book, &f.variant, f.paragraph));
        }
        given.list_digest.clone_from(&materials.list_digest);
    }
    if given
        .as_ref()
        .is_some_and(|one| one.list_digest != materials.list_digest)
    {
        return Err(usage("--from 的那次试验用的不是同一份清单"));
    }
    let work = args.work()?;
    let locked_at = plan.lock(&work)?;
    let saved = work.join(format!("result-{group}.json"));
    let earlier = saved
        .is_file()
        .then(|| RunResult::read(&saved))
        .transpose()?;
    let mut engine = engine(args, vault, &plan, &work, group, recipe.version).await?;
    pin_group(&work, group, &recipe.id, &engine)?;
    let mut runs = Vec::new();
    for repeat in 1..=repeats.max(1) {
        // 每次重复单独分组，不然第二遍会直接复用第一遍。
        let mode = if args.real { "real" } else { "replay" };
        engine.group = format!("{mode}:{group}:{repeat}");
        if let Some(given) = &given {
            let one = given.repeats.get(repeat as usize - 1);
            let one = one.ok_or_else(|| usage("--from 的那次试验没跑这么多遍"))?;
            extras.given = Some(one.findings.clone());
        }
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

/// 给裁判看的“已知的错”。
pub(crate) fn described(item: &crate::materials::Item) -> String {
    format!(
        "“{}”被改成了“{}”。{}",
        item.original, item.changed, item.expected
    )
}

fn entry(
    materials: &Materials,
    standards: &BTreeMap<String, String>,
    id: String,
    finding: &Finding,
    known: Option<String>,
) -> PoolEntry {
    let key = (finding.book.clone(), finding.variant.clone());
    let paragraphs = materials.books.get(&key);
    let text = |at: usize| {
        let found = paragraphs.and_then(|p| p.get(at));
        found.cloned().unwrap_or_default()
    };
    let other = finding.other.map(|(at, _, _)| at);
    PoolEntry {
        id,
        paragraph_text: text(finding.paragraph),
        other_text: other
            .filter(|at| *at != finding.paragraph)
            .map(text)
            .unwrap_or_default(),
        quote: finding.quote.clone(),
        replacement: finding.replacement.clone(),
        category: finding.category.clone(),
        known,
        standard: standards.get(&finding.book).cloned().unwrap_or_default(),
    }
}

/// 把几次试验里要裁判的东西混在一起、去掉出处，写到工作目录里：
/// 每一对（发现, 埋错）问“是不是这处”，没配上的问“算什么”。判过的不再问。
fn pool_command(args: &Args) -> Result<()> {
    let materials = args.materials()?;
    let said = judgments(args)?;
    let standards = args.standards()?.0;
    let limit: usize = args.number("limit", usize::MAX)?;
    let mut entries = BTreeMap::new();
    for path in args.all("result") {
        let result = RunResult::read(Path::new(path))?;
        // 编号是摘要，按它的次序取前几条就是随机抽。
        let mut waiting = BTreeMap::new();
        for one in &result.repeats {
            let scored = score(&materials.items, &one.findings, &said);
            let mut add = |id: String, finding: &Finding, known: Option<String>| {
                entries.insert(
                    id.clone(),
                    entry(&materials, &standards, id, finding, known),
                );
            };
            for finding in &one.findings {
                for (_, item) in scored.candidates.iter().filter(|(f, _)| *f == finding.id) {
                    let id = candidate(&finding.id, item);
                    let Some(item) = materials.items.iter().find(|i| i.id == *item) else {
                        continue;
                    };
                    if !said.contains_key(&id) {
                        add(id, finding, Some(described(item)));
                    }
                }
            }
            for finding in &scored.pending {
                waiting.insert(finding.id.clone(), finding.clone());
            }
        }
        for (id, finding) in waiting.into_iter().take(limit) {
            if !said.contains_key(&format!("pool:{id}")) {
                entries.insert(
                    id.clone(),
                    entry(&materials, &standards, id, &finding, None),
                );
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

async fn judge_command(args: &Args, vault: &Vault) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    planned(&plan, "judge")?;
    let work = args.work()?;
    plan.lock(&work)?;
    let text =
        fs::read_to_string(args.path("pool")?).map_err(|error| Error::io("读待判池", &error))?;
    let pool: Vec<PoolEntry> = serde_json::from_str(&text).map_err(|_| usage("待判池读不懂"))?;
    let mut engine = engine(args, vault, &plan, &work, "judge", 1).await?;
    pin_group(&work, "judge", "judge", &engine)?;
    // 上一轮判过的留着。
    let path = work.join("judgments.json");
    let mut said: Judgments = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    said.extend(run::judge(&mut engine, &pool).await?);
    fs::write(work.join("judge.level"), level(&engine, None))
        .map_err(|error| Error::io("记裁判的级别", &error))?;
    report::save(&path, &said)
}

/// 三遍里过半的判定算数。
fn most(said: &[&str], is: impl Fn(&str) -> bool) -> bool {
    said.iter().filter(|one| is(one)).count() * 2 > said.len()
}

async fn update_command(args: &Args, vault: &Vault) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    let group = args.group()?;
    let repeats: u32 = args.number("repeats", 3)?;
    let pairs = offline::Pair::read_all(&args.path("pairs")?)?;
    // 两种问法都在计划里才开始，免得发了一半才发现。
    const ARMS: [&str; 2] = ["update-reread", "update-changes"];
    for name in ARMS {
        planned(&plan, name)?;
    }
    let work = args.work()?;
    let locked_at = plan.lock(&work)?;
    let label = |pair: &offline::Pair, id: &str| format!("{}.{id}", pair.id);
    let all = || {
        pairs.iter().flat_map(|pair| {
            pair.conclusions
                .iter()
                .map(move |c| (label(pair, &c.id), c))
        })
    };
    // 有争议的不计数，只列出来。
    let expected: BTreeMap<String, &str> = all()
        .filter(|(_, c)| !c.disputed)
        .map(|(id, c)| (id, c.expect.as_str()))
        .collect();
    let mut metrics = vec![
        report::metric("旧结论条数", expected.len(), "有争议的不在内"),
        report::metric(
            "有争议的条数",
            all().count() - expected.len(),
            "不计入漏掉、误改和总条数",
        ),
    ];
    for pair in &pairs {
        let (_, _, changed) = update::changes(&pair.old, &pair.new);
        metrics.push(report::Metric {
            key: pair.id.clone(),
            ..report::metric("改动处数", changed, "新旧两稿段落配对")
        });
    }
    let mut ids = BTreeMap::from([(
        "有争议，不计数".to_owned(),
        all()
            .filter(|(_, c)| c.disputed)
            .map(|(id, _)| id)
            .collect(),
    )]);
    let mut arms = Vec::new();
    let mut levels = Vec::new();
    let mut first_call_at = None;
    for name in ARMS {
        let recipe = recipe::find(name)?;
        let mut engine = engine(args, vault, &plan, &work, group, recipe.version).await?;
        pin_group(&work, &format!("{group}.{name}"), name, &engine)?;
        let mode = if args.real { "real" } else { "replay" };
        let mut said: BTreeMap<String, Vec<&str>> = BTreeMap::new();
        let (mut bad, mut failed, mut reread) = (0, 0, std::collections::BTreeSet::new());
        for repeat in 1..=repeats.max(1) {
            engine.group = format!("{mode}:{group}:{repeat}");
            for pair in &pairs {
                let got = update::update_once(
                    &mut engine,
                    &recipe,
                    &pair.id,
                    &pair.conclusions,
                    &pair.old,
                    &pair.new,
                )
                .await?;
                bad += u64::from(got.bad_format);
                failed += u64::from(got.failed);
                let unsure = got.verdicts.values().filter(|v| **v == "依据不足").count();
                if unsure * 3 > got.verdicts.len() {
                    reread.insert(pair.id.clone());
                }
                for (id, verdict) in got.verdicts {
                    said.entry(label(pair, &id)).or_default().push(verdict);
                }
            }
        }
        levels.push(level(&engine, None));
        first_call_at = engine.ledger.first_call_at();
        let listed = |pick: &dyn Fn(&str, &[&str]) -> bool| -> Vec<String> {
            expected
                .iter()
                .filter(|(id, want)| pick(want, &said[*id]))
                .map(|(id, _)| id.clone())
                .collect()
        };
        let missed = listed(&|want, said| update::moved(want) && !most(said, update::moved));
        let spoiled = listed(&|want, said| {
            !update::moved(want) && most(said, |v| v == "修改" || v == "撤销")
        });
        let unsure = listed(&|want, said| !update::moved(want) && most(said, |v| v == "依据不足"));
        let right = listed(&|want, said| update::moved(want) == most(said, update::moved));
        let mut push = |what: &str, value: serde_json::Value, basis: String| {
            metrics.push(report::Metric {
                key: name.to_owned(),
                ..report::metric(what, value, basis)
            });
        };
        let basis = format!(
            "旧结论 {} 条，只看动没动，{repeats} 遍过半才算",
            expected.len()
        );
        push("漏掉的变化", missed.len().into(), basis.clone());
        push("误改的旧结论", spoiled.len().into(), basis.clone());
        push("没变却说依据不足", unsure.len().into(), basis);
        push("格式坏记缺口数", bad.into(), "重问一次仍坏才记".into());
        push(
            "没拿到应答的次数",
            failed.into(),
            "按依据不足算，旧结论不动".into(),
        );
        push(
            "建议重新通读的对数",
            reread.len().into(),
            "一对里依据不足超过三分之一才建议".into(),
        );
        for one in report::usage(&engine, &work.join("usage.jsonl")) {
            push(&one.name, one.value, one.basis);
        }
        ids.insert(format!("{name} 漏掉"), missed);
        ids.insert(format!("{name} 误改"), spoiled);
        ids.insert(format!("{name} 建议重新通读"), reread.into_iter().collect());
        arms.push(right.into_iter().collect::<std::collections::BTreeSet<_>>());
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
    let items: Vec<crate::materials::Item> = expected
        .keys()
        .map(|id| crate::materials::Item::conclusion(id))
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

async fn dispatch(words: Vec<String>, vault: &Vault) -> Result<()> {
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
        "run" => run_command(&args, vault).await,
        "forecast" => {
            forecast::run(
                &args.work()?,
                &recipe::find(args.one("recipe")?)?,
                &args.materials()?,
                &args.extras()?,
            )
            .await
        }
        "capacity" => probe::capacity_command(&args, vault).await,
        "client" => probe::client_command(&args, vault).await,
        "blind" => blind::blind_command(&args),
        "unblind" => blind::unblind_command(&args),
        "known" => blind::known_command(&args),
        "agree" => blind::agree_command(&args),
        "offline" => offline::command(&args),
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
            let scope = match args.all("scope").last().map(String::as_str) {
                None => Scope::All,
                Some("cross") => Scope::Cross,
                Some("local") => Scope::Local,
                Some(_) => return Err(usage("--scope 只认 cross 或 local")),
            };
            let materials = args.materials()?;
            let report = report::compare_report(&materials, &pairs, &judgments(&args)?, scope)?;
            let name = format!("compare-{}.json", report.groups.join("-"));
            report::save(&args.path("out")?.join(name), &report)
        }
        "pool" => pool_command(&args),
        "materials" => materials_command(&args),
        "judge" => judge_command(&args, vault).await,
        "standard" => standard::determine_command(&args, vault).await,
        "standard-compare" => standard::compare_command(&args),
        "standard-uses" => uses::command(&args),
        "update" => update_command(&args, vault).await,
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
        Ok(runtime) => runtime.block_on(async {
            // 一个进程只开一个保险箱。
            let vault = Vault::system();
            if words.first().is_some_and(|word| word == "key-status") {
                let args = Args::read(&words[1..])?;
                let slot = args.one("slot")?;
                let said = if keys::hosted() {
                    keys::Said::Unavailable
                } else {
                    keys::status(&vault, slot).await
                };
                // 屏幕上只有三个词里的一个，不可用时退出码不是零。
                println!("{}", said.word());
                return Ok(said != keys::Said::Unavailable);
            }
            dispatch(words, &vault).await.map(|()| true)
        }),
        Err(error) => Err(Error::io("启动", &error)),
    };
    match done {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests;
