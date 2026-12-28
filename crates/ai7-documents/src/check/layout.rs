//! 接缝重字、双标点、括号引号不成对。只提示。

use ai7_text::{Lexicon, TextRange, utf16_len};

use super::{Hint, HintWhy, Passage, Rewrite, Spot, limits::SEAM_REPEAT};

/// 一处毛病：哪里、是哪几个字符、哪一种。
struct Flaw {
    range: TextRange,
    marks: String,
    why: HintWhy,
}

/// 整篇文字逐段查。
pub(super) fn passages(all: &[Passage]) -> Vec<Hint> {
    let mut hints = Vec::new();
    for (at, passage) in all.iter().enumerate() {
        for flaw in doubled(passage.text)
            .into_iter()
            .chain(unpaired(passage.text))
        {
            hints.push(hint(flaw.why, Spot::new(all, at, flaw.range), &flaw.marks));
        }
    }
    hints
}

/// 换上去的文字连着前后文一起查，原来就有的毛病不算。
pub(super) fn seam(rewrite: &Rewrite) -> Vec<Hint> {
    let join = |middle: &str| [rewrite.before, middle, rewrite.after].concat();
    let (old, new) = (join(rewrite.old), join(rewrite.new));
    let front = utf16_len(rewrite.before);
    let end = front + utf16_len(rewrite.new);
    // 位置换到改稿里。毛病在前后文里的，指到接缝上。
    let place = |range: TextRange| {
        let within = |at: u32| at.clamp(front, end) - front;
        let range = TextRange::new(within(range.start), within(range.end));
        Spot::new(&[Passage::text(rewrite.new)], 0, range)
    };
    let mut hints = Vec::new();
    let find =
        |text: &str| -> Vec<Flaw> { doubled(text).into_iter().chain(unpaired(text)).collect() };
    let mut known: Vec<String> = find(&old).into_iter().map(|one| one.marks).collect();
    for flaw in find(&new) {
        match known.iter().position(|marks| *marks == flaw.marks) {
            Some(at) => drop(known.swap_remove(at)),
            None => hints.push(hint(flaw.why, place(flaw.range), &flaw.marks)),
        }
    }
    // 每道接缝：接起来以后重了什么，原来就重了什么，在改稿的哪一头。
    let (before, new, after) = (rewrite.before, rewrite.new, rewrite.after);
    let seams = if new.is_empty() {
        vec![(repeated(before, after), None, true)]
    } else {
        vec![
            (repeated(before, new), repeated(before, rewrite.old), true),
            (repeated(new, after), repeated(rewrite.old, after), false),
        ]
    };
    for (now, was, at_front) in seams {
        let Some(words) = now.filter(|now| was.as_ref() != Some(now)) else {
            continue;
        };
        let size = utf16_len(&words);
        let range = if at_front {
            TextRange::new(front, front + size)
        } else {
            TextRange::new(end - size, end)
        };
        hints.push(Hint {
            why: HintWhy::Repeated,
            at: vec![place(range)],
            old: None,
            says: format!("接起来以后“{words}”连着出现了两遍，看看是不是重了。"),
        });
    }
    hints.sort_by_key(|one| one.at[0].range);
    hints
}

fn hint(why: HintWhy, spot: Spot, marks: &str) -> Hint {
    let says = match why {
        HintWhy::DoubledMarks => format!("两个标点“{marks}”连在一起了。"),
        _ => format!("“{marks}”没有成对，少了另一半。"),
    };
    Hint {
        why,
        at: vec![spot],
        old: None,
        says,
    }
}

/// 接缝两边重复的文字，取最长的。只重一个字、又本来就是叠字（“慢慢”“妈妈”）的不算。
fn repeated(left: &str, right: &str) -> Option<String> {
    let left: Vec<char> = left.chars().collect();
    let right: Vec<char> = right.chars().collect();
    let most = left.len().min(right.len()).min(SEAM_REPEAT);
    let size = (1..=most).rev().find(|&size| {
        let words = &right[..size];
        left.ends_with(words) && words.iter().all(|c| c.is_alphanumeric())
    })?;
    let words: String = right[..size].iter().collect();
    if size == 1 {
        let from = left.len().saturating_sub(SEAM_REPEAT);
        let joined: String = left[from..]
            .iter()
            .chain(right.iter().take(SEAM_REPEAT))
            .collect();
        let seam: u32 = left[from..].iter().map(|c| c.len_utf16() as u32).sum();
        let words = Lexicon::new([""; 0]).words(&joined);
        if words
            .iter()
            .any(|word| word.start < seam && seam < word.end)
        {
            return None;
        }
    }
    Some(words)
}

/// 句中点号后面不能再跟点号；问号和叹号可以叠用（“？！”“！！！”）。
fn doubled(text: &str) -> Vec<Flaw> {
    let points = |c: char| "，。、；：,;｡､".contains(c);
    let cries = |c: char| "？！?!".contains(c);
    let mut found = Vec::new();
    let mut last: Option<(char, u32)> = None;
    let mut at = 0;
    for c in text.chars() {
        let end = at + c.len_utf16() as u32;
        if let Some((before, start)) = last
            && (points(before) && (points(c) || cries(c)) || cries(before) && points(c))
        {
            found.push(Flaw {
                range: TextRange::new(start, end),
                marks: format!("{before}{c}"),
                why: HintWhy::DoubledMarks,
            });
        }
        // 句号连用（“。。。”）是省略号的一种写法，也在这里报。隔着空格的不算连着。
        last = Some((c, at));
        at = end;
    }
    found
}

/// 括号、引号、书名号哪一个没有配上。
///
/// 多段引文每段开头都用前引号、最后一段才收，所以段首的前引号在引文没收的时候再出现不算错。
fn unpaired(text: &str) -> Vec<Flaw> {
    const PAIRS: &str = "（）()【】〔〕［］《》〈〉“”「」『』‘’";
    let table: Vec<char> = PAIRS.chars().collect();
    let mut open: Vec<(char, TextRange)> = Vec::new();
    let mut found = Vec::new();
    let mut quotes = Vec::new();
    let mut at = 0;
    let mut before = None;
    for c in text.chars() {
        let range = TextRange::new(at, at + c.len_utf16() as u32);
        at = range.end;
        let previous = before.replace(c);
        // 直引号前后一个样，只能数个数。
        if matches!(c, '"' | '＂') {
            quotes.push((c, range));
            continue;
        }
        let Some(place) = table.iter().position(|&one| one == c) else {
            continue;
        };
        if place % 2 == 0 {
            let goes_on = "“「『".contains(c)
                && matches!(previous, None | Some('\n' | '\r' | '\u{3000}' | ' '))
                && open.last().is_some_and(|last| last.0 == c);
            if !goes_on {
                open.push((c, range));
            }
        } else if let Some(at) = open.iter().rposition(|one| one.0 == table[place - 1]) {
            // 中间还开着的都没有配上。
            found.extend(open.drain(at + 1..));
            open.pop();
        } else if c != '’' {
            // 单独的“’”多半是外文里的撇号。
            found.push((c, range));
        }
    }
    found.extend(open);
    if quotes.len() % 2 == 1 {
        found.extend(quotes.pop());
    }
    found.sort_by_key(|one| one.1);
    let flaw = |(mark, range): (char, TextRange)| Flaw {
        range,
        marks: mark.to_string(),
        why: HintWhy::Unpaired,
    };
    found.into_iter().map(flaw).collect()
}
