//! 两条断言是不是同一条。数字和日期先归一再比；说不清的一律算不同。
//!
//! 认错成“不同”只是多查一次，认错成“相同”会把别人的结论安到这一条头上，
//! 所以只归一有把握的写法：认不全的数字原样留着，“约”“近”“余”这些字不去掉。

use serde::{Deserialize, Serialize};

/// 一条断言的要素。卡上的五样是主体、关系、值、时间、地点；
/// ADR 0021 第 18 条另要求统计口径和肯定否定也相同。单位写在值里。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ClaimKey {
    pub subject: String,
    pub relation: String,
    pub value: String,
    pub time: String,
    pub place: String,
    /// 统计口径。
    pub basis: String,
    pub negated: bool,
}

impl ClaimKey {
    /// 各样归一以后的写法。只用来比，不拿去显示。
    pub fn normalized(&self) -> Self {
        Self {
            subject: normalize(&self.subject),
            relation: normalize(&self.relation),
            value: normalize(&self.value),
            time: normalize(&self.time),
            place: normalize(&self.place),
            basis: normalize(&self.basis),
            negated: self.negated,
        }
    }

    /// 主体、关系、值有一样是空的，就没法说它和别的是同一条。
    pub(super) fn identified(&self) -> bool {
        [&self.subject, &self.relation, &self.value]
            .iter()
            .all(|one| !normalize(one).is_empty())
    }

    /// 是同一条：合并和复用只认它。
    pub fn same(&self, other: &Self) -> bool {
        self.identified() && self.normalized() == other.normalized()
    }

    /// 说的是同一件事的同一方面，但不是同一条。只能提示“前面查过类似的”。
    pub fn similar(&self, other: &Self) -> bool {
        let pair = |key: &Self| (normalize(&key.subject), normalize(&key.relation));
        let ours = pair(self);
        !ours.0.is_empty() && !ours.1.is_empty() && ours == pair(other) && !self.same(other)
    }
}

fn normalize(text: &str) -> String {
    let widths: Vec<char> = text
        .chars()
        .map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' if c != '～' => {
                char::from_u32(u32::from(c) - 0xFEE0).unwrap_or(c)
            }
            '—' | '–' | '―' | '－' | '−' => '-',
            _ => c,
        })
        // 约数记号写成“约”，免得当标点丢掉。
        .map(|c| {
            if matches!(c, '~' | '～' | '≈') {
                '约'
            } else {
                c
            }
        })
        .collect();
    let plain = strip(&chinese_numbers(&widths));
    percent(&reigns(&multipliers(&plain)))
}

/// 去掉空白和不改变意思的标点。夹在两个数字中间的留着，千分位的逗号除外。
fn strip(text: &[char]) -> Vec<char> {
    const MARKS: &str = "\"'“”‘’「」『』《》〈〉【】（）()、,，。;；!！?？·•";
    let digit = |c: Option<&char>| c.is_some_and(char::is_ascii_digit);
    let mut out: Vec<char> = Vec::with_capacity(text.len());
    for (at, &c) in text.iter().enumerate() {
        if !c.is_whitespace() && !MARKS.contains(c) {
            out.push(c);
            continue;
        }
        let rest = &text[at + 1..];
        let thousands = c == ',' && rest.iter().take_while(|one| one.is_ascii_digit()).count() == 3;
        if digit(out.last()) && digit(rest.iter().find(|one| !one.is_whitespace())) && !thousands {
            out.push(if c.is_whitespace() { ' ' } else { c });
        }
    }
    out
}

const NUMERALS: &str = "零〇一二两三四五六七八九十百千万亿廿卅";

/// 把认得全的汉字数字换成阿拉伯数字，认不全的整串原样留着。
fn chinese_numbers(text: &[char]) -> Vec<char> {
    let mut out = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        let run = text[at..]
            .iter()
            .take_while(|c| NUMERALS.contains(**c))
            .count();
        if run == 0 {
            out.push(text[at]);
            at += 1;
            continue;
        }
        let one = &text[at..at + run];
        match number(one) {
            Some(value) => out.extend(value.chars()),
            None => out.extend(one),
        }
        at += run;
    }
    out
}

