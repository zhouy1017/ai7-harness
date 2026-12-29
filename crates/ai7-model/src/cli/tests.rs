//! 用自己编的假客户端测，不碰本机真的 `claude`、`codex`、`agy`。
//! 样例标了出处：“文档”是照抄官方页面，“合成”是照公开的字段自拟。

mod doings;
mod fake;
mod finding;
mod leftovers;
mod proof;
mod seats;
mod self_check;

use std::time::Duration;

use super::*;
use crate::send::{
    LedgerError, Settled, Stage, Text,
    fake_ledger::{FakeLedger, Step, attempt},
    register, unix_now,
};

const MANUSCRIPT: &str = "他把那封信压在镇纸底下，谁也没告诉。";
const SECRET: &str = "sk-fake-for-test";
const MODEL: &str = "m-1";
const EMAIL: &str = "wanghai@example.com";
const ALL: [OfficialClient; 3] = [
    OfficialClient::Claude,
    OfficialClient::Codex,
    OfficialClient::Agy,
];

/// 一家假客户端，和给它的一次请求。
struct Fake {
    client: OfficialClient,
    fake: fake::Fake,
}

impl std::ops::Deref for Fake {
    type Target = fake::Fake;

    fn deref(&self) -> &fake::Fake {
        &self.fake
    }
}

impl Fake {
    fn new(client: OfficialClient, output: &str, code: i32) -> Self {
        let fake = fake::Fake::new(client.program_name());
        fake.set("output", output);
        fake.set("code", &code.to_string());
        Self { client, fake }
    }

    fn request(&self) -> Request {
        Request {
            client: self.client,
            program: self.program.clone(),
            model: MODEL.into(),
            text: MANUSCRIPT.into(),
            work_root: self.home.join("work"),
            environment: Vec::new(),
            timeouts: Timeouts::default(),
        }
    }

    fn around(&self) -> Surroundings {
        Surroundings {
            work_root: self.home.join("work"),
            environment: self.environment(),
        }
    }

    async fn run(&self) -> Settled {
        run(self.request()).await
    }

    /// 问它登录状态时，说登录好了。
    fn signed_in(self) -> Self {
        match self.client {
            OfficialClient::Claude => {
                let said = claude_login(EMAIL, "org-1", "claude.ai").to_string();
                self.answers("auth status", &said, "", 0);
            }
            OfficialClient::Codex => {
                self.answers("login status", "", "Logged in using ChatGPT\n", 0);
            }
            OfficialClient::Agy => self.answers("login --status", "", "", 0),
        }
        self
    }

    /// 它报的版本，三家各照自己的写法。
    fn versioned(self, version: &str) -> Self {
        let said = match self.client {
            OfficialClient::Claude => format!("{version} (Claude Code)\n"),
            OfficialClient::Codex => format!("codex-cli {version}\n"),
            OfficialClient::Agy => format!("{version}\n"),
        };
        self.answers("--version", &said, "", 0);
        self
    }

    /// 在它自己那台“电脑”上找到它。
    async fn found(&self) -> Installed {
        let mut found = find::find_with(self.client, &self.around(), &[]).await;
        assert_eq!(found.len(), 1, "{found:?}");
        found.remove(0)
    }
}

/// 官方页面写了 `loggedIn`、`authMethod`；`email`、`orgId` 没写，是照猜的。【待验】
fn claude_login(email: &str, organization: &str, method: &str) -> Value {
    json!({"loggedIn":true,"authMethod":method,"apiProvider":"firstParty",
        "configDirectory":"某个目录","email":email,"orgId":organization})
}

async fn run(request: Request) -> Settled {
    let ledger = FakeLedger::new("p1");
    let prepared = prepare(request).unwrap();
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    let departure = registered.depart().await.unwrap();
    prepared.run_lab(departure).await.settle().await.unwrap()
}

/// 登记、放行、跑完，连它自己做了什么一起交回。
async fn depart(prepared: Prepared) -> (Settled, Behaviour) {
    let ledger = FakeLedger::new("p1");
    let registered = register(&ledger, attempt("p1", 1)).await.unwrap();
    let departure = registered.depart().await.unwrap();
    let (arrived, behaviour) = prepared.run_lab_and_watch(departure).await;
    (arrived.settle().await.unwrap(), behaviour)
}

