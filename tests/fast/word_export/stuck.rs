//! 好好的稿子曾经导不出来，或者导出来写得不合规矩的几种情形。

use std::time::{Duration, Instant};

use ai7_docx::{
    export::{Built, ExportOptions, Lost},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::ops::marks::{MarkKind, MarkState};

use super::{
    Book,
    make::{para, plain, run},
    places::{
        ALL, BODY, HIDDEN, SHOWN, by, comments, del, export, footnotes, image, ins, named, note,
        noted, open, part,
    },
    reader::{View, laid},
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

fn table(cells: &[String]) -> String {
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
