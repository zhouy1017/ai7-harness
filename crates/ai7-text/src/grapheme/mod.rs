//! 完整的字：按 Unicode 附录 29 的扩展字形簇切分，用打包在程序里的数据表，不问操作系统。

mod table;

use std::cmp::Ordering;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Class {
    Other,
    Cr,
    Lf,
    Control,
    Extend,
    Linker,
    Joiner,
    Regional,
    Prepend,
    Spacing,
    HangulL,
    HangulV,
    HangulT,
    HangulLv,
    HangulLvt,
    Picture,
    Consonant,
}

fn class(c: char) -> Class {
    let code = u32::from(c);
    match code {
        0x20..=0x7E | 0x3000..=0x3029 | 0x4E00..=0x9FFF => return Class::Other,
        0xAC00..=0xD7A3 if (code - 0xAC00).is_multiple_of(28) => return Class::HangulLv,
        0xAC00..=0xD7A3 => return Class::HangulLvt,
        _ => {}
    }
    table::TABLE
        .binary_search_by(|&(first, last, _)| {
            if last < code {
                Ordering::Less
            } else if first > code {
                Ordering::Greater
            } else {
                Ordering::Equal
            }
        })
        .map_or(Class::Other, |found| table::TABLE[found].2)
}

/// 依次给出每个完整的字。首尾相接，拼起来就是原文。
pub(crate) fn clusters(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || {
        let (one, after) = rest.split_at(first_len(rest));
        rest = after;
        (!one.is_empty()).then_some(one)
    })
}

fn first_len(text: &str) -> usize {
    let mut chars = text.char_indices();
    let Some((_, first)) = chars.next() else {
        return 0;
    };
    let mut before = class(first);
    // 已经连着的地区符号个数；表情后面只跟过附加符；辅音后面跟过连接符没有。
    let mut regional = usize::from(before == Class::Regional);
    let mut picture = before == Class::Picture;
    let mut consonant = (before == Class::Consonant).then_some(false);
    for (at, c) in chars {
        let now = class(c);
        let joined = match (before, now) {
            (Class::Cr, Class::Lf) => true,
            (Class::Cr | Class::Lf | Class::Control, _)
            | (_, Class::Cr | Class::Lf | Class::Control) => false,
            (
                Class::HangulL,
                Class::HangulL | Class::HangulV | Class::HangulLv | Class::HangulLvt,
            )
            | (Class::HangulLv | Class::HangulV, Class::HangulV | Class::HangulT)
            | (Class::HangulLvt | Class::HangulT, Class::HangulT)
            | (_, Class::Extend | Class::Linker | Class::Joiner | Class::Spacing)
            | (Class::Prepend, _) => true,
            (_, Class::Consonant) => consonant == Some(true),
            (Class::Joiner, Class::Picture) => picture,
            (Class::Regional, Class::Regional) => regional % 2 == 1,
            _ => false,
        };
        if !joined {
            return at;
        }
        regional = if now == Class::Regional {
            regional + 1
        } else {
            0
        };
        picture = match now {
            Class::Picture => true,
            Class::Extend | Class::Linker | Class::Joiner => picture,
            _ => false,
        };
        consonant = match now {
            Class::Consonant => Some(false),
            Class::Linker => consonant.map(|_| true),
            Class::Extend | Class::Joiner if c != '\u{200C}' => consonant,
            _ => None,
        };
        before = now;
    }
    text.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cut(text: &str) -> Vec<&str> {
        clusters(text).collect()
    }

    #[test]
    fn whole_characters_stay_whole() {
        assert_eq!(cut(""), Vec::<&str>::new());
        assert_eq!(cut("汉字，𠮷"), ["汉", "字", "，", "𠮷"]);
        assert_eq!(cut("e\u{301}a"), ["e\u{301}", "a"]);
        assert_eq!(cut("葛\u{E0100}城"), ["葛\u{E0100}", "城"]);
        assert_eq!(cut("👨‍👩‍👧好"), ["👨‍👩‍👧", "好"]);
        assert_eq!(cut("👍🏽👍"), ["👍🏽", "👍"]);
        assert_eq!(cut("🇨🇳🇫🇷🇨"), ["🇨🇳", "🇫🇷", "🇨"]);
        assert_eq!(cut("\r\n\n"), ["\r\n", "\n"]);
        assert_eq!(cut("각\u{11A8}가"), ["각\u{11A8}", "가"]);
        assert_eq!(cut("\u{915}\u{94D}\u{937}"), ["\u{915}\u{94D}\u{937}"]);
    }

    /// 官方全套样例不进仓库，换 Unicode 版本时按 `unicode/make_table.py` 里写的跑一次。
    #[test]
    #[ignore = "要先下载官方样例"]
    fn official_break_test() {
        let path = std::env::var("AI7_GRAPHEME_TEST").unwrap();
        let mut cases = 0;
        for line in std::fs::read_to_string(path).unwrap().lines() {
            let line = line.split('#').next().unwrap().trim();
            if line.is_empty() {
                continue;
            }
            let expected: Vec<String> = line
                .split('÷')
                .map(|part| {
                    part.split('×')
                        .map(str::trim)
                        .filter(|code| !code.is_empty())
                        .map(|code| char::from_u32(u32::from_str_radix(code, 16).unwrap()).unwrap())
                        .collect()
                })
                .filter(|part: &String| !part.is_empty())
                .collect();
            assert_eq!(cut(&expected.concat()), expected, "{line}");
            cases += 1;
        }
        assert!(cases > 700, "只读到 {cases} 条");
    }
}
