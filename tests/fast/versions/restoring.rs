//! 恢复到旧版：文字一样不差，处置逐条对照，没核对过的不写。

use ai7_protocol::ops::versions::RestoreBasis;

use super::*;

/// 样稿规则 4、5：存版以后接受一条、拒绝一条、改过再接受一条、手改一处批注、又在新字上写批注，再恢复。
/// 从恢复返回，全部回到恢复以前，一样不差。
#[test]
fn every_mark_is_judged_against_the_restored_text() {
    let all = body(&[
        "第一章",
        "他在秋夜里走着。",
        "她说不去，也没有回头。",
        "桥上的灯亮了一盏。",
        "没有动过的话。",
    ]);
    let book = Book::new(&all);
    let accepted = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let own_words = book.mark(all[2].id, "不去", Some("不想去"));
    let rejected = book.mark(all[2].id, "也没有", Some("没有"));
    let handled = book.mark(all[3].id, "一盏", None);
    let asleep = book.mark(all[4].id, "动过", None);
    let old = book.save("存一版");

    book.decide(accepted, State::Accepted, None).unwrap();
    book.decide(own_words, State::Accepted, Some("说什么也不去"))
        .unwrap();
    book.decide(rejected, State::Rejected, None).unwrap();
    book.retype(all[3].id, "一盏", "两盏");
    book.decide(handled, State::Resolved, None).unwrap();
    book.decide(asleep, State::Resolved, None).unwrap();
    book.retype(all[1].id, "走着", "慢慢走着");
    let on_new_words = book.mark(all[1].id, "慢慢", None);
    let on_old_words = book.mark(all[1].id, "走着", None);

    let before = book.everything();
    let preview = book.preview(old);
    assert_eq!(
        (
            preview.paragraphs,
            preview.reopened,
            preview.edited,
            preview.unplaced
        ),
        (3, 1, 2, 1)
    );
    let restore = book.restore(old);
    assert_eq!(book.everything().paragraphs, all);
    let now = |mark| {
        let mark = book.get(mark);
        (mark.state, mark.placed, mark.position.start)
    };
    assert_eq!(now(accepted), (State::Open, true, 2));
    assert_eq!(now(own_words), (State::Open, true, 2));
    assert_eq!(now(rejected), (State::Rejected, true, 5));
    assert_eq!(now(handled), (State::Open, true, 6));
    assert_eq!(now(asleep), (State::Resolved, true, 2));
    assert!(!book.get(on_new_words).placed);
    assert_eq!(now(on_old_words), (State::Open, true, 5));
    let effect = |mark| book.effect(restore, mark);
    assert_eq!(effect(accepted).as_deref(), Some("reopened"));
    assert_eq!(effect(own_words).as_deref(), Some("edited"));
    assert_eq!(effect(handled).as_deref(), Some("edited"));
    assert_eq!(effect(on_new_words).as_deref(), Some("unplaced"));
    assert_eq!(effect(on_old_words).as_deref(), Some("moved"));
    assert_eq!(effect(asleep), None);

    // 现在的样子先留了一版。
    let kept = &book.versions(None)[0];
    assert_eq!(kept.kind, VersionKind::BeforeRestore);
    assert_eq!(book.kept(restore), kept.id);
    assert_eq!(book.content(kept.id), before.paragraphs);

    let preview = book.return_preview(restore).unwrap();
    assert_eq!(preview.conflicts, []);
    assert_eq!(preview.paragraphs, 3);
    let returned = book.go_back(restore);
    assert_eq!(book.everything(), before);
    assert!(book.effects(returned).iter().all(|one| one.1 == "back"));
    assert_eq!(book.restores(), []);
}

