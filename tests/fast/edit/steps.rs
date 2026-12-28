//! 各种改法改成什么样，和哪些不让改。

use ai7_manuscript::{
    paragraphs::ParagraphChange,
    versions::{self, VersionKind},
};
use ai7_protocol::{
    ids::SourceId,
    message::WriteReceipt,
    ops::{
        import::HiddenWhy,
        manuscript::{
            Anchor, Anchored, FindInManuscript, FindText, FoundInManuscript, ReadOutline,
            ReadTextChanges, ReplaceAll, TableCell, TextChanges,
        },
    },
    page::Cursor,
};

use super::*;
use crate::manuscript::{send, stale};

fn note(at: u32) -> Anchor {
    Anchor {
        at,
        what: Anchored::Note {
            note: ParagraphId::random(),
        },
    }
}

fn image(at: u32) -> Anchor {
    Anchor {
        at,
        what: Anchored::Image {
            source: "media/1.png".into(),
            original: SourceId::random(),
            nth: Some(1),
        },
    }
}

fn field(at: u32, end: u32) -> Anchor {
    Anchor {
        at,
        what: Anchored::Field { end },
    }
}

fn hidden(at: u32, end: u32) -> Anchor {
    let why = HiddenWhy::TooSmall;
    Anchor {
        at,
        what: Anchored::Hidden { end, why },
    }
}

/// 盖着一截字的两种，走法一样。
const COVERS: [fn(u32, u32) -> Anchor; 2] = [field, hidden];

fn anchored(text: &str, anchors: &[Anchor]) -> Paragraph {
    let mut paragraph = Paragraph::body(text);
    paragraph.set_anchors(anchors).unwrap();
    paragraph
}

fn cell(table: u32, column: u32) -> TableCell {
    TableCell {
        table,
        rows: 1,
        columns: 2,
        row: 0,
        column,
        row_span: 1,
        column_span: 1,
    }
}

/// 正文、两格的一个表格、正文。
fn with_table() -> Vec<Paragraph> {
    let mut all = body(&["表前", "春", "秋", "表后"]);
    all[1].set_cell(Some(&cell(0, 0))).unwrap();
    all[2].set_cell(Some(&cell(0, 1))).unwrap();
    all
}

fn chapters(book: &Book) -> Vec<Option<Chapter>> {
    let all = book.everything().paragraphs;
    all.into_iter().map(|one| one.chapter).collect()
}

/// 拆开以后，两半的字加起来就是原来的；锚点、层级和分章都有去处，标记跟着自己的字走。
#[test]
fn a_split_keeps_every_word_note_and_mark() {
    let opening = chapter(None);
    let (one, two) = (note(2), image(5));
    let whole = Paragraph {
        level: 1,
        chapter: Some(opening.clone()),
        ..anchored("春风𠮷田秋", &[one.clone(), two.clone()])
    };
    for (kept, first) in [(Half::Front, true), (Half::Rear, false)] {
        let book = Book::new(std::slice::from_ref(&whole));
        let (_, front) = book.comment(at(whole.id, 0, 2));
        let (_, rear) = book.comment(at(whole.id, 4, 6));
        let (_, across) = book.comment(at(whole.id, 1, 4));
        let (change, new) = split(whole.id, 2, kept);
        book.step(vec![change]);

        let all = book.everything().paragraphs;
        assert_eq!(book.texts(), ["春风", "𠮷田秋"]);
        let (old_half, new_half) = if first { (0, 1) } else { (1, 0) };
        assert_eq!((all[old_half].id, all[new_half].id), (whole.id, new));
        assert_eq!([all[0].level, all[1].level], [1, 1]);
        assert_eq!(all[old_half].chapter, Some(opening.clone()));
        assert_eq!(all[new_half].chapter, None);
        // 正好在接缝上的注号，光标没说在它前面，就留在前一半，不管哪一半沿用原来的段号。
        let rest = Anchor {
            at: 3,
            ..two.clone()
        };
        let (front_anchors, rear_anchors) = (vec![one.clone()], vec![rest]);
        assert_eq!(all[0].anchors().unwrap(), front_anchors);
        assert_eq!(all[1].anchors().unwrap(), rear_anchors);
        assert_eq!(book.mark(front).position, at(all[0].id, 0, 2));
        assert_eq!(book.mark(rear).position, at(all[1].id, 2, 4));
        assert!(!book.mark(across).placed);
    }
}

