//! 段内位置：UTF-16 码元的左闭右开区间。

use std::{fmt, ops::Range};

use crate::grapheme;

/// 段内的一段文字，`start..end`，按 UTF-16 码元数。段号由调用方带着。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TextRange {
    pub start: u32,
    pub end: u32,
}

/// 位置不能用。几种毛病都有时报最前面的一种。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PositionError {
    /// 起点在终点后面。
    Reversed,
    /// 超出这一段的末尾。
    OutOfBounds,
    /// 起点或终点切开了一个代理对。
    SplitsSurrogate,
}

impl PositionError {
    /// 稳定的错误码，和前端 `web/src/text/position.ts` 的一致。
    pub fn code(self) -> &'static str {
        match self {
            Self::Reversed => "reversed",
            Self::OutOfBounds => "out_of_bounds",
            Self::SplitsSurrogate => "splits_surrogate",
        }
    }
}

impl fmt::Display for PositionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for PositionError {}

impl TextRange {
    pub fn new(start: u32, end: u32) -> Self {
        Self { start, end }
    }

    pub fn is_empty(self) -> bool {
        self.start == self.end
    }

    /// 这段位置上的文字。位置不合法就报错，不自动修正。编辑操作用它核对。
    pub fn slice(self, text: &str) -> Result<&str, PositionError> {
        self.bytes(text).map(|bytes| &text[bytes])
    }

    /// 标记和引文用的位置：先按 [`slice`](Self::slice) 核对，落在组合字符中间的再扩到完整的字。
    ///
    /// 空区间不选中文字，仍是空的，只挪到那个字的末尾。
    pub fn expand(self, text: &str) -> Result<Self, PositionError> {
        self.bytes(text)?;
        let mut wide = self;
        for one in clusters(text) {
            if one.start >= self.end {
                break;
            }
            if one.start < self.start && self.start < one.end {
                wide.start = one.start;
            }
            if self.end < one.end {
                wide.end = one.end;
            }
        }
        if self.is_empty() {
            wide.start = wide.end;
        }
        Ok(wide)
    }

    fn bytes(self, text: &str) -> Result<Range<usize>, PositionError> {
        if self.start > self.end {
            return Err(PositionError::Reversed);
        }
        let (mut start, mut end) = (None, None);
        let mut at = 0;
        for (byte, c) in text.char_indices() {
            if at == self.start {
                start = Some(byte);
            }
            if at == self.end {
                end = Some(byte);
            }
            at += c.len_utf16() as u32;
        }
        if self.end > at {
            return Err(PositionError::OutOfBounds);
        }
        if at == self.start {
            start = Some(text.len());
        }
        if at == self.end {
            end = Some(text.len());
        }
        match (start, end) {
            (Some(start), Some(end)) => Ok(start..end),
            _ => Err(PositionError::SplitsSurrogate),
        }
    }
}

/// 一段文字有多少个 UTF-16 码元。
pub fn utf16_len(text: &str) -> u32 {
    text.chars().map(|c| c.len_utf16() as u32).sum()
}

/// 依次给出每个完整的字的位置。旧库按“字”计的位置用它换算。
pub fn clusters(text: &str) -> impl Iterator<Item = TextRange> {
    let mut at = 0;
    grapheme::clusters(text).map(move |one| {
        let start = at;
        at += utf16_len(one);
        TextRange::new(start, at)
    })
}

/// 把同一段文字里的许多字节位置换成 UTF-16 位置。
pub(crate) struct Units(Vec<u32>);

impl Units {
    pub(crate) fn new(text: &str) -> Self {
        let mut table = vec![0; text.len() + 1];
        let mut at = 0;
        for (byte, c) in text.char_indices() {
            table[byte] = at;
            at += c.len_utf16() as u32;
        }
        table[text.len()] = at;
        Self(table)
    }

    /// 两端都必须是字符边界。
    pub(crate) fn range(&self, bytes: Range<usize>) -> TextRange {
        TextRange::new(self.0[bytes.start], self.0[bytes.end])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(start: u32, end: u32) -> TextRange {
        TextRange::new(start, end)
    }

    #[test]
    fn illegal_positions_are_refused_not_repaired() {
        let text = "甲𠮷乙";
        assert_eq!(range(0, 4).slice(text), Ok(text));
        assert_eq!(range(1, 3).slice(text), Ok("𠮷"));
        assert_eq!(range(4, 4).slice(text), Ok(""));
        assert_eq!(range(3, 1).slice(text), Err(PositionError::Reversed));
        assert_eq!(range(9, 7).slice(text), Err(PositionError::Reversed));
        assert_eq!(range(2, 5).slice(text), Err(PositionError::OutOfBounds));
        assert_eq!(range(2, 4).slice(text), Err(PositionError::SplitsSurrogate));
        assert_eq!(range(0, 2).slice(text), Err(PositionError::SplitsSurrogate));
        assert_eq!(range(2, 2).slice(text), Err(PositionError::SplitsSurrogate));
        assert_eq!(range(0, 0).slice(""), Ok(""));
        assert_eq!(range(0, 1).slice(""), Err(PositionError::OutOfBounds));
        assert_eq!(
            range(2, 4).expand(text),
            Err(PositionError::SplitsSurrogate)
        );
    }

    #[test]
    fn a_range_inside_a_character_grows_to_the_whole_character() {
        let text = "ae\u{301}b👨‍👩‍👧。";
        assert_eq!(range(1, 2).expand(text), Ok(range(1, 3)));
        assert_eq!(range(2, 3).expand(text), Ok(range(1, 3)));
        assert_eq!(range(2, 6).expand(text), Ok(range(1, 12)));
        assert_eq!(range(0, 4).expand(text), Ok(range(0, 4)));
        assert_eq!(range(0, 13).expand(text), Ok(range(0, 13)));
        // 空区间不会变成选中文字。
        assert_eq!(range(2, 2).expand(text), Ok(range(3, 3)));
        assert_eq!(range(3, 3).expand(text), Ok(range(3, 3)));
        assert_eq!(range(13, 13).expand(text), Ok(range(13, 13)));
    }

    #[test]
    fn characters_cover_the_text_without_gaps() {
        let text = "e\u{301}𠮷🇨🇳";
        let all: Vec<_> = clusters(text).collect();
        assert_eq!(all, [range(0, 2), range(2, 4), range(4, 8)]);
        assert_eq!(utf16_len(text), 8);
    }
}
