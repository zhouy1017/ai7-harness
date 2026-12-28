//! 翻译资料：怎么分批，收回来怎么逐段核对。不发请求、不落库、不读文件。
//!
//! 用法：[`Job::new`] 给原文；[`next`] 按存着的 [`Kept`] 答下一批发什么；模型答完交给 [`receive`]，
//! 它把收下的记进 [`Kept`]，答哪几段要重发、哪几段留疑问；[`report`] 答到现在每一段是什么样。
//! 这几个都只看传进来的东西，停在任何一批，把 [`Kept`] 存下来再接着做，结果一样。
//!
//! 一段最多发两次。还不合格的留下译文、带着疑问，[`Line::complete`] 答否。
//!
//! 疑问里 `missing`、`number`、`name` 和协议的 `TranslationDoubt` 同名；另有 `too_long`、
//! `untranslated`、`repeated` 三种，归并时都可以算进 `missing`。
//!
//! 长度比看漏得多的，句子级的漏译查不全：成品要注明“机器译文，未逐句核对”。

use std::{collections::BTreeMap, fmt};

use ai7_protocol::work::terms::{Tag, Tags};
use serde::{Deserialize, Serialize};

mod check;
mod cut;
mod names;
mod numbers;
#[cfg(test)]
mod tests;
mod tuning;

pub use names::name_candidates;
use tuning::{ATTEMPTS, BATCH_CHARS, BATCH_PIECES, CONTEXT_PIECES};

/// 切出来的一段。原文是外来的文字，只当资料。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Piece {
    /// 请求和应答里认它的号：“3”，超长段切开的是“3.1”。
    pub label: String,
    /// 原文第几段，从 1 起。
    pub paragraph: u32,
    /// 切开的第几块，从 1 起；没切开的是 0。
    pub part: u32,
    pub text: String,
}

/// 一个名称在原文里怎么写、译文里该怎么写。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Name {
    pub source: String,
    pub target: String,
}

#[derive(Debug, Clone)]
pub struct Job {
    pieces: Vec<Piece>,
    names: Vec<Name>,
}

impl Job {
    pub fn new(paragraphs: &[&str], names: Vec<Name>) -> Self {
        Self {
            pieces: cut::cut(paragraphs),
            names,
        }
    }

    pub fn pieces(&self) -> &[Piece] {
        &self.pieces
    }
}

/// 一段发过几次、手里有什么译文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tried {
    attempts: u32,
    text: Option<String>,
    /// 这份译文来自段号对不上的应答，不能当它就是这一段的。
    misaligned: bool,
}

/// 存着的进度，按段号。
pub type Kept = BTreeMap<String, Tried>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Batch {
    /// 这一批里的原文、前文和译名带的标签。
    pub tags: Tags,
    pub pieces: Vec<Piece>,
    /// 前面最后两段的原文和译文。
    pub context: Vec<(String, String)>,
    /// 这一批里出现的译名。
    pub names: Vec<Name>,
    /// 是不是重发。
    pub retry: bool,
}

impl Batch {
    fn labels(&self) -> impl Iterator<Item = &str> {
        self.pieces.iter().map(|one| one.label.as_str())
    }
}

/// 模型是怎么停的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    Done,
    /// 写到上限。
    CutOff,
    Refused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub end: End,
    /// 段号和译文，照应答里的先后。
    pub items: Vec<(String, String)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Doubt {
    /// 可能漏了：没有译文、太短、段号对不上。
    Missing,
    /// 数字对不上。
    Number,
    /// 专名没照译名表。只标出，不重发、不替换。
    Name,
    TooLong,
    /// 大段没翻。
    Untranslated,
    /// 原文不同，译文一样。
    Repeated,
}

/// 收下一批以后。三项都只说这一批里的段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Round {
    pub accepted: Vec<String>,
    pub resend: Vec<String>,
    pub doubted: Vec<(String, Vec<Doubt>)>,
}

/// 应答对的不是现在该发的那一批。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotCurrent;

impl fmt::Display for NotCurrent {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(
            "这份应答对不上现在该发的那一批，没有记下（TRANSLATE_NOT_CURRENT）。\
             请按存着的进度重新取下一批。",
        )
    }
}

impl std::error::Error for NotCurrent {}

fn resends(doubts: &[Doubt]) -> bool {
    doubts.iter().any(|one| *one != Doubt::Name)
}