/// 光标在注号哪一边，字就写在哪一边。图片一样；书签不动；域和看不见的字，两头以外打的字不进去。
#[test]
fn a_note_at_the_break_goes_to_the_half_the_caret_says() {
    let bookmark = Anchor {
        at: 1,
        what: Anchored::BookmarkStart { source: "7".into() },
    };
    let (seen, shown) = (note(1), image(1));
    let paragraph = anchored(
        "甲乙丙",
        &[
            note(0),
            seen.clone(),
            bookmark.clone(),
            field(1, 3),
            hidden(1, 3),
            shown.clone(),
            note(2),
        ],
    );
    let id = paragraph.id;
    for kept in [Half::Front, Half::Rear] {
        for before in [true, false] {
            let book = Book::new(std::slice::from_ref(&paragraph));
            let (change, new) = if before {
                split_before(id, 1, kept)
            } else {
                split(id, 1, kept)
            };
            book.step(vec![change]);
            let (front, rear) = match kept {
                Half::Front => (id, new),
                Half::Rear => (new, id),
            };
            let half = |id, at: u32| {
                let half = book.now(id).unwrap();
                let anchors = half.anchors().unwrap();
                let here = anchors.iter().filter(|one| one.at == at);
                here.map(|one| one.what.clone()).collect::<Vec<_>>()
            };
            let notes = [seen.what.clone(), shown.what.clone()];
            let (left, right) = (half(front, 1), half(rear, 0));
            for one in &notes {
                assert_eq!(right.contains(one), before);
                assert_eq!(left.contains(one), !before);
            }
            // 从接缝开始的域整个在后一半；书签跟着留下原来段号的那一半。
            for over in COVERS {
                assert!(right.contains(&over(0, 2).what));
            }
            assert_eq!(left.contains(&bookmark.what), kept == Half::Front);
            assert_eq!(book.now(front).unwrap().text, "甲");
        }
    }
}

#[test]
fn words_go_on_the_side_of_the_note_the_caret_is_on() {
    let other = |at, what| Anchor { at, what };
    let bookmark = |at| {
        let source = "7".into();
        other(at, Anchored::BookmarkStart { source })
    };
    let spots = |anchors: &[Anchor], changes: Vec<EditChange>| {
        let paragraph = anchored("甲乙丙", anchors);
        let id = paragraph.id;
        let book = Book::new(&[paragraph]);
        let changes = changes
            .into_iter()
            .map(|change| match change {
                EditChange::Text(change) => EditChange::Text(TextChange {
                    paragraph: id,
                    ..change
                }),
                other => other,
            })
            .collect();
        book.step(changes);
        let now = book.now(id).unwrap().anchors().unwrap();
        now.into_iter()
            .map(|one| match one.what {
                Anchored::Field { end } | Anchored::Hidden { end, .. } => (one.at, end),
                _ => (one.at, one.at),
            })
            .collect::<Vec<_>>()
    };
    let id = ParagraphId::random();
    let marks = [note(1), image(1)];
    assert_eq!(spots(&marks, vec![before(id, 1, 1, "丁戊")]), [(3, 3); 2]);
    assert_eq!(spots(&marks, vec![text(id, 1, 1, "丁戊")]), [(1, 1); 2]);
    // 段尾的注号后面接着写得下去，段首的注号前面也加得进字。
    assert_eq!(spots(&[note(3)], vec![text(id, 3, 3, "丁")]), [(3, 3)]);
    assert_eq!(spots(&[note(0)], vec![before(id, 0, 0, "丁")]), [(1, 1)]);
    // 删掉注号前面的字再打，字还在注号前面。
    let again = vec![text(id, 0, 1, ""), before(id, 0, 0, "丁")];
    assert_eq!(spots(&[note(1)], again), [(1, 1)]);
    // 换掉几个字：两头的注号还在两头；光标在前头那个前面的，两个都在后面。
    let ends = [note(1), note(2)];
    let replaced = [(1, 1), (3, 3)];
    assert_eq!(spots(&ends, vec![text(id, 1, 2, "丁戊")]), replaced);
    assert_eq!(spots(&ends, vec![before(id, 1, 2, "丁戊")]), [(3, 3); 2]);
    // 书签不看光标，排在注号前面。
    let with_bookmark = [note(1), bookmark(1)];
    let done = spots(&with_bookmark, vec![before(id, 1, 1, "丁")]);
    assert_eq!(done, [(1, 1), (2, 2)]);
    for over in COVERS {
        // 里面、开头以前、末尾以后。
        for change in [text, before] {
            let done = |at| spots(&[over(1, 2)], vec![change(id, at, at, "丁")]);
            assert_eq!(done(1), [(2, 3)]);
            assert_eq!(done(2), [(1, 2)]);
        }
        let inside = |start, end, new| spots(&[over(1, 3)], vec![text(id, start, end, new)]);
        assert_eq!(inside(2, 2, "丁"), [(1, 4)]);
        // 换掉的字压着它的一头：剩下的还盖着，不多盖。
        assert_eq!(inside(0, 2, ""), [(0, 1)]);
        assert_eq!(inside(0, 2, "丁戊己"), [(3, 4)]);
        assert_eq!(inside(2, 3, "丁戊"), [(1, 4)]);
        assert_eq!(inside(1, 3, ""), [(1, 1)]);
    }
}

