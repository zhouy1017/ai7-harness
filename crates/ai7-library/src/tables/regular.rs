//! 规整的字表直接转。认得出哪列错哪列对、而且全表一致才算；拿不准就算不规整。

use super::{Column, Entry, Strength, direction, tuning::*};

pub(super) struct Regular {
    /// 表头占的行。
    pub header: Option<u32>,
    /// 每个数据行抄出来的条目；格子空的也在，由调用方分。
    pub rows: Vec<Entry>,
}

fn squeezed(cell: &str) -> String {
    cell.chars().filter(|one| !one.is_whitespace()).collect()
}

/// 表头的每一列是什么。
pub fn columns(header: &[String]) -> Vec<Column> {
    header
        .iter()
        .map(|cell| {
            let cell = squeezed(cell);
            let cell = cell.as_str();
            if WRONG_HEADS.contains(&cell) {
                Column::Wrong
            } else if RIGHT_HEADS.contains(&cell) {
                Column::Right
            } else if NOTE_HEADS.contains(&cell) {
                Column::Note
            } else if NUMBER_HEADS.contains(&cell) {
                Column::Unused
            } else {
                Column::Unsure
            }
        })
        .collect()
}

/// 中日韩的字：旁边不该有空白。
fn wide(one: char) -> bool {
    one >= '\u{2e80}'
}

fn letter(one: Option<char>) -> bool {
    // 圈号在 Unicode 里也算数字，这里不算字。
    one.is_some_and(|one| {
        one.is_alphanumeric() && !matches!(one, '\u{2460}'..='\u{24ff}' | '\u{2776}'..='\u{2793}')
    })
}

/// 剥掉写法外面成对的引号。
pub(super) fn bare(form: &str) -> &str {
    let form = form.trim();
    QUOTE_PAIRS
        .iter()
        .find_map(|&(open, close)| form.strip_prefix(open)?.strip_suffix(close))
        .map_or(form, str::trim)
}

/// 一格里只有一个干净的写法：字母、数字、汉字和少数记号，没有括号、并列、标点和凭据词。
fn clean(form: &str) -> bool {
    // 只认两种写法之间独立的 or，不拆单词里的字母。
    if form
        .as_bytes()
        .windows(4)
        .any(|word| word.eq_ignore_ascii_case(b" or "))
    {
        return false;
    }
    let around = |at: usize, one: char| {
        (
            form[..at].chars().next_back(),
            form[at + one.len_utf8()..].chars().next(),
        )
    };
    let allowed = form.char_indices().all(|(at, one)| {
        if letter(Some(one)) || UNIT_SIGNS.contains(one) || "《》".contains(one) {
            return true;
        }
        let (before, after) = around(at, one);
        if one == ' ' {
            // 只有两个西文词之间的空格算写法的一部分。
            letter(before) && letter(after) && !before.is_some_and(wide) && !after.is_some_and(wide)
        } else {
            INNER_SIGNS.contains(one) && letter(before) && letter(after)
        }
    });
    allowed
        && !["除外", "例外"]
            .iter()
            .chain(&FORWARD)
            .chain(&REVERSE)
            .any(|cue| form.contains(cue))
}

/// 这一对能不能照着改稿子：两个写法都干净，也没有哪一边多带了条件或第二种说法。
pub(super) fn usable(wrong: &str, right: &str) -> bool {
    let one_side = wrong.is_empty() || right.is_empty();
    clean(wrong)
        && clean(right)
        && (one_side
            || ADDED
                .iter()
                .all(|word| wrong.matches(word).count() == right.matches(word).count()))
}

/// 这一格像不像标题，而不是一个写法。
pub(super) fn titled(cell: &str) -> bool {
    let cell = squeezed(cell);
    let cell = bare(&cell);
    if TITLE_NOUNS.iter().any(|word| cell.contains(word)) {
        return true;
    }
    // 从头起能不能整个用标题词拼出来。
    let mut reached = vec![false; cell.len() + 1];
    reached[0] = true;
    for at in 0..cell.len() {
        if reached[at] {
            for part in TITLE_PARTS {
                if cell[at..].starts_with(part) {
                    reached[at + part.len()] = true;
                }
            }
        }
    }
    !cell.is_empty() && reached[cell.len()]
}

