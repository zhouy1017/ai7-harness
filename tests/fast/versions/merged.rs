//! 两台电脑合并以后，恢复到另一台存的那一版：接受是在那一台上做的，这一台没有它的处置记录。

use super::*;

/// 甲、乙两台从同一份稿件起步。乙接受了一条建议、存了一版；甲改了同一段，合并乙的备份时留自己的。
struct Two {
    /// 甲。
    book: Book,
    paragraph: ParagraphId,
    mark: MarkId,
    /// 还没有这条建议时存的，两台都有。
    start: VersionId,
    /// 乙接受以后存的。
    theirs: VersionId,
}

/// 建议改的是哪几个字（空的是在“他来”后面加字）、改成什么、乙接受时另改成什么。接受以后乙那里是什么字。
type Case = (
    &'static str,
    &'static str,
    Option<&'static str>,
    &'static str,
);

const CASES: [Case; 4] = [
    ("", "了", None, "他来了。走了。"),
    ("走了", "离开", None, "他来。离开。"),
    ("", "了", Some("到了"), "他来到了。走了。"),
    ("走了", "离开", Some("走远了"), "他来。走远了。"),
];

impl Two {
    fn new((quote, words, own, accepted): Case) -> Self {
        let all = body(&["第一章", "他来。走了。"]);
        let (book, paragraph) = (Book::new(&all), all[1].id);
        let start = book.save("开头");
        book.retype(all[0].id, "第一章", "第一章 夜");
        let mark = match quote {
            "" => {
                let after = Position {
                    paragraph,
                    start: 2,
                    end: 2,
                };
                book.mark_at(after, Some(words.into()))
            }
            quote => book.mark(paragraph, quote, Some(words)),
        };
        let there = book.copy();
        there.decide(mark, State::Accepted, own).unwrap();
        assert_eq!(there.everything().text(paragraph), Some(accepted));
        let theirs = there.save("乙接受以后");
        book.retype(paragraph, "他来", "他回来");
        let book = book.merged(&there, MergeSide::Ours);
        assert_eq!(book.everything().text(paragraph), Some("他回来。走了。"));
        assert_eq!(book.get(mark).state, State::Open);
        Self {
            book,
            paragraph,
            mark,
            start,
            theirs,
        }
    }

    fn text(&self) -> String {
        let all = self.book.everything();
        all.text(self.paragraph).unwrap().to_owned()
    }

    /// 这一版记着的，这条建议改上去的是哪几个字。
    fn applied(&self, version: VersionId) -> Option<String> {
        let mut all = self.book.records(version).into_iter().flatten().flatten();
        let one = all
            .find(|one| one["mark"] == self.mark.to_string())
            .unwrap();
        one["applied"].as_str().map(str::to_owned)
    }
}

/// 恢复到乙存的那一版，再恢复到还没有这条建议的一版：改上去的字退掉了，建议回到待处置，不能还算已接受。
/// 那一版没有记过标记的也一样。
#[test]
fn a_change_accepted_on_the_other_machine_is_taken_back_here() {
    for case in CASES {
        for recorded in [true, false] {
            let two = Two::new(case);
            let (book, (quote, _, own, accepted)) = (&two.book, case);
            let place = book.get(two.mark).quote.len();
            assert_eq!(place, quote.len());
            book.restore(two.theirs);
            assert_eq!(two.text(), accepted);
            assert_eq!(book.get(two.mark).state, State::Accepted);
            if !recorded {
                book.forget(two.start);
            }
            let before = book.everything();
            let seen = book.preview(two.start);
            let counted = [seen.reopened, seen.edited, seen.unplaced];
            let wanted = if own.is_some() { [0, 1, 0] } else { [1, 0, 0] };
            assert_eq!(counted, wanted, "{case:?} 记过 {recorded}");
            let restore = book.restore(two.start);
            assert_eq!(two.text(), "他来。走了。");
            let start = if quote.is_empty() { 2 } else { 3 };
            let end = start + ai7_text::utf16_len(quote);
            let now = book.get(two.mark);
            assert_eq!(look(&now), (State::Open, true, start, end), "{case:?}");
            assert_eq!(now.quote, quote);
            book.go_back(restore);
            assert_eq!(book.everything(), before, "{case:?} 记过 {recorded}");
        }
    }
}

/// 恢复到乙存的那一版以后再存一版，记的是乙接受时用的字，不是建议原来的改法。
#[test]
fn the_words_the_other_machine_used_are_recorded_again() {
    for case in CASES {
        let two = Two::new(case);
        let words = case.2.unwrap_or(case.1);
        two.book.restore(two.theirs);
        assert_eq!(two.applied(two.theirs).as_deref(), Some(words));
        let again = two.book.save("甲又存一版");
        assert_eq!(two.applied(again).as_deref(), Some(words), "{case:?}");
        // 恢复以前自动留的一版也是。
        let restore = two.book.restore(two.start);
        two.book.go_back(restore);
        let again = two.book.save("返回以后");
        assert_eq!(two.applied(again).as_deref(), Some(words), "{case:?}");
    }
}

/// 恢复退掉了乙接受的，甲拒绝以后再返回：照后来的处置，乙改上去的那几个字整个换回原文。
#[test]
fn words_the_other_machine_used_go_when_the_editor_rejects_them() {
    for case in CASES {
        let two = Two::new(case);
        two.book.restore(two.theirs);
        let restore = two.book.restore(two.start);
        two.book.decide(two.mark, State::Rejected, None).unwrap();
        two.book.go_back(restore);
        assert_eq!(two.text(), "他来。走了。", "{case:?}");
        assert_eq!(two.book.get(two.mark).state, State::Rejected);
    }
}
