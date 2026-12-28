//! 随机的编辑序列，种子固定：[`UNDO_SEEDS`] 查撤销，[`CARRY_SEED`] 查前后端推的位置。

use std::{collections::HashMap, fs, thread};

use ai7_protocol::{
    ids::SourceId,
    ops::{
        import::HiddenWhy,
        manuscript::{Anchor, Anchored, TableCell},
    },
};
use serde_json::{Value, json};

use super::*;

/// 故意弄坏撤销里的几处规矩，每一处都至少有一个抓得到。
const UNDO_SEEDS: [u64; 4] = [103, 205, 506, 606];
/// 这几个种子多半在看不见的字中间拆，再并回来。
const HIDING_SEEDS: [u64; 2] = [223, 224];
/// 每个种子几部小稿件。再多也没有抓到新的，只是更慢。
const BOOKS: usize = 4;
const TRIALS: usize = 14;
const CARRY_SEED: u64 = 223_004;

/// SplitMix64。同一个种子在哪台机器上都是同一串数。
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        mixed ^ (mixed >> 31)
    }

    fn below(&mut self, end: usize) -> usize {
        (self.next() % end.max(1) as u64) as usize
    }

    fn one_in(&mut self, many: usize) -> bool {
        self.below(many) == 0
    }

    fn half(&mut self) -> Half {
        if self.one_in(2) {
            Half::Front
        } else {
            Half::Rear
        }
    }

    fn uuid(&mut self) -> String {
        let (one, two) = (self.next(), self.next());
        format!(
            "{:08x}-{:04x}-4{:03x}-8{:03x}-{:012x}",
            one >> 32,
            one >> 16 & 0xffff,
            one & 0xfff,
            two >> 52,
            two & 0xffff_ffff_ffff
        )
    }

    fn id(&mut self) -> ParagraphId {
        self.uuid().parse().unwrap()
    }

    /// 自拟的几个字：重复的多，才容易错位；带占两个码元的字和组合字符。
    fn words(&mut self, most: usize) -> String {
        const WORDS: [&str; 10] = [
            "春",
            "春",
            "风",
            "的",
            "𠮷",
            "，",
            "a",
            "e\u{301}",
            "绿",
            "👨‍👩‍👧",
        ];
        (0..self.below(most + 1))
            .map(|_| WORDS[self.below(10)])
            .collect()
    }

    /// 一段里的一处，不切开代理对。
    fn spot(&mut self, text: &str) -> u32 {
        let nth = self.below(text.chars().count() + 1);
        let before = text.chars().take(nth);
        before.map(|one| one.len_utf16() as u32).sum()
    }

    fn range(&mut self, text: &str) -> (u32, u32) {
        let (one, two) = (self.spot(text), self.spot(text));
        (one.min(two), one.max(two))
    }

    fn anchors(&mut self, text: &str) -> Vec<Anchor> {
        let mut anchors: Vec<_> = (0..self.below(4))
            .map(|nth| {
                let (at, end) = self.range(text);
                let source = format!("{nth}");
                let what = match self.below(4) {
                    0 => Anchored::Note { note: self.id() },
                    1 => Anchored::Image {
                        source,
                        original: self.uuid().parse::<SourceId>().unwrap(),
                        nth: Some(nth as u32),
                    },
                    // 看不见的字和域走法一样，两种轮着来。
                    2 if nth % 2 == 1 => Anchored::Hidden {
                        end,
                        why: HiddenWhy::Hidden,
                    },
                    2 => Anchored::Field { end },
                    _ => Anchored::Other {
                        source,
                        original: Some(self.uuid().parse::<SourceId>().unwrap()),
                        nth: Some(nth as u32),
                    },
                };
                Anchor { at, what }
            })
            .collect();
        anchors.sort_by_key(|anchor| anchor.at);
        anchors
    }

    /// 一部小稿件：有章、有标题、有锚点、有注文，中间夹着一个表格。
    fn manuscript(&mut self, count: usize) -> Vec<Paragraph> {
        let mut all: Vec<_> = (0..count)
            .map(|nth| {
                let mut one = Paragraph::body(self.words(12));
                one.id = self.id();
                one.set_anchors(&self.anchors(&one.text.clone())).unwrap();
                if nth % 5 == 0 {
                    one.level = 1;
                    one.chapter = Some(Chapter {
                        id: self.uuid().parse().unwrap(),
                        title: self.one_in(2).then(|| "自拟的章名".into()),
                    });
                }
                one
            })
            .collect();
        for (column, nth) in (count / 2..count / 2 + 2).enumerate() {
            let cell = TableCell {
                table: 0,
                rows: 1,
                columns: 2,
                row: 0,
                column: column as u32,
                row_span: 1,
                column_span: 1,
            };
            (all[nth].level, all[nth].chapter) = (0, None);
            all[nth].set_cell(Some(&cell)).unwrap();
        }
        for part in [Part::Footnote, Part::Endnote] {
            all.push(Paragraph {
                id: self.id(),
                part,
                ..Paragraph::body(self.words(8))
            });
        }
        all
    }

    /// 改几个字，多半落在锚点上，光标在哪一边都有。
    fn text(&mut self, one: &Paragraph) -> EditChange {
        let anchors = one.anchors().unwrap();
        let (mut start, mut end) = self.range(&one.text);
        if !anchors.is_empty() && self.one_in(2) {
            start = anchors[self.below(anchors.len())].at;
            end = end.max(start);
        }
        if self.one_in(2) {
            end = start;
        }
        let words = if self.one_in(4) {
            String::new()
        } else {
            self.words(3)
        };
        if self.one_in(2) {
            before(one.id, start, end, &words)
        } else {
            text(one.id, start, end, &words)
        }
    }

    /// 拆成两段，多半拆在锚点上，光标在哪一边都有。
    fn split(&mut self, one: &Paragraph) -> EditChange {
        let anchors = one.anchors().unwrap();
        let at = if !anchors.is_empty() && self.one_in(2) {
            anchors[self.below(anchors.len())].at
        } else {
            self.spot(&one.text)
        };
        EditChange::Split {
            paragraph: one.id,
            at,
            new: self.id(),
            kept: self.half(),
            before_anchors: self.one_in(2),
        }
    }

    /// 一次交上去的几项：在一处连着删和打，或者各改各的。
    fn changes(&mut self, all: &[Paragraph]) -> Vec<EditChange> {
        let count = self.below(3);
        if self.one_in(2) {
            return (0..=count).map(|_| self.change(all)).collect();
        }
        let mut one = all[self.below(all.len())].clone();
        (0..=count)
            .map(|_| {
                let change = self.text(&one);
                if let EditChange::Text(change) = &change {
                    // 只要字对得上，锚点在哪里不要紧。
                    let units: Vec<_> = one.text.encode_utf16().collect();
                    let (front, rear) = (change.start as usize, change.end as usize);
                    let words = change.text.encode_utf16().collect();
                    let now = [units[..front].to_vec(), words, units[rear..].to_vec()].concat();
                    one.text = String::from_utf16(&now).unwrap();
                    one.set_anchors(&[]).unwrap();
                }
                change
            })
            .collect()
    }

    /// 从看不见的字中间拆开，或者把拆开的两截并回去。没有这样的地方就没有。
    fn through_hidden(&mut self, all: &[Paragraph]) -> Option<EditChange> {
        let hidden = |one: &Paragraph| -> Vec<(u32, u32)> {
            let anchors = one.anchors().unwrap().into_iter();
            let covered = anchors.filter_map(|anchor| match anchor.what {
                Anchored::Hidden { end, .. } if end > anchor.at => Some((anchor.at, end)),
                _ => None,
            });
            covered.collect()
        };
        let free: Vec<_> = all
            .iter()
            .map(|one| one.cell().unwrap().is_none().then(|| hidden(one)))
            .collect();
        let halves = (1..all.len()).filter(|&nth| {
            let (Some(front), Some(rear)) = (&free[nth - 1], &free[nth]) else {
                return false;
            };
            let seam = ai7_text::utf16_len(&all[nth - 1].text);
            front.iter().any(|one| one.1 == seam) && rear.iter().any(|one| one.0 == 0)
        });
        let halves: Vec<_> = halves.collect();
        if !halves.is_empty() && self.one_in(2) {
            let nth = halves[self.below(halves.len())];
            return Some(merge(all[nth - 1].id, all[nth].id, self.half()));
        }
        let mut inside = Vec::new();
        for (one, covered) in all.iter().zip(&free) {
            let mut at = 0;
            for letter in one.text.chars() {
                at += letter.len_utf16() as u32;
                let covered = covered.iter().flatten();
                if { covered }.any(|&(start, end)| start < at && at < end) {
                    inside.push((one.id, at));
                }
            }
        }
        let &(paragraph, at) = inside.get(self.below(inside.len()))?;
        Some(EditChange::Split {
            paragraph,
            at,
            new: self.id(),
            kept: self.half(),
            before_anchors: self.one_in(2),
        })
    }

    /// 随便改一处。可能用不上，那就该整个被拒。
    fn change(&mut self, all: &[Paragraph]) -> EditChange {
        let nth = self.below(all.len());
        let one = &all[nth];
        let next = all.get(nth + 1).unwrap_or(one).id;
        let anywhere = all[self.below(all.len())].id;
        match self.below(13) {
            0..5 => self.text(one),
            5 | 6 => self.split(one),
            7 | 8 => merge(one.id, next, self.half()),
            9 => EditChange::Insert {
                after: (!self.one_in(5)).then_some(one.id),
                paragraphs: (0..=self.below(3))
                    .map(|_| NewParagraph {
                        id: self.id(),
                        text: self.words(6),
                        level: 0,
                    })
                    .collect(),
            },
            // 剩得太少就不删了，后面才有得改。
            10 if all.len() > 8 => EditChange::Remove { paragraph: one.id },
            10 | 11 => EditChange::Level {
                paragraph: one.id,
                level: self.below(4) as u32,
            },
            _ if self.one_in(2) => EditChange::Move {
                paragraph: one.id,
                after: (!self.one_in(5)).then_some(anywhere),
            },
            _ => EditChange::Chapter {
                paragraph: one.id,
                chapter: self.one_in(2).then(|| Chapter {
                    id: self.uuid().parse().unwrap(),
                    title: None,
                }),
            },
        }
    }
}

