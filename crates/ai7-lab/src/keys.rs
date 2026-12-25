//! 实验台用的接口密钥：开发用的密钥文件 → 系统保险箱 → 请求。
//!
//! 密钥文件只有 [`enroll`] 读，路径由命令行给。文件格式沿用旧登记工具（提交 `91f00a357` 的
//! `tools/enroll-dev-credential.mjs`）：整个文件就是一把密钥，或者每行一把，写成“名字:值”或“名字=值”。
//! 读出来的内容不进错误、不进日志；对外只说有、没有、不可用。

use std::{fs, path::Path};

use ai7_model::{
    http::Secret,
    vault::{KeyStatus, Vault, VaultError},
};

use crate::{Error, Result};

/// 认得的槽位。前面的沿用旧登记工具的名字，它没有豆包，`volcengine-ark` 是新起的。
const SLOTS: &[&str] = &[
    "alibaba-model-studio",
    "anthropic-claude",
    "baidu-qianfan",
    "deepseek-api-key",
    "google-gemini",
    "minimax",
    "moonshot-kimi",
    "openai-platform",
    "opencode-go",
    "opencode-zen",
    "tencent-hunyuan",
    "xiaomi-mimo",
    "zhipu-glm",
    "volcengine-ark",
];

/// 实验台自己的条目，不和产品里填的密钥共用。
fn account(slot: &str) -> Result<String> {
    if SLOTS.contains(&slot) {
        Ok(format!("ai7-lab/{slot}"))
    } else {
        Err(Error::new(
            "LAB_BAD_SLOT",
            "没有这个槽位",
            "看 keys.rs 里认得的名字",
        ))
    }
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
    let Ok(account) = account(slot) else {
        return Said::Unavailable;
    };
    match vault.status(&account, false).await {
        KeyStatus::Configured => Said::Present,
        KeyStatus::NotConfigured | KeyStatus::NotOnThisMachine => Said::Absent,
        KeyStatus::Unreadable(_) => Said::Unavailable,
    }
}

/// 从文件登记一把。已经有别的值就换掉。没登记成一律“不可用”，不说为什么，也不说文件里有什么。
pub async fn enroll(vault: &Vault, slot: &str, file: &Path, label: Option<&str>) -> Said {
    let Ok(account) = account(slot) else {
        return Said::Unavailable;
    };
    let read = fs::read_to_string(file).ok();
    let Some(key) = read.and_then(|text| pick(&text, label)).map(Secret::new) else {
        return Said::Unavailable;
    };
    let written = match vault.write(&account, key.clone()).await {
        Err(VaultError::Occupied | VaultError::Damaged) => vault.replace(&account, key).await,
        other => other,
    };
    match written {
        Ok(()) => status(vault, slot).await,
        Err(_) => Said::Unavailable,
    }
}

/// 给了名字，就要恰好有一行是这个名字。
fn pick(text: &str, label: Option<&str>) -> Option<String> {
    let Some(label) = label else {
        return Some(text.to_owned());
    };
    let mut found = text.lines().filter_map(|line| {
        let (name, value) = line.split_once([':', '='])?;
        (name.trim() == label).then(|| value.trim().to_owned())
    });
    let one = found.next()?;
    found.next().is_none().then_some(one)
}

/// 取出来直接放进请求。
pub async fn secret(vault: &Vault, slot: &str) -> Result<Secret> {
    vault.secret(&account(slot)?).await.map_err(|error| {
        Error::new(
            "LAB_NO_KEY",
            format!("保险箱里取不到 {slot} 的密钥（{}）", error.code()),
            "先用 enroll 登记",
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
mod tests {
    use ai7_model::http::{self, Format, Request};

    use super::*;

    const KEY: &str = "fake-key-AbC123";

    fn vault() -> Vault {
        Vault::with_store(ai7_tests::memory_credentials())
    }

    fn file(text: &str) -> std::path::PathBuf {
        let path = ai7_tests::new_data_dir().join("fake.txt");
        fs::write(&path, text).unwrap();
        path
    }

    #[test]
    fn files_are_read_like_the_old_tool_did() {
        let text = "first: aaa \r\n second = b=c:d\nfirst2:x\n";
        assert_eq!(pick(text, Some("first")).unwrap(), "aaa");
        assert_eq!(pick(text, Some("second")).unwrap(), "b=c:d");
        assert_eq!(pick(text, Some("third")), None);
        assert_eq!(pick("a:1\na=2\n", Some("a")), None, "重名不猜");
        assert_eq!(pick("whole\n", None).unwrap(), "whole\n");
    }

    #[tokio::test]
    async fn enrolling_only_ever_says_one_of_three_words() {
        let vault = vault();
        assert_eq!(status(&vault, "opencode-go").await, Said::Absent);
        let good = file(&format!("{KEY}\r\n"));
        assert_eq!(
            enroll(&vault, "opencode-go", &good, None).await,
            Said::Present
        );
        // 别的槽位不受影响；不认得的槽位不写。
        assert_eq!(status(&vault, "anthropic-claude").await, Said::Absent);
        assert_eq!(
            enroll(&vault, "nowhere", &good, None).await,
            Said::Unavailable
        );
        // 换了密钥再登记一次要换得掉。
        let labelled = file("go: fake-key-XyZ789\nzen: fake-key-Zen\n");
        assert_eq!(
            enroll(&vault, "opencode-go", &labelled, Some("go")).await,
            Said::Present
        );
        // 登记不成的，不能因为旧的还在就说“有”。
        for (path, label) in [
            (file("看着就不是密钥"), None),
            (file(""), None),
            (labelled.clone(), Some("none")),
            (labelled.with_extension("missing"), None),
        ] {
            assert_eq!(
                enroll(&vault, "opencode-go", &path, label).await,
                Said::Unavailable
            );
        }
        assert_eq!(status(&vault, "opencode-go").await, Said::Present);
    }

    #[tokio::test]
    async fn entries_carry_the_labs_own_name_and_fit_a_request() {
        let vault = vault();
        enroll(&vault, "opencode-go", &file(KEY), None).await;
        assert!(vault.secret("opencode-go").await.is_err());
        assert!(vault.secret("ai7-lab/opencode-go").await.is_ok());
        let key = secret(&vault, "opencode-go").await.unwrap();
        let request = Request {
            format: Format::ChatCompletions,
            endpoint: "http://127.0.0.1:1/v1".into(),
            key,
            model: "m".into(),
            fixed: String::new(),
            text: String::new(),
            max_output_tokens: 1,
            timeouts: Default::default(),
        };
        assert!(http::prepare(request).is_ok());
        let error = secret(&vault, "anthropic-claude").await.unwrap_err();
        assert_eq!(error.code, "LAB_NO_KEY");
    }
}
