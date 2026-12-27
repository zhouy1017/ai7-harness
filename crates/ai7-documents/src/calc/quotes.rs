//! 引文只用占位：`{{quote:段号:sN}}` 或 `{{quote:段号:sN-sM}}`，原话由程序从原文里取。
//! 分句规则见 [`ai7_text::sentences`]。

use std::collections::BTreeMap;

use ai7_protocol::{ids::ParagraphId, position::Position, work::standard::Quoted};
use ai7_text::{Grounding, ground_quote, sentences, utf16_len};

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

/// 开头的 `:sN` 或 `:sN-sM` 占几个字节。
fn span_tail(text: &str) -> Option<usize> {
    let number = |at: usize| {
        let rest = text[at..].strip_prefix(['s', 'S'])?;
        let digits = leading(rest, |one| one.is_ascii_digit());
        (digits > 0).then_some(at + 1 + digits)
    };
    let rest = text.strip_prefix([':', '：'])?.trim_start_matches(' ');
    let first = number(text.len() - rest.len())?;
    let end = text[first..]
        .strip_prefix('-')
        .and_then(|_| number(first + 1))
        .unwrap_or(first);
    (!text[end..].starts_with(|one: char| one.is_ascii_alphanumeric())).then_some(end)
}

/// 开头的残片占几个字节：段号（连着它的句号），或者单独的句号。
fn residue(text: &str) -> Option<usize> {
    let id = text.get(..36).is_some_and(|head| {
        head.bytes().enumerate().all(|(at, one)| match at {
            8 | 13 | 18 | 23 => one == b'-',
            _ => one.is_ascii_hexdigit(),
        })
    });
    if id {
        Some(36 + span_tail(&text[36..]).unwrap_or(0))
    } else {
        span_tail(text)
    }
}

/// 没有右括号的占位带走多少：说了 quote 的，同一句里有 `:sN` 就带到那里；不然只带走像占位的字。
fn unfinished(text: &str, named: bool) -> usize {
    let sentence = text
        .find(|one| {
            matches!(one, '。' | '！' | '？' | '；' | '，' | '!' | '?' | '\n') || opens(one)
        })
        .unwrap_or(text.len());
    let last = named
        .then(|| {
            text[..sentence]
                .char_indices()
                .filter_map(|(at, _)| Some(at + span_tail(&text[at..])?))
                .max()
        })
        .flatten();
    last.unwrap_or_else(|| leading(text, body))
}

/// 配这个左括号的右括号在哪。到下一个左括号或空行为止。
fn closer(text: &str) -> Option<usize> {
    for (at, one) in text.char_indices() {
        if closes(one) {
            return Some(at);
        }
        let blank = one == '\n'
            && text[at + 1..]
                .trim_start_matches([' ', '\t', '\r', '　'])
                .starts_with(['\n', '\r']);
        if opens(one) || blank {
            break;
        }
    }
    None
}

