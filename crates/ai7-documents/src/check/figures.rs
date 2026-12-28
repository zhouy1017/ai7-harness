//! 数字和日期：在哪里由 `ai7-text` 认，这里只算两处是不是同一个数。
//!
//! 汉字数字、大写数字和阿拉伯数字折成一种写法再比：“三十五岁”和“35岁”、“一九三七年七月七日”和“1937年7月7日”、
//! “百分之五”和“5%”、“1.5万”和“一万五”都算没变。

use ai7_text::{Lexicon, TextRange};

use super::ItemKind;

/// 一处数字或日期。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Figure {
    pub(super) range: TextRange,
    /// 一个日期可能有几节：`(1937, 年)`、`(7, 月)`、`(7, 日)`。
    pub(super) parts: Vec<Part>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Part {
    pub(super) value: String,
    pub(super) unit: String,
}

impl Figure {
    pub(super) fn key(&self) -> String {
        let each = self.parts.iter();
        each.map(|part| format!("{}{}", part.value, part.unit))
            .collect()
    }

    pub(super) fn kind(&self) -> ItemKind {
        let dated = |part: &Part| match part.unit.as_str() {
            "月" | "日" | "号" => true,
            "年" => part.value.len() >= 3,
            _ => false,
        };
        let weekday = |part: &Part| part.value.starts_with(['星', '周', '初', '礼']);
        if self.parts.iter().any(|part| dated(part) || weekday(part)) {
            ItemKind::Date
        } else {
            ItemKind::Number
        }
    }

    /// 泛说的“一个、一种”，不算在报数。
    pub(super) fn is_plain_one(&self) -> bool {
        matches!(self.parts.as_slice(), [part] if part.value == "1" && part.unit.is_empty())
    }

    /// `other` 里有没有这个数：每一节都连着对得上。只有一节时，一边没写单位也算。
    pub(super) fn is_in(&self, other: &Self) -> bool {
        let same = |a: &Part, b: &Part| a.value == b.value && a.unit == b.unit;
        let loose = |a: &Part, b: &Part| {
            a.value == b.value && (a.unit == b.unit || a.unit.is_empty() || b.unit.is_empty())
        };
        other.parts.windows(self.parts.len()).any(|parts| {
            let mut pairs = self.parts.iter().zip(parts);
            if parts.len() == 1 {
                pairs.all(|(a, b)| loose(a, b))
            } else {
                pairs.all(|(a, b)| same(a, b))
            }
        })
    }
}

const UNITS: &str = "岁年月日号天周点时分秒刻旬钟";
/// `text` 要先经 [`same_length`](super::fold::same_length) 折过。
pub(super) fn figures(lexicon: &Lexicon, text: &str) -> Vec<Figure> {
    // 日期、时间和小数都可能分成几段。只合并相接的抽取结果，
    // 在完整范围内折算，保留“百分之三点五”这样的前缀和小数部分。
    let mut ranges: Vec<TextRange> = Vec::new();
    for range in lexicon.numbers(text) {
        if let Some(last) = ranges.last_mut()
            && last.end == range.start
            && let Ok(left) = last.slice(text)
            && let Ok(right) = range.slice(text)
            && matches!(
                (left.chars().last(), right.chars().last()),
                (Some('年'), Some('月' | '日' | '号'))
                    | (Some('月'), Some('日' | '号'))
                    | (Some('点'), _)
                    | (Some('时'), Some('分' | '秒'))
                    | (Some('分'), Some('秒'))
            )
        {
            last.end = range.end;
        } else {
            ranges.push(range);
        }
    }
    ranges
        .into_iter()
        .map(|range| Figure {
            range,
            parts: parts(range.slice(text).unwrap_or_default()),
        })
        .collect()
}

fn parts(text: &str) -> Vec<Part> {
    let mut chars: Vec<char> = text
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| match c {
            '−' | '负' => '-',
            '余' => '多',
            _ => c,
        })
        .collect();
    let mut suffix = None;
    // “百分之五”就是“5%”。
    for (mark, whole) in [("%", '百'), ("‰", '千')] {
        let words = [whole, '分', '之'];
        if let Some(at) = chars.windows(3).position(|three| three == words) {
            chars.drain(at..at + 3);
            suffix = Some(mark);
        }
    }
    // “三点五”是小数，“三点五分”“三点五十”是钟点。
    let digits = |part: &[char]| part.iter().all(|&c| digit(c).is_some());
    if let Some(at) = chars.iter().position(|&c| c == '点')
        && at > 0
        && at + 1 < chars.len()
        && digits(&chars[at + 1..])
    {
        chars[at] = '.';
    }
    let mut found: Vec<Part> = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let unit = chars[at..].iter().take_while(|&&c| UNITS.contains(c));
        let units = unit.count();
        if units > 0
            && let Some(last) = found.last_mut()
        {
            last.unit.extend(&chars[at..at + units]);
            at += units;
            continue;
        }
        let size = chars[at..].iter().take_while(|&&c| !UNITS.contains(c));
        let size = size.count().max(1);
        found.push(Part {
            value: written(&chars[at..at + size]),
            unit: String::new(),
        });
        at += size;
    }
    if let (Some(suffix), Some(last)) = (suffix, found.last_mut()) {
        last.value.push_str(suffix);
    }
    // “七月七号”和“七月七日”是一回事；单说的“三号”可能是门牌，不动。
    let mut monthly = false;
    for part in &mut found {
        if monthly && part.unit == "号" {
            part.unit = "日".to_owned();
        }
        monthly = part.unit == "月";
    }
    found
}

