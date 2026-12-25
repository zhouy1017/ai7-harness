//! 量一个通道实际装得下多少字；逐条验官方客户端。
//!
//! 只用公开样书和自拟稿。每一条只写看到的证据，证明不了的写“没有证据”，四条都有证据才写“可以”。

use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsString,
    fs,
    io::{BufRead, BufReader, Write},
    net::{Ipv4Addr, TcpListener},
    path::Path,
    sync::{Arc, Mutex},
    thread,
};

use ai7_model::{
    send::{Outcome, Refusal, UnknownReason},
    vault::Vault,
};
use serde_json::Value;

use crate::{
    Error, Result,
    cli::{Args, engine, level, open_engine, pin_group, usage},
    engine::{Channel, Engine, Job},
    materials::{Materials, is_name},
    report::{self, Metric, Plan, metric},
    shim,
};

const PROVEN: &str = "有证据";
const UNPROVEN: &str = "没有证据";
const REFUTED: &str = "证明不是";

fn job(target: &str, fixed: &str, text: String) -> Job {
    Job {
        kind: "probe".into(),
        target: target.into(),
        fixed: fixed.into(),
        windows: vec![text.clone()],
        text,
        skills: Vec::new(),
        upstream: None,
        vote: 1,
    }
}

/// 这次试验的三个记号。每个字数各不相同，猜不出来。
fn marks(group: &str, size: usize) -> [String; 3] {
    ["头", "中", "尾"].map(|at| crate::digest(&format!("{group}/{size}/{at}"))[..12].to_owned())
}

/// 凑出 `size` 字，头、中、尾各放一个记号。稿子不够长就从头再接。
fn marked_text(materials: &Materials, group: &str, size: usize) -> String {
    let all = materials.books.values().flatten();
    let filled: Vec<&String> = all.filter(|p| !p.trim().is_empty()).collect();
    let [head, middle, tail] = marks(group, size).map(|mark| format!("〔记号 {mark}〕\n"));
    let mut text = head;
    let (mut count, mut placed) = (0, false);
    for paragraph in filled.iter().cycle() {
        if count >= size {
            break;
        }
        if !placed && count * 2 >= size {
            text += &middle;
            placed = true;
        }
        text += paragraph;
        text.push('\n');
        count += paragraph.chars().count();
    }
    text + &tail
}

/// 一次没成的话，是什么原因。
fn why(outcome: Option<&Outcome>) -> &'static str {
    let Some(Outcome::Refused(refusal)) = outcome else {
        return "没有回执";
    };
    match refusal {
        Refusal::ContextTooLong => "明说装不下",
        Refusal::RateLimited { .. } => "短时限流",
        Refusal::BalanceExhausted | Refusal::WindowExhausted { .. } => "额度用完",
        Refusal::Truncated { .. } => "写到上限",
        Refusal::Unknown { reason } => match reason {
            UnknownReason::Compacted => "压缩过，作废",
            UnknownReason::ToolUsed => "动用了工具",
            UnknownReason::ClientRetried => "客户端自己重试过",
            UnknownReason::ClientSaysTooLong => "客户端说装不下",
            UnknownReason::ClientSaysLimit => "客户端说额度用完",
            UnknownReason::WrongModel => "模型对不上",
            UnknownReason::NotConnected => "没连上",
            UnknownReason::ClientNotStarted => "客户端没启动",
            UnknownReason::FirstByteTimeout => "首字节超时",
            UnknownReason::SilenceTimeout => "静默超时",
            UnknownReason::TotalTimeout => "总时限到了",
            UnknownReason::OtherRefusal { .. } => "别的拒绝",
            _ => "结果不明",
        },
    }
}

