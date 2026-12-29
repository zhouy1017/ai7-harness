//! 照服务商档案发、照档案认应答。期望值从档案原文里现算，不经过程序自己的读法。

use std::{fs, path::Path};

use super::*;

const PROGRAM: &str = concat!("ai7/", env!("CARGO_PKG_VERSION"));

/// 全部档案的原文。
fn raw_profiles() -> Vec<Value> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/providers");
    let mut profiles: Vec<Value> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|kind| kind == "json"))
        .map(|path| serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap())
        .collect();
    profiles.sort_by_key(|profile| profile["id"].to_string());
    assert_eq!(profiles.len(), 17);
    profiles
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

fn format_of(value: &Value) -> Format {
    serde_json::from_value(value.clone()).unwrap()
}

fn ask(provider: &str, format: Format, model: &str) -> ProviderRequest {
    ProviderRequest {
        provider: provider.into(),
        format,
        key: Secret(HEADER_KEY.into()),
        model: model.into(),
        effort: None,
        fixed: "找出错字。".into(),
        text: MANUSCRIPT.into(),
        max_output_tokens: 100,
        timeouts: Timeouts::default(),
        session_id: "session-1".into(),
    }
}

/// 把要去的主机换成本机假服务，路径、请求头和正文一个字不动。
fn to_local(url: &mut Url, server: &Server) {
    let local = Url::parse(&server.address).unwrap();
    url.set_scheme("http").unwrap();
    url.set_host(local.host_str()).unwrap();
    url.set_port(local.port()).unwrap();
}

fn aim(mut prepared: Prepared, server: &Server) -> Prepared {
    to_local(prepared.request.url_mut(), server);
    prepared.client = client(true).unwrap();
    prepared
}

/// 照档案准备，真的发一次，收下 `reply`。
async fn receive_from(ask: ProviderRequest, reply: String) -> (Settled, Noted) {
    let server = Server::start(reply, Then::Close).await;
    let got = deliver(aim(prepare_for(ask).unwrap(), &server)).await;
    assert_eq!(server.requests().len(), 1);
    got
}

/// 每家每种格式。智谱国际站的 Anthropic 格式没写清密钥怎么带，发不出去。
fn sendable() -> Vec<(Value, Value)> {
    let mut all = Vec::new();
    for profile in raw_profiles() {
        for endpoint in list(&profile["endpoints"]) {
            if endpoint["auth"].is_object() {
                all.push((profile.clone(), endpoint.clone()));
            }
        }
    }
    assert_eq!(all.len(), 43);
    all
}

/// 没发出去之前就看得到的请求头，照放进去的先后。
fn sent_head(prepared: &Prepared) -> Vec<(&str, &str)> {
    let headers = prepared.request.headers().iter();
    headers
        .map(|(name, value)| (name.as_str(), value.to_str().unwrap()))
        .collect()
}

/// 改成照档案发以前，`T-304` 试过的三家发的就是这些字节。
///
/// 只有一处不同，是档案写明的：OpenAI 登记过的模型，固定说明上多一个缓存标记。
#[test]
fn the_three_tried_providers_send_the_same_bytes_as_before() {
    const PLAIN: &str = r#""content":"找出错字。""#;
    const MARKED: &str = r#""content":[{"prompt_cache_breakpoint":{"mode":"explicit"},"text":"找出错字。","type":"text"}]"#;
    let common = [
        ("user-agent", PROGRAM),
        ("content-type", "application/json"),
        ("accept", "text/event-stream"),
    ];
    let bearer = ("authorization", "Bearer sk-fake-for-test");
    let cases = [
        (
            Format::AnthropicMessages,
            "https://api.anthropic.com/v1/messages",
            "claude-opus-5-6",
            &[
                ("anthropic-version", "2023-06-01"),
                ("x-api-key", HEADER_KEY),
            ][..],
            r#"{"max_tokens":100,"messages":[{"content":"他把那封信压在镇纸底下，谁也没告诉。","role":"user"}],"model":"claude-opus-5-6","stream":true,"system":[{"cache_control":{"type":"ephemeral"},"text":"找出错字。","type":"text"}]}"#,
        ),
        (
            Format::ChatCompletions,
            "https://api.deepseek.com/chat/completions",
            "deepseek-flash",
            &[bearer][..],
            r#"{"max_tokens":100,"messages":[{"content":"找出错字。","role":"system"},{"content":"他把那封信压在镇纸底下，谁也没告诉。","role":"user"}],"model":"deepseek-flash","stream":true,"stream_options":{"include_usage":true}}"#,
        ),
        (
            Format::ChatCompletions,
            "https://api.openai.com/v1/chat/completions",
            "gpt-6.1-terra",
            &[bearer][..],
            &r#"{"max_completion_tokens":100,"messages":[{"content":"找出错字。","role":"system"},{"content":"他把那封信压在镇纸底下，谁也没告诉。","role":"user"}],"model":"gpt-6.1-terra","stream":true,"stream_options":{"include_usage":true}}"#
                .replace(PLAIN, MARKED),
        ),
        // 没登记的模型不知道认不认标记，和以前一字不差。
        (
            Format::ChatCompletions,
            "https://api.openai.com/v1/chat/completions",
            "gpt-old",
            &[bearer][..],
            r#"{"max_completion_tokens":100,"messages":[{"content":"找出错字。","role":"system"},{"content":"他把那封信压在镇纸底下，谁也没告诉。","role":"user"}],"model":"gpt-old","stream":true,"stream_options":{"include_usage":true}}"#,
        ),
    ];
    for (format, endpoint, model, own, body) in cases {
        let by_address = prepare_lab(Request {
            model: model.into(),
            ..request(format, endpoint)
        });
        let provider = endpoint.split('.').nth(1).unwrap();
        let by_profile = prepare_for(ask(provider, format, model));
        for prepared in [by_address.unwrap(), by_profile.unwrap()] {
            assert_eq!(prepared.request.url().as_str(), endpoint);
            assert_eq!(sent_head(&prepared), [&common, own].concat());
            assert_eq!(sent_body(&prepared), body);
        }
    }
}