fn manuscript() -> Manuscript {
    Manuscript {
        model: MODEL.into(),
        text: MANUSCRIPT.into(),
        room: Room {
            window: 1_000_000,
            reserved_output: 1_000,
        },
        timeouts: Timeouts::default(),
    }
}

fn lines(events: &[Value]) -> String {
    events.iter().map(|event| format!("{event}\n")).collect()
}

/// 不启动程序，直接读一段输出。解析的用例多，这样快。
fn read(client: OfficialClient, output: &str, code: i32) -> (Outcome, Tokens) {
    let mut reader = client.reader(MODEL.into());
    let ended = output
        .lines()
        .try_for_each(|line| reader.line(&serde_json::from_str(line).unwrap()));
    let outcome = match ended {
        Ok(()) => check_exit(Some(code), reader.outcome()),
        Err(reason) => Outcome::unknown(reason),
    };
    (outcome, reader.tokens())
}

fn why(outcome: &Outcome) -> UnknownReason {
    match outcome {
        Outcome::Refused(Refusal::Unknown { reason }) => *reason,
        other => panic!("应当是结果不明，却是 {other:?}"),
    }
}

fn completed(client: OfficialClient, text: &str) -> Outcome {
    let model = (client != OfficialClient::Codex).then(|| MODEL.to_owned());
    Outcome::completed(text.into(), model)
}

/// 合成，字段出自 Claude Agent SDK 文档。
fn claude_init() -> Value {
    json!({"type":"system","subtype":"init","model":MODEL,"tools":[],"mcp_servers":[]})
}

fn claude_says(block: Value) -> Value {
    json!({"type":"assistant","parent_tool_use_id":null,
        "message":{"model":MODEL,"content":[block],"stop_reason":null}})
}

fn claude_result(text: &str, stop: &str) -> Value {
    json!({"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":text,
        "stop_reason":stop,"terminal_reason":"completed",
        "usage":{"input_tokens":2,"cache_creation_input_tokens":3,"cache_read_input_tokens":10,
            "output_tokens":7,"server_tool_use":{"web_search_requests":0}}})
}

fn claude_failure(status: Value, reason: &str) -> Value {
    json!({"type":"result","subtype":"success","is_error":true,"num_turns":1,
        "result":"API Error","stop_reason":null,"api_error_status":status,
        "terminal_reason":reason,"usage":{"input_tokens":0,"output_tokens":0}})
}

/// 合成，字段出自公开的 `sdk.d.ts`。
fn claude_limit(kind: &str, resets_at: Option<u64>) -> Value {
    json!({"type":"rate_limit_event",
        "rate_limit_info":{"status":"rejected","rateLimitType":kind,"resetsAt":resets_at}})
}

/// 合成，格式照 Codex 文档的示例。
fn codex_events(text: &str) -> Vec<Value> {
    vec![
        json!({"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}),
        json!({"type":"turn.started"}),
        json!({"type":"item.completed","item":{"id":"item_0","type":"reasoning","text":"想一想"}}),
        json!({"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":text}}),
        json!({"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,
            "output_tokens":122,"reasoning_output_tokens":0}}),
    ]
}

fn codex_failure(message: &str) -> Vec<Value> {
    vec![
        json!({"type":"turn.started"}),
        json!({"type":"error","message":message}),
        json!({"type":"turn.failed","error":{"message":message}}),
    ]
}

/// 合成，格式照 Antigravity 文档的示例。
fn agy_events(text: &str) -> Vec<Value> {
    vec![
        json!({"event":"init","init":{"cwd":"x","tools":["run_command"],"model":MODEL}}),
        json!({"event":"step_update","step_update":{"step_index":0,"state":"DONE","step_type":"user_input"}}),
        json!({"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":text}}),
        json!({"event":"step_update","step_update":{"step_index":4,"state":"DONE","step_type":"checkpoint"}}),
        json!({"event":"result","result":{"status":"SUCCESS","response":text,"num_turns":1,
            "usage":{"input_tokens":10418,"output_tokens":589,"thinking_tokens":551,"cache_read_tokens":8113}}}),
    ]
}

