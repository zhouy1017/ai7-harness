//! 好好的稿子曾经导不出来，或者导出来写得不合规矩的几种情形。

use std::time::{Duration, Instant};

use ai7_docx::{
    export::{Built, ExportOptions, Lost},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::ops::marks::{MarkKind, MarkSource, MarkState};

use super::{
    Book,
    make::{bold, docx, para, plain, run},
    places::{
        ALL, BODY, HIDDEN, SHOWN, by, comments, del, export, footnotes, image, ins, named, note,
        noted, open, part,
    },
    reader::{self, View, dressed, laid},
    veils::check,
};

/// 不带建议，编辑的改动记成修订。
const EDITS: ExportOptions = ExportOptions {
    suggestions: false,
    ..SHOWN
};

/// 带注音的词。
pub(super) fn ruby(words: &str) -> String {
    format!(
        "<w:r><w:ruby><w:rubyPr/><w:rt>{}</w:rt><w:rubyBase>{}</w:rubyBase></w:ruby></w:r>",
        run("yīn"),
        run(words)
    )
}

/// 段落标记上的修订。
fn end(id: u32, kind: &str) -> String {
    format!(
        "<w:pPr><w:rPr><w:{kind} w:id=\"{id}\" {}/></w:rPr></w:pPr>",
        by("甲")
    )
}

/// 编辑采纳作者的全部建议。
pub(super) fn accept(book: &mut Book) {
    for nth in 0..book.marks.len() {
        let one = book.marks[nth].clone();
        if one.kind != MarkKind::Suggestion || one.state != MarkState::Open {
            continue;
        }
        let at = book.paragraphs.iter().position(|p| p.id == one.paragraph);
        book.marks[nth].state = MarkState::Accepted;
        book.change(at.unwrap(), one.start, one.end, &one.replacement.unwrap());
    }
}

#[test]
fn an_author_insertion_with_a_note_or_image_goes_out_unedited() {
    let cases = [
        (run("都") + &note(2), "潮水都[2]记得。"),
        (run("都") + &note(2) + &run("会"), "潮水都[2]会记得。"),
        (run("都") + &image(7), "潮水都[rI7]记得。"),
    ];
    let notes = footnotes(&[2]);
    for (inner, words) in cases {
        let body = [
            para(&format!(
                "{}{}{}",
                run("潮水"),
                ins(1, "甲", &inner),
                run("记得。")
            )),
            plain("末段。"),
        ];
        let mut book = open(&body, &[("footnotes", &notes)], AsMarks);
        for round in 0..2 {
            if round == 1 {
                // 改了别的段，也一样。
                book.replace(1, "末段", "尾段");
            }
            for options in [SHOWN, HIDDEN] {
                let built = export(&book, options);
                assert_eq!(laid(&built.bytes, View::Accept)[0], words);
                assert_eq!(laid(&built.bytes, View::Reject)[0], "潮水记得。");
            }
            // 不带建议、只记编辑的改动。
            export(&book, EDITS);
        }
    }
    // 整段都是插的。
    let body = [
        plain("首段。"),
        para(&format!(
            "{}{}",
            end(9, "ins"),
            ins(1, "甲", &(run("都") + &image(7)))
        )),
        plain("末段。"),
    ];
    let book = open(&body, &[], AsMarks);
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        let wanted = ["首段。", "都[rI7]", "末段。"];
        assert_eq!(laid(&built.bytes, View::Accept), wanted);
    }
    // 不带建议：字没有了，图在稿件里，也在文件里。
    let built = export(&book, EDITS);
    let wanted = ["首段。", "[rI7]", "末段。"];
    assert_eq!(laid(&built.bytes, View::Accept), wanted);
}

#[test]
fn taking_an_author_deletion_of_a_whole_paragraph_with_an_image() {
    let gone = format!("<w:r><w:delText>灯塔旧照</w:delText></w:r>{}", image(7));
    let body = [
        plain("首段。"),
        para(&format!("<w:del w:id=\"1\" {}>{gone}</w:del>", by("甲"))),
        plain("后段。"),
    ];
    let mut book = open(&body, &[], AsMarks);
    accept(&mut book);
    assert_eq!(book.paragraphs[1].text, "");
    for options in ALL {
        let built = export(&book, options);
        // 稿件里图还在，文件里也在。
        let wanted = ["首段。", "[rI7]", "后段。"];
        assert_eq!(laid(&built.bytes, View::Accept), wanted);
        if options.show_edits {
            let original = laid(&book.original, View::Reject);
            assert_eq!(laid(&built.bytes, View::Reject), original);
        }
    }
    // 把剩下的图也删了。
    book.remove(1);
    for options in ALL {
        let built = export(&book, options);
        assert_eq!(laid(&built.bytes, View::Accept), ["首段。", "后段。"]);
    }
}