/// 在 `a.b[].c` 处放一个值；那里已经有了就不动。
fn put(body: &mut Value, path: &str, value: Value) {
    let mut at = body;
    for name in path.split('.') {
        at = match name.strip_suffix("[]") {
            Some(name) => {
                if at[name].is_null() {
                    at[name] = json!([{}]);
                }
                &mut at[name][0]
            }
            None => &mut at[name],
        };
        if at.is_null() {
            *at = json!({});
        }
    }
    if *at == json!({}) {
        *at = value;
    }
}

fn has_marker(body: &Value) -> Vec<&'static str> {
    let all = [
        "cache_control",
        "prompt_cache_breakpoint",
        "prompt_cache_key",
        "caching",
        "cachedContent",
    ];
    let written = body.to_string();
    let present = |name: &&str| written.contains(&format!("\"{name}\""));
    all.into_iter().filter(present).collect()
}

/// 17 家乘各自的格式和模型：到达假服务的地址、请求头和正文，逐项和档案原文对。
#[tokio::test]
async fn every_provider_is_sent_what_its_profile_says() {
    for (profile, endpoint) in sendable() {
        let (id, format) = (text(&profile["id"]), format_of(&endpoint["format"]));
        let offered = |model: &&Value| list(&model["formats"]).contains(&endpoint["format"]);
        let mut models: Vec<Value> = list(&profile["models"])
            .iter()
            .filter(offered)
            .cloned()
            .collect();
        models.push(json!({"id": "not-listed", "effort": "未知"}));
        for model in models {
            let name = text(&model["id"]);
            let at = format!("{id} {format:?} {name}");
            let own = |key: &str| {
                let mut own = list(&model[key]).iter();
                own.find(|one| one["format"] == endpoint["format"]).cloned()
            };

            let effort = own("effort").unwrap_or_default();
            let mut efforts = vec![None];
            efforts.extend(list(&effort["values"]).iter().map(|one| Some(text(one))));
            for wanted in efforts {
                let server = Server::start(String::new(), Then::Close).await;
                let prepared = prepare_for(ProviderRequest {
                    effort: wanted.map(Into::into),
                    ..ask(id, format, name)
                })
                .unwrap();
                let base = text(&endpoint["base_url"]);
                let full = match format {
                    Format::ChatCompletions => format!("{base}/chat/completions"),
                    Format::AnthropicMessages => format!("{base}/v1/messages"),
                    Format::Responses => format!("{base}/responses"),
                    Format::Gemini => {
                        format!("{base}/v1beta/models/{name}:streamGenerateContent?alt=sse")
                    }
                };
                assert_eq!(prepared.request.url().as_str(), full, "{at}");
                deliver(aim(prepared, &server)).await;
                let sent = server.requests().remove(0);

                let mut head = vec![
                    ("accept".to_owned(), "text/event-stream".to_owned()),
                    ("content-type".into(), "application/json".into()),
                    ("user-agent".into(), PROGRAM.into()),
                ];
                for fixed in list(&endpoint["headers"]) {
                    let value = match text(&fixed["value"]) {
                        "{session}" => "session-1",
                        "{program}" => continue,
                        value => value,
                    };
                    head.push((text(&fixed["name"]).into(), value.into()));
                }
                let auth = &endpoint["auth"];
                let key = format!("{}{HEADER_KEY}", text(&auth["prefix"]));
                head.push((text(&auth["header"]).into(), key));
                head.sort();
                assert_eq!(sent_headers(&sent), head, "{at}");

                let (_, body) = sent.split_once("\r\n\r\n").unwrap();
                assert!(!body.contains(HEADER_KEY), "{at}");
                let body: Value = serde_json::from_str(body).unwrap();
                let mut left = body.clone();
                let mut taken = |path: &str| {
                    let at = path.split('.').fold(&mut left, |at, name| &mut at[name]);
                    at.take()
                };
                // 输出上限、思考强度各在档案说的位置，别的写法一个都没有。
                let limit = text(&endpoint["output_limit_field"]);
                if limit != "未知" {
                    assert_eq!(taken(limit), 100, "{at}");
                }
                if let Some(wanted) = wanted {
                    assert_eq!(taken(text(&effort["field"])), wanted, "{at}");
                }
                let written = left.to_string();
                for name in [
                    "max_tokens",
                    "max_completion_tokens",
                    "max_output_tokens",
                    "maxOutputTokens",
                    "reasoning_effort",
                    "effort",
                    "thinkingLevel",
                ] {
                    assert!(!written.contains(&format!("\"{name}\":\"")), "{at} {name}");
                    assert!(!written.contains(&format!("\"{name}\":1")), "{at} {name}");
                }

                let cache = own("cache").unwrap_or(endpoint["cache"].clone());
                let marker = text(&cache["marker"]);
                let wants = match text(&cache["mode"]) {
                    "显式标记" => true,
                    "两者" => name != "not-listed",
                    _ => false,
                };
                // 火山的 `caching` 要服务商存稿件，不写。
                let expected: &[&str] = if wants && marker != "caching" {
                    &[marker]
                } else {
                    &[]
                };
                assert_eq!(has_marker(&body), expected, "{at}");
                if format == Format::Responses {
                    assert_eq!(body["store"], false, "{at}");
                }
            }
        }
    }
}

