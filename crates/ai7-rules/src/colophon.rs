//! 日期只作原文依据。只有已知篇末的独立短落款，才可能让全书按原貌保留。

use std::ops::Range;

use crate::{
    context::{Form, Paragraph},
    tuning::{EARLY_BEFORE, EARLY_FROM, SIGNATURE_CHARS, TODAY_FROM, TODAY_THROUGH},
};

pub(crate) struct Dated<'a> {
    pub paragraph: &'a Paragraph,
    pub line: Range<usize>,
    pub today: bool,
    pub closing: bool,
    pub early_signature: bool,
}

/// 每行只引一次，保留空白和段内位置。空行不影响篇末，标题、引文和注释不能作落款。
pub(crate) fn dates<'a>(held: &[&'a Paragraph]) -> Vec<Dated<'a>> {
    const BREAKS: [char; 5] = ['\r', '\n', '\u{b}', '\u{2028}', '\u{2029}'];
    let mut found = Vec::new();
    let last = held.iter().rposition(|one| !one.text.trim().is_empty());
    for (nth, &paragraph) in held.iter().enumerate() {
        let text = &paragraph.text;
        let last_end = text.trim_end().len();
        let mut start = 0;
        for line in text.split_inclusive(BREAKS) {
            let end = start + line.trim_end_matches(BREAKS).len();
            let range = start..end;
            start += line.len();
            let line = text[range.clone()].trim();
            let (dated, today) = evidence(line);
            if !dated || (paragraph.form == Form::Note && !today) {
                continue;
            }
            let closing = Some(nth) == last && paragraph.form == Form::Prose && start >= last_end;
            found.push(Dated {
                paragraph,
                line: range,
                today,
                closing,
                early_signature: closing && early_signature(line),
            });
        }
    }
    found
}

/// 只读连续四个数字，不从长串编号中截取年份。
fn year(number: &str) -> Option<u32> {
    if number.chars().count() != 4 {
        return None;
    }
    number
        .chars()
        .try_fold(0, |value, one| Some(value * 10 + digit(one)?))
}

/// 只写月日、年份写不全的也可以抄下来，不推算它是哪一年。
fn evidence(line: &str) -> (bool, bool) {
    let mut dated = false;
    let mut number = None;
    for (at, one) in line.char_indices().chain([(line.len(), '\0')]) {
        if digit(one).is_some() {
            number.get_or_insert(at);
            continue;
        }
        if let Some(value) = number.take().and_then(|start| year(&line[start..at])) {
            if (TODAY_FROM..=TODAY_THROUGH).contains(&value) {
                return (true, true);
            }
            dated |= (EARLY_FROM..TODAY_FROM).contains(&value);
        }
        if one == '年' && line[..at].trim_end().ends_with(is_date_number) {
            dated = true;
        }
    }
    (dated || line.contains('月') && line.contains('日'), false)
}

fn is_date_number(one: char) -> bool {
    digit(one).is_some() || "元十廿卅".contains(one)
}

const ERAS: &str =
    "民国 民國 顺治 順治 康熙 雍正 乾隆 嘉庆 嘉慶 道光 咸丰 咸豐 同治 光绪 光緒 宣统 宣統";

/// 只匹配日期格式，不在正文里找落款，也不判断署名人。
fn early_signature(line: &str) -> bool {
    if line.chars().count() > SIGNATURE_CHARS {
        return false;
    }
    let line = line.trim_matches(['（', '）', '(', ')', '。', '.']).trim();
    let line = line
        .strip_prefix("中华")
        .or_else(|| line.strip_prefix("中華"))
        .unwrap_or(line);
    let rest = if let Some(rest) = ERAS
        .split_whitespace()
        .find_map(|era| line.strip_prefix(era))
    {
        let after = rest.trim_start_matches(is_date_number);
        if after == rest || !after.starts_with('年') {
            return false;
        }
        after
    } else {
        let after = line.trim_start_matches(|one| digit(one).is_some());
        let value = year(&line[..line.len() - after.len()]);
        if !value.is_some_and(|value| (EARLY_FROM..EARLY_BEFORE).contains(&value)) {
            return false;
        }
        after
    };
    let tail = rest.trim_start_matches(|one: char| {
        is_date_number(one) || one.is_whitespace() || "年月日春夏秋冬，,./-".contains(one)
    });
    tail.is_empty()
        || ["于", "於", "写于", "寫於"]
            .iter()
            .any(|prefix| tail.starts_with(prefix))
}

pub(crate) fn digit(one: char) -> Option<u32> {
    let found = "〇一二三四五六七八九".chars().position(|same| same == one);
    match one {
        // 稿子里常拿字母 O 当“〇”。
        '零' | '○' | 'O' | 'Ｏ' => Some(0),
        '０'..='９' => Some(one as u32 - '０' as u32),
        _ => one.to_digit(10).or(found.map(|at| at as u32)),
    }
}
