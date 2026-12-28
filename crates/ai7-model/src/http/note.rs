//! 认不出的报错只留这几样，可以落盘和进日志。原话里可能有稿件文字，不留。

use reqwest::header::HeaderMap;
use serde::Serialize;
use serde_json::Value;

use super::Secret;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ErrorNote {
    pub status: u16,
    /// 服务商给的原因码。
    pub code: Option<String>,
    /// 请求标识，找服务商查问题用。
    pub request_id: Option<String>,
}

/// 这两项来自服务商，只收像编号的：短、纯英文数字和 `_.-`，里面没有密钥。
fn plain(text: &str, key: &Secret) -> Option<String> {
    let shaped = !text.is_empty()
        && text.len() <= 128
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b));
    let echoed = !key.0.is_empty() && text.contains(&key.0);
    (shaped && !echoed).then(|| text.to_owned())
}

/// 请求标识的请求头。OpenAI 用前一个，Anthropic 用后一个（均为 2026-12-27 查）：
/// <https://developers.openai.com/api/docs/guides/error-codes>、
/// <https://platform.claude.com/docs/en/api/errors>。
pub(super) fn request_id(headers: &HeaderMap, key: &Secret) -> Option<String> {
    ["x-request-id", "request-id"]
        .into_iter()
        .find_map(|name| plain(headers.get(name)?.to_str().ok()?, key))
}

impl ErrorNote {
    pub(super) fn read(status: u16, request_id: Option<String>, body: &[u8], key: &Secret) -> Self {
        let body: Value = serde_json::from_slice(body).unwrap_or_default();
        let find = |places: &[&str]| {
            places.iter().find_map(|place| match body.pointer(place)? {
                Value::String(text) => plain(text, key),
                // 有几家的原因码是数字。和状态码一样的等于没说。
                Value::Number(number) if number.as_u64() != Some(status.into()) => {
                    plain(&number.to_string(), key)
                }
                _ => None,
            })
        };
        Self {
            status,
            code: find(&[
                "/error/details/error_code",
                // Gemini 的 `code` 只是状态码，名字在 `status` 里。
                "/error/status",
                "/error/code",
                "/error/type",
                "/response/error/code",
                "/code",
            ]),
            request_id: request_id.or_else(|| find(&["/request_id"])),
        }
    }
}
