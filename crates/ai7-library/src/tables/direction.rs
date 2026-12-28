//! 方向：哪个是错的、哪个是对的。模型说的不算，要在原行里照固定的写法对得上。
//!
//! 只认三类写法：凭据词夹在中间（“错应作对”“对不作错”），记号跟在后面（“错（误）对（正）”），
//! 标签写在前面（“误：错 正：对”）。两个写法要紧挨着凭据，前后不能贴着别的字。

use super::{Column, Strength, regular, tuning::*};

#[derive(Clone, Copy)]
enum Token<'a> {
    Form(&'a str),
    /// 凭据词和标签，后面紧接它管的写法。
    Cue(&'a str),
    /// “不作”“误作”这类：对的在前，错的紧跟着。
    Against(&'a str),
    /// 跟在写法后面的记号，后面可以隔开再说另一个。
    Mark(&'a str),
}

impl<'a> Token<'a> {
    fn cue(self) -> Option<&'a str> {
        match self {
            Token::Form(_) => None,
            Token::Cue(text) | Token::Against(text) | Token::Mark(text) => Some(text),
        }
    }

    fn text(self) -> &'a str {
        match self {
            Token::Form(text) | Token::Cue(text) | Token::Against(text) | Token::Mark(text) => text,
        }
    }
}

/// 原行里对上的一处。
pub(super) struct Found {
    /// 两个写法和凭据占的字节区间。
    pub spans: Vec<(usize, usize)>,
    pub strength: Strength,
}

const QUOTES: &str = "“”‘’\"'「」『』《》";

/// 否定的凭据和它前面对的写法之间要有的停顿。
const PAUSES: &str = "（(，,；;：:";

/// 两个记号之间可以隔什么，看前后是哪两个。
fn gap(one: char, first: Token<'_>, next: Token<'_>) -> bool {
    let after_cue = matches!(next, Token::Form(_));
    let quoted = QUOTES.contains(one) || "：:".contains(one);
    match first {
        // “按装（不用）安装”“按装 不用 安装”说的是反的：后面只许隔引号和冒号。
        Token::Against(_) if after_cue => quoted,
        Token::Cue(_) if after_cue => quoted || one.is_whitespace(),
        _ => quoted || one.is_whitespace() || "（）()，,；;".contains(one),
    }
}

/// 从 `at` 起依次对上这几个记号。
fn follow(text: &str, at: usize, tokens: &[Token<'_>], spans: &mut Vec<(usize, usize)>) -> bool {
    let Some((first, rest)) = tokens.split_first() else {
        return true;
    };
    if !text[at..].starts_with(first.text()) {
        return false;
    }
    let end = at + first.text().len();
    // 写法的前后要么是别的记号，要么不贴着字。
    if let Token::Form(_) = first {
        let cued = |found: Option<&(usize, usize)>| found.is_some_and(|one| one.1 == at);
        let before = text[..at].chars().next_back();
        let after = text[end..].chars().next();
        let glued = |one: Option<char>| one.is_some_and(char::is_alphanumeric);
        let cue_next = rest
            .first()
            .and_then(|one| one.cue())
            .is_some_and(|cue| text[end..].starts_with(cue));
        if (glued(before) && !cued(spans.last())) || (glued(after) && !cue_next) {
            return false;
        }
    }
    spans.push((at, end));
    let Some(next) = rest.first() else {
        return true;
    };
    // “按装不用安装”分不清说的是哪个，“不”“勿”开头的凭据前面要停一下。
    let needs_pause = matches!(next, Token::Against(cue) if cue.starts_with(['不', '勿']));
    let mut here = end;
    loop {
        let so_far = spans.len();
        let paused = !needs_pause || text[end..here].chars().any(|one| PAUSES.contains(one));
        if paused && follow(text, here, rest, spans) {
            return true;
        }
        spans.truncate(so_far);
        match text[here..].chars().next() {
            Some(one) if gap(one, *first, *next) => here += one.len_utf8(),
            _ => break,
        }
    }
    spans.pop();
    false
}

/// 各种写法，连同哪几个记号是凭据。
fn patterns<'a>(wrong: &'a str, right: &'a str) -> Vec<Vec<Token<'a>>> {
    use Token::{Against, Cue, Form, Mark};
    let (wrong, right) = (Form(wrong), Form(right));
    let mut all = Vec::new();
    all.extend(FORWARD.map(|cue| vec![wrong, Cue(cue), right]));
    all.extend(REVERSE.map(|cue| vec![right, Against(cue), wrong]));
    for no in WRONG_MARKS {
        for yes in RIGHT_MARKS {
            all.push(vec![wrong, Mark(no), right, Mark(yes)]);
            all.push(vec![right, Mark(yes), wrong, Mark(no)]);
        }
    }
    for (no, yes) in LABELS {
        all.push(vec![Cue(no), wrong, Cue(yes), right]);
        all.push(vec![Cue(yes), right, Cue(no), wrong]);
    }
    all
}

/// `evidence` 是模型说的凭据，要和对上的那一处的凭据是同一个。
pub(super) fn find(text: &str, wrong: &str, right: &str, evidence: &str) -> Option<Found> {
    let evidence = evidence.trim();
    if wrong.is_empty() || right.is_empty() || evidence.is_empty() || !text.contains(evidence) {
        return None;
    }
    for tokens in patterns(wrong, right) {
        let mut cues = tokens.iter().filter_map(|one| one.cue());
        if !cues.any(|cue| cue.contains(evidence) || evidence.contains(cue)) {
            continue;
        }
        for (at, _) in text.char_indices() {
            let mut spans = Vec::new();
            if follow(text, at, &tokens, &mut spans) {
                let weak = tokens
                    .iter()
                    .any(|one| one.cue().is_some_and(|cue| WEAK.contains(&cue)));
                return Some(Found {
                    spans,
                    strength: if weak {
                        Strength::Weak
                    } else if tokens.len() == 3 {
                        Strength::Plain
                    } else {
                        Strength::Marked
                    },
                });
            }
        }
    }
    None
}

const ARROWS: [&str; 4] = ["→", "⇒", "->", "=>"];

/// 这一行是不是在举一个条目：有凭据，凭据后面还跟着字。
fn states_a_pair(line: &str) -> bool {
    FORWARD
        .iter()
        .chain(&REVERSE)
        .chain(&WRONG_MARKS)
        .chain(LABELS.iter().map(|one| &one.0))
        .any(|cue| {
            line.split_once(cue)
                .is_some_and(|one| one.1.chars().any(char::is_alphanumeric))
        })
}

/// 各列写明了、而且错的在前的表头。
fn column_header(row: &[String]) -> bool {
    let found = regular::columns(row);
    let at = |column| found.iter().position(|&one| one == column);
    !found.contains(&Column::Unsure)
        && matches!((at(Column::Wrong), at(Column::Right)), (Some(wrong), Some(right)) if wrong < right)
}

/// 表里有没有写着箭头一类的约定可能是反着用的：图例，或认不出的标题。
pub(super) fn arrows_reversed(rows: &[Vec<String>]) -> bool {
    let has = |text: &str, words: &[&str]| words.iter().any(|word| text.contains(word));
    rows.iter().any(|row| {
        let line = row.join("\t");
        // “左正右误”这样的图例。
        let legend = line.contains('左') && line.contains('右');
        if line.contains("箭头") || (legend && has(&line, &["正", "对", "误", "错"])) {
            return true;
        }
        let sides = ARROWS
            .iter()
            .find_map(|arrow| line[marker(&line, false)..].split_once(arrow))
            .map(|(left, right)| (regular::bare(left), regular::bare(right)));
        if let Some((left, right)) = sides {
            if has(left, &["正确", "规范", "推荐", "现写", "应"])
                && has(right, &["错", "误", "不", "原", "旧"])
            {
                return true;
            }
            if regular::titled(left) && regular::titled(right) {
                return !regular::heading(left, right);
            }
        }
        !column_header(row) && !states_a_pair(&line) && has(&line, &LEGEND)
    })
}

/// 原行里除了对上的几处和行首的序号，有没有别的话或别的记号。
pub(super) fn says_more(text: &str, spans: &[(usize, usize)], skip: usize) -> bool {
    text.char_indices().any(|(at, one)| {
        at >= skip
            && !spans.iter().any(|&(from, to)| from <= at && at < to)
            && !one.is_whitespace()
            && !HARMLESS.contains(one)
    })
}

/// 行首的序号或项目符号占几个字节，不是内容。只空一格的数字（“2 月”）要整张表带序号才算。
pub(super) fn marker(text: &str, numbered_table: bool) -> usize {
    if let Some((length, _)) = numbered(text) {
        let punctuated = text[..length].ends_with(['.', '、', '）', ')', '．']);
        return if punctuated || numbered_table {
            length
        } else {
            0
        };
    }
    let rest = text.trim_start();
    let mut chars = rest.chars();
    let bulleted = match chars.next() {
        Some('\u{2460}'..='\u{24ff}' | '\u{2776}'..='\u{2793}') => true,
        Some('-' | '*') => chars.next().is_some_and(char::is_whitespace),
        Some(one) => BULLETS.contains(one),
        None => false,
    };
    match rest.chars().next() {
        Some(one) if bulleted => text.len() - rest.len() + one.len_utf8(),
        _ => 0,
    }
}

/// 行首的序号：占几个字节，是几号。
pub(super) fn numbered(text: &str) -> Option<(usize, u32)> {
    let rest = text.trim_start();
    let rest = rest.strip_prefix(['（', '(']).unwrap_or(rest);
    let digits = rest.len()
        - rest
            .trim_start_matches(|one: char| one.is_ascii_digit())
            .len();
    let number = rest[..digits].parse().ok()?;
    let after = &rest[digits..];
    let end = after.strip_prefix(['.', '、', '）', ')', '\t', ' ', '．'])?;
    // “3.5 亿”不是序号。
    if after.starts_with(['.', '．']) && end.starts_with(|one: char| one.is_ascii_digit()) {
        return None;
    }
    Some((text.len() - end.len(), number))
}

/// 这一行自己有没有任何一种凭据。
pub(super) fn has_cue(text: &str) -> bool {
    FORWARD
        .iter()
        .chain(&REVERSE)
        .chain(&WRONG_MARKS)
        .chain(LABELS.iter().map(|one| &one.0))
        .any(|cue| text.contains(cue))
}
