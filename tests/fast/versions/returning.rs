//! 从恢复返回：只逆转那一次恢复，之后做的都留着，不能两全的逐条说。

use ai7_protocol::ops::versions::ReturnConflict;

use super::*;

/// 恢复以后写的字、加的批注、改判都留着；恢复退掉的那几段回来。
#[test]
fn work_done_after_the_restore_is_kept() {
    let all = body(&["第一章", "他在秋夜里走着。", "她没有回头。", "灯亮着。"]);
    let book = Book::new(&all);
    let accepted = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let elsewhere = book.mark(all[3].id, "亮着", None);
    let old = book.save("甲");
    book.decide(accepted, State::Accepted, None).unwrap();
    let restore = book.restore(old);

    book.retype(all[2].id, "没有", "始终没有");
    let added = ParagraphId::random();
    book.commit(vec![EditChange::Insert {
        after: Some(all[2].id),
        paragraphs: vec![NewParagraph {
            id: added,
            text: "恢复以后新写的一段。".into(),
            level: 0,
        }],
    }])
    .unwrap();
    let on_added = book.mark(added, "新写", None);
    let on_restored = book.mark(all[1].id, "走着", None);
    let on_words_going_away = book.mark(all[1].id, "秋夜里", None);
    book.decide(elsewhere, State::Resolved, None).unwrap();

    let preview = book.return_preview(restore).unwrap();
    assert_eq!((preview.conflicts, preview.paragraphs), (vec![], 1));
    book.go_back(restore);
    let now = book.everything();
    assert_eq!(
        now.texts(),
        [
            "第一章",
            "他在冬夜里走着。",
            "她始终没有回头。",
            "恢复以后新写的一段。",
            "灯亮着。",
        ]
    );
    assert_eq!(book.get(accepted).state, State::Accepted);
    assert_eq!(book.get(elsewhere).state, State::Resolved);
    assert!(book.get(on_added).placed && book.get(on_restored).placed);
    let lost = book.get(on_words_going_away);
    assert_eq!((lost.placed, lost.state), (false, State::Open));
}

