//! 它自己做了什么：动用工具、压缩前文、重试、换模型。

use std::collections::BTreeMap;

use super::*;
use Compaction as Squeezed;

/// 照输出一行一行读完，不启动程序。
fn did(client: OfficialClient, events: &[Value]) -> (Outcome, Tokens, Behaviour) {
    let mut reader = client.reader(MODEL.into());
    let heard = hear(reader.as_mut(), events.iter().map(Value::to_string));
    let outcome = match heard {
        Ok(()) => reader.outcome(),
        Err(reason) => Outcome::unknown(reason),
    };
    (outcome, reader.tokens(), reader.behaviour())
}

fn item(kind: &str, id: &str) -> Value {
    json!({"type":"item.started","item":{"type":kind,"id":id}})
}

fn step(name: &str, index: u64) -> Value {
    json!({"event":"step_update","step_update":{"step_index":index,"step_type":"tool","tool_name":name}})
}

/// 哪一类、几次，说得出来；结果一律作废。
#[test]
fn tool_events_void_the_answer_and_are_counted() {
    use OfficialClient::{Agy, Claude, Codex};
    use ToolKind::{ChangeFile, Command, External, Other, ReadFile, Web};
    let call = |id: &str, name: &str| {
        claude_says(json!({"type":"tool_use","id":id,"name":name,"input":{"x":MANUSCRIPT}}))
    };
    let mut denied = claude_result("好", "end_turn");
    denied["permission_denials"] = json!([
        {"tool_name":"Bash","tool_use_id":"t1","tool_input":{"command":MANUSCRIPT}},
        {"tool_name":"WebFetch","tool_use_id":"t2","tool_input":{}},
    ]);
    let cases = [
        // 同一次在好几处都说了，只算一次。
        (
            Claude,
            vec![
                claude_init(),
                json!({"type":"stream_event","event":{"type":"content_block_start",
                    "content_block":{"type":"tool_use","id":"t1","name":"Read"}}}),
                call("t1", "Read"),
                json!({"type":"tool_progress","tool_use_id":"t1","tool_name":"Read"}),
                call("t2", "Grep"),
                call("t3", "Bash"),
                call("t4", "mcp__x__y"),
                call("t5", "Edit"),
                call("t6", "TodoWrite"),
            ],
            vec![
                (ReadFile, 2),
                (ChangeFile, 1),
                (Command, 1),
                (External, 1),
                (Other, 1),
            ],
        ),
        // 想用，被拦下的，也算。
        (
            Claude,
            vec![
                claude_init(),
                claude_says(json!({"type":"text","text":"好"})),
                json!({"type":"system","subtype":"permission_denied","tool_name":"Bash","tool_use_id":"t1"}),
                denied,
            ],
            vec![(Command, 1), (Web, 1)],
        ),
        (
            Claude,
            vec![claude_says(
                json!({"type":"server_tool_use","id":"s","name":"web_search"}),
            )],
            vec![(Web, 1)],
        ),
        (
            Codex,
            vec![
                item("command_execution", "i1"),
                json!({"type":"item.updated","item":{"type":"command_execution","id":"i1"}}),
                json!({"type":"item.completed","item":{"type":"command_execution","id":"i1",
                    "command":MANUSCRIPT}}),
                item("web_search", "i2"),
                item("file_change", "i3"),
                item("mcp_tool_call", "i4"),
                item("将来新加的", "i5"),
            ],
            vec![
                (ChangeFile, 1),
                (Command, 1),
                (Web, 1),
                (External, 1),
                (Other, 1),
            ],
        ),
        (
            Agy,
            vec![
                agy_events("好")[0].clone(),
                step("read_file", 1),
                step("read_file", 1),
                step("read_file", 2),
                step("run_command", 3),
                step("search_web", 4),
                step("没见过的", 5),
            ],
            vec![(ReadFile, 2), (Command, 1), (Web, 1), (Other, 1)],
        ),
    ];
    for (client, events, expected) in cases {
        let (outcome, _, behaviour) = did(client, &events);
        assert_eq!(why(&outcome), UnknownReason::ToolUsed, "{events:?}");
        assert_eq!(
            behaviour.tools_used,
            BTreeMap::from_iter(expected),
            "{events:?}"
        );
        assert!(behaviour.used_any_tool());
        let shown = format!("{behaviour:?}") + &serde_json::to_string(&behaviour).unwrap();
        assert!(!shown.contains(MANUSCRIPT));
    }
}