#[test]
fn a_comment_on_part_of_a_ruby_word_takes_the_whole_word() {
    let body = [
        para(&format!("{}{}{}", run("那"), ruby("灯塔"), run("呢。"))),
        plain("末段。"),
    ];
    for words in ["灯", "塔", "灯塔", "塔呢", "那灯"] {
        let mut book = open(&body, &[], IntoText);
        book.comment(0, words, "看看。");
        let wanted = match words {
            "塔呢" => "那‹新1灯塔呢新1›^新1。",
            "那灯" => "‹新1那灯塔新1›^新1呢。",
            _ => "那‹新1灯塔新1›^新1呢。",
        };
        for options in [SHOWN, HIDDEN] {
            let built = export(&book, options);
            assert_eq!(named(&built, View::Accept)[0], wanted, "{words}");
            assert!(built.left_out.is_empty());
        }
    }
    // 只改半个词的建议，带着说明。
    let mut book = open(&body, &[], IntoText);
    book.suggest(0, "塔", "台").body = Some("字错了。".into());
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        assert_eq!(named(&built, View::Accept)[0], "那‹新1灯台新1›^新1呢。");
        assert_eq!(named(&built, View::Reject)[0], "那‹新1灯塔新1›^新1呢。");
    }
    // 两条建议各改半个词：拆不开，后一条写成批注，说一声。
    book.suggest(0, "灯", "望").body = None;
    let built = export(&book, SHOWN);
    assert_eq!((built.suggestions, built.left_out.len()), (1, 1));
    let back = named(&built, View::Reject);
    assert!(back[0].contains("灯塔"), "{back:?}");

    // 建议改半个词，批注圈着另外半个；没有宽度的批注停在词中间。
    let mut book = open(&body, &[], IntoText);
    book.suggest(0, "塔呢", "台");
    book.comment(0, "灯", "看看。");
    let mark = book.comment(0, "灯", "再看看。");
    (mark.start, mark.end) = (2, 2);
    for options in [SHOWN, HIDDEN] {
        let built = export(&book, options);
        assert_eq!((built.suggestions, built.comments), (1, 2));
    }
    // 夹在中间的注号还在后半个词前面。
    let noted = [
        para(&format!("{}{}{}", run("那呢"), note(2), ruby("灯塔"))),
        plain("末段。"),
    ];
    let notes = footnotes(&[2]);
    let mut book = open(&noted, &[("footnotes", &notes)], IntoText);
    book.suggest(0, "呢灯", "");
    let built = export(&book, SHOWN);
    assert_eq!(laid(&built.bytes, View::Accept)[0], "那[2]塔");

    // 作者并过段，前一段拿注音词结尾：导入自己就会加一条批注。
    let body = [
        para(&format!("{}{}{}", end(9, "del"), run("那"), ruby("灯塔"))),
        plain("后段。"),
        plain("末段。"),
    ];
    let book = open(&body, &[], AsMarks);
    assert!(!book.marks.is_empty());
    for options in [SHOWN, HIDDEN] {
        export(&book, options);
    }
}

#[test]
fn a_tab_before_a_suggestion_is_no_reason_to_refuse() {
    let mut book = open(&[plain("潮水记得船。"), plain("末段。")], &[], IntoText);
    book.replace(0, "水", "水\t");
    book.suggest(0, "船", "舟\t").body = Some("用\t舟。".into());
    for options in ALL {
        let built = export(&book, options);
        let wanted = match options.suggestions {
            true => "潮水 记得舟 。",
            false => "潮水 记得船。",
        };
        let texts: Vec<String> = laid(&built.bytes, View::Accept);
        let texts: String = texts[0]
            .chars()
            .filter(|one| !"‹›^".contains(*one))
            .collect();
        let texts: String = texts.chars().filter(|one| !one.is_ascii_digit()).collect();
        assert_eq!(texts, wanted);
    }
}

#[test]
fn everything_inside_a_deletion_is_written_the_deleted_way() {
    let field = "<w:fldSimple w:instr=\" REF a \"><w:r><w:t>域里字</w:t></w:r></w:fldSimple>";
    let body = [
        para(&format!("{}{}{}", run("那"), ruby("灯塔"), run("呢。"))),
        para(&format!("{}{field}{}", run("甲"), run("乙"))),
        plain("末段。"),
    ];
    let mut book = open(&body, &[], IntoText);
    book.replace(0, "灯塔", "");
    book.replace(1, "域里字", "");
    let built = export(&book, SHOWN);
    let written = part(&built, BODY);
    for words in ["yīn", "灯塔", "域里字"] {
        let found = [">", " xml:space=\"preserve\">"]
            .iter()
            .any(|one| written.contains(&format!("<w:delText{one}{words}</w:delText>")));
        assert!(found, "{words}：{written}");
    }
    assert_eq!(
        laid(&built.bytes, View::Accept),
        ["那呢。", "甲乙", "末段。"]
    );
    assert_eq!(
        laid(&built.bytes, View::Reject)[..2],
        ["那灯塔呢。", "甲域里字乙"]
    );
    // 作者删的注音，编辑不要这处删除：改回留着的写法。
    let gone = ruby("灯塔")
        .replace("w:t>", "w:delText>")
        .replace("<w:t ", "<w:delText ");
    let body = [
        para(&format!(
            "{}<w:del w:id=\"1\" {}>{gone}</w:del>{}",
            run("那"),
            by("甲"),
            run("呢。")
        )),
        plain("末段。"),
    ];
    let mut book = open(&body, &[], AsMarks);
    for (state, kept) in [(MarkState::Open, false), (MarkState::Rejected, true)] {
        book.marks[0].state = state;
        for options in [SHOWN, HIDDEN] {
            let built = export(&book, options);
            let wanted = if kept { "那灯塔呢。" } else { "那呢。" };
            assert_eq!(laid(&built.bytes, View::Accept)[0], wanted);
        }
    }
}

#[test]
fn a_comment_that_ends_at_the_head_of_the_next_paragraph() {
    let start = "<w:commentRangeStart w:id=\"1\"/>";
    let stop = "<w:commentRangeEnd w:id=\"1\"/><w:r><w:commentReference w:id=\"1\"/></w:r>";
    let texts = comments(&[(1, "甲", "再想想。")]);
    let parts = [("comments", &*texts)];
    // 止记号在后一段开头。
    let after = [
        para(&format!("{start}{}", run("首段这里。"))),
        para(&format!("{stop}{}", run("后段。"))),
        plain("末段。"),
    ];
    // 起记号在前一段末尾。
    let before = [
        para(&format!("{}{start}", run("首段。"))),
        para(&format!("{}{stop}{}", run("后段"), run("字。"))),
        plain("末段。"),
    ];
    for choice in [AsMarks, IntoText] {
        for options in [SHOWN, HIDDEN] {
            let mut book = open(&after, &parts, choice);
            let mark = book.suggest(0, "", "新");
            (mark.start, mark.end) = (5, 5);
            let built = export(&book, options);
            if choice == AsMarks {
                assert_eq!(laid(&built.bytes, View::Accept)[0], "‹1首段这里。1›^1新");
            }
            let mut book = open(&after, &parts, choice);
            book.insert(1, "新添的一段。");
            let built = export(&book, options);
            if choice == AsMarks {
                let wanted = ["‹1首段这里。1›^1", "新添的一段。", "后段。", "末段。"];
                assert_eq!(laid(&built.bytes, View::Accept), wanted);
            }
            let mut book = open(&before, &parts, choice);
            let mark = book.suggest(1, "", "新");
            (mark.start, mark.end) = (0, 0);
            let built = export(&book, options);
            if choice == AsMarks {
                assert_eq!(laid(&built.bytes, View::Accept)[1], "新‹1后段1›^1字。");
            }
        }
    }
}