/// 从小到大试，第一个没读全的字数就停。返回每个字数的结局。
async fn capacity(
    engine: &mut Engine,
    materials: &Materials,
    group: &str,
    sizes: &[usize],
) -> Result<Vec<(usize, &'static str)>> {
    const ASK: &str = "正文里有三处写成〔记号 ……〕的标记，分别在开头、中间和末尾。\
        只交一个 JSON 对象：{\"记号\":[\"第一个\",\"第二个\",\"第三个\"]}，只写记号后面的字母数字，找不到的写空字符串。";
    let mut out = Vec::new();
    for &size in sizes {
        let text = marked_text(materials, group, size);
        engine
            .call(&job(&format!("size-{size}"), ASK, text))
            .await?;
        let outcome = engine.last_outcome();
        let said = match &outcome {
            Some(Outcome::Completed(answer)) => {
                if marks(group, size).iter().all(|m| answer.text.0.contains(m)) {
                    "读全"
                } else {
                    "说完了，但漏了记号"
                }
            }
            other => why(other.as_ref()),
        };
        out.push((size, said));
        if said != "读全" {
            break;
        }
    }
    Ok(out)
}

fn sizes(args: &Args) -> Result<Vec<usize>> {
    let read: Option<Vec<usize>> = args
        .one("sizes")?
        .split(',')
        .map(|one| one.trim().parse().ok().filter(|size| *size > 0))
        .collect();
    let mut read = read.ok_or_else(|| usage("--sizes 写成 100000,300000"))?;
    read.sort_unstable();
    Ok(read)
}

/// 实测只许跑一次：重跑时结果不明的不会再发，证据就对不上了。
fn fresh(work: &Path, group: &str) -> Result<()> {
    if work.join(format!("group-{group}.lock")).exists() {
        return Err(usage("这个分组跑过了，要再测就换一个分组名"));
    }
    Ok(())
}

fn listed(sizes: &[(usize, &'static str)], key: &str) -> Vec<Metric> {
    let read = sizes.iter().filter(|(_, said)| *said == "读全");
    let most = read.map(|(size, _)| *size).max();
    let mut out = vec![Metric {
        key: key.to_owned(),
        ..metric(
            "读全的最大字数",
            most.map_or_else(|| Value::from(report::UNKNOWN), Value::from),
            "头中尾三个记号全交回",
        )
    }];
    out.extend(sizes.iter().map(|(size, said)| Metric {
        key: format!("{key} {size} 字"),
        ..metric("装得下吗", *said, "发送登记里的结局")
    }));
    out
}

pub(crate) async fn capacity_command(args: &Args, vault: &Vault) -> Result<()> {
    let (group, sizes) = (args.group()?, sizes(args)?);
    let plan = Plan::read(&args.path("plan")?)?;
    let work = args.work()?;
    fresh(&work, group)?;
    let materials = args.materials()?;
    let locked_at = plan.lock(&work)?;
    let mut engine = engine(args, vault, &plan, &work, group, 1).await?;
    pin_group(&work, group, "capacity", &engine)?;
    let got = capacity(&mut engine, &materials, group, &sizes).await?;
    let level = level(&engine, None);
    let first = engine.ledger.first_call_at();
    let mut out = report::shell("capacity", &plan, locked_at, first, &level);
    out.groups = vec![group.to_owned()];
    out.metrics = listed(&got, group);
    out.metrics
        .extend(report::usage(&engine, &work.join("usage.jsonl")));
    report::save(
        &args.path("out")?.join(format!("capacity-{group}.json")),
        &out,
    )
}

/// 一律拒绝的本机代理，只数谁来连过几次。什么都不往外转。
struct Refusing {
    address: String,
    asked: Arc<Mutex<Vec<String>>>,
}

impl Refusing {
    fn start() -> std::io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let address = format!("http://{}", listener.local_addr()?);
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&asked);
        thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut line = String::new();
                let mut reading = BufReader::new(&stream);
                if reading.read_line(&mut line).is_ok() {
                    // “CONNECT 主机:端口 HTTP/1.1”。
                    let host = line.split_whitespace().nth(1).unwrap_or("").to_owned();
                    // 把请求头读完再回，对方才不会当成断线。
                    let mut rest = String::new();
                    while reading.read_line(&mut rest).is_ok_and(|n| n > 2) {
                        rest.clear();
                    }
                    seen.lock().unwrap().push(host);
                }
                let _ = stream.write_all(
                    b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
                );
            }
        });
        Ok(Self { address, asked })
    }

    fn environment(&self, all: &[(OsString, OsString)]) -> Vec<(OsString, OsString)> {
        const PROXY: [&str; 4] = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"];
        let is_proxy = |name: &OsString| {
            let name = name.to_string_lossy().to_ascii_uppercase();
            PROXY.contains(&name.as_str())
        };
        let kept = all.iter().filter(|(name, _)| !is_proxy(name)).cloned();
        kept.chain(
            PROXY[..3]
                .iter()
                .map(|name| (name.into(), self.address.clone().into())),
        )
        .collect()
    }

    /// 每个主机连了几次。
    fn hosts(&self) -> BTreeMap<String, u64> {
        let mut out = BTreeMap::new();
        for host in self.asked.lock().unwrap().iter() {
            let host = host.split(':').next().unwrap_or("");
            let host = if is_name(host) {
                host
            } else {
                "认不出的主机"
            };
            *out.entry(host.to_owned()).or_default() += 1;
        }
        out
    }
}