fn digit_of(c: char) -> Option<u64> {
    match c {
        '零' | '〇' => Some(0),
        '两' => Some(2),
        _ => "一二三四五六七八九"
            .chars()
            .position(|one| one == c)
            .map(|at| at as u64 + 1),
    }
}

fn number(run: &[char]) -> Option<String> {
    let mut chars = Vec::with_capacity(run.len() + 2);
    for &c in run {
        match c {
            '廿' => chars.extend(['二', '十']),
            '卅' => chars.extend(['三', '十']),
            _ => chars.push(c),
        }
    }
    // 没有单位的按位念，如年份。两个字的多半是约数（“三五天”），不认。
    if chars.iter().all(|&c| c != '两' && digit_of(c).is_some()) {
        let positional = chars.len() != 2 || chars.iter().any(|&c| matches!(c, '零' | '〇'));
        return positional.then(|| {
            chars
                .iter()
                .filter_map(|&c| digit_of(c))
                .map(|d| d.to_string())
                .collect()
        });
    }
    let (mut total, mut section, mut current) = (0_u64, 0_u64, None);
    // 本节里上一个单位，和全串里最后一个单位。
    let (mut small, mut last, mut zero) = (10_000_u64, 0_u64, false);
    for (at, &c) in chars.iter().enumerate() {
        if let Some(digit) = digit_of(c) {
            // “两”只有跟着百、千、万、亿才是数，单独的可能是重量单位。
            if c == '两'
                && !chars
                    .get(at + 1)
                    .is_some_and(|next| "百千万亿".contains(*next))
            {
                return None;
            }
            if current.is_some() {
                return None;
            }
            if digit == 0 {
                zero = true;
            } else {
                current = Some(digit);
            }
            continue;
        }
        let unit = match c {
            '十' => 10,
            '百' => 100,
            '千' => 1_000,
            '万' => 10_000,
            _ => 100_000_000,
        };
        if unit < 10_000 {
            let digit = match current.take() {
                Some(digit) => digit,
                None if unit == 10 && (at == 0 || zero) => 1,
                None => return None,
            };
            if unit >= small {
                return None;
            }
            section += digit * unit;
            small = unit;
        } else {
            section += current.take().unwrap_or(0);
            if unit == 10_000 {
                if section == 0 {
                    return None;
                }
                total = total.checked_add(section * unit)?;
            } else {
                if total + section == 0 {
                    return None;
                }
                total = (total + section).checked_mul(unit)?;
            }
            section = 0;
            small = 10_000;
        }
        last = unit;
        zero = false;
    }
    if let Some(digit) = current {
        // “三百五”“一万二”是口语的简省，和字面读法不是一个数，不认。
        if last != 10 && !zero {
            return None;
        }
        section += digit;
    }
    Some((total + section).to_string())
}

/// “1.5万”“3亿”写成整数。后面还接着数字的（“2万3千”）不动。
fn multipliers(text: &[char]) -> Vec<char> {
    let mut out = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        if !text[at].is_ascii_digit() {
            out.push(text[at]);
            at += 1;
            continue;
        }
        let digits = |from: usize| {
            text[from..]
                .iter()
                .take_while(|c| c.is_ascii_digit())
                .count()
        };
        let whole = at + digits(at);
        let mut end = whole;
        if text.get(end) == Some(&'.') && digits(end + 1) > 0 {
            end += 1 + digits(end + 1);
        }
        let mut zeros = 0;
        let mut after = end;
        while let Some(unit) = text.get(after).filter(|c| matches!(c, '万' | '亿')) {
            zeros += if *unit == '万' { 4 } else { 8 };
            after += 1;
        }
        let fraction = end.saturating_sub(whole + 1);
        let goes_on = text
            .get(after)
            .is_some_and(|c| c.is_ascii_digit() || NUMERALS.contains(*c));
        if zeros > 0 && zeros >= fraction && !goes_on {
            let value: String = text[at..end].iter().filter(|c| **c != '.').collect();
            let value = value.trim_start_matches('0');
            out.extend(value.chars());
            let zeros = if value.is_empty() {
                0
            } else {
                zeros - fraction
            };
            out.extend(std::iter::repeat_n('0', zeros));
            if value.is_empty() {
                out.push('0');
            }
            at = after;
        } else {
            out.extend(&text[at..end]);
            at = end;
        }
    }
    out
}

