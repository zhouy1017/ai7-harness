//! 编辑确认过的基础地址，和各家格式在它后面接什么。
//!
//! 密钥跟着这个地址走：地址一变就要编辑重新确认，应答里的跳转一律不跟。
//!
//! 路径照各家官方客户端对“基础地址”的习惯（均为 2026-12-27 查）：OpenAI 两种格式的
//! 基础地址带版本段，Anthropic 和 Gemini 的不带。
//! - <https://developers.openai.com/api/reference/resources/responses/methods/create>
//! - <https://platform.claude.com/docs/en/api/models/list>
//! - <https://aistudio.google.com/api-reference/generate-content/stream-generate-content>
//! - <https://aistudio.google.com/api-reference/models/list-models>

use reqwest::Url;
use serde::{Deserialize, Serialize};

use super::{Format, checked_url};

/// 确认过的基础地址。存盘和读回都过同样的检查。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ConfirmedAddress(String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddressError {
    /// 地址或模型名不能用。
    Bad,
    /// 和确认过的不是同一个地址。
    NeedsConfirmation,
}

impl ConfirmedAddress {
    /// 编辑确认一个基础地址。只许 `https`（本机可用 `http`），不许带账号、参数和锚点。
    pub fn confirm(base: &str) -> Result<Self, AddressError> {
        let url = checked_url(base).ok_or(AddressError::Bad)?;
        if url.query().is_some() || url.fragment().is_some() {
            return Err(AddressError::Bad);
        }
        Ok(Self(url.as_str().trim_end_matches('/').to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// `current` 是现在设置里填的地址。
    fn same(&self, current: &str) -> Result<(), AddressError> {
        if Self::confirm(current)? == *self {
            Ok(())
        } else {
            Err(AddressError::NeedsConfirmation)
        }
    }

    /// 发请求用的完整地址。Gemini 的模型名写在地址里。
    pub fn endpoint(
        &self,
        current: &str,
        format: Format,
        model: &str,
    ) -> Result<String, AddressError> {
        self.same(current)?;
        let path = match format {
            Format::ChatCompletions => "chat/completions".to_owned(),
            Format::AnthropicMessages => "v1/messages".to_owned(),
            Format::Responses => "responses".to_owned(),
            Format::Gemini => {
                // 模型名进了路径，只收不会改变路径含义的字符。
                let plain = model.bytes().any(|b| b.is_ascii_alphanumeric())
                    && model
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
                if !plain {
                    return Err(AddressError::Bad);
                }
                format!("v1beta/models/{model}:streamGenerateContent?alt=sse")
            }
        };
        Ok(format!("{}/{path}", self.0))
    }

    /// 取模型列表用的完整地址。
    pub fn models_url(&self, current: &str, format: Format) -> Result<String, AddressError> {
        self.same(current)?;
        let path = match format {
            Format::ChatCompletions | Format::Responses => "models",
            Format::AnthropicMessages => "v1/models?limit=1000",
            Format::Gemini => "v1beta/models?pageSize=1000",
        };
        let url = format!("{}/{path}", self.0);
        Url::parse(&url).map_err(|_| AddressError::Bad)?;
        Ok(url)
    }
}

impl TryFrom<String> for ConfirmedAddress {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        Self::confirm(&text).map_err(|_| "地址不能用")
    }
}

impl From<ConfirmedAddress> for String {
    fn from(address: ConfirmedAddress) -> Self {
        address.0
    }
}