/// 开头是不是一个占位，或者占位的残片：是的话占几个字节。
fn placeholder(text: &str, before: Option<char>) -> Option<usize> {
    if let Some(length) = residue(text) {
        return Some(length + run(&text[length..], closes).0);
    }
    let (open, braces) = run(text, opens);
    if open > 0 {
        let rest = &text[open..];
        let end = closer(rest);
        let named = says_quote(rest.trim_start());
        // 单个花括号，没说 quote，里面也没有段号和句号的，是正文。
        let holds = |end: usize| {
            rest[..end]
                .char_indices()
                .any(|(at, _)| residue(&rest[at..]).is_some())
        };
        if braces < 2 && !named && !end.is_some_and(holds) {
            return None;
        }
        return Some(match end {
            Some(at) => open + at + run(&rest[at..], closes).0,
            None => {
                let taken = open + unfinished(rest, named);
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
        let taken = unfinished(text, true);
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

/// 能开一段引文的记号，和能把它收住的记号。
/// 字表和 `ai7-text` 宽松核对里当引号的那一份一样，有用例对着。
fn closing(open: char) -> Option<&'static [char]> {
    Some(match open {
        '“' => &['”'],
        '‘' => &['’'],
        '「' => &['」'],
        '『' => &['』'],
        '﹁' => &['﹂'],
        '﹃' => &['﹄'],
        '｢' => &['｣'],
        '〝' => &['〞', '〟'],
        '„' => &['‟', '“', '”'],
        '‚' => &['‛', '‘', '’'],
        '"' => &['"'],
        '＂' => &['＂'],
        '\'' => &['\''],
        '＇' => &['＇'],
        _ => return None,
    })
}

/// 只能收尾的记号。
fn closes_only(one: char) -> bool {
    matches!(
        one,
        '”' | '’' | '」' | '』' | '﹂' | '﹄' | '｣' | '〞' | '〟' | '‟' | '‛'
    )
}

/// 已经写下的末尾是包着下一处的左引号时，返回配它的那个右引号。
/// 左右同形的记号，这一行前面有偶数个，它才是左引号。
fn wrapper(written: &str, next: &str) -> Option<char> {
    let open = written.chars().next_back()?;
    let close = *closing(open)?.iter().find(|one| next.starts_with(**one))?;
    let line = &written[written.rfind('\n').map_or(0, |at| at + 1)..];
    (close != open || line.matches(open).count() % 2 == 1).then_some(close)
}

/// 引号里的话。引号对得上的取里面；只有左边的算到这一行末尾；
/// 只有右边的，前后两段都算。宁可多核，不可漏核。
fn quoted_spans(text: &str) -> Vec<&str> {
    let marks: Vec<(usize, char)> = text
        .char_indices()
        .filter(|&(at, one)| {
            let apostrophe = matches!(one, '\'' | '’' | '＇')
                && text[..at].ends_with(|one: char| one.is_ascii_alphanumeric())
                && text[at + one.len_utf8()..].starts_with(|one: char| one.is_ascii_alphanumeric());
            (closing(one).is_some() || closes_only(one)) && !apostrophe
        })
        .collect();
    let line_start = |at: usize| text[..at].rfind('\n').map_or(0, |found| found + 1);
    let line_end = |at: usize| text[at..].find('\n').map_or(text.len(), |found| at + found);
    // 两处之间隔着空行的，不是一段话。
    let apart = |from: usize, to: usize| {
        let lines: Vec<&str> = text[from..to].split('\n').collect();
        let between = lines.get(1..lines.len().saturating_sub(1));
        between.is_some_and(|between| between.iter().any(|line| line.trim().is_empty()))
    };
    let mut found: Vec<(usize, usize)> = Vec::new();
    let mut waiting: Vec<(usize, char)> = Vec::new();
    for (index, &(at, one)) in marks.iter().enumerate() {
        let after = at + one.len_utf8();
        if waiting.last().is_some_and(|&(open, _)| apart(open, at)) {
            found.extend(waiting.drain(..).map(|(open, _)| (open, line_end(open))));
        }
        let pairs = waiting
            .last()
            .is_some_and(|&(_, open)| closing(open).is_some_and(|all| all.contains(&one)));
        if pairs {
            if let Some((open, sign)) = waiting.pop() {
                found.push((open + sign.len_utf8(), at));
            }
        } else if closing(one).is_some() {
            waiting.push((at, one));
        } else {
            let before = index.checked_sub(1).map_or(0, |last| {
                let (at, one) = marks[last];
                at + one.len_utf8()
            });
            found.push((before.max(line_start(at)), at));
            let next = marks.get(index + 1).map_or(text.len(), |next| next.0);
            found.push((after, next.min(line_end(after))));
        }
    }
    found.extend(
        waiting
            .into_iter()
            .map(|(open, sign)| (open + sign.len_utf8(), line_end(open))),
    );
    // 套在别的里面的不用再核一遍。
    found.sort_by_key(|&(start, end)| (start, std::cmp::Reverse(end)));
    let mut reached = 0;
    found.retain(|&(_, end)| {
        let further = end > reached;
        reached = reached.max(end);
        further
    });
    found
        .into_iter()
        .map(|(start, end)| &text[start..end])
        .collect()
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
                // 原来包着它的那对引号一起走。看核对稿：末尾是记号的，前面是填进去的原话，不许动。
                if let Some(close) = wrapper(&marked, &draft[at..]) {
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
