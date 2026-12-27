//! 服务商档案（`assets/providers/`）的检查。字段说明在那个目录的 README。

use std::{collections::BTreeMap, collections::BTreeSet, fs, path::PathBuf};

use ai7_model::http::{ConfirmedAddress, Format};
use serde_json::{Map, Value, json};

const EXPECTED: [&str; 17] = [
    "alibaba-bailian",
    "anthropic",
    "baidu-qianfan",
    "deepseek",
    "google-gemini",
    "minimax",
    "mistral",
    "moonshot-kimi",
    "openai",
    "opencode-go",
    "opencode-zen",
    "tencent-hunyuan",
    "volcengine-ark",
    "xai",
    "xiaomi-mimo",
    "zhipu-bigmodel",
    "zhipu-zai",
];

const UNKNOWN: &str = "未知";
const ABSENT: &str = "厂商未提供";

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../assets/providers")
}

/// 按文件名（不带 `.json`）读全部档案。
fn profiles() -> BTreeMap<String, Value> {
    let mut all = BTreeMap::new();
    for entry in fs::read_dir(dir()).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_str().unwrap().to_owned();
        if name == "README.md" {
            continue;
        }
        let stem = name.strip_suffix(".json");
        let stem = stem.unwrap_or_else(|| panic!("目录里不该有 {name}"));
        let text = fs::read_to_string(&path).unwrap();
        let value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{name}: {e}"));
        all.insert(stem.to_owned(), value);
    }
    all
}

fn format_names() -> [String; 4] {
    [
        Format::ChatCompletions,
        Format::AnthropicMessages,
        Format::Responses,
        Format::Gemini,
    ]
    .map(|format| format!("{format:?}"))
}

fn date_ok(text: &str) -> bool {
    let parts: Vec<&str> = text.split('-').collect();
    let [year, month, day] = parts[..] else {
        return false;
    };
    let digits = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
    if !(digits(year, 4) && digits(month, 2) && digits(day, 2)) {
        return false;
    }
    let (year, month, day): (u32, u32, u32) = (
        year.parse().unwrap(),
        month.parse().unwrap(),
        day.parse().unwrap(),
    );
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => 28 + u32::from(leap),
        _ => 0,
    };
    year >= 2026 && (1..=days).contains(&day)
}

/// 像不像一把密钥。
fn looks_secret(text: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    let prefixed = text.split(|c| !word(c)).any(|token| {
        ["sk-", "sk_", "AIza", "xai-", "gsk_", "ark-", "bce-v3"]
            .iter()
            .any(|p| token.starts_with(p) && token.len() >= p.len() + 16)
    });
    let long = text.split(|c: char| !c.is_ascii_alphanumeric()).any(|run| {
        run.len() >= 24
            && run.bytes().any(|b| b.is_ascii_digit())
            && run.bytes().any(|b| b.is_ascii_alphabetic())
    });
    let uuid = text.split(|c| !word(c)).any(|token| {
        let parts: Vec<&str> = token.split('-').collect();
        parts.iter().map(|p| p.len()).eq([8, 4, 4, 4, 12])
            && parts
                .iter()
                .all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
    });
    prefixed || long || uuid
}

#[derive(Default)]
struct Check {
    errors: Vec<String>,
    sources: BTreeSet<String>,
    used: BTreeSet<String>,
}

impl Check {
    fn fail(&mut self, at: &str, why: &str) {
        self.errors.push(format!("{at}: {why}"));
    }