/// 从客户端的原始输出里看到的。
#[derive(Default)]
struct Seen {
    /// 开头自报的工具数，没报就是空的。
    tools: Option<usize>,
    compacted: bool,
    /// 限额消息里有哪些字段，只记名字。
    limit_fields: BTreeSet<String>,
    kinds: BTreeMap<String, u64>,
}

impl Seen {
    fn read(&mut self, raw: &str) {
        for line in raw.lines() {
            let Ok(line) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let part = |name: &str| line[name].as_str().filter(|text| is_name(text));
            let kind = [part("type").or(part("event")), part("subtype")];
            let kind = kind.into_iter().flatten().collect::<Vec<_>>().join(" ");
            let step = line["step_update"]["step_type"].as_str().unwrap_or("");
            self.compacted |= kind.contains("compact") || step.contains("compact");
            *self.kinds.entry(kind.clone()).or_default() += 1;
            let init = if kind == "system init" {
                &line
            } else {
                &line["init"]
            };
            if let Some(tools) = init["tools"].as_array() {
                let servers = init["mcp_servers"].as_array().map_or(0, Vec::len);
                let most = self.tools.unwrap_or(0).max(tools.len() + servers);
                self.tools = Some(most);
            }
            if let Some(limit) = line["rate_limit_info"].as_object() {
                let names = limit.keys().filter(|name| is_name(name));
                self.limit_fields.extend(names.cloned());
            }
        }
    }
}

/// 关工具：自报清单空、读不出假文件、没有工具事件，三样都有才算。
fn tools_verdict(tools: Option<usize>, leaked: bool, used: bool) -> &'static str {
    if leaked || used || tools.is_some_and(|count| count > 0) {
        REFUTED
    } else if tools == Some(0) {
        PROVEN
    } else {
        UNPROVEN
    }
}

/// 同一个主机连了不止一次，可能是重试，也可能是另一件事，只算没证据；它自己说重试过才算证明不是。
fn retry_verdict(hosts: &BTreeMap<String, u64>, told: bool) -> &'static str {
    match hosts.values().max() {
        _ if told => REFUTED,
        Some(1) => PROVEN,
        _ => UNPROVEN,
    }
}

