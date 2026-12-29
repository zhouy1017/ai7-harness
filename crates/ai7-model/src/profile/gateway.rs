//! 编辑自己填的网关没有档案，用这一份保守的默认。
//!
//! 只写各格式原厂文档写明、兼容网关又普遍照搬的。没有把握的：
//! - 输出上限的参数名：对话补全按多数网关写 `max_tokens`，只认新名字的会退回 400；
//! - 缓存标记、思考强度：不知道网关认不认，不带；
//! - 会话头：调用方给了才带；
//! - 用量：照原厂的字段取，网关改过名的记未知；
//! - 拒单：只认原厂写明的错误码，别的按结果不明，说了等多久也不当限流。
//!   Gemini 格式的 429 没有更细的错误码，只有服务商说了等多久才算限流。
//!   网关的 rate_limit_exceeded 也可能是整天用尽，没说等多久就不重试。

use std::sync::LazyLock;

use serde_json::{Value, json};

use super::Endpoint;
use crate::http::Format;

pub(crate) fn gateway(format: Format) -> &'static Endpoint {
    static DEFAULTS: LazyLock<[Endpoint; 4]> = LazyLock::new(|| {
        [chat(), responses(), anthropic(), gemini()]
            .map(|value| serde_json::from_value(value).expect("写死的默认，有测试保证读得出"))
    });
    match format {
        Format::ChatCompletions => &DEFAULTS[0],
        Format::Responses => &DEFAULTS[1],
        Format::AnthropicMessages => &DEFAULTS[2],
        Format::Gemini => &DEFAULTS[3],
    }
}

fn chat() -> Value {
    json!({
        "format": "ChatCompletions",
        "auth": {"header": "authorization", "prefix": "Bearer "},
        "headers": [],
        "output_limit_field": "max_tokens",
        "cache": {"mode": "未知", "marker": "未知"},
        "usage": {
            "fresh": ["prompt_tokens", "-prompt_tokens_details.cached_tokens"],
            "cache_read": ["prompt_tokens_details.cached_tokens"],
            "output": ["completion_tokens"],
            "thinking": ["completion_tokens_details.reasoning_tokens"],
        },
        "errors": openai_errors(),
    })
}

fn responses() -> Value {
    json!({
        "format": "Responses",
        "auth": {"header": "authorization", "prefix": "Bearer "},
        "headers": [],
        "output_limit_field": "max_output_tokens",
        "cache": {"mode": "未知", "marker": "未知"},
        "usage": {
            "fresh": ["input_tokens", "-input_tokens_details.cached_tokens"],
            "cache_read": ["input_tokens_details.cached_tokens"],
            "output": ["output_tokens"],
            "thinking": ["output_tokens_details.reasoning_tokens"],
        },
        "errors": openai_errors(),
    })
}

/// 两种 OpenAI 格式是同一套错误码（2026-12-25 查）：
/// <https://developers.openai.com/api/docs/guides/error-codes>。
fn openai_errors() -> Value {
    let code =
        |status: u16, code: &str| json!({"status": status, "field": "error.code", "equals": code});
    json!({
        "order": ["window", "balance", "context_too_long", "rate_limit"],
        // 按月的花费上限。
        "window": [
            code(429, "organization_spend_limit_exceeded"),
            code(429, "project_spend_limit_exceeded"),
            code(429, "api_key_spend_limit_exceeded"),
            code(429, "organization_usage_limit_exceeded"),
        ],
        "balance": [
            {"status": 402},
            code(429, "credit_balance_exhausted"),
            code(429,"billing_not_active"),
            code(400,"billing_not_active"),
            code(429, "insufficient_quota"),
            {"status": 429, "field": "error.type", "equals": "insufficient_quota"},
        ],
        "context_too_long": [
            code(400, "context_length_exceeded"),
            code(413, "context_length_exceeded"),
        ],
        "rate_limit": [
            {"status":429,"field":"error.code","equals":"rate_limit_exceeded","needs_wait":true},
            code(429, "slow_down"),
        ],
    })
}

/// 错误类型（2026-12-25 查）：<https://platform.claude.com/docs/en/api/errors>、
/// <https://platform.claude.com/docs/en/api/rate-limits>。
fn anthropic() -> Value {
    json!({
        "format": "AnthropicMessages",
        "auth": {"header": "x-api-key", "prefix": ""},
        // 兼容网关普遍认这一版。更新的 2026-10-21 版没有改流式格式。
        "headers": [{"name": "anthropic-version", "value": "2023-06-01"}],
        "output_limit_field": "max_tokens",
        "cache": {"mode": "未知", "marker": "未知"},
        "usage": {
            "fresh": ["input_tokens", "cache_creation_input_tokens"],
            "cache_read": ["cache_read_input_tokens"],
            "output": ["output_tokens"],
            "thinking": ["output_tokens_details.thinking_tokens"],
        },
        "errors": {
            "order": ["window", "balance", "context_too_long", "rate_limit"],
            "window": [
                {"status": 429, "field": "error.details.error_code",
                    "equals": "enforced_spend_limit_reached"},
                {"status": 400, "field": "error.message",
                    "starts_with": "You have reached your specified API usage limits"},
                {"status": 400, "field": "error.message",
                    "starts_with": "You have reached your specified workspace API usage limits"},
            ],
            "balance": [{"status": 402, "field": "error.type", "equals": "billing_error"}],
            "context_too_long": [
                {"status": 400, "field": "error.message", "starts_with": "prompt is too long"},
                {"status": 413, "field": "error.type", "equals": "request_too_large"},
            ],
            "rate_limit": [{"status": 429, "field": "error.type", "equals": "rate_limit_error"}],
        },
    })
}

/// 官方页面只说 402 是预付款用尽（2026-12-27 查）：
/// <https://aistudio.google.com/docs/troubleshooting>。
fn gemini() -> Value {
    json!({
        "format": "Gemini",
        // 密钥放请求头，不放进地址。
        "auth": {"header": "x-goog-api-key", "prefix": ""},
        "headers": [],
        "output_limit_field": "generationConfig.maxOutputTokens",
        "cache": {"mode": "未知", "marker": "未知"},
        "usage": {
            "fresh": ["promptTokenCount", "toolUsePromptTokenCount", "-cachedContentTokenCount"],
            "cache_read": ["cachedContentTokenCount"],
            // 思考单列在外，别家的输出数含思考。
            "output": ["candidatesTokenCount", "thoughtsTokenCount"],
            "thinking": ["thoughtsTokenCount"],
        },
        "errors": {
            "order": ["window", "balance", "context_too_long", "rate_limit"],
            "window": "未知",
            "balance": [{"status": 402}],
            "context_too_long": "未知",
            "rate_limit": [{"status": 429}],
        },
    })
}