/// 年号、元年的公历年份、年数上限、是不是公历纪月（不是的，带月份时不换算）。
const REIGNS: &[(&str, u32, u32, bool)] = &[
    ("民国", 1912, 200, true),
    ("洪武", 1368, 31, false),
    ("建文", 1399, 4, false),
    ("永乐", 1403, 22, false),
    ("洪熙", 1425, 1, false),
    ("宣德", 1426, 10, false),
    ("正统", 1436, 14, false),
    ("景泰", 1450, 8, false),
    ("天顺", 1457, 8, false),
    ("成化", 1465, 23, false),
    ("弘治", 1488, 18, false),
    ("正德", 1506, 16, false),
    ("嘉靖", 1522, 45, false),
    ("隆庆", 1567, 6, false),
    ("万历", 1573, 48, false),
    ("泰昌", 1620, 1, false),
    ("天启", 1621, 7, false),
    ("崇祯", 1628, 17, false),
    ("顺治", 1644, 18, false),
    ("康熙", 1662, 61, false),
    ("雍正", 1723, 13, false),
    ("乾隆", 1736, 60, false),
    ("嘉庆", 1796, 25, false),
    ("道光", 1821, 30, false),
    ("咸丰", 1851, 11, false),
    ("同治", 1862, 13, false),
    ("光绪", 1875, 34, false),
    ("宣统", 1909, 3, false),
    ("明治", 1868, 45, false),
    ("大正", 1912, 15, true),
    ("昭和", 1926, 64, true),
    ("平成", 1989, 31, true),
    ("令和", 2019, 100, true),
];

fn reigns(text: &[char]) -> Vec<char> {
    let mut out = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        if let Some((year, used)) = reign(&text[at..]) {
            out.extend(year.to_string().chars());
            out.push('年');
            at += used;
        } else {
            out.push(text[at]);
            at += 1;
        }
    }
    out
}

/// 开头是不是一个年号纪年。给出公历年份和用掉几个字。
fn reign(text: &[char]) -> Option<(u32, usize)> {
    let &[a, b, ..] = text else { return None };
    let &(_, first, years, solar) = REIGNS.iter().find(|(name, ..)| name.chars().eq([a, b]))?;
    let (year, digits) = if text.get(2) == Some(&'元') {
        (1, 1)
    } else {
        let digits: String = text[2..]
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        (digits.parse::<u32>().ok()?, digits.len())
    };
    let used = 2 + digits + 1;
    let month = text
        .get(used)
        .is_some_and(|c| c.is_ascii_digit() || "正腊冬闰".contains(*c));
    (text.get(used - 1) == Some(&'年') && (1..=years).contains(&year) && (solar || !month))
        .then(|| (first + year - 1, used))
}

/// “百分之5”写成“5%”。
fn percent(text: &[char]) -> String {
    let text: String = text.iter().collect();
    let mut parts = text.split("百分之");
    let mut out = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let end = part
            .find(|c: char| !c.is_ascii_digit() && c != '.')
            .unwrap_or(part.len());
        if end == 0 {
            out += "百分之";
            out += part;
        } else {
            out += &part[..end];
            out.push('%');
            out += &part[end..];
        }
    }
    out
}
