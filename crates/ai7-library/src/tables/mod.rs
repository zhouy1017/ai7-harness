//! 整理字表：怎么分批，收回来怎么逐条核对。不发请求、不落库、不读文件。
//!
//! 规整的表（[`is_regular`]）直接转，不问模型。不规整的用 [`next`] 取下一批、[`receive`] 收应答，
//! 应答原样记进 [`Progress`]；[`arrange`] 随时按行和进度现算出结果，所以停在任何一批再接着做，
//! 结果一样。启用前用 [`sample`] 挑出请编辑抽看的几条，换版用 [`compare`] 列增删改。
//!
//! 方向写反比少收一条坏得多：凡是原行里对不上、同一写法两种说法、或者原行还写着别的话的，
//! 一律待确认，不收。表头不在数据行里，所以不规整的表不拿表头当凭据。
//!
//! 一行是一个格子列表；纯文字的行就是只有一格。行号从 1 起。

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use ai7_protocol::work::terms::{Tag, Tags};
use serde::{Deserialize, Serialize};

mod direction;
mod regular;
#[cfg(test)]
mod tests;
mod tuning;

pub use regular::columns;
use tuning::{ATTEMPTS, BATCH_ROWS, CONDITIONS, CONTEXT_ROWS, CONTINUES, SAMPLE};

/// 表的一列是什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Column {
    Wrong,
    Right,
    Note,
    Unused,
    Unsure,
}

/// 一行为什么没用上。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RowTrouble {
    NoRight,
    NoWrong,
    Same,
    Repeated,
    Unclear,
}

/// 方向的凭据有多硬，从弱到强。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Strength {
    /// 只靠箭头、“改为”这类约定。
    Weak,
    /// “应作”“误作”这类词。
    Plain,
    /// 表头、记号、标签两头都写明了。
    Marked,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub row: u32,
    pub wrong: String,
    pub right: String,
    pub note: Option<String>,
    pub strength: Strength,
}

/// 要编辑确认的一条。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pending {
    pub row: u32,
    pub wrong: String,
    pub right: String,
    pub why: Why,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// 原行里对不出这个方向。
    Direction,
    /// 同一个写法有两种说法。
    Conflict,
    /// 原行还写着别的话，可能是条件、例外或另一条。
    MoreSaid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unused {
    pub row: u32,
    pub trouble: RowTrouble,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Arranged {
    /// 当表头用掉的行。
    pub header: Option<u32>,
    /// 收下的。
    pub entries: Vec<Entry>,
    pub pending: Vec<Pending>,
    /// 没整理进去的行，逐行。
    pub unused: Vec<Unused>,
    /// 有序号的表：按序号该有而没整理出来的有几条。没有序号是 `None`。
    pub missing_numbers: Option<u32>,
    /// 该问的都问完了。
    pub finished: bool,
    used: usize,
}

impl Arranged {
    /// 用上的行数（含表头和条目的续行），加上 `unused` 等于全部行数。
    pub fn used_rows(&self) -> usize {
        self.used
    }
}

/// 模型交的一条。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Proposal {
    pub row: u32,
    pub wrong: String,
    pub right: String,
    /// 凭哪个字判断的方向。
    pub evidence: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    Done,
    CutOff,
    Refused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub end: End,
    pub proposals: Vec<Proposal>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Asked {
    attempts: u32,
    done: bool,
    proposals: BTreeSet<Proposal>,
}

/// 存着的进度：问过的各批，照先后。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progress {
    batches: Vec<Asked>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Batch {
    /// 这一批里的行带的标签。
    pub tags: Tags,
    /// 第一行的行号。
    pub first: u32,
    /// 要整理的行和它的行号。
    pub rows: Vec<(u32, String)>,
    /// 前后各带的几行，只为看懂，不整理。
    pub before: Vec<(u32, String)>,
    pub after: Vec<(u32, String)>,
}

/// 应答对的不是现在该发的那一批。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotCurrent;

impl fmt::Display for NotCurrent {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(
            "这份应答对不上现在该发的那一批，没有记下（WORD_TABLE_NOT_CURRENT）。\
             请按存着的进度重新取下一批。",
        )
    }
}

impl std::error::Error for NotCurrent {}

pub fn is_regular(rows: &[Vec<String>]) -> bool {
    regular::read(rows).is_some()
}