    /// 对象里必填的都在，除此和 `optional` 以外没有别的。
    fn object<'a>(
        &mut self,
        at: &str,
        value: &'a Value,
        required: &[&str],
        optional: &[&str],
    ) -> Option<&'a Map<String, Value>> {
        let Some(map) = value.as_object() else {
            self.fail(at, "应当是对象");
            return None;
        };
        for key in required {
            if !map.contains_key(*key) {
                self.fail(at, &format!("缺字段 {key}"));
            }
        }
        for key in map.keys() {
            if !required.contains(&key.as_str()) && !optional.contains(&key.as_str()) {
                self.fail(at, &format!("认不得的字段 {key}"));
            }
        }
        Some(map)
    }

    fn list<'a>(&mut self, at: &str, value: &'a Value) -> &'a [Value] {
        match value.as_array() {
            Some(list) => list,
            None => {
                self.fail(at, "应当是数组");
                &[]
            }
        }
    }

    fn text(&mut self, at: &str, value: &Value) {
        if value.as_str().is_none_or(str::is_empty) {
            self.fail(at, "应当是非空文字");
        }
    }

    fn one_of(&mut self, at: &str, value: &Value, allowed: &[&str]) {
        if value.as_str().is_none_or(|v| !allowed.contains(&v)) {
            self.fail(at, &format!("只能是 {allowed:?}"));
        }
    }

    fn format(&mut self, at: &str, value: &Value) {
        if value
            .as_str()
            .is_none_or(|v| !format_names().iter().any(|name| name == v))
        {
            self.fail(at, "协议名不是代码里的四种之一");
        }
    }

    fn address(&mut self, at: &str, value: &Value) {
        let ok = value.as_str().is_some_and(|url| {
            url.starts_with("https://")
                && !url.contains(['?', '#'])
                && ConfirmedAddress::confirm(url).is_ok()
        });
        if !ok {
            self.fail(at, "地址要是不带查询串的 https");
        }
    }

    fn keys(&mut self, at: &str, value: &Value) {
        let list = self.list(at, value);
        if list.is_empty() {
            self.fail(at, "没有出处键");
        }
        for key in list {
            match key.as_str().filter(|key| self.sources.contains(*key)) {
                Some(key) => {
                    self.used.insert(key.to_owned());
                }
                None => self.fail(at, &format!("出处键不存在 {key}")),
            }
        }
    }

    fn count(&mut self, at: &str, value: &Value, also: &[&str]) {
        let ok = value.as_u64().is_some_and(|n| n > 0)
            || value.as_str().is_some_and(|v| also.contains(&v));
        if !ok {
            self.fail(at, &format!("应当是正整数或 {also:?}"));
        }
    }

    fn flag(&mut self, at: &str, value: &Value) {
        if !value.is_boolean() && value != UNKNOWN {
            self.fail(at, "应当是 true、false 或未知");
        }
    }

    fn endpoint(&mut self, at: &str, value: &Value) {
        let fields = [
            "format",
            "base_url",
            "auth",
            "headers",
            "output_limit_field",
            "cache",
            "usage",
            "errors",
            "src",
        ];
        if self.object(at, value, &fields, &[]).is_none() {
            return;
        }
        self.format(&format!("{at}/format"), &value["format"]);
        if value["base_url"] != UNKNOWN {
            self.address(&format!("{at}/base_url"), &value["base_url"]);
        }
        let auth = &value["auth"];
        if auth != UNKNOWN {
            self.object(&format!("{at}/auth"), auth, &["header", "prefix"], &[]);
            self.text(&format!("{at}/auth/header"), &auth["header"]);
            if !auth["prefix"].is_string() {
                self.fail(&format!("{at}/auth/prefix"), "应当是文字");
            }
        }
        if value["headers"] != UNKNOWN {
            for header in self.list(&format!("{at}/headers"), &value["headers"]) {
                let at = format!("{at}/headers");
                self.object(&at, header, &["name", "value"], &[]);
                self.text(&at, &header["name"]);
                self.text(&at, &header["value"]);
            }
        }
        self.text(
            &format!("{at}/output_limit_field"),
            &value["output_limit_field"],
        );

        let cache = &value["cache"];
        let here = format!("{at}/cache");
        self.object(&here, cache, &["mode", "marker"], &[]);
        self.one_of(
            &here,
            &cache["mode"],
            &["自动", "显式标记", "两者", "无", UNKNOWN],
        );
        self.text(&here, &cache["marker"]);
        if (cache["mode"] == "显式标记" || cache["mode"] == "两者") && cache["marker"] == "无"
        {
            self.fail(&here, "要显式标记就得写标记字段");
        }

        let usage = &value["usage"];
        let items = ["fresh", "cache_read", "output", "thinking"];
        self.object(&format!("{at}/usage"), usage, &items, &[]);
        for item in items {
            let value = &usage[item];
            let ok = value == UNKNOWN
                || value == ABSENT
                || value.as_array().is_some_and(|list| {
                    !list.is_empty()
                        && list
                            .iter()
                            .all(|v| v.as_str().is_some_and(|v| !v.is_empty()))
                });
            if !ok {
                self.fail(
                    &format!("{at}/usage/{item}"),
                    "应当是字段名数组、未知或厂商未提供",
                );
            }
        }

        let errors = &value["errors"];
        let classes = ["rate_limit", "balance", "window", "context_too_long"];
        self.object(&format!("{at}/errors"), errors, &classes, &[]);
        for class in classes {
            let at = format!("{at}/errors/{class}");
            let value = &errors[class];
            if value == UNKNOWN || value == ABSENT {
                continue;
            }
            let list = self.list(&at, value);
            if list.is_empty() {
                self.fail(&at, "空数组说明不了什么，写未知或厂商未提供");
            }
            for rule in list {
                self.object(&at, rule, &["status"], &["field", "equals", "starts_with"]);
                if !rule["status"]
                    .as_u64()
                    .is_some_and(|s| (100..600).contains(&s))
                {
                    self.fail(&at, "status 应当是状态码");
                }
                let matched = [&rule["equals"], &rule["starts_with"]]
                    .iter()
                    .filter(|v| v.as_str().is_some_and(|v| !v.is_empty()))
                    .count();
                if matched != usize::from(rule["field"].is_string()) {
                    self.fail(&at, "field 要和 equals、starts_with 之一成对");
                }
            }
        }
        self.keys(&format!("{at}/src"), &value["src"]);
    }

    fn model(&mut self, at: &str, value: &Value, offered: &[&Value]) {
        let fields = [
            "id",
            "display_name",
            "formats",
            "context_tokens",
            "max_output_tokens",
            "effort",
            "tools",
            "web_search",
            "cache_min_tokens",
            "legacy",
            "src",
        ];
        if self.object(at, value, &fields, &[]).is_none() {
            return;
        }
        self.text(&format!("{at}/id"), &value["id"]);
        self.text(&format!("{at}/display_name"), &value["display_name"]);
        let formats = self.list(&format!("{at}/formats"), &value["formats"]);
        if formats.is_empty() || formats.iter().any(|f| !offered.contains(&f)) {
            self.fail(&format!("{at}/formats"), "要从 endpoints 写的格式里选");
        }
        for field in ["context_tokens", "max_output_tokens"] {
            self.count(&format!("{at}/{field}"), &value[field], &[UNKNOWN]);
        }
        self.count(
            &format!("{at}/cache_min_tokens"),
            &value["cache_min_tokens"],
            &[UNKNOWN, "无"],
        );
        if value["effort"] != UNKNOWN {
            let at = format!("{at}/effort");
            for effort in self.list(&at, &value["effort"]) {
                self.object(&at, effort, &["format", "field", "values", "default"], &[]);
                if !formats.contains(&effort["format"]) {
                    self.fail(&at, "format 不在这个模型的 formats 里");
                }
                self.text(&at, &effort["field"]);
                if effort["values"] != UNKNOWN && self.list(&at, &effort["values"]).is_empty() {
                    self.fail(&at, "values 不能空");
                }
                if effort["default"].is_null() {
                    self.fail(&at, "缺 default");
                }
            }
        }
        self.flag(&format!("{at}/tools"), &value["tools"]);
        self.flag(&format!("{at}/legacy"), &value["legacy"]);
        if value["web_search"] != UNKNOWN {
            let at = format!("{at}/web_search");
            if self
                .list(&at, &value["web_search"])
                .iter()
                .any(|f| !formats.contains(f))
            {
                self.fail(&at, "格式不在这个模型的 formats 里");
            }
        }
        self.keys(&format!("{at}/src"), &value["src"]);
    }
}

