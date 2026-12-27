//! 服务商档案（`assets/providers/`）的检查。字段说明在那个目录的 README。

use std::{
    collections::BTreeMap,
    collections::BTreeSet,
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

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

/// 各家自己的文档站、条款页和仓库。出处只许从这里来，第三方文章不算。
fn official(id: &str) -> &'static [&'static str] {
    match id {
        "alibaba-bailian" => &["https://help.aliyun.com/", "https://terms.alicdn.com/"],
        "anthropic" => &["https://platform.claude.com/", "https://www.anthropic.com/"],
        "baidu-qianfan" => &["https://cloud.baidu.com/"],
        "deepseek" => &[
            "https://api-docs.deepseek.com/",
            "https://cdn.deepseek.com/",
        ],
        "google-gemini" => &["https://aistudio.google.com/"],
        "minimax" => &["https://platform.minimax.cn/"],
        "mistral" => &[
            "https://docs.mistral.ai/",
            "https://legal.mistral.ai/",
            "https://huggingface.co/mistralai/",
        ],
        "moonshot-kimi" => &["https://platform.kimi.com/"],
        "openai" => &["https://developers.openai.com/", "https://openai.com/"],
        "opencode-go" | "opencode-zen" => &[
            "https://opencode.ai/",
            "https://github.com/anomalyco/opencode/",
        ],
        "tencent-hunyuan" => &["https://cloud.tencent.com/"],
        "volcengine-ark" => &[
            "https://docs.volcengine.com/",
            "https://www.volcengine.com/",
        ],
        // 前两个分别是文档站和条款页，文档站自己链到条款页。
        "xai" => &[
            "https://docs.grok.com/",
            "https://spacexsi.com/",
            "https://github.com/xai-org/",
        ],
        "xiaomi-mimo" => &["https://mimo.mi.com/"],
        "zhipu-bigmodel" => &["https://docs.bigmodel.cn/"],
        "zhipu-zai" => &[
            "https://docs.z.ai/",
            "https://zcode.z.ai/",
            "https://docs.bigmodel.cn/",
        ],
        _ => &[],
    }
}

const UNKNOWN: &str = "未知";
const ABSENT: &str = "厂商未提供";
/// 只用于查余额：官方有接口，但要另外的管理密钥或云账号，模型密钥查不了。
const OTHER_KEY: &str = "模型密钥查不了";
const CLASSES: [&str; 4] = ["rate_limit", "balance", "window", "context_too_long"];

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