/// 一看见就停掉它，不等它用完；停的时候已经说出来的也数上。
#[tokio::test]
async fn a_client_that_uses_a_tool_is_stopped() {
    let client = OfficialClient::Codex;
    let output = lines(&[item("command_execution", "i1"), item("web_search", "i2")]);
    let fake = Fake::new(client, &output, 0);
    fake.set("then", "卡住");
    let running = depart(prepare(fake.request()).unwrap());
    // 它要睡一分钟，等不到那时候。
    let (settled, behaviour) = timeout(Duration::from_secs(30), running).await.unwrap();
    assert_eq!(why(&settled.outcome), UnknownReason::ToolUsed);
    let used = BTreeMap::from([(ToolKind::Command, 1), (ToolKind::Web, 1)]);
    assert_eq!(behaviour.tools_used, used);
    assert_eq!(
        serde_json::to_value(&behaviour).unwrap(),
        json!({"tools_left_on":null,"tools_used":{"command":1,"web":1},"compaction":"cannot_tell"})
    );
}

/// 正常的一次，什么也没记。它说还开着几样，照实带出来。
#[test]
fn a_clean_run_reports_no_tools() {
    for (client, left_on, compaction) in [
        (OfficialClient::Claude, Some(0), Squeezed::NotReported),
        (OfficialClient::Codex, None, Squeezed::CannotTell),
        (OfficialClient::Agy, Some(1), Squeezed::CannotTell),
    ] {
        let (outcome, tokens, behaviour) = did(client, &good(client, "好"));
        assert_eq!(outcome, completed(client, "好"));
        assert!(!behaviour.used_any_tool());
        assert_eq!(behaviour.tools_left_on, left_on);
        assert_eq!(behaviour.compaction, compaction);
        // 它没说自己重试过，不等于没有：不知道就是不知道，不填 0，也不填 1。
        assert_eq!(tokens.internal_requests, None);
    }
}

/// 验过没有工具的，这一次开头却说还有。带着书稿就马上停，不等它去用。
#[tokio::test]
async fn a_manuscript_run_with_a_tool_left_on_is_stopped() {
    let client = OfficialClient::Claude;
    let mut events = good(client, "好");
    events[0]["tools"] = json!(["Read"]);
    let fake = Fake::new(client, &lines(&events), 0)
        .versioned("2.1.300")
        .signed_in();
    let installed = fake.found().await;
    let seat = Seat::take(installed.clone(), &Login::Existing, fake.around());
    let signed_in = seat.await.unwrap().check_login(None).await.unwrap();
    let prepared = signed_in
        .prepare_manuscript_by(&proof::register_of(&installed), manuscript())
        .await
        .unwrap();
    let (settled, behaviour) = depart(prepared).await;
    assert_eq!(why(&settled.outcome), UnknownReason::ToolUsed);
    assert_eq!(behaviour.tools_left_on, Some(1));
    assert!(!behaviour.used_any_tool());
    // 不带书稿的，由自检去说，不在这里作废。
    let (settled, behaviour) = depart(prepare(fake.request()).unwrap()).await;
    assert_eq!(settled.outcome, completed(client, "好"));
    assert_eq!(behaviour.tools_left_on, Some(1));
}