fn good(client: OfficialClient, text: &str) -> Vec<Value> {
    match client {
        OfficialClient::Claude => vec![
            claude_init(),
            json!({"type":"stream_event","event":{"type":"ping"}}),
            claude_says(json!({"type":"thinking","thinking":"想一想"})),
            claude_says(json!({"type":"text","text":text})),
            claude_result(text, "end_turn"),
        ],
        OfficialClient::Codex => codex_events(text),
        OfficialClient::Agy => agy_events(text),
    }
}

/// 同上，而且说工具一样也没开。
fn toolless(client: OfficialClient, text: &str) -> Vec<Value> {
    let mut events = good(client, text);
    if client == OfficialClient::Agy {
        events[0]["init"]["tools"] = json!([]);
    }
    events
}

#[tokio::test]
async fn the_manuscript_goes_only_through_standard_input() {
    for client in ALL {
        let fake = Fake::new(client, &lines(&good(client, "第一条。")), 0);
        let dirty = [
            ("PATH", "p"),
            ("https_proxy", "http://127.0.0.1:9"),
            ("CODEX_HOME", "登录槽"),
            ("ANTHROPIC_API_KEY", SECRET),
            ("OpenAI_Api_Key", SECRET),
            ("anthropic_base_url", SECRET),
            ("SOMETHING_NEW_BASE_URL", SECRET),
            ("ANTHROPIC_AUTH_TOKEN", SECRET),
            ("AI7_LAST_TEXT", MANUSCRIPT),
        ];
        let request = Request {
            environment: dirty
                .map(|(name, value)| (name.into(), value.into()))
                .to_vec(),
            ..fake.request()
        };
        let settled = run(request).await;
        assert_eq!(settled.outcome, completed(client, "第一条。"));

        let environment = fake.seen("env");
        for text in [fake.seen("args"), environment.clone()] {
            // 失败时不要把环境打印出来。
            assert!(!text.contains(MANUSCRIPT) && !text.contains(SECRET));
        }
        let names: Vec<_> = environment
            .split('\0')
            .filter_map(|one| one.split_once('='))
            .map(|(name, _)| name.to_ascii_uppercase())
            .collect();
        assert!(
            !names
                .iter()
                .any(|name| name.ends_with("_API_KEY") || name.ends_with("_BASE_URL"))
        );
        // 测试程序自己一定有这个变量。它跟过去了，就是没有先清空。
        assert!(!names.iter().any(|name| name == "AI7_TASK_ID"));
        for kept in ["PATH", "HTTPS_PROXY", "CODEX_HOME"] {
            assert!(names.iter().any(|name| name == kept), "{kept}");
        }

        let input = fake.seen("stdin");
        if client == OfficialClient::Agy {
            let line: Value = serde_json::from_str(&input).unwrap();
            assert_eq!(line["message"]["content"], MANUSCRIPT);
        } else {
            assert_eq!(input, MANUSCRIPT);
        }
    }
}

#[tokio::test]
async fn arguments_are_fixed_and_the_directory_is_empty() {
    for client in ALL {
        let fake = Fake::new(client, "", 0);
        fake.run().await;
        let arguments = fake.seen("args");
        let arguments: Vec<_> = arguments.split('\0').collect();
        assert_eq!(arguments, client.arguments(MODEL));
        assert_eq!(arguments.iter().filter(|one| **one == MODEL).count(), 1);
        let has = |pair: [&str; 2]| arguments.windows(2).any(|two| two == pair);
        match client {
            OfficialClient::Claude => {
                assert!(has(["--tools", ""]));
                assert!(has(["--output-format", "stream-json"]));
                assert!(arguments.contains(&"--no-session-persistence"));
                assert!(!arguments.contains(&"--bare"));
                assert!(fake.seen("env").contains("CLAUDE_CODE_MAX_RETRIES=0"));
            }
            OfficialClient::Codex => {
                assert_eq!(&arguments[..3], ["exec", "--json", "--ephemeral"]);
                assert!(has(["--sandbox", "read-only"]));
            }
            OfficialClient::Agy => assert!(has(["--input-format", "stream-json"])),
        }
        let directory = fake.seen("directory");
        let (files, path) = directory.split_once('\0').unwrap();
        assert_eq!(files, "0");
        assert!(!Path::new(path).exists(), "用完要删掉");
    }
}