/// 今天的日期，按全世界最早进入新一天的时区算：查的人在哪个时区都不会冤枉。
fn today() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let mut days = (now.as_secs() + 14 * 3600) / 86400;
    let mut year = 1970;
    let leap =
        |year: u64| year.is_multiple_of(4) && !year.is_multiple_of(100) || year.is_multiple_of(400);
    while days >= 365 + u64::from(leap(year)) {
        days -= 365 + u64::from(leap(year));
        year += 1;
    }
    let lengths = [
        31,
        28 + u64::from(leap(year)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let mut month = 1;
    for length in lengths {
        if days < length {
            break;
        }
        days -= length;
        month += 1;
    }
    format!("{year:04}-{month:02}-{:02}", days + 1)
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
        if self
            .object(at, value, &fields, &["web_search_tool"])
            .is_none()
        {
            return;
        }
        if let Some(tool) = value.get("web_search_tool") {
            self.search_tool(&format!("{at}/web_search_tool"), tool, &[]);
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

        let here = format!("{at}/cache");
        self.cache(&here, &value["cache"], &[]);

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
        let mut required = CLASSES.to_vec();
        required.push("order");
        self.object(&format!("{at}/errors"), errors, &required, &[]);
        self.precedence(&format!("{at}/errors"), errors);
        for class in CLASSES {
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
                let mut optional = vec!["field", "equals", "starts_with"];
                if class == "rate_limit" {
                    optional.push("needs_wait");
                }
                self.object(&at, rule, &["status"], &optional);
                if rule.get("needs_wait").is_some_and(|value| value != true) {
                    self.fail(&at, "needs_wait 只写 true，用不着就不写");
                }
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

    /// `also` 是模型上的例外多带的键。
    fn cache(&mut self, at: &str, value: &Value, also: &[&str]) {
        let mut required = vec!["mode", "marker"];
        required.extend(also);
        self.object(at, value, &required, &[]);
        self.one_of(
            at,
            &value["mode"],
            &["自动", "显式标记", "两者", "无", UNKNOWN],
        );
        self.text(at, &value["marker"]);
        if (value["mode"] == "显式标记" || value["mode"] == "两者") && value["marker"] == "无"
        {
            self.fail(at, "要显式标记就得写标记字段");
        }
    }

    /// 联网工具的名字：放进 `tools` 的写 `type`（有的还要 `name`），请求体字段写 `field`。
    fn search_tool(&mut self, at: &str, value: &Value, also: &[&str]) {
        let by_field = value.get("field").is_some();
        let mut required = vec![if by_field { "field" } else { "type" }];
        required.extend(also);
        let optional: &[&str] = if by_field { &[] } else { &["name"] };
        if let Some(map) = self.object(at, value, &required, optional) {
            for (key, item) in map {
                if !also.contains(&key.as_str()) {
                    self.text(at, item);
                }
            }
        }
    }

    /// 按 `order` 判应答：时段额度和余额要先于限流，每条规则造出的应答都落在自己那一类。
    fn precedence(&mut self, at: &str, errors: &Value) {
        let order: Vec<&str> = errors["order"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let sorted: BTreeSet<&str> = order.iter().copied().collect();
        if order.len() != CLASSES.len() || sorted != BTreeSet::from(CLASSES) {
            self.fail(at, "order 要把四类各写一次");
            return;
        }
        let place = |class: &str| order.iter().position(|c| *c == class);
        if place("window") > place("rate_limit") || place("balance") > place("rate_limit") {
            self.fail(at, "时段额度和余额要先判，再判限流");
        }
        for class in CLASSES {
            for rule in errors[class].as_array().into_iter().flatten() {
                for (status, body) in responses(rule, &errors["rate_limit"]) {
                    let found = classify(errors, status, &body);
                    if found != Some(class) {
                        self.fail(
                            at,
                            &format!("{class} 的应答 {status} {body} 判成 {found:?}"),
                        );
                    }
                }
            }
        }
    }

    fn model(&mut self, at: &str, value: &Value, endpoints: &[Value]) {
        let offered: Vec<&Value> = endpoints.iter().map(|e| &e["format"]).collect();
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
        let exceptions = ["cache", "web_search_tool"];
        if self.object(at, value, &fields, &exceptions).is_none() {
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
        // 只有部分格式能调工具时写格式名单。
        match value["tools"].as_array() {
            Some(list) => {
                if list.is_empty()
                    || list.len() >= formats.len()
                    || list.iter().any(|f| !formats.contains(f))
                {
                    self.fail(&format!("{at}/tools"), "要是 formats 里的一部分");
                }
            }
            None => self.flag(&format!("{at}/tools"), &value["tools"]),
        }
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
        for key in exceptions {
            let Some(list) = value.get(key) else {
                continue;
            };
            let at = format!("{at}/{key}");
            for item in self.list(&at, list) {
                let format = &item["format"];
                let searches = value["web_search"]
                    .as_array()
                    .is_some_and(|list| list.contains(format));
                if !formats.contains(format) || (key == "web_search_tool" && !searches) {
                    self.fail(&at, "例外里的格式这个模型用不上");
                    continue;
                }
                if key == "cache" {
                    self.cache(&at, item, &["format"]);
                } else {
                    self.search_tool(&at, item, &["format"]);
                }
                let mut bare = item.clone();
                bare.as_object_mut().map(|map| map.remove("format"));
                let endpoint = endpoints.iter().find(|e| e["format"] == *format);
                if endpoint.is_some_and(|e| e[key] == bare) {
                    self.fail(&at, "和端点写的一样，不用写例外");
                }
            }
        }
        self.keys(&format!("{at}/src"), &value["src"]);
    }
}

/// 照一条规则造应答：只带规则要看的内容；同状态码的限流规则看别的字段时再带上它。
/// 数字错误码另造一份整数的。
fn responses(rule: &Value, rate_limit: &Value) -> Vec<(u64, Value)> {
    let status = rule["status"].as_u64().unwrap_or_default();
    let mut bare = json!({});
    let mut all = Vec::new();
    if let Some(field) = rule["field"].as_str() {
        let text = match rule["equals"].as_str() {
            Some(text) => text.to_owned(),
            None => format!("{}…", rule["starts_with"].as_str().unwrap_or_default()),
        };
        if let Ok(number) = text.parse::<u64>() {
            let mut body = json!({});
            put(&mut body, field, json!(number));
            all.push((status, body));
        }
        put(&mut bare, field, json!(text));
    }
    for other in rate_limit.as_array().into_iter().flatten() {
        let (Some(field), Some(text)) = (
            other["field"].as_str(),
            other["equals"].as_str().or(other["starts_with"].as_str()),
        ) else {
            continue;
        };
        let mut body = bare.clone();
        if other["status"] == status && other != rule && put(&mut body, field, json!(text)) {
            all.push((status, body));
        }
    }
    all.push((status, bare));
    all
}

/// 在 `a.b[].c` 处放值；那里已经有别的值就不动，返回假。
fn put(body: &mut Value, path: &str, value: Value) -> bool {
    let mut at = body;
    for part in path.split('.') {
        let (key, many) = match part.strip_suffix("[]") {
            Some(key) => (key, true),
            None => (part, false),
        };
        let Some(map) = at.as_object_mut() else {
            return false;
        };
        at = map.entry(key).or_insert(Value::Null);
        if many {
            if at.is_null() {
                *at = json!([{}]);
            }
            at = &mut at[0];
        } else if at.is_null() {
            *at = json!({});
        }
    }
    if *at != json!({}) {
        return false;
    }
    *at = value;
    true
}

/// `path` 处的值，转成文字后是否有一个满足 `test`。
fn any_at(body: &Value, path: &[&str], test: &dyn Fn(&str) -> bool) -> bool {
    let Some((part, rest)) = path.split_first() else {
        return match body {
            Value::String(text) => test(text),
            Value::Number(number) => test(&number.to_string()),
            _ => false,
        };
    };
    match part.strip_suffix("[]") {
        Some(key) => body[key]
            .as_array()
            .is_some_and(|list| list.iter().any(|item| any_at(item, rest, test))),
        None => any_at(&body[*part], rest, test),
    }
}

/// 照 README 读错误规则：按 `order` 一类一类比，先中的算数。
fn classify<'a>(errors: &'a Value, status: u64, body: &Value) -> Option<&'a str> {
    let matches = |rule: &Value| {
        rule["status"] == status
            && rule["field"].as_str().is_none_or(|field| {
                let path: Vec<&str> = field.split('.').collect();
                any_at(body, &path, &|text| match rule["equals"].as_str() {
                    Some(equals) => text == equals,
                    None => rule["starts_with"]
                        .as_str()
                        .is_some_and(|start| text.starts_with(start)),
                })
            })
    };
    let order = errors["order"].as_array()?;
    order.iter().filter_map(Value::as_str).find(|class| {
        errors[*class]
            .as_array()
            .is_some_and(|rules| rules.iter().any(matches))
    })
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
    let (official, today) = (official(name), today());
    let from_official = |url: &Value| {
        let url = url.as_str().unwrap_or_default();
        official.iter().any(|site| url.starts_with(site))
    };
    for (key, source) in profile["sources"].as_object().unwrap_or(&empty) {
        let at = format!("/sources/{key}");
        check.object(&at, source, &["url", "read"], &[]);
        if !source["url"]
            .as_str()
            .is_some_and(|url| url.starts_with("https://"))
        {
            check.fail(&at, "出处网址要是 https");
        } else if !from_official(&source["url"]) {
            check.fail(&at, "出处不是这家自己的网站");
        }
        if !source["read"].as_str().is_some_and(date_ok) {
            check.fail(&at, "查阅日期不合法");
        } else if source["read"].as_str() > Some(&today) {
            check.fail(&at, "查阅日期比今天还晚");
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
        if !from_official(&terms["url"]) {
            check.fail("/terms/url", "条款不在这家自己的网站上");
        }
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
        check.model(&format!("/models/{index}"), model, endpoints);
        if !ids.insert(model["id"].to_string()) {
            check.fail("/models", "模型 id 重复");
        }
    }

    // 有模型在某种格式上自带联网，那个端点就要写工具名字；没有就不写。
    for (index, endpoint) in endpoints.iter().enumerate() {
        let searches = models.iter().any(|model| {
            model["web_search"]
                .as_array()
                .is_some_and(|list| list.contains(&endpoint["format"]))
        });
        if searches != endpoint.get("web_search_tool").is_some() {
            check.fail(
                &format!("/endpoints/{index}/web_search_tool"),
                "有模型自带联网时才写，且必须写",
            );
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
    let shapes = ["kind", "fields", "windows"];
    check.object("/balance", balance, &["url", "src"], &shapes);
    if balance["url"] == OTHER_KEY {
        check.object("/balance", balance, &["url", "src"], &[]);
    } else if balance["url"] != UNKNOWN && balance["url"] != ABSENT {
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
        // 有几层时段额度的一层一项，别的只有一份。
        let layers = match balance.get("windows") {
            None => vec![("/balance/fields".to_owned(), &balance["fields"])],
            Some(windows) => {
                if balance.get("fields").is_some() {
                    check.fail("/balance", "fields 和 windows 只写一个");
                }
                let mut spans = BTreeSet::new();
                let windows = check.list("/balance/windows", windows);
                for window in windows {
                    let span = &window["span"];
                    check.one_of("/balance/windows", span, &["5小时", "每周", "每月"]);
                    if !spans.insert(span.to_string()) {
                        check.fail("/balance/windows", "同一层写了两遍");
                    }
                }
                let at = |(index, window)| (format!("/balance/windows/{index}"), window);
                windows.iter().enumerate().map(at).collect()
            }
        };
        if layers.is_empty() {
            check.fail("/balance/windows", "至少一项");
        }
        for (at, fields) in layers {
            let mut allowed = meanings.to_vec();
            if at != "/balance/fields" {
                allowed.push("span");
            }
            check.object(&at, fields, &[], &allowed);
            let fields = fields.as_object().unwrap_or(&empty);
            if fields.keys().all(|key| key == "span") {
                check.fail(&at, "至少一项");
            }
            for (meaning, path) in fields {
                check.text(&format!("{at}/{meaning}"), path);
            }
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
        // 凭据名一样，就会拿着这家的密钥去敲那家的门。
        assert_ne!(
            get(one)["credential"],
            get(other)["credential"],
            "{one} {other}"
        );
    }
    let credentials: BTreeSet<_> = all.values().map(|p| p["credential"].to_string()).collect();
    assert_eq!(credentials.len(), all.len());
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

#[test]
fn balances_that_need_another_key_say_so() {
    let found: Vec<String> = profiles()
        .into_iter()
        .filter(|(_, profile)| profile["balance"]["url"] == OTHER_KEY)
        .map(|(name, _)| name)
        .collect();
    assert_eq!(
        found,
        [
            "alibaba-bailian",
            "baidu-qianfan",
            "minimax",
            "tencent-hunyuan",
            "volcengine-ark",
            "xai",
        ]
    );
}

/// 模型没写例外就沿用端点上的联网工具名；官方写明按型号分工具的，逐个型号、逐种格式钉住。
#[test]
fn deepseek_models_get_their_own_web_search_tool() {
    let profile = profiles().remove("deepseek").unwrap();
    let mut found = BTreeMap::new();
    for model in profile["models"].as_array().unwrap() {
        for format in model["web_search"].as_array().unwrap() {
            let exception = model["web_search_tool"]
                .as_array()
                .and_then(|list| list.iter().find(|item| item["format"] == *format));
            let tool = exception.unwrap_or_else(|| {
                let endpoints = profile["endpoints"].as_array().unwrap();
                let endpoint = endpoints.iter().find(|e| e["format"] == *format);
                &endpoint.unwrap()["web_search_tool"]
            });
            let key = (model["id"].as_str().unwrap(), format.as_str().unwrap());
            found.insert(key, (tool["type"].as_str().unwrap(), tool["name"].as_str()));
        }
    }
    assert_eq!(
        found,
        BTreeMap::from([
            (
                ("deepseek-flash", "AnthropicMessages"),
                ("deepseek_web_search", Some("deepseek_web_search"))
            ),
            (
                ("deepseek-flash", "ChatCompletions"),
                ("deepseek_web_search", None)
            ),
            (
                ("deepseek-flash", "Responses"),
                ("deepseek_web_search", None)
            ),
            (
                ("deepseek-v4-pro", "AnthropicMessages"),
                ("web_search_20250305", Some("web_search"))
            ),
            (("deepseek-v4-pro", "Responses"), ("web_search", None)),
        ])
    );
}

/// 故意改坏样本，每条检查都要叫出来。
#[test]
fn each_check_catches_a_broken_profile() {
    let mut good = profiles().remove("deepseek").unwrap();
    good["models"][0]["web_search_tool"] =
        json!([{"format": "ChatCompletions", "type": "another_search"}]);
    assert_eq!(check("deepseek", &good), Vec::<String>::new());
    assert!(!check("other", &good).is_empty());

    let window = json!({"span": "每周", "used": "usage.weekly.percent"});
    let cases: [(&str, Value, &str); 42] = [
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
        (
            "/sources/home/url",
            json!("https://a.example/api-docs.deepseek.com/"),
            "不是这家自己的网站",
        ),
        (
            "/sources/home/url",
            json!("https://api-docs.deepseek.com.example/"),
            "不是这家自己的网站",
        ),
        (
            "/terms/url",
            json!("https://a.example/terms"),
            "不在这家自己的网站上",
        ),
        ("/sources/home/read", json!("2026-02-30"), "查阅日期不合法"),
        ("/sources/home/read", json!("9999-12-31"), "比今天还晚"),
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
        (
            "/endpoints/0/errors/balance",
            json!([{"status": 402, "needs_wait": true}]),
            "认不得的字段",
        ),
        (
            "/endpoints/0/errors/rate_limit",
            json!([{"status": 429, "needs_wait": false}]),
            "只写 true",
        ),
        ("/balance/kind", json!("balance"), "<id>-balance"),
        ("/balance/url", json!("模型密钥查不了"), "认不得的字段"),
        ("/balance/fields", json!({}), "至少一项"),
        ("/balance/windows", json!([window]), "只写一个"),
        ("/balance/windows", json!([window, window]), "写了两遍"),
        ("/balance/windows", json!([{"span": "每年"}]), "只能是"),
        ("/model_list/url", json!("模型密钥查不了"), "https"),
        (
            "/endpoints/0/errors/order",
            json!(["rate_limit", "window", "balance", "context_too_long"]),
            "先判",
        ),
        (
            "/endpoints/0/errors/order",
            json!(["window", "balance", "rate_limit"]),
            "四类各写一次",
        ),
        (
            "/endpoints/0/errors/balance",
            json!([{"status": 429}]),
            "rate_limit 的应答",
        ),
        ("/models/0/tools", json!(["Gemini"]), "formats 里的一部分"),
        (
            "/endpoints/0/web_search_tool",
            json!({"type": "a", "field": "b"}),
            "认不得的字段",
        ),
        (
            "/models/0/web_search",
            json!([]),
            "例外里的格式这个模型用不上",
        ),
        (
            "/models/0/cache",
            json!([{"format": "ChatCompletions", "mode": "自动", "marker": "无"}]),
            "不用写例外",
        ),
        (
            "/models/0/cache",
            json!([{"format": "Gemini", "mode": "自动", "marker": "无"}]),
            "用不上",
        ),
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

/// 只有套餐那一家有几层额度，三层都要查得到。
#[test]
fn the_plan_has_all_three_quota_layers() {
    for (name, profile) in profiles() {
        let spans: Vec<&str> = profile["balance"]["windows"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|window| window["span"].as_str().unwrap())
            .collect();
        if name == "opencode-go" {
            assert_eq!(spans, ["5小时", "每周", "每月"]);
        } else {
            assert!(spans.is_empty(), "{name}");
        }
    }
}