/// 所有是“未知”的地方，按 JSON 指针记。顺手查密钥。
fn walk(at: &str, value: &Value, check: &mut Check, unknown: &mut BTreeSet<String>) {
    match value {
        Value::String(text) => {
            if text == UNKNOWN && !at.starts_with("/unknown") {
                unknown.insert(at.to_owned());
            }
            if looks_secret(text) {
                check.fail(at, "像密钥的字串");
            }
        }
        Value::Array(list) => {
            for (index, item) in list.iter().enumerate() {
                walk(&format!("{at}/{index}"), item, check, unknown);
            }
        }
        Value::Object(map) => {
            for (key, item) in map {
                if looks_secret(key) {
                    check.fail(at, "像密钥的字串");
                }
                walk(&format!("{at}/{key}"), item, check, unknown);
            }
        }
        _ => {}
    }
}

fn check(name: &str, profile: &Value) -> Vec<String> {
    let mut check = Check::default();
    let fields = [
        "id",
        "display_name",
        "site",
        "credential",
        "billing",
        "terms",
        "note",
        "verified",
        "endpoints",
        "models",
        "model_list",
        "balance",
        "sources",
        "unknown",
    ];
    if check.object("", profile, &fields, &[]).is_none() {
        return check.errors;
    }
    let empty = Map::new();
    for (key, source) in profile["sources"].as_object().unwrap_or(&empty) {
        let at = format!("/sources/{key}");
        check.object(&at, source, &["url", "read"], &[]);
        if !source["url"]
            .as_str()
            .is_some_and(|url| url.starts_with("https://"))
        {
            check.fail(&at, "出处网址要是 https");
        }
        if !source["read"].as_str().is_some_and(date_ok) {
            check.fail(&at, "查阅日期不合法");
        }
        check.sources.insert(key.clone());
    }

    if profile["id"] != name {
        check.fail("/id", "和文件名不同");
    }
    for field in ["display_name", "credential", "note"] {
        check.text(&format!("/{field}"), &profile[field]);
    }
    check.one_of("/site", &profile["site"], &["国内站", "国际站", "不分站"]);

    let billing = &profile["billing"];
    check.object("/billing", billing, &["mode", "src"], &[]);
    check.one_of(
        "/billing/mode",
        &billing["mode"],
        &["按量", "套餐", UNKNOWN],
    );
    check.keys("/billing/src", &billing["src"]);

    let terms = &profile["terms"];
    check.object("/terms", terms, &["url", "src"], &[]);
    if terms["url"] != UNKNOWN {
        check.address("/terms/url", &terms["url"]);
    }
    check.keys("/terms/src", &terms["src"]);

    let verified = &profile["verified"];
    if verified != "未验证" {
        check.object("/verified", verified, &["date", "what"], &[]);
        if !verified["date"].as_str().is_some_and(date_ok) {
            check.fail("/verified", "只能是未验证，或写明哪天验过什么");
        }
        check.text("/verified/what", &verified["what"]);
    }

    let endpoints = check.list("/endpoints", &profile["endpoints"]);
    if endpoints.is_empty() {
        check.fail("/endpoints", "至少一项");
    }
    let mut offered = Vec::new();
    for (index, endpoint) in endpoints.iter().enumerate() {
        check.endpoint(&format!("/endpoints/{index}"), endpoint);
        if offered.contains(&&endpoint["format"]) {
            check.fail("/endpoints", "同一种格式写了两次");
        }
        offered.push(&endpoint["format"]);
    }

    let models = check.list("/models", &profile["models"]);
    if models.is_empty() {
        check.fail("/models", "至少一项");
    }
    let mut ids = BTreeSet::new();
    for (index, model) in models.iter().enumerate() {
        check.model(&format!("/models/{index}"), model, &offered);
        if !ids.insert(model["id"].to_string()) {
            check.fail("/models", "模型 id 重复");
        }
    }

    let list = &profile["model_list"];
    check.object("/model_list", list, &["url", "src"], &["format"]);
    if list["url"] != UNKNOWN && list["url"] != ABSENT {
        check.address("/model_list/url", &list["url"]);
        check.format("/model_list/format", &list["format"]);
    }
    check.keys("/model_list/src", &list["src"]);

    let balance = &profile["balance"];
    check.object("/balance", balance, &["url", "src"], &["kind", "fields"]);
    if balance["url"] != UNKNOWN && balance["url"] != ABSENT {
        check.address("/balance/url", &balance["url"]);
        if balance["kind"] != format!("{name}-balance") {
            check.fail("/balance/kind", "应当是 <id>-balance");
        }
        let meanings = [
            "available",
            "currency",
            "remaining",
            "used",
            "limit",
            "granted",
            "topped_up",
            "resets_at",
        ];
        check.object("/balance/fields", &balance["fields"], &[], &meanings);
        let fields = balance["fields"].as_object().unwrap_or(&empty);
        if fields.is_empty() {
            check.fail("/balance/fields", "至少一项");
        }
        for (meaning, path) in fields {
            check.text(&format!("/balance/fields/{meaning}"), path);
        }
    }
    check.keys("/balance/src", &balance["src"]);

    let mut unknown = BTreeSet::new();
    walk("", profile, &mut check, &mut unknown);
    let notes = profile["unknown"].as_object().unwrap_or(&empty);
    for at in &unknown {
        if !notes.contains_key(at) {
            check.fail(at, "是未知，但 unknown 里没说查过哪几页");
        }
    }
    for (at, note) in notes {
        if !unknown.contains(at) {
            check.fail(at, "unknown 里列了，这里并不是未知");
        }
        check.object(at, note, &["pages"], &["note"]);
        check.keys(at, &note["pages"]);
    }
    for key in check
        .sources
        .difference(&check.used)
        .cloned()
        .collect::<Vec<_>>()
    {
        check.fail(&format!("/sources/{key}"), "没有地方引用");
    }
    check.errors
}