/// 不一样时只说哪几条不一样，不然一大片里找不到。
fn assert_same(now: &Everything, then: &Everything) {
    let order = |all: &Everything| all.paragraphs.iter().map(|one| one.id).collect::<Vec<_>>();
    assert_eq!(order(now), order(then), "先后不一样");
    for (now, then) in now.paragraphs.iter().zip(&then.paragraphs) {
        assert_eq!(now, then);
    }
    for (now, then) in now.marks.iter().zip(&then.marks) {
        assert_eq!(now, then);
    }
    assert_eq!(now.marks.len(), then.marks.len());
}

/// 随便改、随便撤、随便重做，每退一步都和当时一样不差：文字、锚点、章、标记。
///
/// 撤和重做对着一叠存下的样子核对；用不上的改动被拒以后，稿件一样不动。
fn undone_and_redone(seed: u64, hiding: bool) {
    let mut random = Random(seed);
    let (mut steps, mut undos, mut refused) = (0, 0, 0);
    let (mut cut, mut joined) = (0, 0);
    for _ in 0..BOOKS {
        let book = Book::new(&random.manuscript(14));
        let start = book.everything().paragraphs;
        for _ in 0..12 {
            let one = &start[random.below(start.len())];
            let (from, to) = random.range(&one.text);
            book.comment(at(one.id, from, to));
        }
        // 撤一步，回到前一个样子。
        let mut done = vec![book.everything()];
        let mut undone: Vec<Everything> = Vec::new();
        for _ in 0..60 {
            let now = book.everything();
            assert_same(&now, done.last().unwrap());
            match random.below(10) {
                0..6 => {
                    let intent = IntentId::random();
                    let mut committed = false;
                    for _ in 0..=random.below(3) {
                        let all = book.everything().paragraphs;
                        let through = if hiding && random.one_in(2) {
                            random.through_hidden(&all)
                        } else {
                            None
                        };
                        match &through {
                            Some(EditChange::Split { .. }) => cut += 1,
                            Some(_) => joined += 1,
                            None => (),
                        }
                        let changes = match through {
                            Some(change) => vec![change],
                            None => random.changes(&all),
                        };
                        let before = book.everything();
                        match book.commit(intent, changes) {
                            Ok(_) => committed = true,
                            Err(ErrorKind::EditInvalid(_) | ErrorKind::StorageFailed(_)) => {
                                refused += 1;
                                assert_eq!(book.everything(), before);
                            }
                            Err(error) => panic!("{error:?}"),
                        }
                    }
                    if committed {
                        steps += 1;
                        done.push(book.everything());
                        undone.clear();
                    }
                }
                6..9 if done.len() > 1 => {
                    undos += 1;
                    book.undo(book.history().undo.unwrap().intent).unwrap();
                    undone.push(done.pop().unwrap());
                }
                _ => {
                    let redo = book.history().redo;
                    assert_eq!(redo.is_some(), !undone.is_empty());
                    if let Some(redo) = redo {
                        book.undo(redo.intent).unwrap();
                        done.push(undone.pop().unwrap());
                    }
                }
            }
        }
        while done.len() > 1 {
            book.undo(book.history().undo.unwrap().intent).unwrap();
            done.pop();
            assert_same(&book.everything(), done.last().unwrap());
        }
    }
    assert!(
        steps > 60 && undos > 30 && refused > 5,
        "{steps} {undos} {refused}"
    );
    assert!(!hiding || (cut > 10 && joined > 10), "{cut} {joined}");
}

