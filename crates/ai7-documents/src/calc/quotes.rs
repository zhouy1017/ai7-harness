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
    /// 短引号也可能是概念名，交给编辑看一眼。
    pub review: Vec<String>,
    /// 原答复的字节位置，填完占位后不能再用词面反查。
    pub(crate) review_at: Vec<usize>,
    pub(crate) dropped_at: Option<usize>,
    pub(crate) unverified_at: Option<usize>,
    pub(crate) needs_placeholder: bool,
    /// 保留左右引号，以便只跳过核实过的原话，不跳过同样措辞的正文。
    pub(crate) verified_literals: Vec<String>,
}

/// 【初值】不超过这个字数、又不是引出一句话的短引号，可以是概念名。
const CONCEPT_LENGTH: usize = 8;
// 只看引号两侧的标点和句式，不按上下文里的词猜说话意图。
fn concept(before: &str, said: &str, after: &str) -> bool {
    if said.contains(['，', ',', '。', '！', '!', '？', '?', '…', '；', ';'])
        || said.char_indices().any(|(i, c)| {
            c == '.'
                && !(said[..i].ends_with(|c: char| c.is_ascii_digit())
                    && said[i + 1..].starts_with(|c: char| c.is_ascii_digit()))
        })
    {
        return false;
    }
    let verbs = ['说', '道', '问', '答', '喊'];
    let prefix = before.trim_end_matches(|c| closing(c).is_some()).trim_end();
    if prefix
        .strip_suffix(['：', ':', '，', ','])
        .is_some_and(|s| s.trim_end().ends_with(verbs))
    {
        return false;
    }
    let tail = after
        .trim_start_matches(|c| closes_only(c) || closing(c).is_some())
        .trim_start();
    if let Some(s) = tail.strip_prefix(['，', ',']) {
        let s = s.trim_start();
        let end = s.find(|c: char| !c.is_alphanumeric()).unwrap_or(s.len());
        let (speaker, rest) = s.split_at(end);
        if speaker
            .strip_suffix(verbs)
            .is_some_and(|name| !name.is_empty())
            && (rest.trim().is_empty()
                || rest
                    .trim_start()
                    .starts_with(['。', '！', '？', '!', '?', '.', '…']))
        {
            return false;
        }
    }
    true
}

/// 原话在核对稿里的记号。用私用区的字，模型写的里面先去掉。
const MARK: char = '\u{E000}';

fn opens(one: char) -> bool {
    matches!(one, '{' | '｛')
}

fn closes(one: char) -> bool {
    matches!(one, '}' | '｝')
}

/// 开头连着的括号占几个字节，和一共几个。括号之间空了格的也算连着；开头的空格不算。
fn run(text: &str, of: fn(char) -> bool) -> (usize, usize) {
    if !text.starts_with(of) {
        return (0, 0);
    }
    text.char_indices()
        .take_while(|(_, one)| of(*one) || *one == ' ')
        .filter(|(_, one)| of(*one))
        .fold((0, 0), |(_, count), (at, one)| {
            (at + one.len_utf8(), count + 1)
        })
}