/// 从中间拆开：域截到接缝为止；看不见的字两半都还标着，不然后一半就成了看得见的普通字。
/// 并起来时跟着后一段挪。撤销和重做由随机序列查。
#[test]
fn a_covered_stretch_is_cut_at_the_break_and_moves_with_the_rear() {
    for (over, left) in [
        (field as fn(u32, u32) -> Anchor, vec![]),
        (hidden, vec![hidden(0, 1)]),
    ] {
        let all = [Paragraph::body("丁"), anchored("甲乙丙", &[over(0, 2)])];
        for kept in [Half::Front, Half::Rear] {
            let book = Book::new(&all);
            let (change, new) = split(all[1].id, 1, kept);
            book.step(vec![change]);
            let anchors = |id| book.now(id).unwrap().anchors().unwrap();
            let (front, rear) = match kept {
                Half::Front => (all[1].id, new),
                Half::Rear => (new, all[1].id),
            };
            assert_eq!(anchors(front), [over(0, 1)]);
            assert_eq!(anchors(rear), left);
        }

        let book = Book::new(&all);
        book.step(vec![merge(all[0].id, all[1].id, Half::Rear)]);
        let whole = book.now(all[1].id).unwrap();
        assert_eq!(whole.anchors().unwrap(), [over(1, 3)]);
    }
}

/// 看不见的字拆成几截再并回去，还是原来那一截；藏法不一样的、中间隔着看得见的字的，各是各的。
#[test]
fn hidden_words_come_back_as_one_stretch() {
    let words = "看𠮷藏着的字看";
    let whole = anchored(words, &[note(0), hidden(1, 7), note(7)]);
    for kept in [Half::Front, Half::Rear] {
        let book = Book::new(std::slice::from_ref(&whole));
        let before = book.now(whole.id).unwrap();
        // 拆成三截，每一截都标着。
        let (first, one) = split(whole.id, 5, Half::Front);
        let (second, two) = split(whole.id, 3, Half::Front);
        book.step(vec![first]);
        book.step(vec![second]);
        assert_eq!(book.texts(), ["看𠮷", "藏着", "的字看"]);
        let covered = |id| {
            let now = book.now(id).unwrap().anchors().unwrap();
            let hidden = now.into_iter().filter_map(|anchor| match anchor.what {
                Anchored::Hidden { end, .. } => Some((anchor.at, end)),
                _ => None,
            });
            hidden.collect::<Vec<_>>()
        };
        assert_eq!(covered(whole.id), [(1, 3)]);
        assert_eq!(covered(two), [(0, 2)]);
        assert_eq!(covered(one), [(0, 2)]);

        let last = match kept {
            Half::Front => two,
            Half::Rear => one,
        };
        book.step(vec![merge(two, one, kept)]);
        assert_eq!(covered(last), [(0, 4)]);
        book.step(vec![merge(whole.id, last, Half::Front)]);
        assert_eq!(book.now(whole.id).unwrap(), before);
        // 一步步退回去、再重做，和当时一样。
        for _ in 0..4 {
            book.undo(book.history().undo.unwrap().intent).unwrap();
        }
        assert_eq!(book.now(whole.id).unwrap(), before);
        for _ in 0..4 {
            book.undo(book.history().redo.unwrap().intent).unwrap();
        }
        assert_eq!(book.now(whole.id).unwrap(), before);
    }

    let apart = |front: Anchor, rear: Anchor| {
        let all = [anchored("甲乙", &[front]), anchored("丙丁", &[rear])];
        let book = Book::new(&all);
        book.step(vec![merge(all[0].id, all[1].id, Half::Front)]);
        book.now(all[0].id).unwrap().anchors().unwrap()
    };
    let other = Anchor {
        at: 0,
        what: Anchored::Hidden {
            end: 1,
            why: HiddenWhy::Hidden,
        },
    };
    let moved = Anchor {
        at: 2,
        what: Anchored::Hidden {
            end: 3,
            why: HiddenWhy::Hidden,
        },
    };
    assert_eq!(apart(hidden(1, 2), hidden(0, 1)), [hidden(1, 3)]);
    assert_eq!(apart(hidden(1, 2), other), [hidden(1, 2), moved]);
    assert_eq!(
        apart(hidden(0, 1), hidden(0, 1)),
        [hidden(0, 1), hidden(2, 3)]
    );
    assert_eq!(
        apart(hidden(1, 2), hidden(1, 2)),
        [hidden(1, 2), hidden(3, 4)]
    );
    // 一个字也不剩了的，不拿来接。
    assert_eq!(
        apart(hidden(2, 2), hidden(0, 1)),
        [hidden(2, 2), hidden(2, 3)]
    );
    assert_eq!(apart(field(1, 2), field(0, 1)), [field(1, 2), field(2, 3)]);
}

