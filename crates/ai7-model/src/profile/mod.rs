//! 服务商档案：`assets/providers/` 的文件编进程序，第一次用到时整份校验。
//!
//! 每个字段的意思见 `assets/providers/README.md`。这里读的是发请求、认应答要照着办的几样；
//! 出处、价格、给编辑看的字样由 `tests/fast/providers` 检查。
//! 校验不过就停在这里，不带病发出去；有测试保证编进去的都过得了。

mod gateway;
#[cfg(test)]
mod tests;

use std::sync::LazyLock;

use reqwest::header::{HeaderName, HeaderValue};
use serde::{
    Deserialize, Deserializer,
    de::{DeserializeOwned, Error, IgnoredAny},
};
use serde_json::Value;

use crate::http::{ConfirmedAddress, Format};

pub(crate) use gateway::gateway;

macro_rules! files {
    ($($id:literal),+ $(,)?) => {
        [$(($id, include_str!(concat!("../../../../assets/providers/", $id, ".json")))),+]
    };
}

const FILES: [(&str, &str); 17] = files![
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

static PROFILES: LazyLock<Vec<Profile>> = LazyLock::new(|| {
    FILES
        .iter()
        .map(|(id, text)| {
            load(id, text).unwrap_or_else(|why| panic!("服务商档案 {id} 不能用：{why}"))
        })
        .collect()
});

/// 全部档案。
pub fn all() -> &'static [Profile] {
    &PROFILES
}

/// 按 `id` 找，差一个字都不算。
pub fn find(id: &str) -> Option<&'static Profile> {
    all().iter().find(|profile| profile.id == id)
}

/// 完整地址和档案拼出来的一字不差，才是那一家。域名相同、相像都不算。
pub(crate) fn at(
    format: Format,
    model: &str,
    url: &str,
) -> Option<(&'static Profile, &'static Endpoint)> {
    all().iter().find_map(|profile| {
        let endpoint = profile.endpoint(format)?;
        (endpoint.url(model)? == url).then_some((profile, endpoint))
    })
}

/// 档案里的一项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stated<T> {
    Known(T),
    /// 官方页面没写清。
    Unknown,
    /// 这家没有这个东西。
    Absent,
}

impl<T> Stated<T> {
    pub fn known(&self) -> Option<&T> {
        match self {
            Self::Known(value) => Some(value),
            Self::Unknown | Self::Absent => None,
        }
    }
}

impl<'de, T: DeserializeOwned> Deserialize<'de> for Stated<T> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(from)?;
        match value.as_str() {
            Some("未知") => Ok(Self::Unknown),
            Some("厂商未提供") => Ok(Self::Absent),
            _ => serde_json::from_value(value)
                .map(Self::Known)
                .map_err(D::Error::custom),
        }
    }
}

// 下划线开头的几项这里用不着。照样列出来，键名写错了才发现得了。
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub id: String,
    /// 凭据名。密钥照它取：域名再像，凭据名不同就是两家。
    pub credential: String,
    pub endpoints: Vec<Endpoint>,
    pub models: Vec<Model>,
    pub model_list: ListAddress,
    #[serde(rename = "display_name")]
    _display_name: IgnoredAny,
    #[serde(rename = "site")]
    _site: IgnoredAny,
    #[serde(rename = "billing")]
    _billing: IgnoredAny,
    #[serde(rename = "terms")]
    _terms: IgnoredAny,
    #[serde(rename = "note")]
    _note: IgnoredAny,
    #[serde(rename = "verified")]
    _verified: IgnoredAny,
    #[serde(rename = "balance")]
    _balance: IgnoredAny,
    #[serde(rename = "sources")]
    _sources: IgnoredAny,
    #[serde(rename = "unknown")]
    _unknown: IgnoredAny,
}

