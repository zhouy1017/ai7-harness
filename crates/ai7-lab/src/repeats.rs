//! 四项重复归零和黄金观测隔离。用最小编排加本机假接口，外发次数在假接口那一头数。

use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
};

use ai7_model::{
    http::{Format, Secret},
    send::UsageEntry,
};
use serde_json::json;

use crate::{
    Error, Result,
    engine::{Channel, Engine, FileJournal, Job, Journal, Reply},
    fake::{Answer, Fake},
    ledger::{Broken, FileLedger},
    report::{Metric, Plan, Report, metric, shell},
    run::parse,
};

const MODEL: &str = "fake-model";
/// 只出现在发现明细里的记号，主对话的请求里不该再有它。
const DETAIL: &str = "明细记号甲乙丙";

fn dir(work: &Path, name: &str) -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    work.join(format!(
        "{name}-{}-{}-{}",
        std::process::id(),
        crate::now(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ))
}

/// 开一个“进程”。同一目录再开一次就是重启。
fn open(dir: &Path, endpoint: &str, journal: Box<dyn Journal + Send>) -> Result<Engine> {
    let channel = Channel::Http {
        format: Format::ChatCompletions,
        endpoint: endpoint.to_owned(),
        model: MODEL.to_owned(),
        provider: "fake".to_owned(),
        key: Secret::new("fake-no-key".to_owned()),
        max_output_tokens: 100,
    };
    Ok(Engine::new(
        FileLedger::open(dir)?,
        channel,
        journal,
        "repeats",
        1,
    ))
}

fn engine(dir: &Path, fake: &Fake) -> Result<Engine> {
    let journal = Box::new(FileJournal(dir.join("usage.jsonl")));
    open(dir, &fake.endpoint, journal)
}

fn job(target: &str, text: &str, upstream: Option<&str>) -> Job {
    Job {
        kind: "review".into(),
        target: target.into(),
        fixed: String::new(),
        text: text.into(),
        windows: vec![text.into()],
        skills: Vec::new(),
        upstream: upstream.map(str::to_owned),
        vote: 1,
    }
}

fn fake(answer: impl Fn(usize, &str) -> Answer + Send + 'static) -> Result<Fake> {
    Fake::start(MODEL, answer).map_err(|error| Error::io("起本机假接口", &error))
}

fn ok() -> Answer {
    Answer::Text("{\"发现\":[]}".into())
}

/// 丢写后盲重发：回执没写稳、连接半路断，重启后都不许再发；登记写不成就一次也不发。
async fn lost_write(work: &Path) -> Result<[usize; 4]> {
    let mut counts = [0; 4];
    // 回执写不稳。
    let server = fake(|_, _| ok())?;
    let at = dir(work, "receipt");
    {
        let mut engine = engine(&at, &server)?;
        engine.ledger.break_at(Some(Broken::Receipt));
        let failed = engine.call(&job("c1", "第一章", None)).await;
        assert_storage(failed)?;
    }
    let reply = engine(&at, &server)?
        .call(&job("c1", "第一章", None))
        .await?;
    expect(reply == Reply::Suspended, "回执丢了以后又发了")?;
    counts[0] = server.count();
    // 连接断了，结果不明。
    let server = fake(|_, _| Answer::Drop)?;
    let at = dir(work, "drop");
    engine(&at, &server)?
        .call(&job("c1", "第一章", None))
        .await?;
    let reply = engine(&at, &server)?
        .call(&job("c1", "第一章", None))
        .await?;
    expect(reply == Reply::Suspended, "结果不明的又发了")?;
    counts[1] = server.count();
    // 发送态写不成：一次也不许出去。
    for (slot, broken) in [(2, Broken::Register), (3, Broken::MaybeSent)] {
        let server = fake(|_, _| ok())?;
        let mut engine = engine(&dir(work, "broken"), &server)?;
        engine.ledger.break_at(Some(broken));
        assert_storage(engine.call(&job("c1", "第一章", None)).await)?;
        counts[slot] = server.count();
    }
    Ok(counts)
}

fn assert_storage(result: Result<Reply>) -> Result<()> {
    expect(
        matches!(&result, Err(error) if error.code == "LAB_STORAGE"),
        "写不成时没有报本机存储故障",
    )
}

fn expect(holds: bool, what: &str) -> Result<()> {
    if holds {
        Ok(())
    } else {
        Err(Error::new("LAB_REPEAT", what, "这是重复归零没做到，修程序"))
    }
}

