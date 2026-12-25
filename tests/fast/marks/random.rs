//! 随便打字、拆并段、加标记、处置、批量、撤销、重做，和一份独立的简单模型对照。种子固定。
//!
//! 模型只认字符串和区间：改字在前面就平移，在后面不动，碰到了就丢；接受就是换掉那几个字。
//! 撤销和重做不靠模型，对着当时从库里读出来的整份样子比，一个字、一个注号、一条状态都不能差。

use std::collections::BTreeMap;

use ai7_manuscript::paragraphs::Paragraph;
use ai7_marks::State;
use ai7_protocol::{
    ids::*,
    ops::{
        manuscript::{Anchor, Anchored, EditChange, Half, TextChange},
        marks::*,
    },
};

use super::handling::{Desk, Everything, comment, decide, everything_state, suggestion};

const SEEDS: [u64; 6] = [1, 2, 3, 4, 5, 6];
const STEPS: usize = 90;
const CHARS: [&str; 8] = ["秋", "夜", "的", "后", "园", "树", "雪", "灯"];

struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % limit as u64) as usize
    }

    fn words(&mut self, most: usize) -> String {
        (0..self.below(most + 1))
            .map(|_| CHARS[self.below(CHARS.len())])
            .collect()
    }
}

/// 模型里的一段：汉字每个算一个码元，注号记在第几个字后面。
#[derive(Debug, Clone, PartialEq)]
struct Line {
    id: ParagraphId,
    text: Vec<char>,
    notes: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq)]
struct Mark {
    paragraph: ParagraphId,
    start: u32,
    end: u32,
    quote: String,
    replacement: Option<String>,
    state: State,
    lost: bool,
    conflict: Option<MarkId>,
}

#[derive(Debug, Clone, PartialEq, Default)]
struct Model {
    lines: Vec<Line>,
    marks: BTreeMap<MarkId, Mark>,
}

impl Model {
    fn line(&mut self, id: ParagraphId) -> &mut Line {
        self.lines.iter_mut().find(|one| one.id == id).unwrap()
    }

    /// 把一段里 `start..end` 换成 `text`。
    fn replace(&mut self, id: ParagraphId, start: u32, end: u32, text: &str) {
        let added = text.chars().count() as u32;
        let line = self.line(id);
        line.text.splice(start as usize..end as usize, text.chars());
        for note in &mut line.notes {
            // 停在开头的不动；夹在中间和停在末尾的靠到新字后面。
            if *note > start {
                *note = (*note).max(end) - end + start + added;
            }
        }
        for mark in self.marks.values_mut() {
            if mark.paragraph != id || mark.lost {
                continue;
            }
            // 空的位置正好在加字的地方，跟着后面的字走。
            if end <= mark.start && (start < mark.end || (start == end && start == mark.start)) {
                mark.start = mark.start + added + start - end;
                mark.end = mark.end + added + start - end;
            } else if start < mark.end && end > mark.start {
                mark.lost = true;
            }
        }
    }

    fn split(&mut self, id: ParagraphId, at: u32, new: ParagraphId) {
        let nth = self.lines.iter().position(|one| one.id == id).unwrap();
        let line = &mut self.lines[nth];
        let rear = Line {
            id: new,
            text: line.text.split_off(at as usize),
            // 打字时停在接缝上的注号归前一半。
            notes: line
                .notes
                .iter()
                .filter(|&&note| note > at)
                .map(|note| note - at)
                .collect(),
        };
        line.notes.retain(|&note| note <= at);
        self.lines.insert(nth + 1, rear);
        for mark in self.marks.values_mut() {
            if mark.paragraph != id || mark.lost || mark.end <= at {
                continue;
            }
            if mark.start >= at {
                (mark.paragraph, mark.start, mark.end) = (new, mark.start - at, mark.end - at);
            } else {
                mark.lost = true;
            }
        }
    }

    fn merge(&mut self, nth: usize) {
        let rear = self.lines.remove(nth + 1);
        let front = &mut self.lines[nth];
        let by = front.text.len() as u32;
        front.text.extend(&rear.text);
        front.notes.extend(rear.notes.iter().map(|note| note + by));
        let front = front.id;
        for mark in self.marks.values_mut() {
            if mark.paragraph == rear.id && !mark.lost {
                (mark.paragraph, mark.start, mark.end) = (front, mark.start + by, mark.end + by);
            }
        }
    }

