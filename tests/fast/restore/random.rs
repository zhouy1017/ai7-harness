//! 随机造两边的改动再合并，拿“整个取哪一边”这条规则对照（assumptions 第 81 条）。
//!
//! 一个书库里的每本书各是一局，所以一次合并对照几十局。改动都走真的改稿和标记接口。种子固定。

use std::collections::BTreeMap;

use ai7_manuscript::paragraphs::{self, ChangeParagraphs, Chapter, Paragraph, ParagraphChange};
use ai7_marks::{Anchor, Decision, Kind, NewMark, Source, State};
use ai7_protocol::{
    ids::{ChapterId, DecisionId, ManuscriptId, MarkId, ParagraphId},
    message::Area,
    ops::restore::{MergeChoice, MergeSide},
    position::Position,
};
use ai7_store::{
    backup::Scope,
    queue::{Write, version},
};

use super::*;

/// 够用的随机数：同一个种子每次都一样。
struct Dice(u64);

impl Dice {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mixed = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB) >> 16
    }

    fn below(&mut self, limit: usize) -> usize {
        (self.next() % limit as u64) as usize
    }

    fn pick<'a, T>(&mut self, from: &'a [T]) -> Option<&'a T> {
        (!from.is_empty()).then(|| &from[self.below(from.len())])
    }

    fn id<T: std::str::FromStr<Err: std::fmt::Debug>>(&mut self) -> T {
        let (high, low) = (self.next() & 0xFFFF_FFFF, self.next() & 0xFFFF_FFFF_FFFF);
        format!("{high:08x}-0000-4000-8000-{low:012x}")
            .parse()
            .unwrap()
    }

    fn words(&mut self) -> String {
        const WORDS: [char; 12] = [
            '灯', '船', '雨', '桥', '钟', '井', '雾', '麦', '炉', '砖', '帆', '霜',
        ];
        (0..3 + self.below(5))
            .map(|_| WORDS[self.below(12)])
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct MarkRow {
    paragraph: String,
    range: (i64, i64),
    quote: String,
    replacement: Option<String>,
    state: String,
}

/// 章号和章名。
type ChapterRow = Option<(String, Option<String>)>;

/// 一本书的正文。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Body {
    /// 段号、文字、从它开始的章。
    paragraphs: Vec<(String, String, ChapterRow)>,
    marks: BTreeMap<String, MarkRow>,
}

impl Body {
    fn shape(&self) -> Vec<(&String, &ChapterRow)> {
        self.paragraphs
            .iter()
            .map(|(id, _, chapter)| (id, chapter))
            .collect()
    }

    fn texts(&self) -> Vec<&String> {
        self.paragraphs.iter().map(|(_, text, _)| text).collect()
    }

    /// 去掉两边都已经没有了的。
    fn without_gone(&self, ours: &Self, theirs: &Self) -> Self {
        let mut left = self.clone();
        let sides = [ours, theirs];
        left.paragraphs
            .retain(|one| sides.iter().any(|side| side.text(&one.0).is_some()));
        left.marks
            .retain(|id, _| sides.iter().any(|side| side.marks.contains_key(id)));
        for (_, _, chapter) in &mut left.paragraphs {
            let same = |side: &&Self| {
                side.paragraphs
                    .iter()
                    .any(|one| one.2.as_ref().map(|c| &c.0) == chapter.as_ref().map(|c| &c.0))
            };
            if !sides.iter().any(same) {
                *chapter = None;
            }
        }
        left
    }

    fn text(&self, id: &str) -> Option<&String> {
        self.paragraphs
            .iter()
            .find(|one| one.0 == id)
            .map(|one| &one.1)
    }
}