/// 五章审一遍；改第 2 章（第 4 章声明依赖它）；再原样跑一遍。返回每轮外发次数。
async fn unchanged_chapters(work: &Path) -> Result<[usize; 3]> {
    let server = fake(|_, _| ok())?;
    let at = dir(work, "chapters");
    let mut chapters = ["一", "二", "三", "四", "五"].map(|n| format!("第{n}章正文"));
    let mut counts = [0; 3];
    let mut before = 0;
    for (round, count) in counts.iter_mut().enumerate() {
        if round == 1 {
            chapters[1] += "（改过）";
        }
        let mut engine = engine(&at, &server)?;
        for (i, text) in chapters.iter().enumerate() {
            let upstream = (i == 3).then(|| chapters[1].clone());
            engine
                .call(&job(&format!("c{}", i + 1), text, upstream.as_deref()))
                .await?;
        }
        *count = server.count() - before;
        before = server.count();
    }
    Ok(counts)
}

/// 审完三章后主对话问三轮。对话只带汇总数和编号，不重传发现明细。
/// 返回（对话外发次数，对话请求里出现明细的次数）。
async fn main_chat(work: &Path) -> Result<(usize, usize)> {
    let server = fake(|_, body| {
        if body.contains("章正文") {
            let found = json!({"发现": [{"段": 1, "引文": DETAIL}]});
            Answer::Text(found.to_string())
        } else {
            Answer::Text("好的".into())
        }
    })?;
    let mut engine = engine(&dir(work, "chat"), &server)?;
    let mut found = 0;
    for i in 1..=3 {
        let job = job(&format!("c{i}"), &format!("第{i}章正文"), None);
        if let Reply::Text(text) = engine.call(&job).await? {
            found += parse(&text).map_or(0, |answer| answer.found.len());
        }
    }
    let reviews = server.count();
    for (turn, question) in ["进展如何", "先处理哪一章", "还剩什么"].iter().enumerate()
    {
        let summary = format!("已审 3 章，发现 {found} 处。编辑问：{question}");
        engine
            .call(&job(&format!("chat{turn}"), &summary, None))
            .await?;
    }
    let bodies = server.bodies();
    let resent = bodies[reviews..]
        .iter()
        .map(|body| body.matches(DETAIL).count())
        .sum();
    Ok((server.count() - reviews, resent))
}

/// 同一种错：限流只自动再试一次；其余的不重试，连着两次整条分支停下；重启不归零。
/// 返回（429 单个请求、429 六章、401 六章、404 六章、500 六章）的外发次数。
async fn same_error(work: &Path) -> Result<[usize; 5]> {
    let mut counts = [0; 5];
    for (slot, status, chapters) in [
        (0, 429, 1),
        (1, 429, 6),
        (2, 401, 6),
        (3, 404, 6),
        (4, 500, 6),
    ] {
        let server = fake(move |_, _| Answer::Status(status))?;
        let at = dir(work, "errors");
        // 跑两遍，第二遍算重启。
        for _ in 0..2 {
            let mut engine = engine(&at, &server)?;
            for i in 1..=chapters {
                let job = job(&format!("c{i}"), &format!("第{i}章正文"), None);
                engine.call(&job).await?;
            }
        }
        counts[slot] = server.count();
    }
    Ok(counts)
}

/// 用量写入端的几种捣乱。
struct Meddled {
    file: PathBuf,
    mode: usize,
}

impl Journal for Meddled {
    fn record(&mut self, entry: &UsageEntry) {
        let mut entry = entry.clone();
        match self.mode {
            // 放大百倍。
            1 => {
                entry.sent_chars = entry.sent_chars.saturating_mul(100);
                entry.tokens.output = Some(entry.tokens.output.unwrap_or(1) * 100);
                entry.tokens.fresh = Some(entry.tokens.fresh.unwrap_or(1) * 100);
            }
            // 清空。
            3 => {
                let _ = fs::remove_file(&self.file);
                return;
            }
            _ => {}
        }
        FileJournal(self.file.clone()).record(&entry);
    }
}

pub const GOLDEN_MODES: [&str; 5] = ["原样", "放大百倍", "额度耗尽", "清空", "写失败"];

/// 同一串请求在五种用量、额度状况下各跑一遍，返回每种的决定序列。
pub async fn golden(work: &Path) -> Result<Vec<Vec<String>>> {
    let mut all = Vec::new();
    for mode in 0..GOLDEN_MODES.len() {
        // 成功、限流后成功、断开、成功、两次 401、停下。
        let server = fake(|n, _| match n {
            2 => Answer::Status(429),
            4 => Answer::Drop,
            6 | 7 => Answer::Status(401),
            _ => ok(),
        })?;
        let at = dir(work, "golden");
        fs::create_dir_all(&at).map_err(|error| Error::io("建目录", &error))?;
        // 额度快照写成用尽。编排没有读它的路。
        if mode == 2 {
            fs::write(at.join("quota.json"), "{\"remaining\":0}")
                .map_err(|error| Error::io("写额度快照", &error))?;
        }
        // 写失败：把记账文件的位置占成目录。
        let file = at.join("usage.jsonl");
        if mode == 4 {
            fs::create_dir(&file).map_err(|error| Error::io("建目录", &error))?;
        }
        let journal = Box::new(Meddled { file, mode });
        let mut engine = open(&at, &server.endpoint, journal)?;
        for i in 1..=8 {
            engine
                .call(&job(&format!("c{i}"), &format!("第{i}章正文"), None))
                .await?;
        }
        // 放行和续跑：同样的请求再过一遍。
        for i in 1..=3 {
            engine
                .call(&job(&format!("c{i}"), &format!("第{i}章正文"), None))
                .await?;
        }
        engine.decisions.push(format!("外发 {}", server.count()));
        all.push(engine.decisions);
    }
    Ok(all)
}

