//! 撤销：一样不差地退回，不带走别人的，退不了就说明原因、一个字也不动。

use ai7_protocol::ops::manuscript::{Anchor, Anchored};

use super::*;

/// 做一步再撤销，和没有做过一样；再重做，和做完时一样。
fn there_and_back(all: &[Paragraph], places: &[(usize, u32, u32)], changes: Vec<EditChange>) {
    let book = Book::new(all);
    for (nth, start, end) in places {
        book.comment(at(all[*nth].id, *start, *end));
    }
    let before = book.everything();
    let intent = book.step(changes);
    let after = book.everything();
    assert_ne!(before, after);
    let undone = book.undo(intent).unwrap();
    assert_eq!(book.everything(), before);
    let again = book.undo(undone).unwrap();
    assert_eq!(book.everything(), after);
    // 重做过的那一步还能再撤，撤的是同一步。
    assert_ne!(again, intent);
    book.undo(intent).unwrap();
    assert_eq!(book.everything(), before);
}

#[test]
fn an_undo_puts_a_note_back_between_the_two_words() {
    let mut paragraph = Paragraph::body("甲乙");
    let anchor = |at, what| Anchor { at, what };
    let note = ParagraphId::random();
    let named = |source: &str| Anchored::Other {
        source: source.into(),
        original: Some(SourceId::random()),
        nth: Some(1),
    };
    let anchors = [
        anchor(0, Anchored::Field { end: 1 }),
        anchor(1, Anchored::Note { note }),
        anchor(1, named("公式")),
        anchor(2, named("文本框")),
    ];
    paragraph.set_anchors(&anchors).unwrap();
    let id = paragraph.id;
    let all = [paragraph];
    there_and_back(&all, &[(0, 0, 1), (0, 1, 2)], vec![text(id, 0, 2, "")]);
    there_and_back(&all, &[(0, 0, 2)], vec![text(id, 0, 2, "丙丁戊")]);
    // 一个字一个字地删，也一样。
    there_and_back(
        &all,
        &[(0, 0, 1)],
        vec![text(id, 1, 2, ""), text(id, 0, 1, "")],
    );
    there_and_back(&all, &[(0, 0, 2)], vec![split(id, 1, Half::Rear).0]);
}

/// 换掉的字两头都有注号，或者就在注号跟前加字：做完以后几处挤在一起，退回来还各在各的地方。
#[test]
fn an_undo_tells_apart_the_notes_on_both_ends() {
    let mut paragraph = Paragraph::body("甲乙丙");
    let id = paragraph.id;
    let note = |at| Anchor {
        at,
        what: Anchored::Note {
            note: ParagraphId::random(),
        },
    };
    let bookmark = |at| Anchor {
        at,
        what: Anchored::BookmarkStart {
            source: format!("{at}"),
        },
    };
    let field = Anchor {
        at: 1,
        what: Anchored::Field { end: 2 },
    };
    let anchors = [note(1), bookmark(1), field, note(2), bookmark(2), note(3)];
    paragraph.set_anchors(&anchors).unwrap();
    let all = [paragraph];
    for changes in [
        vec![before(id, 1, 2, "丁戊")],
        vec![before(id, 1, 2, "")],
        vec![before(id, 1, 3, "丁")],
        vec![before(id, 1, 1, "丁")],
        vec![text(id, 1, 1, "丁")],
        vec![before(id, 3, 3, "丁")],
        // 删到注号跟前，再在它前面打字。
        vec![text(id, 1, 2, ""), before(id, 1, 1, "丁")],
        vec![before(id, 1, 1, "丁"), before(id, 2, 2, "戊")],
        vec![split(id, 1, Half::Front).0],
        vec![split(id, 1, Half::Rear).0],
        vec![split_before(id, 1, Half::Front).0],
        vec![split_before(id, 1, Half::Rear).0],
        vec![split_before(id, 2, Half::Front).0],
        vec![split_before(id, 3, Half::Rear).0],
    ] {
        there_and_back(&all, &[(0, 0, 1), (0, 1, 2), (0, 2, 3)], changes);
    }
}

