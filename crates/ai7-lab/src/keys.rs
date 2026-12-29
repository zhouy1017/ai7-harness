//! 实验台用的接口密钥：只从系统保险箱取，直接放进请求。
//!
//! 登记用现成的 `tools/enroll-dev-credential.mjs`，实验台不读密钥文件，也不写保险箱。
//! 对外只说有、没有、不可用。

use ai7_model::{
    http::Secret,
    vault::{KeyStatus, Vault},
};

use crate::{Error, Result};

/// 槽位和它在保险箱里的引用，抄自 `tools/provider-credential-slots.generated.mjs`，
/// 搜索服务的槽位用不到，不抄。两边相不相同由测试核对。
const SLOTS: &[(&str, &str)] = &[
    (
        "alibaba-model-studio",
        "41bfff73-4c97-44b2-a88c-ef51b208d589",
    ),
    ("anthropic-claude", "a7eb2fde-89f4-4f45-9f24-3e8d0719201e"),
    ("baidu-qianfan", "9d31099e-30cc-4cf0-b9cd-90887462f653"),
    ("google-gemini", "65691f57-e3e2-49be-8fb0-cfad51dedaf3"),
    ("minimax", "3250a08e-e2ba-40aa-93b4-04290ac96deb"),
    ("moonshot-kimi", "a6a309a9-7cd5-4cd2-ae31-ba421182af35"),
    ("openai-platform", "c8c4e0f8-27dd-45ad-8c60-580a5d58b799"),
    ("opencode-go", "a7c0de00-5040-4f27-9e13-6b1f2c8d4a55"),
    ("opencode-zen", "faecf1c0-7946-4de0-87b7-abd84f0e1883"),
    ("tencent-hunyuan", "ed50a5e5-47d7-4477-bac6-6eb0237f3327"),
    ("xiaomi-mimo", "e03b8ea8-2a10-4c60-909e-82a5976e2810"),
    ("zhipu-glm", "1bfa4e14-ce91-4666-bc69-eb72709379f0"),
];

fn is_reference(slot: &str) -> bool {
    slot.len() == 36
        && slot.bytes().enumerate().all(|(at, b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}

/// 槽位名，或者这台电脑上旧版已经存好的那一条的编号（旧库连接表里的 `credential_reference`）。
fn reference(slot: &str) -> Result<&str> {
    if is_reference(slot) {
        return Ok(slot);
    }
    let found = SLOTS.iter().find(|(name, _)| *name == slot);
    found.map(|(_, reference)| *reference).ok_or_else(|| {
        Error::new(
            "LAB_BAD_SLOT",
            "没有这个槽位",
            "看 tools/provider-credential-slots.generated.mjs 里的名字",
        )
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Said {
    Present,
    Absent,
    Unavailable,
}

impl Said {
    pub fn word(self) -> &'static str {
        match self {
            Self::Present => "有",
            Self::Absent => "没有",
            Self::Unavailable => "不可用",
        }
    }
}

pub async fn status(vault: &Vault, slot: &str) -> Said {
    let Ok(reference) = reference(slot) else {
        return Said::Unavailable;
    };
    match vault.status(reference, false).await {
        KeyStatus::Configured => Said::Present,
        KeyStatus::NotConfigured | KeyStatus::NotOnThisMachine => Said::Absent,
        KeyStatus::Unreadable(_) => Said::Unavailable,
    }
}

/// 取出来直接放进请求。
pub async fn secret(vault: &Vault, slot: &str) -> Result<Secret> {
    vault.secret(reference(slot)?).await.map_err(|error| {
        Error::new(
            "LAB_NO_KEY",
            format!("保险箱里取不到 {slot} 的密钥（{}）", error.code()),
            "先用 tools/enroll-dev-credential.mjs 登记",
        )
    })
}

/// 托管检查上不许碰密钥。
pub fn hosted() -> bool {
    ["CI", "GITHUB_ACTIONS"]
        .iter()
        .any(|name| std::env::var_os(name).is_some())
}

#[cfg(test)]
pub(crate) mod tests {
    use ai7_model::http::{self, Format, Request};

    use super::*;

    /// 内存保险箱，`slot` 里放着一把假密钥。
    pub(crate) async fn vault_with(slot: &str) -> Vault {
        let vault = Vault::with_store(ai7_tests::memory_credentials());
        let key = Secret::new("fake-key-AbC123".into());
        vault.write(reference(slot).unwrap(), key).await.unwrap();
        vault
    }

    #[test]
    fn slots_match_the_enrolment_tool() {
        let listed = include_str!("../../../tools/provider-credential-slots.generated.mjs");
        let rows = listed.lines().filter_map(|line| {
            let pair = line.trim().strip_prefix("Object.freeze(['")?;
            pair.strip_suffix("']),")?.split_once("', '")
        });
        let models: Vec<_> = rows
            .filter(|(name, _)| !name.starts_with("search-"))
            .collect();
        assert_eq!(models, SLOTS);
    }

    #[tokio::test]
    async fn status_only_says_one_of_three_words() {
        let vault = vault_with("opencode-go").await;
        assert_eq!(status(&vault, "opencode-go").await, Said::Present);
        assert_eq!(status(&vault, "anthropic-claude").await, Said::Absent);
        assert_eq!(status(&vault, "nowhere").await, Said::Unavailable);
        // 旧版自己存的条目按编号取，和槽位名取到的是同一条。
        let saved = reference("opencode-go").unwrap();
        assert_eq!(status(&vault, saved).await, Said::Present);
        let other = "00000000-0000-4000-8000-000000000000";
        assert_eq!(status(&vault, other).await, Said::Absent);
        assert_eq!(status(&vault, &other[1..]).await, Said::Unavailable);
    }

    #[tokio::test]
    async fn a_key_goes_straight_into_a_request() {
        let vault = vault_with("opencode-go").await;
        let request = Request {
            format: Format::ChatCompletions,
            endpoint: http::ConfirmedAddress::confirm("http://127.0.0.1/v1").unwrap(),
            key: secret(&vault, "opencode-go").await.unwrap(),
            model: "m".into(),
            fixed: String::new(),
            text: String::new(),
            max_output_tokens: 1,
            timeouts: Default::default(),
            session: None,
        };
        assert!(http::prepare(request).is_ok());
        let error = secret(&vault, "anthropic-claude").await.unwrap_err();
        assert_eq!(error.code, "LAB_NO_KEY");
        assert_eq!(
            secret(&vault, "nowhere").await.unwrap_err().code,
            "LAB_BAD_SLOT"
        );
    }
}
