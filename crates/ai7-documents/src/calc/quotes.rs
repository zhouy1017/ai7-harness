//! 引文只用占位：`{{quote:段号:sN}}` 或 `{{quote:段号:sN-sM}}`，原话由程序从原文里取。
//! 分句规则见 [`ai7_text::sentences`]。

use std::collections::BTreeMap;

use ai7_protocol::{ids::ParagraphId, position::Position, work::standard::Quoted};
use ai7_text::{Grounding, ground_quote, sentences, utf16_len};

use super::tuning::PLACEHOLDER_REACH;

/// 填过引文的一段文字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filled {
    pub text: String,
    /// 填进去的原话和位置，照出现的先后。
    pub quotes: Vec<Quoted>,
    /// 拿掉了几个占位：对不上的、写错的、写半截的、写重的。
    pub dropped: u32,
    /// 占位以外带引号、在原文里核不上的话。
    pub unverified: Vec<String>,
}

/// 原话在核对稿里的记号。用私用区的字，模型写的里面先去掉。
const MARK: char = '\u{E000}';

fn opens(one: char) -> bool {
    matches!(one, '{' | '｛')
}

fn closes(one: char) -> bool {
    matches!(one, '}' | '｝')
}

/// 开头连着的括号占几个字节，和一共几个。中间空了格的也算连着。
fn run(text: &str, of: fn(char) -> bool) -> (usize, usize) {
    text.char_indices()
        .take_while(|(_, one)| of(*one) || *one == ' ')
        .filter(|(_, one)| of(*one))
        .fold((0, 0), |(_, count), (at, one)| {
            (at + one.len_utf8(), count + 1)
        })
}

fn says_quote(text: &str) -> bool {
    text.get(..5)
        .is_some_and(|head| head.eq_ignore_ascii_case("quote"))
}

/// 占位写坏了的时候，跟着一起拿掉的字。
fn body(one: char) -> bool {
    one.is_ascii_alphanumeric() || matches!(one, ':' | '：' | '-' | '_' | ' ')
}

fn leading(text: &str, of: fn(char) -> bool) -> usize {
    text.len() - text.trim_start_matches(of).len()
}

/// 开头是不是一个占位，或者占位的残片：是的话占几个字节。
fn placeholder(text: &str, before: Option<char>) -> Option<usize> {
    let (open, braces) = run(text, opens);
    if open > 0 {
        let rest = &text[open..];
        if braces < 2 && !says_quote(rest.trim_start()) {
            return None;
        }
        let end = rest
            .char_indices()
            .take(PLACEHOLDER_REACH)
            .find(|(_, one)| opens(*one) || closes(*one) || *one == '\n');
        return Some(match end {
            Some((at, one)) if closes(one) => open + at + run(&rest[at..], closes).0,
            // 没写完：只带走像占位的那几个字。
            _ => {
                let taken = open + leading(rest, body);
                taken + run(&text[taken..], closes).0
            }
        });
    }
    let (close, braces) = run(text, closes);
    if close > 0 {
        return (braces > 1).then_some(close);
    }
    let bare = says_quote(text)
        && !before.is_some_and(|one| one.is_ascii_alphanumeric())
        && text[5..].trim_start().starts_with([':', '：']);
    bare.then(|| {
        let taken = leading(text, body);
        taken + run(&text[taken..], closes).0
    })
}