#[test]
fn an_undo_puts_paragraphs_and_chapters_back() {
    let mut all = body(&["第一章", "春风又绿", "", "第二章", "雪"]);
    let ids: Vec<_> = all.iter().map(|one| one.id).collect();
    (all[0].level, all[3].level) = (1, 1);
    all[0].chapter = Some(chapter(None));
    all[3].chapter = Some(chapter(Some("雪")));
    let places = [(0, 0, 2), (1, 0, 2), (1, 1, 4), (3, 0, 3), (4, 0, 1)];
    let remove = |nth: usize| EditChange::Remove {
        paragraph: ids[nth],
    };
    let (one, new) = split(ids[1], 2, Half::Front);
    let (other, _) = split(ids[1], 2, Half::Rear);
    for changes in [
        vec![one.clone()],
        vec![other],
        // 拆开以后又打字、又并回去。
        vec![
            one,
            text(new, 0, 0, "三月"),
            merge(ids[1], new, Half::Front),
        ],
        vec![merge(ids[0], ids[1], Half::Front)],
        vec![merge(ids[2], ids[3], Half::Rear)],
        vec![
            merge(ids[1], ids[2], Half::Front),
            merge(ids[1], ids[3], Half::Front),
        ],
        vec![remove(0)],
        vec![remove(3), remove(4)],
        vec![remove(0), remove(1), remove(2), remove(3), remove(4)],
        vec![
            EditChange::Move {
                paragraph: ids[3],
                after: None,
            },
            remove(0),
        ],
        vec![insert(Some(ids[1]), &["粘贴一", "粘贴二"]).0],
        vec![EditChange::Chapter {
            paragraph: ids[4],
            chapter: all[3].chapter.clone(),
        }],
    ] {
        there_and_back(&all, &places, changes);
    }
}

/// 连着打字分几次存，还是一步；中间加过批注，后面打的另算一步，撤销不带走批注。
#[test]
fn typing_in_several_commits_is_one_step_and_spares_the_comment() {
    let paragraph = Paragraph::body("秋");
    let id = paragraph.id;
    let book = Book::new(&[paragraph]);
    let typing = IntentId::random();
    for (nth, word) in ["夜", "在", "我"].iter().enumerate() {
        let at = nth as u32 + 1;
        book.commit(typing, vec![text(id, at, at, word)]).unwrap();
    }
    let (_, mark) = book.comment(at(id, 1, 2));
    book.commit(typing, vec![text(id, 4, 4, "的后园")]).unwrap();
    let last = book.history().undo.unwrap();
    assert_ne!(last.intent, typing);
    book.undo(last.intent).unwrap();
    assert_eq!(book.texts(), ["秋夜在我"]);
    assert!(book.mark(mark).placed);

    let commented = book.history().undo.unwrap();
    assert_eq!(commented.kind, EditKind::Mark);
    // 隔着批注撤打的字：字退回，批注还在，只是原文没有了。
    book.undo(typing).unwrap();
    assert_eq!(book.texts(), ["秋"]);
    assert!(!book.mark(mark).placed);
    assert_eq!(book.history().undo.unwrap().intent, commented.intent);
}

#[test]
fn history_walks_back_and_forward_and_new_words_end_the_redo() {
    let paragraph = Paragraph::body("");
    let id = paragraph.id;
    let book = Book::new(&[paragraph]);
    let empty = book.history();
    assert_eq!((empty.undo, empty.redo), (None, None));
    let steps: Vec<_> = ["一", "二", "三"]
        .iter()
        .enumerate()
        .map(|(nth, word)| book.step(vec![text(id, nth as u32, nth as u32, word)]))
        .collect();
    let expect = |undo: Option<IntentId>, texts: &str| {
        let history = book.history();
        assert_eq!(history.undo.map(|one| one.intent), undo);
        assert_eq!(book.texts(), [texts]);
        if let Some(redo) = &history.redo {
            assert_eq!(redo.kind, EditKind::Type);
        }
        history.redo.map(|one| one.intent)
    };
    book.undo(steps[2]).unwrap();
    book.undo(steps[1]).unwrap();
    let redo = expect(Some(steps[0]), "一").unwrap();
    book.undo(redo).unwrap();
    let redo = expect(Some(steps[1]), "一二").unwrap();
    book.undo(redo).unwrap();
    assert_eq!(expect(Some(steps[2]), "一二三"), None);
    book.undo(steps[2]).unwrap();
    book.undo(steps[1]).unwrap();
    let new = book.step(vec![text(id, 1, 1, "新")]);
    assert_eq!(expect(Some(new), "一新"), None);
    book.undo(new).unwrap();
    book.undo(steps[0]).unwrap();
    let redo = expect(None, "");
    assert!(redo.is_some());
    // 撤过的不能再撤一次。
    let gone = Err(refused(UndoRefused::NoSuchStep));
    assert_eq!(book.undo(steps[0]), gone);
    assert_eq!(book.undo(steps[2]), gone);
    assert_eq!(book.undo(IntentId::random()), gone);
}

