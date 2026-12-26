//! 合并以后的撤销：没合进新正文的照旧能撤，也照旧只撤到最近一次恢复；换过正文的不能撤到合并以前
//! （assumptions 第 97 条）。

use std::collections::HashMap;

use ai7_manuscript::{
    edit::{self, Edited},
    paragraphs::{self, ChangeParagraphs, ParagraphChange},
};
use ai7_marks::{Anchor, Kind, NewMark, Source};
use ai7_protocol::{
    error::{ErrorKind, UndoRefused},
    ids::{IntentId, ManuscriptId, MarkId, ParagraphId, RestoreId, RoundId, VersionId},
    message::Area,
    ops::{
        manuscript::{
            Chapter, CommitEdit, EditChange, EditHistory, EditKind, Half, NewParagraph,
            ReadEditHistory, TextChange, UndoEdit,
        },
        restore::MergeSide,
    },
    position::Position,
};
use ai7_store::{
    backup::Scope,
    not_written,
    queue::{Write, version},
};

use super::{
    random::{Body, Dice, body, merge_choosing, which},
    *,
};

fn id(at: usize) -> ManuscriptId {
    manuscript(at).parse().unwrap()
}

fn paragraph(machine: &Machine, at: usize, nth: usize) -> ParagraphId {
    body(machine, at).paragraphs[nth].0.parse().unwrap()
}

/// 改稿一步，照服务的样子写。返回这一步的号。
fn commit(machine: &Machine, at: usize, change: EditChange) -> Result<IntentId, ErrorKind> {
    let (manuscript, intent) = (id(at), IntentId::random());
    let done = machine.shelf().book(book(at)).run(move |write| {
        let asked = CommitEdit {
            manuscript,
            base: version(write, None, Area::Text)?,
            intent,
            changes: vec![change.clone()],
        };
        let edited = edit::commit_edit(write, &asked)?;
        let marks = ai7_marks::follow(write, &edited)?;
        edit::log(write, &edited, &marks)
    });
    done.map(|_| intent).map_err(|error| error.kind)
}

/// 在第 `nth` 段前面打几个字。
fn type_in(machine: &Machine, at: usize, nth: usize, text: &str) -> IntentId {
    let change = TextChange {
        paragraph: paragraph(machine, at, nth),
        start: 0,
        end: 0,
        text: text.to_owned(),
        before_anchors: false,
    };
    commit(machine, at, EditChange::Text(change)).unwrap()
}

fn remove(machine: &Machine, at: usize, nth: usize) -> IntentId {
    let paragraph = paragraph(machine, at, nth);
    commit(machine, at, EditChange::Remove { paragraph }).unwrap()
}

/// 在第 `nth` 段头一个字上加一条批注，也是一步。
fn comment(machine: &Machine, at: usize, nth: usize) -> IntentId {
    let (manuscript, intent, mark) = (id(at), IntentId::random(), MarkId::random());
    let paragraph = paragraph(machine, at, nth);
    machine
        .shelf()
        .book(book(at))
        .run(move |write| {
            let edited = Edited::marks_only(write, manuscript, intent, EditKind::Mark)?;
            let new = NewMark {
                id: mark,
                kind: Kind::Comment,
                anchor: Anchor::At(Position {
                    paragraph,
                    start: 0,
                    end: 1,
                }),
                replacement: None,
                body: Some("再想想".into()),
                finding: None,
                round: None,
                source: Source::Editor,
                created_at: None,
            };
            let add = ai7_marks::AddMarks {
                manuscript,
                text: version(write, None, Area::Text)?,
                marks: vec![new],
            };
            ai7_marks::add(write, &add)?;
            let step = edit::MarkStep {
                mark,
                paragraph,
                before: None,
                after: ai7_marks::snapshot(write, mark)?,
            };
            edit::log(write, &edited, &[step])
        })
        .unwrap();
    intent
}