/// 标记挂在固定说明那一块，不碰每次不同的内容。
#[test]
fn a_cache_marker_goes_on_the_fixed_part_only() {
    let body = |provider: &str, format, model: &str| -> Value {
        let prepared = prepare_for(ask(provider, format, model)).unwrap();
        serde_json::from_str(sent_body(&prepared)).unwrap()
    };
    let block = |kind: &str, marker: &str, value: Value| {
        let mut block = json!({"type": kind, "text": "找出错字。"});
        block[marker] = value;
        json!([block])
    };
    let ephemeral = json!({"type": "ephemeral"});
    let explicit = json!({"mode": "explicit"});

    let sent = body("openai", Format::Responses, "gpt-6.1-terra");
    let expected = block("input_text", "prompt_cache_breakpoint", explicit.clone());
    assert_eq!(sent["input"][0]["content"], expected);
    assert_eq!(sent["input"][1]["content"], MANUSCRIPT);

    // 同一家同一种格式，两个模型用两种标记。
    let sent = body("alibaba-bailian", Format::ChatCompletions, "qwen4-max");
    let expected = block("text", "prompt_cache_breakpoint", explicit);
    assert_eq!(sent["messages"][0]["content"], expected);
    let sent = body("alibaba-bailian", Format::ChatCompletions, "qwen3.7-plus");
    let expected = block("text", "cache_control", ephemeral);
    assert_eq!(sent["messages"][0]["content"], expected);
    assert_eq!(sent["messages"][1]["content"], MANUSCRIPT);

    let sent = body("mistral", Format::ChatCompletions, "mistral-large-4");
    assert_eq!(sent["prompt_cache_key"], "session-1");
    assert_eq!(sent["messages"][0]["content"], "找出错字。");

    // 没有固定说明就没有可标的。
    let prepared = prepare_for(ProviderRequest {
        fixed: String::new(),
        ..ask("anthropic", Format::AnthropicMessages, "claude-opus-5-6")
    });
    let sent: Value = serde_json::from_str(sent_body(&prepared.unwrap())).unwrap();
    assert!(sent["system"].is_null());
    assert!(has_marker(&sent).is_empty());
}

fn refused(ask: ProviderRequest) -> NotSendable {
    prepare_for(ask).unwrap_err()
}

#[test]
fn what_the_profile_does_not_offer_is_stopped_before_sending() {
    let chat = Format::ChatCompletions;
    for (provider, format, model) in [
        ("no-such-provider", chat, "m"),
        ("DeepSeek", chat, "deepseek-flash"),
        ("deepseek", Format::Gemini, "deepseek-flash"),
        // 登记过，但不在这种格式上。
        ("opencode-go", Format::Gemini, "glm-5.4"),
    ] {
        let got = refused(ask(provider, format, model));
        assert_eq!(got, NotSendable::NotOffered, "{provider} {model}");
    }
    // 没写清密钥放哪，不拿着密钥去试。
    let got = refused(ask("zhipu-zai", Format::AnthropicMessages, "glm-5.4"));
    assert_eq!(got, NotSendable::AuthUnknown);

    let with = |provider: &str, format, model: &str, effort: &str| ProviderRequest {
        effort: Some(effort.into()),
        ..ask(provider, format, model)
    };
    let claude = Format::AnthropicMessages;
    let got = refused(with("anthropic", claude, "claude-opus-5-6", "ultra"));
    assert_eq!(got, NotSendable::BadEffort);
    // 档案写未知的、没登记的模型：不带，也不拦。
    for (provider, format, model) in [
        ("tencent-hunyuan", claude, "hy4"),
        ("baidu-qianfan", claude, "ernie-5.1"),
        ("mistral", chat, "mistral-5-flash"),
        ("deepseek", chat, "not-listed"),
    ] {
        let plain = prepare_for(ask(provider, format, model)).unwrap();
        let asked = prepare_for(with(provider, format, model, "high")).unwrap();
        assert_eq!(sent_body(&asked), sent_body(&plain), "{provider}");
    }
}

/// 会话编号只给说要的那一家。同一个域名下的另一家不带。
#[test]
fn only_a_provider_that_asks_gets_the_session() {
    for (profile, endpoint) in sendable() {
        let id = text(&profile["id"]);
        let format = format_of(&endpoint["format"]);
        let prepared = prepare_for(ask(id, format, "m-1")).unwrap();
        let sent = sent_head(&prepared)
            .iter()
            .any(|(_, value)| *value == "session-1");
        assert_eq!(sent, id == "opencode-go", "{id} {format:?}");
    }
    // 照完整地址发的一样：多给了也不带。
    let by_address = |endpoint: &str, session: Option<Session>| {
        prepare_lab(Request {
            session,
            ..request(Format::ChatCompletions, endpoint)
        })
    };
    let session = || Session::new("x-opencode-session", "session-1");
    let zen = "https://opencode.ai/inference/openai/v1/chat/completions";
    let go = "https://opencode.ai/inference/go/openai/v1/chat/completions";
    let head = |prepared: &Prepared| {
        prepared
            .request
            .headers()
            .contains_key("x-opencode-session")
    };
    assert!(!head(&by_address(zen, session()).unwrap()));
    assert!(head(&by_address(go, session()).unwrap()));
    // 要编号的没给，或者拿书名当编号。
    assert_eq!(by_address(go, None).unwrap_err(), NotSendable::BadSession);
    for id in ["", "书名", "a b", "a\r\nx: y"] {
        for provider in ["opencode-go", "deepseek"] {
            let got = refused(ProviderRequest {
                session_id: id.into(),
                ..ask(provider, Format::ChatCompletions, "m-1")
            });
            assert_eq!(got, NotSendable::BadSession, "{provider} {id}");
        }
    }
}

