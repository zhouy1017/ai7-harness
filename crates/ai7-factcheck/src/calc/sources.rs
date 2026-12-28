//! 来源分级：照 `assets/sources/sources.json` 认域名。

use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Tier {
    /// 法规库、政府与统计公报、标准机构、论文原文。
    A,
    /// 通讯社与主要新闻机构、辞书与学术出版社、博物馆图书馆。
    B,
    /// 众编百科、转载、自媒体，和表里没有的。
    C,
    /// 论坛、拼凑站，不作依据。
    D,
}

/// 表里的一行。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub domain: String,
    /// 下级域名算不算。
    pub subdomains: bool,
    pub tier: Tier,
    pub owner: String,
    pub why: String,
    pub basis: String,
    pub checked: String,
}

/// 一个网址分到哪一级。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Graded {
    pub tier: Tier,
    /// 是谁办的。表里没有的用主机名；认不出主机名的是空的。
    pub owner: String,
}

pub struct SourceTable(Vec<Source>);

/// 下级域名的某一段含有这些词，是谁都能发言的地方，不沿用上级的级别。
const USER_POSTS: [&str; 13] = [
    "bbs",
    "blog",
    "boke",
    "club",
    "community",
    "discuss",
    "forum",
    "list",
    "liuyan",
    "luntan",
    "mail",
    "tousu",
    "wiki",
];

impl SourceTable {
    /// 随程序打包的那张表。
    pub fn built_in() -> &'static Self {
        static TABLE: LazyLock<SourceTable> = LazyLock::new(|| {
            let text = include_str!("../../../../assets/sources/sources.json");
            SourceTable(serde_json::from_str(text).expect("打包的来源表读得出"))
        });
        &TABLE
    }

    pub fn sources(&self) -> &[Source] {
        &self.0
    }

    /// 域名按整段比；几行都对得上时用最长的那一行。
    pub fn grade(&self, url: &str) -> Graded {
        let host = host(url).unwrap_or_default();
        let listed = self
            .0
            .iter()
            .filter(|one| {
                host == one.domain
                    || one.subdomains
                        && host
                            .strip_suffix(&one.domain)
                            .and_then(|rest| rest.strip_suffix('.'))
                            .is_some_and(|rest| {
                                !rest
                                    .split('.')
                                    .any(|label| USER_POSTS.iter().any(|post| label.contains(post)))
                            })
            })
            .max_by_key(|one| one.domain.len());
        match listed {
            Some(one) => Graded {
                tier: one.tier,
                owner: one.owner.clone(),
            },
            None => Graded {
                tier: Tier::C,
                owner: host,
            },
        }
    }
}

/// 网址里的主机名。只认 http 和 https；看着不像域名的不认，免得被写法骗过。
fn host(url: &str) -> Option<String> {
    let (scheme, rest) = url.trim().split_once("://")?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let authority = rest.split(['/', '?', '#', '\\']).next()?;
    let host = authority.rsplit('@').next()?;
    let host = match host.rsplit_once(':') {
        Some((host, port)) if port.bytes().all(|b| b.is_ascii_digit()) => host,
        _ => host,
    };
    let host = host.strip_suffix('.').unwrap_or(host);
    let plain = !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'));
    plain.then(|| host.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_domain_is_listed_twice() {
        let mut domains: Vec<_> = SourceTable::built_in()
            .sources()
            .iter()
            .map(|one| &one.domain)
            .collect();
        let count = domains.len();
        domains.sort_unstable();
        domains.dedup();
        assert_eq!(domains.len(), count);
    }
}