/// 下一批发什么。没有了给 `None`。先发没发过的，都发过了再重发不合格的。
pub fn next(job: &Job, kept: &Kept) -> Option<Batch> {
    let fresh: Vec<usize> = (0..job.pieces.len())
        .filter(|&at| !kept.contains_key(&job.pieces[at].label))
        .collect();
    let retry = fresh.is_empty();
    let waiting = if retry {
        let doubts = check::doubts(job, kept);
        (0..job.pieces.len())
            .filter(|&at| {
                let label = job.pieces[at].label.as_str();
                kept[label].attempts < ATTEMPTS && resends(&doubts[label])
            })
            .collect()
    } else {
        fresh
    };
    let mut size = 0;
    let pieces: Vec<Piece> = waiting
        .iter()
        .take(BATCH_PIECES)
        .map(|&at| &job.pieces[at])
        .take_while(|one| {
            size += one.text.chars().count();
            size <= BATCH_CHARS
        })
        .cloned()
        .collect();
    let first = *waiting.first()?;
    let mut context: Vec<(String, String)> = job.pieces[..first]
        .iter()
        .rev()
        .filter_map(|one| Some((one.text.clone(), kept.get(&one.label)?.text.clone()?)))
        .take(CONTEXT_PIECES)
        .collect();
    context.reverse();
    let names = job
        .names
        .iter()
        .filter(|name| {
            pieces
                .iter()
                .any(|one| names::occurs(&one.text, &name.source))
        })
        .cloned()
        .collect();
    Some(Batch {
        tags: Tags::of([Tag::Untrusted]),
        pieces,
        context,
        names,
        retry,
    })
}

/// 收下一份应答。`sent` 是发出去的那一批的段号。没拿到应答（断线）的不要调它，重取同一批即可。
pub fn receive(
    job: &Job,
    kept: &mut Kept,
    sent: &[String],
    reply: &Reply,
) -> Result<Round, NotCurrent> {
    let batch = next(job, kept).ok_or(NotCurrent)?;
    if !batch.labels().eq(sent.iter().map(String::as_str)) {
        return Err(NotCurrent);
    }
    let items = match reply.end {
        End::Done => &reply.items[..],
        // 最后一条可能只写了半截。
        End::CutOff => &reply.items[..reply.items.len().saturating_sub(1)],
        End::Refused => &[],
    };
    // 多出没发过的段号，多半是拆了段；正常写完却缺了末尾的号，多半是并了段、后面往前挪了。
    // 两种都错了位，整批都不能认准。中间缺号的没挪位，只重发缺的。
    let given = |wanted: &String| items.iter().any(|(label, _)| label == wanted);
    let misaligned = items.iter().any(|(label, _)| !sent.contains(label))
        || (reply.end == End::Done && sent.last().is_some_and(|last| !given(last)));
    for label in sent {
        let mut given = items.iter().filter(|(one, _)| one == label);
        // 同一个号给了两次，不知道哪个对。
        let text = match (given.next(), given.next()) {
            (Some((_, text)), None) => Some(text.trim()).filter(|one| !one.is_empty()),
            _ => None,
        };
        let tried = kept.entry(label.clone()).or_insert(Tried {
            attempts: 0,
            text: None,
            misaligned: false,
        });
        tried.attempts += 1;
        // 这一次没给的，留着上一次的。
        if let Some(text) = text {
            tried.text = Some(text.to_owned());
            tried.misaligned = misaligned;
        }
    }
    let doubts = check::doubts(job, kept);
    let mut round = Round {
        accepted: Vec::new(),
        resend: Vec::new(),
        doubted: Vec::new(),
    };
    for label in sent {
        let found = &doubts[label.as_str()];
        if resends(found) && kept[label].attempts < ATTEMPTS {
            round.resend.push(label.clone());
            continue;
        }
        if !resends(found) {
            round.accepted.push(label.clone());
        }
        if !found.is_empty() {
            round.doubted.push((label.clone(), found.clone()));
        }
    }
    Ok(round)
}

/// 一段现在的样子。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub label: String,
    pub paragraph: u32,
    pub part: u32,
    pub translation: Option<String>,
    pub doubts: Vec<Doubt>,
}

impl Line {
    /// 有译文，而且没有会引起重发的疑问。只有专名的疑问可以算完成。
    pub fn complete(&self) -> bool {
        self.translation.is_some() && !resends(&self.doubts)
    }
}

/// 照原文先后的每一段。还没发的算漏。
pub fn report(job: &Job, kept: &Kept) -> Vec<Line> {
    let mut doubts = check::doubts(job, kept);
    job.pieces
        .iter()
        .map(|piece| Line {
            label: piece.label.clone(),
            paragraph: piece.paragraph,
            part: piece.part,
            translation: kept.get(&piece.label).and_then(|one| one.text.clone()),
            doubts: doubts
                .remove(piece.label.as_str())
                .unwrap_or_else(|| vec![Doubt::Missing]),
        })
        .collect()
}
