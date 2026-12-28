//! 怎么切块、怎么分窗、哪几章先放行。
//!
//! 全部由程序算：只收普通值，不碰数据库、网络、模型和时钟，同样的输入永远同样的输出。
//! 这里不发请求、不落库，也不判复用。
//!
//! - [`chunk`]：细查怎么切块，和发现归哪一块（[`Block::claim`]）。
//! - [`plan`]：通读怎么分窗；[`account`]：应答对章，截断以后从哪里接。
//! - [`work`] 和 [`remaining`]：五种审阅范围各要做哪些。通读按窗口记账：[`plan_reading`] 只分要整章读和
//!   要补的文字，[`by_window`] 把分好的窗口记回清单。
//! - [`release`]：哪几章的细查现在可以放行。
//! - [`sample`]：定审阅标准时抽哪几段。
//!
//! 字数一律是去掉段首空白以后的字符数（[`count`]）。数值都在 `tuning.rs`，是初值。

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    position::Position,
};
use ai7_text::{TextRange, sentences};

mod chunk;
mod effort;
mod read;
mod release;
mod sample;
mod scope;
mod tuning;

pub use chunk::{Block, Claimed, Owned, chunk};
pub use read::{
    Calibration, Ending, Limits, Next, NoRoom, Part, Route, Tally, Window, account, plan,
    plan_reading,
};
pub use release::{ChapterGate, Gate, release};
pub use sample::{Sample, sample};
pub use scope::{
    BookStep, Changes, ChapterCounts, Grade, Reading, ReadingMode, Resume, Scope, Work, by_window,
    remaining, work,
};

/// 一段是什么。场景分隔和小标题处优先断开。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Body,
    /// 章名、小标题。
    Heading,
    /// 场景分隔。
    Divider,
}

#[derive(Debug, Clone, Copy)]
pub struct Paragraph<'a> {
    pub id: ParagraphId,
    pub role: Role,
    pub text: &'a str,
}

/// 一章，按稿件先后给。第一章以前的内容 `id` 是空的。
#[derive(Debug, Clone)]
pub struct Chapter<'a> {
    pub id: Option<ChapterId>,
    /// 第几卷、第几部。没有分卷就是空的。
    pub volume: Option<u32>,
    pub paragraphs: Vec<Paragraph<'a>>,
}

/// 字数：去掉段首空白以后的字符数。
pub fn count(text: &str) -> u32 {
    size(text.trim_start())
}

fn size(text: &str) -> u32 {
    u32::try_from(text.chars().count()).unwrap_or(u32::MAX)
}

/// 段里的一片有多少字；段首的那一片不算段首空白。
fn piece_chars(text: &str, at: TextRange) -> u32 {
    let piece = at.slice(text).unwrap_or_default();
    if at.start == 0 {
        count(piece)
    } else {
        size(piece)
    }
}

/// 从头到尾首尾相接的各片，连同文字。走一遍就够，长段也不用每片从头数。
fn contiguous<'a>(
    text: &'a str,
    ranges: impl IntoIterator<Item = TextRange> + 'a,
) -> impl Iterator<Item = (TextRange, &'a str)> + 'a {
    let mut rest = text;
    ranges.into_iter().map(move |range| {
        let mut left = range.end - range.start;
        let end = rest
            .char_indices()
            .find(|&(_, c)| {
                let done = left == 0;
                left = left.saturating_sub(c.len_utf16() as u32);
                done
            })
            .map_or(rest.len(), |(at, _)| at);
        let (piece, after) = rest.split_at(end);
        rest = after;
        (range, piece)
    })
}

/// 整段这一片。
fn whole(text: &str) -> TextRange {
    TextRange::new(0, ai7_text::utf16_len(text))
}

/// 一段太长时在句界切成几片，每片不超过 `most` 字；单单一句就超过的独占一片，不切句子。
/// 装得下的整段就是一片。
fn cut(text: &str, most: u32, over: u32) -> Vec<TextRange> {
    if count(text) <= over {
        return vec![whole(text)];
    }
    let mut pieces: Vec<TextRange> = Vec::new();
    let mut held = 0;
    for (one, words) in contiguous(text, sentences(text)) {
        let chars = if one.start == 0 {
            count(words)
        } else {
            size(words)
        };
        match pieces.last_mut() {
            Some(last) if held + chars <= most => {
                last.end = one.end;
                held += chars;
            }
            _ => {
                pieces.push(one);
                held = chars;
            }
        }
    }
    pieces
}

fn position(paragraph: ParagraphId, at: TextRange) -> Position {
    Position {
        paragraph,
        start: at.start,
        end: at.end,
    }
}
