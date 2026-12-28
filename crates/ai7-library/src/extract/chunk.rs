//! 切块。边界只看它前后一小段的内容，所以改了一处只影响附近的块。

use std::{cmp::Reverse, collections::VecDeque};

use ai7_store::digest::{Digest, Hash};

use super::{Extracted, Places, Span, tuning};

/// 检索用的一块。全部块的 `text` 首尾相接就是 [`Extracted::body`]。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chunk {
    /// 由内容算出。同一版资料里的各个出现处用 `span` 区分。
    pub id: String,
    pub digest: Hash,
    pub text: String,
    /// 首尾两处的位置，包含段间换行。
    pub span: Option<Span>,
}

/// 可以下刀的地方（切在第几个字之前），越大越好：段末 3、句末 2、逗号 1。
type Cut = (usize, (u8, u64));

fn scatter(text: &[char], at: usize) -> u64 {
    let from = at.saturating_sub(24);
    text[from..at]
        .iter()
        .fold(0xcbf2_9ce4_8422_2325, |hash, &c| {
            (hash ^ u64::from(u32::from(c))).wrapping_mul(0x0000_0100_0000_01b3)
        })
}

fn level(text: &[char], at: usize) -> u8 {
    let (before, after) = (text[at - 1], text[at]);
    match before {
        '\n' => 3,
        _ if after == '\n' => 0,
        '。' | '！' | '？' | '；' | '…'
            if !matches!(
                after,
                '”' | '’' | '」' | '』' | '）' | '。' | '！' | '？' | '…'
            ) =>
        {
            2
        }
        '”' | '’' | '」' | '』' | '）'
            if at >= 2 && matches!(text[at - 2], '。' | '！' | '？' | '…') =>
        {
            2
        }
        '.' | '!' | '?' | ';' if after.is_whitespace() => 2,
        '，' | '、' | ',' | '：' => 1,
        _ => 0,
    }
}

fn boundaries(text: &[char]) -> Vec<usize> {
    let cuts: Vec<Cut> = (1..text.len())
        .filter_map(|at| {
            let level = level(text, at);
            (level > 0).then(|| (at, (level, scatter(text, at))))
        })
        .collect();
    // 前后各 CHUNK_MIN 个字里数它最好的，才是边界。滑动窗口取最大。
    let mut chosen = Vec::new();
    let mut window: VecDeque<usize> = VecDeque::new();
    let mut next = 0;
    for (mine, &(at, score)) in cuts.iter().enumerate() {
        while next < cuts.len() && cuts[next].0 < at + tuning::CHUNK_MIN {
            while window.back().is_some_and(|&b| cuts[b].1 < cuts[next].1) {
                window.pop_back();
            }
            window.push_back(next);
            next += 1;
        }
        while window
            .front()
            .is_some_and(|&f| cuts[f].0 + tuning::CHUNK_MIN <= at)
        {
            window.pop_front();
        }
        if window.front() == Some(&mine)
            || window
                .front()
                .is_some_and(|&f| cuts[f].1 == score && f >= mine)
        {
            chosen.push(at);
        }
    }
    // 开头不足下限的不算。
    chosen.retain(|&at| at >= tuning::CHUNK_MIN);
    if chosen
        .last()
        .is_some_and(|&at| text.len() - at < tuning::CHUNK_MIN)
    {
        chosen.pop();
    }
    chosen.push(text.len());
    // 太长的再从中间挑最好的一刀，直到每块不超过上限。
    let mut all = Vec::new();
    let mut from = 0;
    for to in chosen {
        split(text, from, to, &mut all);
        from = to;
    }
    all
}

fn split(text: &[char], mut from: usize, to: usize, out: &mut Vec<usize>) {
    while to - from > tuning::CHUNK_MAX {
        let length = to - from;
        let rest = length.div_ceil(tuning::CHUNK_MAX) - 1;
        let low = from + tuning::CHUNK_MIN.max(length - rest * tuning::CHUNK_MAX);
        let high = from + tuning::CHUNK_MAX.min(length - rest * tuning::CHUNK_MIN);
        // 501–599 个字必须拆开，又不够两块各 300。只在这时均分到下限以下。
        let middle = from + length / 2;
        let at = (low..=high)
            .max_by_key(|&at| {
                (
                    level(text, at),
                    scatter(text, at),
                    Reverse(at.abs_diff(middle)),
                )
            })
            .unwrap_or(middle);
        out.push(at);
        from = at;
    }
    if to > from {
        out.push(to);
    }
}

pub fn chunks(of: &Extracted) -> Vec<Chunk> {
    let text: Vec<char> = of.body().chars().collect();
    if text.is_empty() {
        return Vec::new();
    }
    let places = Places::new(of);
    let mut from = 0;
    boundaries(&text)
        .into_iter()
        .map(|to| {
            let piece: String = text[from..to].iter().collect();
            let digest = Digest::default().text(&piece).done();
            let chunk = Chunk {
                id: digest.iter().map(|b| format!("{b:02x}")).collect(),
                digest,
                text: piece,
                span: places.span(from, to),
            };
            from = to;
            chunk
        })
        .collect()
}