/// 批注只是一个点，它那一段没动，挪动的是旁边那一段：记号不能留在别的段里。
#[test]
fn a_point_comment_stays_with_its_paragraph_when_a_neighbour_moves() {
    let mark = "<w:r><w:commentReference w:id=\"1\"/></w:r>";
    let empty = format!("<w:commentRangeStart w:id=\"1\"/><w:commentRangeEnd w:id=\"1\"/>{mark}");
    let texts = comments(&[(1, "甲", "再想想。")]);
    let parts = [("comments", &*texts)];
    let blank = [
        plain("首段。"),
        para(&format!("<w:pPr><w:pStyle w:val=\"H1\"/></w:pPr>{mark}")),
        plain("末段收尾。"),
    ];
    let head = [
        para(&format!("{empty}{}", run("首段。"))),
        plain("第二段。"),
        para(&ins(5, "乙", &(del(4, "甲", "旧字") + &run("新的字")))),
        plain("末段。"),
    ];
    for choice in [AsMarks, IntoText] {
        for options in [SHOWN, HIDDEN] {
            let mut book = open(&blank, &parts, choice);
            book.shift(2, 1);
            book.suggest(1, "末", "新");
            book.comment(2, "", "这里要补一段。");
            let built = export(&book, options);
            if choice == AsMarks {
                let found = laid(&built.bytes, View::Accept);
                assert_eq!(found[..2], ["首段。", "新段收尾。"]);
                assert!(found[2].ends_with("^1"), "{found:?}");
            }
            let mut book = open(&head, &parts, choice);
            accept(&mut book);
            book.remove(1);
            book.shift(1, 0);
            book.comment(1, "段", "这里再看看。");
            let built = export(&book, options);
            if choice == AsMarks {
                let found = laid(&built.bytes, View::Accept);
                assert_eq!([&*found[0], &*found[2]], ["新的字", "末段。"]);
                assert!(found[1].contains("^1"), "{found:?}");
            }
        }
    }
}

/// 批注从这一段圈到再下一段的开头，中间一段的字全是作者自己插的：一个字没改也要导得出来。
#[test]
fn a_comment_across_a_paragraph_the_author_inserted() {
    let texts = comments(&[(1, "甲", "再想想。")]);
    let start = "<w:commentRangeStart w:id=\"1\"/>";
    let stop = "<w:commentRangeEnd w:id=\"1\"/><w:r><w:commentReference w:id=\"1\"/></w:r>";
    let added = para(&ins(3, "甲", &run("作者插的。")));
    let after = [
        para(&format!("{}{start}{}", run("首段"), run("这里。"))),
        added.clone(),
        para(&format!("{stop}{}", run("末段。"))),
    ];
    let before = [
        para(&format!("{}{start}", run("首段。"))),
        added,
        para(&format!("{}{stop}{}", run("后段"), run("这里。"))),
        plain("末段。"),
    ];
    for (body, at, words) in [(&after[..], 0, "这"), (&before[..], 2, "后")] {
        for choice in [AsMarks, IntoText] {
            for options in ALL {
                let mut book = open(body, &[("comments", &texts)], choice);
                export(&book, options);
                // 旁边再写一条批注，那一段就要重写。
                book.comment(at, words, "看看。");
                export(&book, options);
                if choice == AsMarks {
                    book.suggest(1, "", "编辑加的。");
                    export(&book, options);
                }
            }
        }
    }
}

/// 批注那个空段并进了后一段，原来的空位又被前一段占去：记号要跟着到后一段。
#[test]
fn a_point_comment_follows_when_its_blank_paragraph_is_merged() {
    let mark = "<w:r><w:commentReference w:id=\"1\"/></w:r>";
    let texts = comments(&[(1, "甲", "再想想。")]);
    let body = [
        plain("船"),
        para(&format!("<w:pPr><w:jc w:val=\"both\"/></w:pPr>{mark}")),
        plain("后段这里。"),
        plain("末段。"),
    ];
    for options in [SHOWN, HIDDEN] {
        let mut book = open(&body, &[("comments", &texts)], AsMarks);
        // 空段先没了，再并。
        let blank = book.paragraphs.remove(1).id;
        let next = book.paragraphs[1].id;
        for one in book.marks.iter_mut().filter(|one| one.paragraph == blank) {
            one.paragraph = next;
        }
        book.replace(0, "船", "。");
        let mark = book.suggest(0, "", "是的");
        (mark.start, mark.end) = (1, 1);
        let built = export(&book, options);
        let found = laid(&built.bytes, View::Accept);
        assert_eq!(found[0], "。是的");
        assert!(found[1].contains("^1"), "{found:?}");
    }
}