/// 越过后来的几步，撤前面的一步：要么整步退掉，再重做就和没有撤过一样；要么说动过了，一样不动。
fn undone_out_of_turn(seed: u64) {
    let mut random = Random(seed);
    let (mut undone, mut refused) = (0, 0);
    for _ in 0..TRIALS {
        let book = Book::new(&random.manuscript(10));
        let mut steps = Vec::new();
        while steps.len() < 6 {
            let all = book.everything().paragraphs;
            let intent = IntentId::random();
            let changes = vec![random.change(&all)];
            if book.commit(intent, changes).is_ok() {
                steps.push(intent);
            }
            let one = &all[random.below(all.len())];
            let (from, to) = random.range(&one.text);
            if let Ok(now) = book.now(one.id)
                && now == *one
            {
                book.comment(at(one.id, from, to));
            }
        }
        let before = book.everything();
        for intent in steps {
            match book.undo(intent) {
                Ok(undo) => {
                    undone += 1;
                    book.undo(undo).unwrap();
                }
                Err(error) => {
                    refused += 1;
                    assert_eq!(error, super::refused(UndoRefused::ChangedSince));
                }
            }
            assert_same(&book.everything(), &before);
        }
    }
    assert!(undone > 20 && refused > 5, "{undone} {refused}");
}

