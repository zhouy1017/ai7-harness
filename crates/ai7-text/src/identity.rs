//! 编辑时拆段、并段的段号去向，和段落指纹。规则写在包文档里。

use crate::{PositionError, TextRange, utf16_len};

/// 接缝的哪一边。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Half {
    Front,
    Rear,
}

/// 一道接缝：一段从这里拆成两段，或者两段在这里并成一段。
///
/// 拆和并互为逆操作，用同一个值记。撤销时拿原来记下的这一个反着用，不要重新计算；
/// `kept` 那一边用回留下的号，另一边用回当时新发（拆）或停用（并）的号。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Seam {
    /// 接缝在整段里的位置，也就是前半的长度。
    pub at: u32,
    /// 整段的号归哪一半。
    pub kept: Half,
}

impl Seam {
    /// 在 `at` 处拆开一段。位置落在组合字符中间时挪到那个字的末尾。
    pub fn split(text: &str, at: u32) -> Result<Self, PositionError> {
        let at = TextRange::new(at, at).expand(text)?.end;
        let front = TextRange::new(0, at).slice(text)?;
        let rear = TextRange::new(at, utf16_len(text)).slice(text)?;
        Ok(Self::between(front, rear))
    }

    /// 把前后两段并成一段，文字直接相接，中间不加东西。
    pub fn merge(front: &str, rear: &str) -> Self {
        Self::between(front, rear)
    }

    fn between(front: &str, rear: &str) -> Self {
        let rear_only = front.trim().is_empty() && !rear.trim().is_empty();
        Self {
            at: utf16_len(front),
            kept: if rear_only { Half::Rear } else { Half::Front },
        }
    }

    /// 整段里的位置换到半段里。跨过接缝的没有去处，返回 `None`。空区间正好在接缝上时归前半。
    pub fn to_half(self, whole: TextRange) -> Option<(Half, TextRange)> {
        if whole.end <= self.at {
            Some((Half::Front, whole))
        } else if whole.start >= self.at {
            let range = TextRange::new(whole.start - self.at, whole.end - self.at);
            Some((Half::Rear, range))
        } else {
            None
        }
    }

    /// 半段里的位置换到整段里。
    pub fn to_whole(self, half: Half, range: TextRange) -> TextRange {
        match half {
            Half::Front => range,
            Half::Rear => TextRange::new(range.start + self.at, range.end + self.at),
        }
    }
}

/// 段落的内容标记，用来判断文字变了没有。逐字计算，差一个空格也不同。
///
/// 算法是 128 位 FNV-1a，写死在这里，可以存库。只防碰巧，不防有意伪造。
pub fn fingerprint(text: &str) -> u128 {
    const BASIS: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    const PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;
    text.bytes().fold(BASIS, |hash, byte| {
        (hash ^ u128::from(byte)).wrapping_mul(PRIME)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(start: u32, end: u32) -> TextRange {
        TextRange::new(start, end)
    }

    #[test]
    fn the_number_follows_the_text() {
        let kept = |at| Seam::split("　　正文𠮷", at).map(|seam| seam.kept);
        assert_eq!(kept(3), Ok(Half::Front));
        assert_eq!(kept(6), Ok(Half::Front));
        // 在段首回车：前半没有字，号跟着正文走。
        assert_eq!(kept(0), Ok(Half::Rear));
        assert_eq!(kept(2), Ok(Half::Rear));
        assert_eq!(kept(5), Err(PositionError::SplitsSurrogate));
        assert_eq!(kept(7), Err(PositionError::OutOfBounds));
        assert_eq!(Seam::split("", 0).unwrap().kept, Half::Front);
        assert_eq!(Seam::split("e\u{301}a", 1).unwrap().at, 2);
        assert_eq!(Seam::merge("前", "后").kept, Half::Front);
        assert_eq!(Seam::merge("", "后").kept, Half::Rear);
        assert_eq!(Seam::merge("前", "").kept, Half::Front);
    }

    #[test]
    fn merging_then_undoing_gives_back_numbers_and_positions() {
        let (front, rear) = ("𠮷田来了。", "他没有说话。");
        let seam = Seam::merge(front, rear);
        let whole = format!("{front}{rear}");
        let mark = range(1, 3);
        let moved = seam.to_whole(Half::Rear, mark);
        assert_eq!(moved.slice(&whole), Ok("没有"));
        assert_eq!(seam.to_half(moved), Some((Half::Rear, mark)));
        assert_eq!(Seam::split(&whole, seam.at), Ok(seam));
        assert_eq!(seam.to_half(range(5, 7)), None);
        assert_eq!(seam.to_half(range(6, 6)), Some((Half::Front, range(6, 6))));
        // 段首的空段并进来再撤销，留下的仍是正文那个号。
        let blank = Seam::merge("", rear);
        assert_eq!(blank.kept, Half::Rear);
        assert_eq!(Seam::split(rear, blank.at), Ok(blank));
    }

    #[test]
    fn fingerprints_never_change_between_builds() {
        assert_eq!(fingerprint(""), 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d);
        assert_eq!(fingerprint("a"), 0xd228_cb69_6f1a_8caf_7891_2b70_4e4a_8964);
        assert_ne!(fingerprint("他说。"), fingerprint("他说。 "));
    }
}