/// 读出来，顺便核：外键都成立；说位置找得到的标记，原文真在那里。
fn body(machine: &Machine, at: usize) -> Body {
    let store = machine.shelf().book(book(at));
    let reader = store.read().unwrap();
    let paragraphs: Vec<_> = reader
        .prepare(
            "SELECT p.id, p.text, c.id, c.title FROM paragraphs AS p
             LEFT JOIN chapters AS c ON c.opens = p.id ORDER BY p.place, p.id",
        )
        .unwrap()
        .query_map([], |row| {
            let chapter: Option<String> = row.get(2)?;
            let title = row.get(3)?;
            Ok((row.get(0)?, row.get(1)?, chapter.map(|id| (id, title))))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut body = Body {
        paragraphs,
        marks: BTreeMap::new(),
    };
    let mut query = reader
        .prepare(
            "SELECT id, paragraph, range_start, range_end, quote, replacement, state, placed
             FROM marks",
        )
        .unwrap();
    let mut rows = query.query([]).unwrap();
    while let Some(row) = rows.next().unwrap() {
        let mark = MarkRow {
            paragraph: row.get(1).unwrap(),
            range: (row.get(2).unwrap(), row.get(3).unwrap()),
            quote: row.get(4).unwrap(),
            replacement: row.get(5).unwrap(),
            state: row.get(6).unwrap(),
        };
        if row.get(7).unwrap() {
            // 用的字都在基本平面里，一个字就是一个单位。
            let (from, to) = (mark.range.0 as usize, mark.range.1 as usize);
            let there: Option<String> = body
                .text(&mark.paragraph)
                .map(|text| text.chars().skip(from).take(to - from).collect());
            assert_eq!(
                there.as_ref(),
                Some(&mark.quote),
                "第 {at} 本：批注指错了地方"
            );
        }
        body.marks.insert(row.get(0).unwrap(), mark);
    }
    drop(rows);
    let broken = reader
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .exists([])
        .unwrap();
    assert!(!broken, "第 {at} 本");
    let stray = "SELECT 1 FROM chapters WHERE opens NOT IN (SELECT id FROM paragraphs)";
    assert!(
        !reader.prepare(stray).unwrap().exists([]).unwrap(),
        "第 {at} 本"
    );
    body
}

fn change(write: &mut Write<'_>, manuscript: ManuscriptId, changes: Vec<ParagraphChange>) {
    let change = ChangeParagraphs {
        manuscript,
        base: version(write, None, Area::Text).unwrap(),
        changes,
    };
    paragraphs::change(write, &change).unwrap();
}

fn all(write: &Write<'_>) -> Vec<Paragraph> {
    let ids: Vec<String> = write
        .prepare("SELECT id FROM paragraphs ORDER BY place, id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    ids.iter()
        .map(|id| paragraphs::get(write, id.parse().unwrap()).unwrap())
        .collect()
}

/// 改一处。没有可改的就不改，答假。`shape` 为假的只改字和标记，段落和分章不动。
fn edit_once(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    dice: &mut Dice,
    shape: bool,
) -> bool {
    let now = all(write);
    let Some(one) = dice.pick(&now).cloned() else {
        return false;
    };
    let nth = now.iter().position(|other| other.id == one.id).unwrap();
    let next = now.get(nth + 1).cloned();
    let after = dice.pick(&now).map(|one| one.id);
    let with = |text: String| Paragraph {
        text,
        ..one.clone()
    };
    match dice.below(if shape { 13 } else { 6 }) {
        0 | 1 => {
            let text = format!("{}{}", dice.words(), one.text);
            change(
                write,
                manuscript,
                vec![ParagraphChange::Replace(with(text))],
            );
        }
        2 | 3 => return mark_up(write, manuscript, dice, &one),
        4 | 5 => return decide(write, manuscript, dice),
        6 => {
            // 拆：后半段是新的一段。
            let cut = one.text.char_indices().nth(1).map_or(0, |(at, _)| at);
            let tail = Paragraph {
                id: dice.id(),
                ..Paragraph::body(&one.text[cut..])
            };
            let changes = vec![
                ParagraphChange::Replace(with(one.text[..cut].into())),
                ParagraphChange::Insert {
                    after: Some(one.id),
                    paragraphs: vec![tail],
                },
            ];
            change(write, manuscript, changes);
        }
        7 => {
            // 并：后一段没了，字接到这一段。
            let Some(next) = next else { return false };
            let changes = vec![
                ParagraphChange::Remove(next.id),
                ParagraphChange::Replace(with(format!("{}{}", one.text, next.text))),
            ];
            change(write, manuscript, changes);
        }
        8 => {
            if after == Some(one.id) || now.len() < 2 {
                return false;
            }
            let after = after.filter(|_| dice.below(4) > 0);
            if after.is_none() && nth == 0 || nth > 0 && after == Some(now[nth - 1].id) {
                return false;
            }
            let paragraph = one.id;
            change(
                write,
                manuscript,
                vec![ParagraphChange::Move { paragraph, after }],
            );
        }
        9 => change(write, manuscript, vec![ParagraphChange::Remove(one.id)]),
        10 => {
            let paragraphs = vec![Paragraph {
                id: dice.id(),
                ..Paragraph::body(dice.words())
            }];
            change(
                write,
                manuscript,
                vec![ParagraphChange::Insert { after, paragraphs }],
            );
        }
        _ => {
            // 改章：取消、新设、改名，或者把另一章的开头挪过来。
            let other = now
                .iter()
                .find(|other| other.chapter.is_some() && other.id != one.id);
            let chapter = match (&one.chapter, other, dice.below(3)) {
                (Some(_), _, 0) => None,
                (Some(chapter), _, 1) => Some(Chapter {
                    title: Some(dice.words()),
                    ..chapter.clone()
                }),
                (None, Some(other), 0) => {
                    // 先从原来那段拿下来，再放到这一段，章号不变。
                    let chapter = other.chapter.clone();
                    let bare = Paragraph {
                        chapter: None,
                        ..other.clone()
                    };
                    let moved = Paragraph { chapter, ..one };
                    let changes = [bare, moved].map(ParagraphChange::Replace).to_vec();
                    change(write, manuscript, changes);
                    return true;
                }
                _ => Some(Chapter {
                    id: dice.id::<ChapterId>(),
                    title: (dice.below(2) == 0).then(|| dice.words()),
                }),
            };
            let changed = Paragraph { chapter, ..one };
            change(write, manuscript, vec![ParagraphChange::Replace(changed)]);
        }
    }
    let ids: Vec<ParagraphId> = now.iter().map(|one| one.id).collect();
    ai7_marks::recheck(write, manuscript, &ids).unwrap();
    true
}

fn mark_up(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    dice: &mut Dice,
    on: &Paragraph,
) -> bool {
    let length = on.text.chars().count();
    if length == 0 {
        return false;
    }
    let start = dice.below(length);
    let suggestion = dice.below(3) > 0;
    let mark = NewMark {
        id: dice.id::<MarkId>(),
        kind: if suggestion {
            Kind::Suggestion
        } else {
            Kind::Comment
        },
        anchor: Anchor::At(Position {
            paragraph: on.id,
            start: start as u32,
            end: start as u32 + 1,
        }),
        replacement: suggestion.then(|| dice.words()),
        body: None,
        finding: None,
        round: None,
        source: Source::Editor,
        created_at: None,
    };
    let add = ai7_marks::AddMarks {
        manuscript,
        text: version(write, None, Area::Text).unwrap(),
        marks: vec![mark],
    };
    ai7_marks::add(write, &add).unwrap();
    true
}

/// 处置一条还没处置的建议。接受就把字换掉。
fn decide(write: &mut Write<'_>, manuscript: ManuscriptId, dice: &mut Dice) -> bool {
    type Open = (String, String, u32, u32, String);
    let open: Vec<Open> = write
        .prepare(
            "SELECT id, paragraph, range_start, range_end, replacement FROM marks
             WHERE state = 'open' AND kind = 'suggestion' AND placed = 1 ORDER BY id",
        )
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let Some((mark, on, start, end, replacement)) = dice.pick(&open).cloned() else {
        return false;
    };
    let accepted = dice.below(3) > 0;
    let decision = Decision {
        id: dice.id::<DecisionId>(),
        mark: mark.parse().unwrap(),
        state: if accepted {
            State::Accepted
        } else {
            State::Rejected
        },
        reason: None,
        applied: None,
        at: None,
    };
    let decided = ai7_marks::ChangeMarks {
        manuscript,
        base: version(write, None, Area::Marks).unwrap(),
        changes: vec![ai7_marks::MarkChange::Decide(decision)],
    };
    ai7_marks::change(write, &decided).unwrap();
    if accepted {
        let on = paragraphs::get(write, on.parse().unwrap()).unwrap();
        let old: Vec<char> = on.text.chars().collect();
        let text = [
            old[..start as usize].iter().collect(),
            replacement,
            old[end as usize..].iter().collect::<String>(),
        ]
        .concat();
        let id = on.id;
        change(
            write,
            manuscript,
            vec![ParagraphChange::Replace(Paragraph { text, ..on })],
        );
        ai7_marks::recheck(write, manuscript, &[id]).unwrap();
    }
    true
}

/// 随机改一本书，答改了没有。
fn edit(machine: &Machine, at: usize, seed: u64, shape: bool) -> bool {
    let id = book(at);
    let manuscript = manuscript(at).parse().unwrap();
    let mut touched = false;
    let mut dice = Dice(seed);
    for _ in 0..dice.below(6).min(3) {
        let seed = dice.next();
        let (say, said) = std::sync::mpsc::channel();
        machine
            .shelf()
            .book(id)
            .run(move |write| {
                let _ = say.send(edit_once(write, manuscript, &mut Dice(seed), shape));
                write.touch(id, Area::Text)?;
                write.touch(id, Area::Marks)
            })
            .unwrap();
        touched |= said.recv().unwrap();
    }
    touched
}

/// 段落编号、先后、分章两边都一样时，一段一段地对。`chosen` 是要选的地方一律选的哪一边。
fn check_parts(
    at: usize,
    base: &Body,
    ours: &Body,
    theirs: &Body,
    chosen: Option<&Body>,
    now: &Body,
) {
    assert_eq!(now.shape(), ours.shape(), "第 {at} 本");
    for (id, text, _) in &now.paragraphs {
        let [was, here, there] = [base, ours, theirs].map(|side| side.text(id).unwrap());
        let merged = if here == was || here == there {
            Some(there)
        } else if there == was {
            Some(here)
        } else {
            None
        };
        let picked = chosen.map(|side| side.text(id).unwrap());
        match merged {
            // 字两边都改过，一定问过，用的是选的那一边。
            None => assert_eq!(Some(text), picked, "第 {at} 本 {id}"),
            // 标记两边都动过的段也会问，选了哪边字就是哪边的。
            Some(merged) => {
                assert!(
                    text == merged || Some(text) == picked,
                    "第 {at} 本 {id}：{text}"
                );
            }
        }
    }
    for id in ours.marks.keys().chain(theirs.marks.keys()) {
        let mark = now.marks.get(id);
        // 标记和它所在那段的字，来自同一边：不会一条建议“已接受”，字却没有改。
        let from = [ours, theirs].into_iter().any(|side| {
            let on = side
                .marks
                .get(id)
                .or(ours.marks.get(id))
                .or(theirs.marks.get(id));
            let on = &on.unwrap().paragraph;
            side.marks.get(id) == mark && side.text(on) == now.text(on)
        });
        assert!(from, "第 {at} 本：标记 {id} 和正文来自两边");
    }
}

#[test]
fn random_edits_merge_into_one_side_or_paragraph_by_paragraph() {
    play(10, 1, 89);
}

/// `books` 本书各玩 `rounds` 轮，每轮并过去再并回来。
pub fn play(books: usize, rounds: usize, seed: u64) {
    let mut here = Machine::empty();
    for at in 0..books {
        here.add_book(
            at,
            &format!("样书{at}"),
            &["甲乙丙丁", "戊己庚辛", "壬癸子丑", "寅卯辰巳", "午未申酉"],
        );
    }
    let mut there = here.copy();
    let mut counts = [0; 4];
    for round in 0..rounds {
        let seeds: Vec<u64> = (0..books)
            .map(|at| seed + (round * books + at) as u64 * 7919)
            .collect();
        let games: Vec<_> = seeds
            .iter()
            .enumerate()
            .map(|(at, seed)| {
                let base = body(&here, at);
                assert_eq!(base, body(&there, at), "第 {at} 本：上一轮并完两边一样");
                // 三局里有两局只改字和标记，好走到逐段比的那一条。
                let shape = at % 3 == 0;
                let ours = edit(&here, at, *seed, shape);
                let theirs = edit(&there, at, seed ^ 0xA5A5_5A5A, shape);
                (base, body(&here, at), body(&there, at), ours, theirs)
            })
            .collect();

        let package = there.backup(Scope::Library);
        let opened = here.open(&package).unwrap();
        let seen = opened.preview_merge(here.shelf(), &mut go).unwrap();
        let mut conflicts = Vec::new();
        let mut after = None;
        loop {
            let page = seen.conflicts(after.as_ref());
            conflicts.extend(page.items);
            after = page.next;
            if after.is_none() {
                break;
            }
        }
        let side = |at: usize| match seeds[at] % 2 {
            0 => MergeSide::Ours,
            _ => MergeSide::Theirs,
        };
        let choices: Vec<MergeChoice> = conflicts
            .iter()
            .map(|one| {
                let id = one.book.as_ref().unwrap().id;
                let at = (0..books).find(|at| book(*at) == id).unwrap();
                MergeChoice {
                    record: one.record.clone(),
                    take: side(at),
                }
            })
            .collect();
        here.apply(&opened, &seen, &choices, None).unwrap();
        drop(opened);
        here.restart();

        for (at, (base, ours, theirs, touched_here, touched_there)) in games.iter().enumerate() {
            let now = body(&here, at);
            let asked: Vec<_> = conflicts
                .iter()
                .filter(|one| one.book.as_ref().unwrap().id == book(at))
                .collect();
            let (picked, other) = match side(at) {
                MergeSide::Ours => (ours, theirs),
                MergeSide::Theirs => (theirs, ours),
            };
            match (touched_here, touched_there) {
                (_, false) => {
                    counts[0] += 1;
                    assert!(
                        asked.is_empty() && now == *ours,
                        "第 {at} 本：那边没动过，却变了"
                    );
                }
                (false, true) => {
                    counts[1] += 1;
                    assert!(asked.is_empty(), "第 {at} 本");
                    assert_eq!(now, *theirs, "第 {at} 本：这边没动过，该整个取那边的");
                }
                (true, true) if ours.shape() == theirs.shape() => {
                    counts[2] += 1;
                    let chosen = (!asked.is_empty()).then_some(picked);
                    check_parts(at, base, ours, theirs, chosen, &now);
                }
                // 加了又删掉的、两边都删了的，没有分歧。去掉它们只剩一边动过：不用问，取那一边。
                (true, true) if asked.is_empty() => {
                    let base = base.without_gone(ours, theirs);
                    let changed = if *ours == base { theirs } else { ours };
                    assert!(
                        *ours == base || *theirs == base,
                        "第 {at} 本：都动过，却没有问"
                    );
                    assert_eq!(now, *changed, "第 {at} 本");
                }
                (true, true) => {
                    counts[3] += 1;
                    assert_eq!(asked.len(), 1, "第 {at} 本：{asked:?}");
                    assert_eq!(asked[0].record, manuscript(at));
                    assert_eq!(now, *picked, "第 {at} 本：该完整是选的那一边");
                    if !other.paragraphs.is_empty() {
                        let kept = here.version_texts(at).pop().unwrap();
                        assert!(kept.iter().eq(other.texts()), "第 {at} 本：没选的要存下来");
                    }
                }
            }
        }

        // 同一个包再合一次没有变化；并回那一台，两边一样，不用再选。
        let again = here.preview(&package);
        assert!(!again.changes, "{:?}", again.preview.lines);
        let back = here.backup(Scope::Library);
        assert_eq!(there.preview(&back).preview.conflicts, 0);
        there.merge(&back, None);
        assert!(!there.preview(&back).changes);
    }
    println!(
        "那边没动 {}，只有那边动 {}，逐段 {}，整本 {}",
        counts[0], counts[1], counts[2], counts[3]
    );
    assert!(counts.iter().all(|count| *count > 0), "{counts:?}");
}