/// 一串字里的数都写成阿拉伯数字，别的字原样留着：“第三”是“第3”，“几十”是“几10”。
fn written(chars: &[char]) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < chars.len() {
        let numeric = |at: usize| {
            let c = chars[at];
            digit(c).is_some()
                || magnitude(c).is_some()
                || matches!(c, '半' | '廿' | '卅')
                || matches!(c, '.' | ',')
                    && chars.get(at + 1).is_some_and(|&next| digit(next).is_some())
                    && (c == '.' || at > 0 && digit(chars[at - 1]).is_some())
        };
        if !numeric(at) {
            out.push(chars[at]);
            at += 1;
            continue;
        }
        let end = (at..chars.len()).find(|&at| !numeric(at));
        let end = end.unwrap_or(chars.len());
        match value(&chars[at..end]) {
            Some(value) => out.push_str(&value),
            None => out.extend(&chars[at..end]),
        }
        at = end;
    }
    out
}

fn digit(c: char) -> Option<u128> {
    if let Some(value) = c.to_digit(10) {
        return Some(value.into());
    }
    let tables = ["〇一二三四五六七八九", "零壹贰叁肆伍陆柒捌玖"];
    let place = |table: &str| table.chars().position(|one| one == c);
    let found = tables.iter().find_map(|table| place(table));
    found
        .map(|value| value as u128)
        .or((c == '两').then_some(2))
}

fn magnitude(c: char) -> Option<u128> {
    Some(match c {
        '十' | '拾' => 10,
        '百' | '佰' => 100,
        '千' | '仟' => 1_000,
        '万' => 10_000,
        '亿' => 100_000_000,
        _ => return None,
    })
}

/// 一个数，`digits / 10^places`。
#[derive(Clone, Copy, Default)]
struct Decimal {
    digits: u128,
    places: u32,
}

impl Decimal {
    fn times(self, by: u128) -> Option<Self> {
        let digits = self.digits.checked_mul(by)?;
        Some(Self { digits, ..self })
    }

    fn plus(self, other: Self) -> Option<Self> {
        let places = self.places.max(other.places);
        let scaled = |one: Self| {
            one.digits
                .checked_mul(10u128.checked_pow(places - one.places)?)
        };
        let digits = scaled(self)?.checked_add(scaled(other)?)?;
        Some(Self { digits, places })
    }

    fn write(self) -> Option<String> {
        let whole = 10u128.checked_pow(self.places)?;
        let mut out = (self.digits / whole).to_string();
        let rest = self.digits % whole;
        if rest > 0 {
            let rest = format!("{rest:0width$}", width = self.places as usize);
            out = format!("{out}.{}", rest.trim_end_matches('0'));
        }
        Some(out)
    }
}

/// 读出一个数。大到装不下的回空，照原样比。
fn value(chars: &[char]) -> Option<String> {
    let whole = |digits: u128| Decimal { digits, places: 0 };
    // 万、亿以上已经算好的，和当前这一节。
    let (mut total, mut section) = (Decimal::default(), Decimal::default());
    let mut current: Option<Decimal> = None;
    let (mut fraction, mut after_zero, mut last_unit) = (false, false, 1);
    for (at, &c) in chars.iter().enumerate() {
        if let Some(value) = digit(c) {
            after_zero |= current.is_none() && value == 0;
            let now = current.unwrap_or_default().times(10)?;
            let places = now.places + u32::from(fraction);
            current = Some(Decimal {
                digits: now.digits.checked_add(value)?,
                places,
            });
        } else if c == '.' {
            fraction = true;
            current = Some(current.unwrap_or_default());
        } else if c == '半' {
            let half = Decimal {
                digits: 5,
                places: 1,
            };
            section = section
                .plus(current.take().unwrap_or_default())?
                .plus(half)?;
        } else if let Some(unit) = magnitude(c) {
            let now = current.take();
            (fraction, after_zero) = (false, false);
            if unit < 10_000 {
                section = section.plus(now.unwrap_or(whole(1)).times(unit)?)?;
            } else {
                section = section.plus(now.unwrap_or_default())?;
                if section.digits == 0 && (unit == 10_000 || total.digits == 0) {
                    section = whole(1);
                }
                total = if unit == 10_000 {
                    total.plus(section.times(unit)?)?
                } else {
                    total.plus(section)?.times(unit)?
                };
                section = Decimal::default();
            }
            last_unit = unit;
        } else if matches!(c, '廿' | '卅') {
            section = section.plus(whole(if c == '廿' { 20 } else { 30 }))?;
            last_unit = 10;
        } else if c != ',' || at == 0 {
            return None;
        }
    }
    if let Some(mut rest) = current {
        // “一百二”是一百二十，“三千五”是三千五百；“一百零二”不是。
        if last_unit >= 100 && !after_zero && !fraction && rest.digits < 10 {
            rest = rest.times(last_unit / 10)?;
        }
        section = section.plus(rest)?;
    }
    total.plus(section)?.write()
}