/// 认得的“错→对”标题。
pub(super) fn heading(wrong: &str, right: &str) -> bool {
    WRONG_HEADS.contains(&wrong) && RIGHT_HEADS.contains(&right)
}

fn blank(row: &[String]) -> bool {
    row.iter().all(|cell| cell.trim().is_empty())
}

fn by_header(rows: &[Vec<String>]) -> Option<Regular> {
    let at = rows.iter().position(|row| !blank(row))?;
    let found = columns(&rows[at]);
    let only = |column| {
        let mut places = (0..found.len()).filter(|&one| found[one] == column);
        places.next().filter(|_| places.next().is_none())
    };
    let (wrong, right) = (only(Column::Wrong)?, only(Column::Right)?);
    if found.contains(&Column::Unsure) {
        return None;
    }
    let numbering = only(Column::Unused);
    if numbering.is_none() && found.contains(&Column::Unused) {
        return None;
    }
    let mut entries = Vec::new();
    for (row, cells) in (1u32..).zip(rows).skip(at + 1) {
        if blank(cells) {
            continue;
        }
        if cells.len() > found.len() && !blank(&cells[found.len()..]) {
            return None;
        }
        let cell = |at: usize| cells.get(at).map_or("", |one| one.trim()).to_owned();
        let note: Vec<String> = (0..found.len())
            .filter(|&one| found[one] == Column::Note)
            .map(cell)
            .filter(|one| !one.is_empty())
            .collect();
        // 错的那格空着、这一行又没有自己的序号，是接着上一行说的，直接转会把它丢掉。
        if cell(wrong).is_empty() && numbering.is_none_or(|at| cell(at).is_empty()) {
            return None;
        }
        let entry = Entry {
            row,
            wrong: bare(&cell(wrong)).to_owned(),
            right: bare(&cell(right)).to_owned(),
            note: (!note.is_empty()).then(|| note.join("；")),
            strength: Strength::Marked,
        };
        // 中途又来一行表头，多半是接了另一张表，列的左右可能换了。
        if titled(&entry.wrong) && titled(&entry.right)
            || numbering.is_some_and(|at| {
                let value = cell(at);
                !value.is_empty() && !value.bytes().all(|one| one.is_ascii_digit())
            })
        {
            return None;
        }
        if !usable(&entry.wrong, &entry.right) {
            return None;
        }
        entries.push(entry);
    }
    Some(Regular {
        header: u32::try_from(at + 1).ok(),
        rows: entries,
    })
}

/// 每一行都是“错 → 对”。
fn by_arrow(rows: &[Vec<String>]) -> Option<Regular> {
    if direction::arrows_reversed(rows) {
        return None;
    }
    let mut regular = Regular {
        header: None,
        rows: Vec::new(),
    };
    for (row, cells) in (1u32..).zip(rows) {
        if blank(cells) {
            continue;
        }
        let line = cells.join("\t");
        let line = &line[direction::marker(&line, false)..];
        let mut arrows = ["→", "⇒", "->", "=>"]
            .iter()
            .flat_map(|arrow| line.match_indices(arrow));
        let (at, arrow) = arrows.next()?;
        if arrows.next().is_some() {
            return None;
        }
        let (wrong, right) = (bare(&line[..at]), bare(&line[at + arrow.len()..]));
        if wrong.is_empty() && right.is_empty() {
            return None;
        }
        let first = regular.header.is_none() && regular.rows.is_empty();
        // 第一行是“错误→正确”这样的标题。
        if first && heading(wrong, right) {
            regular.header = Some(row);
            continue;
        }
        // 别的标题认不出哪边对；第一行有一边像标题就当它是。
        let title = if first {
            titled(wrong) || titled(right)
        } else {
            titled(wrong) && titled(right)
        };
        if title || !usable(wrong, right) {
            return None;
        }
        regular.rows.push(Entry {
            row,
            wrong: wrong.to_owned(),
            right: right.to_owned(),
            note: None,
            strength: Strength::Weak,
        });
    }
    (!regular.rows.is_empty()).then_some(regular)
}

pub(super) fn read(rows: &[Vec<String>]) -> Option<Regular> {
    by_header(rows).or_else(|| by_arrow(rows))
}