/// 批注原来只有引用点，它那一段删了，编辑又把它放到别处的光标位置：跟着到新地方。
#[test]
fn a_point_comment_put_elsewhere_leaves_its_deleted_paragraph() {
    let mark = "<w:r><w:commentReference w:id=\"1\"/></w:r>";
    let texts = comments(&[(1, "甲", "再想想。")]);
    let body = [
        plain("首段。"),
        para(&format!("{}{mark}{}", run("中间"), run("这段。"))),
        plain("后段这里。"),
        plain("末段。"),
    ];
    for (to, at, wanted) in [(1, 0, 0), (1, 2, 2), (1, 5, 5), (0, 3, 3), (2, 1, 1)] {
        for options in [SHOWN, HIDDEN] {
            let mut book = open(&body, &[("comments", &texts)], AsMarks);
            book.remove(1);
            let id = book.paragraphs[to].id;
            let mark = &mut book.marks[0];
            (mark.paragraph, mark.placed) = (id, true);
            (mark.start, mark.end) = (at, at);
            let built = export(&book, options);
            let found = &laid(&built.bytes, View::Accept)[to];
            let place = found.find(['‹', '^']).map(|at| found[..at].chars().count());
            assert_eq!(place, Some(wanted), "{found}");
            assert!(built.left_out.is_empty() && built.lost.is_empty());
        }
    }
}

#[test]
fn splitting_where_the_author_put_a_section_break() {
    let section = "<w:sectPr><w:pgSz w:w=\"100\"/></w:sectPr>";
    let mark = format!("<w:rPr><w:ins w:id=\"9\" {}/></w:rPr>", by("甲"));
    let body = [
        para(&format!("<w:pPr>{mark}{section}</w:pPr>{}", run("上半。"))),
        plain("下半。"),
        plain("末段。"),
    ];
    // 他插的分段，稿件里两段还连着；编辑正好在那里拆开。
    let mut book = open(&body, &[], AsMarks);
    assert_eq!(book.paragraphs[0].text, "上半。下半。");
    book.split(0, "下半");
    for options in ALL {
        let built = export(&book, options);
        let all = named(&built, View::Accept);
        assert!(
            all[0].starts_with("上半。") && all[1].contains("下"),
            "{all:?}"
        );
        let written = part(&built, BODY);
        assert_eq!(written.contains(section), options != ExportOptions::CLEAN);
    }
}

#[test]
fn an_author_paragraph_before_a_blank_one_can_become_a_heading() {
    let body = [
        plain("首段。"),
        para(&format!("{}{}", end(9, "ins"), run("新的小标题"))),
        "<w:p/>".to_string(),
        plain("末段。"),
    ];
    let mut book = open(&body, &[], AsMarks);
    let at = book.find("小标题");
    book.paragraphs[at].level = 1;
    for options in ALL {
        let built = export(&book, options);
        let written = part(&built, BODY);
        assert!(written.contains("<w:outlineLvl w:val=\"0\"/>"), "{written}");
    }
}

pub(super) fn table(cells: &[String]) -> String {
    let cells: String = cells
        .iter()
        .map(|one| format!("<w:tc><w:tcPr/>{one}</w:tc>"))
        .collect();
    format!("<w:tbl><w:tblPr/><w:tblGrid/><w:tr>{cells}</w:tr></w:tbl>")
}

#[test]
fn author_suggestions_taken_inside_a_table_go_out() {
    let body = [
        plain("首段。"),
        table(&[
            plain("船名"),
            para(&format!(
                "{}{}{}{}{}",
                run("乙格"),
                del(1, "甲", "旧"),
                ins(2, "甲", &run("新")),
                run("号，"),
                ins(3, "甲", &run("后添"))
            )),
            para(&del(4, "甲", "全删")),
        ]),
        plain("末段。"),
    ];
    let accepted = ["首段。", "船名", "乙格新号，后添", "末段。"];
    let fresh = || open(&body, &[], AsMarks);
    let original = laid(&fresh().original, View::Reject);
    let mut all = fresh();
    accept(&mut all);
    for options in ALL {
        let built = export(&all, options);
        assert_eq!(laid(&built.bytes, View::Accept), accepted);
        if options.show_edits {
            assert_eq!(laid(&built.bytes, View::Reject), original);
        }
    }
    // 只采纳一处，别的不要。
    let mut some = fresh();
    for one in &mut some.marks {
        if one.replacement.as_deref() != Some("新") {
            one.state = MarkState::Rejected;
        }
    }
    accept(&mut some);
    for options in ALL {
        let built = export(&some, options);
        let wanted = ["首段。", "船名", "乙格新号，", "全删", "末段。"];
        assert_eq!(laid(&built.bytes, View::Accept), wanted);
    }
    // 采纳以后编辑自己又动了一个字：还是拒绝。
    let at = all.find("乙格");
    all.replace(at, "后添", "后加");
    for options in ALL {
        assert!(all.build(options).is_err());
    }
}