/// 下一批发什么。规整的表和问完了的给 `None`。
pub fn next(rows: &[Vec<String>], progress: &Progress) -> Option<Batch> {
    if is_regular(rows) {
        return None;
    }
    let done = progress.batches.iter().take_while(|one| one.done).count();
    let from = done * BATCH_ROWS;
    if from >= rows.len() {
        return None;
    }
    let to = rows.len().min(from + BATCH_ROWS);
    let lines = |from: usize, to: usize| {
        (from..to)
            .map(|at| (number(at), rows[at].join("\t")))
            .collect()
    };
    Some(Batch {
        tags: Tags::of([Tag::Untrusted]),
        first: number(from),
        rows: lines(from, to),
        before: lines(from.saturating_sub(CONTEXT_ROWS), from),
        after: lines(to, rows.len().min(to + CONTEXT_ROWS)),
    })
}

fn number(at: usize) -> u32 {
    u32::try_from(at + 1).unwrap_or(u32::MAX)
}

/// 收下一批以后，这一批里的行怎样了。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Round {
    pub accepted: Vec<Entry>,
    /// 这一批要整批再问一次。
    pub resend: bool,
    pub pending: Vec<Pending>,
}

/// 收下一份应答。`first` 是发出去的那一批的第一行。没拿到应答的不要调它。
pub fn receive(
    rows: &[Vec<String>],
    progress: &mut Progress,
    first: u32,
    reply: &Reply,
) -> Result<Round, NotCurrent> {
    let batch = next(rows, progress)
        .filter(|batch| batch.first == first)
        .ok_or(NotCurrent)?;
    let last = batch.rows.last().map_or(first, |one| one.0);
    let sent = first..=last;
    let proposals = match reply.end {
        End::Done => &reply.proposals[..],
        // 最后一条可能只写了半截。
        End::CutOff => &reply.proposals[..reply.proposals.len().saturating_sub(1)],
        End::Refused => &[],
    };
    let at = (first as usize - 1) / BATCH_ROWS;
    progress.batches.resize_with(at + 1, Asked::default);
    let asked = &mut progress.batches[at];
    asked.attempts += 1;
    asked.done = reply.end == End::Done || asked.attempts >= ATTEMPTS;
    // 两次的并在一起：方向对不上或互相打架的，核对时自会拦下。
    asked.proposals.extend(
        proposals
            .iter()
            .filter(|one| sent.contains(&one.row))
            .cloned(),
    );
    let resend = !asked.done;
    let arranged = arrange(rows, progress);
    let mut accepted = arranged.entries;
    accepted.retain(|one| sent.contains(&one.row));
    let mut pending = arranged.pending;
    pending.retain(|one| sent.contains(&one.row));
    Ok(Round {
        accepted,
        resend,
        pending,
    })
}

/// 第 `at` 行是不是接着上一行说的。
fn continues(rows: &[Vec<String>], at: usize, numbered_table: bool) -> bool {
    let line = rows[at].join("\t");
    if at == 0 || line.trim().is_empty() || rows[at - 1].join("").trim().is_empty() {
        return false;
    }
    if numbered_table {
        return direction::numbered(&line).is_none();
    }
    let cell_left_empty = rows[at].len() > 1 && rows[at][0].trim().is_empty();
    cell_left_empty
        || line.starts_with(char::is_whitespace)
        || CONTINUES.iter().any(|head| line.starts_with(head))
        || (!direction::has_cue(&line) && CONDITIONS.iter().any(|word| line.contains(word)))
}

/// 整张表带不带序号。
fn numbered_table(rows: &[Vec<String>]) -> bool {
    let lines: Vec<String> = rows.iter().map(|row| row.join("\t")).collect();
    let with_numbers = lines
        .iter()
        .filter(|one| direction::numbered(one).is_some())
        .count();
    let filled = lines.iter().filter(|one| !one.trim().is_empty()).count();
    with_numbers >= 2 && with_numbers * 2 >= filled
}

/// 一行连同它的续行。
struct Group {
    rows: std::ops::Range<usize>,
    text: String,
}

fn groups(rows: &[Vec<String>], numbered_table: bool) -> Vec<Group> {
    let lines: Vec<String> = rows.iter().map(|row| row.join("\t")).collect();
    let mut groups: Vec<Group> = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        match groups.last_mut() {
            Some(group) if continues(rows, at, numbered_table) => {
                group.rows.end = at + 1;
                group.text.push('\n');
                group.text.push_str(line);
            }
            _ => groups.push(Group {
                rows: at..at + 1,
                text: line.clone(),
            }),
        }
    }
    groups
}

/// 一组行里核对出来的。
#[derive(Default)]
struct Checked {
    entries: Vec<Entry>,
    pending: Vec<Pending>,
    trouble: Option<RowTrouble>,
}

