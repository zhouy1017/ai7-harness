//! 导出以前自动留的一版：写出去的是哪些字、哪些标记，留的就是哪些，账上记的是它。以后导这一版、恢复到它，
//! 都照它。

use ai7_manuscript::exports::{self, Export};

use super::*;

impl Book {
    /// 文件写好以后记账。`text` 是写文件以前读到的，`seen` 是那时“正文与结构”分区的版本。交回账上记的那一版。
    pub(super) fn exported(&self, text: &[Paragraph], seen: DataVersion) -> VersionId {
        let export = Export {
            id: ExportId::random(),
            manuscript: self.manuscript,
            round: None,
            version: None,
            options: Default::default(),
            number: String::new(),
            at: None,
        };
        let text = text.to_vec();
        let kept = self
            .write(move |write| exports::record_current(write, &export, &[], &text, seen))
            .unwrap();
        kept.version.unwrap()
    }
}

/// 只加了批注、没有改字就导出：不能记成早先字一样的那一版，那一版里没有这条批注，以后再导就要对着字去猜它
/// 在哪里。
#[test]
fn a_comment_added_without_editing_stays_in_its_place() {
    let all = body(&["第一章", "他来了。她来了。"]);
    let book = Book::new(&all);
    let before = book.save("送审");
    let comment = book.mark_at(at(all[1].id, 5, 7), None);
    let text = book.everything().paragraphs;
    let sent = book.exported(&text, book.at(Area::Text));
    assert_ne!(sent, before);
    assert_eq!(book.versions(None)[0].kind, VersionKind::BeforeExport);
    // 什么也没有动过，再导一次还是那一版。
    assert_eq!(book.exported(&text, book.at(Area::Text)), sent);

    book.retype(all[1].id, "他来了。她来了。", "他来了。");
    let foreseen = book.foreseen(sent);
    let one = foreseen.iter().find(|one| one.mark == comment).unwrap();
    let place = (one.position.start, one.position.end, one.placed);
    assert_eq!((place, one.quote.as_str()), ((5, 7, true), "来了"));
    book.restore(sent);
    assert_eq!(look(&book.get(comment)), (State::Open, true, 5, 7));
}

/// 写文件的时候编辑又改过字、处置过、加过批注：留下的仍是写出去的那些字，和那时的标记。
#[test]
fn what_was_read_is_kept_though_the_editor_went_on() {
    let all = body(&["第一章", "他走了。后来她离开。", "天黑了。"]);
    let (book, one) = (Book::new(&all), all[1].id);
    let start = book.save("开头");
    let accepted = book.mark(one, "走了", Some("离开"));
    book.decide(accepted, State::Accepted, Some("走远了"))
        .unwrap();
    let rejected = book.mark(one, "她", Some("他"));
    book.decide(rejected, State::Rejected, None).unwrap();
    book.mark(one, "后来", None);
    let open = book.mark(all[2].id, "黑", Some("暗"));
    let there = book.everything();
    let seen = book.at(Area::Text);
    let then = book.save("读的时候");

    // 批注的位置往后挪了，原文也改掉了；待处置的接受了；恢复过一次，接受过的退回了待处置；又加了一条。
    book.retype(one, "他", "他慢慢");
    book.retype(one, "后来", "再后来");
    book.decide(open, State::Accepted, None).unwrap();
    book.restore(start);
    book.decide(accepted, State::Rejected, None).unwrap();
    book.mark(all[2].id, "天", None);
    assert_eq!(book.exported(&there.paragraphs, seen), then);

    let marks = book.records(then);
    book.forget(then);
    let sent = book.exported(&there.paragraphs, seen);
    assert_ne!(sent, then, "那一版没有记过标记，不知道一样不一样");
    assert_eq!(book.records(sent), marks);
    assert_eq!(book.content(sent), there.paragraphs);

    // 操作日志清空了，那时的标记说不准，不记；字照样留。
    book.fixture.sql("DELETE FROM edits");
    let sent = book.exported(&there.paragraphs, seen);
    assert_eq!(book.records(sent), [None]);
    assert_eq!(book.content(sent), there.paragraphs);
}
