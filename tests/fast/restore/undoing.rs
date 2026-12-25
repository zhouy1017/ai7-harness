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
    ids::{IntentId, ManuscriptId, MarkId, ParagraphId, RestoreId, VersionId},
    message::Area,
    ops::{
        manuscript::{
            CommitEdit, EditChange, EditHistory, EditKind, ReadEditHistory, TextChange, UndoEdit,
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
fn commit(machine: &Machine, at: usize, change: EditChange) -> IntentId {
    let (manuscript, intent) = (id(at), IntentId::random());
    machine
        .shelf()
        .book(book(at))
        .run(move |write| {
            let asked = CommitEdit {
                manuscript,
                base: version(write, None, Area::Text)?,
                intent,
                changes: vec![change.clone()],
            };
            let edited = edit::commit_edit(write, &asked)?;
            let marks = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &marks)
        })
        .unwrap();
    intent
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
    commit(machine, at, EditChange::Text(change))
}

fn remove(machine: &Machine, at: usize, nth: usize) -> IntentId {
    let paragraph = paragraph(machine, at, nth);
    commit(machine, at, EditChange::Remove { paragraph })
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
}

/// 随便做一件：打字、批注、撤销、重做、恢复旧版。
fn act(
    machine: &Machine,
    at: usize,
    model: &mut Model,
    seen: &mut Vec<Vec<String>>,
    dice: &mut Dice,
    counts: &mut HashMap<&'static str, usize>,
) {
    let now = body(machine, at);
    let texts = machine.texts(at);
    seen.push(texts.clone());
    let nth = dice.below(texts.len());
    let what = match dice.below(13) {
        0..4 => {
            let intent = type_in(machine, at, nth, &dice.words());
            model.did(intent, now);
            "打字"
        }
        4 | 5 => {
            model.did(comment(machine, at, nth), now);
            "批注"
        }
        6..9 => {
            let Some((intent, before)) = model.undo.pop() else {
                return;
            };
            let undone = undo(machine, at, intent).unwrap();
            assert_eq!(body(machine, at), before, "撤销要一样不差");
            model.redo.push((undone, intent, now));
            "撤销"
        }
        9 | 10 => {
            let Some((undone, intent, after)) = model.redo.pop() else {
                return;
            };
            undo(machine, at, undone).unwrap();
            assert_eq!(body(machine, at), after, "重做要一样不差");
            model.undo.push((intent, now));
            "重做"
        }
        _ => {
            let old = dice.pick(seen).unwrap().clone();
            if old == texts {
                return;
            }
            restore(machine, at, old, None);
            model.start_over();
            "恢复"
        }
    };
    *counts.entry(what).or_default() += 1;
}

/// 两台来回合并，中间随便打字、撤销、重做、恢复旧版。合并前后稿子一样的，撤销照旧；换过的，从头来。
#[test]
fn undo_after_merging_back_and_forth_matches_a_model() {
    const BOOKS: usize = 5;
    const ROUNDS: usize = 4;
    /// 故意弄坏撤销界的几处规矩，每一处都抓得到。
    const SEED: u64 = 1;
    let mut counts = HashMap::new();
    let mut dice = Dice(SEED);
    let here = Machine::empty();
    for at in 0..BOOKS {
        // 只有一段的，两边总是改同一处：用自己的，正文就一点没换，对方的恢复账却带了过来。
        let texts = &["甲乙丙", "丁戊己", "庚辛壬"][..if at == 0 { 3 } else { 1 }];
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
                for _ in 0..dice.below(7) {
                    let model = &mut models[nth][at];
                    act(machine, at, model, &mut seen[at], &mut dice, &mut counts);
                    model.check(machine, at, &mut dice, &format!("第 {round} 轮 第 {at} 本"));
                }
            }
        }
        let to = dice.below(2);
        let package = machines[1 - to].backup(Scope::Library);
        if round == 2 {
            // 整库换成那一台的，那一台的步骤也跟着过来。
            machines[to]
                .restore(&package, ai7_protocol::ops::backup::BackupScope::Library)
                .unwrap();
            models[to] = models[1 - to].clone();
            *counts.entry("整库恢复").or_default() += 1;
        } else {
            let before: Vec<_> = (0..BOOKS).map(|at| body(&machines[to], at)).collect();
            let took: Vec<_> = (0..BOOKS)
                .map(|_| match dice.below(3) {
                    0 => MergeSide::Theirs,
                    _ => MergeSide::Ours,
                })
                .collect();
            merge_choosing(&mut machines[to], &package, |one| took[which(one)]);
            for (at, before) in before.iter().enumerate() {
                if *before == body(&machines[to], at) {
                    *counts.entry("合并没换正文").or_default() += 1;
                } else {
                    models[to][at].start_over();
                    *counts.entry("合并换了正文").or_default() += 1;
                }
            }
            let again = machines[to].preview(&package);
            assert!(!again.changes, "第 {round} 轮：{:?}", again.preview.lines);
        }
        for (at, model) in models[to].iter().enumerate() {
            let tag = format!("第 {round} 轮合并进 {to} 以后 第 {at} 本");
            model.check(&machines[to], at, &mut dice, &tag);
        }
    }
    println!("{counts:?}");
    assert_eq!(counts.len(), 8, "每一样都要碰到：{counts:?}");
}