/// 撤销一步，返回这次撤销自己的号；再撤销它就是重做。
fn undo(machine: &Machine, at: usize, undoes: IntentId) -> Result<IntentId, ErrorKind> {
    let (manuscript, intent) = (id(at), IntentId::random());
    let write = move |write: &mut Write<'_>| {
        let asked = UndoEdit {
            manuscript,
            base: edit::history_version(write)?,
            intent,
            undoes,
        };
        let (edited, back) = edit::undo(write, &asked, ai7_marks::snapshot)?;
        let mut marks = ai7_marks::follow(write, &edited)?;
        marks.extend(ai7_marks::put_back(write, manuscript, &back)?);
        edit::log(write, &edited, &marks)
    };
    let done = machine.shelf().book(book(at)).run(write);
    done.map(|_| intent).map_err(|error| error.kind)
}

fn history(machine: &Machine, at: usize) -> EditHistory {
    let read = ReadEditHistory { manuscript: id(at) };
    let store = machine.shelf().book(book(at));
    let mut reader = store.read().unwrap();
    edit::history(&mut reader, &read).unwrap().0
}

/// 现在能撤销的是哪一步。
fn undoable(machine: &Machine, at: usize) -> Option<IntentId> {
    history(machine, at).undo.map(|step| step.intent)
}

/// 恢复到 `texts` 那样，照“恢复到旧版”的样子记账。`returns` 是从哪一次恢复返回。
fn restore(machine: &Machine, at: usize, texts: Vec<String>, returns: Option<&str>) {
    let manuscript = id(at);
    let returns = returns.map(str::to_owned);
    machine
        .shelf()
        .book(book(at))
        .run(move |write| {
            let ids: Vec<String> = write
                .prepare("SELECT id FROM paragraphs ORDER BY place, id")
                .and_then(|mut query| query.query_map([], |row| row.get(0))?.collect())
                .unwrap();
            let ids: Vec<ParagraphId> = ids.iter().map(|id| id.parse().unwrap()).collect();
            let mut changes = Vec::new();
            for (id, text) in ids.iter().zip(&texts) {
                let mut one = paragraphs::get(write, *id)?;
                one.text.clone_from(text);
                changes.push(ParagraphChange::Replace(one));
            }
            let change = ChangeParagraphs {
                manuscript,
                base: version(write, None, Area::Text)?,
                changes,
            };
            paragraphs::change(write, &change)?;
            ai7_marks::recheck(write, manuscript, &ids)?;
            write
                .execute(
                    "INSERT INTO restores (id, manuscript, kind, target, kept, returns,
                                           text_version, marks_version, last_decision)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0)",
                    (
                        RestoreId::random().to_string(),
                        manuscript.to_string(),
                        returns.as_ref().map_or("restore", |_| "return"),
                        VersionId::random().to_string(),
                        VersionId::random().to_string(),
                        &returns,
                        version(write, None, Area::Text)?.0 as i64,
                        version(write, None, Area::Marks)?.0 as i64,
                    ),
                )
                .map(drop)
                .map_err(not_written)
        })
        .unwrap();
}

fn two() -> (Machine, Machine) {
    let here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙"]);
    let there = here.copy();
    (here, there)
}

fn all(texts: [&str; 3]) -> Vec<String> {
    texts.map(str::to_owned).to_vec()
}

/// 把 `there` 合进 `here`，要选的都选 `side`；再合一次没有变化。
fn merge(here: &mut Machine, there: &Machine, side: MergeSide) {
    let package = there.backup(Scope::Library);
    here.merge(&package, Some(side));
    let again = here.preview(&package);
    assert!(!again.changes, "{:?}", again.preview.lines);
}

/// 那台电脑改得多，版本号大得多。它恢复过旧版，不关这边的事：以前的、新打的都能撤。
#[test]
fn a_restore_on_a_busier_machine_does_not_stop_undo_here() {
    let (mut here, there) = two();
    for _ in 0..20 {
        type_in(&there, 0, 0, "多");
    }
    restore(&there, 0, all(["甲", "那边", "丙"]), None);
    let before = type_in(&here, 0, 1, "这边");

    merge(&mut here, &there, MergeSide::Ours);
    assert_eq!(here.texts(0), ["甲", "这边乙", "丙"]);
    assert_eq!(undoable(&here, 0), Some(before), "合并以前的一步还能撤");
    let after = type_in(&here, 0, 2, "新");
    assert_eq!(undoable(&here, 0), Some(after), "新打的字能撤");
    undo(&here, 0, after).unwrap();
    undo(&here, 0, before).unwrap();
    assert_eq!(here.texts(0), ["甲", "乙", "丙"]);
}

