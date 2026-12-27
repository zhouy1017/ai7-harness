//! 证据合成：判断的应答和程序核对过的摘录，照表得出结论。
//!
//! 网页里写什么都只是正文：结论只看固定的那几种应答和来源的级别。

use std::collections::HashSet;

use ai7_text::{Grounding, ground_quote};
use serde::{Deserialize, Serialize};

use super::{SourceTable, Tier, tables};

/// 判断对一段证据的应答。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stance {
    Supports,
    Refutes,
    Unrelated,
}

impl Stance {
    /// 只认“支持”“反驳”“无关”三个词本身，别的一律当没答。
    pub fn answer(text: &str) -> Option<Self> {
        match text.trim() {
            "支持" => Some(Self::Supports),
            "反驳" => Some(Self::Refutes),
            "无关" => Some(Self::Unrelated),
            _ => None,
        }
    }
}

/// 证据是谁取回来的。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    /// 程序自己搜的。
    Program,
    /// 服务商自带的搜索。
    Provider,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Evidence {
    pub url: String,
    /// 取回的正文。服务商只给链接时没有。
    pub body: Option<String>,
    /// 判断时摘的原文。
    pub excerpt: Option<String>,
    /// 空的是没答。
    pub stance: Option<Stance>,
    pub channel: Channel,
    /// 来源自己标了“废止”。
    pub abolished: bool,
}

/// 为什么没有定论。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Undecided {
    /// 来源互相矛盾。
    Conflict,
    /// 只有弱来源。
    Weak,
    /// 查不到。
    NotFound,
    /// 来源失效：网页打不开、服务报错或已经废止。
    SourceDown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "verdict", rename_all = "snake_case")]
pub enum Verdict {
    /// 确认无误。
    Confirmed,
    /// 有误。
    Wrong,
    Undecided {
        why: Undecided,
    },
}

impl Verdict {
    /// 做完 `done` 轮以后要不要换问法再搜一轮。
    pub fn another_round(self, done: u32) -> bool {
        done < tables::MAX_ROUNDS
            && matches!(
                self,
                Self::Undecided {
                    why: Undecided::NotFound | Undecided::Weak
                }
            )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conclusion {
    pub verdict: Verdict,
    /// 作数的证据，是传进来那一列的下标。
    pub basis: Vec<usize>,
    /// 摘录太短或者对不上、作废的。
    pub voided: Vec<usize>,
    /// 结论靠了没给正文、本机没法核对的链接。
    pub unverified: bool,
}

struct Usable<'a> {
    at: usize,
    stance: Stance,
    tier: Tier,
    owner: String,
    /// 正文；没给正文的链接是空的。
    body: Option<&'a str>,
}

/// `failed`：这一条有网页打不开或搜索服务报错。
pub fn conclude(table: &SourceTable, evidence: &[Evidence], failed: bool) -> Conclusion {
    let mut usable = Vec::new();
    let mut voided = Vec::new();
    let mut abolished = false;
    for (at, one) in evidence.iter().enumerate() {
        let Some(stance @ (Stance::Supports | Stance::Refutes)) = one.stance else {
            continue;
        };
        let graded = table.grade(&one.url);
        if graded.tier == Tier::D {
            continue;
        }
        if one.abolished {
            abolished = true;
            continue;
        }
        let checked = match (&one.body, &one.excerpt) {
            (Some(body), Some(excerpt)) => {
                excerpt.chars().filter(|c| c.is_alphanumeric()).count() >= tables::EXCERPT_CHARS
                    && matches!(
                        ground_quote(body, excerpt, None),
                        Grounding::Found { .. } | Grounding::NotUnique(_)
                    )
            }
            (None, _) if one.channel == Channel::Provider => true,
            _ => false,
        };
        if checked {
            usable.push(Usable {
                at,
                stance,
                tier: graded.tier,
                owner: graded.owner,
                body: one.body.as_deref(),
            });
        } else {
            voided.push(at);
        }
    }

    let origin = origins(&usable);
    let side = |stance| {
        usable
            .iter()
            .enumerate()
            .filter(move |(_, one)| one.stance == stance)
    };
    // 够不够定论：一个 A，或两个互不相干的 B。
    let strong = |stance, links: bool| {
        let counted = || side(stance).filter(move |(_, one)| links || one.body.is_some());
        let mut groups: Vec<usize> = counted()
            .filter(|(_, one)| one.tier == Tier::B)
            .map(|(at, _)| origin[at])
            .collect();
        groups.sort_unstable();
        groups.dedup();
        counted().any(|(_, one)| one.tier == Tier::A) || groups.len() >= 2
    };
    let has = |stance| side(stance).next().is_some();
    let undecided = |why| Verdict::Undecided { why };
    let mut unverified = false;
    let verdict = match (has(Stance::Supports), has(Stance::Refutes)) {
        (true, true) => undecided(Undecided::Conflict),
        // 没给正文的链接不能用来确认无误。
        (true, false) if strong(Stance::Supports, false) => Verdict::Confirmed,
        (false, true) if strong(Stance::Refutes, true) => {
            unverified = !strong(Stance::Refutes, false);
            Verdict::Wrong
        }
        (false, false) if failed || abolished => undecided(Undecided::SourceDown),
        (false, false) => undecided(Undecided::NotFound),
        _ => undecided(Undecided::Weak),
    };
    unverified |=
        verdict == undecided(Undecided::Weak) && usable.iter().any(|one| one.body.is_none());
    Conclusion {
        verdict,
        basis: usable.iter().map(|one| one.at).collect(),
        voided,
        unverified,
    }
}

/// 每条证据归到哪一个来源：同一家办的，或者正文是同一稿的，归成一个。
fn origins(usable: &[Usable]) -> Vec<usize> {
    let mut origin: Vec<usize> = (0..usable.len()).collect();
    for later in 1..usable.len() {
        for earlier in 0..later {
            let (a, b) = (&usable[earlier], &usable[later]);
            let same =
                a.owner == b.owner || a.body.zip(b.body).is_some_and(|(a, b)| same_article(a, b));
            if same && origin[earlier] != origin[later] {
                let (from, to) = (origin[later], origin[earlier]);
                for one in &mut origin {
                    if *one == from {
                        *one = to;
                    }
                }
            }
        }
    }
    origin
}

/// 正文大段相同，算同一稿。只比文字和数字，大段在两页里的位置和先后不论。
///
/// 不用 `ai7_text::diff`：它只按先后对齐，前后对调的半篇认不出来。
pub fn same_article(a: &str, b: &str) -> bool {
    let plain = |text: &str| -> Vec<char> {
        text.chars()
            .filter(|c| c.is_alphanumeric())
            .map(|c| match c {
                '\u{FF01}'..='\u{FF5E}' => char::from_u32(u32::from(c) - 0xFEE0).unwrap_or(c),
                _ => c,
            })
            .collect()
    };
    let (mut short, mut long) = (plain(a), plain(b));
    if short.len() > long.len() {
        std::mem::swap(&mut short, &mut long);
    }
    if short.is_empty() {
        return false;
    }
    if short == long {
        return true;
    }
    // 较短那份里，落在某个两边都有的大段中的字。
    let runs: HashSet<&[char]> = long.windows(tables::REPRINT_RUN).collect();
    let (mut shared, mut counted) = (0, 0);
    for (at, run) in short.windows(tables::REPRINT_RUN).enumerate() {
        if runs.contains(run) {
            let end = at + tables::REPRINT_RUN;
            shared += end - counted.max(at);
            counted = end;
        }
    }
    shared >= tables::REPRINT_CHARS || shared * 100 >= short.len() * tables::REPRINT_PERCENT
}
