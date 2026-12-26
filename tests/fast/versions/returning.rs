//! 从恢复返回：只逆转那一次恢复，之后做的都留着，不能两全的逐条说。

use ai7_protocol::ops::{import::HiddenWhy, versions::ReturnConflict};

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

/// 退回待处置以后又判了一次：处置和字都以后来的为准，并且说出来。撤销掉的那次判不算。
#[test]
fn a_later_decision_wins_and_is_named() {
    let all = body(&["第一章", "秋夜，春风，绿灯。"]);
    let book = Book::new(&all);
    let one = book.mark(all[1].id, "秋夜", Some("深冬的夜"));
    let two = book.mark(all[1].id, "春风", Some("晚风"));
    let old = book.save("甲");
    book.decide(one, State::Accepted, None).unwrap();
    book.decide(two, State::Accepted, None).unwrap();
    book.retype(all[1].id, "绿灯", "红灯");
    let lamp = book.mark(all[1].id, "红灯", None);
    let restore = book.restore(old);
    book.decide(one, State::Rejected, None).unwrap();
    book.decide(two, State::Rejected, None).unwrap();
    book.undo_last().unwrap();
    assert_eq!(book.get(two).state, State::Open);
    let preview = book.return_preview(restore).unwrap();
    assert_eq!(preview.conflicts, [ReturnConflict::Decision { mark: one }]);
    book.go_back(restore);
    // 被拒的字不写回去，这一段别的字照样回到恢复以前。
    assert_eq!(
        book.everything().text(all[1].id),
        Some("秋夜，晚风，红灯。")
    );
    assert_eq!(
        (book.get(one).state, book.get(one).placed),
        (State::Rejected, true)
    );
    assert_eq!(book.get(two).state, State::Accepted);
    assert!(book.get(lamp).placed);
}

/// 只差那一处的，返回以后这一段就是现在的样子；后来换一种改法接受了的，也留着后来的字。
#[test]
fn words_follow_the_later_decision() {
    let all = body(&["第一章", "秋夜。", "春的风。"]);
    let book = Book::new(&all);
    let whole = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let gone = book.mark(all[2].id, "的", Some(""));
    let old = book.save("甲");
    book.decide(whole, State::Accepted, None).unwrap();
    book.decide(gone, State::Accepted, None).unwrap();
    let restore = book.restore(old);
    assert_eq!(book.everything().texts(), ["第一章", "秋夜。", "春的风。"]);
    book.decide(whole, State::Accepted, Some("寒夜")).unwrap();
    book.decide(gone, State::Rejected, None).unwrap();
    let preview = book.return_preview(restore).unwrap();
    assert_eq!(preview.paragraphs, 0);
    let mut named = preview.conflicts;
    let mut both = [whole, gone].map(|mark| ReturnConflict::Decision { mark });
    named.sort_by_key(|one| format!("{one:?}"));
    both.sort_by_key(|one| format!("{one:?}"));
    assert_eq!(named, both);
    book.go_back(restore);
    assert_eq!(book.everything().texts(), ["第一章", "寒夜。", "春的风。"]);
    assert_eq!(book.get(whole).state, State::Accepted);
    assert_eq!(book.get(gone).state, State::Rejected);
}

/// 建议的字里夹着注号：后来拒绝了，字和注号都照现在的，注文也在。
#[test]
fn a_note_inside_rejected_words_stays_where_it_was() {
    let mut all = body(&["第一章", "他在秋夜里。"]);
    let foot = note("注文");
    noted(&mut all[1], 3, foot.id);
    all.push(foot);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", Some("漫长的冬夜"));
    let old = book.save("甲");
    book.decide(mark, State::Accepted, None).unwrap();
    book.retype(all[1].id, "他", "她");
    let restore = book.restore(old);
    book.decide(mark, State::Rejected, None).unwrap();
    book.go_back(restore);
    let now = book.everything();
    assert_eq!(now.text(all[1].id), Some("她在秋夜里。"));
    assert_eq!(now.paragraphs[1].anchors(), all[1].anchors());
    assert_eq!(now.text(all[2].id), Some("注文"));
}