/// 版本头照各家官方页面带（2026-12-27 查）：腾讯写明必填，百度的示例带着。
/// 别家没写要带，DeepSeek 写明不看。
#[test]
fn the_version_header_goes_to_those_who_document_it() {
    let mut carrying = Vec::new();
    for (profile, endpoint) in sendable() {
        let id = text(&profile["id"]);
        let format = format_of(&endpoint["format"]);
        let by_profile = prepare_for(ask(id, format, "m-1")).unwrap();
        let by_address = prepare_lab(Request {
            session: Session::new("x-opencode-session", "session-1"),
            ..request(format, by_profile.request.url().as_str())
        });
        let version = |prepared: &Prepared| {
            let version = prepared.request.headers().get("anthropic-version");
            version.map(|version| version.to_str().unwrap().to_owned())
        };
        let version_sent = version(&by_profile);
        assert_eq!(version(&by_address.unwrap()), version_sent, "{id}");
        if let Some(sent) = version_sent {
            assert_eq!(sent, "2023-06-01", "{id}");
            assert_eq!(format, Format::AnthropicMessages, "{id}");
            carrying.push(id.to_owned());
        }
    }
    assert_eq!(carrying, ["anthropic", "baidu-qianfan", "tencent-hunyuan"]);
}

/// 域名像不等于是那一家：两站的家各有各的地址和凭据名，差一点的地址都按网关办。
#[test]
fn a_similar_address_is_not_taken_for_a_provider() {
    let mut credentials = Vec::new();
    for profile in profile::all() {
        assert!(
            !credentials.contains(&&profile.credential),
            "{}",
            profile.id
        );
        credentials.push(&profile.credential);
    }
    let host = |provider: &str| {
        let prepared = prepare_for(ask(provider, Format::ChatCompletions, "glm-5.4")).unwrap();
        prepared.request.url().host_str().unwrap().to_owned()
    };
    assert_eq!(host("zhipu-bigmodel"), "open.bigmodel.cn");
    assert_eq!(host("zhipu-zai"), "api.z.ai");

    // 照档案的话是 `max_completion_tokens`。
    let official = "https://api.openai.com/v1/chat/completions";
    let limit = |endpoint: &str| {
        // 精确匹配的反例包含确认阶段就会被挡下的查询串，直接测底层地址识别。
        let prepared = prepare_at(request(Format::ChatCompletions, official), endpoint).unwrap();
        sent_body(&prepared).contains("max_completion_tokens")
    };
    assert!(limit(official));
    for similar in [
        "https://api.openai.com/v2/chat/completions",
        "https://api.openai.com/v1/chat/completions/",
        "https://api.openai.com/v1/chat/completions?x=1",
        "https://api.openai.com:8443/v1/chat/completions",
        "https://eu.api.openai.com/v1/chat/completions",
        "https://api.openai.com.example.com/v1/chat/completions",
        "https://example.com/api.openai.com/v1/chat/completions",
    ] {
        assert!(!limit(similar), "{similar}");
    }
}

/// 照一条规则造应答，只带规则要看的内容，数字的错误码另造一份整数的；
/// 限流规则看的是别的字段时，再造一份两边都中的。
fn answers(rule: &Value, rate_limit: &Value) -> Vec<Value> {
    let Some(field) = rule["field"].as_str() else {
        return vec![json!({"error": {"message": "x"}})];
    };
    let with = |value: Value| {
        let mut body = json!({});
        put(&mut body, field, value);
        body
    };
    let said = match rule["equals"].as_str() {
        Some(said) => said.to_owned(),
        None => format!("{} 后面的话", text(&rule["starts_with"])),
    };
    let mut all = vec![with(json!(said))];
    if let Ok(number) = said.parse::<u64>() {
        all.push(with(json!(number)));
    }
    for other in list(rate_limit) {
        let said = other["equals"].as_str().or(other["starts_with"].as_str());
        if let (Some(place), Some(said)) = (other["field"].as_str(), said)
            && place != field
            && other["status"] == rule["status"]
        {
            let mut body = all[0].clone();
            put(&mut body, place, json!(said));
            all.push(body);
        }
    }
    all
}

/// 每家每类错误，用档案里的每条规则造应答，走真的发送路径；带不带 `Retry-After` 各一次。
#[tokio::test]
async fn every_refusal_a_profile_names_is_recognised() {
    let mut tried = 0;
    for (profile, endpoint) in sendable() {
        let (id, format) = (text(&profile["id"]), format_of(&endpoint["format"]));
        let errors = &endpoint["errors"];
        // 没写清额度或余额用完是什么样的，和短时限流分不开。
        let vague = errors["window"] == "未知" || errors["balance"] == "未知";
        for class in ["window", "balance", "context_too_long", "rate_limit"] {
            for rule in list(&errors[class]) {
                let status = u16::try_from(rule["status"].as_u64().unwrap()).unwrap();
                for body in answers(rule, &errors["rate_limit"]) {
                    for wait in [None, Some(5), Some(7200)] {
                        let header =
                            wait.map_or(String::new(), |wait| format!("retry-after: {wait}\r\n"));
                        let reply = error(status, &header, &body.to_string());
                        let before = unix_now();
                        let (settled, _) = receive_from(ask(id, format, "m-1"), reply).await;
                        let at = format!("{id} {format:?} {class} {status} {body} {wait:?}");
                        tried += 1;
                        let Outcome::Refused(got) = settled.outcome else {
                            panic!("{at}");
                        };
                        let resets_later = |got: &Refusal| {
                            matches!(got, Refusal::WindowExhausted { resets_at: Some(at) }
                                if *at >= before + 7200)
                        };
                        let right = match (class, wait) {
                            ("window", Some(7200)) => resets_later(&got),
                            // 只说过几秒再来的，不当真。
                            ("window", _) => got == window(None),
                            ("balance", _) => got == Refusal::BalanceExhausted,
                            ("context_too_long", _) => got == Refusal::ContextTooLong,
                            (_, Some(7200)) => resets_later(&got),
                            (_, None) if vague || rule["needs_wait"] == true => {
                                got == other(status)
                            }
                            _ => got == limited(wait),
                        };
                        assert!(right, "{at} 认成了 {got:?}");
                    }
                }
            }
        }
    }
    assert!(tried > 600, "{tried}");
}