#[test]
fn merging_joins_the_words_and_leaves_the_chapters_right() {
    let (first, second) = (chapter(None), chapter(Some("雪")));
    let mut all = body(&["第一章", "", "第二章", "雪落下来。"]);
    all[0].chapter = Some(first.clone());
    all[2].chapter = Some(second.clone());
    all[1].set_anchors(&[note(0)]).unwrap();
    let ids: Vec<_> = all.iter().map(|one| one.id).collect();

    // 空段并进后面的一章的头一段：那一章还从那一段开始。
    let book = Book::new(&all);
    book.step(vec![merge(ids[1], ids[2], Half::Rear)]);
    assert_eq!(book.texts(), ["第一章", "第二章", "雪落下来。"]);
    let now = book.everything().paragraphs;
    assert_eq!(now[1].id, ids[2]);
    assert_eq!(now[1].anchors().unwrap()[0].at, 0);
    assert_eq!(
        chapters(&book),
        [Some(first.clone()), Some(second.clone()), None]
    );

    // 一章的头一段并进前一章：这一章从下一段开始，名字还在。
    let book = Book::new(&all);
    book.step(vec![merge(ids[1], ids[2], Half::Front)]);
    assert_eq!(book.texts(), ["第一章", "第二章", "雪落下来。"]);
    assert_eq!(chapters(&book), [Some(first), None, Some(second)]);
}

/// 删掉一章的头一段，这一章改从下一段开始。原来拿那一段当名字的，名字留下来。
#[test]
fn a_chapter_outlives_its_opening_paragraph() {
    let (first, second) = (chapter(None), chapter(None));
    let mut all = body(&["秋夜", "墙外有两株树。", "雪"]);
    all[0].chapter = Some(first.clone());
    all[2].chapter = Some(second.clone());
    let book = Book::new(&all);
    let remove = |nth: usize| EditChange::Remove {
        paragraph: all[nth].id,
    };
    book.step(vec![remove(0)]);
    let named = Chapter {
        title: Some("秋夜".into()),
        ..first
    };
    assert_eq!(chapters(&book), [Some(named), Some(second.clone())]);
    // 整章都删了，这一章也就没有了，不去抢下一章的头一段。
    book.step(vec![remove(1)]);
    assert_eq!(chapters(&book), [Some(second)]);
    // 最后一段也能删。
    book.step(vec![remove(2)]);
    assert_eq!(chapters(&book), []);
    let (change, _) = insert(None, &["重新写"]);
    book.step(vec![change]);
    assert_eq!(book.texts(), ["重新写"]);
}