fn check(group: &Group, numbered_table: bool, reversed: bool, proposals: &[&Proposal]) -> Checked {
    let row = number(group.rows.start);
    let mut checked = Checked::default();
    let mut spans = Vec::new();
    for one in proposals {
        let (wrong, right) = (regular::bare(&one.wrong), regular::bare(&one.right));
        let trouble = if wrong.is_empty() {
            Some(RowTrouble::NoWrong)
        } else if right.is_empty() {
            Some(RowTrouble::NoRight)
        } else {
            (wrong == right).then_some(RowTrouble::Same)
        };
        if trouble.is_some() {
            checked.trouble = trouble;
            continue;
        }
        let found = direction::find(&group.text, wrong, right, &one.evidence)
            // 写法里带着括号、标点、附注、条件的，照它改会写坏稿子。
            .filter(|_| regular::usable(wrong, right))
            // 反过来也对得上的，原行自己打架。表里写着可能反着用时，只靠约定的凭据不算数。
            .filter(|found| {
                let back = direction::find(&group.text, right, wrong, &one.evidence);
                back.is_none() && !(reversed && found.strength == Strength::Weak)
            });
        match found {
            Some(found) => {
                spans.extend(found.spans);
                checked.entries.push(Entry {
                    row,
                    wrong: wrong.to_owned(),
                    right: right.to_owned(),
                    note: None,
                    strength: found.strength,
                });
            }
            None => checked.pending.push(Pending {
                row,
                wrong: wrong.to_owned(),
                right: right.to_owned(),
                why: Why::Direction,
            }),
        }
    }
    let skip = direction::marker(&group.text, numbered_table);
    if direction::says_more(&group.text, &spans, skip) {
        let held = checked.entries.drain(..).map(|one| Pending {
            row: one.row,
            wrong: one.wrong,
            right: one.right,
            why: Why::MoreSaid,
        });
        checked.pending.extend(held);
    }
    checked
}

/// 同一个写法有两种说法的、两条正好相反的，都撤下来。
fn hold_conflicts(entries: &mut Vec<Entry>, pending: &mut Vec<Pending>) {
    let pairs: BTreeSet<(String, String)> = entries
        .iter()
        .map(|one| (one.wrong.clone(), one.right.clone()))
        .chain(
            pending
                .iter()
                .map(|one| (one.wrong.clone(), one.right.clone())),
        )
        .collect();
    let mut rights: BTreeMap<&str, usize> = BTreeMap::new();
    for (wrong, _) in &pairs {
        *rights.entry(wrong).or_default() += 1;
    }
    entries.retain(|one| {
        let clash = rights[one.wrong.as_str()] > 1
            || pairs.contains(&(one.right.clone(), one.wrong.clone()));
        if clash {
            pending.push(Pending {
                row: one.row,
                wrong: one.wrong.clone(),
                right: one.right.clone(),
                why: Why::Conflict,
            });
        }
        !clash
    });
}

/// 现在整理成了什么样。
pub fn arrange(rows: &[Vec<String>], progress: &Progress) -> Arranged {
    let mut entries = Vec::new();
    let mut pending = Vec::new();
    let mut troubles: BTreeMap<u32, RowTrouble> = BTreeMap::new();
    let mut header = None;
    let finished;
    let groups;
    if let Some(table) = regular::read(rows) {
        finished = true;
        header = table.header;
        groups = Vec::new();
        for entry in table.rows {
            let trouble = if entry.wrong.is_empty() {
                RowTrouble::NoWrong
            } else if entry.right.is_empty() {
                RowTrouble::NoRight
            } else if entry.wrong == entry.right {
                RowTrouble::Same
            } else {
                entries.push(entry);
                continue;
            };
            troubles.insert(entry.row, trouble);
        }
    } else {
        finished = next(rows, progress).is_none();
        let numbered = numbered_table(rows);
        groups = self::groups(rows, numbered);
        let reversed = direction::arrows_reversed(rows);
        let mut by_row: BTreeMap<u32, Vec<&Proposal>> = BTreeMap::new();
        for one in progress.batches.iter().flat_map(|batch| &batch.proposals) {
            by_row.entry(one.row).or_default().push(one);
        }
        for group in &groups {
            let row = number(group.rows.start);
            // 模型把续行当成单独一行交上来的，也归到这一组，不收。
            for at in group.rows.clone().skip(1) {
                for one in by_row.remove(&number(at)).unwrap_or_default() {
                    pending.push(Pending {
                        row,
                        wrong: one.wrong.clone(),
                        right: one.right.clone(),
                        why: Why::Direction,
                    });
                }
            }
            if let Some(proposals) = by_row.get(&row) {
                let checked = check(group, numbered, reversed, proposals);
                entries.extend(checked.entries);
                pending.extend(checked.pending);
                if let Some(trouble) = checked.trouble {
                    troubles.insert(row, trouble);
                }
            }
        }
    }
    hold_conflicts(&mut entries, &mut pending);
    // 同一条写了两遍的，留第一处。
    let mut seen = BTreeSet::new();
    entries.sort_by_key(|one| one.row);
    entries.retain(|one| {
        let new = seen.insert((one.wrong.clone(), one.right.clone()));
        if !new {
            troubles.insert(one.row, RowTrouble::Repeated);
        }
        new
    });
    pending.sort_by(|a, b| (a.row, &a.wrong, &a.right).cmp(&(b.row, &b.wrong, &b.right)));
    pending.dedup_by(|a, b| (a.row, &a.wrong, &a.right) == (b.row, &b.wrong, &b.right));

    let mut used: BTreeSet<u32> = entries.iter().map(|one| one.row).collect();
    for group in &groups {
        if used.contains(&number(group.rows.start)) {
            used.extend(group.rows.clone().map(number));
        }
    }
    used.extend(header);
    let unused = (0..rows.len())
        .filter(|&at| !used.contains(&number(at)))
        .map(|at| {
            let empty = rows[at].iter().all(|cell| cell.trim().is_empty());
            Unused {
                row: number(at),
                trouble: troubles.get(&number(at)).copied().unwrap_or(if empty {
                    RowTrouble::NoWrong
                } else {
                    RowTrouble::Unclear
                }),
            }
        })
        .collect();
    Arranged {
        header,
        missing_numbers: missing_numbers(rows, header, &used),
        used: used.len(),
        entries,
        pending,
        unused,
        finished,
    }
}

