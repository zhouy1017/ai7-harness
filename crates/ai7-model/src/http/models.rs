//! 取模型列表。一次刷新不带稿件，不自动重试，不跟随跳转。
//!
//! 依据（均为 2026-12-27 查）：
//! - OpenAI（对话补全和 Responses）：<https://developers.openai.com/api/reference/resources/models/methods/list>
//!   `data[].id`，还有下一页时 `has_more` 为真，拿 `last_id` 当 `after`。
//! - Anthropic：<https://platform.claude.com/docs/en/api/models/list>，同上，参数叫 `after_id`。
//! - Gemini：<https://aistudio.google.com/api-reference/models/list-models>
//!   `models[].name`，下一页拿 `nextPageToken` 当 `pageToken`。
//! - 阿里百炼自己一种写法：<https://help.aliyun.com/zh/model-studio/list-models>
//!   `output.models[].model`，按 `output.total` 和 `page_no` 翻页，一页 20 个。

use std::time::Duration;

use reqwest::{
    Client, Url,
    header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderValue},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Format, NotSendable, Secret, checked_url, client, headers, is_local};
use crate::{
    profile::{self, Endpoint, gateway},
    send::unix_now,
};

/// 一页最多读这么多。
const PAGE_LIMIT: usize = 4 * 1024 * 1024;
/// 最多翻这么多页，防着对方一直说还有。阿里现在就有 19 页。
const PAGES: usize = 100;

/// 某一次取到的列表。要留着给下一次刷新兜底，由调用方按地址存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelList {
    pub models: Vec<String>,
    /// 取到它的时间，Unix 秒。
    pub fetched_at: u64,
}

/// 这一次为什么没取到。不带服务商的原话。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListFailure {
    NotSendable(NotSendable),
    NotReached,
    TimedOut,
    /// 服务商回了别的状态码，跳转也算。
    Refused(u16),
    Unreadable,
    /// 这家没有列模型的接口，只有档案里登记的。
    NotOffered,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listing {
    /// 取到了是新的；没取到是上次的，时间还是上次的时间。
    pub list: Option<ModelList>,
    /// 空的表示 `list` 是这一次取到的。
    pub failed: Option<ListFailure>,
}

pub struct ListRequest {
    pub format: Format,
    /// 用 [`super::ConfirmedAddress::models_url`] 拼。
    pub url: String,
    pub key: Secret,
    /// 所有页加起来的时限。
    pub timeout: Duration,
    pub previous: Option<ModelList>,
}

/// 有档案的家。地址和鉴权照档案，不用填。
pub struct ProviderListRequest {
    /// 档案的 `id`。密钥要按这份档案的 `credential` 取。
    pub provider: String,
    pub key: Secret,
    /// 所有页加起来的时限。
    pub timeout: Duration,
    pub previous: Option<ModelList>,
}

pub async fn refresh_models(request: ListRequest) -> Listing {
    let fetching = async {
        let url =
            checked_url(&request.url).ok_or(ListFailure::NotSendable(NotSendable::BadAddress))?;
        fetch(gateway(request.format), url, &request.key).await
    };
    within(request.timeout, request.previous, fetching).await
}

pub async fn refresh_provider_models(request: ProviderListRequest) -> Listing {
    let fetching = async {
        let (endpoint, url) = provider_list(&request.provider)?;
        fetch(endpoint, url, &request.key).await
    };
    within(request.timeout, request.previous, fetching).await
}

/// 档案写的列表地址，和照哪一种格式去取。
pub(super) fn provider_list(provider: &str) -> Result<(&'static Endpoint, Url), ListFailure> {
    let cannot = ListFailure::NotSendable;
    let profile = profile::find(provider).ok_or(cannot(NotSendable::NotOffered))?;
    let listed = &profile.model_list;
    let (url, format) = listed
        .url
        .known()
        .zip(listed.format)
        .ok_or(ListFailure::NotOffered)?;
    let endpoint = profile.endpoint(format).ok_or(ListFailure::NotOffered)?;
    let mut url = checked_url(url).ok_or(cannot(NotSendable::BadAddress))?;
    // 一页尽量多要。
    match format {
        Format::AnthropicMessages => url.set_query(Some("limit=1000")),
        Format::Gemini => url.set_query(Some("pageSize=1000")),
        Format::ChatCompletions | Format::Responses => {}
    }
    Ok((endpoint, url))
}