#[test]
fn paragraphs_move_change_level_and_open_chapters() {
    let all = body(&["一", "二", "三"]);
    let ids: Vec<_> = all.iter().map(|one| one.id).collect();
    let book = Book::new(&all);
    let moved = |paragraph, after| EditChange::Move { paragraph, after };
    book.step(vec![moved(ids[2], None)]);
    assert_eq!(book.texts(), ["三", "一", "二"]);
    book.step(vec![moved(ids[0], Some(ids[1]))]);
    assert_eq!(book.texts(), ["三", "二", "一"]);
    let level = EditChange::Level {
        paragraph: ids[1],
        level: 2,
    };
    let opening = chapter(Some("新章"));
    let opens = |paragraph| EditChange::Chapter {
        paragraph,
        chapter: Some(opening.clone()),
    };
    book.step(vec![level.clone(), opens(ids[1])]);
    // 同一章改从别的段开始，不会有两个头。
    book.step(vec![opens(ids[0])]);
    let now = book.everything().paragraphs;
    assert_eq!(now[1].level, 2);
    assert_eq!(chapters(&book), [None, None, Some(opening.clone())]);
    // 什么也没有变的，不算一步。
    let nothing = Err(invalid(EditInvalid::NoChanges));
    for same in [level, opens(ids[0]), moved(ids[1], Some(ids[2]))] {
        let done = book.commit(IntentId::random(), vec![same]);
        assert_eq!(done.map(drop), nothing);
    }
}

/// 表格只读：里面的不能改，中间也不能塞东西。前后照常。
#[test]
fn a_table_cannot_be_changed_or_pulled_apart() {
    let all = with_table();
    let ids: Vec<_> = all.iter().map(|one| one.id).collect();
    let book = Book::new(&all);
    let before = book.everything();
    let read_only = Err(invalid(EditInvalid::ReadOnly));
    let between = insert(Some(ids[1]), &["塞进来"]).0;
    for change in [
        text(ids[1], 0, 1, "夏"),
        split(ids[1], 0, Half::Front).0,
        merge(ids[0], ids[1], Half::Front),
        merge(ids[1], ids[2], Half::Front),
        merge(ids[2], ids[3], Half::Rear),
        EditChange::Remove { paragraph: ids[2] },
        EditChange::Move {
            paragraph: ids[1],
            after: None,
        },
        EditChange::Move {
            paragraph: ids[0],
            after: Some(ids[1]),
        },
        EditChange::Level {
            paragraph: ids[1],
            level: 1,
        },
        between,
    ] {
        let done = book.commit(IntentId::random(), vec![text(ids[0], 0, 0, "丢"), change]);
        assert_eq!(done.map(drop), read_only);
    }
    assert_eq!(book.everything(), before);
    book.step(vec![insert(Some(ids[0]), &["前"]).0]);
    book.step(vec![insert(Some(ids[2]), &["后"]).0]);
    assert_eq!(book.texts(), ["表前", "前", "春", "秋", "后", "表后"]);
}

/// 有一项用不上，前面几项也不写。
#[test]
fn an_edit_that_does_not_fit_writes_nothing() {
    let all = body(&["甲𠮷乙", "丙", "丁"]);
    let ids: Vec<_> = all.iter().map(|one| one.id).collect();
    let book = Book::new(&all);
    book.step(vec![EditChange::Remove { paragraph: ids[2] }]);
    let (before, version) = (book.everything(), book.text_version());
    let no_such = || invalid(EditInvalid::NoSuchParagraph);
    let bad = |problem| invalid(EditInvalid::BadPosition { problem });
    let used = EditChange::Insert {
        after: None,
        paragraphs: vec![NewParagraph {
            id: ids[2],
            text: String::new(),
            level: 0,
        }],
    };
    for (change, why) in [
        (
            text(ids[0], 2, 2, "切"),
            bad(PositionProblem::SplitsSurrogate),
        ),
        (text(ids[1], 0, 9, "长"), bad(PositionProblem::OutOfBounds)),
        (
            split(ids[0], 2, Half::Front).0,
            bad(PositionProblem::SplitsSurrogate),
        ),
        (text(ids[2], 0, 0, "删了"), no_such()),
        (merge(ids[1], ids[0], Half::Front), no_such()),
        (merge(ids[1], ids[1], Half::Front), no_such()),
        (insert(Some(ids[2]), &["后"]).0, no_such()),
        // 停用的段号只能由撤销用回来。
        (
            used,
            ErrorKind::StorageFailed(StorageFailed::NothingWritten),
        ),
    ] {
        let changes = vec![text(ids[1], 0, 0, "先写这个"), change.clone()];
        let done = book.commit(IntentId::random(), changes);
        assert_eq!(done.map(drop), Err(why), "{change:?}");
    }
    assert_eq!((book.everything(), book.text_version()), (before, version));
}