/// 格子里作者只动了半个字：确认导入时补成了整个字，采纳以后还认得出是他的。
#[test]
fn half_a_letter_an_author_changed_inside_a_table_can_be_taken() {
    let cell = |inner: &[String]| para(&inner.concat());
    // 各格的字、补成整个字以后的建议（盖着哪里、换成什么），和采纳以后的字。
    let cells = [
        (
            cell(&[
                run("留👨\u{200d}"),
                ins(1, "甲", &run("👩\u{200d}")),
                run("👧行。"),
            ]),
            ("👨\u{200d}👧", "👨\u{200d}👩\u{200d}👧"),
            "留👨\u{200d}👩\u{200d}👧行。",
        ),
        (
            cell(&[run("拼成a"), del(2, "甲", "\u{325}"), run("。")]),
            ("a\u{325}", "a"),
            "拼成a。",
        ),
        // 同一个字里动了两处，后面又另改了一处。
        (
            cell(&[
                run("他们👨"),
                del(3, "甲", "\u{200d}👩"),
                run("\u{200d}👧"),
                del(4, "甲", "\u{200d}👦"),
                run("来"),
                ins(5, "甲", &run("过")),
            ]),
            ("👨\u{200d}👩\u{200d}👧\u{200d}👦", "👨\u{200d}👧"),
            "他们👨\u{200d}👧来过",
        ),
    ];
    let inner = cells.each_ref().map(|one| one.0.clone());
    let body = [plain("首段。"), table(&inner), plain("末段。")];
    let mut book = open(&body, &[], AsMarks);
    for (_, (quote, words), _) in &cells {
        let at = book.find(quote);
        let id = book.paragraphs[at].id;
        let text = &book.paragraphs[at].text;
        let start = Book::units(&text[..text.find(quote).unwrap()]);
        let end = start + Book::units(quote);
        // 并在头一条里的不另成一条。
        let mut parts = 0;
        book.marks.retain_mut(|one| {
            if one.paragraph != id || !(start..end).contains(&one.start) {
                return true;
            }
            parts += 1;
            (one.start, one.end) = (start, end);
            one.replacement = Some(words.to_string());
            parts == 1
        });
        assert!(parts > 0, "{quote}");
    }
    assert_eq!(book.marks.len(), 4);
    let mut accepted = vec!["首段。"];
    accepted.extend(cells.each_ref().map(|one| one.2));
    accepted.push("末段。");
    let original = laid(&book.original, View::Reject);
    // 没处置的照样带得出去。
    let built = export(&book, SHOWN);
    assert_eq!(laid(&built.bytes, View::Accept), accepted);
    assert_eq!(laid(&built.bytes, View::Reject), original);
    accept(&mut book);
    for options in ALL {
        let built = export(&book, options);
        assert_eq!(laid(&built.bytes, View::Accept), accepted);
        if options.show_edits {
            assert_eq!(laid(&built.bytes, View::Reject), original);
        }
    }
    // 采纳以后编辑自己又动了一个字：还是拒绝。
    let at = book.find("留");
    book.replace(at, "行", "成");
    for options in ALL {
        assert!(book.build(options).is_err());
    }
}

/// 一个字也没有的脚注：导入没有段可以给它，稿件里不记它的注号。编辑没有动过它，导出就不能把它删了。
#[test]
fn a_note_without_a_word_keeps_its_number() {
    let mark = "<w:r><w:footnoteRef/></w:r>";
    let notes: String = [(2, ""), (3, "有字。"), (4, "")]
        .map(|(id, words)| {
            let inner = match words {
                "" => mark.to_string(),
                words => mark.to_string() + &run(words),
            };
            format!("<w:footnote w:id=\"{id}\">{}</w:footnote>", para(&inner))
        })
        .concat();
    let body = [
        plain("首段。"),
        para(&(run("潮水") + &note(2) + &run("来了，又") + &note(3) + &run("退了。"))),
        plain("灯塔。"),
        table(&[
            plain("船名"),
            para(&(run("乙格") + &note(4) + &del(1, "甲", "旧") + &run("号"))),
        ]),
        plain("末段。"),
    ];
    let fresh = || open(&body, &[("footnotes", &notes)], AsMarks);
    assert_eq!(fresh().paragraphs[1].anchors.len(), 1);
    let original = laid(&fresh().original, View::Reject);
    let (head, tide, lamp) = ("首段。", "潮水[2]来了，又[3]退了。", "灯塔。");
    type Change = fn(&mut Book);
    let cases: [(Change, &[&str]); 9] = [
        (|_| (), &[head, tide, lamp]),
        (
            |book| book.replace(1, "水来", "水真的来"),
            &[head, "潮水[2]真的来了，又[3]退了。", lamp],
        ),
        (
            |book| _ = book.split(1, "来了"),
            &[head, "潮水[2]", "来了，又[3]退了。", lamp],
        ),
        (
            |book| _ = book.split(1, "水"),
            &[head, "潮", "水[2]来了，又[3]退了。", lamp],
        ),
        (
            |book| book.merge(0),
            &["首段。潮水[2]来了，又[3]退了。", lamp],
        ),
        (
            |book| book.insert(2, "新添的潮水来了。"),
            &[head, tide, "新添的潮水来了。", lamp],
        ),
        (|book| book.remove(1), &[head, lamp]),
        // 注号夹在换掉的字中间，还是留在那里。
        (
            |book| book.replace(1, "潮水来了，", ""),
            &[head, "[2]又[3]退了。", lamp],
        ),
        (|book| book.shift(1, 2), &[head, lamp, tide]),
    ];
    for (change, words) in cases {
        for taken in [false, true] {
            let mut book = fresh();
            change(&mut book);
            if taken {
                accept(&mut book);
            }
            for options in ALL {
                let built = export(&book, options);
                let cell = match taken || options.suggestions {
                    true => "乙格[4]号",
                    false => "乙格[4]旧号",
                };
                let wanted = [words, &["船名", cell, "末段。"]].concat();
                assert_eq!(laid(&built.bytes, View::Accept), wanted, "{options:?}");
                if options.show_edits {
                    assert_eq!(laid(&built.bytes, View::Reject), original);
                }
            }
        }
    }
    // 作者的删除并进正文的那种导入，一样。
    let book = open(&body, &[("footnotes", &notes)], IntoText);
    for options in ALL {
        let built = export(&book, options);
        let wanted = [head, tide, lamp, "船名", "乙格[4]号", "末段。"];
        assert_eq!(laid(&built.bytes, View::Accept), wanted);
    }
}

fn check_single_char_note(body: &[String], change: fn(&mut Book), expected: [&str; 2]) {
    let mark = para("<w:r><w:footnoteRef/></w:r>");
    let notes = format!("<w:footnote w:id=\"2\">{mark}</w:footnote>");
    let mut book = open(body, &[("footnotes", &notes)], IntoText);
    change(&mut book);
    for options in ALL {
        let built = export(&book, options);
        assert!(built.lost.is_empty(), "{options:?}");
        let mut found = laid(&built.bytes, View::Accept);
        if options.show_edits {
            for line in &mut found {
                *line = line.replace("[3]", "[2]");
            }
            assert_eq!(
                laid(&built.bytes, View::Reject),
                laid(&book.original, View::Reject)
            );
        }
        assert_eq!(found, expected, "{options:?}");
    }
}