/// 档案没写的都不猜，说了等多久也一样。
#[tokio::test]
async fn what_a_profile_does_not_name_is_unknown() {
    for (profile, endpoint) in sendable() {
        let (id, format) = (text(&profile["id"]), format_of(&endpoint["format"]));
        let odd = json!({"error": {"code": "将来新加的", "type": "x", "message": "x"}});
        let status_only = |status: u16| {
            ["window", "balance", "context_too_long", "rate_limit"]
                .iter()
                .flat_map(|class| list(&endpoint["errors"][class]))
                .any(|rule| rule["status"] == status && rule["field"].is_null())
        };
        let mut cases = vec![
            // 半路的代理也会回这两个状态码，应答不是服务商的写法。
            (429, "<html>Too Many Requests</html>".to_owned()),
            (402, String::new()),
        ];
        for status in [400, 401, 402, 403, 413, 429, 500, 503, 529] {
            if !status_only(status) {
                cases.push((status, odd.to_string()));
            }
        }
        for (status, body) in cases {
            let reply = error(status, "retry-after: 5\r\n", &body);
            let (settled, noted) = receive_from(ask(id, format, "m-1"), reply).await;
            let at = format!("{id} {format:?} {status} {body}");
            assert_eq!(settled.outcome, Outcome::Refused(other(status)), "{at}");
            assert_eq!(noted.error.unwrap().status, status, "{at}");
        }
    }
}

/// 有代表性的几份应答，照抄各家官方页面给的样子。
#[tokio::test]
async fn documented_refusals_are_told_apart() {
    let chat = Format::ChatCompletions;
    let claude = Format::AnthropicMessages;
    let mut cases = vec![
        // Mistral 的错误码在最外层；402 有的是额度，有的是余额。
        (
            "mistral",
            chat,
            402,
            json!({"object":"error","message":"x","type":"x","param":null,"code":"2303"}),
            window(None),
        ),
        (
            "mistral",
            chat,
            402,
            json!({"object":"error","message":"x","type":"x","param":null,"code":2308}),
            Refusal::BalanceExhausted,
        ),
        // 智谱的错误码是数字，两站一样。
        (
            "zhipu-zai",
            chat,
            429,
            json!({"error":{"code":1113,"message":"x"}}),
            Refusal::BalanceExhausted,
        ),
        // 火山的 Anthropic 格式也只给 `error.code`，没有 `error.type`。
        (
            "volcengine-ark",
            claude,
            403,
            json!({"error":{"code":"AccountOverdueError","message":"x"}}),
            Refusal::BalanceExhausted,
        ),
        // OpenAI 的 `insufficient_quota` 是大类，花费上限也归在里面，先看细的。
        (
            "openai",
            chat,
            429,
            json!({"error":{"code":"project_spend_limit_exceeded","type":"insufficient_quota","message":"x"}}),
            window(None),
        ),
        // 免费额度用完又不许按量付费，等多久都没用。
        (
            "alibaba-bailian",
            chat,
            429,
            json!({"error":{"code":"insufficient_quota","type":"insufficient_quota",
                "message":"Free allocated quota exceeded."}}),
            Refusal::BalanceExhausted,
        ),
        (
            "volcengine-ark",
            Format::Responses,
            429,
            json!({"error":{"code":"AccountQuotaExceeded","message":"x"}}),
            window(None),
        ),
        (
            "volcengine-ark",
            chat,
            429,
            json!({"error":{"code":"QuotaExceeded.AgentPlanQuotaExceeded","message":"x"}}),
            Refusal::BalanceExhausted,
        ),
    ];
    // OpenCode 归为额度的 429 有两种写法。这四个有名字，Gemini 格式的名字在 `ErrorInfo` 里，
    // 官方仓库只给了 `BudgetLimitError` 的原样，另三个照它写。
    for (name, message) in [
        ("GoUsageLimitError", "Go usage limit exceeded"),
        (
            "BudgetLimitError",
            "A budget policy for this model has been reached.",
        ),
        (
            "FreeUsageLimitError",
            "Rate limit exceeded. Please try again later.",
        ),
        (
            "FreeLimitGoActiveError",
            "Free usage limit reached. This workspace has OpenCode Go: \
             switch to an OpenCode Go model to keep going.",
        ),
    ] {
        let plain = json!({"type":"error","error":{"type":name,"message":message}});
        let google = json!({"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":message,
            "details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo",
                "reason":name,"domain":"opencode.ai"}]}});
        for provider in ["opencode-go", "opencode-zen"] {
            for format in [chat, claude, Format::Responses] {
                cases.push((provider, format, 429, plain.clone(), window(None)));
            }
            cases.push((provider, Format::Gemini, 429, google.clone(), window(None)));
        }
    }
    // 另两句没有名字，只有话，出自官方的预算页和仓库的 `provider-error.test.ts`。
    // 没说只用在哪种格式，四种都要认；放进 Google 信封的样子是照上面那份推的。
    for message in ["Policy budget exceeded", "Account budget exceeded"] {
        let message = format!("Upstream request failed: {message}");
        let plain = json!({"error":{"type":"server_error","message":message}});
        let google = json!({"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":message}});
        for provider in ["opencode-go", "opencode-zen"] {
            for format in [chat, claude, Format::Responses, Format::Gemini] {
                cases.push((provider, format, 429, plain.clone(), window(None)));
            }
            cases.push((provider, Format::Gemini, 429, google.clone(), window(None)));
        }
    }
    for (provider, format, status, body, expected) in cases {
        for header in ["", "retry-after: 120\r\n"] {
            let reply = error(status, header, &body.to_string());
            let (settled, _) = receive_from(ask(provider, format, "m-1"), reply).await;
            let expected = Outcome::Refused(expected.clone());
            assert_eq!(settled.outcome, expected, "{provider} {body} {header}");
        }
    }
}