/// 那台电脑改得少，版本号小。这边自己恢复过旧版的，以前的步骤照旧不能撤到恢复后的稿子上。
#[test]
fn a_restore_on_a_quieter_machine_does_not_reopen_old_steps_here() {
    let (mut here, there) = two();
    let old = type_in(&here, 0, 0, "旧");
    for _ in 0..20 {
        type_in(&here, 0, 0, "多");
    }
    let mut texts = here.texts(0);
    texts[1] = "恢复".into();
    restore(&here, 0, texts, None);
    let new = type_in(&here, 0, 2, "新");
    restore(&there, 0, all(["甲", "那边", "丙"]), None);

    merge(&mut here, &there, MergeSide::Ours);
    assert_eq!(undoable(&here, 0), Some(new));
    undo(&here, 0, new).unwrap();
    assert_eq!(undoable(&here, 0), None, "再往前是恢复以前");
    let refused = undo(&here, 0, old).unwrap_err();
    assert_eq!(refused, ErrorKind::UndoRefused(UndoRefused::NoSuchStep));
}

/// 合并换过正文：以前的都不能撤，刚打的马上能撤，不管那台的版本号多大。
#[test]
fn after_new_text_is_merged_undo_starts_over() {
    for side in [MergeSide::Ours, MergeSide::Theirs] {
        let (mut here, there) = two();
        for _ in 0..20 {
            type_in(&there, 0, 0, "多");
        }
        restore(&there, 0, all(["那边甲", "那边乙", "丙"]), None);
        let old = type_in(&here, 0, 1, "这边");
        // 甲只有那边动过，两种选法都取；乙要选。
        merge(&mut here, &there, side);
        assert_eq!(here.texts(0)[0], "那边甲");
        assert_eq!(undoable(&here, 0), None, "{side:?}");
        assert!(undo(&here, 0, old).is_err(), "{side:?}");

        let merged = here.texts(0);
        let new = type_in(&here, 0, 1, "新");
        assert_eq!(undoable(&here, 0), Some(new), "{side:?}：刚打的能撤");
        let again = undo(&here, 0, new).unwrap();
        assert_eq!(here.texts(0), merged);
        let left = history(&here, 0);
        assert_eq!(left.undo, None, "{side:?}：不能撤到合并以前");
        assert_eq!(left.redo.map(|step| step.intent), Some(again));
    }
}

/// 那边打了字、删了段又撤掉，稿子和原来一个样：没有合进新的正文，这边的照旧能撤。
#[test]
fn edits_undone_elsewhere_leave_undo_here_alone() {
    for change in [remove, |there: &Machine, at, nth| {
        type_in(there, at, nth, "那边")
    }] {
        let mut here = Machine::empty();
        here.add_book(0, "秋夜集", &["甲", "乙", "丙", "丁"]);
        let typed = type_in(&here, 0, 2, "这边");
        let removed = remove(&here, 0, 1);
        let there = here.copy();
        for nth in [0, 2] {
            let gone = change(&there, 0, nth);
            undo(&there, 0, gone).unwrap();
        }
        merge(&mut here, &there, MergeSide::Ours);
        assert_eq!(undoable(&here, 0), Some(removed));
        undo(&here, 0, removed).unwrap();
        assert_eq!(here.texts(0), ["甲", "乙", "这边丙", "丁"]);
        undo(&here, 0, typed).unwrap();
        assert_eq!(here.texts(0), ["甲", "乙", "丙", "丁"]);
    }
}