/// npm 装的客户端在 Windows 上是 `.cmd`，空参数和星号要原样传到。
#[cfg(windows)]
#[tokio::test]
async fn a_cmd_wrapper_passes_the_same_arguments() {
    let output = lines(&good(OfficialClient::Claude, "好"));
    let fake = Fake::new(OfficialClient::Claude, &output, 0);
    let wrapper = fake.home.join("claude.cmd");
    fs::write(&wrapper, "@\"%~dp0claude.exe\" %*\r\n").unwrap();
    let request = Request {
        program: wrapper,
        ..fake.request()
    };
    assert_eq!(
        run(request).await.outcome,
        completed(OfficialClient::Claude, "好")
    );
    let arguments = fake.seen("args");
    let arguments: Vec<_> = arguments.split('\0').collect();
    assert_eq!(arguments, OfficialClient::Claude.arguments(MODEL));
    assert_eq!(fake.seen("stdin"), MANUSCRIPT);
}

#[tokio::test]
async fn a_long_manuscript_does_not_jam_the_pipes() {
    // 先吐一大段再读输入，两边都比管道的缓冲大。
    let long = "长".repeat(300_000);
    let output = lines(&good(OfficialClient::Codex, &long));
    let fake = Fake::new(OfficialClient::Codex, &output, 0);
    fake.set("then", "先写后读");
    let request = Request {
        text: long.clone(),
        ..fake.request()
    };
    let settled = run(request).await;
    assert_eq!(settled.outcome, completed(OfficialClient::Codex, &long));
    assert_eq!(fake.seen("stdin").len(), long.len());
}

#[tokio::test]
async fn an_abnormal_exit_is_unknown() {
    for client in ALL {
        let whole = lines(&good(client, "好"));
        // 说自己写完了，退出码却不对。
        let failed = Fake::new(client, &whole, 1);
        assert_eq!(
            why(&failed.run().await.outcome),
            UnknownReason::AbnormalExit
        );
        // 说自己写完了，然后崩溃。
        let crashed = Fake::new(client, &whole, 0);
        crashed.set("then", "崩溃");
        assert_eq!(
            why(&crashed.run().await.outcome),
            UnknownReason::AbnormalExit
        );
        // 一声不吭就退出。
        let silent = Fake::new(client, "", 0);
        assert_eq!(why(&silent.run().await.outcome), UnknownReason::NoEnding);
        // 输出坏了。
        let broken = Fake::new(client, "{坏的\n", 0);
        assert_eq!(why(&broken.run().await.outcome), UnknownReason::Malformed);
    }
}

#[tokio::test]
async fn an_answer_to_half_a_manuscript_does_not_count() {
    let client = OfficialClient::Claude;
    let fake = Fake::new(client, &lines(&good(client, "好")), 0);
    fake.set("then", "不读输入");
    let request = Request {
        text: "长".repeat(1_000_000),
        ..fake.request()
    };
    assert_eq!(
        why(&run(request).await.outcome),
        UnknownReason::AbnormalExit
    );
}

#[tokio::test]
async fn a_stuck_client_is_stopped() {
    // 结果都给了，就是不退出。
    for (client, reason) in [
        (OfficialClient::Claude, UnknownReason::SilenceTimeout),
        (OfficialClient::Codex, UnknownReason::TotalTimeout),
    ] {
        let fake = Fake::new(client, &lines(&good(client, "好")), 0);
        fake.set("then", "卡住");
        let limit = Duration::from_millis(1500);
        let mut request = fake.request();
        match client {
            OfficialClient::Claude => request.timeouts.silence = limit,
            _ => request.timeouts.total = limit,
        }
        let settled = run(request).await;
        assert_eq!(why(&settled.outcome), reason);
        // 真的杀掉了，工作目录才删得干净。
        let left = fs::read_dir(fake.home.join("work")).unwrap().count();
        assert_eq!(left, 0);
    }
}