/// 按天、按月的量用完，和短时限流报同一个码的：没说等多久就分不开，不能自动再发。
/// 都是 2026-12-27 查：
/// - Kimi 的 TPD：<https://platform.kimi.com/docs/api/errors>；
/// - Mistral 的 1300 按秒、按分钟、按月都用，免费模式额度为 0 也是它：
///   <https://docs.mistral.ai/resources/error-glossary>；
/// - OpenAI 的 RPD、TPD：<https://developers.openai.com/api/docs/guides/rate-limits>，
///   超限的码只列了 `rate_limit_exceeded` 一个；应答没给原样，这里的话是合成的。
#[tokio::test]
async fn a_long_limit_named_like_throttling_is_not_waited_out() {
    let chat = Format::ChatCompletions;
    let claude = Format::AnthropicMessages;
    let responses = Format::Responses;
    let kimi = json!({"error":{"type":"rate_limit_reached_error",
        "message":"Your request reached organization TPD rate limit"}});
    let mistral = json!({"object":"error","message":"Rate limit exceeded","type":"rate_limited",
        "param":null,"code":"1300","raw_status_code":429});
    let openai = json!({"error":{"code":"rate_limit_exceeded","type":"requests",
        "message":"Rate limit reached on requests per day (RPD)"}});
    let free = "x-ratelimit-limit-req-minute: 0\r\n";
    for (provider, format, also, body) in [
        ("moonshot-kimi", chat, "", &kimi),
        ("moonshot-kimi", claude, "", &kimi),
        ("moonshot-kimi", responses, "", &kimi),
        ("mistral", chat, "", &mistral),
        ("mistral", chat, free, &mistral),
        ("openai", chat, "", &openai),
        ("openai", responses, "", &openai),
    ] {
        for (wait, expected) in [
            ("", other(429)),
            // 说了等多久的照旧认，正常限流不受影响。
            ("retry-after: 5\r\n", limited(Some(5))),
        ] {
            let reply = error(429, &format!("{also}{wait}"), &body.to_string());
            let (settled, _) = receive_from(ask(provider, format, "m-1"), reply).await;
            let at = format!("{provider} {format:?} {also} {wait}");
            assert_eq!(settled.outcome, Outcome::Refused(expected), "{at}");
        }
    }
}

/// 官方归为短时限流的照旧自动等，没说等多久也一样。
#[tokio::test]
async fn plain_throttling_is_still_waited_out() {
    let opencode = json!({"error":{"type":"server_error",
        "message":"Upstream request failed: Rate limit exceeded."}});
    let busy = json!({"object":"error","message":"x","type":"x","param":null,"code":"3505"});
    let ramp = json!({"error":{"code":"slow_down","type":"rate_limit_error","message":"x"}});
    let mut cases = vec![
        ("mistral", Format::ChatCompletions, &busy),
        ("openai", Format::ChatCompletions, &ramp),
        ("openai", Format::Responses, &ramp),
    ];
    for provider in ["opencode-go", "opencode-zen"] {
        for format in [
            Format::ChatCompletions,
            Format::AnthropicMessages,
            Format::Responses,
            Format::Gemini,
        ] {
            cases.push((provider, format, &opencode));
        }
    }
    for (provider, format, body) in cases {
        let reply = error(429, "", &body.to_string());
        let (settled, _) = receive_from(ask(provider, format, "m-1"), reply).await;
        let expected = Outcome::Refused(limited(None));
        assert_eq!(settled.outcome, expected, "{provider} {format:?}");
    }
}

/// 最短的一份正常应答，用量放在各格式该放的地方。
fn answered(format: Format, usage: &Value) -> String {
    let events = match format {
        Format::ChatCompletions => {
            let choice = json!({"index":0,"delta":{"content":"好"},"finish_reason":"stop"});
            let chunk = json!({"model":MODEL,"choices":[choice],"usage":usage});
            return stream(&format!("data: {chunk}\n\ndata: [DONE]\n\n"));
        }
        Format::AnthropicMessages => vec![
            json!({"type":"message_start","message":{"model":MODEL,"usage":{}}}),
            json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":"好"}}),
            json!({"type":"content_block_stop","index":0}),
            json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":usage}),
            json!({"type":"message_stop"}),
        ],
        Format::Responses => vec![
            json!({"type":"response.output_text.delta","delta":"好"}),
            json!({"type":"response.completed","response":{"status":"completed","model":MODEL,"usage":usage}}),
        ],
        Format::Gemini => vec![json!({"modelVersion":MODEL,"usageMetadata":usage,
                "candidates":[{"content":{"parts":[{"text":"好"}]},"finishReason":"STOP"}]})],
    };
    let events: String = events
        .iter()
        .map(|event| format!("data: {event}\n\n"))
        .collect();
    stream(&events)
}