#[test]
fn single_char_split_moves_with_its_wordless_note() {
    let body = [para(&(run("甲乙") + &note(2)))];
    check_single_char_note(
        &body,
        |book| {
            let rear = book.split(0, "乙");
            book.shift(rear, 0);
        },
        ["乙[2]", "甲"],
    );
}

#[test]
fn single_char_merge_keeps_its_wordless_note() {
    let body = [plain("甲"), plain("乙"), para(&(run("丙") + &note(2)))];
    check_single_char_note(
        &body,
        |book| {
            book.shift(2, 1);
            book.merge(0);
        },
        ["甲丙[2]", "乙"],
    );
}

/// 没有字的注，连做几步以后注号还跟着原来的字。每一例第一段里有一个，第三段里有一个。
#[test]
fn a_wordless_note_follows_its_words_through_several_steps() {
    let notes: String = [2, 3]
        .map(|id| {
            let mark = para("<w:r><w:footnoteRef/></w:r>");
            format!("<w:footnote w:id=\"{id}\">{mark}</w:footnote>")
        })
        .concat();
    let body = [
        plain("首段。"),
        para(&(run("潮水记得") + &note(2) + &run("每一条船。"))),
        plain("雾散得很慢。"),
        para(&(run("灯塔建于光绪") + &note(3) + &run("年间，至今还亮着。"))),
        plain("末段。"),
    ];
    let (tide, fog) = ("潮水记得[2]每一条船。", "雾散得很慢。");
    let (head, tail) = ("首段。", "末段。");
    let lamp = "灯塔建于光绪[3]年间，至今还亮着。";
    type Change = fn(&mut Book);
    let cases: [(Change, &[&str]); 12] = [
        // 中间一段挪走，前后并起来：挪到后面、前面；并起来以后又改了字。
        (
            |book| {
                book.shift(2, 3);
                book.merge(1);
            },
            &[
                head,
                "潮水记得[2]每一条船。灯塔建于光绪[3]年间，至今还亮着。",
                fog,
                tail,
            ],
        ),
        (
            |book| {
                book.shift(2, 0);
                book.merge(2);
                book.replace(2, "每一条", "所有的");
                book.replace(2, "至今", "今天");
            },
            &[
                fog,
                head,
                "潮水记得[2]所有的船。灯塔建于光绪[3]年间，今天还亮着。",
                tail,
            ],
        ),
        // 并给后一段，留的是后一段的号。
        (
            |book| {
                book.shift(2, 3);
                let rear = book.paragraphs[2].id;
                book.merge(1);
                book.paragraphs[1].id = rear;
            },
            &[
                head,
                "潮水记得[2]每一条船。灯塔建于光绪[3]年间，至今还亮着。",
                fog,
                tail,
            ],
        ),
        // 拆开，挪走带注号的后半段、前半段。
        (
            |book| {
                let rear = book.split(3, "建于");
                book.shift(rear, 0);
            },
            &[
                "建于光绪[3]年间，至今还亮着。",
                head,
                tide,
                fog,
                "灯塔",
                tail,
            ],
        ),
        (
            |book| {
                book.split(3, "年间");
                book.shift(3, 0);
            },
            &[
                "灯塔建于光绪[3]",
                head,
                tide,
                fog,
                "年间，至今还亮着。",
                tail,
            ],
        ),
        // 拆开以后留号的是后半段，前半段算新的。
        (
            |book| {
                let rear = book.split(3, "至今");
                let (one, two) = (book.paragraphs[3].id, book.paragraphs[rear].id);
                (book.paragraphs[3].id, book.paragraphs[rear].id) = (two, one);
                book.shift(rear, 0);
            },
            &[
                "至今还亮着。",
                head,
                tide,
                fog,
                "灯塔建于光绪[3]年间，",
                tail,
            ],
        ),
        // 拆开，后半段挪走再并进别的段。
        (
            |book| {
                let rear = book.split(3, "建于");
                book.shift(rear, 1);
                book.merge(0);
            },
            &[
                "首段。建于光绪[3]年间，至今还亮着。",
                tide,
                fog,
                "灯塔",
                tail,
            ],
        ),
        // 拆成三截，中间一截挪走，剩下两截并回去。
        (
            |book| {
                book.split(3, "年间");
                book.split(3, "建于");
                book.shift(4, 1);
                book.merge(4);
            },
            &[
                head,
                "建于光绪[3]",
                tide,
                fog,
                "灯塔年间，至今还亮着。",
                tail,
            ],
        ),
        // 两段都删了头尾，再并起来。
        (
            |book| {
                book.replace(1, "潮水", "");
                book.replace(3, "，至今还亮着。", "");
                book.shift(2, 3);
                book.merge(1);
            },
            &[head, "记得[2]每一条船。灯塔建于光绪[3]年间", fog, tail],
        ),
        // 旁边的字换掉了，别处又没有它的字：留在原来那一段里。
        (
            |book| book.replace(3, "建于光绪年间，", "，"),
            &[head, tide, fog, "灯塔[3]，至今还亮着。", tail],
        ),
        // 整段删了，别处碰巧有一两个字一样，不算它的。
        (
            |book| {
                book.remove(3);
                book.replace(2, "很慢", "年间最慢");
            },
            &[head, tide, "雾散得年间最慢。", tail],
        ),
        // 头一段删了。
        (
            |book| {
                book.remove(0);
                book.remove(0);
            },
            &[fog, lamp, tail],
        ),
    ];
    for choice in [IntoText, AsMarks] {
        for (nth, (change, words)) in cases.iter().enumerate() {
            let mut book = open(&body, &[("footnotes", &notes)], choice);
            change(&mut book);
            for options in ALL {
                let built = export(&book, options);
                let back = laid(&built.bytes, View::Accept);
                // 记修订的，挪过的一条注另有一条自己的，号不一样。
                let known = |line: &String| match options.show_edits {
                    true => line.replace("[4]", "[2]").replace("[5]", "[3]"),
                    false => line.clone(),
                };
                let found: Vec<String> = back.iter().map(known).collect();
                let bare = |line: &str| line.replace("[2]", "[]").replace("[3]", "[]");
                match options.show_edits {
                    true => {
                        let found: Vec<String> = found.iter().map(|one| bare(one)).collect();
                        let words: Vec<String> = words.iter().map(|one| bare(one)).collect();
                        assert_eq!(found, words, "{nth} {options:?}");
                        let original = laid(&book.original, View::Reject);
                        assert_eq!(laid(&built.bytes, View::Reject), original);
                    }
                    false => assert_eq!(found, *words, "{nth} {options:?}"),
                }
                // 没地方放的列出来；记修订的还在删掉的字里，不算没了。
                let missing = 2 - words.concat().matches('[').count();
                let gone = if options.show_edits { 0 } else { missing };
                assert_eq!(built.lost.len(), gone, "{nth} {options:?}");
                if gone > 0 {
                    assert_eq!(built.lost[0].author, "");
                    assert!(built.lost[0].body.contains("脚注"));
                }
            }
        }
    }
}

