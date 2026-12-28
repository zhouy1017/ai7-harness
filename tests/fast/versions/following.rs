//! 只加字的修订：接受以后编辑又动过旁边的字，恢复以后还在加字的那一处，不写到别处，也不写两遍。

use ai7_protocol::ops::marks::MarkState;

use super::*;

/// 两次动作之间隔多久。版本的时间只到秒，同一秒里的先后分不出。
const GAPS: [i64; 2] = [0, 10];

fn at(paragraph: ParagraphId, at: u32) -> Position {
    Position {
        paragraph,
        start: at,
        end: at,
    }
}

/// 一本书，头一章以外只有这一段，和作者在里面加的字。
struct Walk {
    book: Book,
    paragraph: ParagraphId,
    received: VersionId,
    marks: Vec<MarkId>,
    gap: i64,
}

impl Walk {
    fn new(gap: i64, text: &str, inserted: &[(u32, &str)]) -> Self {
        let all = body(&["第一章", text]);
        let book = Book::new(&all);
        let paragraph = all[1].id;
        let inserted: Vec<_> = inserted
            .iter()
            .map(|(start, words)| (MarkId::random(), at(paragraph, *start), (*words).into()))
            .collect();
        let received = book.received(&inserted);
        let marks = inserted.into_iter().map(|one| one.0).collect();
        book.wait(gap);
        Self {
            book,
            paragraph,
            received,
            marks,
            gap,
        }
    }

    fn accept(&self) {
        for mark in &self.marks {
            self.book.decide(*mark, State::Accepted, None).unwrap();
        }
        self.book.wait(self.gap);
    }

    fn retype(&self, old: &str, new: &str) {
        self.book.retype(self.paragraph, old, new);
        self.book.wait(self.gap);
    }

    fn text(&self) -> String {
        self.book
            .everything()
            .text(self.paragraph)
            .unwrap()
            .to_owned()
    }

    /// 恢复到收稿那一版：每条修订都待处置，都在原来加字的地方；再接受一遍，和头一回接受的一样。
    fn back_to_the_received(&self, places: &[u32], accepted: &str) {
        let before = self.book.everything();
        let restore = self.book.restore(self.received);
        for (mark, place) in self.marks.iter().zip(places) {
            let now = look(&self.book.get(*mark));
            assert_eq!(now, (State::Open, true, *place, *place), "隔 {}", self.gap);
        }
        let returned = self.book.go_back(restore);
        assert_eq!(self.book.everything(), before, "隔 {}", self.gap);
        assert!(
            self.book
                .effects(returned)
                .iter()
                .all(|one| one.1 == "back")
        );
        self.book.restore(self.received);
        self.accept();
        assert_eq!(self.text(), accepted, "隔 {}", self.gap);
    }
}

/// 一：接受以后把加上的字剪到了句末。
#[test]
fn words_cut_to_the_end_of_the_sentence_do_not_take_the_mark_along() {
    for gap in GAPS {
        let walk = Walk::new(gap, "他来。海上起了雾，船没有回来。", &[(2, "了")]);
        walk.accept();
        walk.retype("来了", "来");
        walk.retype("回来", "回来了");
        assert_eq!(walk.text(), "他来。海上起了雾，船没有回来了。");
        walk.back_to_the_received(&[2], "他来了。海上起了雾，船没有回来。");
    }
}

/// 二：加了两个一样的逗号，接受以后头一个改成了顿号。
#[test]
fn two_equal_insertions_keep_their_own_places() {
    for gap in GAPS {
        let walk = Walk::new(gap, "天黑灯亮人散。", &[(2, "，"), (4, "，")]);
        walk.accept();
        assert_eq!(walk.text(), "天黑，灯亮，人散。");
        walk.retype("黑，", "黑、");
        walk.back_to_the_received(&[2, 4], "天黑，灯亮，人散。");
    }
}

/// 三：接受以后改了紧挨着的标点。
#[test]
fn a_changed_mark_beside_the_words_does_not_keep_them() {
    for gap in GAPS {
        let walk = Walk::new(gap, "潮水来了，", &[(5, "又退了。")]);
        walk.accept();
        walk.retype("了，又", "了、又");
        walk.back_to_the_received(&[5], "潮水来了，又退了。");
    }
}

/// 四：接受以后存一版，恢复到收稿，再恢复到存的那一版：字已经在稿面上，算已接受。
#[test]
fn an_acceptance_comes_back_with_the_version_that_had_it() {
    for gap in GAPS {
        let walk = Walk::new(gap, "潮水来了，", &[(5, "又退了。")]);
        walk.accept();
        let accepted = walk.book.everything();
        let kept = walk.book.save("接受以后");
        walk.book.wait(gap);
        walk.book.restore(walk.received);
        assert_eq!(walk.book.get(walk.marks[0]).state, State::Open);
        walk.book.wait(gap);
        let before = walk.book.everything();
        let restore = walk.book.restore(kept);
        assert_eq!(walk.book.everything(), accepted, "隔 {gap}");
        // 从这一次返回，又回到收稿时的样子，仍待处置。
        walk.book.go_back(restore);
        assert_eq!(walk.book.everything(), before, "隔 {gap}");
    }
}