/// 给每个字段一个不同的数，照档案原文的加减算出该记多少。
#[tokio::test]
async fn usage_is_read_from_the_fields_the_profile_names() {
    for (profile, endpoint) in sendable() {
        let (id, format) = (text(&profile["id"]), format_of(&endpoint["format"]));
        let rules = &endpoint["usage"];
        let paths: Vec<&str> = ["fresh", "cache_read", "output", "thinking"]
            .iter()
            .flat_map(|item| list(&rules[item]))
            .map(|term| text(term).trim_start_matches('-'))
            .collect();
        let mut amounts: Vec<(&str, u64)> = Vec::new();
        for path in paths {
            if amounts.iter().all(|(known, _)| *known != path) {
                // 每一项都比后面所有项加起来大，减不出负数，也不会碰巧相等。
                let amount = 1_000_000 >> (2 * amounts.len());
                amounts.push((path, amount));
            }
        }
        // 档案没写的字段也在应答里，不许拿来用。
        let mut usage = json!({"total_tokens": 7});
        for (path, amount) in &amounts {
            put(&mut usage, path, json!(amount));
        }
        for path in [
            "prompt_tokens",
            "completion_tokens",
            "input_tokens",
            "output_tokens",
            "cache_read_input_tokens",
            "output_tokens_details.thinking_tokens",
            "output_tokens_details.reasoning_tokens",
            "completion_tokens_details.reasoning_tokens",
        ] {
            put(&mut usage, path, json!(9));
        }
        let expected = |item: &str| -> Option<u64> {
            let terms = rules[item].as_array()?;
            let amount = |path: &str| {
                let mut amounts = amounts.iter();
                amounts.find(|(known, _)| *known == path).unwrap().1
            };
            Some(
                terms
                    .iter()
                    .fold(0, |sum, term| match text(term).strip_prefix('-') {
                        Some(path) => sum - amount(path),
                        None => sum + amount(text(term)),
                    }),
            )
        };
        let (settled, noted) = receive_from(ask(id, format, MODEL), answered(format, &usage)).await;
        let at = format!("{id} {format:?} {usage}");
        assert_eq!(settled.outcome, Outcome::Completed(answer("好")), "{at}");
        let tokens = settled.usage.tokens;
        assert_eq!(tokens.fresh, expected("fresh"), "{at}");
        assert_eq!(tokens.cache_read, expected("cache_read"), "{at}");
        assert_eq!(tokens.output, expected("output"), "{at}");
        assert_eq!(noted.thinking_tokens, expected("thinking"), "{at}");
        let whole = expected("fresh").zip(expected("cache_read"));
        assert_eq!(tokens.input_total, whole.map(|(a, b)| a + b), "{at}");

        // 一项都没报，就都是未知，不是 0。
        let (settled, noted) =
            receive_from(ask(id, format, MODEL), answered(format, &json!({}))).await;
        let tokens = settled.usage.tokens;
        assert_eq!(tokens.fresh.or(tokens.cache_read).or(tokens.output), None);
        assert_eq!(tokens.input_total.or(noted.thinking_tokens), None);
    }
}

#[tokio::test]
async fn documented_usage_adds_up() {
    let count = async |provider: &str, format, usage: Value| {
        let (settled, noted) =
            receive_from(ask(provider, format, MODEL), answered(format, &usage)).await;
        let tokens = settled.usage.tokens;
        [
            tokens.input_total,
            tokens.fresh,
            tokens.cache_read,
            tokens.output,
            noted.thinking_tokens,
        ]
    };
    let chat = Format::ChatCompletions;
    // xAI 的输出数不含思考，要加回去。
    let xai = json!({"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":40},
        "completion_tokens":7,"completion_tokens_details":{"reasoning_tokens":30}});
    assert_eq!(
        count("xai", chat, xai).await,
        [Some(100), Some(60), Some(40), Some(37), Some(30)]
    );
    // OpenCode 官方录下来的一份，值照抄；外面那几项不是它自己的口径。
    let zen = json!({"promptTokenCount":8,"candidatesTokenCount":1,"totalTokenCount":9,
        "opencode":{"tokens":{"input":8,"output":1,"reasoning":0,"cache_read":0,
            "cache_write_5m":0,"cache_write_1h":0}}});
    assert_eq!(
        count("opencode-zen", Format::Gemini, zen).await,
        [Some(8), Some(8), Some(0), Some(1), Some(0)]
    );
    // Gemini 不写值为 0 的字段：没思考时输出照样算得出，没说缓存的就是不知道。
    let gemini = json!({"promptTokenCount":8,"candidatesTokenCount":1});
    assert_eq!(
        count("google-gemini", Format::Gemini, gemini).await,
        [Some(8), None, None, Some(1), None]
    );
    // 别家少报一项就算不出，不拿剩下的凑。
    let short = json!({"prompt_tokens":100,"completion_tokens":7});
    assert_eq!(
        count("xai", chat, short).await,
        [Some(100), None, None, None, None]
    );
    let absurd = json!({"prompt_tokens":1,"prompt_tokens_details":{"cached_tokens":40}});
    assert_eq!(count("openai", chat, absurd).await[1], None);
}

/// 跳转一律不跟，密钥只到档案写的那个地址。
#[tokio::test]
async fn no_provider_can_send_the_key_elsewhere() {
    for (profile, endpoint) in sendable() {
        let (id, format) = (text(&profile["id"]), format_of(&endpoint["format"]));
        let elsewhere = Server::start(String::new(), Then::Close).await;
        for status in [301, 302, 307, 308] {
            let location = format!("location: {}\r\n", elsewhere.address);
            let reply = error(status, &location, "");
            let (settled, _) = receive_from(ask(id, format, "m-1"), reply).await;
            assert_eq!(settled.outcome, Outcome::Refused(other(status)), "{id}");
        }
        assert!(elsewhere.requests().is_empty(), "{id}");
        // 模型名是设置里填的，混不进地址。
        if format == Format::Gemini {
            for model in ["a/../b", "a?b", "a#b", ".."] {
                let got = refused(ask(id, format, model));
                assert_eq!(got, NotSendable::BadAddress, "{id} {model}");
            }
        }
    }
}