/// 一个字母带两个符号，头一个和字母合得上，后一个合不上。
#[test]
fn a_letter_with_two_marks_of_which_one_joins_goes_out() {
    let (one, two) = ("e\u{301}\u{325}", "a\u{301}\u{301}");
    let field = |kind: &str| format!("<w:fldChar w:fldCharType=\"{kind}\"/>");
    let body = [
        plain(&format!("读作{one}和{two}，也读u\u{308}\u{30c}。")),
        // 收尾的域和后面的字在同一个 run 里。
        para(&format!(
            "<w:r>{}<w:instrText>PAGE</w:instrText>{}<w:t>七</w:t>{}<w:t>页{one}止</w:t></w:r>",
            field("begin"),
            field("separate"),
            field("end")
        )),
        plain(&format!("{two}是拼写。")),
    ];
    for choice in [IntoText, AsMarks] {
        let fresh = || open(&body, &[], choice);
        let original = laid(&fresh().original, View::Accept);
        let changes: [(&str, &str); 5] = [
            ("和", "跟"),
            ("é\u{325}", "e"),
            ("á\u{301}，", "a，"),
            ("页", "章"),
            ("是拼写", "是另一种拼写"),
        ];
        for (old, new) in [("", "")].into_iter().chain(changes) {
            let mut book = fresh();
            let at = book.find(old);
            if !old.is_empty() {
                book.replace(at, old, new);
            }
            let raw = |text: &str| text.replace('é', "e\u{301}").replace('á', "a\u{301}");
            for options in ALL {
                let built = export(&book, options);
                let mut wanted = original.clone();
                wanted[at] = wanted[at].replacen(&raw(old), new, 1);
                assert_eq!(laid(&built.bytes, View::Accept), wanted, "{old}");
                if options.show_edits {
                    assert_eq!(laid(&built.bytes, View::Reject), original);
                }
            }
        }
    }
}

#[test]
fn a_comment_that_went_with_its_words_is_reported() {
    let texts = comments(&[(1, "甲", "多高？")]);
    let body = [
        para(&format!("{}{}", noted(1, &run("灯塔")), run("很高。"))),
        plain("末段。"),
    ];
    let said = |built: &Built| part(built, "word/comments.xml").contains("多高");
    let shown = |choice| {
        let mut book = open(&body, &[("comments", &texts)], choice);
        book.replace(0, "灯塔", "");
        book
    };
    // 并入正文的稿子里这条批注没有标记，只能说它写了什么。
    let book = shown(IntoText);
    let built = export(&book, HIDDEN);
    let lost = Lost {
        author: "甲".into(),
        body: "多高？".into(),
    };
    assert_eq!(
        (built.lost, said(&export(&book, SHOWN))),
        (vec![lost], true)
    );
    let mut book = shown(AsMarks);
    let mark = &mut book.marks[0];
    (mark.placed, mark.start, mark.end) = (true, 0, 0);
    let built = export(&book, HIDDEN);
    assert!(said(&built) || built.left_out.len() == 1);
    assert!(built.lost.is_empty());
}

#[test]
fn a_long_stretch_deleted_costs_no_more_than_its_length() {
    let count = 20_000;
    let body: String = (0..count + 2)
        .map(|at| plain(&format!("第{at}段潮水记得。")))
        .collect();
    let mut book = open(&[body], &[], IntoText);
    let kept = [0, book.paragraphs.len() - 1].map(|at| book.paragraphs[at].clone());
    book.paragraphs = kept.into();
    let start = Instant::now();
    let built = book.export(SHOWN);
    assert!(
        start.elapsed() < Duration::from_secs(15),
        "{:?}",
        start.elapsed()
    );
    assert_eq!(laid(&built.bytes, View::Accept).len(), 2);
}

#[test]
fn copied_numbering_records_do_not_share_a_number() {
    // 自动编号是作者用修订加的，记录写在段落格式里。
    let numbered = |id: u32, more: &str, words: &str| {
        para(&format!(
            "<w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/><w:ins w:id=\"{id}\" {}/></w:numPr>{more}</w:pPr>{}",
            by("甲"),
            run(words)
        ))
    };
    let body = [
        numbered(1, "", "潮水记得船。"),
        numbered(2, "<w:outlineLvl w:val=\"0\"/>", "灯塔。"),
        plain("末段。"),
    ];
    for choice in [IntoText, AsMarks] {
        for options in ALL {
            // 正文改成标题，标题改成正文（格式照旁边的正文段）。
            let mut book = open(&body, &[], choice);
            book.paragraphs[0].level = 2;
            export(&book, options);
            let mut book = open(&body, &[], choice);
            book.paragraphs[1].level = 0;
            export(&book, options);
            book.split(0, "记得");
            export(&book, options);
        }
    }
}