#[test]
fn every_profile_is_well_formed() {
    let errors: Vec<String> = profiles()
        .iter()
        .flat_map(|(name, profile)| {
            check(name, profile)
                .into_iter()
                .map(move |error| format!("{name}.json {error}"))
        })
        .collect();
    assert!(errors.is_empty(), "{}", errors.join("\n"));
}

#[test]
fn all_planned_providers_are_present() {
    let found: Vec<String> = profiles().into_keys().collect();
    assert_eq!(found, EXPECTED);
}

#[test]
fn twin_providers_are_kept_apart() {
    let all = profiles();
    let get = |id: &str| all.get(id).unwrap_or_else(|| panic!("缺 {id}.json"));
    let urls = |profile: &Value| -> BTreeSet<String> {
        let endpoints = profile["endpoints"].as_array().unwrap();
        endpoints
            .iter()
            .map(|e| e["base_url"].to_string())
            .collect()
    };
    for (one, other) in [
        ("zhipu-zai", "zhipu-bigmodel"),
        ("opencode-go", "opencode-zen"),
    ] {
        assert!(
            urls(get(one)).is_disjoint(&urls(get(other))),
            "{one} {other}"
        );
    }
    assert_ne!(
        get("zhipu-zai")["credential"],
        get("zhipu-bigmodel")["credential"]
    );
    // 任务卡：Go 套餐要求每个对话带固定的会话头，按量的那个不要求。
    let session = json!({"name": "x-opencode-session", "value": "{session}"});
    let carries = |id: &str| {
        let endpoints = get(id)["endpoints"].as_array().unwrap();
        endpoints
            .iter()
            .map(|e| {
                e["headers"]
                    .as_array()
                    .is_some_and(|h| h.contains(&session))
            })
            .collect::<BTreeSet<_>>()
    };
    assert_eq!(carries("opencode-go"), BTreeSet::from([true]));
    assert_eq!(carries("opencode-zen"), BTreeSet::from([false]));
}