/// 序号重新从头起的算另一段，每段该有到它末号那么多条。
fn missing_numbers(rows: &[Vec<String>], header: Option<u32>, used: &BTreeSet<u32>) -> Option<u32> {
    // 列表头已指定错、对两列时，只从明确的序号列取数，避免把年份当序号。
    let headings = header.map(|row| columns(&rows[row as usize - 1]));
    let column = match headings {
        Some(kinds) if kinds.contains(&Column::Wrong) => {
            Some(kinds.iter().position(|&kind| kind == Column::Unused)?)
        }
        _ => None,
    };
    let numbers: Vec<(u32, u32)> = (0..rows.len())
        .filter_map(|at| {
            let found = match column {
                Some(index) => rows[at].get(index)?.trim().parse().ok()?,
                None => direction::numbered(&rows[at].join("\t"))?.1,
            };
            Some((number(at), found))
        })
        .collect();
    if numbers.len() < 2 {
        return None;
    }
    let (mut expected, mut last) = (0u32, 0);
    for &(_, found) in &numbers {
        if found <= last {
            expected = expected.saturating_add(last);
        }
        last = found;
    }
    expected = expected.saturating_add(last);
    let got = numbers.iter().filter(|one| used.contains(&one.0)).count();
    Some(expected.saturating_sub(u32::try_from(got).unwrap_or(u32::MAX)))
}

/// 同一条内容每次排在同一个位置。
fn scatter(entry: &Entry) -> u64 {
    entry
        .wrong
        .bytes()
        .chain([0])
        .chain(entry.right.bytes())
        .fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        })
}

/// 启用前请编辑抽看的几条：凭据弱的优先，同一份表每次挑的一样。照行号排。
pub fn sample(entries: &[Entry]) -> Vec<Entry> {
    let mut picked: Vec<&Entry> = entries.iter().collect();
    picked.sort_by_key(|one| (one.strength, scatter(one), one.row));
    picked.truncate(SAMPLE);
    picked.sort_by_key(|one| one.row);
    picked.into_iter().cloned().collect()
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Changes {
    pub added: Vec<Entry>,
    pub removed: Vec<Entry>,
    /// 同一个错的写法，改成了什么或备注变了：旧的、新的。
    pub changed: Vec<(Entry, Entry)>,
}

/// 按错的写法对。挪了行、凭据不同都不算改。
pub fn compare(old: &[Entry], new: &[Entry]) -> Changes {
    let by_wrong = |list: &[Entry]| -> BTreeMap<String, Entry> {
        list.iter()
            .map(|one| (one.wrong.clone(), one.clone()))
            .collect()
    };
    let (mut old, new) = (by_wrong(old), by_wrong(new));
    let mut changes = Changes::default();
    for (wrong, entry) in new {
        match old.remove(&wrong) {
            None => changes.added.push(entry),
            Some(before) if (&before.right, &before.note) != (&entry.right, &entry.note) => {
                changes.changed.push((before, entry));
            }
            Some(_) => {}
        }
    }
    changes.removed = old.into_values().collect();
    changes
}
