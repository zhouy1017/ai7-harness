//! 从命令行走到头。真实通道一律指向本机假接口或假客户端。

use serde_json::{Value, json};

use super::*;
use crate::{
    engine::{Job, Reply},
    fake::{Answer, Fake},
    report::RunResult,
};

const MODEL: &str = "fake-model";

struct Bench {
    root: PathBuf,
    fake: Fake,
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

impl Bench {
    fn new() -> Self {
        let answer = json!({
            "发现": [{"段": 1, "引文": "知到", "改为": "知道", "处理": "应改", "类别": "A", "把握": "低"}],
            "记录": "账",
            "事实": [
                {"段": 1, "主体": "他", "属性": "年龄", "值": "三十", "引文": "三十岁"},
                {"段": 2, "主体": "他", "属性": "年龄", "值": "四十", "引文": "四十岁"},
            ],
            "评分": [{"项": 1, "答": "是"}],
            "判定": [{"编号": "C1", "结论": "修改", "段": 2, "引文": "四十岁"}],
        })
        .to_string();
        // 两端放在一起问的请求，回一条带“另一处”的跨章发现。
        let cross = json!({"发现": [{
            "段": 2, "引文": "四十岁", "处理": "应改", "类别": "F",
            "另一处": {"段": 1, "引文": "三十岁"},
        }]})
        .to_string();
        let fake = Fake::start(MODEL, move |_, body| {
            Answer::Text(if body.contains("【第一处】") {
                cross.clone()
            } else {
                answer.clone()
            })
        })
        .unwrap();
        let root = ai7_tests::new_data_dir();
        let (paragraphs, answers) = crate::materials::tests::sample();
        write(&root.join("books/own-x-v1.txt"), paragraphs);
        write(
            &root.join("books/own-x-v1.answers.json"),
            &answers.to_string(),
        );
        let recipes: Vec<String> = recipe::all().unwrap().into_iter().map(|r| r.id).collect();
        write(
            &root.join("plan.json"),
            &json!({"criteria": "差十个百分点", "samples": 2, "stop": "跑完", "recipes": recipes})
                .to_string(),
        );
        write(
            &root.join("channel.json"),
            &json!({
                "track": "http", "format": "chat", "endpoint": fake.endpoint, "model": MODEL,
                // 借一个一定存在的变量当假密钥。
                "provider": "fake", "key_env": "AI7_TASK_ID", "max_output_tokens": 100,
            })
            .to_string(),
        );
        write(
            &root.join("rules.jsonl"),
            "{\"id\":\"r1\",\"text\":\"数字要一致\"}\n",
        );
        Self { root, fake }
    }

    fn at(&self, name: &str) -> String {
        self.root.join(name).to_string_lossy().into_owned()
    }

    fn work(&self) -> PathBuf {
        self.root.join(".runtime/work")
    }

    fn authorize(&self) {
        let plan = Plan::read(&self.root.join("plan.json")).unwrap();
        write(&self.work().join("real-calls.authorized"), &plan.digest());
    }

    async fn go(&self, command: &str, extra: &[&str]) -> Result<()> {
        let mut words = vec![command.to_owned()];
        words.extend(extra.iter().map(|s| s.to_string()));
        dispatch(words).await
    }

    async fn run(&self, recipe: &str, group: &str, real: bool) -> Result<()> {
        let paths = [
            self.at("plan.json"),
            self.at("books"),
            self.at(".runtime/work"),
            self.at("out"),
            self.at("channel.json"),
            self.at("rules.jsonl"),
        ];
        let [plan, books, work, out, channel, rules] = paths.each_ref().map(String::as_str);
        let mut words = vec![
            "--recipe",
            recipe,
            "--group",
            group,
            "--plan",
            plan,
            "--manuscripts",
            books,
            "--work",
            work,
            "--out",
            out,
            "--rules",
            rules,
            "--skills",
            rules,
        ];
        if real {
            words.extend(["--real", "--channel", channel]);
        }
        self.go("run", &words).await
    }

