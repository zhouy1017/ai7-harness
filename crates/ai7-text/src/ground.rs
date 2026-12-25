//! 引文宽松核对：模型抄来的引文和原稿对不齐标点时，找回原稿里真正的那一段。
//!
//! 两边各折成一串“记号”再比，每个记号记着自己在原文里从哪到哪，所以找到以后能换回原稿的真实文字和位置，
//! 也能逐个记号看出哪里抄走了样。

use std::ops::Range;

use aho_corasick::AhoCorasick;

use crate::{
    QuoteMatch, TextRange, align::half_width, diff::sliding_edits, find_quote, grapheme,
    position::Units,
};

/// 引文是怎样对上原稿的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuoteForm {
    /// 一字不差。
    Verbatim,
    /// 只有空白、全半角、引号、省略号、破折号的写法不同。
    Loose,
}

/// 引文核对的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Grounding<'a> {
    /// 恰好一处。`text` 是原稿的真实文字，不是引文。
    Found {
        range: TextRange,
        text: &'a str,
        form: QuoteForm,
    },
    /// 不唯一：不止一处，按先后列出。
    NotUnique(Vec<TextRange>),
    /// 只有一处宽松对上，但抄走样的地方正好和要改的字重叠，不认。
    Clash,
    /// 没有。
    Missing,
}

/// 在一段原稿里核对一条引文。宽松核对只有这一个入口。
///
/// 先逐字找，逐字找不到才宽松找。只放过空白、全半角、引号、省略号和破折号的写法差异；
/// 简繁、异体字、数字、“的地得”和其余标点不放过，也不会切开一个完整的字。
///
/// `replacement` 是要把整条引文换成的文字，用来看要改的是哪几个字；没有修改建议时给 `None`。
pub fn ground_quote<'a>(text: &'a str, quote: &str, replacement: Option<&str>) -> Grounding<'a> {
    let found = |range: TextRange, form| Grounding::Found {
        range,
        text: range.slice(text).unwrap_or_default(),
        form,
    };
    match find_quote(text, quote) {
        QuoteMatch::Once(range) => return found(range, QuoteForm::Verbatim),
        QuoteMatch::Many(ranges) => return Grounding::NotUnique(ranges),
        QuoteMatch::Missing => {}
    }
    // 只剩标点的引文全靠写法认，放宽以后等于没有依据。
    if !quote.contains(char::is_alphanumeric) {
        return Grounding::Missing;
    }
    let (original, copied) = (Folded::new(text), Folded::new(quote));
    let hits = original.find(&copied);
    let units = Units::new(text);
    let range = |hit: &Range<usize>| {
        units.range(original.tokens[hit.start].start..original.tokens[hit.end - 1].end)
    };
    match hits.as_slice() {
        [] => Grounding::Missing,
        [hit] => {
            let wrong = miscopied(text, &original.tokens[hit.clone()], quote, &copied.tokens);
            if replacement.is_some_and(|new| overlaps(quote, new, &wrong)) {
                Grounding::Clash
            } else {
                found(range(hit), QuoteForm::Loose)
            }
        }
        _ => Grounding::NotUnique(hits.iter().map(range).collect()),
    }
}

/// 引文里抄走样的地方，按引文的字节位置。空的一处表示原稿在这里多出了空白。
fn miscopied(
    text: &str,
    original: &[Range<usize>],
    quote: &str,
    copied: &[Range<usize>],
) -> Vec<Range<usize>> {
    let mut wrong = Vec::new();
    // 引文开头和末尾的空白不在找到的范围里。
    let mut compare = |theirs: &str, ours: Range<usize>| {
        if theirs != &quote[ours.clone()] {
            wrong.push(ours);
        }
    };
    compare("", 0..copied[0].start);
    for at in 0..copied.len() {
        compare(&text[original[at].clone()], copied[at].clone());
        if at + 1 < copied.len() {
            compare(
                &text[original[at].end..original[at + 1].start],
                copied[at].end..copied[at + 1].start,
            );
        }
    }
    compare("", copied[copied.len() - 1].end..quote.len());
    wrong
}

/// 从引文改成 `replacement` 要动的字，有没有碰到走样的地方。
fn overlaps(quote: &str, replacement: &str, wrong: &[Range<usize>]) -> bool {
    let units = Units::new(quote);
    let edits = sliding_edits(quote, replacement);
    wrong.iter().map(|one| units.range(one.clone())).any(|one| {
        edits.iter().any(|edit| {
            // 两边都是空的（原稿在这里有空白，建议正要在这里加字），位置相同就算重叠。
            one == edit.old || one.start < edit.old.end && edit.old.start < one.end
        })
    })
}

/// 折过的文字。
struct Folded {
    text: String,
    /// 每个记号在原文里的字节位置。
    tokens: Vec<Range<usize>>,
    /// 每个记号在折过的文字里从哪里开始，最后多一个终点。
    starts: Vec<usize>,
}