#[cfg(test)]
mod tests {
    use super::super::fold::same_length;
    use super::*;

    fn keys(text: &str) -> Vec<String> {
        let lexicon = Lexicon::new([""; 0]);
        let found = figures(&lexicon, &same_length(text));
        found.iter().map(Figure::key).collect()
    }

    #[test]
    fn one_number_has_one_key_however_it_is_written() {
        for (same, key) in [
            (
                &["他三十五岁", "他35岁", "他３５岁", "他叁拾伍岁"][..],
                "35岁",
            ),
            (&["一九三七年", "1937年", "１９３７年"], "1937年"),
            (
                &["1937年7月7日", "一九三七年七月七日", "1937年7月7号"],
                "1937年7月7日",
            ),
            (&["百分之三十五", "35%", "３５％"], "35%"),
            (&["占百分之三点五", "占3.5%"], "3.5%"),
            (&["负百分之三", "-3%"], "-3%"),
            (
                &["一万五千人", "15000人", "1.5万人", "15,000人", "一万五"],
                "15000",
            ),
            (&["两百五十人", "250人", "二百五十人"], "250"),
            (&["一百零二人", "102人"], "102"),
            (&["一百二十人", "120人"], "120"),
            (&["三亿两千万元", "320000000元", "3.2亿元"], "320000000"),
            (&["重三点五公斤", "重3.5公斤"], "3.5"),
            (&["第三章", "第3章"], "第3"),
            (&["二十多年", "二十余年"], "20多年"),
            (&["廿三日", "二十三日", "23日"], "23日"),
            (
                &["一九四九年十月", "1949年10月", "1949年十月"],
                "1949年10月",
            ),
            (&["一九四九年十一月", "1949年11月"], "1949年11月"),
            (&["一九四九年十二月", "1949年12月"], "1949年12月"),
            (&["十月十日", "10月10日", "十月10日"], "10月10日"),
            (&["十月十五日", "10月15日", "十月拾伍日"], "10月15日"),
            (&["十月廿三日", "十月二十三日", "10月23日"], "10月23日"),
            (&["十二月卅日", "十二月三十日", "12月30日"], "12月30日"),
            (
                &["一九四九年十月一日", "1949年10月1日", "一九四九年十月一号"],
                "1949年10月1日",
            ),
            (&["三点十五分", "3点15分", "三点15分"], "3点15分"),
            (&["十一点十分", "11点10分"], "11点10分"),
        ] {
            for text in same {
                assert_eq!(keys(text), [key], "{text}");
            }
        }
        assert_eq!(keys("三点二十分"), ["3点20分"]);
        assert_eq!(keys("八月初五"), keys("8月初5"));
        assert_eq!(keys("三十五岁那年有两个人"), ["35岁", "2"]);
    }

    #[test]
    fn never_extend_extracted_numbers_into_unrecognized_text() {
        let lexicon = Lexicon::new([""; 0]);
        for text in ["重一点五公斤", "20多年", "重1.5公斤"] {
            let ranges = figures(&lexicon, text)
                .into_iter()
                .map(|f| f.range)
                .collect::<Vec<_>>();
            assert_eq!(ranges, lexicon.numbers(text), "{text}");
        }
    }

    #[test]
    fn different_numbers_stay_different() {
        for (one, other) in [
            ("一百二十人", "一百零二人"),
            ("三千五百", "三千零五"),
            ("五岁", "五年"),
            ("十五", "五十"),
            ("负三度", "三度"),
            ("二十多年", "二十年"),
            ("几十人", "几百人"),
        ] {
            assert_ne!(keys(one), keys(other), "{one} {other}");
        }
    }

    #[test]
    fn huge_numbers_are_kept_as_written() {
        let huge = "9".repeat(60);
        assert_eq!(keys(&huge), [huge]);
    }

    #[test]
    fn a_date_is_found_only_in_one_date() {
        let lexicon = Lexicon::new([""; 0]);
        let date = |text: &str| figures(&lexicon, text).remove(0);
        assert!(date("1937年7月").is_in(&date("1937年7月7日")));
        assert!(date("7月7日").is_in(&date("1937年7月7日")));
        assert!(!date("1937年8月").is_in(&date("1937年7月8日")));
        assert!(date("35").is_in(&date("35岁")));
        assert!(!date("35年").is_in(&date("35岁")));
        assert!(!date("35岁").is_in(&date("1937年7月7日")));
    }
}