/// 写对了的占位指到的原话。
fn resolve(token: &str, source: &BTreeMap<ParagraphId, String>) -> Option<Quoted> {
    let inner = token.strip_prefix("{{quote:")?.strip_suffix("}}")?;
    let (id, span) = inner.split_once(':')?;
    let paragraph: ParagraphId = id.parse().ok()?;
    let number = |one: &str| one.strip_prefix('s')?.parse::<usize>().ok();
    let (first, last) = match span.split_once('-') {
        Some((first, last)) => (number(first)?, number(last)?),
        None => (number(span)?, number(span)?),
    };
    let text = source.get(&paragraph)?;
    let cut = sentences(text);
    if first == 0 || last < first || last > cut.len() {
        return None;
    }
    let whole = ai7_text::TextRange::new(cut[first - 1].start, cut[last - 1].end);
    let whole_text = whole.slice(text).ok()?;
    let quote = whole_text.trim();
    let lead = &whole_text[..whole_text.len() - whole_text.trim_start().len()];
    let start = whole.start + utf16_len(lead);
    (!quote.is_empty()).then(|| Quoted {
        at: Position {
            paragraph,
            start,
            end: start + utf16_len(quote),
        },
        quote: quote.to_owned(),
    })
}

fn closing(open: char) -> Option<char> {
    match open {
        '“' => Some('”'),
        '‘' => Some('’'),
        '「' => Some('」'),
        '『' => Some('』'),
        '"' => Some('"'),
        _ => None,
    }
}

/// 最外层引号里的话。引号只有半边的，算到这一行末尾。
fn quoted_spans(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    for line in text.lines() {
        let mut waiting = Vec::new();
        let mut start = 0;
        for (at, one) in line.char_indices() {
            if waiting.last() == Some(&one) {
                waiting.pop();
                if waiting.is_empty() {
                    found.push(&line[start..at]);
                }
            } else if let Some(close) = closing(one) {
                if waiting.is_empty() {
                    start = at + one.len_utf8();
                }
                waiting.push(close);
            }
        }
        if !waiting.is_empty() {
            found.push(&line[start..]);
        }
    }
    found
}

/// 把 `draft` 里的占位换成 `source` 里的原话，对不上的和写坏的拿掉，再核一遍剩下带引号的话。
pub fn fill(draft: &str, source: &BTreeMap<ParagraphId, String>) -> Filled {
    let draft = draft.replace(MARK, "");
    let mut text = String::new();
    // 和 `text` 一样，只是原话处换成记号。
    let mut marked = String::new();
    let mut quotes: Vec<Quoted> = Vec::new();
    let mut dropped = 0;
    let mut at = 0;
    // 上一个填进去的占位，和它在 `text` 里的结尾。
    let mut last: Option<(&str, usize)> = None;
    while let Some(one) = draft[at..].chars().next() {
        let rest = &draft[at..];
        let Some(length) = placeholder(rest, draft[..at].chars().next_back()) else {
            text.push(one);
            marked.push(one);
            at += one.len_utf8();
            continue;
        };
        let token = &rest[..length];
        at += length;
        let twice = last.is_some_and(|(old, end)| old == token && text[end..].trim().is_empty());
        match resolve(token, source).filter(|_| !twice) {
            Some(found) => {
                text.push_str(&found.quote);
                marked.push(MARK);
                quotes.push(found);
                last = Some((token, text.len()));
            }
            None => {
                dropped += 1;
                // 原来包着它的那对引号一起走。
                let open = text.chars().next_back();
                if let Some(close) = open.and_then(closing)
                    && draft[at..].starts_with(close)
                {
                    text.pop();
                    marked.pop();
                    at += close.len_utf8();
                }
            }
        }
    }

    let mut unverified = Vec::new();
    for span in quoted_spans(&marked) {
        if !span.contains(char::is_alphanumeric) {
            continue;
        }
        // 记号照先后对原话：数一数这一段前面有几个。
        let start = span.as_ptr() as usize - marked.as_ptr() as usize;
        let mut used = quotes.iter().skip(marked[..start].matches(MARK).count());
        let mut said = String::new();
        for one in span.chars() {
            match one {
                MARK => said.push_str(used.next().map_or("", |one| &one.quote)),
                other => said.push(other),
            }
        }
        let known = source
            .values()
            .any(|paragraph| ground_quote(paragraph, &said, None) != Grounding::Missing);
        if !known {
            unverified.push(said);
        }
    }
    Filled {
        text,
        quotes,
        dropped,
        unverified,
    }
}
