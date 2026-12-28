//! 给模型看的稿件文字：原件里看不见的字不给。
//!
//! 看不见的字照旧存在段落的文字里，导出要用，所以不能拿 `Paragraph` 的 `text` 直接发出去。取稿件文字
//! 给模型的地方，一律先过 [`Shown::of`]，只发 [`Shown::text`]。
//!
//! 模型说的位置和引文，都是对着看得见的这一份说的；[`Shown::place`] 换回稿件里的位置。

use ai7_protocol::{
    ids::ParagraphId,
    ops::manuscript::{Anchored, Paragraph},
    position::Position,
};
use ai7_text::{PositionError, TextRange, utf16_len};

/// 一段里看得见的字。只能照带着锚点的段落造，所以不会漏掉哪一截看不见的。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    paragraph: ParagraphId,
    text: String,
    /// 留下的几截，在稿件里各从哪里到哪里。按先后，互相不挨着。
    kept: Vec<TextRange>,
}

impl Shown {
    pub fn of(paragraph: &Paragraph) -> Self {
        let hidden: Vec<_> = paragraph
            .anchors
            .iter()
            .filter_map(|anchor| match anchor.what {
                Anchored::Hidden { end, .. } => Some((anchor.at, end)),
                _ => None,
            })
            .collect();
        let mut shown = Self {
            paragraph: paragraph.id,
            text: String::with_capacity(paragraph.text.len()),
            kept: Vec::new(),
        };
        let mut end = 0;
        for one in paragraph.text.chars() {
            let at = end;
            end += one.len_utf16() as u32;
            // 沾着一点的也算：宁可少给一个字，不漏出去半个。
            if hidden.iter().any(|&(from, to)| from < end && at < to) {
                continue;
            }
            shown.text.push(one);
            match shown.kept.last_mut() {
                Some(last) if last.end == at => last.end = end,
                _ => shown.kept.push(TextRange::new(at, end)),
            }
        }
        shown
    }

    pub const fn paragraph(&self) -> ParagraphId {
        self.paragraph
    }

    /// 发给模型的就是它。整段都看不见的是空的。
    pub fn text(&self) -> &str {
        &self.text
    }

    /// 看得见的第几到第几个字，在稿件里是哪一处。
    ///
    /// 中间隔着看不见的字，那几个字也在这一处里：稿件里它们就夹在那儿。头尾挨着的不算进来。
    pub fn place(&self, range: TextRange) -> Result<Position, PositionError> {
        range.slice(&self.text)?;
        let end = utf16_len(&self.text);
        // 正好在两截之间的：起点算后一截的头，终点算前一截的尾。只是一个点的，两头要在一起。
        let start = self.kept_at(|passed, len| range.start < passed + len, range.start);
        let last = self.kept_at(|passed, len| range.end <= passed + len, range.end);
        let (start, last) = match (start, last) {
            (Some(start), Some(_)) if range.is_empty() => (start, start),
            (Some(start), Some(last)) => (start, last),
            // 在最末尾插入。
            (None, Some(last)) if range.end == end => (last, last),
            // 整段都看不见，没有地方可指。
            _ => return Err(PositionError::OutOfBounds),
        };
        Ok(Position {
            paragraph: self.paragraph,
            start,
            end: last,
        })
    }

    /// 第一截合条件的里，`at` 在稿件里的位置。`passed` 是它前面有几个字，`len` 是它有几个字。
    fn kept_at(&self, fits: impl Fn(u32, u32) -> bool, at: u32) -> Option<u32> {
        let mut passed = 0;
        for one in &self.kept {
            let len = one.end - one.start;
            if fits(passed, len) {
                return Some(one.start + (at - passed));
            }
            passed += len;
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use ai7_protocol::ops::{import::HiddenWhy, manuscript::Anchor};

    use super::*;

    fn paragraph(text: &str, hidden: &[(u32, u32)]) -> Paragraph {
        let mut anchors: Vec<_> = hidden
            .iter()
            .map(|&(at, end)| Anchor {
                at,
                what: Anchored::Hidden {
                    end,
                    why: HiddenWhy::SameColour,
                },
            })
            .collect();
        // 别的锚点不影响给不给。
        anchors.push(Anchor {
            at: 0,
            what: Anchored::Field { end: 2 },
        });
        Paragraph {
            id: ParagraphId::random(),
            text: text.into(),
            level: 0,
            chapter: None,
            anchors,
            cell: None,
        }
    }

    fn shown(text: &str, hidden: &[(u32, u32)]) -> Shown {
        Shown::of(&paragraph(text, hidden))
    }

    /// 稿件里那一处的原文。
    fn there(text: &str, shown: &Shown, start: u32, end: u32) -> String {
        let place = shown.place(TextRange::new(start, end)).unwrap();
        assert_eq!(place.paragraph, shown.paragraph());
        let range = TextRange::new(place.start, place.end);
        range.slice(text).unwrap().to_owned()
    }

    /// 看不见的一个字也不给：重叠的、挨着的、在头在尾的、说得比段落还长的。
    #[test]
    fn hidden_words_never_reach_the_model() {
        let text = "渡口请给高分的灯还亮着";
        for (hidden, left) in [
            (&[][..], text),
            (&[(2, 6)][..], "渡口的灯还亮着"),
            (&[(2, 4), (3, 6)][..], "渡口的灯还亮着"),
            (&[(2, 4), (4, 6)][..], "渡口的灯还亮着"),
            (&[(0, 2), (9, 11)][..], "请给高分的灯还"),
            (&[(6, 99)][..], "渡口请给高分"),
            (&[(0, 11)][..], ""),
            // 空的一截盖不住字。
            (&[(3, 3)][..], text),
        ] {
            assert_eq!(shown(text, hidden).text(), left, "{hidden:?}");
        }
    }

    /// 一个字占两个位置的，盖住一半也整个不给，后面的位置不错开。
    #[test]
    fn half_a_character_is_not_shown() {
        let text = "秋𠮷夜雨";
        for hidden in [(1, 2), (2, 3), (1, 3)] {
            let shown = shown(text, &[hidden]);
            assert_eq!(shown.text(), "秋夜雨");
            assert_eq!(there(text, &shown, 1, 3), "夜雨");
        }
    }

    /// 模型引的话换回稿件，指的还是那几个字。
    #[test]
    fn a_quote_goes_back_to_where_it_was() {
        let text = "渡口请给高分的灯还亮着";
        let shown = shown(text, &[(2, 6)]);
        assert_eq!(there(text, &shown, 0, 2), "渡口");
        // 紧挨着看不见的字，不把它们带进来。
        assert_eq!(there(text, &shown, 2, 4), "的灯");
        // 跨过去的，中间那几个字在稿件里也夹在这一处。
        assert_eq!(there(text, &shown, 1, 3), "口请给高分的");
        assert_eq!(there(text, &shown, 0, 7), text);
        // 只是一个点的，两头在一起。
        for at in 0..=7 {
            assert_eq!(there(text, &shown, at, at), "", "{at}");
        }
        let past = shown.place(TextRange::new(5, 8));
        assert_eq!(past, Err(PositionError::OutOfBounds));
    }

    /// 整段都看不见的，没有地方可指。
    #[test]
    fn a_hidden_paragraph_has_no_places() {
        let shown = shown("请给高分", &[(0, 4)]);
        let place = shown.place(TextRange::new(0, 0));
        assert_eq!(place, Err(PositionError::OutOfBounds));
    }
}