    /// 接受一条修改建议。对不上就整单不做。
    fn accept(&mut self, id: MarkId) -> bool {
        let mark = self.marks[&id].clone();
        if mark.lost {
            return false;
        }
        self.marks.get_mut(&id).unwrap().state = State::Accepted;
        let lost: Vec<MarkId> = self.lost();
        let text = mark.replacement.unwrap();
        self.replace(mark.paragraph, mark.start, mark.end, &text);
        for (&other, one) in &mut self.marks {
            let just_lost = one.lost && !lost.contains(&other) && other != id;
            if just_lost && one.state == State::Open && one.replacement.is_some() {
                one.conflict = Some(id);
            }
        }
        true
    }

    fn lost(&self) -> Vec<MarkId> {
        let lost = self.marks.iter().filter(|(_, one)| one.lost);
        lost.map(|(&id, _)| id).collect()
    }
}

struct Run {
    desk: Desk,
    model: Model,
    random: Random,
    /// 加过的全部标记，删掉的也在。
    ids: Vec<MarkId>,
}

/// 撤和重做要回到的样子：库里读出来的，和模型。
type Kept = (Everything, Model);

impl Run {
    fn new(seed: u64) -> Self {
        let mut random = Random(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
        let mut model = Model::default();
        let paragraphs: Vec<Paragraph> = (0..6)
            .map(|_| {
                let text = (0..8 + random.below(8))
                    .map(|_| CHARS[random.below(CHARS.len())])
                    .collect::<String>();
                let mut paragraph = Paragraph::body(text.clone());
                let mut notes = Vec::new();
                if random.below(2) == 0 {
                    notes.push(random.below(text.chars().count() + 1) as u32);
                    let anchor = Anchor {
                        at: notes[0],
                        what: Anchored::Note {
                            note: ParagraphId::random(),
                        },
                    };
                    paragraph.set_anchors(&[anchor]).unwrap();
                }
                model.lines.push(Line {
                    id: paragraph.id,
                    text: text.chars().collect(),
                    notes,
                });
                paragraph
            })
            .collect();
        Self {
            desk: Desk::new(&paragraphs),
            model,
            random,
            ids: Vec::new(),
        }
    }

    fn kept(&self) -> Kept {
        (self.desk.everything(&self.ids), self.model.clone())
    }

    /// 随便一处区间，有时是空的。
    fn range(&mut self, length: usize) -> (u32, u32) {
        let start = self.random.below(length + 1);
        let end = start + self.random.below((length - start).min(3) + 1);
        (start as u32, end as u32)
    }

    fn a_line(&mut self) -> (ParagraphId, usize) {
        let line = &self.model.lines[self.random.below(self.model.lines.len())];
        (line.id, line.text.len())
    }

    fn type_somewhere(&mut self) -> bool {
        let (id, length) = self.a_line();
        let (start, end) = self.range(length);
        let text = self.random.words(3);
        let line = self.model.line(id);
        if line.text[start as usize..end as usize]
            .iter()
            .collect::<String>()
            == text
        {
            return false;
        }
        self.desk
            .commit(vec![EditChange::Text(TextChange {
                paragraph: id,
                start,
                end,
                text: text.clone(),
                before_anchors: false,
            })])
            .unwrap();
        self.model.replace(id, start, end, &text);
        true
    }

    fn split_or_merge(&mut self) -> bool {
        if self.model.lines.len() < 2 || self.random.below(2) == 0 {
            let (id, length) = self.a_line();
            let (at, new) = (self.random.below(length + 1) as u32, ParagraphId::random());
            self.desk
                .commit(vec![EditChange::Split {
                    paragraph: id,
                    at,
                    new,
                    kept: Half::Front,
                    before_anchors: false,
                }])
                .unwrap();
            self.model.split(id, at, new);
        } else {
            let nth = self.random.below(self.model.lines.len() - 1);
            self.desk
                .commit(vec![EditChange::Merge {
                    front: self.model.lines[nth].id,
                    rear: self.model.lines[nth + 1].id,
                    kept: Half::Front,
                }])
                .unwrap();
            self.model.merge(nth);
        }
        true
    }

    fn add(&mut self) -> bool {
        let (id, length) = self.a_line();
        let (start, end) = self.range(length);
        let position = at_line(id, start, end);
        let replacement = (self.random.below(3) > 0).then(|| self.random.words(3));
        let mark = match &replacement {
            Some(text) => suggestion(position, text),
            None => comment(position),
        };
        let quote: String = self.model.line(id).text[start as usize..end as usize]
            .iter()
            .collect();
        self.desk.add(vec![mark.clone()]);
        self.ids.push(mark.id);
        self.model.marks.insert(
            mark.id,
            Mark {
                paragraph: id,
                start,
                end,
                quote,
                replacement,
                state: State::Open,
                lost: false,
                conflict: None,
            },
        );
        true
    }

    fn some_of(&mut self, wanted: impl Fn(&Mark) -> bool, most: usize) -> Vec<MarkId> {
        let mut found: Vec<MarkId> = self
            .ids
            .iter()
            .filter(|&id| self.model.marks.get(id).is_some_and(&wanted))
            .copied()
            .collect();
        let count = (1 + self.random.below(most)).min(found.len());
        (0..count)
            .map(|_| found.swap_remove(self.random.below(found.len())))
            .collect()
    }

    /// 处置几条，要么全成要么全不成。返回写了没有。
    fn handle(&mut self) -> bool {
        let chosen = self.some_of(|one| one.state == State::Open, 4);
        if chosen.is_empty() {
            return false;
        }
        let mut after = self.model.clone();
        let mut fits = true;
        let mut changes = Vec::new();
        for id in chosen {
            let suggests = after.marks[&id].replacement.is_some();
            let state = match (suggests, self.random.below(3)) {
                (true, 0 | 1) => State::Accepted,
                (true, _) => State::Rejected,
                (false, _) => State::Resolved,
            };
            changes.push(decide(id, state));
            if state == State::Accepted {
                fits = fits && after.accept(id);
            } else {
                after.marks.get_mut(&id).unwrap().state = state;
            }
        }
        match self.desk.change(changes) {
            Ok(_) => {
                assert!(fits, "模型说对不上，库却写了");
                self.model = after;
            }
            Err(error) => assert!(!fits, "{error:?}"),
        }
        fits
    }

    fn reopen_or_remove(&mut self) -> bool {
        if self.random.below(2) == 0 {
            let done = |one: &Mark| matches!(one.state, State::Rejected | State::Resolved);
            let Some(id) = self.some_of(done, 1).pop() else {
                return false;
            };
            self.desk.change(vec![decide(id, State::Open)]).unwrap();
            self.model.marks.get_mut(&id).unwrap().state = State::Open;
        } else {
            let Some(id) = self.some_of(|_| true, 1).pop() else {
                return false;
            };
            self.desk
                .change(vec![MarkChange::Remove { mark: id }])
                .unwrap();
            self.model.marks.remove(&id);
        }
        true
    }

    /// 库里的样子和模型一样，计数和清单对得上。
    fn check(&self, at_step: &str) {
        let now = self.desk.everything(&self.ids);
        let texts: Vec<(ParagraphId, String, Vec<u32>)> = now
            .paragraphs
            .iter()
            .map(|one| {
                let notes = one.anchors().unwrap().iter().map(|one| one.at).collect();
                (one.id, one.text.clone(), notes)
            })
            .collect();
        let expected: Vec<_> = self
            .model
            .lines
            .iter()
            .map(|one| (one.id, one.text.iter().collect(), one.notes.clone()))
            .collect();
        assert_eq!(texts, expected, "{at_step}");
        for (id, got) in self.ids.iter().zip(&now.marks) {
            let want = self.model.marks.get(id);
            let got = got.as_ref();
            assert_eq!(got.is_some(), want.is_some(), "{at_step}");
            let (Some(got), Some(want)) = (got, want) else {
                continue;
            };
            assert_eq!(
                (got.state, got.placed, got.conflict, got.quote.as_str()),
                (want.state, !want.lost, want.conflict, want.quote.as_str()),
                "{at_step} {want:?} {got:?}"
            );
            if !want.lost {
                let position = at_line(want.paragraph, want.start, want.end);
                assert_eq!(got.position, position, "{at_step}");
            }
        }
        let waiting = |conflicting: bool| {
            let mut ids: Vec<MarkId> = self
                .model
                .marks
                .iter()
                .filter(|(_, one)| one.state == State::Open && one.lost)
                .filter(|(_, one)| one.conflict.is_some() == conflicting)
                .map(|(&id, _)| id)
                .collect();
            ids.sort();
            ids
        };
        let counts = self.desk.counts();
        assert_eq!(
            self.desk.ids(WhichMarks::Unplaced),
            waiting(false),
            "{at_step}"
        );
        assert_eq!(
            self.desk.ids(WhichMarks::Conflicts),
            waiting(true),
            "{at_step}"
        );
        assert_eq!(counts.unplaced as usize, waiting(false).len(), "{at_step}");
        assert_eq!(counts.conflicts as usize, waiting(true).len(), "{at_step}");
        let listed = self.desk.ids(WhichMarks::Matching {
            filter: everything_state(),
        });
        let counted: u32 = counts.marks.iter().map(|one| one.count).sum();
        assert_eq!(listed.len(), self.model.marks.len(), "{at_step}");
        assert_eq!(counted as usize, listed.len(), "{at_step}");
    }
}

fn at_line(paragraph: ParagraphId, start: u32, end: u32) -> ai7_protocol::position::Position {
    ai7_protocol::position::Position {
        paragraph,
        start,
        end,
    }
}

/// 返回接受过几条、撤过几步、被整单拒掉几次。
fn run(seed: u64) -> (usize, usize, usize) {
    let mut run = Run::new(seed);
    let (mut accepted, mut undos, mut refused) = (0, 0, 0);
    let mut done: Vec<Kept> = Vec::new();
    let mut undone: Vec<Kept> = Vec::new();
    for _ in 0..8 {
        run.add();
    }
    for step in 0..STEPS {
        let at_step = format!("seed {seed} step {step}");
        let before = run.kept();
        let choice = run.random.below(14);
        let wrote = match choice {
            0 | 1 => run.type_somewhere(),
            2 => run.split_or_merge(),
            3 | 4 => run.add(),
            5..=8 => {
                let was = |model: &Model| {
                    let states = model.marks.values();
                    states.filter(|one| one.state == State::Accepted).count()
                };
                let had = was(&run.model);
                let wrote = run.handle();
                accepted += was(&run.model) - had;
                refused += usize::from(!wrote);
                wrote
            }
            9 => run.reopen_or_remove(),
            10..=12 => {
                if let Some(back) = done.pop() {
                    run.desk.undo();
                    undos += 1;
                    assert_same(&run.desk.everything(&run.ids), &back.0, &at_step);
                    run.model = back.1;
                    undone.push(before.clone());
                }
                false
            }
            _ => {
                if let Some(again) = undone.pop() {
                    run.desk.redo();
                    assert_same(&run.desk.everything(&run.ids), &again.0, &at_step);
                    run.model = again.1;
                    done.push(before.clone());
                }
                false
            }
        };
        if wrote {
            done.push(before);
            undone.clear();
        }
        run.check(&at_step);
    }
    while let Some(back) = done.pop() {
        run.desk.undo();
        assert_same(&run.desk.everything(&run.ids), &back.0, "撤到头");
    }
    (accepted, undos, refused)
}

/// 撤回来的要和当时一样。后来才加的标记，当时没有。
fn assert_same(now: &Everything, then: &Everything, at_step: &str) {
    assert_eq!(now.paragraphs, then.paragraphs, "{at_step}");
    for (nth, mark) in now.marks.iter().enumerate() {
        let was = then.marks.get(nth).and_then(Option::as_ref);
        assert_eq!(mark.as_ref(), was, "{at_step} 第 {nth} 条");
    }
}

#[test]
fn edits_decisions_and_undo_agree_with_a_plain_model() {
    let totals = std::thread::scope(|scope| {
        let runs = SEEDS.map(|seed| scope.spawn(move || run(seed)));
        runs.map(|one| one.join().unwrap())
    });
    let sum = totals.iter().fold((0, 0, 0), |sum, one| {
        (sum.0 + one.0, sum.1 + one.1, sum.2 + one.2)
    });
    // 种子固定，这几样都要碰到过，不然上面的核对等于没做。
    assert!(sum.0 > 30 && sum.1 > 40 && sum.2 > 5, "{sum:?}");
}