#[tokio::test]
async fn no_client_starts_before_the_step_is_saved() {
    for step in [Step::Register, Step::MaybeSent] {
        let fake = Fake::new(OfficialClient::Claude, "", 0);
        let ledger = FakeLedger::new("p1");
        ledger.break_at(Some(step));
        let result: Result<(), LedgerError> = async {
            let prepared = prepare(fake.request()).unwrap();
            let registered = register(&ledger, attempt("p1", 1)).await?;
            let departure = registered.depart().await.map_err(|(error, _)| error)?;
            prepared.run_lab(departure).await;
            Ok(())
        }
        .await;
        assert_eq!(result, Err(LedgerError::NotSaved));
        assert!(!fake.started());
    }
}

#[tokio::test]
async fn cancelling_midway_leaves_it_maybe_sent() {
    let fake = Fake::new(OfficialClient::Claude, "", 0);
    fake.set("then", "卡住");
    let ledger = FakeLedger::new("p1");
    let one = attempt("p1", 1);
    let key = one.key.clone();
    let prepared = prepare(fake.request()).unwrap();
    let registered = register(&ledger, one).await.unwrap();
    let departure = registered.depart().await.unwrap();
    let started = async {
        while !fake.home.join("seen/stdin").exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::select! {
        _ = prepared.run_lab(departure) => panic!("不该有结果"),
        () = started => {}
    }
    assert_eq!(ledger.stage(&key), Some(Stage::MaybeSent));
}

#[tokio::test]
async fn a_program_that_will_not_start_is_unknown() {
    let fake = Fake::new(OfficialClient::Claude, "", 0);
    let program = fake.home.join("other").join("claude");
    fs::create_dir(program.parent().unwrap()).unwrap();
    fs::write(&program, "不是程序").unwrap();
    let request = Request {
        program,
        ..fake.request()
    };
    assert_eq!(
        why(&run(request).await.outcome),
        UnknownReason::ClientNotStarted
    );
}

#[test]
fn only_listed_programs_and_plain_model_names_pass() {
    let fake = Fake::new(OfficialClient::Claude, "", 0);
    let refused = |change: fn(&mut Request)| {
        let mut request = fake.request();
        change(&mut request);
        prepare(request).unwrap_err()
    };
    assert_eq!(
        refused(|request| request.client = OfficialClient::Codex),
        NotRunnable::WrongProgram
    );
    assert_eq!(
        refused(|request| request.program = "claude".into()),
        NotRunnable::WrongProgram
    );
    assert_eq!(
        refused(|request| request.program.set_file_name("claude-2")),
        NotRunnable::WrongProgram
    );
    for model in ["", "--bare", "m 1", "m\"&calc", "%PATH%", "模型"] {
        let request = Request {
            model: model.into(),
            ..fake.request()
        };
        assert_eq!(prepare(request).unwrap_err(), NotRunnable::BadModelName);
    }
    assert_eq!(
        refused(|request| request.text = "x".repeat(INPUT_LIMIT + 1)),
        NotRunnable::TooLong
    );
    assert_eq!(
        refused(|request| request.work_root = "work".into()),
        NotRunnable::NoWorkDirectory
    );
    assert!(is_model_name("claude-opus-5-6[1m]"));
}

#[test]
fn debug_output_hides_manuscript_and_paths() {
    let fake = Fake::new(OfficialClient::Agy, "", 0);
    let request = Request {
        environment: vec![("PATH".into(), "某人的目录".into())],
        ..fake.request()
    };
    let shown = format!("{:?}", prepare(request).unwrap());
    for hidden in [MANUSCRIPT, "某人", "work", "call-", "program"] {
        assert!(!shown.contains(hidden), "{shown}");
    }
}

#[test]
fn usage_fields_are_read_per_client() {
    let tokens = |client| read(client, &lines(&good(client, "第一条。")), 0).1;
    let claude = tokens(OfficialClient::Claude);
    assert_eq!(claude.input_total, Some(15));
    assert_eq!(claude.fresh, Some(5));
    assert_eq!(claude.cache_read, Some(10));
    assert_eq!(claude.output, Some(7));
    assert_eq!(claude.searches, Some(0));
    assert_eq!(claude.thinking_chars, Some(3));
    let codex = tokens(OfficialClient::Codex);
    assert_eq!(codex.fresh, Some(24763 - 24448));
    assert_eq!(codex.output, Some(122));
    assert_eq!(codex.thinking_chars, Some(3));
    let agy = tokens(OfficialClient::Agy);
    assert_eq!(agy.fresh, Some(10418 - 8113));
    assert_eq!(agy.output, Some(589));
    assert_eq!(agy.thinking_chars, None);
    for tokens in [claude, codex, agy] {
        assert_eq!(tokens.received_chars, Some(4));
        assert_eq!(tokens.internal_requests, None);
    }
}

#[test]
fn claude_refusals_follow_its_fields() {
    let reset = unix_now() + 3600;
    let at_reset = Refusal::WindowExhausted {
        resets_at: Some(reset),
    };
    let no_reset = Refusal::WindowExhausted { resets_at: None };
    let over = json!(429);
    // 全部合成。
    let cases = [
        (
            vec![
                claude_limit("five_hour", Some(reset)),
                claude_failure(over.clone(), "api_error"),
            ],
            at_reset.clone(),
        ),
        (
            vec![
                claude_limit("seven_day_opus", Some(reset)),
                claude_failure(over.clone(), "api_error"),
            ],
            at_reset,
        ),
        (
            vec![
                claude_limit("five_hour", None),
                claude_failure(over.clone(), "api_error"),
            ],
            no_reset,
        ),
        (
            vec![
                claude_limit("overage", Some(reset)),
                claude_failure(over.clone(), "api_error"),
            ],
            Refusal::BalanceExhausted,
        ),
        (
            vec![claude_failure(json!(402), "api_error")],
            Refusal::BalanceExhausted,
        ),
        (
            vec![claude_failure(json!(400), "prompt_too_long")],
            Refusal::ContextTooLong,
        ),
        (
            vec![claude_failure(Value::Null, "prompt_too_long")],
            Refusal::ContextTooLong,
        ),
        // 只说 429，没说是哪种限额。
        (
            vec![claude_failure(over.clone(), "api_error")],
            unknown(UnknownReason::ClientSaysLimit),
        ),
        (
            vec![
                claude_limit("将来新加的", Some(reset)),
                claude_failure(over.clone(), "api_error"),
            ],
            unknown(UnknownReason::ClientSaysLimit),
        ),
        // 有限额消息，但这次失败不是因为它。
        (
            vec![
                claude_limit("five_hour", Some(reset)),
                claude_failure(json!(500), "api_error"),
            ],
            unknown(UnknownReason::OtherRefusal { status: Some(500) }),
        ),
        (
            vec![claude_failure(json!(529), "api_error")],
            unknown(UnknownReason::OtherRefusal { status: Some(529) }),
        ),
        (
            vec![claude_failure(Value::Null, "api_error")],
            unknown(UnknownReason::OtherRefusal { status: None }),
        ),
        // 客户端自己重试过，前一次说不清。
        (
            vec![
                json!({"type":"system","subtype":"api_retry","attempt":1,"error_status":null,"error":"unknown"}),
                claude_limit("five_hour", Some(reset)),
                claude_failure(over.clone(), "api_error"),
            ],
            unknown(UnknownReason::ClientRetried),
        ),
        // 已经写出一部分才被拒。
        (
            vec![
                claude_says(json!({"type":"text","text":"半条"})),
                claude_limit("five_hour", Some(reset)),
                claude_failure(over, "api_error"),
            ],
            unknown(UnknownReason::FailedMidway),
        ),
    ];
    for (events, expected) in cases {
        let output = lines(&events);
        // 失败时退出码是 1。
        let (outcome, tokens) = read(OfficialClient::Claude, &output, 1);
        assert_eq!(outcome, Outcome::Refused(expected), "{output}");
        assert_eq!(tokens.output, None);
    }
}

#[test]
fn claude_truncation_needs_its_word() {
    let half = claude_says(json!({"type":"text","text":"第一条。"}));
    let partial = Outcome::truncated("第一条。".into(), Some(MODEL.into()));
    let output = lines(&[half.clone(), claude_result("第一条。", "max_tokens")]);
    assert_eq!(read(OfficialClient::Claude, &output, 0).0, partial);
    let mut failure = claude_failure(Value::Null, "completed");
    failure["stop_reason"] = json!("max_tokens");
    let output = lines(&[half, failure]);
    assert_eq!(read(OfficialClient::Claude, &output, 1).0, partial);
}

#[test]
fn doubtful_claude_output_is_unknown() {
    use UnknownReason as Why;
    let text = |text: &str| claude_says(json!({"type":"text","text":text}));
    let done = claude_result("好", "end_turn");
    let with = |mut line: Value, field: &str, value: Value| {
        line[field] = value;
        line
    };
    let cases = [
        (vec![text("好")], Why::NoEnding),
        (vec![text("好"), done.clone(), done.clone()], Why::Malformed),
        (vec![done.clone(), text("好")], Why::Malformed),
        // 总结里的话，前面没见过。
        (vec![text("坏"), done.clone()], Why::Malformed),
        (vec![done.clone()], Why::WrongModel),
        (
            vec![text("好"), with(done.clone(), "stop_reason", Value::Null)],
            Why::NoEnding,
        ),
        (
            vec![text("好"), with(done.clone(), "is_error", Value::Null)],
            Why::Malformed,
        ),
        (
            vec![text("好"), claude_result("好", "refusal")],
            Why::StoppedOtherwise,
        ),
        (
            vec![with(
                text("好"),
                "message",
                json!({"model":"m-2","content":[]}),
            )],
            Why::WrongModel,
        ),
        (
            vec![with(text("好"), "supersedes", json!(["x"])), done.clone()],
            Why::ClientRetried,
        ),
        (
            vec![with(text("好"), "parent_tool_use_id", json!("x"))],
            Why::ToolUsed,
        ),
        (
            vec![claude_says(json!({"type":"tool_use","name":"Read"}))],
            Why::ToolUsed,
        ),
        (
            vec![
                json!({"type":"system","subtype":"compact_boundary"}),
                text("好"),
                done,
            ],
            Why::Compacted,
        ),
    ];
    for (events, reason) in cases {
        let output = lines(&events);
        let (outcome, _) = read(OfficialClient::Claude, &output, 0);
        assert_eq!(why(&outcome), reason, "{output}");
    }
}

#[test]
fn codex_failures_are_always_unknown() {
    use UnknownReason as Why;
    // 报错的话出自公开源码 `codex-rs/protocol/src/error.rs`。
    let cases = [
        (
            "You’ve hit your usage limit. Try again at 3:05 PM.",
            Why::ClientSaysLimit,
        ),
        (
            "Quota exceeded. Check your plan and billing details.",
            Why::ClientSaysLimit,
        ),
        (
            "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.",
            Why::ClientSaysTooLong,
        ),
        (
            "stream disconnected before completion: x",
            Why::OtherRefusal { status: None },
        ),
        (
            "Incomplete response returned, reason: max_output_tokens",
            Why::OtherRefusal { status: None },
        ),
    ];
    for (message, reason) in cases {
        let output = lines(&codex_failure(message));
        let (outcome, _) = read(OfficialClient::Codex, &output, 1);
        assert_eq!(why(&outcome), reason, "{message}");
    }

    let whole = codex_events("好");
    let item = |kind: &str| json!({"type":"item.completed","item":{"type":kind,"text":"x"}});
    let doubtful = [
        (whole[..4].to_vec(), Why::NoEnding),
        ([&whole[..], &whole[4..]].concat(), Why::Malformed),
        ([&whole[..], &whole[3..4]].concat(), Why::Malformed),
        // 说了两段，没标明哪段是正文。
        ([&whole[..4], &whole[3..]].concat(), Why::Malformed),
        ([&whole[..3], &whole[4..]].concat(), Why::Malformed),
        (
            [&[item("command_execution")], &whole[..]].concat(),
            Why::ToolUsed,
        ),
        ([&[item("web_search")], &whole[..]].concat(), Why::ToolUsed),
        ([&[item("将来新加的")], &whole[..]].concat(), Why::ToolUsed),
    ];
    for (events, reason) in doubtful {
        let output = lines(&events);
        let (outcome, _) = read(OfficialClient::Codex, &output, 0);
        assert_eq!(why(&outcome), reason, "{output}");
    }
}

#[test]
fn codex_answers_come_from_the_final_message() {
    let mut events = codex_events("好");
    events[3]["item"]["phase"] = json!("final_answer");
    let aside = json!({"type":"item.completed",
        "item":{"type":"agent_message","text":"我先看看","phase":"commentary"}});
    events.insert(3, aside);
    // 中途重连过，但最后写完了。
    events.insert(2, json!({"type":"error","message":"Reconnecting... 2/5"}));
    let (outcome, _) = read(OfficialClient::Codex, &lines(&events), 0);
    assert_eq!(outcome, completed(OfficialClient::Codex, "好"));
}

#[test]
fn doubtful_agy_output_is_unknown() {
    use UnknownReason as Why;
    // 文档：流式会话里用了不支持的命令。
    let refused = r#"{ "event": "result", "result": { "conversation_id": "4fae3a70-409d-42a4-86ea-9de206a49ff4", "status": "ERROR", "response": "", "error": "/model is answered by the CLI itself and is unavailable with --input-format stream-json; run it as its own --print /model invocation", "duration_seconds": 0, "num_turns": 0, "usage": { "input_tokens": 0, "output_tokens": 0, "thinking_tokens": 0, "cache_read_tokens": 0, "total_tokens": 0 } } }"#;
    let (outcome, tokens) = read(OfficialClient::Agy, refused, 2);
    assert_eq!(why(&outcome), Why::OtherRefusal { status: None });
    assert_eq!(tokens.output, None);
    // 文档：动用了工具。
    let tool = r#"{"event":"step_update","step_update":{"conversation_id":"edb1c8c1-50ba-4f3f-87eb-412d0e9d47c3","step_index":4,"state":"DONE","step_type":"tool","tool_name":"run_command","duration_seconds":0.07,"tool_info":{"name":"run_command","parameters":{"CommandLine":"echo hello_headless_demo"},"output":"hello_headless_demo\r\n"}}}"#;
    let (outcome, _) = read(OfficialClient::Agy, tool, 0);
    assert_eq!(why(&outcome), Why::ToolUsed);

    let whole = agy_events("好");
    let with = |field: &str, value: Value| {
        let mut events = agy_events("好");
        events[4]["result"][field] = value;
        events
    };
    let cases = [
        (whole[..4].to_vec(), Why::NoEnding),
        (whole[1..].to_vec(), Why::WrongModel),
        ([&whole[..], &whole[4..]].concat(), Why::Malformed),
        (with("num_turns", json!(2)), Why::Malformed),
        (with("response", Value::Null), Why::Malformed),
        (
            with("status", json!("INTERRUPTED")),
            Why::OtherRefusal { status: None },
        ),
        (
            with("error", json!("x")),
            Why::OtherRefusal { status: None },
        ),
    ];
    for (events, reason) in cases {
        let output = lines(&events);
        let (outcome, _) = read(OfficialClient::Agy, &output, 0);
        assert_eq!(why(&outcome), reason, "{output}");
    }
}

#[test]
fn unknown_reasons_never_quote_the_client() {
    let message = format!("You’ve hit your usage limit. {MANUSCRIPT}");
    let output = lines(&codex_failure(&message));
    let (outcome, tokens) = read(OfficialClient::Codex, &output, 1);
    let shown = format!("{outcome:?} {tokens:?}") + &serde_json::to_string(&outcome).unwrap();
    assert!(!shown.contains(MANUSCRIPT));
    let hidden = format!("{:?}", Text(MANUSCRIPT.into()));
    assert!(!hidden.contains(MANUSCRIPT));
}