#[tokio::test]
async fn model_lists_come_from_the_address_in_the_profile() {
    for profile in raw_profiles() {
        let id = text(&profile["id"]);
        let listed = &profile["model_list"];
        if listed["url"] == "厂商未提供" {
            let got = models::provider_list(id).unwrap_err();
            assert_eq!(got, ListFailure::NotOffered, "{id}");
            continue;
        }
        let (endpoint, mut url) = models::provider_list(id).unwrap();
        let more = match text(&listed["format"]) {
            "AnthropicMessages" => "?limit=1000",
            "Gemini" => "?pageSize=1000",
            _ => "",
        };
        assert_eq!(url.as_str(), format!("{}{more}", text(&listed["url"])));

        let page = if more == "?pageSize=1000" {
            json!({"models": [{"name": "models/a"}]})
        } else {
            json!({"data": [{"id": "a"}], "has_more": false})
        };
        let server = Server::start(error(200, "", &page.to_string()), Then::Close).await;
        to_local(&mut url, &server);
        let key = Secret(HEADER_KEY.into());
        let got = models::fetch(endpoint, url, &key).await;
        assert_eq!(got, Ok(vec!["a".to_owned()]), "{id}");

        let mut own = list(&profile["endpoints"]).iter();
        let own = own.find(|one| one["format"] == listed["format"]).unwrap();
        let mut head = vec![
            ("accept".to_owned(), "application/json".to_owned()),
            ("user-agent".into(), PROGRAM.into()),
            (
                text(&own["auth"]["header"]).into(),
                format!("{}{HEADER_KEY}", text(&own["auth"]["prefix"])),
            ),
        ];
        if id == "anthropic" {
            head.push(("anthropic-version".into(), "2023-06-01".into()));
        }
        head.sort();
        assert_eq!(sent_headers(&server.requests()[0]), head, "{id}");
    }
    let unknown = models::provider_list("no-such-provider").unwrap_err();
    assert_eq!(unknown, ListFailure::NotSendable(NotSendable::NotOffered));
}

/// 合成，形状照阿里百炼“查询模型列表”页的示例。
#[tokio::test]
async fn a_list_with_page_numbers_is_read_to_the_end() {
    let page = |number: u64, total: u64, models: &[&str]| {
        let models: Vec<Value> = models.iter().map(|name| json!({"model": name})).collect();
        let page = json!({"code":null,"success":true,"output":
            {"total":total,"page_no":number,"page_size":2,"models":models}});
        error(200, "", &page.to_string()).into_bytes()
    };
    let key = Secret(HEADER_KEY.into());
    let fetch = async |replies: Vec<Vec<u8>>| {
        let (endpoint, mut url) = models::provider_list("alibaba-bailian").unwrap();
        let server = Server::replying(replies, Then::Close).await;
        to_local(&mut url, &server);
        let got = models::fetch(endpoint, url, &key).await;
        let asked: Vec<String> = server
            .requests()
            .iter()
            .map(|request| request.split(' ').nth(1).unwrap().to_owned())
            .collect();
        (got, asked)
    };
    let (got, asked) = fetch(vec![page(1, 3, &["a", "b"]), page(2, 3, &["c"])]).await;
    assert_eq!(got, Ok(vec!["a".into(), "b".into(), "c".into()]));
    assert_eq!(asked, ["/api/v1/models", "/api/v1/models?page_no=2"]);
    // 说还有却给空页，到此为止。
    let (got, asked) = fetch(vec![page(1, 9, &["a", "b"]), page(2, 9, &[])]).await;
    assert_eq!(got, Ok(vec!["a".into(), "b".into()]));
    assert_eq!(asked.len(), 2);
    // 不说总数的读不懂，不拿一页冒充全部。
    let broken = error(200, "", r#"{"output":{"models":[{"model":"a"}]}}"#);
    let (got, _) = fetch(vec![broken.into_bytes()]).await;
    assert_eq!(got, Err(ListFailure::Unreadable));
}

#[test]
fn confirmation_covers_provider_origin_across_formats_and_models() {
    let addr = |provider, format, model| {
        prepare_for(ask(provider, format, model))
            .unwrap()
            .address()
            .clone()
    };
    let chat = addr("openai", Format::ChatCompletions, "test-model");
    assert_eq!(chat, addr("openai", Format::Responses, "test-model"));
    assert_eq!(
        addr("google-gemini", Format::Gemini, "first"),
        addr("google-gemini", Format::Gemini, "second")
    );
    assert_ne!(chat, addr("google-gemini", Format::Gemini, "first"));
}

#[tokio::test]
async fn dated_retry_after_uses_the_provider_clock_delay() {
    let before = unix_now();
    let (settled, noted) = receive_from(
        ask("openai", Format::ChatCompletions, "test-model"),
        error(
            429,
            "retry-after: Fri, 01 Jan 2100 00:00:00 GMT\r\n",
            r#"{"error":{"code":"rate_limit_exceeded"}}"#,
        ),
    )
    .await;
    let seconds = noted.retry_after.unwrap();
    assert!((before..=unix_now()).contains(&(4_102_444_800 - seconds)));
    // 远超 31 天，仍能从头部读到秒数，但不能据它排程。
    assert_eq!(settled.outcome, Outcome::Refused(window(None)));
    let now = 4_102_444_800 - 30;
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        "retry-after",
        "Fri, 01 Jan 2100 00:00:00 GMT".parse().unwrap(),
    );
    let (wait, is_date) = refusal::retry_after(&headers, now);
    assert_eq!((wait, is_date), (Some(30), true));
    let endpoint = profile::find("openai")
        .unwrap()
        .endpoint(Format::ChatCompletions)
        .unwrap();
    assert_eq!(
        refusal::classify(
            &endpoint.errors,
            429,
            wait,
            br#"{"error":{"code":"rate_limit_exceeded"}}"#,
            now
        ),
        limited(Some(30))
    );
}

#[test]
fn mistral_consent_ignores_only_session() {
    let mut a = ask("mistral", Format::ChatCompletions, "mistral-large-4");
    a.session_id = "one".into();
    let a = prepare_for(a).unwrap();
    let mut b = ask("mistral", Format::ChatCompletions, "mistral-large-4");
    b.session_id = "two".into();
    let b = prepare_for(b).unwrap();
    assert_ne!(a.digest(), b.digest());
    assert_eq!(a.consent_digest(), b.consent_digest());
    let mut c = ask("mistral", Format::ChatCompletions, "mistral-large-4");
    c.text.push('改');
    assert_ne!(a.consent_digest(), prepare_for(c).unwrap().consent_digest());
}