async fn within(
    limit: Duration,
    previous: Option<ModelList>,
    fetching: impl Future<Output = Result<Vec<String>, ListFailure>>,
) -> Listing {
    let fetched = tokio::time::timeout(limit, fetching)
        .await
        .unwrap_or(Err(ListFailure::TimedOut));
    match fetched {
        Ok(models) => Listing {
            list: Some(ModelList {
                models,
                fetched_at: unix_now(),
            }),
            failed: None,
        },
        Err(failed) => Listing {
            list: previous,
            failed: Some(failed),
        },
    }
}

pub(super) async fn fetch(
    endpoint: &Endpoint,
    url: Url,
    key: &Secret,
) -> Result<Vec<String>, ListFailure> {
    let cannot = ListFailure::NotSendable;
    let client = client(is_local(&url)).map_err(cannot)?;
    // 列模型不属于哪个对话，不带会话编号。
    let mut headers = headers(endpoint, key, None).map_err(cannot)?;
    headers.remove(CONTENT_TYPE);
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));

    let mut models = Vec::new();
    let mut next: Next = None;
    for _ in 0..PAGES {
        let mut url = url.clone();
        if let Some((name, value)) = next.take() {
            url.query_pairs_mut().append_pair(name, &value);
        }
        let page = page(&client, url, headers.clone()).await?;
        next = read_page(endpoint.format, &page, &mut models)?;
        if next.is_none() {
            return if models.is_empty() {
                Err(ListFailure::Unreadable)
            } else {
                Ok(models)
            };
        }
    }
    Err(ListFailure::Unreadable)
}

async fn page(client: &Client, url: Url, headers: HeaderMap) -> Result<Value, ListFailure> {
    let mut response = client
        .get(url)
        .headers(headers)
        .send()
        .await
        .map_err(|_| ListFailure::NotReached)?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(ListFailure::Refused(status));
    }
    let mut body = Vec::new();
    while let Some(piece) = response
        .chunk()
        .await
        .map_err(|_| ListFailure::NotReached)?
    {
        body.extend_from_slice(&piece);
        if body.len() > PAGE_LIMIT {
            return Err(ListFailure::Unreadable);
        }
    }
    serde_json::from_slice(&body).map_err(|_| ListFailure::Unreadable)
}

/// 下一页要带的参数。没有下一页返回空。
type Next = Option<(&'static str, String)>;

fn read_page(format: Format, page: &Value, models: &mut Vec<String>) -> Result<Next, ListFailure> {
    if page["output"]["models"].is_array() {
        return read_numbered_page(&page["output"], models);
    }
    let gemini = format == Format::Gemini;
    let (list, id) = if gemini {
        ("models", "name")
    } else {
        ("data", "id")
    };
    for model in page[list].as_array().ok_or(ListFailure::Unreadable)? {
        let name = model[id]
            .as_str()
            .filter(|name| !name.is_empty())
            .ok_or(ListFailure::Unreadable)?;
        // Gemini 的列表里混着不能生成文字的模型。
        let cannot_write = model["supportedGenerationMethods"]
            .as_array()
            .is_some_and(|methods| !methods.iter().any(|method| method == "generateContent"));
        if gemini && cannot_write {
            continue;
        }
        models.push(name.strip_prefix("models/").unwrap_or(name).to_owned());
    }
    if gemini {
        let token = page["nextPageToken"].as_str().filter(|t| !t.is_empty());
        return Ok(token.map(|token| ("pageToken", token.to_owned())));
    }
    if page["has_more"] != true {
        return Ok(None);
    }
    let last = page["last_id"].as_str().ok_or(ListFailure::Unreadable)?;
    let name = if format == Format::AnthropicMessages {
        "after_id"
    } else {
        "after"
    };
    Ok(Some((name, last.to_owned())))
}

/// 按页码翻的。
fn read_numbered_page(page: &Value, models: &mut Vec<String>) -> Result<Next, ListFailure> {
    let listed = page["models"].as_array().ok_or(ListFailure::Unreadable)?;
    for model in listed {
        let name = model["model"].as_str().filter(|name| !name.is_empty());
        models.push(name.ok_or(ListFailure::Unreadable)?.to_owned());
    }
    let count = |name: &str| page[name].as_u64().ok_or(ListFailure::Unreadable);
    let (total, number, size) = (count("total")?, count("page_no")?, count("page_size")?);
    // 空页还说没完的，翻下去也不会有。
    let more = !listed.is_empty() && number.saturating_mul(size) < total;
    Ok(more.then(|| ("page_no", (number + 1).to_string())))
}