/// 故意改坏样本，每条检查都要叫出来。
#[test]
fn each_check_catches_a_broken_profile() {
    let good = profiles().remove("deepseek").unwrap();
    assert_eq!(check("deepseek", &good), Vec::<String>::new());
    assert!(!check("other", &good).is_empty());

    let cases: [(&str, Value, &str); 22] = [
        ("/id", json!("other"), "和文件名不同"),
        ("/models/0/price", json!(1), "认不得的字段"),
        ("/sources/home/extra", json!(1), "认不得的字段"),
        ("/models/0/src", json!([]), "没有出处键"),
        ("/models/0/src", json!(["nowhere"]), "出处键不存在"),
        (
            "/sources/home/url",
            json!("http://a.example/"),
            "出处网址要是 https",
        ),
        ("/sources/home/read", json!("2026-02-30"), "查阅日期不合法"),
        (
            "/sources/spare",
            json!({"url": "https://a.example/", "read": "2026-12-27"}),
            "没有地方引用",
        ),
        ("/models/0/context_tokens", json!(""), "应当是正整数"),
        ("/models/0/context_tokens", json!("未知"), "没说查过哪几页"),
        ("/models/0/cache_min_tokens", json!(1024), "这里并不是未知"),
        (
            "/endpoints/0/base_url",
            json!("http://api.deepseek.com"),
            "https",
        ),
        (
            "/balance/url",
            json!("https://api.deepseek.com/user/balance?a=1"),
            "https",
        ),
        ("/endpoints/0/format", json!("OpenAI"), "四种之一"),
        ("/verified", json!("已验证"), "应当是对象"),
        (
            "/verified",
            json!({"date": "昨天", "what": "测连"}),
            "哪天验过什么",
        ),
        ("/note", json!("sk-0123456789abcdef0123"), "像密钥"),
        (
            "/note",
            json!("0123456789abcdef0123456789abcdef.AbCdEfGh"),
            "像密钥",
        ),
        (
            "/note",
            json!("12345678-90ab-cdef-1234-567890abcdef"),
            "像密钥",
        ),
        ("/endpoints/0/errors/balance", json!([]), "空数组"),
        (
            "/endpoints/0/errors/balance",
            json!([{"status": 402, "equals": "x"}]),
            "成对",
        ),
        ("/balance/kind", json!("balance"), "<id>-balance"),
    ];
    for (pointer, value, expected) in cases {
        let mut bad = good.clone();
        let (parent, key) = pointer.rsplit_once('/').unwrap();
        let parent = bad.pointer_mut(parent).unwrap();
        parent
            .as_object_mut()
            .unwrap()
            .insert(key.to_owned(), value);
        let errors = check("deepseek", &bad);
        assert!(
            errors.iter().any(|error| error.contains(expected)),
            "{pointer} 应当报“{expected}”，实际 {errors:?}"
        );
    }

    let mut missing = good.clone();
    missing.as_object_mut().unwrap().remove("terms");
    assert!(
        check("deepseek", &missing)
            .iter()
            .any(|error| error.contains("缺字段 terms"))
    );
}