    fn result(&self, group: &str) -> RunResult {
        RunResult::read(&self.work().join(format!("result-{group}.json"))).unwrap()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn real_calls_stay_closed_without_both_switch_and_mark() {
    let bench = Bench::new();
    // 什么开关都没有。
    assert_eq!(
        bench.run("read-a", "g", false).await.unwrap_err().code,
        "LAB_USAGE"
    );
    // 只有参数。
    assert_eq!(
        bench.run("read-a", "g", true).await.unwrap_err().code,
        "LAB_NOT_AUTHORIZED"
    );
    // 标记对的是别的计划。
    write(&bench.work().join("real-calls.authorized"), "0000");
    assert_eq!(
        bench.run("read-a", "g", true).await.unwrap_err().code,
        "LAB_NOT_AUTHORIZED"
    );
    // 只有标记。
    bench.authorize();
    assert_eq!(
        bench.run("read-a", "g", false).await.unwrap_err().code,
        "LAB_USAGE"
    );
    assert_eq!(bench.fake.count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn every_recipe_runs_and_a_rerun_sends_nothing() {
    let bench = Bench::new();
    bench.authorize();
    let ids: Vec<String> = recipe::all()
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .filter(|id| !id.starts_with("update") && id != "judge")
        .collect();
    for id in &ids {
        bench.run(id, id, true).await.unwrap();
        let result = bench.result(id);
        assert_eq!(result.repeats.len(), 3, "{id}");
        assert!(result.repeats.iter().all(|r| r.bad_format == 0), "{id}");
        if !id.starts_with("score") {
            assert!(!result.repeats[0].findings.is_empty(), "{id}");
        }
    }
    assert_eq!(
        bench.result("score-yesno").repeats[0].scores["own-x.v1"],
        100.0
    );
    // 丙和分开问都要认出两端矛盾。
    for id in ["read-c", "cross-separate"] {
        let found = &bench.result(id).repeats[0].findings;
        assert!(found.iter().any(|f| f.other.is_some()), "{id}");
    }
    // 不加票 1 次；加票的拿不准再问，过半即止：1 + 1。三遍。
    let sends = |id: &str| bench.result(id).usage[0].value.as_u64().unwrap();
    assert_eq!((sends("votes-1"), sends("votes-3")), (3, 6));

    let before = bench.fake.count();
    bench.run("read-a", "read-a", true).await.unwrap();
    assert_eq!(bench.fake.count(), before, "同样的内容不许再发");

    let pair = format!(
        "{},{}",
        bench.work().join("result-read-a.json").display(),
        bench.work().join("result-read-b.json").display()
    );
    let (books, out) = (bench.at("books"), bench.at("out"));
    bench
        .go(
            "compare",
            &["--pair", &pair, "--manuscripts", &books, "--out", &out],
        )
        .await
        .unwrap();
    let compared = fs::read_to_string(bench.root.join("out/compare-read-a-read-b.json")).unwrap();
    // 指向本机假接口的，不许下质量结论。
    assert!(compared.contains("只验程序，不作质量结论") && !compared.contains("看不出"));
    // 同一分组换配方要拒绝，免得拿到别人的应答。
    assert_eq!(
        bench.run("read-b", "read-a", true).await.unwrap_err().code,
        "LAB_USAGE"
    );

    // 待判池和裁判。
    let found = bench.work().join("result-read-c.json");
    let work = bench.at(".runtime/work");
    bench
        .go(
            "pool",
            &[
                "--result",
                &found.to_string_lossy(),
                "--manuscripts",
                &books,
                "--work",
                &work,
            ],
        )
        .await
        .unwrap();
    let pool = fs::read_to_string(bench.work().join("pool.json")).unwrap();
    assert!(!pool.contains("read-c"), "给裁判的东西不带出处");
    let (plan, channel) = (bench.at("plan.json"), bench.at("channel.json"));
    let pool_path = bench.work().join("pool.json");
    bench
        .go(
            "judge",
            &[
                "--pool",
                &pool_path.to_string_lossy(),
                "--plan",
                &plan,
                "--work",
                &work,
                "--real",
                "--channel",
                &channel,
            ],
        )
        .await
        .unwrap();

    // 出来的报告过得了检查，里面没有稿件文字和路径。
    let problems = report::check_dir(&bench.root.join("out"), &[bench.root.join("books")]).unwrap();
    assert_eq!(problems, Vec::<String>::new());
    let written = fs::read_to_string(bench.root.join("out/run-read-a.json")).unwrap();
    assert!(!written.contains("知到") && !written.contains(".runtime"));
}

#[tokio::test(flavor = "multi_thread")]
async fn updating_by_changes_is_compared_with_rereading() {
    let bench = Bench::new();
    bench.authorize();
    write(
        &bench.root.join("old.txt"),
        "他知道自己三十岁。\n后来他说自己三十岁。\n",
    );
    write(
        &bench.root.join("new.txt"),
        "他知道自己三十岁。\n后来他说自己四十岁。\n",
    );
    write(
        &bench.root.join("P2.expected.json"),
        &json!({"conclusions": [
            {"id": "C1", "text": "年龄一致", "old_paras": [1], "verdict": "修改"},
        ]})
        .to_string(),
    );
    let paths = [
        "plan.json",
        "old.txt",
        "new.txt",
        "P2.expected.json",
        ".runtime/work",
        "out",
        "channel.json",
    ]
    .map(|name| bench.at(name));
    let [plan, old, new, expected, work, out, channel] = paths.each_ref().map(String::as_str);
    bench
        .go(
            "update",
            &[
                "--group",
                "u",
                "--plan",
                plan,
                "--old",
                old,
                "--new",
                new,
                "--expected",
                expected,
                "--work",
                work,
                "--out",
                out,
                "--real",
                "--channel",
                channel,
            ],
        )
        .await
        .unwrap();
    assert_eq!(bench.fake.count(), 2);
    let report: Value =
        serde_json::from_str(&fs::read_to_string(bench.root.join("out/update-u.json")).unwrap())
            .unwrap();
    let missed = report["metrics"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["name"] == "漏掉的变化")
        .all(|m| m["value"] == 0);
    assert!(missed);
    assert!(
        report::check_dir(&bench.root.join("out"), &[])
            .unwrap()
            .is_empty()
    );
}

fn job() -> Job {
    Job {
        kind: "review".into(),
        target: "c1".into(),
        fixed: "说明".into(),
        text: "第一章".into(),
        windows: vec!["第一章".into()],
        skills: Vec::new(),
        upstream: None,
        vote: 1,
    }
}

fn open(work: &Path, channel: Channel) -> Engine {
    let journal = Box::new(FileJournal(work.join("usage.jsonl")));
    Engine::new(FileLedger::open(work).unwrap(), channel, journal, "g", 1)
}

#[tokio::test(flavor = "multi_thread")]
async fn replay_goes_through_the_ledger_and_keeps_its_grade() {
    let snapshot = ai7_replay::RequestSnapshot::new(ai7_replay::Parts {
        kind: "review",
        skills: &[],
        windows: &["第一章"],
        prompt: "说明",
        fixed: "说明",
        text: "第一章",
        model: MODEL,
        output_format: 1,
        upstream: None,
        tools: false,
    });
    let file = json!({
        "format": "ai7.replay/1",
        "source": {"kind": "synthetic"},
        "recordings": [{"id": "one", "request": snapshot, "answer": "{}"}],
    });
    let mut library = Library::default();
    library.load(&file.to_string()).unwrap();
    let work = ai7_tests::new_data_dir();
    let mut engine = open(
        &work,
        Channel::Replay {
            player: Box::new(Player::new(library, FakeClock::at(1))),
            model: MODEL.into(),
        },
    );
    assert_eq!(engine.call(&job()).await.unwrap(), Reply::Text("{}".into()));
    assert!(engine.ledger.first_call_at().is_some());
    let level = level(&engine, None);
    assert!(!report::is_quality_level(&level), "{level}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_client_that_dies_is_not_started_again() {
    let root = ai7_tests::new_data_dir();
    // 假客户端：记一笔自己被启动过，然后什么也不说就退出。
    let started = root.join("started");
    let program = if cfg!(windows) {
        let path = root.join("claude.cmd");
        write(
            &path,
            &format!("@echo x>>\"{}\"\r\n@exit /b 1\r\n", started.display()),
        );
        path
    } else {
        let path = root.join("claude");
        write(
            &path,
            &format!("#!/bin/sh\necho x >> '{}'\nexit 1\n", started.display()),
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    };
    let channel = || Channel::Cli {
        client: OfficialClient::Claude,
        program: program.clone(),
        model: MODEL.into(),
        work_root: root.join("cli"),
        environment: std::env::vars_os().collect(),
    };
    let work = root.join("work");
    let reply = open(&work, channel()).call(&job()).await.unwrap();
    assert!(matches!(reply, Reply::Failed(_)), "{reply:?}");
    assert_eq!(
        open(&work, channel()).call(&job()).await.unwrap(),
        Reply::Suspended
    );
    assert_eq!(fs::read_to_string(started).unwrap().lines().count(), 1);
}

/// 按给定顺序回应答，最后一个一直重复。
/// 返回（第一次跑外发几次，记的缺口数，重启再跑外发几次）。
async fn format_trial(replies: &'static [&'static str]) -> (usize, u64, usize) {
    let mut bench = Bench::new();
    bench.fake = Fake::start(MODEL, |n, _| {
        Answer::Text(replies[(n - 1).min(replies.len() - 1)].to_owned())
    })
    .unwrap();
    let channel = fs::read_to_string(bench.root.join("channel.json")).unwrap();
    let mut channel: Value = serde_json::from_str(&channel).unwrap();
    channel["endpoint"] = bench.fake.endpoint.clone().into();
    write(&bench.root.join("channel.json"), &channel.to_string());
    bench.authorize();
    let paths =
        ["plan.json", "books", ".runtime/work", "out", "channel.json"].map(|name| bench.at(name));
    let [plan, books, work, out, channel] = paths.each_ref().map(String::as_str);
    let words = [
        "--recipe",
        "read-a",
        "--group",
        "g",
        "--plan",
        plan,
        "--manuscripts",
        books,
        "--work",
        work,
        "--out",
        out,
        "--repeats",
        "1",
        "--real",
        "--channel",
        channel,
    ];
    bench.go("run", &words).await.unwrap();
    let first = bench.fake.count();
    let gaps = bench.result("g").repeats[0].bad_format;
    // 第二次是重新开账本，算重启。
    bench.go("run", &words).await.unwrap();
    assert_eq!(bench.result("g").repeats[0].bad_format, gaps, "缺口照记");
    (first, gaps, bench.fake.count() - first)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_badly_formatted_answer_is_asked_once_more_and_only_once() {
    let once = format_trial(&["不是那个格式", "{\"发现\":[]}"]).await;
    assert_eq!(once, (2, 0, 0));
    assert_eq!(format_trial(&["{\"别的\":1}"]).await, (2, 1, 0));
}