/// 指着看到的最后一步撤，中间别处又写了一步：不撤，先让编辑看到新的。
#[test]
fn an_undo_based_on_an_old_history_is_refused() {
    let paragraph = Paragraph::body("秋夜");
    let id = paragraph.id;
    let book = Book::new(&[paragraph]);
    let intent = book.step(vec![text(id, 2, 2, "深")]);
    let seen = edit::history_version(&book.fixture.book.read().unwrap()).unwrap();
    book.comment(at(id, 0, 1));
    let manuscript = book.manuscript;
    let done = book.write(move |write| {
        let asked = UndoEdit {
            manuscript,
            base: seen,
            intent: IntentId::random(),
            undoes: intent,
        };
        edit::undo(write, &asked, ai7_marks::snapshot).map(drop)
    });
    let current = DataVersion(seen.0 + 1);
    let changed = EditStale::HistoryChanged {
        base: seen,
        current,
    };
    assert_eq!(done, Err(ErrorKind::EditStale(changed)));
    assert_eq!(book.texts(), ["秋夜深"]);
}

/// 后来动过其中一处，整步都不退；没有碰到的，挪过位置也照样退。
#[test]
fn a_step_goes_back_whole_or_not_at_all() {
    let all = body(&["春风春", "春水"]);
    let ids = [all[0].id, all[1].id];
    let book = Book::new(&all);
    let intent = book.replace_all("春", "秋天的").unwrap();
    book.step(vec![text(ids[0], 0, 0, "看，")]);
    book.step(vec![text(ids[1], 4, 4, "呀")]);
    let touched = book.step(vec![text(ids[1], 1, 2, "日")]);
    let before = book.everything();
    let refused = Err(refused(UndoRefused::ChangedSince));
    assert_eq!(book.undo(intent), refused);
    assert_eq!(book.everything(), before);
    // 碰过的那一处自己退掉以后，就能退了。
    book.undo(touched).unwrap();
    book.undo(intent).unwrap();
    assert_eq!(book.texts(), ["看，春风春", "春水呀"]);

    // 删掉的字回不到说不清前后的地方。
    let paragraph = Paragraph::body("甲乙丙");
    let id = paragraph.id;
    let book = Book::new(&[paragraph]);
    let intent = book.step(vec![text(id, 1, 2, "")]);
    book.step(vec![text(id, 1, 1, "丁")]);
    assert_eq!(book.undo(intent), refused);
    // 段已经拆开的，也不退。
    let intent = book.step(vec![text(id, 0, 1, "午")]);
    book.step(vec![split(id, 2, Half::Front).0]);
    assert_eq!(book.undo(intent), refused);
    assert_eq!(book.texts(), ["午丁", "丙"]);
}

/// 两段并好以后又在后面加了一段：撤掉合并，加的那一段排在两半后面，不夹在中间。
#[test]
fn a_merge_undone_late_keeps_its_two_halves_together() {
    let all = body(&["前半，", "后半。", "下一段"]);
    let ids = [all[0].id, all[1].id];
    for kept in [Half::Front, Half::Rear] {
        let book = Book::new(&all);
        let merged = book.step(vec![merge(ids[0], ids[1], kept)]);
        let whole = if kept == Half::Front { ids[0] } else { ids[1] };
        book.step(vec![insert(Some(whole), &["后加的"]).0]);
        book.undo(merged).unwrap();
        assert_eq!(book.texts(), ["前半，", "后半。", "后加的", "下一段"]);
    }
}