/// 五：接受以后把加上的那几个字改写了。
#[test]
fn rewritten_words_leave_the_mark_where_it_was_added() {
    for gap in GAPS {
        let walk = Walk::new(gap, "潮水来了，", &[(5, "又退了。")]);
        walk.accept();
        walk.retype("又退了", "不久退去");
        walk.back_to_the_received(&[5], "潮水来了，又退了。");
    }
}

/// 六：接受和存版落在同一秒里。存的那一版里有这几个字，恢复过去不能再写一遍。
#[test]
fn a_version_kept_in_the_same_second_is_not_changed_twice() {
    for gap in GAPS {
        let walk = Walk::new(gap, "他来。", &[(2, "了")]);
        walk.accept();
        let kept = walk.book.save("接受以后");
        walk.book.wait(gap);
        walk.retype("他来", "天黑了，他来");
        walk.book.restore(kept);
        assert_eq!(walk.text(), "他来了。");
        let now = look(&walk.book.get(walk.marks[0]));
        assert_eq!(now, (State::Accepted, true, 3, 3), "隔 {gap}");
    }
}

/// 前面几种走法，那一版没有记过标记的（早先的程序存的），照改动也推得回原处。
#[test]
fn without_a_record_the_marks_follow_the_words_back() {
    type Case<'a> = (&'a str, &'a [(u32, &'a str)], &'a [(&'a str, &'a str)]);
    let walks: [Case<'_>; 4] = [
        (
            "他来。海上起了雾，船没有回来。",
            &[(2, "了")],
            &[("来了", "来"), ("回来", "回来了")],
        ),
        (
            "天黑灯亮人散。",
            &[(2, "，"), (4, "，")],
            &[("黑，", "黑、")],
        ),
        ("潮水来了，", &[(5, "又退了。")], &[("了，又", "了、又")]),
        ("潮水来了，", &[(5, "又退了。")], &[("又退了", "不久退去")]),
    ];
    for gap in GAPS {
        for (text, inserted, typed) in walks {
            let walk = Walk::new(gap, text, inserted);
            walk.accept();
            for (old, new) in typed {
                walk.retype(old, new);
            }
            walk.book.forget(walk.received);
            walk.book.restore(walk.received);
            for (mark, (place, _)) in walk.marks.iter().zip(inserted) {
                let now = look(&walk.book.get(*mark));
                assert_eq!(now, (State::Open, true, *place, *place), "{text} 隔 {gap}");
            }
        }
    }
}

/// 加字的地方整个改写过，没有记录就说不清在哪两个字中间：待处置、位置待确认，由编辑来放，不留着已接受。
/// 记过的照记录放回去。
#[test]
fn a_place_that_cannot_be_told_waits_for_the_editor() {
    for gap in GAPS {
        for recorded in [true, false] {
            let walk = Walk::new(gap, "天黑灯亮人散。", &[(2, "，")]);
            walk.accept();
            walk.retype("黑，灯", "色暗");
            if !recorded {
                walk.book.forget(walk.received);
            }
            let restore = walk.book.restore(walk.received);
            let now = walk.book.get(walk.marks[0]);
            assert_eq!((now.state, now.placed), (State::Open, recorded), "隔 {gap}");
            if recorded {
                assert_eq!((now.position.start, now.position.end), (2, 2));
            }
            walk.book.go_back(restore);
            assert_eq!(walk.text(), "天色暗亮人散。");
            assert_eq!(walk.book.get(walk.marks[0]).state, State::Accepted);
        }
    }
}

/// 存版以后新审出的两条，加字的地方在那一版里是同一处：只放一条，另一条由编辑来放。
#[test]
fn two_marks_found_later_do_not_share_one_place() {
    let all = body(&["第一章", "天黑人散。"]);
    let (book, paragraph) = (Book::new(&all), all[1].id);
    let kept = book.save("那一版");
    book.retype(paragraph, "黑人", "黑，灯亮，人");
    let marks = [(2, "了"), (6, "桥上")]
        .map(|(start, words)| book.mark_at(at(paragraph, start), Some(words.into())));
    book.restore(kept);
    let looks = marks.map(|mark| look(&book.get(mark)));
    assert!(looks.iter().all(|one| one.0 == State::Open), "{looks:?}");
    let mut placed = looks.iter().filter(|one| one.1);
    assert_eq!(placed.next(), Some(&(State::Open, true, 2, 2)));
    assert_eq!(placed.next(), None);
}

