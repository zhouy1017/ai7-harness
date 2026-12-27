use super::*;

const FORMATS: [Format; 4] = [
    Format::ChatCompletions,
    Format::AnthropicMessages,
    Format::Responses,
    Format::Gemini,
];

/// 编进程序的每一份都过得了校验，一份不少。
#[test]
fn every_built_in_profile_loads() {
    for (id, text) in FILES {
        if let Err(why) = load(id, text) {
            panic!("{id}：{why}");
        }
        assert_eq!(find(id).unwrap().id, id);
    }
    assert_eq!(all().len(), FILES.len());
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../assets/providers");
    let on_disk = std::fs::read_dir(dir).unwrap().filter(|entry| {
        let path = entry.as_ref().unwrap().path();
        path.extension().is_some_and(|kind| kind == "json")
    });
    assert_eq!(on_disk.count(), FILES.len());
    assert!(find("no-such-provider").is_none());
}

#[test]
fn the_gateway_default_covers_every_format() {
    for format in FORMATS {
        let endpoint = gateway(format);
        assert_eq!(endpoint.format, format);
        endpoint.errors.check().unwrap();
        // 不知道网关认不认的，都不带。
        assert_eq!(endpoint.cache.mode, CacheMode::Unmarked);
        assert!(!endpoint.wants_session());
    }
}

/// 改坏一处就过不了，不会带着坏档案发出去。
#[test]
fn a_broken_profile_does_not_load() {
    type Break = fn(&mut Value);
    let breaks: [(&str, Break); 25] = [
        ("id 对不上", |p| p["id"] = "deepseek2".into()),
        ("多了键", |p| p["x"] = 1.into()),
        ("少了键", |p| {
            drop(p.as_object_mut().unwrap().remove("models"))
        }),
        ("凭据名空着", |p| p["credential"] = "".into()),
        ("没有这种格式", |p| {
            p["endpoints"][0]["format"] = "Chat".into()
        }),
        ("格式重复", |p| {
            p["endpoints"][1] = p["endpoints"][0].clone()
        }),
        ("不是 https", |p| {
            p["endpoints"][0]["base_url"] = "http://api.deepseek.com".into();
        }),
        ("地址带参数", |p| {
            p["endpoints"][0]["base_url"] = "https://api.deepseek.com?a=1".into();
        }),
        ("地址带斜杠", |p| {
            p["endpoints"][0]["base_url"] = "https://api.deepseek.com/v1/".into();
        }),
        ("没有地址", |p| {
            drop(
                p["endpoints"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("base_url"),
            );
        }),
        ("请求头名不对", |p| {
            p["endpoints"][0]["auth"]["header"] = "a b".into()
        }),
        ("请求头里换行", |p| {
            p["endpoints"][0]["headers"] = serde_json::json!([{"name": "x-a", "value": "a\nb"}]);
        }),
        ("不认得的占位", |p| {
            p["endpoints"][0]["headers"] = serde_json::json!([{"name": "x-a", "value": "{key}"}]);
        }),
        ("参数名不对", |p| {
            p["endpoints"][0]["output_limit_field"] = "a..b".into();
        }),
        ("不认得的缓存标记", |p| {
            p["endpoints"][0]["cache"]["marker"] = "x".into()
        }),
        ("要写标记没说写哪个", |p| {
            p["endpoints"][0]["cache"]["mode"] = "两者".into()
        }),
        ("用量从减开始", |p| {
            p["endpoints"][0]["usage"]["fresh"] = serde_json::json!(["-a"]);
        }),
        ("限流排在余额前面", |p| {
            p["endpoints"][0]["errors"]["order"] =
                serde_json::json!(["window", "rate_limit", "balance", "context_too_long"]);
        }),
        ("少比一类", |p| {
            p["endpoints"][0]["errors"]["order"] =
                serde_json::json!(["window", "balance", "rate_limit"]);
        }),
        ("有字段没有值", |p| {
            p["endpoints"][0]["errors"]["balance"] =
                serde_json::json!([{"status": 402, "field": "error.code"}]);
        }),
        ("有值没有字段", |p| {
            p["endpoints"][0]["errors"]["balance"] =
                serde_json::json!([{"status": 402, "equals": "x"}]);
        }),
        ("开头是空的，什么都中", |p| {
            p["endpoints"][0]["errors"]["balance"] =
                serde_json::json!([{"status": 402, "field": "error.code", "starts_with": ""}]);
        }),
        ("要等多久写在了余额上", |p| {
            p["endpoints"][0]["errors"]["balance"] =
                serde_json::json!([{"status": 402, "needs_wait": true}]);
        }),
        ("成功的状态码", |p| {
            p["endpoints"][0]["errors"]["balance"] = serde_json::json!([{"status": 200}]);
        }),
        ("模型用了没有的格式", |p| {
            p["models"][0]["formats"] = serde_json::json!(["Gemini"]);
        }),
    ];
    let (id, text) = FILES[3];
    assert_eq!(id, "deepseek");
    for (what, spoil) in breaks {
        let mut profile: Value = serde_json::from_str(text).unwrap();
        spoil(&mut profile);
        assert!(load(id, &profile.to_string()).is_err(), "{what}");
    }
}
