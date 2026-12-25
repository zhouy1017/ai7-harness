//! 从命令行走到头。真实通道一律指向本机假接口或假客户端。

use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

use super::*;
use crate::{
    engine::{Job, Reply},
    fake::{Answer, Fake},
    report::RunResult,
};

const MODEL: &str = "fake-model";

const SLOT: &str = "opencode-go";

struct Bench {
    root: PathBuf,
    fake: Fake,
    vault: Vault,
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

impl Bench {
    async fn new() -> Self {
        // 审阅标准：书名作者给没给，判断出来的不一样。
        let standard = |level: &str| {
            json!({"规范程度": level, "写作年代": "当代", "容许的写法": ["口语"],
                "依据": [{"段": 1, "引文": "知到"}]})
            .to_string()
        };
        let (named, hidden) = (standard("当代标准"), standard("轻度规范"));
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
        let noted = answer.replace(r#""把握":"低""#, r#""把握":"低","说明":"可能是当时写法""#);
        assert_ne!(noted, answer);
        // 复核三次：待对底本、合乎标准、没答。
        let checked = AtomicUsize::new(0);
        let fake = Fake::start(MODEL, move |_, body| {
            if body.contains("【意见】") {
                return Answer::Text(match checked.fetch_add(1, Ordering::Relaxed) {
                    0 => r#"{"复核":[{"编号":1,"结论":"待对底本"}]}"#.into(),
                    1 => r#"{"复核":[{"编号":"1","结论":"合乎本书标准"}]}"#.into(),
                    _ => r#"{"复核":[]}"#.into(),
                });
            }
            Answer::Text(if body.contains("【正文特征】") {
                let shown = body.contains("某某");
                if shown { &named } else { &hidden }.clone()
            } else if body.contains("【第一处】") {
                cross.clone()
            } else if body.contains("拿不准就照报") {
                noted.clone()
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
                "provider": "fake", "slot": SLOT, "max_output_tokens": 100,
            })
            .to_string(),
        );
        write(
            &root.join("rules.jsonl"),
            "{\"id\":\"r1\",\"text\":\"数字要一致\"}\n",
        );
        let vault = keys::tests::vault_with(SLOT).await;
        Self { root, fake, vault }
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
        dispatch(words, &self.vault).await
    }

    async fn run(&self, recipe: &str, group: &str, real: bool) -> Result<()> {
        self.run_with(recipe, group, real, &[]).await
    }

    async fn run_with(&self, recipe: &str, group: &str, real: bool, more: &[&str]) -> Result<()> {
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
        words.extend(more);
        self.go("run", &words).await
    }

    fn point_channel_at_fake(&self) {
        let path = self.root.join("channel.json");
        let mut channel: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        channel["endpoint"] = self.fake.endpoint.clone().into();
        write(&path, &channel.to_string());
    }

    fn result(&self, group: &str) -> RunResult {
        RunResult::read(&self.work().join(format!("result-{group}.json"))).unwrap()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn real_calls_stay_closed_without_both_switch_and_mark() {
    let bench = Bench::new().await;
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
    let bench = Bench::new().await;
    bench.authorize();
    let ids: Vec<String> = recipe::all()
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .filter(|id| !id.starts_with("update") && id != "judge" && id != "votes-3")
        .filter(|id| !id.contains("standard"))
        .collect();
    for id in &ids {
        bench.run(id, id, true).await.unwrap();
        let result = bench.result(id);
        assert_eq!(result.repeats.len(), 3, "{id}");
        assert!(result.repeats.iter().all(|r| r.bad_format == 0), "{id}");
        if id.ends_with("-ours") || id.ends_with("-native") {
            assert_eq!(result.repeats[0].drafts.len(), 1, "{id}");
        } else if !id.starts_with("score") {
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
    // 不加票的一遍 1 次。加票的接着它的发现往下问，过半即止，一遍只多 1 次。
    let sends = |id: &str| bench.result(id).usage[0].value.as_u64().unwrap();
    let bare = bench.run("votes-3", "votes-3", true).await.unwrap_err();
    assert_eq!(bare.code, "LAB_NO_ATTACHMENT", "没给第一票不许开始");
    let first = bench.work().join("result-votes-1.json");
    let first = first.to_string_lossy().into_owned();
    let from = ["--from", first.as_str()];
    bench
        .run_with("votes-3", "votes-3", true, &from)
        .await
        .unwrap();
    assert_eq!((sends("votes-1"), sends("votes-3")), (3, 3));
    assert!(!bench.result("votes-3").repeats[0].findings.is_empty());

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
    // 两处矛盾的要把另一段也给裁判，单看一段判不了。
    let entries: Vec<Value> = serde_json::from_str(&pool).unwrap();
    let texts: Vec<&str> = entries
        .iter()
        .filter_map(|e| e["other_text"].as_str())
        .collect();
    assert!(texts.contains(&"他知到自己三十岁。"), "{texts:?}");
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
async fn a_standard_is_settled_first_and_goes_with_every_judgement() {
    let bench = Bench::new().await;
    bench.authorize();
    let refused = bench.run("proofread-standard", "with", true).await;
    assert_eq!(refused.unwrap_err().code, "LAB_NO_STANDARD");
    assert_eq!(bench.fake.count(), 0, "没有标准的一次都不许发");

    write(
        &bench.root.join("known.json"),
        &json!({"own-x": {"title": "某书", "author": "某某", "genre": "小说", "expect": "当代标准"}})
            .to_string(),
    );
    let names = [
        "plan.json",
        "books",
        ".runtime/work",
        "out",
        "channel.json",
        "known.json",
        ".runtime/work/standards.json",
        ".runtime/work/result-with.json",
        ".runtime/work/result-without.json",
        ".runtime/work/pool.json",
    ];
    let paths = names.map(|name| bench.at(name));
    let [
        plan,
        books,
        work,
        out,
        channel,
        known,
        standards,
        with,
        without,
        pool,
    ] = paths.each_ref().map(String::as_str);
    let real = [
        "--plan",
        plan,
        "--work",
        work,
        "--real",
        "--channel",
        channel,
    ];
    let mut words = vec!["--group", "std", "--books", known, "--manuscripts", books];
    words.extend(["--out", out]);
    words.extend(real);
    bench.go("standard", &words).await.unwrap();
    assert_eq!(bench.fake.count(), 2, "给书名作者一遍，隐去一遍");
    let told = fs::read_to_string(bench.root.join("out/standard-std.json")).unwrap();
    assert!(told.contains("轻度规范") && !told.contains("知到"));

    let more = ["--standards", standards, "--repeats", "1"];
    bench
        .run_with("proofread-standard", "with", true, &more)
        .await
        .unwrap();
    bench
        .run_with("proofread-3000", "without", true, &["--repeats", "1"])
        .await
        .unwrap();
    let words = [
        "--without",
        without,
        "--with",
        with,
        "--standards",
        standards,
        "--manuscripts",
        books,
        "--out",
        out,
    ];
    bench.go("standard-compare", &words).await.unwrap();

    let words = [
        "--result",
        with,
        "--manuscripts",
        books,
        "--work",
        work,
        "--standards",
        standards,
    ];
    bench.go("pool", &words).await.unwrap();
    let held = fs::read_to_string(pool).unwrap();
    assert!(
        held.contains("规范程度：当代标准"),
        "裁判也要照这本书的标准判"
    );
    let mut words = vec!["--pool", pool];
    words.extend(real);
    bench.go("judge", &words).await.unwrap();
    let problems = report::check_dir(&bench.root.join("out"), &[bench.root.join("books")]).unwrap();
    assert_eq!(problems, Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_check_against_the_standard_only_drops_what_it_was_told_to() {
    let bench = Bench::new().await;
    bench.authorize();
    let standards = bench.at("standards.json");
    write(
        &bench.root.join("standards.json"),
        &json!([{"book": "own-x", "named": true, "said": {
            "规范程度": "原貌保留", "写作年代": "1920 年代（据正文）",
            "容许的写法": ["著作着用，如“看著”"], "从严的项": ["标点"]}}])
        .to_string(),
    );
    let more = ["--standards", &standards];
    let found = |group: &str| bench.result(group).repeats;
    bench
        .run_with("proofread-standard-short", "short", true, &more)
        .await
        .unwrap();
    assert!(found("short")[0].findings.iter().all(|f| f.check_source));
    bench.run("proofread-3000", "base", true).await.unwrap();
    let given = found("base")[0].findings.len();
    assert_eq!(given, 1);

    let from = bench.work().join("result-base.json");
    let from = from.to_string_lossy().into_owned();
    let bare = bench.run_with("check-standard", "bare", true, &more).await;
    assert_eq!(bare.unwrap_err().code, "LAB_NO_ATTACHMENT");
    let more = ["--standards", &standards, "--from", &from];
    bench
        .run_with("check-standard", "check", true, &more)
        .await
        .unwrap();
    let after = found("check");
    let count = |n: usize| after[n].findings.len();
    assert!(after[0].findings[0].check_source, "待对底本的单列");
    assert_eq!((count(0), count(1)), (1, 0), "合乎标准的去掉");
    assert_eq!(count(2), 1, "没答的照旧保留，不能丢真错");
    assert!(!after[2].findings[0].check_source);

    let (books, out) = (bench.at("books"), bench.at("out"));
    let arm = bench.work().join("result-check.json");
    let words = [
        "--base",
        &from,
        "--base",
        &from,
        "--arm",
        &arm.to_string_lossy(),
        "--manuscripts",
        &books,
        "--out",
        &out,
    ];
    bench.go("standard-uses", &words).await.unwrap();
    let told = fs::read_to_string(bench.root.join("out/standard-uses-check.json")).unwrap();
    assert!(told.contains("待对底本算找到") && !told.contains("看不出"));
    let problems = report::check_dir(&bench.root.join("out"), &[bench.root.join("books")]).unwrap();
    assert_eq!(problems, Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn updating_by_changes_is_compared_with_rereading() {
    let bench = Bench::new().await;
    bench.authorize();
    write(
        &bench.root.join("pairs/P2-old.txt"),
        "他知道自己三十岁。\n后来他说自己三十岁。\n",
    );
    write(
        &bench.root.join("pairs/P2-new.txt"),
        "他知道自己三十岁。\n后来他说自己四十岁。\n",
    );
    // C2 有争议：假应答没提它，照规矩算依据不足，但不许数进去。
    write(
        &bench.root.join("pairs/P2.expected.json"),
        &json!({"new_to_old": [[0], [1]], "conclusions": [
            {"id": "C1", "text": "年龄一致", "old_paras": [1], "verdict": "修改"},
            {"id": "C2", "text": "说了两次", "old_paras": [0], "verdict": "维持", "disputed": true},
        ]})
        .to_string(),
    );
    let paths =
        ["plan.json", "pairs", ".runtime/work", "out", "channel.json"].map(|name| bench.at(name));
    let [plan, pairs, work, out, channel] = paths.each_ref().map(String::as_str);
    let words = [
        "--group",
        "u",
        "--plan",
        plan,
        "--pairs",
        pairs,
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
    bench.go("update", &words).await.unwrap();
    assert_eq!(bench.fake.count(), 2);
    let report: Value =
        serde_json::from_str(&fs::read_to_string(bench.root.join("out/update-u.json")).unwrap())
            .unwrap();
    let value = |name: &str| -> Vec<u64> {
        let metrics = report["metrics"].as_array().unwrap().iter();
        metrics
            .filter(|m| m["name"] == name)
            .map(|m| m["value"].as_u64().unwrap())
            .collect()
    };
    assert_eq!(value("旧结论条数"), [1]);
    assert_eq!(value("有争议的条数"), [1]);
    assert_eq!(value("漏掉的变化"), [0, 0]);
    assert_eq!(value("没变却说依据不足"), [0, 0]);
    assert_eq!(report["ids"]["有争议，不计数"], json!(["P2.C2"]));
    assert!(
        report::check_dir(&bench.root.join("out"), &[])
            .unwrap()
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn blind_review_goes_from_two_runs_to_a_tally() {
    let bench = Bench::new().await;
    bench.authorize();
    let mut results = Vec::new();
    for id in ["report-ours", "report-native"] {
        bench
            .run_with(id, id, true, &["--repeats", "1"])
            .await
            .unwrap();
        results.push(bench.work().join(format!("result-{id}.json")));
    }
    let pair = format!("{},{}", results[0].display(), results[1].display());
    let (plan, work, out) = (
        bench.at("plan.json"),
        bench.at(".runtime/work"),
        bench.at("out"),
    );
    bench
        .go("blind", &["--pair", &pair, "--work", &work])
        .await
        .unwrap();
    assert!(bench.work().join("blind/index.html").is_file());
    let said = [
        "--said", "1平", "--plan", &plan, "--work", &work, "--out", &out,
    ];
    bench.go("unblind", &said).await.unwrap();
    let report = fs::read_to_string(bench.root.join("out/blind.json")).unwrap();
    assert!(report.contains("只验程序，不作质量结论") && !report.contains("证据不足"));
    let problems = report::check_dir(&bench.root.join("out"), &[bench.root.join("books")]).unwrap();
    assert_eq!(problems, Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread")]
async fn sizes_are_tried_upwards_and_stop_at_the_first_loss() {
    let mut bench = Bench::new().await;
    // 假通道只装得下一次：第一次把记号全交回，第二次只交回开头的。
    bench.fake = Fake::start(MODEL, |n, body| {
        let marks: Vec<&str> = body
            .split("〔记号 ")
            .skip(1)
            .filter_map(|rest| rest.get(..12))
            .filter(|mark| mark.is_ascii())
            .collect();
        let kept = if n == 1 { marks.len() } else { 1 };
        Answer::Text(json!({"记号": &marks[..kept]}).to_string())
    })
    .unwrap();
    bench.point_channel_at_fake();
    bench.authorize();
    let paths =
        ["plan.json", "books", ".runtime/work", "out", "channel.json"].map(|name| bench.at(name));
    let [plan, books, work, out, channel] = paths.each_ref().map(String::as_str);
    let words = [
        "--group",
        "c",
        "--plan",
        plan,
        "--manuscripts",
        books,
        "--sizes",
        "3000,1000,2000",
        "--work",
        work,
        "--out",
        out,
        "--real",
        "--channel",
        channel,
    ];
    bench.go("capacity", &words).await.unwrap();
    assert_eq!(bench.fake.count(), 2, "漏了就不再往上试");
    let report: Value =
        serde_json::from_str(&fs::read_to_string(bench.root.join("out/capacity-c.json")).unwrap())
            .unwrap();
    assert_eq!(report["metrics"][0]["value"], 1000);
    // 重跑拿不到新证据，要换分组。
    assert_eq!(
        bench.go("capacity", &words).await.unwrap_err().code,
        "LAB_USAGE"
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
    let mut bench = Bench::new().await;
    bench.fake = Fake::start(MODEL, |n, _| {
        Answer::Text(replies[(n - 1).min(replies.len() - 1)].to_owned())
    })
    .unwrap();
    bench.point_channel_at_fake();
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