impl Folded {
    fn new(text: &str) -> Self {
        let mut folded = Self {
            text: String::new(),
            tokens: Vec::new(),
            starts: vec![0],
        };
        let mut whole = Vec::new();
        let mut at = 0;
        for one in grapheme::clusters(text) {
            whole.push((at..at + one.len(), one));
            at += one.len();
        }
        let mut next = 0;
        while next < whole.len() {
            let mut end = next + 1;
            let kind = Kind::of(whole[next].1);
            if kind != Kind::Other {
                end += whole[end..]
                    .iter()
                    .take_while(|one| Kind::of(one.1) == kind)
                    .count();
            }
            let bytes = whole[next].0.start..whole[end - 1].0.end;
            let before = next.checked_sub(1).map(|at| whole[at].1);
            let after = whole.get(end).map(|one| one.1);
            match (kind, end - next) {
                (Kind::Blank, _) if blank_matters(before, after) => folded.push(" ", bytes),
                (Kind::Blank, _) => {}
                (Kind::Ellipsis, _) | (Kind::Point | Kind::Stop, 3..) => folded.push("…", bytes),
                (Kind::Dash, _) | (Kind::Hyphen, 2..) => folded.push("—", bytes),
                (Kind::Stop, 1) if digit(before) && digit(after) => folded.push("。", bytes),
                _ => {
                    for (bytes, one) in &whole[next..end] {
                        folded.push_one(one, bytes.clone());
                    }
                }
            }
            next = end;
        }
        folded
    }

    fn push(&mut self, sign: &str, bytes: Range<usize>) {
        // 中间隔着空白的省略号、破折号仍是一个。
        let last = self.starts.len().checked_sub(2);
        let last = last.map(|at| &self.text[self.starts[at]..]);
        if matches!(sign, "…" | "—")
            && last == Some(sign)
            && let Some(token) = self.tokens.last_mut()
        {
            token.end = bytes.end;
            return;
        }
        self.text += sign;
        self.starts.push(self.text.len());
        self.tokens.push(bytes);
    }

    /// 一个完整的字。带附加符的原样留着。
    fn push_one(&mut self, one: &str, bytes: Range<usize>) {
        let mut chars = one.chars();
        let sign = match (chars.next(), chars.next()) {
            (Some(c), None) => fold(c),
            _ => return self.push(one, bytes),
        };
        self.push(sign.encode_utf8(&mut [0; 4]), bytes);
    }

    /// `quote` 出现在哪几个记号上。两头都要正好在记号的边上。
    fn find(&self, quote: &Self) -> Vec<Range<usize>> {
        if quote.tokens.is_empty() || quote.text.len() > self.text.len() {
            return Vec::new();
        }
        let finder = AhoCorasick::new([&quote.text]).expect("一条引文总能建成查找表");
        finder
            .find_overlapping_iter(&self.text)
            .filter_map(|hit| {
                let start = self.starts.binary_search(&hit.start()).ok()?;
                let end = self.starts.binary_search(&hit.end()).ok()?;
                (end - start == quote.tokens.len()).then_some(start..end)
            })
            .collect()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Blank,
    /// 省略号本身。
    Ellipsis,
    /// 半角句点，三个以上连着的是省略号。
    Point,
    /// 句号，三个以上连着的是省略号。
    Stop,
    /// 破折号本身。
    Dash,
    /// 连字符，两个以上连着的是破折号。
    Hyphen,
    Other,
}

impl Kind {
    fn of(one: &str) -> Self {
        let mut chars = one.chars();
        let Some(first) = chars.next() else {
            return Self::Other;
        };
        // 看不见的零宽空格也是空白。
        if one
            .chars()
            .all(|c| c.is_whitespace() || matches!(c, '\u{200B}' | '\u{FEFF}'))
        {
            return Self::Blank;
        }
        if chars.next().is_some() {
            return Self::Other;
        }
        match first {
            '…' | '⋯' | '‥' => Self::Ellipsis,
            '.' | '．' => Self::Point,
            '。' | '｡' => Self::Stop,
            '—' | '―' | '–' | '─' | '━' | '⸺' | '⸻' => Self::Dash,
            '-' | '－' => Self::Hyphen,
            _ => Self::Other,
        }
    }
}

/// 一个字的各种写法折成一种。
fn fold(c: char) -> char {
    match c {
        '“' | '”' | '„' | '‟' | '「' | '」' | '『' | '』' | '〝' | '〞' | '〟' | '﹁' | '﹂'
        | '﹃' | '﹄' | '｢' | '｣' | '＂' | '‘' | '’' | '‚' | '‛' | '\'' | '＇' => {
            '"'
        }
        '。' | '｡' => '.',
        '､' => '、',
        _ => half_width(c),
    }
}

fn digit(one: Option<&str>) -> bool {
    one.and_then(|one| one.chars().next())
        .is_some_and(|c| half_width(c).is_ascii_digit())
}

/// 这处空白去掉会不会变成别的意思：外文的两个词连成一个，或者两个数字并成一个、列表变成小数。
fn blank_matters(before: Option<&str>, after: Option<&str>) -> bool {
    let (Some(before), Some(after)) = (
        before.and_then(|one| one.chars().next()),
        after.and_then(|one| one.chars().next()),
    ) else {
        return false;
    };
    // 汉字和假名从 U+2E80 开始，词和词之间本来没有空白。
    let spaced = |c: char| half_width(c).is_alphanumeric() && half_width(c) < '\u{2E80}';
    let digit = |c: char| half_width(c).is_ascii_digit();
    let joint = |c: char| matches!(c, '.' | ',' | ':' | '/' | '-' | '+');
    spaced(before) && spaced(after)
        || digit(before) && joint(after)
        || joint(before) && digit(after)
}
