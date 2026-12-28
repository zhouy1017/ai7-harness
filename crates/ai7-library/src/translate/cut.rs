//! 切段编号。超长的段按句再切，记子编号。

use super::{Piece, tuning::PIECE_CHARS};

/// 段号按原文的第几段记（从 1 起），空段占号不出段。
pub(super) fn cut(paragraphs: &[&str]) -> Vec<Piece> {
    let mut pieces = Vec::new();
    for (paragraph, text) in (1u32..).zip(paragraphs) {
        if text.trim().is_empty() {
            continue;
        }
        let parts = pack(text);
        let whole = parts.len() == 1;
        for (part, one) in (1u32..).zip(parts) {
            pieces.push(Piece {
                label: if whole {
                    paragraph.to_string()
                } else {
                    format!("{paragraph}.{part}")
                },
                paragraph,
                part: if whole { 0 } else { part },
                text: one.to_owned(),
            });
        }
    }
    pieces
}

/// 句末的位置。分句规则不认半角句点，外文资料要靠它，另加上“点后空格”。
fn breaks(text: &str) -> Vec<usize> {
    let mut at = 0;
    let mut found: Vec<usize> = ai7_text::sentences(text)
        .into_iter()
        .filter_map(|one| one.slice(text).ok())
        .map(|one| {
            at += one.len();
            at
        })
        .collect();
    found.extend(text.match_indices(". ").map(|(at, dot)| at + dot.len()));
    found.push(text.len());
    found.sort_unstable();
    found.dedup();
    found
}

/// 把一段切成每块不超过上限的几块，首尾相接，拼起来就是原文。
fn pack(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let breaks = breaks(text);
    let mut start = 0;
    while start < text.len() {
        let rest = &text[start..];
        let Some((limit, _)) = rest.char_indices().nth(PIECE_CHARS) else {
            parts.push(rest);
            break;
        };
        let end = breaks
            .iter()
            .rev()
            .copied()
            .find(|&one| one > start && one <= start + limit)
            // 一句就超长的：退到空格，再不行硬切。
            .or_else(|| {
                rest[..limit]
                    .char_indices()
                    .rev()
                    .find(|(_, one)| one.is_whitespace())
                    .map(|(at, one)| start + at + one.len_utf8())
            })
            .unwrap_or(start + limit);
        parts.push(&text[start..end]);
        start = end;
    }
    parts
}