/// 处置、加、删标记各是一步，和改字一样能退；处置以后又改判过的不退。
#[test]
fn steps_that_only_touch_marks_are_undone_too() {
    let paragraph = Paragraph::body("春风又绿");
    let id = paragraph.id;
    let book = Book::new(&[paragraph]);
    let (added, mark) = book.comment(at(id, 2, 4));
    let open = book.everything();
    let dismissed = book.mark_step(EditKind::Decide, vec![decide(mark, State::Rejected)]);
    let rejected = book.everything();
    let version = book.text_version();
    let history = book.history().undo.unwrap();
    assert_eq!(
        (history.intent, history.kind),
        (dismissed, EditKind::Decide)
    );

    let undone = book.undo(dismissed).unwrap();
    assert_eq!(book.everything(), open);
    book.undo(undone).unwrap();
    assert_eq!(book.everything(), rejected);
    assert_eq!(book.text_version(), version, "正文没有动，版本也不动");
    // 改判过就不能越过去撤前一次。
    let again = book.mark_step(EditKind::Decide, vec![decide(mark, State::Accepted)]);
    let refused = Err(refused(UndoRefused::ChangedSince));
    assert_eq!(book.undo(dismissed), refused);
    assert_eq!(book.undo(added), refused);
    book.undo(again).unwrap();
    book.undo(dismissed).unwrap();

    // 删掉以后前面又打了字，加回来的还在自己那几个字上。
    let removed = book.mark_step(EditKind::Mark, vec![MarkChange::Remove(mark)]);
    book.step(vec![text(id, 0, 0, "昨日")]);
    book.undo(removed).unwrap();
    let back = book.mark(mark);
    assert_eq!((back.position, back.placed), (at(id, 4, 6), true));
}

/// 改字碰掉过的标记，撤销时后来又在前面打过字，也回到自己的字上。
#[test]
fn a_mark_finds_its_words_again_after_later_typing() {
    let paragraph = Paragraph::body("春风又绿江南岸");
    let id = paragraph.id;
    let book = Book::new(&[paragraph]);
    let (_, mark) = book.comment(at(id, 3, 6));
    let intent = book.step(vec![text(id, 4, 5, "河"), text(id, 0, 1, "东")]);
    assert!(!book.mark(mark).placed);
    book.step(vec![text(id, 0, 0, "又是")]);
    book.undo(intent).unwrap();
    assert_eq!(book.texts(), ["又是春风又绿江南岸"]);
    let back = book.mark(mark);
    assert_eq!((back.position, back.placed), (at(id, 5, 8), true));
}

/// 恢复过旧版以后，恢复以前的各步都不能再撤：动的已经不是这份稿子。
#[test]
fn nothing_before_a_restore_can_be_undone() {
    let paragraph = Paragraph::body("秋夜");
    let id = paragraph.id;
    let book = Book::new(&[paragraph]);
    let before = book.step(vec![text(id, 2, 2, "深")]);
    let undone = book.step(vec![text(id, 0, 0, "是")]);
    book.undo(undone).unwrap();
    book.comment(at(id, 0, 1));
    book.fixture.sql(&format!(
        "INSERT INTO restores (id, manuscript, kind, target, kept, text_version, marks_version,
                               last_decision)
         SELECT 'r', '{}', 'restore', 'a', 'b', {}, version, 0 FROM (SELECT 1 AS version)",
        book.manuscript,
        book.text_version().0,
    ));
    let history = book.history();
    assert_eq!((history.undo, history.redo), (None, None));
    assert_eq!(book.undo(before), Err(refused(UndoRefused::NoSuchStep)));
    // 只动标记的新一步，正文版本没有变，也认得出在恢复以后。
    let (after, _) = book.comment(at(id, 1, 2));
    assert_eq!(book.history().undo.unwrap().intent, after);
    let typed = book.step(vec![text(id, 0, 0, "再")]);
    book.undo(typed).unwrap();
    book.undo(after).unwrap();
    assert_eq!(book.history().undo, None);
}