/// 换掉的字后面有一个域、一截看不见的字：返回以后还盖着原来那几个字，不多盖也不少盖。
#[test]
fn what_covers_later_words_still_covers_them() {
    let mut all = body(&["第一章", "他在秋夜里走着。"]);
    let why = HiddenWhy::SameColour;
    let covers = [Anchored::Field { end: 7 }, Anchored::Hidden { end: 7, why }]
        .map(|what| Anchor { at: 5, what });
    all[1].set_anchors(&covers).unwrap();
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", Some("漫长的冬夜"));
    let old = book.save("甲");
    book.decide(mark, State::Accepted, None).unwrap();
    book.retype(all[1].id, "他", "她");
    let restore = book.restore(old);
    book.decide(mark, State::Rejected, None).unwrap();
    book.go_back(restore);
    let now = book.everything();
    assert_eq!(now.text(all[1].id), Some("她在秋夜里走着。"));
    assert_eq!(now.paragraphs[1].anchors().unwrap(), covers);
}

/// 拒绝以后又在这几个字里打了字，字里还夹着注号：恢复没有动过这一段，后打的字留着，不点名。
#[test]
fn typing_inside_rejected_words_stays() {
    let mut all = body(&["第一章", "他在秋夜里。"]);
    let foot = note("注文");
    noted(&mut all[1], 3, foot.id);
    all.push(foot);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let old = book.save("甲");
    book.decide(mark, State::Accepted, None).unwrap();
    let restore = book.restore(old);
    book.decide(mark, State::Rejected, None).unwrap();
    book.retype(all[1].id, "夜", "深夜");
    let typed = book.everything().paragraphs[1].clone();
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert_eq!(conflicts, [ReturnConflict::Decision { mark }]);
    book.go_back(restore);
    assert_eq!(book.everything().paragraphs[1], typed);
}

