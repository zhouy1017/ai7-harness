//! 接受时写进稿件的字，恢复、改判、返回以后退掉的正是那几个，不是旁边、别处一样的字。
//!
//! 用的都是书里到处都有的字：一个逗号、一个“的”、常用的两个字。每句都是作者会写的话，对不对一眼看得出来。

use super::*;

/// 一本书，头一段是章名。交回各段，不算章名。
fn book(texts: &[&str]) -> (Book, Vec<ParagraphId>) {
    let all = body(&[&["第一章"], texts].concat());
    let ids = all[1..].iter().map(|one| one.id).collect();
    (Book::new(&all), ids)
}

/// 各段的字，不算章名。
fn texts(book: &Book) -> Vec<String> {
    let all = book.everything();
    all.texts()[1..].iter().map(|one| one.to_string()).collect()
}

fn accept(book: &Book, paragraph: ParagraphId, quote: &str, words: &str) -> MarkId {
    let mark = book.mark(paragraph, quote, Some(words));
    book.decide(mark, State::Accepted, None).unwrap();
    mark
}

fn reject(book: &Book, marks: &[MarkId]) {
    for mark in marks {
        book.decide(*mark, State::Rejected, None).unwrap();
    }
}

/// 在 `before` 前面打字。
fn type_before(book: &Book, paragraph: ParagraphId, before: &str, text: &str) {
    let now = book.everything();
    let there = now.text(paragraph).unwrap();
    let at = ai7_text::utf16_len(&there[..there.find(before).unwrap()]);
    put(book, vec![typed(paragraph, at, 0, text)]);
}

fn typed(paragraph: ParagraphId, start: u32, removes: u32, text: &str) -> EditChange {
    EditChange::Text(TextChange {
        paragraph,
        start,
        end: start + removes,
        text: text.into(),
        before_anchors: false,
    })
}

fn put(book: &Book, changes: Vec<EditChange>) {
    book.commit(changes).unwrap();
}

/// 把这几个字剪到另一段的末尾。先剪、隔一次提交再贴。
fn cut(book: &Book, words: &str, to: ParagraphId) {
    let now = book.everything();
    let from = now.paragraphs.iter().find(|one| one.text.contains(words));
    let from = from.unwrap();
    let start = ai7_text::utf16_len(&from.text[..from.text.find(words).unwrap()]);
    let length = ai7_text::utf16_len(words);
    put(book, vec![typed(from.id, start, length, "")]);
    let end = ai7_text::utf16_len(book.everything().text(to).unwrap());
    put(book, vec![typed(to, end, 0, words)]);
}

fn state(book: &Book, mark: MarkId) -> State {
    book.get(mark).state
}

/// 早先的程序接受过的，标记上没有记着是哪几个字。
pub(super) fn unsay(book: &Book) {
    let sql = "UPDATE marks SET source = json_remove(source, '$.words')";
    book.fixture.sql(sql);
}