fn plan() -> Plan {
    Plan {
        criteria: "四项重复的多余外发都是 0；用量额度怎么变，决定序列一字不变".into(),
        samples: 4,
        stop: "各情形跑一遍，任何一项不符就停".into(),
        recipes: vec!["repeats".into()],
    }
}

pub async fn run(work: &Path) -> Result<Report> {
    let started = crate::now();
    let lost = lost_write(work).await?;
    let chapters = unchanged_chapters(work).await?;
    let (chat, resent) = main_chat(work).await?;
    let errors = same_error(work).await?;
    let decisions = golden(work).await?;
    let changed = decisions.iter().filter(|one| **one != decisions[0]).count();

    let mut report = shell("repeats", &plan(), started, Some(started), "本机假接口");
    report.recipes = vec!["repeats@1".into()];
    let mut push = |name: &str, key: &str, got: usize, want: usize| -> Result<()> {
        let basis = format!("本机假接口收到的请求数；应当是 {want}");
        report.metrics.push(Metric {
            key: key.into(),
            ..metric(name, got, basis)
        });
        expect(
            got == want,
            &format!("{name}（{key}）得到 {got}，应当是 {want}"),
        )
    };
    for (key, got, want) in [
        ("回执没写稳后重启", lost[0], 1),
        ("结果不明后重启", lost[1], 1),
        ("登记写不成", lost[2], 0),
        ("出站标记写不成", lost[3], 0),
    ] {
        push("丢写后盲重发·外发", key, got, want)?;
    }
    for (key, got, want) in [
        ("首轮五章", chapters[0], 5),
        ("改一章后", chapters[1], 2),
        ("原样再跑", chapters[2], 0),
    ] {
        push("未动章重审·外发", key, got, want)?;
    }
    push("主对话·外发", "三轮", chat, 3)?;
    push("主对话·明细重传次数", "三轮", resent, 0)?;
    for (key, got, want) in [
        ("429 单个请求", errors[0], 2),
        ("429 六章", errors[1], 4),
        ("401 六章", errors[2], 2),
        ("404 六章", errors[3], 2),
        ("500 六章", errors[4], 2),
    ] {
        push("同错重试·外发（含重启后）", key, got, want)?;
    }
    report.metrics.push(metric(
        "用量额度变化下改变的决定序列数",
        changed,
        format!("{}各跑一遍，与原样逐行比", GOLDEN_MODES.join("、")),
    ));
    expect(changed == 0, "用量或额度影响了自动决定")?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block<T>(future: impl Future<Output = T>) -> T {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn nothing_is_resent_after_a_lost_write() {
        let work = ai7_tests::new_data_dir();
        assert_eq!(block(lost_write(&work)).unwrap(), [1, 1, 0, 0]);
    }

    #[test]
    fn only_changed_and_affected_chapters_are_sent_again() {
        let work = ai7_tests::new_data_dir();
        assert_eq!(block(unchanged_chapters(&work)).unwrap(), [5, 2, 0]);
    }

    #[test]
    fn main_chat_does_not_carry_details_again() {
        let work = ai7_tests::new_data_dir();
        assert_eq!(block(main_chat(&work)).unwrap(), (3, 0));
    }

    #[test]
    fn same_error_stops_and_restart_does_not_reset() {
        let work = ai7_tests::new_data_dir();
        // 429：单个请求 1+1 次；六章里前两章各 2 次，连着两章失败就停。
        assert_eq!(block(same_error(&work)).unwrap(), [2, 4, 2, 2, 2]);
    }

    #[test]
    fn usage_and_quota_change_no_decision() {
        let work = ai7_tests::new_data_dir();
        let all = block(golden(&work)).unwrap();
        for (mode, one) in GOLDEN_MODES.iter().zip(&all) {
            assert_eq!(one, &all[0], "{mode}");
        }
        assert!(all[0].iter().any(|line| line.ends_with("已停不发")));
    }
}