/// 压缩过前文的，写得再完整也不算读完。
#[test]
fn a_compacted_run_is_not_a_reading() {
    for line in [
        json!({"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"auto"}}),
        json!({"type":"system","subtype":"status","status":"compacting"}),
    ] {
        let mut events = good(OfficialClient::Claude, "好");
        events.insert(1, line);
        let (outcome, _, behaviour) = did(OfficialClient::Claude, &events);
        assert_eq!(why(&outcome), UnknownReason::Compacted);
        assert_eq!(behaviour.compaction, Squeezed::Happened);
    }
    let mut events = good(OfficialClient::Claude, "好");
    events.insert(
        1,
        json!({"type":"system","subtype":"status","status":"requesting"}),
    );
    let (outcome, ..) = did(OfficialClient::Claude, &events);
    assert_eq!(outcome, completed(OfficialClient::Claude, "好"));
}

#[test]
fn retries_inside_the_client_are_counted_and_limited() {
    // 说好不许它重试的，第一次就停。
    let retry = |attempt: Value| json!({"type":"system","subtype":"api_retry","attempt":attempt});
    let (outcome, tokens, _) = did(OfficialClient::Claude, &[claude_init(), retry(json!(1))]);
    assert_eq!(why(&outcome), UnknownReason::ClientRetried);
    assert_eq!(tokens.internal_requests, Some(2));
    // 中间漏听了几次，听它数的；没数的自己数。
    let events = [retry(json!(3)), retry(Value::Null)];
    let (_, tokens, _) = did(OfficialClient::Claude, &events);
    assert_eq!(tokens.internal_requests, Some(5));
    // 换过一版应答，但没说重试了几次：写不出数。
    let mut again = claude_says(json!({"type":"text","text":"好"}));
    again["supersedes"] = json!(["x"]);
    let events = [claude_init(), again, claude_result("好", "end_turn")];
    let (outcome, tokens, _) = did(OfficialClient::Claude, &events);
    assert_eq!(why(&outcome), UnknownReason::ClientRetried);
    assert_eq!(tokens.internal_requests, None);

    let codex = |reconnects: &[&str]| {
        let mut events = codex_events("好");
        for message in reconnects {
            events.insert(2, json!({"type":"error","message":message}));
        }
        did(OfficialClient::Codex, &events)
    };
    let done = completed(OfficialClient::Codex, "好");
    // 说到第二次，连头一次请求一共发了三次。
    let (outcome, tokens, _) = codex(&["Reconnecting... 2/5"]);
    assert_eq!((outcome, tokens.internal_requests), (done.clone(), Some(3)));
    let (outcome, tokens, _) = codex(&["Reconnecting... 5/5", "Reconnecting... 2/5"]);
    assert_eq!((outcome, tokens.internal_requests), (done.clone(), Some(6)));
    let (outcome, tokens, _) = codex(&["不相干的警告"]);
    assert_eq!((outcome, tokens.internal_requests), (done, None));
    // 比它自己说好的还多，不再等。
    for endless in [
        vec!["Reconnecting... 6/100"],
        vec!["Reconnecting... "; 6],
        vec!["Reconnecting... 1/5"; 6],
    ] {
        let (outcome, tokens, _) = codex(&endless);
        assert_eq!(why(&outcome), UnknownReason::ClientRetried);
        assert_eq!(tokens.internal_requests, Some(7));
    }
}

/// 自己换了模型的，一律作废。
#[test]
fn another_model_voids_the_answer() {
    let wrong = |client, events: &[Value]| {
        let (outcome, ..) = did(client, events);
        assert_eq!(why(&outcome), UnknownReason::WrongModel, "{events:?}");
    };
    let mut events = good(OfficialClient::Claude, "好");
    events.insert(
        1,
        json!({"type":"system","subtype":"model_refusal_fallback","from":MODEL,"to":"m-2"}),
    );
    wrong(OfficialClient::Claude, &events);
    let mut events = good(OfficialClient::Claude, "好");
    events[3]["message"]["model"] = json!("m-2");
    wrong(OfficialClient::Claude, &events);
    let mut events = good(OfficialClient::Codex, "好");
    events.insert(
        2,
        json!({"type":"item.completed","item":{"id":"item_9","type":"error",
            "message":"model rerouted: m-1 -> m-2 (HighRiskCyberActivity)"}}),
    );
    wrong(OfficialClient::Codex, &events);
    let mut events = good(OfficialClient::Agy, "好");
    events[0]["init"]["model"] = json!("m-2");
    wrong(OfficialClient::Agy, &events);
}

/// 不设备用模型，也不让它自己换、自己重试、自己压缩。
#[test]
fn the_fixed_arguments_leave_no_way_out() {
    for client in ALL {
        let arguments = client.arguments(MODEL);
        assert!(!arguments.iter().any(|one| one.starts_with("--fallback")));
        // 会放开权限的，一个也没有。
        for bad in ["bypass", "danger", "yolo", "full-auto", "skip-permissions"] {
            assert!(!arguments.iter().any(|one| one.contains(bad)), "{bad}");
        }
    }
    let arguments = OfficialClient::Claude.arguments(MODEL);
    let settings = arguments
        .iter()
        .position(|one| one == "--settings")
        .unwrap();
    let settings: Value = serde_json::from_str(&arguments[settings + 1]).unwrap();
    assert_eq!(settings, json!({"fallbackModel":[]}));
    let fixed = OfficialClient::Claude.extra_environment();
    for wanted in [
        ("CLAUDE_CODE_MAX_RETRIES", "0"),
        ("CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK", "1"),
        ("CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK", "1"),
        ("CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK", "1"),
        ("DISABLE_AUTO_COMPACT", "1"),
    ] {
        assert!(fixed.contains(&wanted), "{wanted:?}");
    }
}