/// 接受以后把加上的字剪到了别的段，自己这一段又和那一版一样了：恢复过去，字全书都没有了，要再等着处置，
/// 事先也说得出来。那一版记没记过标记都一样。
#[test]
fn words_cut_to_another_paragraph_still_reopen_the_mark() {
    for gap in GAPS {
        for recorded in [true, false] {
            for words in ["得很晚", "了"] {
                let all = body(&["第一章", "他来。", "海上起雾。"]);
                let (book, own, other) = (Book::new(&all), all[1].id, all[2].id);
                let kept = book.save("还没有这条标记");
                let mark = book.mark_at(at(own, 2), Some(words.into()));
                book.wait(gap);
                book.decide(mark, State::Accepted, None).unwrap();
                book.wait(gap);
                book.retype(own, words, "");
                book.retype(other, "起", &format!("起{words}"));
                if !recorded {
                    book.forget(kept);
                }
                let told = format!("“{words}”，隔 {gap}，记过 {recorded}");
                let before = book.everything();
                assert_eq!(before.text(own), Some("他来。"), "{told}");
                assert_eq!(book.preview(kept).reopened, 1, "{told}");
                assert_eq!(book.foreseen(kept)[0].state, MarkState::Open, "{told}");
                let restore = book.restore(kept);
                assert_eq!(look(&book.get(mark)), (State::Open, true, 2, 2), "{told}");
                assert_eq!(book.effect(restore, mark).as_deref(), Some("reopened"));
                book.go_back(restore);
                assert_eq!(book.everything(), before, "{told}");
            }
        }
    }
}

/// 换字的建议也一样：换上去的字剪走了，编辑又把原来的字打了回来，自己这一段和那一版一样。原文还在原处的放回
/// 原处，不在的由编辑来放。
#[test]
fn replaced_words_cut_to_another_paragraph_reopen_the_mark() {
    for (typed, placed) in [("秋夜", true), ("深夜", false)] {
        for recorded in [true, false] {
            let all = body(&["第一章", "他在秋夜里走着。", "海上起雾。"]);
            let (book, own, other) = (Book::new(&all), all[1].id, all[2].id);
            book.retype(own, "秋夜", typed);
            let kept = book.save("还没有这条标记");
            book.retype(own, typed, "秋夜");
            let mark = book.mark(own, "秋夜", Some("月光"));
            book.decide(mark, State::Accepted, None).unwrap();
            book.retype(own, "月光", typed);
            book.retype(other, "起雾", "起雾，月光");
            if !recorded {
                book.forget(kept);
            }
            let told = format!("{typed}，记过 {recorded}");
            let before = book.everything();
            assert_eq!(book.preview(kept).reopened, 1, "{told}");
            let restore = book.restore(kept);
            let now = book.get(mark);
            assert_eq!(
                (look(&now), now.quote.as_str()),
                ((State::Open, placed, 2, 4), "秋夜"),
                "{told}"
            );
            book.go_back(restore);
            assert_eq!(book.everything(), before, "{told}");
        }
    }
}

/// 字还在书里的，或者恢复以前就被编辑删掉了的，和这一次恢复不相干，仍算接受着。
#[test]
fn words_that_did_not_leave_the_book_with_the_restore_change_nothing() {
    for (third, typed) in [
        ("得很晚的雾。", "得很晚的浓雾。"),
        ("海上起雾。", "海上起了雾。"),
    ] {
        let all = body(&["第一章", "他来。", third]);
        let (book, own, other) = (Book::new(&all), all[1].id, all[2].id);
        let kept = book.save("还没有这条标记");
        let mark = book.mark_at(at(own, 2), Some("得很晚".into()));
        book.decide(mark, State::Accepted, None).unwrap();
        book.retype(own, "得很晚", "");
        book.retype(other, third, typed);
        assert_eq!(book.preview(kept).reopened, 0, "{third}");
        book.restore(kept);
        assert_eq!(book.get(mark).state, State::Accepted, "{third}");
    }
}

/// 两条加字的建议加在同一处，字都剪走了：恢复以后只放一条，另一条由编辑来放。
#[test]
fn two_reopened_marks_do_not_share_one_place() {
    let all = body(&["第一章", "他来。", "海上起雾。"]);
    let (book, own, other) = (Book::new(&all), all[1].id, all[2].id);
    let kept = book.save("还没有标记");
    let marks = ["得很晚", "过两回"].map(|words| {
        let mark = book.mark_at(at(own, 2), Some(words.into()));
        book.decide(mark, State::Accepted, None).unwrap();
        book.retype(own, words, "");
        book.retype(other, "雾", &format!("雾{words}"));
        mark
    });
    book.restore(kept);
    let mut looks = marks.map(|mark| look(&book.get(mark)));
    looks.sort_by_key(|one| one.1);
    assert!(looks.iter().all(|one| one.0 == State::Open), "{looks:?}");
    assert_eq!(looks.map(|one| one.1), [false, true]);
}