fn resend(book: &Book, id: WriteId, op: &CommitEdit) -> Result<WriteReceipt, ServiceError> {
    let params = serde_json::to_value(op).unwrap();
    let op = op.clone();
    send(&book.fixture.book, id, params, move |write| {
        let edited = edit::commit_edit(write, &op)?;
        let marks = ai7_marks::follow(write, &edited)?;
        edit::log(write, &edited, &marks)
    })
}

/// 断在写下和应答之间，用原来的写号重发：拿回原来的回执，不写第二遍。
/// 依据的版本变过、又没有写过的，报冲突，什么也不写。
#[test]
fn a_resent_edit_is_written_once_and_a_stale_one_not_at_all() {
    let paragraph = Paragraph::body("春风");
    let book = Book::new(std::slice::from_ref(&paragraph));
    let op = |base, change| CommitEdit {
        manuscript: book.manuscript,
        base: DataVersion(base),
        intent: IntentId::random(),
        changes: vec![change],
    };
    let first = op(1, text(paragraph.id, 2, 2, "又绿"));
    let (id, late) = (WriteId::random(), WriteId::random());
    let receipt = resend(&book, id, &first).unwrap();
    book.step(vec![text(paragraph.id, 0, 0, "昨夜")]);
    assert_eq!(resend(&book, id, &first).unwrap(), receipt);
    assert_eq!(book.texts(), ["昨夜春风又绿"]);
    let stale_op = op(1, text(paragraph.id, 0, 0, "晚了"));
    for _ in 0..2 {
        let done = resend(&book, late, &stale_op).unwrap_err();
        assert_eq!(done.kind, stale(Area::Text, 1, 3));
    }
    assert_eq!(book.texts(), ["昨夜春风又绿"]);
    assert!(book.history().undo.is_some());
}

/// 同一处反复插入，挤满了要重排：停用的段一起让，撤销才回得到原处；让了位置的段不算改过。
#[test]
fn a_crowded_spot_makes_room_without_touching_the_others() {
    let all = body(&["头", "尾"]);
    let book = Book::new(&all);
    let place = |table: &str, id: ParagraphId| -> i64 {
        let sql = format!("SELECT place FROM {table} WHERE id = ?1");
        let reader = book.fixture.book.read().unwrap();
        let place = reader.query_row(&sql, [id.to_string()], |row| row.get(0));
        place.unwrap()
    };
    let mut expected = vec!["头".to_owned(), "尾".into()];
    let mut removed = None;
    for number in 0..60 {
        let line = format!("第 {number} 次");
        let (change, new) = insert(Some(all[0].id), &[&line]);
        book.step(vec![change]);
        if number == 20 {
            let step = book.step(vec![EditChange::Remove { paragraph: new[0] }]);
            removed = Some((step, new[0], place("retired_paragraphs", new[0])));
        } else {
            expected.insert(1, line);
        }
        assert_eq!(book.texts(), expected);
        // 让了位置的，不算改过。
        let changed = (Some(all[0].id), format!("第 {number} 次"));
        if number != 20 {
            assert_eq!(
                book.changes(book.text_version().0 - 1),
                (vec![], vec![changed])
            );
        }
    }
    let (step, id, before) = removed.unwrap();
    let pushed = place("retired_paragraphs", id);
    assert_ne!(pushed, before, "没有挤满过，这条测试什么也没测到");
    book.undo(step).unwrap();
    let behind = expected.iter().position(|one| one == "第 19 次").unwrap();
    expected.insert(behind, "第 20 次".into());
    assert_eq!(book.texts(), expected);
}

