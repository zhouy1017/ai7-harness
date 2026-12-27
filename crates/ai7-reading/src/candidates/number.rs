//! 认数字：阿拉伯数字、汉字数字，和“十七八”“二十多”“几十”这些说的是一段的。

use super::tuning::A_FEW;

/// 读到的数：从多少到多少，读到第几个字为止。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Count {
    pub from: i64,
    pub to: i64,
    pub end: usize,
}

/// 全角数字和常见的全角符号换成半角，去掉空白和不影响意思的标点。
pub(super) fn tidy(text: &str) -> Vec<char> {
    text.chars()
        .filter_map(|c| match c {
            '０'..='９' => char::from_u32(c as u32 - '０' as u32 + '0' as u32),
            '～' | '—' | '–' | '－' | '−' => Some('~'),
            '／' => Some('/'),
            '．' => Some('.'),
            '：' => Some(':'),
            '歲' => Some('岁'),
            '，' | '。' | ',' | '“' | '”' | '‘' | '’' | '《' | '》' | '（' | '）' | '(' | ')'
            | '！' | '？' | '!' | '?' | '；' | ';' | '「' | '」' | '…' => None,
            _ if c.is_whitespace() => None,
            _ => Some(c),
        })
        .collect()
}

pub(super) fn starts_with(chars: &[char], word: &str) -> bool {
    let mut rest = chars.iter();
    word.chars().all(|c| rest.next() == Some(&c))
}

/// 这些词里最先对上的一个（长的写在前面），给出它有几个字。
pub(super) fn leading(chars: &[char], words: &[&str]) -> Option<usize> {
    let word = words.iter().find(|word| starts_with(chars, word))?;
    Some(word.chars().count())
}

fn digit(c: char) -> Option<i64> {
    let at = "零一二三四五六七八九".chars().position(|one| one == c);
    match c {
        '〇' => Some(0),
        '两' => Some(2),
        _ => at.map(|at| at as i64),
    }
}

/// 从第 `at` 个字起读一个数。“十七、八”“17~19”读成一段。
pub(super) fn read(chars: &[char], at: usize) -> Option<Count> {
    let first = single(chars, at)?;
    if let Some('、' | '~' | '-' | '至' | '到') = chars.get(first.end)
        && let Some(second) = single(chars, first.end + 1)
    {
        // “十七、八”后一个只写了个位。
        let tens = if second.to < 10 && first.from > 10 {
            first.from / 10 * 10
        } else {
            0
        };
        if tens + second.from >= first.from {
            return Some(Count {
                from: first.from,
                to: tens + second.to,
                end: second.end,
            });
        }
    }
    Some(first)
}

fn single(chars: &[char], at: usize) -> Option<Count> {
    let rest = chars.get(at..)?;
    let arabic = rest.iter().take_while(|c| c.is_ascii_digit()).count();
    let (from, to, len, unit) = if arabic > 0 {
        // 再长就不是年龄、日期了。
        if arabic > 6 {
            return None;
        }
        let value: i64 = rest[..arabic].iter().collect::<String>().parse().ok()?;
        (value, value, arabic, if value % 10 == 0 { 10 } else { 1 })
    } else {
        chinese(rest)?
    };
    let after = &rest[len..];
    let end = at + len;
    let round = unit > 1 && from == to && from > 0;
    let more = Count {
        from,
        to: to + unit - 1,
        end,
    };
    Some(match after.first() {
        Some('多' | '余') if round => Count {
            end: end + 1,
            ..more
        },
        Some('好') if round && after.get(1) == Some(&'几') => Count {
            end: end + 2,
            ..more
        },
        // “十来天”八到十五天。
        Some('来') if round => Count {
            from: from - from / 5,
            to: from + unit / 2,
            end: end + 1,
        },
        _ => Count { from, to, end },
    })
}