/// 两台都删了乙，那边是加回来以后 `again` 过再删的，稿子还是一样。这边撤销删段，要和没合并过一样。
fn removed_again_elsewhere(again: impl Fn(&Machine)) {
    let mut here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙", "丁"]);
    let removed = remove(&here, 0, 1);
    let there = here.copy();
    undo(&there, 0, removed).unwrap();
    again(&there);
    let typed = type_in(&there, 0, 0, "那边");
    undo(&there, 0, typed).unwrap();

    merge(&mut here, &there, MergeSide::Ours);
    assert_eq!(here.texts(0), ["甲", "丙", "丁"]);
    assert_eq!(undoable(&here, 0), Some(removed));
    undo(&here, 0, removed).unwrap();
    assert_eq!(here.texts(0), ["甲", "乙", "丙", "丁"]);
}

#[test]
fn a_paragraph_moved_and_removed_elsewhere_comes_back_where_it_was_here() {
    removed_again_elsewhere(|there| {
        let change = EditChange::Move {
            paragraph: paragraph(there, 0, 1),
            after: Some(paragraph(there, 0, 3)),
        };
        commit(there, 0, change).unwrap();
        remove(there, 0, 3);
    });
}

#[test]
fn a_paragraph_reworded_and_removed_elsewhere_comes_back_as_it_was_here() {
    removed_again_elsewhere(|there| {
        type_in(there, 0, 1, "改过的");
        remove(there, 0, 1);
    });
}

/// 两台都从同一次恢复返回过：只留一笔，再合一次没有变化。
#[test]
fn the_same_restore_returned_on_both_machines_is_merged_once() {
    let here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙"]);
    restore(&here, 0, all(["甲", "旧", "丙"]), None);
    let there = here.copy();
    let done = here.in_book(0, "SELECT id FROM restores").remove(0);
    for machine in [&here, &there] {
        restore(machine, 0, all(["甲", "乙", "丙"]), Some(&done));
    }
    let (mut here, mut there) = (here, there);
    merge(&mut here, &there, MergeSide::Ours);
    merge(&mut there, &here, MergeSide::Ours);
}

/// 一台电脑上一本书的撤销该是什么样。只记做过什么、每一步前后的稿子，不看库里的版本号。
#[derive(Clone, Default)]
struct Model {
    /// 能撤的，最近的在后：这一步的号，和它以前的稿子。
    undo: Vec<(IntentId, Body)>,
    /// 能重做的，最近撤的在后：那次撤销的号、撤的是哪一步、撤以前的稿子。
    redo: Vec<(IntentId, IntentId, Body)>,
    /// 恢复或合并以前的步骤，都不能再撤。
    gone: Vec<IntentId>,
}

impl Model {
    fn did(&mut self, intent: IntentId, before: Body) {
        self.undo.push((intent, before));
        self.redo.clear();
    }

    fn start_over(&mut self) {
        self.gone.extend(self.undo.drain(..).map(|one| one.0));
        self.gone.extend(self.redo.drain(..).map(|one| one.0));
    }

    fn check(&self, machine: &Machine, at: usize, dice: &mut Dice, tag: &str) {
        let found = history(machine, at);
        assert_eq!(
            found.undo.map(|step| step.intent),
            self.undo.last().map(|one| one.0),
            "{tag}：能撤的"
        );
        assert_eq!(
            found.redo.map(|step| step.intent),
            self.redo.last().map(|one| one.0),
            "{tag}：能重做的"
        );
        if let Some(old) = dice.pick(&self.gone) {
            assert!(undo(machine, at, *old).is_err(), "{tag}：撤到了界以前");
        }
    }

    /// 撤最近的一步，稿子和那时一样不差。
    fn undo(&mut self, machine: &Machine, at: usize, tag: &str) -> bool {
        let Some((intent, before)) = self.undo.pop() else {
            return false;
        };
        let now = body(machine, at);
        let undone = undo(machine, at, intent).unwrap_or_else(|why| panic!("{tag}：{why:?}"));
        assert_eq!(body(machine, at), before, "{tag}：撤销要一样不差");
        self.redo.push((undone, intent, now));
        true
    }