#[test]
fn any_sequence_can_be_undone_and_redone_exactly() {
    thread::scope(|scope| {
        for seed in UNDO_SEEDS {
            scope.spawn(move || undone_and_redone(seed, false));
        }
        for seed in HIDING_SEEDS {
            scope.spawn(move || undone_and_redone(seed, true));
        }
    });
}

#[test]
fn a_step_undone_out_of_turn_goes_whole_or_not_at_all() {
    thread::scope(|scope| {
        for seed in UNDO_SEEDS {
            scope.spawn(move || undone_out_of_turn(seed));
        }
    });
}

/// 编辑器里显示的一段，写短一点：第几部分、段号、层级、文字、锚点。
fn shown(one: &Paragraph) -> Value {
    json!({
        "part": one.part,
        "id": one.id,
        "level": one.level,
        "text": one.text,
        "anchors": one.anchors().unwrap(),
        "cell": one.cell().unwrap(),
    })
}

/// 前端自己也改一遍、推一遍，要和这里一样。这份夹具是两边共用的答案。
#[test]
fn the_front_end_checks_itself_against_these_positions() {
    let mut random = Random(CARRY_SEED);
    let start = random.manuscript(12);
    let book = Book::new(&start);
    // 同样的改动一项一项交，要和一次交的一样。
    let apart = Book::new(&start);
    let mut rounds = Vec::new();
    let mut kinds = HashMap::new();
    let (mut cut, mut joined) = (0, 0);
    while rounds.len() < 200 {
        let all = book.everything().paragraphs;
        // 每几轮专门在看不见的字中间拆一回，或者并回来：随手抽的，两百轮里一次也碰不上。
        let through = if rounds.len() % 5 == 4 {
            random.through_hidden(&all)
        } else {
            None
        };
        match &through {
            Some(EditChange::Split { .. }) => cut += 1,
            Some(_) => joined += 1,
            None => (),
        }
        let changes = match through {
            Some(change) => vec![change],
            None => random.changes(&all),
        };
        let asked: Vec<_> = (0..6)
            .map(|_| {
                let one = &all[random.below(all.len())];
                let (from, to) = random.range(&one.text);
                at(one.id, from, to)
            })
            .collect();
        let Ok(edited) = book.commit(IntentId::random(), changes.clone()) else {
            continue;
        };
        let carried: Vec<_> = asked.iter().map(|one| edited.follow(*one)).collect();
        let after = book.everything().paragraphs;
        for change in &changes {
            match apart.commit(IntentId::random(), vec![change.clone()]) {
                Ok(_) | Err(ErrorKind::EditInvalid(EditInvalid::NoChanges)) => (),
                Err(error) => panic!("{error:?}"),
            }
        }
        assert_eq!(apart.everything().paragraphs, after);
        for change in &changes {
            let change = json!(change);
            let kind = change["kind"].as_str().unwrap().to_owned();
            *kinds.entry(kind).or_insert(0) += 1;
        }
        let same = |one: &&Paragraph| !all.contains(one);
        rounds.push(json!({
            "changes": changes,
            "from": asked,
            "to": carried,
            "order": after.iter().map(|one| one.id).collect::<Vec<_>>(),
            "changed": after.iter().filter(same).map(shown).collect::<Vec<_>>(),
        }));
    }
    // 每一种都要抽到，不然对拍有空子。
    assert_eq!(kinds.len(), 8, "{kinds:?}");
    assert!(kinds.values().all(|count| *count > 2), "{kinds:?}");
    assert!(cut > 5 && joined > 5, "拆 {cut} 回，并 {joined} 回");
    let answer = json!({
        "seed": CARRY_SEED,
        "start": start.iter().map(shown).collect::<Vec<_>>(),
        "rounds": rounds,
    });
    let mut lines = serde_json::to_string(&answer).unwrap();
    lines = lines.replace("{\"changed\":", "\n{\"changed\":") + "\n";
    let kept = concat!(env!("CARGO_MANIFEST_DIR"), "/fast/edit/carried.json");
    if fs::read_to_string(kept).ok().as_deref() != Some(&lines) {
        let new = ai7_tests::new_data_dir().join("carried.json");
        fs::write(&new, &lines).unwrap();
        panic!("和 {kept} 不一样。确实要改的，用 {} 换掉它", new.display());
    }
}