/// 稿面上是编辑自己的改法，账上最后一次接受却是撤销掉的另一种。后来按那一种又接受了，字照后来的。
#[test]
fn the_words_on_the_page_are_the_ones_replaced() {
    let all = body(&["第一章", "秋夜。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let old = book.save("甲");
    book.decide(mark, State::Accepted, Some("寒夜")).unwrap();
    let first = book.restore(old);
    book.decide(mark, State::Accepted, None).unwrap();
    book.undo_last().unwrap();
    book.go_back(first);
    assert_eq!(book.everything().texts(), ["第一章", "寒夜。"]);
    let restore = book.restore(old);
    book.decide(mark, State::Accepted, None).unwrap();
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert_eq!(conflicts, [ReturnConflict::Decision { mark }]);
    book.go_back(restore);
    assert_eq!(book.everything().texts(), ["第一章", "冬夜。"]);
    assert_eq!(book.get(mark).state, State::Accepted);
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

fn split(paragraph: ParagraphId, at: u32, kept: Half) -> (ParagraphId, EditChange) {
    let new = ParagraphId::random();
    let change = EditChange::Split {
        paragraph,
        at,
        new,
        kept,
        before_anchors: false,
    };
    (new, change)
}

fn insert(after: ParagraphId, text: &str) -> EditChange {
    EditChange::Insert {
        after: Some(after),
        paragraphs: vec![NewParagraph {
            id: ParagraphId::random(),
            text: text.into(),
            level: 0,
        }],
    }
}

/// 前一段后来拆开过，退回来的段排在拆出来的最后一截后面，不插到中间去。
#[test]
fn a_returned_paragraph_goes_behind_every_piece() {
    for kept in [Half::Front, Half::Rear] {
        let all = body(&["第一章", "甲前半，甲中间，甲后半。", "丙。"]);
        let book = Book::new(&all);
        let old = book.save("甲");
        book.commit(vec![insert(all[1].id, "乙。")]).unwrap();
        let restore = book.restore(old);
        let (new, once) = split(all[1].id, 4, kept);
        book.commit(vec![once]).unwrap();
        let rear = if kept == Half::Front { new } else { all[1].id };
        let (_, twice) = split(rear, 4, kept);
        book.commit(vec![twice]).unwrap();
        assert_eq!(book.return_preview(restore).unwrap().conflicts, []);
        book.go_back(restore);
        assert_eq!(
            book.everything().texts(),
            ["第一章", "甲前半，", "甲中间，", "甲后半。", "乙。", "丙。"]
        );
    }
}

/// 前后两段后来并成了一段，中间那一段放哪里都不对：放好，并且说出来。
#[test]
fn a_returned_paragraph_without_a_sure_place_is_named() {
    let all = body(&["第一章", "甲。", "丙。", "丁。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.commit(vec![insert(all[1].id, "乙。")]).unwrap();
    let paragraph = book.everything().paragraphs[2].id;
    let restore = book.restore(old);
    book.commit(vec![EditChange::Merge {
        front: all[1].id,
        rear: all[2].id,
        kept: Half::Front,
    }])
    .unwrap();
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert_eq!(conflicts, [ReturnConflict::Text { paragraph }]);
    book.go_back(restore);
    assert_eq!(
        book.everything().texts(),
        ["第一章", "甲。丙。", "乙。", "丁。"]
    );
}

/// 恢复挪过整章，之后在那一章末尾写的一段，跟着那一章走，不跑到书的最前面。
#[test]
fn a_new_paragraph_goes_with_its_chapter() {
    let mut all = body(&["第一章", "甲。"]);
    all.extend(body(&["第二章", "乙。"]));
    all.extend(body(&["第三章", "丙。"]));
    let book = Book::new(&all);
    let old = book.save("甲");
    // 恢复以前把第三章挪到了最前面。
    for (nth, after) in [(4, None), (5, Some(all[4].id))] {
        let paragraph = all[nth].id;
        book.commit(vec![EditChange::Move { paragraph, after }])
            .unwrap();
    }
    let restore = book.restore(old);
    book.commit(vec![insert(all[5].id, "第三章末尾新写的。")])
        .unwrap();
    book.commit(vec![insert(all[1].id, "第一章末尾新写的。")])
        .unwrap();
    assert_eq!(book.return_preview(restore).unwrap().conflicts, []);
    book.go_back(restore);
    assert_eq!(
        book.everything().texts(),
        [
            "第三章",
            "丙。",
            "第三章末尾新写的。",
            "第一章",
            "甲。",
            "第一章末尾新写的。",
            "第二章",
            "乙。",
        ]
    );
}

/// 恢复以后把一句话从一段剪到另一段，只退其中一段，这句话就会没有，或者多一份。两段一起定，都说出来。
#[test]
fn a_sentence_cut_from_one_paragraph_to_another_is_decided_whole() {
    // 短的也一样，先贴上再把原处的删掉也一样；剪和贴之间还打过别的字，也认得。
    for (sentence, between, pasted_first) in [
        ("要挪的一句。", true, false),
        ("好的。", false, false),
        ("好的。", false, true),
    ] {
        for restored_gets_it in [true, false] {
            let from_text = format!("甲段。{sentence}");
            let texts = if restored_gets_it {
                ["第一章", &from_text, "乙文。", "丙段。"]
            } else {
                ["第一章", "甲段。", "乙文。", "丙段。"]
            };
            let all = body(&texts);
            let book = Book::new(&all);
            let (one, two, three) = (all[1].id, all[2].id, all[3].id);
            let old = if restored_gets_it {
                let old = book.save("甲");
                book.retype(two, "乙文", "乙一文");
                old
            } else {
                book.retype(two, "乙文。", &format!("乙文。{sentence}"));
                let old = book.save("甲");
                book.retype(two, "乙文", "乙一文");
                old
            };
            let before = book.everything();
            let restore = book.restore(old);
            let (from, to) = if restored_gets_it {
                (one, two)
            } else {
                (two, one)
            };
            if pasted_first {
                book.retype(to, "", sentence);
            }
            book.retype(from, sentence, "");
            if between {
                book.retype(three, "丙段", "丙新段");
            }
            // 贴在段首：前后都连不成四个一样的字，短的那句只能靠紧挨着的两步认。
            if !pasted_first {
                book.retype(to, "", sentence);
            }
            let conflicts = book.return_preview(restore).unwrap().conflicts;
            assert_eq!(
                conflicts,
                [one, two].map(|paragraph| ReturnConflict::Text { paragraph })
            );
            let after = book.everything();
            let returned = book.go_back(restore);
            let now = book.everything();
            assert_eq!(now.text(one), before.text(one));
            assert_eq!(now.text(two), before.text(two));
            // 剪贴以外的还留着；整本在自动留的那一版里。
            assert_eq!(now.text(three), after.text(three));
            assert_eq!(book.content(book.kept(returned)), after.paragraphs);
        }
    }
}

/// 剪走的那一段正好和恢复以前一样，也一起点名：只说另一段，编辑不知道这一句是从哪里来的。
#[test]
fn both_paragraphs_of_a_moved_sentence_are_named() {
    let all = body(&["第一章", "甲段。要挪的一句。", "乙文。"]);
    let book = Book::new(&all);
    let (one, two) = (all[1].id, all[2].id);
    let old = book.save("甲");
    book.retype(one, "要挪的一句。", "");
    book.retype(two, "乙文。", "乙文。要挪的一句。");
    let restore = book.restore(old);
    book.retype(one, "要挪的一句。", "");
    book.retype(two, "乙文。", "要挪的一句。乙文。");
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert_eq!(
        conflicts,
        [one, two].map(|paragraph| ReturnConflict::Text { paragraph })
    );
    book.go_back(restore);
    assert_eq!(
        book.everything().texts(),
        ["第一章", "甲段。", "乙文。要挪的一句。"]
    );
}

/// 一段拆成了几段以后又恢复成一整段的，新写在它后面的，返回以后在拆出来的最后一截后面，不夹在一句话中间。
/// 中间隔着别的段、说不准该在哪里的，点名。
#[test]
fn what_was_written_behind_a_whole_stays_behind_all_of_it() {
    for kept in [Half::Front, Half::Rear] {
        for pieces in [2, 3] {
            let all = body(&["第一章", "他推开门，屋里没有人。灯还亮着。", "末段。"]);
            let book = Book::new(&all);
            let old = book.save("甲");
            let (new, change) = split(all[1].id, 5, kept);
            book.commit(vec![change]).unwrap();
            if pieces == 3 {
                let (rear, at) = match kept {
                    Half::Front => (new, 6),
                    Half::Rear => (all[1].id, 6),
                };
                book.commit(vec![split(rear, at, kept).1]).unwrap();
            }
            let restore = book.restore(old);
            book.commit(vec![insert(all[1].id, "后来新写的一段。")])
                .unwrap();
            assert_eq!(book.return_preview(restore).unwrap().conflicts, []);
            book.go_back(restore);
            let halves: &[&str] = match pieces {
                2 => &["他推开门，", "屋里没有人。灯还亮着。"],
                _ => &["他推开门，", "屋里没有人。", "灯还亮着。"],
            };
            let wanted = [&["第一章"], halves, &["后来新写的一段。", "末段。"]].concat();
            assert_eq!(book.everything().texts(), wanted);
        }
    }

    let all = body(&["第一章", "他推开门，屋里没有人。", "中段。", "末段。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    let (rear, change) = split(all[1].id, 5, Half::Front);
    book.commit(vec![change]).unwrap();
    book.commit(vec![EditChange::Move {
        paragraph: rear,
        after: Some(all[2].id),
    }])
    .unwrap();
    let restore = book.restore(old);
    book.commit(vec![insert(all[1].id, "后来新写的一段。")])
        .unwrap();
    let written = book.everything().paragraphs[2].id;
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert_eq!(conflicts, [ReturnConflict::Text { paragraph: written }]);
}

/// 恢复把一段又分成了两段，中间新写了一段；返回把两段并回去，新写的只能挪到整段的一头，要点名。
/// 写在两段后面的不用挪，不点名。
#[test]
fn what_was_written_between_two_halves_is_named_when_they_join() {
    for kept in [Half::Front, Half::Rear] {
        let all = body(&["第一章", "他推开门，", "屋里没有人。", "末段。"]);
        let book = Book::new(&all);
        let old = book.save("甲");
        book.commit(vec![EditChange::Merge {
            front: all[1].id,
            rear: all[2].id,
            kept,
        }])
        .unwrap();
        for between in [true, false] {
            let restore = book.restore(old);
            let after = all[if between { 1 } else { 2 }].id;
            book.commit(vec![insert(after, "后来新写的一段。")])
                .unwrap();
            let written = book.everything().paragraphs[if between { 2 } else { 3 }].id;
            let conflicts = book.return_preview(restore).unwrap().conflicts;
            let named = ReturnConflict::Text { paragraph: written };
            assert_eq!(conflicts, if between { vec![named] } else { vec![] });
            book.go_back(restore);
            let mut wanted = [
                "第一章",
                "他推开门，屋里没有人。",
                "后来新写的一段。",
                "末段。",
            ];
            if between && kept == Half::Rear {
                // 整段用的是后一截的号，和现在的先后一样，新写的在它前面。
                wanted.swap(1, 2);
            }
            assert_eq!(book.everything().texts(), wanted);
            book.commit(vec![EditChange::Remove { paragraph: written }])
                .unwrap();
        }
    }
}

/// 恢复拆出来的前一截并进了更前面一段，还改过字，新写的夹在它和后一截中间。返回把整段都放回后一截那里，
/// 新写的就到了那几个字的前面，也要点名。
#[test]
fn what_was_written_after_a_piece_that_went_elsewhere_is_named() {
    let all = body(&["第一章", "雨停了。", "他推开门，", "屋里没有人。", "末段。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    let merge =
        |front: ParagraphId, rear: ParagraphId, kept| EditChange::Merge { front, rear, kept };
    book.commit(vec![merge(all[2].id, all[3].id, Half::Rear)])
        .unwrap();
    let restore = book.restore(old);
    book.commit(vec![merge(all[1].id, all[2].id, Half::Front)])
        .unwrap();
    book.retype(all[1].id, "推开门，", "进来，");
    book.commit(vec![insert(all[1].id, "后来新写的一段。")])
        .unwrap();
    let written = book.everything().paragraphs[2].id;
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert!(
        conflicts.contains(&ReturnConflict::Text { paragraph: written }),
        "{conflicts:?}"
    );
}

/// 恢复把几个字从后一段开头挪回了前一段末尾，长的那句后来又改碎了。写在这两段中间的，返回以后落在
/// 那几个字前头，点名。
#[test]
fn what_was_written_where_the_line_was_moved_is_named() {
    for words in ["屋里", "屋里黑着灯，"] {
        let front = format!("他推开门，{words}");
        let all = body(&["第一章", &front, "没有人。", "末段。"]);
        let book = Book::new(&all);
        let old = book.save("甲");
        book.retype(all[1].id, words, "");
        book.retype(all[2].id, "没有人", &format!("{words}没有人"));
        let restore = book.restore(old);
        if words.contains("灯") {
            book.retype(all[1].id, "黑着灯", "没有灯");
        }
        for after in [1, 2] {
            book.commit(vec![insert(all[after].id, "后来新写的一段。")])
                .unwrap();
        }
        let written = book.everything().paragraphs[2].id;
        let last = book.everything().paragraphs[4].id;
        let conflicts = book.return_preview(restore).unwrap().conflicts;
        let named = |paragraph| conflicts.contains(&ReturnConflict::Text { paragraph });
        assert!(named(written) && !named(last), "{words}：{conflicts:?}");
    }
}

/// 恢复把整整一段去掉了，那一段开头的话留在前一段末尾。返回把它补回来：新写的隔在当中，点名。
#[test]
fn what_was_written_before_a_paragraph_that_comes_back_is_named() {
    for words in ["灯灭", "屋里没有人。"] {
        let front = format!("他推开门，{words}");
        let all = body(&["第一章", &front, "末段。"]);
        let book = Book::new(&all);
        let old = book.save("甲");
        book.retype(all[1].id, words, "");
        let rear = format!("{words}后来补写的话。");
        book.commit(vec![insert(all[1].id, &rear)]).unwrap();
        let restore = book.restore(old);
        for after in [1, 2] {
            book.commit(vec![insert(all[after].id, "后来新写的一段。")])
                .unwrap();
        }
        let now = book.everything().paragraphs;
        let conflicts = book.return_preview(restore).unwrap().conflicts;
        assert_eq!(
            conflicts,
            [ReturnConflict::Text {
                paragraph: now[2].id
            }],
            "{words}"
        );
    }
}

/// 编辑删掉一段，把其中两个字补写到前一段末尾（或者后一段开头），又恢复了。返回时那一段没有了，两个字回到
/// 前一段或者后一段：新写的隔在当中的点名，没有隔开的不点名。
#[test]
fn words_of_a_paragraph_that_goes_away_are_watched() {
    for into_front in [true, false] {
        for after in [1, 2] {
            let all = body(&["第一章", "他推开门，", "屋里", "没有人。", "末段。"]);
            let book = Book::new(&all);
            let old = book.save("甲");
            let paragraph = all[2].id;
            book.commit(vec![EditChange::Remove { paragraph }]).unwrap();
            if into_front {
                book.retype(all[1].id, "推开门，", "推开门，屋里");
            } else {
                book.retype(all[3].id, "没有人", "屋里没有人");
            }
            let restore = book.restore(old);
            book.commit(vec![insert(all[after].id, "后来新写的一段。")])
                .unwrap();
            let written = book.everything().paragraphs[after + 1].id;
            let conflicts = book.return_preview(restore).unwrap().conflicts;
            let named = conflicts.contains(&ReturnConflict::Text { paragraph: written });
            assert_eq!(named, into_front == (after == 1), "{into_front} {after}");
        }
    }
}

/// 恢复以后把“屋里”拆下来并进了后一段，中间新写了一段。跟着恢复退回去的，“屋里”回到新写的前头，点名；
/// 和恢复不相干的，一切照旧，不点名。
#[test]
fn what_was_written_in_front_of_words_that_go_back_is_named() {
    for unrelated in [false, true] {
        let all = body(&["第一章", "他推开门，屋里", "没有人。", "末段。"]);
        let book = Book::new(&all);
        let old = book.save("甲");
        let (paragraph, from, to) = if unrelated {
            (all[3].id, "末段", "结尾")
        } else {
            (all[1].id, "推开", "拉开")
        };
        book.retype(paragraph, from, to);
        let restore = book.restore(old);
        let (piece, change) = split(all[1].id, 5, Half::Front);
        book.commit(vec![change]).unwrap();
        book.commit(vec![EditChange::Merge {
            front: piece,
            rear: all[2].id,
            kept: Half::Rear,
        }])
        .unwrap();
        book.commit(vec![insert(all[1].id, "后来新写的一段。")])
            .unwrap();
        let written = book.everything().paragraphs[2].id;
        let named = ReturnConflict::Text { paragraph: written };
        let conflicts = book.return_preview(restore).unwrap().conflicts;
        assert_eq!(conflicts.contains(&named), !unrelated, "{conflicts:?}");
        assert_eq!(conflicts.is_empty(), unrelated);
        let before = book.everything();
        book.go_back(restore);
        if unrelated {
            let mut wanted = before.texts();
            wanted[4] = "结尾。";
            assert_eq!(book.everything().texts(), wanted);
        }
    }
}

/// 和恢复不相干的两段之间剪贴，照样留着。各改各的，字没有挪过，也不牵连。
#[test]
fn other_edits_are_not_dragged_along() {
    let all = body(&["第一章", "甲段。要挪的一句。", "乙段。", "丙段在这里。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[3].id, "丙段", "丙一段");
    let restore = book.restore(old);
    book.retype(all[1].id, "要挪的一句。", "");
    book.retype(all[2].id, "乙段。", "乙段。要挪的一句。");
    book.retype(all[3].id, "在这里", "在那里");
    let paragraph = all[3].id;
    let conflicts = book.return_preview(restore).unwrap().conflicts;
    assert_eq!(conflicts, [ReturnConflict::Text { paragraph }]);
    book.go_back(restore);
    assert_eq!(
        book.everything().texts(),
        ["第一章", "甲段。", "乙段。要挪的一句。", "丙一段在这里。"]
    );
}

/// 操作日志断过的，恢复以后拆并过什么已经说不清，不能再返回。合并备份会清空日志，也会把别的电脑的
/// 恢复账带进来，那上面的版本号在这里不作数。
#[test]
fn a_restore_is_not_returned_when_the_log_does_not_reach_it() {
    let all = body(&["第一章", "秋夜。", "春风。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    let restore = book.restore(old);
    book.retype(all[2].id, "春风", "晚风");
    assert_eq!(book.restores(), [restore]);
    // 别的电脑带来的一次：那边的版本号比这边的大。
    book.fixture.sql(&format!(
        "INSERT INTO restores (id, manuscript, kind, target, kept, text_version, marks_version,
                               last_decision, at)
         SELECT '{}', manuscript, kind, target, kept, text_version + 500, marks_version + 500,
                last_decision, at FROM restores",
        RestoreId::random()
    ));
    // 合并带进来的，版本号记的是 0。
    book.fixture.sql(&format!(
        "INSERT INTO restores (id, manuscript, kind, target, kept, text_version, marks_version,
                               last_decision, at)
         SELECT '{}', manuscript, kind, target, kept, 0, 0, last_decision, at FROM restores LIMIT 1",
        RestoreId::random()
    ));
    assert_eq!(book.restores(), [restore]);
    book.fixture.sql("DELETE FROM edits");
    book.retype(all[2].id, "晚风", "夜风");
    assert_eq!(book.restores(), []);
    let refused = book.return_preview(restore).unwrap_err();
    assert_eq!(refused, ErrorKind::NotFound(NotFound::Restore));
}