    fn redo(&mut self, machine: &Machine, at: usize, tag: &str) -> bool {
        let Some((undone, intent, after)) = self.redo.pop() else {
            return false;
        };
        let now = body(machine, at);
        undo(machine, at, undone).unwrap_or_else(|why| panic!("{tag}：{why:?}"));
        assert_eq!(body(machine, at), after, "{tag}：重做要一样不差");
        self.undo.push((intent, now));
        true
    }

    /// 先撤到头，再全重做，回到原样。
    fn there_and_back(&mut self, machine: &Machine, at: usize, tag: &str) {
        let steps = self.undo.len();
        while self.undo(machine, at, tag) {}
        assert_eq!(history(machine, at).undo, None, "{tag}：撤到头了");
        for _ in 0..steps {
            assert!(self.redo(machine, at, tag));
        }
    }
}

/// 随便动一处段落或分章。
fn reshape(now: &Body, nth: usize, dice: &mut Dice) -> (&'static str, EditChange) {
    let ids: Vec<ParagraphId> = now
        .paragraphs
        .iter()
        .map(|one| one.0.parse().unwrap())
        .collect();
    let paragraph = ids[nth];
    let after = dice.pick(&ids).copied().filter(|_| dice.below(4) > 0);
    let kept = if dice.below(2) == 0 {
        Half::Front
    } else {
        Half::Rear
    };
    let more = ids.len() > 1;
    match dice.below(7) {
        0 if more => ("删段", EditChange::Remove { paragraph }),
        1 if more => ("挪段", EditChange::Move { paragraph, after }),
        2 if nth + 1 < ids.len() => {
            let (front, rear) = (paragraph, ids[nth + 1]);
            ("并段", EditChange::Merge { front, rear, kept })
        }
        3 => {
            let paragraphs = vec![NewParagraph {
                id: dice.id(),
                text: dice.words(),
                level: 0,
            }];
            ("加段", EditChange::Insert { after, paragraphs })
        }
        4 | 5 => {
            let chapter = (dice.below(3) > 0).then(|| Chapter {
                id: dice.id(),
                title: Some(dice.words()),
            });
            ("分章", EditChange::Chapter { paragraph, chapter })
        }
        _ => {
            // 用的字都在基本平面里，一个字就是一个单位。
            let length = now.paragraphs[nth].1.chars().count();
            let change = EditChange::Split {
                paragraph,
                at: dice.below(length + 1) as u32,
                new: dice.id(),
                kept,
                before_anchors: false,
            };
            ("拆段", change)
        }
    }
}

/// 随便做一件：打字、批注、动段落和分章、撤销、重做、恢复旧版。
fn act(
    machine: &Machine,
    at: usize,
    model: &mut Model,
    seen: &mut Vec<Vec<String>>,
    dice: &mut Dice,
    tag: &str,
) -> Option<&'static str> {
    let now = body(machine, at);
    let texts = machine.texts(at);
    seen.push(texts.clone());
    let nth = dice.below(texts.len());
    match dice.below(17) {
        0..4 => {
            model.did(type_in(machine, at, nth, &dice.words()), now);
            Some("打字")
        }
        4 | 5 if !texts[nth].is_empty() => {
            model.did(comment(machine, at, nth), now);
            Some("批注")
        }
        6..9 => model.undo(machine, at, tag).then_some("撤销"),
        9 | 10 => model.redo(machine, at, tag).then_some("重做"),
        11 | 12 => {
            let old = dice.pick(seen).unwrap().clone();
            if old == texts {
                return None;
            }
            restore(machine, at, old, None);
            model.start_over();
            Some("恢复")
        }
        _ => {
            let (what, change) = reshape(&now, nth, dice);
            match commit(machine, at, change) {
                Ok(intent) => {
                    model.did(intent, now);
                    Some(what)
                }
                // 用不上的，如挪到原处、两段都开着章不能并。
                Err(ErrorKind::EditInvalid(_)) => {
                    assert_eq!(body(machine, at), now, "{tag}：没有做成，稿子不能动");
                    None
                }
                Err(why) => panic!("{tag}：{why:?}"),
            }
        }
    }
}

