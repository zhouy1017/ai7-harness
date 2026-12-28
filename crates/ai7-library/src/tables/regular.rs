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

/// 一格里只有一个干净的写法：没有括号、并列、标点和凭据词。
pub(super) fn clean(form: &str) -> bool {
    let banned = "（）()【】[]/／、，,；;：:。？！?!→←⇒⇐<>=×√✓✗\t\n";
    !form.chars().any(|one| banned.contains(one))
        && !form.starts_with('-')
        && !form.ends_with('-')
        && !["->", "=>", "除外", "例外"]
            .iter()
            .chain(&FORWARD)
            .chain(&REVERSE)
            .any(|cue| form.contains(cue))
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
        let entry = Entry {
            row,
            wrong: cell(wrong),
            right: cell(right),
            note: (!note.is_empty()).then(|| note.join("；")),
            strength: Strength::Marked,
        };
        // 中途又来一行表头，多半是接了另一张表，列的左右可能换了。
        let head = |form: &str| WRONG_HEADS.contains(&form) || RIGHT_HEADS.contains(&form);
        if head(&entry.wrong) && head(&entry.right) {
            return None;
        }
        if !clean(&entry.wrong) || !clean(&entry.right) {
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
        let mut arrows = ["→", "⇒", "->", "=>"]
            .iter()
            .flat_map(|arrow| line.match_indices(arrow));
        let (at, arrow) = arrows.next()?;
        if arrows.next().is_some() {
            return None;
        }
        let (wrong, right) = (line[..at].trim(), line[at + arrow.len()..].trim());
        if wrong.is_empty() && right.is_empty() || !clean(wrong) || !clean(right) {
            return None;
        }
        if wrong.contains('\t') || right.contains('\t') {
            return None;
        }
        // 第一行是“错误→正确”这样的标题。
        if regular.header.is_none()
            && regular.rows.is_empty()
            && WRONG_HEADS.contains(&wrong)
            && RIGHT_HEADS.contains(&right)
        {
            regular.header = Some(row);
            continue;
        }
        if WRONG_HEADS.contains(&right) || RIGHT_HEADS.contains(&wrong) {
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