/// 恢复退过的那一段，之后又改了：返回以后是恢复以前的字，后改的只在自动留的那一版里，事先说清是哪一段。
#[test]
fn a_paragraph_changed_on_both_sides_is_named() {
    let all = body(&["第一章", "秋夜。", "春风。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    let restore = book.restore(old);
    book.retype(all[1].id, "秋夜", "夏夜");
    let after = book.everything();
    let preview = book.return_preview(restore).unwrap();
    let paragraph = all[1].id;
    assert_eq!(preview.conflicts, [ReturnConflict::Text { paragraph }]);
    let returned = book.go_back(restore);
    assert_eq!(book.everything().text(paragraph), Some("冬夜。"));
    assert_eq!(book.content(book.kept(returned)), after.paragraphs);

    // 后来改成的正好是恢复以前的字，就没有什么要选的。
    let restore = book.restore(old);
    book.retype(paragraph, "秋夜", "冬夜");
    let preview = book.return_preview(restore).unwrap();
    assert_eq!((preview.conflicts, preview.paragraphs), (vec![], 0));
    book.go_back(restore);
    assert_eq!(book.everything().text(paragraph), Some("冬夜。"));
}

/// 退回待处置以后又判了一次：以后来的为准，并且说出来。撤销掉的那次判不算。
#[test]
fn a_later_decision_wins_and_is_named() {
    let all = body(&["第一章", "秋夜，春风。"]);
    let book = Book::new(&all);
    let one = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let two = book.mark(all[1].id, "春风", Some("晚风"));
    let old = book.save("甲");
    book.decide(one, State::Accepted, None).unwrap();
    book.decide(two, State::Accepted, None).unwrap();
    let restore = book.restore(old);
    book.decide(one, State::Rejected, None).unwrap();
    book.decide(two, State::Rejected, None).unwrap();
    book.undo_last().unwrap();
    assert_eq!(book.get(two).state, State::Open);
    let preview = book.return_preview(restore).unwrap();
    assert_eq!(preview.conflicts, [ReturnConflict::Decision { mark: one }]);
    book.go_back(restore);
    assert_eq!(book.get(one).state, State::Rejected);
    assert_eq!(book.get(two).state, State::Accepted);
    assert_eq!(book.everything().text(all[1].id), Some("冬夜，晚风。"));
}

/// 恢复以后新接受的一条，改上去的字要是跟着那一段一起没了，不能还说它接受着。
#[test]
fn an_acceptance_whose_words_go_away_is_reopened() {
    let all = body(&["第一章", "他在秋夜里走着，灯亮着。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[1].id, "走着", "慢慢走着");
    let restore = book.restore(old);
    let mark = book.mark(all[1].id, "灯亮着", Some("灯灭了"));
    book.decide(mark, State::Accepted, None).unwrap();
    let returned = book.go_back(restore);
    assert_eq!(
        book.everything().text(all[1].id),
        Some("他在秋夜里慢慢走着，灯亮着。")
    );
    let mark_now = book.get(mark);
    assert_eq!((mark_now.state, mark_now.placed), (State::Open, true));
    assert_eq!(book.effect(returned, mark).as_deref(), Some("reopened"));
}

/// 恢复两次，要从最后一次往回退。每退一次都回到那一次以前。
#[test]
fn nested_restores_return_in_order() {
    let all = body(&["第一章", "甲。", "乙。"]);
    let book = Book::new(&all);
    let first = book.save("一");
    book.retype(all[1].id, "甲", "甲甲");
    let second = book.save("二");
    book.retype(all[2].id, "乙", "乙乙");
    let start = book.everything();
    let outer = book.restore(second);
    let middle = book.everything();
    let inner = book.restore(first);
    assert_eq!(book.restores(), [inner, outer]);
    for wrong in [outer, RestoreId::random()] {
        let refused = book.return_preview(wrong).unwrap_err();
        assert_eq!(refused, ErrorKind::NotFound(NotFound::Restore));
        let basis = book.return_preview(inner).unwrap().basis;
        let refused = book.go_back_from(wrong, basis).unwrap_err();
        assert_eq!(refused, ErrorKind::NotFound(NotFound::Restore));
    }
    let basis = book.return_preview(inner).unwrap().basis;
    book.go_back_from(inner, basis.clone()).unwrap();
    assert_eq!(book.everything(), middle);
    assert_eq!(book.restores(), [outer]);
    // 点两下：第二下不能再退一次。
    let twice = book.go_back_from(inner, basis).unwrap_err();
    assert!(matches!(twice, ErrorKind::EditStale(_)), "{twice:?}");
    assert_eq!(book.everything(), middle);
    // 两次返回之间写的字也留着。
    book.retype(all[0].id, "第一章", "第一章　起");
    book.go_back(outer);
    let now = book.everything();
    assert_eq!(now.texts(), ["第一章　起", "甲甲。", "乙乙。"]);
    assert_eq!(now.marks, start.marks);
    assert_eq!(book.restores(), []);
}

/// 恢复以后把恢复动过的一段和没动过的一段并起来，再返回：没动过的那一段的字不能跟着消失。
#[test]
fn merging_after_the_restore_loses_no_words() {
    let all = body(&["第一章", "秋夜。", "没有动过的一段。", "末段。"]);
    let old_texts = ["第一章", "冬夜。", "没有动过的一段。", "末段。"];
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    let restore = book.restore(old);
    book.commit(vec![EditChange::Merge {
        front: all[1].id,
        rear: all[2].id,
        kept: Half::Front,
    }])
    .unwrap();
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    let named = |nth: usize| {
        let paragraph = all[nth].id;
        conflicts.contains(&ReturnConflict::Text { paragraph })
    };
    assert!(named(1) && named(2));
    book.go_back(restore);
    assert_eq!(book.everything().texts(), old_texts);

    // 拆开的也一样：不能前半段回到整段，后半段又多出来一份。
    let restore = book.restore(old);
    book.commit(vec![EditChange::Split {
        paragraph: all[1].id,
        at: 1,
        new: ParagraphId::random(),
        kept: Half::Front,
        before_anchors: false,
    }])
    .unwrap();
    book.go_back(restore);
    assert_eq!(book.everything().texts(), old_texts);

    // 和恢复不相干的两段，拆并照样留着。
    let restore = book.restore(old);
    book.commit(vec![EditChange::Merge {
        front: all[2].id,
        rear: all[3].id,
        kept: Half::Rear,
    }])
    .unwrap();
    assert_eq!(book.return_preview(restore).unwrap().conflicts, []);
    book.go_back(restore);
    assert_eq!(
        book.everything().texts(),
        ["第一章", "冬夜。", "没有动过的一段。末段。"]
    );
}

/// 注号和注文总是一起在、一起不在；章开头也只有一处。
#[test]
fn notes_and_chapter_openings_stay_whole() {
    let mut all = body(&["第一章", "带注的一段。", "第二段。"]);
    all.extend(body(&["第二章", "末段。"]));
    let foot = note("注文");
    noted(&mut all[1], 2, foot.id);
    all.push(foot.clone());
    let book = Book::new(&all);
    let old = book.save("甲");
    // 恢复以前删掉了带注的一段，也把第二章的开头并没了。
    book.commit(vec![
        EditChange::Remove {
            paragraph: all[1].id,
        },
        EditChange::Remove { paragraph: foot.id },
        EditChange::Remove {
            paragraph: all[3].id,
        },
    ])
    .unwrap();
    let before = book.everything();
    let restore = book.restore(old);
    // 恢复以后改了注文：返回会让注号没有了，注文也不能孤零零留着，要说出来。
    book.retype(foot.id, "注文", "改过的注文");
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert_eq!(conflicts, [ReturnConflict::Text { paragraph: foot.id }]);
    book.go_back(restore);
    assert_eq!(book.everything(), before);

    // 恢复没有动注文，恢复以后把带注的一段连注删了，返回时那一段回来，注文也要一起回来。
    book.restore(old);
    book.retype(all[1].id, "一段", "一整段");
    let changed = book.save("乙");
    book.retype(all[1].id, "带注", "有注");
    let restore = book.restore(changed);
    book.commit(vec![
        EditChange::Remove {
            paragraph: all[1].id,
        },
        EditChange::Remove { paragraph: foot.id },
    ])
    .unwrap();
    book.go_back(restore);
    let now = book.everything();
    assert_eq!(now.text(all[1].id), Some("有注的一整段。"));
    assert_eq!(now.text(foot.id), Some("注文"));
}

/// 收过新的一稿以后，上一稿里做过的恢复不能再返回：那会把旧稿的段写进新稿。
#[test]
fn a_restore_cannot_be_returned_across_a_new_round() {
    let all = body(&["第一章", "秋夜。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    let restore = book.restore(old);
    assert_eq!(book.restores(), [restore]);
    super::removing::import(&book, &all, vec![]);
    book.fixture
        .sql("UPDATE rounds SET received_at = received_at + 5");
    assert_eq!(book.restores(), []);
    let refused = book.return_preview(restore).unwrap_err();
    assert_eq!(refused, ErrorKind::NotFound(NotFound::Restore));
}

/// 收稿、删稿次都清空操作日志。恢复以后并过段的事查不到了，再返回会悄悄少半段字。
#[test]
fn a_restore_cannot_be_returned_once_the_steps_since_are_gone() {
    let all = body(&["第一章", "秋夜。", "春风。"]);
    let book = Book::new(&all);
    super::removing::import(&book, &all, vec![]);
    let old = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    book.restore(old);
    book.commit(vec![EditChange::Merge {
        front: all[1].id,
        rear: all[2].id,
        kept: Half::Front,
    }])
    .unwrap();
    let wrong = super::removing::import(&book, &body(&["别的书。"]), vec![]);
    book.remove(wrong, book.removal(wrong).unwrap().basis)
        .unwrap();
    assert_eq!(book.everything().texts(), ["第一章", "秋夜。春风。"]);
    assert_eq!(book.restores(), []);
}