/// 占位内容后面的右括号占几个字节，连着它前面的空格。后面没有右括号就是零。
fn braces_after(text: &str) -> usize {
    let rest = text.trim_start_matches(' ');
    match run(rest, closes) {
        (_, 0) => 0,
        (length, _) => text.len() - rest.len() + length,
    }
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

/// 写半截的范围在最后一个 `:sN` 后面还剩的尾巴：连字符、顿号、逗号，带着可有可无的 s 和数字。
/// 顿号后面要有 s 或数字，逗号后面要有 s，不然是正文的标点。s 前面多写一个冒号的也算。
fn range_tail(text: &str) -> usize {
    let mut taken = 0;
    loop {
        let rest = text[taken..].trim_start_matches(' ');
        let Some(sign) = rest
            .chars()
            .next()
            .filter(|one| matches!(one, '-' | '、' | '，' | ','))
        else {
            return taken;
        };
        let after = rest[sign.len_utf8()..].trim_start_matches(' ');
        let named = after
            .trim_start_matches([':', '：', ' '])
            .strip_prefix(['s', 'S'])
            .filter(|rest| !rest.starts_with(|one: char| one.is_ascii_alphabetic()));
        let number = named.unwrap_or(after);
        let end = number.trim_start_matches(|one: char| one.is_ascii_digit());
        let belongs = match sign {
            '-' => true,
            '、' => named.is_some() || end.len() < number.len(),
            _ => named.is_some(),
        };
        if !belongs {
            return taken;
        }
        taken = text.len() - end.len();
    }
}

/// 开头的 `:sN`、`:sN-sM`，连着它后面写坏的尾巴。
fn broken_span(text: &str) -> Option<usize> {
    span_tail(text).map(|end| end + range_tail(&text[end..]))
}

/// 开头是段号的，连着它的句号占几个字节。
fn numbered(text: &str) -> Option<usize> {
    let id = text
        .get(..36)?
        .bytes()
        .enumerate()
        .all(|(at, one)| match at {
            8 | 13 | 18 | 23 => one == b'-',
            _ => one.is_ascii_hexdigit(),
        });
    id.then(|| 36 + broken_span(&text[36..]).unwrap_or(0))
}

/// 段号里的字。
fn of_id(one: char) -> bool {
    one.is_ascii_hexdigit() || one == '-'
}

/// 半截段号要有 UUID 末尾那一组十六进制字，再短的可能是正文里的数。
fn id_tail(text: &str) -> bool {
    let mut parts = text.rsplit('-');
    parts
        .next()
        .is_some_and(|last| last.len() == 12 && last.bytes().all(|one| one.is_ascii_hexdigit()))
        && parts.all(|part| !part.is_empty() && part.bytes().all(|one| one.is_ascii_hexdigit()))
}

/// `before` 是不是以段号或 quote 的残留收尾：半截段号够长，quote 至少剩三个字母。
fn trails(before: &str) -> bool {
    let before = before.trim_end_matches(' ');
    let word = |one: char| one.is_ascii_alphanumeric() || one == '-';
    let tail = before[before.trim_end_matches(word).len()..].to_ascii_lowercase();
    id_tail(&tail) || tail.len() >= 3 && "quote".contains(&tail)
}

/// 同一小句里最后一个 `:sN` 或 `:sN-sM` 到哪里为止。
fn last_span(text: &str) -> Option<usize> {
    let sentence = text
        .find(|one| {
            matches!(one, '。' | '！' | '？' | '；' | '，' | '!' | '?' | '\n') || opens(one)
        })
        .unwrap_or(text.len());
    text[..sentence]
        .char_indices()
        .filter_map(|(at, _)| Some(at + span_tail(&text[at..])?))
        .max()
}

/// `text` 开头是不是没带左括号的 `quote:`。前面紧挨着字母的可能是一个英文词，如 Unquote，
/// 后面跟着段号、半截段号，或者同一小句里有 `:sN` 的才是。
fn unbraced(text: &str, before: &str) -> bool {
    let colon = |one: char| matches!(one, ':' | '：' | ' ');
    says_quote(text)
        && text[5..].trim_start().starts_with([':', '：'])
        && (!before.ends_with(|one: char| one.is_ascii_alphabetic())
            || {
                let tail = text[5..].trim_start_matches(colon);
                // 已有 quote 前缀时，段号从第一组开始就可能被截断。
                leading(tail, of_id) >= 8
            }
            || last_span(text).is_some())
}

/// 没有右括号的占位带走多少：说了 quote 的，同一句里有 `:sN` 就带到那里；不然只带走像占位的字。
fn unfinished(text: &str, named: bool) -> usize {
    match named.then(|| last_span(text)).flatten() {
        Some(end) => end + range_tail(&text[end..]),
        None => leading(text, body),
    }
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

/// 开头是不是一个占位，或者占位的残片：是的话占几个字节。`before` 是它前面、上一个占位以后的字，
/// `follows` 是紧跟着上一个占位。单写的 `:sN` 只在紧跟着占位、段号或 quote 的残留，
/// 或者后面还带着占位的右括号时才是残片，不然是正文，如“地铁：S1线”。
fn placeholder(text: &str, before: &str, follows: bool) -> Option<usize> {
    let closed = |end: usize| run(text[end..].trim_start_matches(' '), closes).1 > 1;
    let lone = || broken_span(text).filter(|&end| follows || trails(before) || closed(end));
    if let Some(length) = numbered(text).or_else(lone) {
        return Some(length + braces_after(&text[length..]));
    }
    // 末组也被截断时，至少要有两道连字符和句号标记。孤立日期不算。
    if text.starts_with(of_id) && !before.ends_with(of_id) {
        let at = leading(text, of_id);
        let id = &text[..at];
        let date = id.len() == 10
            && id.as_bytes()[4] == b'-'
            && id.as_bytes()[7] == b'-'
            && id
                .bytes()
                .enumerate()
                .all(|(i, b)| matches!(i, 4 | 7) || b.is_ascii_digit());
        if !date
            && id.matches('-').count() >= 2
            && id.rsplit('-').next().is_some_and(|last| last.len() < 12)
            && id.split('-').all(|group| !group.is_empty())
            && let Some(n) = broken_span(&text[at..])
        {
            return Some(at + n + braces_after(&text[at + n..]));
        }
    }
    let (open, braces) = run(text, opens);
    if open > 0 {
        let rest = &text[open..];
        let end = closer(rest);
        let named = says_quote(rest.trim_start());
        // 单个花括号，没说 quote，里面也没有段号和句号的，是正文。
        let holds = |end: usize| {
            rest[..end].char_indices().any(|(at, _)| {
                numbered(&rest[at..]).is_some() || broken_span(&rest[at..]).is_some()
            })
        };
        if braces < 2 && !named && !end.is_some_and(holds) {
            return None;
        }
        return Some(match end {
            Some(at) => open + at + run(&rest[at..], closes).0,
            None => {
                let taken = open + unfinished(rest, named);
                taken + braces_after(&text[taken..])
            }
        });
    }
    let (close, braces) = run(text, closes);
    if close > 0 {
        return (braces > 1).then_some(close);
    }
    unbraced(text, before).then(|| {
        let taken = unfinished(text, true);
        taken + braces_after(&text[taken..])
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

/// 左右同形的引号。
const SAME_SHAPED: [char; 4] = ['"', '＂', '\'', '＇'];

/// `from` 到 `to` 之间每一行从哪到哪。
fn lines_between(text: &str, from: usize, to: usize) -> impl Iterator<Item = (usize, usize)> {
    text[from..to].split('\n').scan(from, |at, line| {
        let start = *at;
        *at += line.len() + 1;
        Some((start, start + line.len()))
    })
}

/// 左右同形的引号里的话，按行配。一行里个数是单数的分不出左右，每一截都算；
/// 有这样的行两个以上时，一段话可能从一行开到另一行，中间的整行也算。
fn same_shaped_spans(text: &str, signs: &[usize], width: usize) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut odd = Vec::new();
    for (start, end) in lines_between(text, 0, text.len()) {
        let here: Vec<usize> = signs
            .iter()
            .copied()
            .filter(|&at| at >= start && at < end)
            .collect();
        if here.len().is_multiple_of(2) {
            let pairs = here.as_chunks::<2>().0.iter();
            found.extend(pairs.map(|pair| (pair[0] + width, pair[1])));
            continue;
        }
        odd.push((start, end));
        let mut from = start;
        for at in here {
            found.push((from, at));
            from = at + width;
        }
        found.push((from, end));
    }
    if let (Some(first), Some(last)) = (odd.first(), odd.last())
        && first.1 + 1 < last.0
    {
        found.extend(lines_between(text, first.1 + 1, last.0 - 1));
    }
    found
}

/// 引号里的话。引号对得上的取里面，跨了空行的每一行单独算；只有左边的算到这一行末尾；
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
    // 没有等到右引号的，算到行尾。
    let open_ended = |(open, sign): (usize, char)| (open + sign.len_utf8(), line_end(open));
    let mut found: Vec<(usize, usize)> = Vec::new();
    for sign in SAME_SHAPED {
        let signs: Vec<usize> = marks
            .iter()
            .filter(|mark| mark.1 == sign)
            .map(|mark| mark.0)
            .collect();
        found.extend(same_shaped_spans(text, &signs, sign.len_utf8()));
    }
    let mut waiting: Vec<(usize, char)> = Vec::new();
    for (index, &(at, one)) in marks.iter().enumerate() {
        if SAME_SHAPED.contains(&one) {
            continue;
        }
        let after = at + one.len_utf8();
        let pairs = waiting
            .iter()
            .rposition(|&(_, open)| closing(open).is_some_and(|all| all.contains(&one)));
        if let Some(depth) = pairs {
            // 夹在里面没收住的。
            found.extend(waiting.drain(depth + 1..).map(open_ended));
            if let Some((open, sign)) = waiting.pop() {
                let from = open + sign.len_utf8();
                if apart(open, at) {
                    found.extend(lines_between(text, from, at));
                } else {
                    found.push((from, at));
                }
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
    found.extend(waiting.into_iter().map(open_ended));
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
    fill_impl(draft, source, Policy::Legacy)
}

/// 模型交稿时只许用占位。旧稿核对仍可用 fill 检查已写出的直接引文。
pub(crate) fn placeholders(draft: &str, source: &BTreeMap<ParagraphId, String>) -> Filled {
    fill_impl(draft, source, Policy::Model)
}

pub(crate) fn assembled(draft: &str, source: &BTreeMap<ParagraphId, String>) -> Filled {
    fill_impl(draft, source, Policy::Assembled)
}

enum Policy {
    Legacy,
    Model,
    Assembled,
}

fn fill_impl(draft: &str, source: &BTreeMap<ParagraphId, String>, policy: Policy) -> Filled {
    let mut original = Vec::new();
    let mut dropped_at = None;
    let mut unverified_at = None;
    let mut needs_placeholder = false;
    let mut review_at = Vec::new();
    let draft = draft.replace(MARK, "");
    let mut text = String::new();
    // 和 `text` 一样，只是原话处换成记号。
    let mut marked = String::new();
    let mut quotes: Vec<Quoted> = Vec::new();
    let mut dropped = 0;
    let mut at = 0;
    // 上一个占位在 `draft` 里的结尾，没有就是零。
    let mut passed = 0;
    // 上一个填进去的占位，和它在 `text` 里的结尾。
    let mut last: Option<(&str, usize)> = None;
    while let Some(one) = draft[at..].chars().next() {
        let rest = &draft[at..];
        let before = &draft[passed..at];
        let follows = passed > 0 && before.trim_matches(' ').is_empty();
        let Some(length) = placeholder(rest, before, follows) else {
            text.push(one);
            marked.push(one);
            original.resize(marked.len(), at);
            at += one.len_utf8();
            continue;
        };
        let token_start = at;
        let token = &rest[..length];
        at += length;
        passed = at;
        let twice = last.is_some_and(|(old, end)| old == token && text[end..].trim().is_empty());
        match resolve(token, source).filter(|_| !twice) {
            Some(found) => {
                text.push_str(&found.quote);
                marked.push(MARK);
                original.resize(marked.len(), token_start);
                quotes.push(found);
                last = Some((token, text.len()));
            }
            None => {
                dropped += 1;
                dropped_at.get_or_insert(token_start);
                // 原来包着它的那对引号一起走。看核对稿：末尾是记号的，前面是填进去的原话，不许动。
                if let Some(close) = wrapper(&marked, &draft[at..]) {
                    text.pop();
                    marked.pop();
                    original.truncate(marked.len());
                    at += close.len_utf8();
                }
            }
        }
    }

    let mut unverified = Vec::new();
    let mut verified_literals = Vec::new();
    let mut review = Vec::new();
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
        if known
            && !matches!(policy, Policy::Legacy)
            && let Some(open) = marked[..start].chars().next_back()
            && let Some(close) = marked[start + span.len()..].chars().next()
            && closing(open).is_some_and(|ends| ends.contains(&close))
        {
            verified_literals.push(format!("{open}{said}{close}"));
        }
        if !matches!(policy, Policy::Legacy) && said.chars().count() <= CONCEPT_LENGTH {
            if known {
                continue;
            }
            if concept(&marked[..start], &said, &marked[start + span.len()..]) {
                review_at.push(original[start]);
                review.push(said);
                continue;
            }
        }
        if matches!(policy, Policy::Model) || !known {
            if unverified_at.is_none() {
                needs_placeholder = known;
            }
            unverified_at.get_or_insert(original[start]);
            unverified.push(said);
        }
    }
    Filled {
        text,
        quotes,
        dropped,
        unverified,
        review,
        review_at,
        dropped_at,
        unverified_at,
        needs_placeholder,
        verified_literals,
    }
}