/// 存版以前就接受过的，恢复以后字还在，不能说它退回了；同一段里另有一样的改法、是后来接受的，也分得清。
#[test]
fn a_suggestion_accepted_before_the_version_stays_accepted() {
    let all = body(&["第一章", "他慢慢的走，轻轻的笑。"]);
    let book = Book::new(&all);
    let first = book.mark(all[1].id, "的走", Some("地走"));
    let second = book.mark(all[1].id, "的笑", Some("地笑"));
    book.decide(first, State::Accepted, None).unwrap();
    let old = book.save("接受了一条");
    book.decide(second, State::Accepted, None).unwrap();
    assert_eq!(book.preview(old).reopened, 1);
    book.restore(old);
    assert_eq!(book.get(first).state, State::Accepted);
    assert_eq!(book.get(second).state, State::Open);
    assert_eq!(
        book.everything().text(all[1].id),
        Some("他慢慢地走，轻轻的笑。")
    );
}

/// 存版以前接受过、又被编辑自己删掉的，恢复到那一版时本来就没有那几个字，不是恢复退回的。
#[test]
fn words_the_editor_removed_before_the_version_are_not_taken_back() {
    let all = body(&["第一章", "秋夜，春天还远。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋", Some("春"));
    book.clock.set(Some(100));
    book.decide(mark, State::Accepted, None).unwrap();
    book.retype(all[1].id, "春夜", "夜");
    let old = book.save("甲");
    book.retype(all[1].id, "夜", "春夜");
    assert_eq!(book.preview(old).reopened, 0);
    book.restore(old);
    assert_eq!(book.get(mark).state, State::Accepted);
}

/// 撤销过、换一种改法又接受了的，那一版里是头一种改法：也是接受过的样子。
#[test]
fn another_wording_of_the_same_acceptance_is_still_accepted() {
    let all = body(&["第一章", "秋夜，还早。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", Some("冬夜"));
    book.decide(mark, State::Accepted, None).unwrap();
    let old = book.save("甲");
    book.undo_last().unwrap();
    book.decide(mark, State::Accepted, Some("春晨")).unwrap();
    assert_eq!(book.everything().text(all[1].id), Some("春晨，还早。"));
    let restore = book.restore(old);
    assert_eq!(book.everything().text(all[1].id), Some("冬夜，还早。"));
    assert_eq!(book.get(mark).state, State::Accepted);
    book.go_back(restore);
    assert_eq!(book.get(mark).state, State::Accepted);
}

/// 接受过的字跟着拆开、挪动的段换了地方，恢复以后还在，不算退回。
#[test]
fn accepted_words_that_only_moved_are_still_accepted() {
    let all = body(&["第一章", "前面还有好长一句话，秋夜。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", Some("冬夜"));
    book.clock.set(Some(4_000_000_000));
    book.decide(mark, State::Accepted, None).unwrap();
    let old = book.save("甲");
    let new = ParagraphId::random();
    book.commit(vec![EditChange::Split {
        paragraph: all[1].id,
        at: 10,
        new,
        kept: Half::Front,
        before_anchors: false,
    }])
    .unwrap();
    book.commit(vec![EditChange::Move {
        paragraph: new,
        after: Some(all[0].id),
    }])
    .unwrap();
    assert_eq!(
        book.everything().texts(),
        ["第一章", "冬夜。", "前面还有好长一句话，"]
    );
    book.restore(old);
    assert_eq!(book.get(mark).state, State::Accepted);
}

/// 恢复以前就标着位置待确认的，返回以后仍是那样：那处字编辑改走又改回来，还没有确认过。
#[test]
fn a_mark_waiting_for_its_place_waits_again_after_the_return() {
    let all = body(&["第一章", "秋夜，还早。"]);
    let book = Book::new(&all);
    book.retype(all[1].id, "秋夜，还早。", "改写过。");
    let old = book.save("甲");
    book.retype(all[1].id, "改写过。", "秋夜，还早。");
    book.mark(all[1].id, "秋夜", None);
    book.retype(all[1].id, "秋夜", "冬夜");
    book.retype(all[1].id, "冬夜", "秋夜");
    let before = book.everything();
    let restore = book.restore(old);
    book.go_back(restore);
    assert_eq!(book.everything(), before);
}

/// 建议里有加字的、删字的、整段换掉的，退回以后都回到原处，还能再接受。
#[test]
fn insertions_and_deletions_come_back_to_their_place() {
    for (quote, replacement) in [
        ("秋夜", "秋夜里"),
        ("秋夜里", "秋夜"),
        ("里", ""),
        ("他在", ""),
    ] {
        let all = body(&["第一章", "他在秋夜里走着。"]);
        let book = Book::new(&all);
        let mark = book.mark(all[1].id, quote, Some(replacement));
        let old = book.save("甲");
        let fresh = book.get(mark);
        book.decide(mark, State::Accepted, None).unwrap();
        let accepted = book.everything();
        let restore = book.restore(old);
        assert_eq!(book.get(mark), fresh, "{quote} → {replacement}");
        book.go_back(restore);
        assert_eq!(book.everything(), accepted, "{quote} → {replacement}");
        // 再恢复一次，重新接受，和头一回一样。
        book.restore(old);
        book.decide(mark, State::Accepted, None).unwrap();
        assert_eq!(book.everything().paragraphs, accepted.paragraphs);
    }
}

/// 预览以后，正文、标记、处置、版本任何一样变了，都要重新确认，什么也不写。
#[test]
fn nothing_is_restored_from_an_outdated_preview() {
    let all = body(&["第一章", "秋夜。", "春风。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[2].id, "春风", None);
    let old = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    let refused = |basis: RestoreBasis| {
        let before = (book.everything(), book.versions(None));
        let error = book.restore_from(old, basis).unwrap_err();
        assert_eq!((book.everything(), book.versions(None)), before);
        let ErrorKind::EditStale(stale) = error else {
            panic!("{error:?}")
        };
        stale
    };
    let basis = book.preview(old).basis;
    book.retype(all[2].id, "春风", "春风，");
    assert!(matches!(refused(basis), EditStale::TextChanged { .. }));
    let basis = book.preview(old).basis;
    book.decide(mark, State::Resolved, None).unwrap();
    assert!(matches!(refused(basis), EditStale::MarksChanged { .. }));
    let basis = book.preview(old).basis;
    book.save("乙");
    assert!(matches!(refused(basis), EditStale::VersionsChanged { .. }));
    // 分区版本碰巧一样，处置多了一条，或者换了一稿，也不行。
    let basis = book.preview(old).basis;
    let last_decision = basis.last_decision + 1;
    refused(RestoreBasis {
        last_decision,
        ..basis.clone()
    });
    let round = Some(RoundId::random());
    refused(RestoreBasis { round, ..basis });

    let elsewhere = book.try_preview(VersionId::random());
    assert_eq!(
        elsewhere.unwrap_err(),
        ErrorKind::NotFound(NotFound::Version)
    );
    // 点两下：第二下拿的是旧的依据。
    let basis = book.preview(old).basis;
    book.restore_from(old, basis.clone()).unwrap();
    assert!(matches!(refused(basis), EditStale::TextChanged { .. }));
    // 已经和那一版一样，没有可恢复的。
    let basis = book.preview(old).basis;
    assert_eq!(book.preview(old).paragraphs, 0);
    let again = book.restore_from(old, basis);
    assert_eq!(
        again.unwrap_err(),
        ErrorKind::EditInvalid(EditInvalid::NoChanges)
    );
}

/// 自动留的，内容和已有的一版一样就不另存，账上指着那一版。
#[test]
fn an_unchanged_state_is_not_kept_twice() {
    let all = body(&["第一章", "秋夜。"]);
    let book = Book::new(&all);
    let one = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    let two = book.save("乙");
    let restore = book.restore(one);
    assert_eq!(book.kept(restore), two);
    assert_eq!(book.versions(None).len(), 2);
    let returned = book.go_back(restore);
    assert_eq!(book.kept(returned), one);
    assert_eq!(book.versions(None).len(), 2);
    // 只差章名也算不一样。
    book.commit(vec![EditChange::Chapter {
        paragraph: all[0].id,
        chapter: Some(Chapter {
            title: Some("另起的名".into()),
            ..all[0].chapter.clone().unwrap()
        }),
    }])
    .unwrap();
    book.restore(one);
    assert_eq!(book.versions(None).len(), 3);
}

/// 拆段、并段、删段、挪段、改章以后恢复：段号、先后、章、注号都回去，跟着字走的标记也回到原来那几个字上。
#[test]
fn structure_and_notes_come_back_with_their_marks() {
    let mut all = body(&["第一章", "前半句，后半句。", "第三段。", "带注的一段。"]);
    all.extend(body(&["第二章", "末一段。"]));
    let foot = note("注文");
    noted(&mut all[3], 2, foot.id);
    all.push(foot.clone());
    let book = Book::new(&all);
    let old = book.save("甲");
    let rear = ParagraphId::random();
    book.commit(vec![EditChange::Split {
        paragraph: all[1].id,
        at: 4,
        new: rear,
        kept: Half::Front,
        before_anchors: false,
    }])
    .unwrap();
    // 拆开以后才写在后半句上的。
    let on_rear = book.mark(rear, "后半句", None);
    let on_note = book.mark(foot.id, "注文", None);
    book.commit(vec![
        EditChange::Merge {
            front: rear,
            rear: all[2].id,
            kept: Half::Rear,
        },
        EditChange::Remove {
            paragraph: all[3].id,
        },
        EditChange::Remove { paragraph: foot.id },
        EditChange::Move {
            paragraph: all[5].id,
            after: None,
        },
        EditChange::Chapter {
            paragraph: all[4].id,
            chapter: None,
        },
    ])
    .unwrap();
    let before = book.everything();
    assert!(!book.get(on_note).placed);
    let restore = book.restore(old);
    assert_eq!(book.everything().paragraphs, all);
    let mark = book.get(on_rear);
    assert_eq!(
        (mark.position.paragraph, mark.position.start),
        (all[1].id, 4)
    );
    assert!(mark.placed);
    assert!(
        book.get(on_note).placed,
        "注文回来了，写在它上面的批注也回来"
    );
    book.go_back(restore);
    assert_eq!(book.everything(), before);
}

/// 一条建议被另一条顶掉过，恢复以后原文回来了，就不再说它冲突。
#[test]
fn a_clash_is_over_once_the_words_are_back() {
    let all = body(&["第一章", "他在秋夜里走着。"]);
    let book = Book::new(&all);
    let wide = book.mark(all[1].id, "在秋夜里", Some("在夜里"));
    let narrow = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let old = book.save("甲");
    book.decide(narrow, State::Accepted, None).unwrap();
    assert_eq!(book.get(wide).conflict, Some(narrow));
    let before = book.everything();
    let restore = book.restore(old);
    let mark = book.get(wide);
    assert_eq!((mark.conflict, mark.placed), (None, true));
    book.go_back(restore);
    assert_eq!(book.everything(), before);
}

/// 恢复以前的步骤不能再撤；恢复以后打的字照样能撤。
#[test]
fn steps_from_before_the_restore_cannot_be_undone() {
    let all = body(&["第一章", "秋夜。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[1].id, "秋夜", "冬夜");
    let restore = book.restore(old);
    assert_eq!(book.history().undo, None);
    book.retype(all[1].id, "秋夜", "夏夜");
    book.undo_last().unwrap();
    assert_eq!(book.everything().paragraphs, all);
    assert_eq!(book.history().undo, None);
    book.go_back(restore);
    assert_eq!((book.history().undo, book.history().redo), (None, None));
}