impl Book {
    /// 从那一版到现在：去掉的，和改过的各段在谁后面、现在的文字。说不清的 panic。
    fn changes(&self, since: u64) -> (Vec<ParagraphId>, Vec<(Option<ParagraphId>, String)>) {
        let TextChanges::Some { removed, changed } = self.changes_or_everything(since) else {
            panic!("说不清改了哪几段");
        };
        let changed = changed.into_iter();
        let changed = changed.map(|one| (one.after, one.paragraph.text)).collect();
        (removed, changed)
    }

    fn changes_or_everything(&self, since: u64) -> TextChanges {
        let read = ReadTextChanges {
            manuscript: self.manuscript,
            since: DataVersion(since),
        };
        let mut reader = self.fixture.book.read().unwrap();
        edit::changes(&mut reader, &read).unwrap().0
    }

    fn find(&self, text: &str, after: Option<Cursor>) -> (FoundInManuscript, DataVersion) {
        let find = FindInManuscript {
            manuscript: self.manuscript,
            find: FindText {
                text: text.into(),
                match_case: false,
            },
            after,
        };
        edit::find(&mut self.fixture.book.read().unwrap(), &find).unwrap()
    }

    pub fn replace_all(&self, find: &str, with: &str) -> Result<IntentId, ErrorKind> {
        let asked = ReplaceAll {
            manuscript: self.manuscript,
            base: self.text_version(),
            intent: IntentId::random(),
            find: FindText {
                text: find.into(),
                match_case: false,
            },
            with: with.into(),
        };
        self.write(move |write| {
            let edited = edit::replace_all(write, &asked)?;
            let marks = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &marks)?;
            Ok(asked.intent)
        })
    }
}

#[test]
fn only_what_changed_is_read_again() {
    let all = body(&["一", "二", "三", "四"]);
    let ids: Vec<_> = all.iter().map(|one| one.id).collect();
    let book = Book::new(&all);
    let start = book.text_version().0;
    book.step(vec![EditChange::Remove { paragraph: ids[1] }]);
    book.comment(at(ids[0], 0, 1));
    let (change, new) = split(ids[2], 1, Half::Front);
    book.step(vec![change, text(new, 0, 0, "五")]);
    assert_eq!(
        book.changes(start),
        (
            vec![ids[1]],
            vec![(Some(ids[0]), "三".into()), (Some(ids[2]), "五".into())]
        )
    );
    assert_eq!(book.changes(start + 2), (vec![], vec![]));
    // 不走编辑的改法不记在日志里，不能装作没有改过。
    let version = book.text_version().0;
    let rewritten = Paragraph {
        text: "恢复的".into(),
        ..all[0].clone()
    };
    let rewritten = vec![ParagraphChange::Replace(rewritten)];
    book.fixture.change(version, rewritten).unwrap();
    assert_eq!(book.changes_or_everything(version), TextChanges::Everything);
    book.step(vec![text(ids[3], 0, 0, "又")]);
    assert_eq!(book.changes_or_everything(start), TextChanges::Everything);
    assert_eq!(book.changes(version + 1).1.len(), 1);
    // 改得太多，从头读更快。
    let many: Vec<_> = (0..300).map(|_| "段").collect();
    book.step(vec![insert(None, &many).0]);
    assert_eq!(
        book.changes_or_everything(version + 2),
        TextChanges::Everything
    );
}