/// 刚做的一步是删段的，加回来挪一挪，或者改几个字，再删掉：稿子还是原样，停用的那一段却不一样了。
fn remove_again(
    machine: &Machine,
    at: usize,
    model: &mut Model,
    dice: &mut Dice,
    tag: &str,
) -> bool {
    let now = body(machine, at);
    let Some((_, before)) = model.undo.last() else {
        return false;
    };
    let left: Vec<_> = before
        .paragraphs
        .iter()
        .filter(|one| !now.paragraphs.contains(one))
        .collect();
    let ([one], true) = (
        &left[..],
        before.paragraphs.len() == now.paragraphs.len() + 1,
    ) else {
        return false;
    };
    let paragraph: ParagraphId = one.0.parse().unwrap();
    model.undo(machine, at, tag);
    let now = body(machine, at);
    let nth = now
        .paragraphs
        .iter()
        .position(|one| one.0 == paragraph.to_string())
        .unwrap();
    let step = if dice.below(2) == 0 {
        type_in(machine, at, nth, &dice.words())
    } else {
        let after = dice.pick(&now.paragraphs).map(|one| one.0.parse().unwrap());
        match commit(machine, at, EditChange::Move { paragraph, after }) {
            Ok(step) => step,
            Err(_) => return false,
        }
    };
    model.did(step, now);
    let now = body(machine, at);
    model.did(
        commit(machine, at, EditChange::Remove { paragraph }).unwrap(),
        now,
    );
    true
}

/// 每一段在库里排第几的数。
fn places(machine: &Machine, at: usize) -> Vec<String> {
    let sql = "SELECT id || ' ' || place FROM paragraphs ORDER BY id";
    machine.in_book(at, sql)
}

/// 两台来回合并，中间随便改、撤销、重做、恢复旧版。合并前后稿子一样的，撤销照旧，一步步都和当时一样不差；
/// 换过的，从头来。稿子没变、排先后的数变了的，也从头来：停用的段是照原来的数停在那里的。
fn back_and_forth(seed: u64) {
    const BOOKS: usize = 5;
    const ROUNDS: usize = 4;
    let mut counts: HashMap<&str, usize> = HashMap::new();
    let mut dice = Dice(seed);
    let here = Machine::empty();
    for at in 0..BOOKS {
        // 只有一段的，两边总是改同一处：用自己的，正文就一点没换，对方的恢复账却带了过来。
        let texts = &["甲乙丙", "丁戊己", "庚辛壬"][..if at < 2 { 3 } else { 1 }];
        here.add_book(at, &format!("样书{at}"), texts);
    }
    let mut machines = [here.copy(), here];
    let mut models = [vec![Model::default(); BOOKS], vec![Model::default(); BOOKS]];
    let mut seen = vec![Vec::new(); BOOKS];
    for round in 0..ROUNDS {
        for (nth, machine) in machines.iter().enumerate() {
            for at in 0..BOOKS {
                if round % 3 == 0 && (nth + at) % 2 == 0 {
                    // 这一台在这一本上忙得多：版本号差出一大截。
                    machine.edit(at, "UPDATE partition_versions SET version = version + 40");
                }
                let tag = format!("种子 {seed} 第 {round} 轮 第 {at} 本");
                let model = &mut models[nth][at];
                let mut did = |what| *counts.entry(what).or_default() += 1;
                // 有时一点不动，有时这一轮做的又都撤掉，稿子还是原样。
                let (idle, in_vain) = (dice.below(3) == 0, dice.below(2) == 0);
                if round > 1 && idle {
                    continue;
                }
                if in_vain && remove_again(machine, at, model, &mut dice, &tag) {
                    did("加回来再删");
                }
                let steps = model.undo.len();
                for _ in 0..dice.below(9) {
                    act(machine, at, model, &mut seen[at], &mut dice, &tag).map(&mut did);
                    model.check(machine, at, &mut dice, &tag);
                }
                while in_vain && model.undo.len() > steps {
                    model.undo(machine, at, &tag);
                }
                let now = body(machine, at);
                if round == 1 && now.paragraphs.len() > 1 {
                    // 下面整库恢复，两台都记着这一次删段。
                    let nth = dice.below(now.paragraphs.len());
                    model.did(remove(machine, at, nth), now);
                }
                model.check(machine, at, &mut dice, &tag);
            }
        }
        let to = dice.below(2);
        let package = machines[1 - to].backup(Scope::Library);
        if round == 1 {
            // 整库换成那一台的，那一台的步骤也跟着过来。
            machines[to]
                .restore(&package, ai7_protocol::ops::backup::BackupScope::Library)
                .unwrap();
            models[to] = models[1 - to].clone();
            *counts.entry("整库恢复").or_default() += 1;
        } else {
            let now = |here: &Machine, at| (body(here, at), places(here, at));
            let before: Vec<_> = (0..BOOKS).map(|at| now(&machines[to], at)).collect();
            let took: Vec<_> = (0..BOOKS)
                .map(|_| match dice.below(3) {
                    0 => MergeSide::Theirs,
                    _ => MergeSide::Ours,
                })
                .collect();
            merge_choosing(&mut machines[to], &package, |one| took[which(one)]);
            for (at, before) in before.iter().enumerate() {
                let after = now(&machines[to], at);
                let what = match (before.0 == after.0, before.1 == after.1) {
                    (true, true) => "合并没换正文",
                    (true, false) => "合并只换了排先后的数",
                    (false, _) => "合并换了正文",
                };
                if *before != after {
                    models[to][at].start_over();
                }
                *counts.entry(what).or_default() += 1;
            }
            let again = machines[to].preview(&package);
            assert!(!again.changes, "第 {round} 轮：{:?}", again.preview.lines);
        }
        for (at, model) in models[to].iter_mut().enumerate() {
            let tag = format!("种子 {seed} 第 {round} 轮合并进 {to} 以后 第 {at} 本");
            model.check(&machines[to], at, &mut dice, &tag);
            model.there_and_back(&machines[to], at, &tag);
        }
    }
    println!("种子 {seed}：{counts:?}");
    for what in ["删段", "挪段", "加段", "拆段", "并段", "分章", "加回来再删"] {
        assert!(counts.contains_key(what), "种子 {seed} 没碰到{what}");
    }
}