/// 一种请求格式怎么发、应答怎么认。
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Endpoint {
    pub format: Format,
    /// 自定义网关没有，用编辑确认过的地址。
    #[serde(default)]
    pub base_url: String,
    pub auth: Stated<Auth>,
    pub headers: Vec<Header>,
    pub output_limit_field: Stated<String>,
    pub cache: Cache,
    pub usage: Usage,
    pub errors: Errors,
    #[serde(rename = "web_search_tool", default)]
    _web_search_tool: IgnoredAny,
    #[serde(rename = "src", default)]
    _src: IgnoredAny,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Auth {
    pub header: String,
    pub prefix: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Header {
    pub name: String,
    pub value: String,
}

impl Header {
    /// 每个对话一个的编号。
    pub const SESSION: &str = "{session}";
    /// 报给服务商的程序名。
    pub const PROGRAM: &str = "{program}";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cache {
    pub mode: CacheMode,
    pub marker: Marker,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum CacheMode {
    #[serde(rename = "显式标记")]
    Marked,
    #[serde(rename = "两者")]
    Both,
    /// 服务商自己会缓存、不缓存、没写清，都不写标记。
    #[serde(rename = "自动", alias = "无", alias = "未知")]
    Unmarked,
}

/// 缓存标记。名字不在这里的，档案过不了校验。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Marker {
    #[serde(rename = "无", alias = "未知")]
    None,
    #[serde(rename = "cache_control")]
    CacheControl,
    #[serde(rename = "prompt_cache_breakpoint")]
    Breakpoint,
    #[serde(rename = "prompt_cache_key")]
    Key,
    #[serde(rename = "caching")]
    Stored,
}

/// 各项用量由应答里的哪几个字段加起来，前面带 `-` 的减掉。
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Usage {
    pub fresh: Stated<Vec<String>>,
    pub cache_read: Stated<Vec<String>>,
    pub output: Stated<Vec<String>>,
    pub thinking: Stated<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Errors {
    pub order: Vec<Class>,
    pub rate_limit: Stated<Vec<Rule>>,
    pub balance: Stated<Vec<Rule>>,
    pub window: Stated<Vec<Rule>>,
    pub context_too_long: Stated<Vec<Rule>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Class {
    RateLimit,
    Balance,
    Window,
    ContextTooLong,
}

impl Errors {
    pub fn rules(&self, class: Class) -> &Stated<Vec<Rule>> {
        match class {
            Class::RateLimit => &self.rate_limit,
            Class::Balance => &self.balance,
            Class::Window => &self.window,
            Class::ContextTooLong => &self.context_too_long,
        }
    }
}

/// 状态码对上，`field` 指的值也对上，才算中。没有 `field` 的只看状态码。
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub status: u16,
    pub field: Option<String>,
    pub equals: Option<String>,
    pub starts_with: Option<String>,
    /// 按天、按月的量用完也报这个码，服务商说了等多久才当限流。只写在限流的规则上。
    #[serde(default)]
    pub needs_wait: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Model {
    pub id: String,
    pub formats: Vec<Format>,
    pub effort: Stated<Vec<Effort>>,
    /// 和整家不一样的缓存办法。
    #[serde(default)]
    pub cache: Vec<ModelCache>,
    #[serde(rename = "display_name")]
    _display_name: IgnoredAny,
    #[serde(rename = "context_tokens")]
    _context_tokens: IgnoredAny,
    #[serde(rename = "max_output_tokens")]
    _max_output_tokens: IgnoredAny,
    #[serde(rename = "tools")]
    _tools: IgnoredAny,
    #[serde(rename = "web_search")]
    _web_search: IgnoredAny,
    #[serde(rename = "web_search_tool", default)]
    _web_search_tool: IgnoredAny,
    #[serde(rename = "cache_min_tokens")]
    _cache_min_tokens: IgnoredAny,
    #[serde(rename = "legacy")]
    _legacy: IgnoredAny,
    #[serde(rename = "src")]
    _src: IgnoredAny,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Effort {
    pub format: Format,
    pub field: Stated<String>,
    pub values: Stated<Vec<String>>,
    #[serde(rename = "default")]
    _default: IgnoredAny,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelCache {
    pub format: Format,
    pub mode: CacheMode,
    pub marker: Marker,
}

/// 列模型的地址，和它的请求头、应答照哪一种格式。
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListAddress {
    pub url: Stated<String>,
    pub format: Option<Format>,
    #[serde(rename = "src")]
    _src: IgnoredAny,
}

impl Profile {
    pub fn endpoint(&self, format: Format) -> Option<&Endpoint> {
        self.endpoints.iter().find(|one| one.format == format)
    }

    /// 档案里登记过的模型。没登记的也能用，只是不带要逐个模型核实的参数。
    pub fn model(&self, id: &str) -> Option<&Model> {
        self.models.iter().find(|one| one.id == id)
    }

    /// 发给这个模型要写哪个缓存标记。两种办法都有的，只给登记过的模型写：
    /// 不写也会自动缓存，写给不认它的模型却可能整个被退回来。
    pub(crate) fn marker(&self, endpoint: &Endpoint, model: &str) -> Marker {
        let model = self.model(model);
        let own = model.and_then(|model| {
            let mut own = model.cache.iter();
            own.find(|cache| cache.format == endpoint.format)
        });
        let (mode, marker) = own.map_or((endpoint.cache.mode, endpoint.cache.marker), |own| {
            (own.mode, own.marker)
        });
        match mode {
            CacheMode::Marked => marker,
            CacheMode::Both if model.is_some() => marker,
            CacheMode::Both | CacheMode::Unmarked => Marker::None,
        }
    }

    fn check(&self, id: &str) -> Result<(), String> {
        let ensure = |ok: bool, why: &str| ok.then_some(()).ok_or_else(|| why.to_owned());
        ensure(self.id == id, "id 和文件名不一样")?;
        ensure(!self.credential.is_empty(), "没有凭据名")?;
        ensure(!self.endpoints.is_empty(), "一种格式都没有")?;
        for (at, endpoint) in self.endpoints.iter().enumerate() {
            let first = self.endpoint(endpoint.format);
            ensure(
                first.is_some_and(|first| std::ptr::eq(first, endpoint)),
                "同一种格式写了两遍",
            )?;
            endpoint
                .check()
                .map_err(|why| format!("endpoints/{at}：{why}"))?;
        }
        for model in &self.models {
            let why = |why: &str| format!("模型 {}：{why}", model.id);
            let offered = |format| self.endpoint(format).is_some();
            ensure(
                model.formats.iter().copied().all(offered),
                &why("用了这家没有的格式"),
            )?;
            for cache in &model.cache {
                ensure(
                    marker_fits(cache.mode, cache.marker),
                    &why("缓存办法和标记对不上"),
                )?;
            }
            for effort in model.effort.known().into_iter().flatten() {
                let field = effort.field.known();
                ensure(
                    field.is_none_or(|field| plain_path(field)),
                    &why("思考强度的字段写法不对"),
                )?;
            }
        }
        match (&self.model_list.url, self.model_list.format) {
            (Stated::Known(url), Some(format)) => {
                let same = |address: ConfirmedAddress| address.as_str() == url;
                let clean = ConfirmedAddress::confirm(url).is_ok_and(same);
                ensure(
                    clean && url.starts_with("https://") && self.endpoint(format).is_some(),
                    "列模型的地址或格式不对",
                )
            }
            (Stated::Known(_), None) => Err("列模型的地址没写格式".into()),
            (_, format) => ensure(format.is_none(), "没有列模型的地址，却写了格式"),
        }
    }
}

/// 说要写标记的，得写明写哪个。
fn marker_fits(mode: CacheMode, marker: Marker) -> bool {
    mode == CacheMode::Unmarked || marker != Marker::None
}

/// 用点隔开的字段名，每一段都有字。
fn plain_path(path: &str) -> bool {
    path.split('.').all(|name| {
        !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

impl Endpoint {
    /// 发请求用的完整地址。模型名不能进地址时为空。
    pub(crate) fn url(&self, model: &str) -> Option<String> {
        let address = ConfirmedAddress::confirm(&self.base_url).ok()?;
        address.endpoint(address.as_str(), self.format, model).ok()
    }

    /// 每个对话要带一个编号。
    pub(crate) fn wants_session(&self) -> bool {
        self.headers.iter().any(|one| one.value == Header::SESSION)
    }

    fn check(&self) -> Result<(), String> {
        let ensure = |ok: bool, why: &str| ok.then_some(()).ok_or_else(|| why.to_owned());
        let same = |address: ConfirmedAddress| address.as_str() == self.base_url;
        ensure(
            self.base_url.starts_with("https://")
                && ConfirmedAddress::confirm(&self.base_url).is_ok_and(same),
            "基础地址不对",
        )?;
        let sendable = |name: &str, value: &str| {
            HeaderName::from_bytes(name.as_bytes()).is_ok_and(|header| header.as_str() == name)
                && HeaderValue::from_str(value).is_ok()
        };
        if let Some(auth) = self.auth.known() {
            ensure(sendable(&auth.header, &auth.prefix), "鉴权头不对")?;
        }
        for one in &self.headers {
            let filled = [Header::SESSION, Header::PROGRAM].contains(&one.value.as_str());
            ensure(
                sendable(&one.name, &one.value) && (filled || !one.value.contains('{')),
                "固定的请求头不对",
            )?;
        }
        let limit = self.output_limit_field.known();
        ensure(
            limit.is_none_or(|field| plain_path(field)),
            "输出上限的参数名不对",
        )?;
        ensure(
            marker_fits(self.cache.mode, self.cache.marker),
            "缓存办法和标记对不上",
        )?;
        let usage = &self.usage;
        for terms in [
            &usage.fresh,
            &usage.cache_read,
            &usage.output,
            &usage.thinking,
        ] {
            let Some(terms) = terms.known() else {
                continue;
            };
            let first = terms.first().is_some_and(|first| !first.starts_with('-'));
            let plain = |term: &String| plain_path(term.strip_prefix('-').unwrap_or(term));
            ensure(first && terms.iter().all(plain), "用量的字段写法不对")?;
        }
        self.errors.check()
    }
}

impl Errors {
    fn check(&self) -> Result<(), String> {
        let place = |class| self.order.iter().position(|one| *one == class);
        let places = [
            Class::Window,
            Class::Balance,
            Class::ContextTooLong,
            Class::RateLimit,
        ]
        .map(place);
        let [Some(window), Some(balance), Some(_), Some(limit)] = places else {
            return Err("错误比对的先后缺了一类".into());
        };
        if self.order.len() != places.len() {
            return Err("错误比对的先后多写了".into());
        }
        // 反过来的话，余额用完会先被当成限流。
        if window > limit || balance > limit {
            return Err("额度和余额要先于限流比对".into());
        }
        for class in &self.order {
            for rule in self.rules(*class).known().into_iter().flatten() {
                let wanted = [&rule.equals, &rule.starts_with];
                let wanted = wanted.into_iter().flatten().collect::<Vec<_>>();
                let complete = match &rule.field {
                    Some(field) => {
                        plain_path(&field.replace("[]", ""))
                            && wanted.len() == 1
                            && !wanted[0].is_empty()
                    }
                    None => wanted.is_empty(),
                };
                let placed = !rule.needs_wait || *class == Class::RateLimit;
                if !complete || !placed || !(400..600).contains(&rule.status) {
                    return Err(format!("{class:?} 有一条写得不对"));
                }
            }
        }
        Ok(())
    }
}

fn load(id: &str, text: &str) -> Result<Profile, String> {
    let profile: Profile = serde_json::from_str(text).map_err(|error| error.to_string())?;
    profile.check(id)?;
    Ok(profile)
}