/// 早先的程序接受的一条，换过一次改法。返回时补记的，是返回到的那时稿面上的字，不是恢复到的那一版的。
#[test]
fn words_an_older_program_wrote_are_recorded_as_they_were_before_the_restore() {
    let (book, ids) = book(&["他走了。"]);
    let start = book.save("开头");
    let mark = accept(&book, ids[0], "走了", "离开");
    let first = book.save("头一种");
    book.restore(start);
    book.decide(mark, State::Accepted, Some("走远了")).unwrap();
    unsay(&book);
    let restore = book.restore(first);
    book.go_back(restore);
    assert_eq!(texts(&book), ["他走远了。"]);
    let line = book.everything().marks[0].clone();
    assert!(line.contains(r#"\"words\":\"走远了\""#), "{line}");

    let restore = book.restore(start);
    reject(&book, &[mark]);
    book.go_back(restore);
    assert_eq!(texts(&book), ["他走了。"]);
    assert_eq!(state(&book, mark), State::Rejected);
}

/// 原来的字没有了，编辑另选了一处再接受。恢复到另选以前、拒绝、返回，放回去的是另选的那一处的原文。
#[test]
fn what_goes_back_is_what_the_acceptance_replaced() {
    for (texts_then, away, chosen, words, accepted, rejected) in [
        (
            ["他着急了，慢慢地走过来。", "天黑了。"],
            (1, "天黑", "累"),
            "慢慢",
            "缓缓",
            ["他着急了，缓缓地走过来。", "累了。"],
            ["他着急了，慢慢地走过来。", "累了。"],
        ),
        (
            ["他着急了，慢慢地走过来。", "天黑了。"],
            (1, "天黑", "累"),
            "地",
            "的",
            ["他着急了，慢慢的走过来。", "累了。"],
            ["他着急了，慢慢地走过来。", "累了。"],
        ),
        // 另选的在同一段里。
        (
            ["他着急了，慢慢地走过来。", "天黑了。"],
            (0, "着急", "累"),
            "慢慢",
            "缓缓",
            ["他累了，缓缓地走过来。", "天黑了。"],
            ["他累了，慢慢地走过来。", "天黑了。"],
        ),
    ] {
        let (book, ids) = book(&texts_then);
        let (nth, quote, instead) = away;
        let mark = book.mark(ids[nth], quote, Some(words));
        book.retype(ids[nth], quote, instead);
        assert!(!book.get(mark).placed);
        let lost = book.save("没了位置");
        choose(&book, mark, ids[0], chosen);
        book.decide(mark, State::Accepted, None).unwrap();
        assert_eq!(texts(&book), accepted);
        let restore = book.restore(lost);
        reject(&book, &[mark]);
        book.go_back(restore);
        assert_eq!(texts(&book), rejected);
        let mark = book.get(mark);
        assert_eq!((mark.state, mark.placed), (State::Rejected, true));
        assert_eq!(mark.quote, chosen);
    }
}

/// 编辑给一条另选一处。
fn choose(book: &Book, mark: MarkId, paragraph: ParagraphId, quote: &str) {
    let now = book.everything();
    let text = now.text(paragraph).unwrap();
    let start = ai7_text::utf16_len(&text[..text.find(quote).unwrap()]);
    let position = at(paragraph, start, start + ai7_text::utf16_len(quote));
    place(book, mark, position);
}

/// 和标记栏一样记进日志。
pub(super) fn place(book: &Book, mark: MarkId, position: Position) {
    let manuscript = book.manuscript;
    book.write(move |write| {
        let old = ai7_marks::get(write, mark)?;
        let before = ai7_marks::snapshot(write, mark)?;
        let edited = Edited::marks_only(write, manuscript, IntentId::random(), EditKind::Mark)?;
        let change = ai7_marks::ChangeMarks {
            manuscript,
            base: version(write, None, Area::Marks)?,
            changes: vec![MarkChange::Place {
                mark,
                position,
                text: version(write, None, Area::Text)?,
            }],
        };
        ai7_marks::change(write, &change)?;
        let step = edit::MarkStep {
            mark,
            paragraph: old.position.paragraph,
            before,
            after: ai7_marks::snapshot(write, mark)?,
        };
        edit::log(write, &edited, &[step])
    })
    .unwrap();
}

/// 改上去的字旁边，编辑又打了一样的字。退掉的是改上去的那个，编辑打的一个不少。
#[test]
fn the_same_words_beside_them_are_the_authors() {
    for (text, quote, words, before, typed, rejected) in [
        (
            "天黑了而且他还没回来。",
            "而且",
            "，",
            "，",
            "，风也大",
            "天黑了，风也大而且他还没回来。",
        ),
        (
            "他慢慢地走过来。",
            "地",
            "的",
            "的",
            "的、轻轻",
            "他慢慢的、轻轻地走过来。",
        ),
        // 打在后面的。
        (
            "天黑了而且他还没回来。",
            "而且",
            "，",
            "他",
            "风也大，",
            "天黑了而且风也大，他还没回来。",
        ),
    ] {
        let (book, ids) = book(&[text]);
        let start = book.save("开头");
        let mark = accept(&book, ids[0], quote, words);
        type_before(&book, ids[0], before, typed);
        let restore = book.restore(start);
        reject(&book, &[mark]);
        book.go_back(restore);
        assert_eq!(texts(&book), [rejected]);
        assert_eq!(state(&book, mark), State::Rejected);
    }
}

/// 双机种子 829：作者删了靠近段尾的逗号，接受建议又在段首加了一个。合并清空操作日志以后，返回时
/// 仍要把段首改成后来接受的字，不能拿整段逗号的个数判断。中间作者的逗号一直留着。
#[test]
fn a_comma_removed_elsewhere_does_not_cancel_the_insertion() {
    let (book, ids) = book(&["风停了，天亮了，雨也停了。", "门开了。"]);
    let mark = book.mark_at(at(ids[0], 0, 0), Some("，".into()));
    let start = book.save("尚未接受");
    let other = book.copy();
    other.retype(ids[1], "门开了", "门关了");
    book.retype(ids[0], "，雨", "雨");
    book.decide(mark, State::Accepted, None).unwrap();
    let book = book.merged(&other, MergeSide::Ours);
    let restore = book.restore(start);
    assert_eq!(state(&book, mark), State::Open);
    book.decide(mark, State::Accepted, Some("春a，")).unwrap();
    book.go_back(restore);
    assert_eq!(texts(&book)[0], "春a，风停了，天亮了雨也停了。");
    assert_eq!(state(&book, mark), State::Accepted);
    let written: String = book
        .fixture
        .book
        .read()
        .unwrap()
        .query_row(
            "SELECT source ->> '$.words' FROM marks WHERE id = ?1",
            [mark.to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(written, "春a，");
    let saved = book.save("返回以后");
    let marks = book.records(saved);
    let one = marks
        .iter()
        .flatten()
        .flatten()
        .find(|one| one["mark"] == mark.to_string())
        .unwrap();
    assert_eq!(one["applied"], "春a，");
    assert_eq!(one["wrote"]["at"]["start"], 0);

    let restore = book.restore(start);
    reject(&book, &[mark]);
    book.go_back(restore);
    assert_eq!(texts(&book)[0], "风停了，天亮了雨也停了。");
    assert_eq!(state(&book, mark), State::Rejected);
}

/// 挨着的两条建议，改上去的字一样，只拒绝后一条。
#[test]
fn the_same_words_beside_them_may_be_another_suggestions() {
    let (book, ids) = book(&["天黑了而且他还没回来。"]);
    let start = book.save("开头");
    let added = book.mark_at(at(ids[0], 3, 3), Some("，风也大".into()));
    book.decide(added, State::Accepted, None).unwrap();
    let mark = accept(&book, ids[0], "而且", "，");
    assert_eq!(texts(&book), ["天黑了，风也大，他还没回来。"]);
    let restore = book.restore(start);
    reject(&book, &[mark]);
    book.go_back(restore);
    assert_eq!(texts(&book), ["天黑了，风也大而且他还没回来。"]);
    assert_eq!(state(&book, mark), State::Rejected);
    assert_eq!(state(&book, added), State::Accepted);
}

/// 整句剪到了另一段：改上去的只有一个字，或者书里别处也有，都跟着那一句认得出。
#[test]
fn words_are_known_wherever_their_sentence_went() {
    for (quote, words, there) in [
        ("慢慢", "缓缓", "屋里没有人。他慢慢地走过来。"),
        ("地", "的", "屋里没有人。他慢慢地走过来。"),
        ("走", "跑", "屋里没有人。他慢慢地走过来。"),
        ("", "，", "屋里没有人。他慢慢地走过来。"),
    ] {
        let (book, ids) = book(&["他慢慢地走过来。天黑了。", "门缓缓关上了。", "屋里没有人。"]);
        let start = book.save("开头");
        let mark = match quote {
            "" => {
                let mark = book.mark_at(at(ids[0], 4, 4), Some(words.into()));
                book.decide(mark, State::Accepted, None).unwrap();
                mark
            }
            quote => accept(&book, ids[0], quote, words),
        };
        let now = texts(&book)[0].clone();
        let sentence = &now[..now.find('。').unwrap() + '。'.len_utf8()];
        cut(&book, sentence, ids[2]);
        let restore = book.restore(start);
        reject(&book, &[mark]);
        book.go_back(restore);
        assert_eq!(texts(&book), ["天黑了。", "门缓缓关上了。", there]);
        assert_eq!(state(&book, mark), State::Rejected);
    }
}

/// 整片重写后分不清是哪几个字，又把这一片剪到了另一段。返回前也要点名贴入的那一段。
#[test]
fn uncertain_words_follow_a_cut_to_another_paragraph() {
    let (book, ids) = book(&["他慢慢地走过来。", "天黑了。"]);
    let start = book.save("开头");
    let mark = accept(&book, ids[0], "慢慢", "缓缓");
    book.retype(ids[0], "他缓缓地", "她缓缓向前");
    for paste_first in [false, true] {
        let book = book.copy();
        if paste_first {
            put(
                &book,
                vec![typed(ids[1], 4, 0, "她缓缓向前"), typed(ids[0], 0, 5, "")],
            );
        } else {
            cut(&book, "她缓缓向前", ids[1]);
        }
        let restore = book.restore(start);
        reject(&book, &[mark]);
        let named = book.return_preview(restore).unwrap().conflicts;
        book.go_back(restore);
        assert_eq!(texts(&book), ["走过来。", "天黑了。她缓缓向前"]);
        assert_eq!(state(&book, mark), State::Accepted);
        assert!(
            named.contains(&ReturnConflict::Text { paragraph: ids[1] }),
            "{named:?}"
        );
    }
}

/// 剪以前刚打过同样的字。剪贴一起提交的认得准，分成三次的分不清前后哪一处是作者打的。
#[test]
fn identical_insertions_before_and_after_a_cut() {
    for together in [false, true] {
        let (book, ids) = book(&["他慢慢走来。", "门关上了。", "风停了。"]);
        let start = book.save("开头");
        let mark = accept(&book, ids[0], "慢慢", "缓缓");
        type_before(&book, ids[1], "关", "缓缓");
        if together {
            put(
                &book,
                vec![typed(ids[0], 1, 2, ""), typed(ids[2], 1, 0, "缓缓")],
            );
        } else {
            put(&book, vec![typed(ids[0], 1, 2, "")]);
            put(&book, vec![typed(ids[2], 1, 0, "缓缓")]);
        }
        let restore = book.restore(start);
        reject(&book, &[mark]);
        let named = book.return_preview(restore).unwrap().conflicts;
        book.go_back(restore);
        if together {
            assert_eq!(texts(&book), ["他走来。", "门缓缓关上了。", "风慢慢停了。"]);
            assert_eq!(state(&book, mark), State::Rejected);
        } else {
            assert_eq!(texts(&book), ["他走来。", "门缓缓关上了。", "风缓缓停了。"]);
            assert_eq!(state(&book, mark), State::Accepted);
            for paragraph in &ids[1..] {
                assert!(
                    named.contains(&ReturnConflict::Text {
                        paragraph: *paragraph
                    }),
                    "{named:?}"
                );
            }
        }
    }
}

/// 字还在原处，别处改过。恢复套着恢复，在里面那一次以后拒绝，两次都返回。
#[test]
fn a_rejection_inside_two_restores_holds_after_both_returns() {
    for (quote, words) in [("慢慢", "缓缓"), ("地", "的")] {
        for merged in [false, true] {
            let (book, ids) = book(&["他慢慢地走过来。", "门缓缓关上了。"]);
            let start = book.save("开头");
            let mark = accept(&book, ids[0], quote, words);
            if merged {
                let front = book.everything().paragraphs[0].id;
                let (rear, kept) = (ids[0], Half::Front);
                put(&book, vec![EditChange::Merge { front, rear, kept }]);
            }
            let accepted = book.save("接受以后");
            let home = book.everything().paragraphs;
            let home = home.iter().find(|one| one.text.contains("走过来"));
            book.retype(home.unwrap().id, "过来", "了过来");
            let outer = book.restore(accepted);
            let inner = book.restore(start);
            reject(&book, &[mark]);
            book.go_back(inner);
            book.go_back(outer);
            let page = book.everything().texts().concat();
            assert_eq!(page, "第一章他慢慢地走了过来。门缓缓关上了。", "{merged}");
            assert_eq!(state(&book, mark), State::Rejected);
        }
    }
}

/// 标记自己那一段并进了前一段，恢复只动了前一段的别处。之后在里层恢复里拒绝，外层返回时一样算数。
#[test]
fn a_mark_whose_paragraph_was_merged_away_is_still_followed() {
    let (book, ids) = book(&["他推开门。", "屋里黑漆漆的，没有人。", "天黑了。"]);
    let start = book.save("开头");
    let mark = accept(&book, ids[1], "黑漆漆", "一片漆黑");
    let (front, rear, kept) = (ids[0], ids[1], Half::Front);
    put(&book, vec![EditChange::Merge { front, rear, kept }]);
    let accepted = book.save("接受以后");
    for (old, new, page) in [
        ("推", "轻轻推", "他轻轻推开门。屋里黑漆漆的，没有人。"),
        ("人。", "人了。", "他推开门。屋里黑漆漆的，没有人了。"),
    ] {
        let book = book.copy();
        book.retype(ids[0], old, new);
        let outer = book.restore(accepted);
        let inner = book.restore(start);
        reject(&book, &[mark]);
        book.go_back(inner);
        assert_eq!(
            texts(&book),
            ["他推开门。屋里黑漆漆的，没有人。", "天黑了。"]
        );
        book.go_back(outer);
        assert_eq!(texts(&book), [page, "天黑了。"]);
        assert_eq!(state(&book, mark), State::Rejected);
    }
}

/// 后一条建议改到了前一条加上去的字。两条都拒绝的，倒着一条一条退；只拒绝前一条的退不了，字和“已接受”都留着，
/// 返回以前点名。
#[test]
fn a_suggestion_over_another_is_taken_back_first() {
    let text = "他走过来，天黑了。";
    for (at_, added, quote, words, both, kept) in [
        (
            1,
            "很慢很慢地",
            "地走",
            "地跑",
            "他很慢很慢地跑过来，天黑了。",
            "他很慢很慢地走过来，天黑了。",
        ),
        (
            8,
            "，天也冷",
            "天也冷",
            "风很大",
            "他走过来，天黑了，风很大。",
            "他走过来，天黑了，天也冷。",
        ),
    ] {
        let (book, ids) = book(&[text]);
        let start = book.save("开头");
        let first = book.mark_at(at(ids[0], at_, at_), Some(added.into()));
        book.decide(first, State::Accepted, None).unwrap();
        let second = accept(&book, ids[0], quote, words);
        assert_eq!(texts(&book), [both]);
        let outcomes = [
            (vec![first, second], text, State::Rejected, State::Rejected),
            (vec![second], kept, State::Accepted, State::Rejected),
            (vec![first], both, State::Accepted, State::Accepted),
        ];
        for (rejected, page, one, other) in outcomes {
            let book = book.copy();
            let restore = book.restore(start);
            reject(&book, &rejected);
            let named = book.return_preview(restore).unwrap().conflicts;
            book.go_back(restore);
            assert_eq!(texts(&book), [page]);
            assert_eq!([first, second].map(|one| state(&book, one)), [one, other]);
            let here = ReturnConflict::Text { paragraph: ids[0] };
            assert_eq!(named.contains(&here), rejected == [first], "{named:?}");
        }
    }
}

/// 恢复没有动过那一段，之后套着的恢复里拒绝了，那一段又并进了别的段。返回时跟着一起退回去，拒绝一样算数。
#[test]
fn a_rejection_holds_in_a_paragraph_the_restore_never_touched() {
    let (book, ids) = book(&["他慢慢地走过来。", "天黑了。"]);
    let start = book.save("开头");
    let mark = accept(&book, ids[0], "慢慢", "缓缓");
    let accepted = book.save("接受以后");
    book.retype(ids[1], "黑", "已经黑");
    let outer = book.restore(accepted);
    let inner = book.restore(start);
    reject(&book, &[mark]);
    book.go_back(inner);
    let (front, rear, kept) = (ids[0], ids[1], Half::Front);
    put(&book, vec![EditChange::Merge { front, rear, kept }]);
    book.go_back(outer);
    assert_eq!(texts(&book), ["他慢慢地走过来。", "天已经黑了。"]);
    assert_eq!(state(&book, mark), State::Rejected);
}

/// 挨着的两处都删掉了，都拒绝的，放回去还是原来的先后。原来在两段里、后来并成一段的也一样。
#[test]
fn deletions_side_by_side_go_back_in_order() {
    for (start, merged) in [
        (&["他慢慢地走过来。"][..], None),
        (&["他慢慢", "地走过来。"][..], Some(Half::Front)),
        (&["他慢慢", "地走过来。"][..], Some(Half::Rear)),
    ] {
        for first in [0, 1] {
            let (book, ids) = book(start);
            let version = book.save("开头");
            let (front, rear) = (ids[0], *ids.last().unwrap());
            let marks = [(front, "慢慢"), (rear, "地")];
            let marks = marks.map(|(one, quote)| book.mark(one, quote, Some("")));
            for nth in [first, 1 - first] {
                book.decide(marks[nth], State::Accepted, None).unwrap();
            }
            if let Some(kept) = merged {
                put(&book, vec![EditChange::Merge { front, rear, kept }]);
            }
            let deleted = book.save("删掉以后");
            assert_eq!(texts(&book), ["他走过来。"]);
            book.retype(book.everything().paragraphs[1].id, "过来", "了过来");
            let outer = book.restore(deleted);
            let inner = book.restore(version);
            reject(&book, &marks);
            book.go_back(inner);
            book.go_back(outer);
            assert_eq!(texts(&book), ["他慢慢地走了过来。"]);
            assert_eq!(marks.map(|one| state(&book, one)), [State::Rejected; 2]);
        }
    }
}

/// 认不准是哪几个字的不猜：稿面照恢复以前的，那一条仍算接受着，返回以前点名。
#[test]
fn words_that_cannot_be_told_apart_stay_and_are_named() {
    let kept = |book: &Book, start, mark, page: &[&str], there| {
        let restore = book.restore(start);
        reject(book, &[mark]);
        let named = book.return_preview(restore).unwrap().conflicts;
        book.go_back(restore);
        assert_eq!(texts(book), page);
        assert_eq!(state(book, mark), State::Accepted);
        let there = ReturnConflict::Text { paragraph: there };
        assert!(named.contains(&there), "{named:?}");
    };

    // 只有一个字，自己剪到了别处。
    let (one, ids) = book(&["他慢慢地走过来。", "门关上了。"]);
    let start = one.save("开头");
    let mark = accept(&one, ids[0], "地", "的");
    cut(&one, "的", ids[1]);
    kept(
        &one,
        start,
        mark,
        &["他慢慢走过来。", "门关上了。的"],
        ids[1],
    );

    // 贴回的字里有两处都和剪下来的整句一样。后面还有一处只像半句，不能因此认准第一处。
    for pasted in [
        "他缓缓走来。他缓缓走来。",
        "他缓缓走来。他缓缓走来。她缓缓走开。",
    ] {
        let (one, ids) = book(&["他慢慢走来。天黑了。", "门关上了。"]);
        let start = one.save("开头");
        let mark = accept(&one, ids[0], "慢慢", "缓缓");
        put(
            &one,
            vec![typed(ids[0], 0, 6, ""), typed(ids[1], 5, 0, pasted)],
        );
        kept(
            &one,
            start,
            mark,
            &["天黑了。", &format!("门关上了。{pasted}")],
            ids[1],
        );
    }

    // 碰巧在别处打了一样的，又把它删掉了。
    let (one, ids) = book(&["他慢慢地走过来。", "门关上了。"]);
    let start = one.save("开头");
    let mark = accept(&one, ids[0], "慢慢", "缓缓");
    type_before(&one, ids[1], "关", "缓缓");
    let away = one.copy();
    one.retype(ids[0], "缓缓", "");
    kept(
        &one,
        start,
        mark,
        &["他地走过来。", "门缓缓关上了。"],
        ids[1],
    );

    // 换成了别的字的，是作者改掉了，拒绝照样算数。
    away.retype(ids[0], "缓缓", "轻轻");
    let restore = away.restore(start);
    reject(&away, &[mark]);
    away.go_back(restore);
    assert_eq!(texts(&away), ["他轻轻地走过来。", "门缓缓关上了。"]);
    assert_eq!(state(&away, mark), State::Rejected);

    // 早先的程序接受的，操作日志又清空了，旁边还有一个一样的。
    let (one, ids) = book(&["天黑了而且他还没回来。"]);
    let start = one.save("开头");
    let mark = accept(&one, ids[0], "而且", "，");
    type_before(&one, ids[0], "，", "，风也大");
    forget(&one);
    kept(&one, start, mark, &["天黑了，风也大，他还没回来。"], ids[0]);
}

/// 早先的程序接受的，操作日志又清空了。改上去的字编辑早删掉了，别处一样的字是编辑自己的，不能拿去换。
#[test]
fn words_deleted_long_ago_are_not_looked_for_elsewhere() {
    for (texts_then, quote, words, typed_there, page, then) in [
        // 同一段里另打的一个。
        (
            ["天黑了而且他还没回来。", "门关上了。"],
            "而且",
            "，",
            Some((0, "还没", "，")),
            ["天黑了他，还没回来。", "门关上了。"],
            State::Accepted,
        ),
        // 别的段里另打的。
        (
            ["他慢慢地走过来。", "门关上了。"],
            "慢慢",
            "缓缓",
            Some((1, "关", "缓缓")),
            ["他地走过来。", "门缓缓关上了。"],
            State::Accepted,
        ),
        // 别的段里一直都有的，不会是它的。
        (
            ["他慢慢地走过来。", "门缓缓关上了。"],
            "慢慢",
            "缓缓",
            None,
            ["他地走过来。", "门缓缓关上了。"],
            State::Rejected,
        ),
        // 本来就挨着一个，剩下的是哪一个分不出。
        (
            ["天黑了而且，他还没回来。", "门关上了。"],
            "而且",
            "，",
            None,
            ["天黑了，他还没回来。", "门关上了。"],
            State::Accepted,
        ),
    ] {
        // 恢复到的那一版里，这条标记有没有。
        for there in [false, true] {
            let (book, ids) = book(&texts_then);
            let earlier = (!there).then(|| book.save("开头"));
            let mark = book.mark(ids[0], quote, Some(words));
            let start = earlier.unwrap_or_else(|| book.save("有了标记"));
            book.decide(mark, State::Accepted, None).unwrap();
            book.retype(ids[0], words, "");
            if let Some((nth, before, text)) = typed_there {
                type_before(&book, ids[nth], before, text);
            }
            forget(&book);
            let restore = book.restore(start);
            reject(&book, &[mark]);
            book.go_back(restore);
            assert_eq!(texts(&book), page, "{there}");
            assert_eq!(state(&book, mark), then, "{there}");
        }
    }
}

/// 恢复到还没有这条标记的一版，它写进去的字一定不在了。剪到了哪里没有一处记着的，也转回待处置，不能因为书里
/// 别处还有一样的字就还说接受着。
#[test]
fn a_version_from_before_the_mark_never_has_its_words() {
    for (quote, words) in [("慢慢", "缓缓"), ("地", "的"), ("", "，")] {
        let rest = "天黑了，是她的门缓缓关上了。";
        let (book, ids) = book(&[&format!("他慢慢地走过来。{rest}"), "屋里没有人。"]);
        let start = book.save("开头");
        let mark = match quote {
            "" => {
                let mark = book.mark_at(at(ids[0], 4, 4), Some(words.into()));
                book.decide(mark, State::Accepted, None).unwrap();
                mark
            }
            quote => accept(&book, ids[0], quote, words),
        };
        let now = texts(&book)[0].clone();
        cut(&book, now.strip_suffix(rest).unwrap(), ids[1]);
        forget(&book);
        book.restore(start);
        assert_eq!(state(&book, mark), State::Open, "{words}");
    }
}

/// 早先的程序接受过的，操作日志也清空过：写进稿件的字在哪里，没有一处记着。
fn forget(book: &Book) {
    unsay(book);
    book.fixture.sql("DELETE FROM edit_steps");
    book.fixture.sql("DELETE FROM edits");
}