/// 查到多少处、换掉多少处是一回事；换以前留了一版；表格里的不动。
#[test]
fn replacing_everything_does_what_the_preview_said() {
    let mut all = with_table();
    all[0].text = "春天，春风。Spring".into();
    all.push(Paragraph {
        part: Part::Footnote,
        ..anchored("注：春", &[note(2), note(3)])
    });
    let book = Book::new(&all);
    let (_, untouched) = book.comment(at(all[0].id, 3, 5));
    let (_, gone) = book.comment(at(all[0].id, 0, 2));
    let before = book.everything();

    let (found, version) = book.find("春", None);
    assert_eq!((found.total, version), (4, book.text_version()));
    let first = &found.page.items[1];
    assert_eq!(first.position, at(all[0].id, 3, 4));
    assert_eq!(
        (&*first.before, &*first.text, &*first.after),
        ("春天，", "春", "风。Spring")
    );
    assert_eq!(book.find("SPRING", None).0.total, 1);
    assert_eq!(book.find("", None).0.total, 0);

    let intent = book.replace_all("春", "秋日").unwrap();
    let texts = book.texts();
    assert_eq!(texts[0], "秋日天，秋日风。Spring");
    assert_eq!(texts[1..], ["春", "秋", "表后", "注：秋日"]);
    let notes = book.everything().paragraphs[4].anchors().unwrap();
    assert_eq!([notes[0].at, notes[1].at], [2, 4]);
    assert!(!book.mark(untouched).placed && !book.mark(gone).placed);
    let mut reader = book.fixture.book.read().unwrap();
    let (kept, _) = versions::page(&mut reader, book.manuscript, None).unwrap();
    assert_eq!(kept.items.len(), 1);
    assert_eq!(kept.items[0].info.kind, VersionKind::BeforeReplace);
    let content = versions::content(&reader, kept.items[0].info.id, None).unwrap();
    assert_eq!(content.items, before.paragraphs);
    drop(reader);

    assert_eq!(book.history().undo.unwrap().intent, intent);
    book.undo(intent).unwrap();
    assert_eq!(book.everything(), before);
    // 只有表格里有的，或者换了也一样的：不留版本，也不算一步。
    let nothing = Err(invalid(EditInvalid::NoChanges));
    assert_eq!(book.replace_all("秋", "冬"), nothing);
    assert_eq!(book.replace_all("没有", "有"), nothing);
    assert_eq!(book.replace_all("春", "春"), nothing);
}

#[test]
fn a_long_list_of_matches_is_read_page_by_page() {
    // 一页的末尾正好断在一段中间，注文里也有。
    let mut all = body(&["春去春来又一春"; 150]);
    all.extend((0..20).map(|_| Paragraph {
        part: Part::Footnote,
        ..Paragraph::body("注：春")
    }));
    let book = Book::new(&all);
    let expected: Vec<_> = all
        .iter()
        .flat_map(|one| {
            let at = |start| at(one.id, start, start + 1);
            match one.part {
                Part::Body => vec![at(0), at(2), at(6)],
                _ => vec![at(2)],
            }
        })
        .collect();
    let (mut found, mut after, mut pages) = (Vec::new(), None, 0);
    loop {
        let (page, _) = book.find("春", after);
        assert_eq!(page.total, 470);
        found.extend(page.page.items.iter().map(|one| one.position));
        pages += 1;
        after = page.page.next;
        if after.is_none() {
            break;
        }
    }
    assert_eq!((found, pages), (expected, 3));

    // 稿件变过了，旧的游标从头再来，处数是新的。
    let (first, _) = book.find("春", None);
    book.step(vec![text(all[0].id, 0, 1, "秋")]);
    let (again, _) = book.find("春", first.page.next);
    assert_eq!(again.total, 469);
    assert_eq!(again.page.items[0].position, at(all[0].id, 2, 3));
}

#[test]
fn the_outline_lists_chapters_and_headings_with_their_length() {
    let (first, second) = (chapter(Some("起名")), chapter(None));
    let mut all = body(&["前言", "第一章", "𠮷田", "小节", "正文", "第二章", "完"]);
    all[1].chapter = Some(first.clone());
    all[3].level = 2;
    all[5].level = 1;
    all[5].chapter = Some(second.clone());
    all.push(Paragraph {
        part: Part::Footnote,
        level: 1,
        ..Paragraph::body("注文不进目录")
    });
    let book = Book::new(&all);
    let read = ReadOutline {
        manuscript: book.manuscript,
        after: None,
    };
    let (page, _) = edit::outline(&mut book.fixture.book.read().unwrap(), &read).unwrap();
    assert_eq!(page.next, None);
    let lines: Vec<_> = page
        .items
        .iter()
        .map(|one| (one.paragraph, one.number, one.chapter, one.title.as_str()))
        .collect();
    assert_eq!(
        lines,
        [
            (all[1].id, 1, Some(first.id), "起名"),
            (all[3].id, 3, None, "小节"),
            (all[5].id, 5, Some(second.id), "第二章"),
        ]
    );
    let sizes: Vec<_> = page.items.iter().map(|one| one.characters).collect();
    assert_eq!(sizes, [5, 4, 4]);
    let levels: Vec<_> = page.items.iter().map(|one| one.level).collect();
    assert_eq!(levels, [0, 2, 1]);
}