/// 改的地方和旁边的字一样：动的是前一份还是后一份，文字上分不出来。批注圈哪一份都说得过去，
/// 不能因为这个不导。
#[test]
fn a_comment_beside_words_written_twice_may_circle_either() {
    let texts = comments(&[(1, "甲", "哪一年？")]);
    let twice = |book: &mut Book| book.replace(0, "船。", "船，潮水记得每一条船。");
    let first = |book: &mut Book| book.replace(0, "灯条了", "灯");
    type Change = fn(&mut Book);
    let cases: [([String; 4], Change, &str); 2] = [
        (
            [
                String::new(),
                run("潮水"),
                run("记得每一条船。"),
                String::new(),
            ],
            twice,
            "潮水记得每一条船，潮水记得每一条船。",
        ),
        // 删的是图前面的那一份。
        (
            [
                run("慢慢"),
                run("灯条"),
                run("了") + &image(7),
                run("条了灯条。"),
            ],
            first,
            "慢慢灯[rI7]条了灯条。",
        ),
    ];
    for ([before, noted_words, middle, after], change, words) in cases {
        let line = before + &noted(1, &noted_words) + &middle + &after;
        let body = [para(&line), plain("末段。")];
        for choice in [IntoText, AsMarks] {
            for options in [SHOWN, HIDDEN] {
                let mut book = open(&body, &[("comments", &texts)], choice);
                change(&mut book);
                let line = laid(&export(&book, options).bytes, View::Accept)[0].clone();
                let marks = ["‹1", "1›", "^1"];
                for mark in marks {
                    assert_eq!(line.matches(mark).count(), 1, "{line}");
                }
                let bare = marks.iter().fold(line, |line, mark| line.replace(mark, ""));
                assert_eq!(bare, words);
            }
        }
    }
}

/// 原件的修订和书签有的用小号、有的用大号，中间只空着几个：新写的修订不和哪一个撞上。
#[test]
fn new_numbers_step_around_the_ones_on_both_sides() {
    let edge = 0x1000_0000;
    let mark = |id: u32| {
        format!("<w:bookmarkStart w:id=\"{id}\" w:name=\"签{id}\"/><w:bookmarkEnd w:id=\"{id}\"/>")
    };
    let body = [
        para(&(run("潮水") + &ins(edge - 1, "甲", &run("总")) + &run("记得每一条船。"))),
        para(&(run("灯塔") + &ins(edge, "甲", &run("还")) + &mark(edge + 2) + &run("亮着。"))),
        para(&(run("雾散") + &ins(edge + 1, "乙", &run("得")) + &run("很慢。"))),
        plain("末段。"),
    ];
    for choice in [IntoText, AsMarks] {
        let mut book = open(&body, &[], choice);
        for (at, old, new) in [
            (0, "每一条", "所有的"),
            (1, "亮", "没亮"),
            (2, "很慢", "慢"),
        ] {
            book.replace(at, old, new);
        }
        book.shift(3, 0);
        let built = export(&book, SHOWN);
        let part = reader::parse(part(&built, BODY).as_bytes());
        let mut ids: Vec<&str> = ["w:ins", "w:del", "w:bookmarkStart"]
            .iter()
            .flat_map(|name| part.every(name))
            .map(|one| one.attr("w:id").unwrap())
            .collect();
        let count = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), count);
        assert!(count > 6);
    }
}

/// 段首很短的一截拆出来挪走，注号都留在后面：批注跟着那一截，不因为注号多就留在原处。
#[test]
fn a_short_first_piece_takes_its_comment_along() {
    let texts = comments(&[(1, "甲", "哪一年？")]);
    let notes = footnotes(&[2, 4]);
    let front = noted(1, &run("是")) + &run("船光了于间条") + &note(2);
    let body = [
        para(&(front + &run("水光绪条雾了年") + &note(4))),
        para(&(image(7) + &run("建慢船间。"))),
        plain("末段。"),
    ];
    for choice in [IntoText, AsMarks] {
        for options in [SHOWN, HIDDEN] {
            let parts = [("comments", &*texts), ("footnotes", &*notes)];
            let mut book = open(&body, &parts, choice);
            book.split(0, "光了");
            book.split(1, "水光");
            book.shift(0, 4);
            let found = laid(&export(&book, options).bytes, View::Accept);
            assert_eq!(found[4], "‹1是1›^1船", "{found:?}");
        }
    }
}

/// 注音只动了一半的，没动的那几个字另写，粗体照它自己原来的：前面有个一样的字也不能拿错。
#[test]
fn half_a_ruby_word_keeps_its_own_bold() {
    let words = format!("{}{}", run("船灯"), bold("船"));
    let ruby = ruby("灯塔").replace(&run("灯塔"), &words);
    let body = para(&format!("{}{ruby}{}", run("那"), run("呢。")));
    let heavy = |book: &Book| {
        let built = check(book, SHOWN).unwrap();
        let all = dressed(&built.bytes, View::Accept).concat();
        all.iter()
            .map(|one| (one.letter, one.bold))
            .collect::<Vec<_>>()
    };
    let wanted = |tail: &str| {
        let plain = |one| (one, false);
        let mut all = vec![plain('那'), plain('塔'), ('船', true)];
        all.extend(tail.chars().map(plain));
        all
    };
    // 后面的字也换了，挨着谁就认不出来了：两个“船”，前一个不粗。直接改字的，留下的是哪一个单看文字
    // 说不准，不在这里考。
    for (tail, new) in [("呢。", None), ("吗？", Some("吗？"))] {
        let mut book = Book::open(docx(&body, &[]), IntoText);
        assert!(book.paragraphs[0].text.contains("船灯船"));
        if let Some(new) = new {
            book.replace(0, "呢。", new);
        }
        book.suggest(0, "船灯", "塔").source = MarkSource::Editor;
        assert_eq!(heavy(&book), wanted(tail), "{tail}");
    }
    let mut book = Book::open(docx(&body, &[]), IntoText);
    book.replace(0, "船灯", "塔");
    assert_eq!(heavy(&book), wanted("呢。"));
}