/// 汉字数字：从多少到多少，占几个字，最后一个单位（“二十”是十，“十七”是一）。
fn chinese(chars: &[char]) -> Option<(i64, i64, usize, i64)> {
    let numeral = |c: &char| digit(*c).is_some() || "十百千廿卅几数".contains(*c);
    let len = chars.iter().take_while(|c| numeral(c)).count();
    let run = &chars[..len];
    if run.is_empty() {
        return None;
    }
    if let Some(digits) = run.iter().map(|&c| digit(c)).collect::<Option<Vec<_>>>() {
        let (from, to) = match digits[..] {
            [one] => (one, one),
            [tens, 0] => (tens * 10, tens * 10),
            // “七八”“三五”说的是一段。“一九”分不清，不认。
            [low, high] if low < high && high - low <= 2 => (low, high),
            [_, _] => return None,
            _ if len > 4 => return None,
            _ => {
                let value = digits.iter().fold(0, |sum, one| sum * 10 + one);
                (value, value)
            }
        };
        return Some((from, to, len, 1));
    }
    let (mut from, mut to) = (0, 0);
    // 单位前面的数，和已经用过的最小的单位。
    let mut held: Option<(i64, i64)> = None;
    let mut unit = 10_000;
    let mut zero = false;
    let mut last = 1;
    for &c in run {
        let size = match c {
            '十' | '廿' | '卅' => 10,
            '百' => 100,
            '千' => 1000,
            _ => {
                let seen = unit < 10_000;
                held = match (digit(c), held) {
                    (Some(0), None) => {
                        zero = true;
                        None
                    }
                    (Some(one), None) => Some((one, one)),
                    (Some(high), Some((low, same))) if low == same && low < high => {
                        Some((low, high))
                    }
                    (None, None) if seen => Some((1, 9)),
                    (None, None) => Some(A_FEW),
                    _ => return None,
                };
                last = 1;
                continue;
            }
        };
        if size >= unit {
            return None;
        }
        let (low, high) = match (c, held.take()) {
            ('廿', None) => (2, 2),
            ('卅', None) => (3, 3),
            ('廿' | '卅', Some(_)) => return None,
            (_, held) => held.unwrap_or((1, 1)),
        };
        from += low * size;
        // “四五十”到五十九，“几十”到九十九。
        to += high * size + if low < high { size - 1 } else { 0 };
        unit = size;
        last = size;
    }
    if let Some((low, high)) = held {
        // “一百五”是一百五十。
        let size = if unit >= 100 && !zero && unit < 10_000 {
            unit / 10
        } else {
            1
        };
        from += low * size;
        to += high * size;
    }
    Some((from, to, len, last))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(text: &str) -> Option<(i64, i64)> {
        let chars = tidy(text);
        let count = read(&chars, 0)?;
        assert_eq!(count.end, chars.len(), "{text} 没有读完");
        Some((count.from, count.to))
    }

    #[test]
    fn numbers_and_loose_numbers() {
        for (text, from, to) in [
            ("17", 17, 17),
            ("１７", 17, 17),
            ("十", 10, 10),
            ("十七", 17, 17),
            ("二十", 20, 20),
            ("廿三", 23, 23),
            ("卅", 30, 30),
            ("三〇", 30, 30),
            ("一百零五", 105, 105),
            ("一百五", 150, 150),
            ("一百五十", 150, 150),
            ("一九三七", 1937, 1937),
            ("两", 2, 2),
            // 说的是一段的，不当成确数。
            ("十七八", 17, 18),
            ("十七、八", 17, 18),
            ("17-19", 17, 19),
            ("二十一二", 21, 22),
            ("七八", 7, 8),
            ("三五", 3, 5),
            ("四五十", 40, 59),
            ("几", 2, 9),
            ("十几", 11, 19),
            ("二十几", 21, 29),
            ("几十", 20, 99),
            ("二十多", 20, 29),
            ("二十好几", 20, 29),
            ("30多", 30, 39),
            ("十来", 8, 15),
        ] {
            assert_eq!(range(text), Some((from, to)), "{text}");
        }
        for text in ["一九", "十百", "九八"] {
            assert_eq!(range(text), None, "{text}");
        }
        assert!(read(&tidy("怀表"), 0).is_none());
        assert!(read(&tidy(""), 0).is_none());
        assert!(read(&tidy("17"), 9).is_none());
    }
}
