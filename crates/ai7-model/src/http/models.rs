//! 取模型列表。一次刷新不带稿件，不自动重试，不跟随跳转。
//!
//! 依据（均为 2026-12-27 查）：
//! - OpenAI（对话补全和 Responses）：<https://developers.openai.com/api/reference/resources/models/methods/list>
//!   `data[].id`，还有下一页时 `has_more` 为真，拿 `last_id` 当 `after`。
//! - Anthropic：<https://platform.claude.com/docs/en/api/models/list>，同上，参数叫 `after_id`。
//! - Gemini：<https://aistudio.google.com/api-reference/models/list-models>
//!   `models[].name`，下一页拿 `nextPageToken` 当 `pageToken`。

use std::time::Duration;

use reqwest::{
    Client, Url,
    header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderValue},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Format, NotSendable, Secret, checked_url, client, headers, is_local};
use crate::send::unix_now;

/// 一页最多读这么多。
const PAGE_LIMIT: usize = 4 * 1024 * 1024;
/// 最多翻这么多页，防着对方一直说还有。
const PAGES: usize = 20;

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

pub async fn refresh_models(mut request: ListRequest) -> Listing {
    let previous = request.previous.take();
    let fetched = tokio::time::timeout(request.timeout, fetch(&request))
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

async fn fetch(request: &ListRequest) -> Result<Vec<String>, ListFailure> {
    let cannot = ListFailure::NotSendable;
    let url = checked_url(&request.url).ok_or(cannot(NotSendable::BadAddress))?;
    let client = client(is_local(&url)).map_err(cannot)?;
    let mut headers = headers(request.format, &request.key, None).map_err(cannot)?;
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
        next = read_page(request.format, &page, &mut models)?;
        if next.is_none() {
            return Ok(models);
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
