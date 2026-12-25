//! 随机造两边的改动再合并，拿“整个取哪一边”这条规则对照（assumptions 第 81、84 条）；
//! 再让三台电脑乱着次序合并，看有没有字不见了。
//!
//! 一个书库里的每本书各是一局，所以一次合并对照几十局。改动都走真的改稿和标记接口。种子固定。

use std::collections::{BTreeMap, HashMap, HashSet};

use ai7_manuscript::paragraphs::{self, ChangeParagraphs, Chapter, Paragraph, ParagraphChange};
use ai7_marks::{Anchor, Decision, Kind, NewMark, Source, State};
use ai7_protocol::{
    ids::{ChapterId, DecisionId, ManuscriptId, MarkId, ParagraphId},
    message::Area,
    ops::restore::{MergeChoice, MergeConflict, MergeSide},
    position::Position,
};
use ai7_store::{
    backup::Scope,
    queue::{Write, version},
};

use super::*;

/// 够用的随机数：同一个种子每次都一样。
pub struct Dice(pub u64);

impl Dice {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mixed = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB) >> 16
    }

    pub fn below(&mut self, limit: usize) -> usize {
        (self.next() % limit as u64) as usize
    }

    pub fn pick<'a, T>(&mut self, from: &'a [T]) -> Option<&'a T> {
        (!from.is_empty()).then(|| &from[self.below(from.len())])
    }

    pub fn id<T: std::str::FromStr<Err: std::fmt::Debug>>(&mut self) -> T {
        let (high, low) = (self.next() & 0xFFFF_FFFF, self.next() & 0xFFFF_FFFF_FFFF);
        format!("{high:08x}-0000-4000-8000-{low:012x}")
            .parse()
            .unwrap()
    }

    /// 几个字。常用汉字里随便取，几乎不会重，所以认得出哪个字不见了。
    pub fn words(&mut self) -> String {
        (0..3 + self.below(5))
            .map(|_| char::from_u32(0x4E00 + self.below(0x51A6) as u32).unwrap())
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkRow {
    paragraph: String,
    range: (i64, i64),
    quote: String,
    replacement: Option<String>,
    state: String,
}

/// 章号和章名。
pub type ChapterRow = Option<(String, Option<String>)>;

/// 一本书的正文。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Body {
    /// 段号、文字、从它开始的章。
    pub paragraphs: Vec<(String, String, ChapterRow)>,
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
pub fn body(machine: &Machine, at: usize) -> Body {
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

/// 改一处。没有可改的就不改，答假。`shape` 为假的只改字和标记，段落和分章不动；剪一截贴到别的段也算改字。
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
    match dice.below(if shape { 14 } else { 7 }) {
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
            let to = now.iter().find(|to| Some(to.id) == after);
            let Some(to) = to.filter(|to| to.id != one.id && !one.text.is_empty()) else {
                return false;
            };
            let mut left: Vec<char> = one.text.chars().collect();
            let start = dice.below(left.len());
            let end = start + 1 + dice.below(left.len() - start);
            let moved: Vec<char> = left.drain(start..end).collect();
            let mut text: Vec<char> = to.text.chars().collect();
            let at = dice.below(text.len() + 1);
            text.splice(at..at, moved);
            let pasted = Paragraph {
                text: text.into_iter().collect(),
                ..to.clone()
            };
            let changes = [with(left.into_iter().collect()), pasted];
            change(
                write,
                manuscript,
                changes.map(ParagraphChange::Replace).to_vec(),
            );
        }
        7 => {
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
        8 => {
            // 并：后一段没了，字接到这一段。
            let Some(next) = next else { return false };
            let changes = vec![
                ParagraphChange::Remove(next.id),
                ParagraphChange::Replace(with(format!("{}{}", one.text, next.text))),
            ];
            change(write, manuscript, changes);
        }
        9 => {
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
        10 => change(write, manuscript, vec![ParagraphChange::Remove(one.id)]),
        11 => {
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

/// 改过的每一步以后，各段的字。
type Steps = Vec<HashMap<String, String>>;

/// 随机改一本书，答走过的每一步。空的是没有改。
fn edit(machine: &Machine, at: usize, seed: u64, shape: bool) -> Steps {
    let id = book(at);
    let manuscript = manuscript(at).parse().unwrap();
    let mut steps = Steps::new();
    let mut dice = Dice(seed);
    for _ in 0..dice.below(6).min(3) {
        let seed = dice.next();
        let (say, said) = std::sync::mpsc::channel();
        machine
            .shelf()
            .book(id)
            .run(move |write| {
                if edit_once(write, manuscript, &mut Dice(seed), shape) {
                    let texts = all(write).into_iter();
                    let _ = say.send(texts.map(|one| (one.id.to_string(), one.text)).collect());
                }
                write.touch(id, Area::Text)?;
                write.touch(id, Area::Marks)
            })
            .unwrap();
        steps.extend(said);
    }
    steps
}

/// 段落编号、先后、分章两边都一样时，一段一段地对。`chosen` 是要选的地方一律选的哪一边。
fn check_parts(
    at: usize,
    base: &Body,
    [ours, theirs]: [&Body; 2],
    [our_steps, their_steps]: [&Steps; 2],
    chosen: Option<&Body>,
    now: &Body,
) {
    assert_eq!(now.shape(), ours.shape(), "第 {at} 本");
    for (id, text, _) in &now.paragraphs {
        let [was, here, there] = [base, ours, theirs].map(|side| side.text(id).unwrap());
        let passed = |steps: &Steps, text| steps.iter().any(|step| step.get(id) == Some(text));
        // 两边可能各自走出了同样的一步（接受了同一条建议），一边又接着改：后走的那边更新。
        let merged = if here == was || here == there || passed(their_steps, here) {
            Some(there)
        } else if there == was || passed(our_steps, there) {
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

#[test]
fn three_machines_merging_in_any_order_lose_no_words() {
    play_three(6, 3, 7);
}

/// 是第几本书的冲突。
pub fn which(one: &MergeConflict) -> usize {
    let id = one.book.as_ref().unwrap().id.to_string();
    id[id.len() - 12..].parse::<usize>().unwrap() - 1
}

/// 合并进 `here` 并重启，每一处照 `side` 选。返回问了哪些、各选了哪边。
pub fn merge_choosing(
    here: &mut Machine,
    package: &std::path::Path,
    mut side: impl FnMut(&MergeConflict) -> MergeSide,
) -> Vec<(MergeConflict, MergeSide)> {
    let opened = here.open(package).unwrap();
    let seen = opened.preview_merge(here.shelf(), &mut go).unwrap();
    let mut asked = Vec::new();
    let mut after = None;
    loop {
        let page = seen.conflicts(after.as_ref());
        asked.extend(page.items.into_iter().map(|one| {
            let take = side(&one);
            (one, take)
        }));
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    let choices: Vec<_> = asked
        .iter()
        .map(|(one, take)| MergeChoice {
            record: one.record.clone(),
            take: *take,
        })
        .collect();
    here.apply(&opened, &seen, &choices, None).unwrap();
    drop(opened);
    here.restart();
    asked
}

/// 没选上的那边，整本正文在某个版本里。
fn assert_kept(machine: &Machine, at: usize, unchosen: &Body) {
    let versions = machine.version_texts(at);
    assert!(
        unchosen.paragraphs.is_empty()
            || versions.iter().any(|kept| kept.iter().eq(unchosen.texts())),
        "第 {at} 本：没选的要存下来"
    );
}

/// 三台电脑各改各的，每轮随便挑两台，一台的备份合进另一台，每一处随便选。
///
/// 只认一条：没有人删过的字不会不见。两边都有的，或者一边有、另一边从来没见过的，
/// 合完要么在正文里，要么在某个版本里。
pub fn play_three(books: usize, rounds: usize, seed: u64) {
    let first = Machine::empty();
    for at in 0..books {
        first.add_book(
            at,
            &format!("样书{at}"),
            &["甲乙丙丁", "戊己庚辛", "壬癸子丑", "寅卯辰巳"],
        );
    }
    let mut machines = [first.copy(), first.copy(), first];
    let words = |body: &Body| -> HashSet<char> {
        body.texts()
            .into_iter()
            .flat_map(|text| text.chars())
            .collect()
    };
    let start: Vec<_> = (0..books)
        .map(|at| words(&body(&machines[0], at)))
        .collect();
    // 每台的每本书里出现过的字，合并时把对方的来历也收了过来。
    let mut met = [start.clone(), start.clone(), start];
    let mut dice = Dice(seed);
    let (mut parts, mut wholes, mut mixed) = (0, 0, 0);
    for round in 0..rounds {
        for (nth, machine) in machines.iter().enumerate() {
            for (at, met) in met[nth].iter_mut().enumerate() {
                // 一半的书只改字和标记，走逐段比的那一条。
                if dice.below(3) > 0 && !edit(machine, at, dice.next(), at % 2 == 0).is_empty() {
                    met.extend(words(&body(machine, at)));
                }
            }
        }
        let to = dice.below(3);
        let from = (to + 1 + dice.below(2)) % 3;
        let package = machines[from].backup(Scope::Library);
        if dice.below(3) == 0 {
            ai7_store::restore::clean_history(machines[from].shelf(), &mut go).unwrap();
        }
        let before = [to, from]
            .map(|nth| -> Vec<Body> { (0..books).map(|at| body(&machines[nth], at)).collect() });
        let here = &mut machines[to];
        let asked = merge_choosing(here, &package, |_| match dice.below(2) {
            0 => MergeSide::Ours,
            _ => MergeSide::Theirs,
        });
        for at in 0..books {
            let tag = format!("种子 {seed} 第 {round} 轮 {from}→{to} 第 {at} 本");
            let [ours, theirs] = [0, 1].map(|side| &before[side][at]);
            let picked = |side| {
                asked
                    .iter()
                    .any(|(one, took)| which(one) == at && *took == side)
            };
            let (kept_ours, kept_theirs) = (picked(MergeSide::Ours), picked(MergeSide::Theirs));
            if kept_theirs {
                assert_kept(here, at, ours);
            }
            if kept_ours {
                assert_kept(here, at, theirs);
            }
            let whole = asked.iter().any(|(one, _)| one.record == manuscript(at));
            wholes += usize::from(whole);
            parts += usize::from(!whole && (kept_ours || kept_theirs));
            mixed += usize::from(kept_ours && kept_theirs);

            let mut found = words(&body(here, at));
            for version in here.version_texts(at) {
                found.extend(version.iter().flat_map(|text| text.chars()));
            }
            let (ours, theirs) = (words(ours), words(theirs));
            for (word, there) in ours
                .iter()
                .map(|word| (word, theirs.contains(word) || !met[from][at].contains(word)))
                .chain(
                    theirs
                        .iter()
                        .map(|word| (word, ours.contains(word) || !met[to][at].contains(word))),
                )
            {
                assert!(!there || found.contains(word), "{tag}：“{word}”不见了");
            }
            let unsaid = here.in_book(
                at,
                "SELECT id FROM marks WHERE state <> 'open' AND NOT EXISTS
                     (SELECT 1 FROM mark_decisions AS d WHERE d.mark = marks.id
                          AND d.decision = marks.state)",
            );
            assert!(unsaid.is_empty(), "{tag}：处置过的标记没有处置记录");
            let theirs = met[from][at].clone();
            met[to][at].extend(theirs);
        }
        let again = here.preview(&package);
        assert!(
            !again.changes,
            "种子 {seed} 第 {round} 轮 {from}→{to}：{:?}",
            again.preview.lines
        );
        // 并回去不用再选：刚才选过的就是定了。
        let back = machines[to].backup(Scope::Library);
        assert_eq!(
            machines[from].preview(&back).preview.conflicts,
            0,
            "种子 {seed} 第 {round} 轮 {from}→{to}"
        );
    }
    println!("逐段选 {parts}，其中两边都选过 {mixed}，整本选 {wholes}");
    assert!(parts > 0 && wholes > 0 && mixed > 0);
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
    let mut mixed = 0;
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
                let our_steps = edit(&here, at, *seed, shape);
                let their_steps = edit(&there, at, seed ^ 0xA5A5_5A5A, shape);
                (
                    base,
                    body(&here, at),
                    body(&there, at),
                    our_steps,
                    their_steps,
                )
            })
            .collect();

        let package = there.backup(Scope::Library);
        let side = |at: usize| match seeds[at] % 2 {
            0 => MergeSide::Ours,
            _ => MergeSide::Theirs,
        };
        let conflicts = merge_choosing(&mut here, &package, |one| side(which(one)));

        for (at, (base, ours, theirs, our_steps, their_steps)) in games.iter().enumerate() {
            let now = body(&here, at);
            let asked: Vec<_> = conflicts
                .iter()
                .map(|(one, _)| one)
                .filter(|one| which(one) == at)
                .collect();
            let (picked, other) = match side(at) {
                MergeSide::Ours => (ours, theirs),
                MergeSide::Theirs => (theirs, ours),
            };
            match (!our_steps.is_empty(), !their_steps.is_empty()) {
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
                    if chosen.is_some() {
                        assert_kept(&here, at, other);
                    }
                    // 这边有那边没见过的改字，别处又取了那边的字：不管问没问，这边原来的都要存。
                    let changed = ours.paragraphs.iter().any(|(id, text, _)| {
                        let met = |step: &HashMap<_, _>| step.get(id) == Some(text);
                        [base, theirs]
                            .iter()
                            .all(|side| side.text(id) != Some(text))
                            && !their_steps.iter().any(met)
                    });
                    if changed && now.texts() != ours.texts() {
                        mixed += 1;
                        assert_kept(&here, at, ours);
                    }
                    let steps = [our_steps, their_steps];
                    check_parts(at, base, [ours, theirs], steps, chosen, &now);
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
                        assert_kept(&here, at, other);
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
        "那边没动 {}，只有那边动 {}，逐段 {}（两边的字掺在一起 {mixed}），整本 {}",
        counts[0], counts[1], counts[2], counts[3]
    );
    assert!(counts.iter().all(|count| *count > 0), "{counts:?}");
}
