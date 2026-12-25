//! 中文、罗马和字母的数：编号显示和认章号用。

const DIGITS: [char; 10] = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/// 1 到 99999 写成中文数字；再大的照阿拉伯数字。
pub(super) fn chinese(number: u32) -> String {
    if number == 0 || number > 99_999 {
        return number.to_string();
    }
    let mut out = String::new();
    let mut gap = false;
    for (unit, name) in [
        (10_000, "万"),
        (1000, "千"),
        (100, "百"),
        (10, "十"),
        (1, ""),
    ] {
        let digit = number / unit % 10;
        if digit == 0 {
            gap = !out.is_empty();
            continue;
        }
        if gap {
            out.push('零');
            gap = false;
        }
        // 十到十九不说“一十”。
        if !(unit == 10 && digit == 1 && out.is_empty()) {
            out.push(DIGITS[digit as usize]);
        }
        out.push_str(name);
    }
    out
}

/// 读开头的数：阿拉伯（含全角）或者中文。返回数和用掉的字节。
pub(super) fn leading(text: &str) -> Option<(u32, usize)> {
    let arabic = |one: char| match one {
        '0'..='9' => Some(one as u32 - '0' as u32),
        '０'..='９' => Some(one as u32 - '０' as u32),
        _ => None,
    };
    let digit = |one: char| match one {
        '零' | '〇' | '○' => Some(0),
        '两' => Some(2),
        _ => DIGITS
            .iter()
            .position(|&two| two == one)
            .map(|at| at as u32),
    };
    let unit = |one: char| match one {
        '十' => Some(10),
        '百' => Some(100),
        '千' => Some(1000),
        '万' => Some(10_000),
        _ => None,
    };
    let first = text.chars().next()?;
    if arabic(first).is_some() {
        let mut number = 0_u32;
        let mut used = 0;
        for one in text.chars() {
            let Some(value) = arabic(one) else { break };
            number = number.checked_mul(10)?.checked_add(value)?;
            used += one.len_utf8();
        }
        return Some((number, used));
    }
    let (mut total, mut pending, mut used, mut units) = (0_u32, None, 0, false);
    let mut plain = 0_u32;
    for one in text.chars() {
        if let Some(value) = digit(one) {
            pending = Some(value);
            plain = plain.checked_mul(10)?.checked_add(value)?;
        } else if let Some(value) = unit(one) {
            units = true;
            total = total.checked_add(pending.take().unwrap_or(1).checked_mul(value)?)?;
        } else if let Some(value) = match one {
            '廿' => Some(20),
            '卅' => Some(30),
            _ => None,
        } {
            units = true;
            total = total.checked_add(value)?;
        } else {
            break;
        }
        used += one.len_utf8();
    }
    if used == 0 {
        return None;
    }
    // “一〇一”这种一位一位写的。
    let number = match units {
        true => total.checked_add(pending.unwrap_or(0))?,
        false => plain,
    };
    Some((number, used))
}

fn roman(mut number: u32) -> String {
    if number == 0 || number > 3999 {
        return number.to_string();
    }
    let mut out = String::new();
    for (value, letters) in [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ] {
        while number >= value {
            out.push_str(letters);
            number -= value;
        }
    }
    out
}

/// 按 Word 的编号格式名写出来。不认得的照阿拉伯数字。
pub(super) fn format(number: u32, format: &str) -> String {
    let nth = |all: &str| {
        let at = (number as usize).checked_sub(1)?;
        all.chars().nth(at).map(String::from)
    };
    let letters = |base: u8| {
        // z 以后是 aa、bb。
        let at = number.checked_sub(1)?;
        let letter = char::from(base + (at % 26) as u8);
        Some(std::iter::repeat_n(letter, (at / 26 + 1).min(8) as usize).collect())
    };
    let written = match format {
        "none" => Some(String::new()),
        "upperRoman" => Some(roman(number)),
        "lowerRoman" => Some(roman(number).to_ascii_lowercase()),
        "upperLetter" => letters(b'A'),
        "lowerLetter" => letters(b'a'),
        "decimalZero" => Some(format!("{number:02}")),
        "chineseCounting"
        | "chineseCountingThousand"
        | "japaneseCounting"
        | "taiwaneseCounting"
        | "taiwaneseCountingThousand" => Some(chinese(number)),
        "chineseLegalSimplified" => Some(
            chinese(number)
                .chars()
                .map(|one| match DIGITS.iter().position(|&two| two == one) {
                    Some(at) => "零壹贰叁肆伍陆柒捌玖".chars().nth(at).unwrap_or(one),
                    None => match one {
                        '十' => '拾',
                        '百' => '佰',
                        '千' => '仟',
                        _ => one,
                    },
                })
                .collect(),
        ),
        "decimalEnclosedCircle" | "decimalEnclosedCircleChinese" => nth("①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"),
        "ideographTraditional" => nth("甲乙丙丁戊己庚辛壬癸"),
        "ideographZodiac" => nth("子丑寅卯辰巳午未申酉戌亥"),
        _ => None,
    };
    written.unwrap_or_else(|| number.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chinese_numbers_round_trip() {
        for number in (1..3000).chain([10_000, 10_010, 12_345, 99_999]) {
            let written = chinese(number);
            assert_eq!(
                leading(&written),
                Some((number, written.len())),
                "{written}"
            );
        }
        assert_eq!(chinese(10), "十");
        assert_eq!(chinese(105), "一百零五");
        assert_eq!(leading("一〇一回"), Some((101, 9)));
        assert_eq!(leading("１２章"), Some((12, 6)));
        assert_eq!(leading("章"), None);
    }
}