/// 故意弄坏撤销界、停用的段这几处规矩，每一处都至少有一个种子抓得到。
#[test]
fn undo_after_merging_back_and_forth_matches_a_model() {
    std::thread::scope(|scope| {
        for seed in [2, 23] {
            scope.spawn(move || back_and_forth(seed));
        }
    });
}

/// 收两稿，第二稿上带一条批注。返回第二稿和那条批注的号。
fn second_round(machine: &Machine) -> (RoundId, MarkId) {
    let (first, second) = (RoundId::random(), RoundId::random());
    for (round, number) in [(first, 1), (second, 2)] {
        machine.edit(
            0,
            &format!(
                "INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
                     VALUES ('版{number}', '稿0', 'round', '第{number}稿', 1, 1);
                 INSERT INTO rounds (id, manuscript, number, name, content)
                     VALUES ('{round}', '稿0', {number}, '第{number}稿', '版{number}')"
            ),
        );
    }
    let (manuscript, mark) = (id(0), MarkId::random());
    let paragraph = paragraph(machine, 0, 2);
    let added = machine.shelf().book(book(0)).run(move |write| {
        let new = NewMark {
            id: mark,
            kind: Kind::Comment,
            anchor: Anchor::At(Position {
                paragraph,
                start: 0,
                end: 1,
            }),
            replacement: None,
            body: Some("这一稿带来的".into()),
            finding: None,
            round: Some(second),
            source: Source::Editor,
            created_at: None,
        };
        let add = ai7_marks::AddMarks {
            manuscript,
            text: version(write, None, Area::Text)?,
            marks: vec![new],
        };
        ai7_marks::add(write, &add).map(drop)
    });
    added.unwrap();
    (second, mark)
}

/// 删掉第二稿，和删稿次那一步删的行、次序一样：它名下的标记、稿次、版本、操作日志。
fn remove_second_round(machine: &Machine, round: RoundId) {
    machine.edit(
        0,
        &format!(
            "DELETE FROM marks WHERE round = '{round}';
             DELETE FROM rounds WHERE id = '{round}';
             DELETE FROM versions WHERE id = '版2';
             DELETE FROM edits"
        ),
    );
}