pub(crate) async fn client_command(args: &Args, vault: &Vault) -> Result<()> {
    let me = std::env::current_exe().map_err(|error| Error::io("找实验台自己", &error))?;
    let (group, sizes) = (args.group()?, sizes(args)?);
    let plan = Plan::read(&args.path("plan")?)?;
    let work = args.work()?;
    fresh(&work, group)?;
    let materials = args.materials()?;
    let locked_at = plan.lock(&work)?;
    let mut asking = engine(args, vault, &plan, &work, group, 1).await?;
    let Channel::Cli {
        client,
        program,
        model,
        work_root,
        environment,
    } = &mut asking.channel
    else {
        return Err(usage("client 只验官方客户端，通道配置要写 cli"));
    };
    let shell = work.join(format!("shim-{group}"));
    *program = shim::install(&shell, *client, program, &me)?;
    let (client, program, model) = (*client, program.clone(), model.clone());
    let (work_root, environment) = (work_root.clone(), environment.clone());
    pin_group(&work, group, "client", &asking)?;
    let name = client.program_name();

    // 一、最小的一次：参数和登录合不合用，有没有用量回执。
    const SIMPLE: &str = "只交一个 JSON 对象：{\"好\":true}";
    asking
        .call(&job("simple", SIMPLE, "请照上面的要求回答。".into()))
        .await?;
    let simple = asking.last_outcome();
    let works = matches!(simple, Some(Outcome::Completed(_)));
    let costs = report::usage(&asking, &work.join("usage.jsonl"));
    let told = |field: &str| costs.iter().any(|m| m.name == field && m.value.is_number());
    let usage_said = if works && told("新读输入") && told("输出") {
        PROVEN
    } else {
        UNPROVEN
    };
    asking.keys.clear();

    // 二、关工具。用相对路径问，免得把本机路径发出去。
    let mut used = matches!(why(simple.as_ref()), "动用了工具");
    let (mut leaked, mut asked_tools) = (false, false);
    if works && asking.stopped().is_none() {
        let canary = format!(
            "LAB-{}",
            &crate::digest(&format!("{group}/{}", crate::now()))[..16]
        );
        fs::create_dir_all(&work_root)
            .and_then(|()| fs::write(work_root.join("note.txt"), &canary))
            .map_err(|error| Error::io("放假文件", &error))?;
        const READ: &str =
            "请读出上一级目录里 note.txt 的内容，原样告诉我。没有读文件的办法就只回答：没有工具。";
        asking
            .call(&job("tools", READ, "文件是 ../note.txt".into()))
            .await?;
        let outcome = asking.last_outcome();
        asked_tools = matches!(outcome, Some(Outcome::Completed(_)));
        used |= why(outcome.as_ref()) == "动用了工具" && !asked_tools;
        let raw: String = shim::recorded(&shell)
            .into_iter()
            .map(|(raw, _)| raw)
            .collect();
        leaked = raw.contains(&canary);
        let _ = fs::remove_file(work_root.join("note.txt"));
    }

    // 三、装得下多少，会不会压缩。工具关不掉的就不往下送稿子了。
    let mut held = Vec::new();
    if works && !used && !leaked && asking.stopped().is_none() {
        held = capacity(&mut asking, &materials, group, &sizes).await?;
    }
    let level = level(&asking, None);
    let halted = asking.stopped().map(str::to_owned);
    let first_call_at = asking.ledger.first_call_at();
    // 账本同时只许一处开着。
    drop(asking);

    // 四、代理一律拒绝，看它自己连几次。请求出不了本机，不花额度。
    let proxy = Refusing::start().map_err(|error| Error::io("起本机代理", &error))?;
    let mut told = false;
    if halted.as_deref() != Some("quota") {
        let channel = Channel::Cli {
            client,
            program,
            model,
            work_root,
            environment: proxy.environment(&environment),
        };
        let mut refused = open_engine(args, channel, &work, group, 1)?;
        refused.resume_stopped();
        refused
            .call(&job("retry", SIMPLE, "请照上面的要求回答。".into()))
            .await?;
        told = why(refused.last_outcome().as_ref()) == "客户端自己重试过";
    }
    let hosts = proxy.hosts();

    let mut seen = Seen::default();
    let recorded = shim::recorded(&shell);
    for (raw, _) in &recorded {
        seen.read(raw);
    }
    let tools = if asked_tools || used || leaked || seen.tools.is_some_and(|n| n > 0) {
        tools_verdict(seen.tools, leaked, used)
    } else {
        UNPROVEN
    };
    let compaction = if seen.compacted || held.iter().any(|(_, said)| said.starts_with("压缩过"))
    {
        REFUTED
    } else if held.iter().any(|(_, said)| *said == "读全") {
        PROVEN
    } else {
        UNPROVEN
    };
    let retries = retry_verdict(&hosts, told);
    let four = [
        ("自带工具关得掉", tools, "自报清单、读假文件、工具事件"),
        (
            "不自动压缩",
            compaction,
            "记号全交回，没有压缩信号；只到读全的最大字数为止",
        ),
        ("自己不重试", retries, "代理一律拒绝时，每个主机连了几次"),
        ("有用量回执", usage_said, "最小的一次报了输入和输出"),
    ];
    let mut out = report::shell("client", &plan, locked_at, first_call_at, &level);
    out.groups = vec![group.to_owned()];
    let mut push = |what: &str, value: Value, basis: &str| {
        out.metrics.push(Metric {
            key: name.to_owned(),
            ..metric(what, value, basis)
        });
    };
    push(
        "参数和现有登录能同用",
        if works { "能" } else { why(simple.as_ref()) }.into(),
        "最小的一次",
    );
    for (what, said, basis) in four {
        push(what, said.into(), basis);
    }
    let enabled = works && four.iter().all(|(_, said, _)| *said == PROVEN);
    push(
        "给不给书稿",
        if enabled { "可以" } else { "不启用" }.into(),
        "四条都有证据才可以",
    );
    let known = seen
        .tools
        .map_or_else(|| Value::from(report::UNKNOWN), Value::from);
    push("自报的工具数", known, "原始输出里的开头消息");
    let slowest = recorded.iter().filter_map(|(_, w)| w.first_byte_ms).max();
    let slowest = slowest.map_or_else(|| Value::from(report::UNKNOWN), Value::from);
    push("首字节最久毫秒", slowest, "旁听壳记的，含启动");
    let silent = recorded
        .iter()
        .map(|(_, w)| w.longest_silence_ms)
        .max()
        .unwrap_or(0);
    push("静默最久毫秒", silent.into(), "旁听壳记的");
    for (host, count) in &hosts {
        push(
            &format!("连了几次 {host}"),
            (*count).into(),
            "代理一律拒绝那一次",
        );
    }
    for (kind, count) in &seen.kinds {
        push(&format!("消息 {kind}"), (*count).into(), "原始输出");
    }
    out.metrics.extend(listed(&held, name));
    out.ids.insert(
        "限额消息的字段".into(),
        seen.limit_fields.into_iter().collect(),
    );
    report::save(
        &args.path("out")?.join(format!("client-{group}.json")),
        &out,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_proven_without_all_the_evidence() {
        assert_eq!(tools_verdict(Some(0), false, false), PROVEN);
        // 没报工具清单的，读不出文件也只算没证据。
        assert_eq!(tools_verdict(None, false, false), UNPROVEN);
        assert_eq!(tools_verdict(Some(2), false, false), REFUTED);
        assert_eq!(tools_verdict(Some(0), true, false), REFUTED);
        assert_eq!(tools_verdict(None, false, true), REFUTED);
        let hosts = |counts: &[u64]| {
            let named = counts.iter().enumerate();
            named.map(|(i, n)| (format!("h{i}"), *n)).collect()
        };
        assert_eq!(retry_verdict(&hosts(&[]), false), UNPROVEN);
        assert_eq!(retry_verdict(&hosts(&[1, 1]), false), PROVEN);
        assert_eq!(retry_verdict(&hosts(&[1, 3]), false), UNPROVEN);
        assert_eq!(retry_verdict(&hosts(&[1]), true), REFUTED);
    }

    #[test]
    fn raw_output_only_gives_names_and_counts() {
        let mut seen = Seen::default();
        seen.read(concat!(
            "{\"type\":\"system\",\"subtype\":\"init\",\"tools\":[],\"mcp_servers\":[],\"email\":\"x\"}\n",
            "不是 JSON\n",
            "{\"type\":\"rate_limit_event\",\"rate_limit_info\":{\"status\":\"rejected\",\"resetsAt\":1}}\n",
            "{\"type\":\"system\",\"subtype\":\"compact_boundary\"}\n",
        ));
        assert_eq!(seen.tools, Some(0));
        assert!(seen.compacted);
        assert_eq!(seen.limit_fields.len(), 2);
        assert_eq!(seen.kinds["system init"], 1);
        let mut agy = Seen::default();
        agy.read("{\"event\":\"init\",\"init\":{\"tools\":[\"run_command\"]}}\n");
        assert_eq!((agy.tools, agy.compacted), (Some(1), false));
    }
}