/// 改一条标记，记成能撤的一步。`sql` 里的 `?1` 是标记号。
fn change_mark(machine: &Machine, at: usize, mark: MarkId, sql: &'static str) -> IntentId {
    let (manuscript, intent) = (id(at), IntentId::random());
    let paragraph = paragraph(machine, at, 2);
    let done = machine.shelf().book(book(at)).run(move |write| {
        let edited = Edited::marks_only(write, manuscript, intent, EditKind::Mark)?;
        let before = ai7_marks::snapshot(write, mark)?;
        write
            .execute(sql, [mark.to_string()])
            .map_err(not_written)?;
        write.touch(book(at), Area::Marks)?;
        let step = edit::MarkStep {
            mark,
            paragraph,
            before,
            after: ai7_marks::snapshot(write, mark)?,
        };
        edit::log(write, &edited, &[step])
    });
    done.unwrap();
    intent
}

/// 标记的说明和它名下的稿次。
fn marks(machine: &Machine) -> Vec<String> {
    machine.in_book(
        0,
        "SELECT body || ' ' || coalesce(round, '无稿次') FROM marks",
    )
}

/// 那边删掉了第二稿，这边动过那一稿上的标记，合并时留这边的。稿次没了，撤回来的标记就当作没有稿次；
/// 这边还有标记指着它的，合并会把它留下，撤回来原样带着。两样都不挡更早的字，全重做也对。
#[test]
fn undo_passes_marks_whose_round_a_merge_removed() {
    for (sql, left) in [
        ("DELETE FROM marks WHERE id = ?1", None),
        (
            "UPDATE marks SET body = '改过的' WHERE id = ?1",
            Some("改过的"),
        ),
    ] {
        let mut here = Machine::empty();
        here.add_book(0, "秋夜集", &["甲", "乙", "丙"]);
        let (round, mark) = second_round(&here);
        let there = here.copy();
        let typed = type_in(&here, 0, 0, "新");
        let changed = change_mark(&here, 0, mark, sql);
        remove_second_round(&there, round);

        merge(&mut here, &there, MergeSide::Ours);
        let rounds = here.in_book(0, "SELECT id FROM rounds WHERE number = 2");
        let round = match left {
            Some(_) => {
                assert_eq!(rounds, [round.to_string()], "还有标记指着它，要留着");
                round.to_string()
            }
            None => {
                assert!(rounds.is_empty(), "没有标记指着它，合并该带走");
                "无稿次".to_owned()
            }
        };
        let original = [format!("这一稿带来的 {round}")];
        let merged: Vec<String> = left.iter().map(|body| format!("{body} {round}")).collect();
        assert_eq!(marks(&here), merged, "{sql}");

        let first = undo(&here, 0, changed).unwrap();
        assert_eq!(marks(&here), original, "{sql}");
        let second = undo(&here, 0, typed).unwrap();
        assert_eq!(here.texts(0), ["甲", "乙", "丙"]);

        undo(&here, 0, second).unwrap();
        assert_eq!(here.texts(0), ["新甲", "乙", "丙"]);
        undo(&here, 0, first).unwrap();
        assert_eq!(marks(&here), merged, "{sql}");
        // 重做完还能再撤一遍。
        let again = undoable(&here, 0).expect("重做过的还能撤");
        undo(&here, 0, again).unwrap();
        assert_eq!(marks(&here), original, "{sql}");
    }
}

/// 稿次还在的，撤销和重做都把它原样带回来。
#[test]
fn undo_keeps_the_round_that_is_still_there() {
    let here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙"]);
    let (round, mark) = second_round(&here);
    let removed = change_mark(&here, 0, mark, "DELETE FROM marks WHERE id = ?1");
    let done = undo(&here, 0, removed).unwrap();
    assert_eq!(marks(&here), [format!("这一稿带来的 {round}")]);
    undo(&here, 0, done).unwrap();
    assert!(marks(&here).is_empty());
}
