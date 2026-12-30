//! 建议、批注、原作者的修订和批注，和导出账。

use ai7_docx::{
    export::{Built, ExportOptions, LeftOut, Reply, comment_digest},
    import::{self, Exported, RevisionChoice},
};
use ai7_protocol::ops::{
    manuscript::Part,
    marks::{MarkKind, MarkSource, MarkState, ModelTier},
};

use super::{
    AT, Book,
    make::{docx, para, plain, run},
    places::{HIDDEN, SHOWN, footnotes, note, open},
    reader::{self, View},
    sample,
};

const BODY: &str = "word/document.xml";
const REVISED: &str = "tests/fixtures09/word/revised.docx";

fn xml(bytes: &[u8], part: &str) -> String {
    reader::unzip(bytes)
        .get(part)
        .map_or_else(String::new, |one| String::from_utf8(one.clone()).unwrap())
}

/// 每条批注的署名和全文。
fn comments(bytes: &[u8]) -> Vec<(String, String)> {
    let Some(part) = reader::unzip(bytes).remove("word/comments.xml") else {
        return Vec::new();
    };
    reader::parse(&part)
        .every("w:comment")
        .into_iter()
        .map(|one| {
            let mut text = String::new();
            for piece in one.every("w:t") {
                text.push_str(&piece.text);
            }
            (one.attr("w:author").unwrap().to_string(), text)
        })
        .collect()
}

/// 每条批注圈住的字：开头记号到结尾记号之间。
fn covered(bytes: &[u8], id: u32) -> String {
    let body = xml(bytes, BODY);
    let start = body
        .find(&format!("<w:commentRangeStart w:id=\"{id}\"/>"))
        .unwrap();
    let end = body
        .find(&format!("<w:commentRangeEnd w:id=\"{id}\"/>"))
        .unwrap();
    let inner = format!("<w:p xmlns:w=\"w\">{}</w:p>", balanced(&body[start..end]));
    reader::paragraphs(
        &reader::parse(format!("<w:body>{inner}</w:body>").as_bytes()),
        View::Accept,
    )
    .concat()
}

/// 只留下字，好单独读一截。
fn balanced(piece: &str) -> String {
    piece
        .split("<w:t xml:space=\"preserve\">")
        .skip(1)
        .map(|one| format!("<w:r><w:t>{}</w:t></w:r>", &one[..one.find('<').unwrap()]))
        .collect()
}

fn ledger_rows(built: &Built) -> Vec<Exported> {
    built
        .ledger
        .iter()
        .filter_map(|one| one.comment.as_ref())
        .map(|one| Exported {
            number: Some(one.number),
            para_id: Some(one.hex()),
            durable_id: Some(one.hex()),
            signed_by: Some(one.signed_by.clone()),
            digest: one.digest.clone(),
        })
        .collect()
}

/// 编辑在一条没有说明的建议下面写了回复：回复要有批注可挂，不能悄悄不见。
#[test]
fn a_reply_to_a_suggestion_without_a_word_of_why_goes_out() {
    let mut book = book();
    book.suggest(0, "潮水", "海潮").replies = vec![ai7_docx::export::Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "编辑".into(),
        body: "作者电话里同意了。".into(),
        at: super::AT,
    }];
    book.suggest(1, "灯塔", "塔");
    let built = book.export(ExportOptions::default());
    reader::sound(&built.bytes);
    assert_eq!((built.suggestions, built.comments), (2, 2));
    let written = comments(&built.bytes);
    let found = |one: &&(String, String)| one.1.starts_with("作者电话里同意了。");
    assert_eq!(written.iter().filter(found).count(), 1, "{written:?}");
}

fn book() -> Book {
    let body = [plain("潮水记得每一条船。"), plain("灯塔建于光绪年间。")].concat();
    Book::open(docx(&body, &[]), RevisionChoice::IntoText)
}

#[test]
fn suggestions_and_comments_at_both_ends_and_the_ledger_that_finds_them_again() {
    let mut book = book();
    book.suggest(0, "潮水", "海潮").body = Some("前后要统一。".into());
    book.suggest(0, "船。", "渔船。");
    let note = book.comment(1, "灯塔建于光绪年间。", "请核实");
    note.replies.push(ai7_docx::export::Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "编辑".into(),
        body: "已核。".into(),
        at: super::AT,
    });
    book.comment(1, "灯塔", "请核实");
    let built = book.export(ExportOptions::default());
    reader::sound(&built.bytes);
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Accept),
        ["海潮记得每一条渔船。", "灯塔建于光绪年间。"]
    );
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Reject),
        reader::read(&book.original, BODY, View::Reject)
    );
    assert!(xml(&built.bytes, BODY).contains("w:author=\"AI7（高档模型）\""));
    assert_eq!((built.suggestions, built.comments, built.edits), (2, 4, 0));

    let written = comments(&built.bytes);
    assert_eq!(written.len(), 4);
    let mut codes: Vec<String> = written
        .iter()
        .map(|one| one.1[one.1.find('〔').unwrap()..].to_string())
        .collect();
    codes.sort();
    codes.dedup();
    assert_eq!(codes.len(), 4, "短号不重复：{written:?}");

    // 账里每条批注的号、署名、摘要都和文件里的对得上。
    assert_eq!(built.ledger.len(), 5);
    for row in built.ledger.iter().filter_map(|one| one.comment.as_ref()) {
        let found = written
            .iter()
            .find(|one| one.1.ends_with(&format!("〔{}〕", row.code)))
            .unwrap();
        assert_eq!(found.0, row.signed_by);
        assert_eq!(comment_digest(&found.1), row.digest);
        assert!(row.number >= 0x1000_0000 && row.number < 0x7FFF_FFFF);
    }
    let first = &built.ledger[0];
    assert_eq!(
        (first.removed.as_deref(), first.inserted.as_deref()),
        (Some("潮水"), Some("海潮"))
    );
    assert_eq!(
        (first.before.as_str(), first.after.as_str()),
        ("", "记得每一条船。")
    );
    let number = first.comment.as_ref().unwrap().number;
    assert_eq!(covered(&built.bytes, number), "海潮");

    // 导回来认得出是自己导出去的。
    let mut preview = import::open("返稿.docx", &built.bytes).unwrap();
    preview.mark_own(&ledger_rows(&built), |_| false, comment_digest);
    assert_eq!(preview.summary(super::book_id()).own_comments, 4);
}

#[test]
fn overlapping_suggestions_do_not_both_become_revisions() {
    let mut book = book();
    book.suggest(0, "记得每一条", "记着每条");
    let second = book.suggest(0, "每一条船", "每艘船").id;
    let built = book.export(ExportOptions::default());
    assert_eq!(built.left_out, [(second, LeftOut::AsComment)]);
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Accept)[0],
        "潮水记着每条船。"
    );
    assert!(
        comments(&built.bytes)[0]
            .1
            .starts_with("建议改为“每艘船”。")
    );

    let built = book.export(ExportOptions {
        comments: false,
        ..Default::default()
    });
    assert_eq!(built.left_out, [(second, LeftOut::Overlapping)]);
    assert!(comments(&built.bytes).is_empty());
}

#[test]
fn settled_suggestions_highlights_and_notes_stay_home_unless_asked() {
    let mut book = book();
    book.suggest(0, "潮水", "海潮").state = MarkState::Rejected;
    book.mark(MarkKind::Highlight, 0, "记得");
    book.mark(MarkKind::Note, 1, "光绪").body = Some("自己看的".into());
    let built = book.export(ExportOptions::default());
    assert!(comments(&built.bytes).is_empty() && built.ledger.is_empty());
    let built = book.export(ExportOptions {
        notes: true,
        ..Default::default()
    });
    assert!(
        comments(&built.bytes)[0]
            .1
            .starts_with("备注：自己看的〔1〕")
    );
}

#[test]
fn editing_without_showing_edits_writes_the_words_directly() {
    let mut book = book();
    book.replace(0, "每一条", "每条");
    book.suggest(1, "光绪", "同治");
    let built = book.export(ExportOptions {
        show_edits: false,
        ..Default::default()
    });
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Reject),
        book.texts(Part::Body)
    );
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Accept)[1],
        "灯塔建于同治年间。"
    );
    assert_eq!(built.edits, 0);
}

/// 净稿里任何部件都不留修订和批注的痕迹。
fn no_traces(bytes: &[u8]) {
    for (name, content) in reader::unzip(bytes) {
        assert!(
            !name.contains("comments") && !name.contains("people"),
            "{name}"
        );
        if !name.ends_with(".xml") && !name.ends_with(".rels") {
            continue;
        }
        let text = String::from_utf8(content).unwrap();
        for trace in [
            "<w:ins ",
            "<w:ins/>",
            "<w:del ",
            "<w:del/>",
            "<w:moveFrom",
            "<w:moveTo",
            "Change ",
            "w:comment",
            "delText",
            "comments",
        ] {
            assert!(!text.contains(trace), "{name} 里有 {trace}");
        }
    }
}

#[test]
fn a_clean_copy_has_no_trace_under_either_way_of_importing() {
    for choice in super::round_trip::CHOICES {
        let mut book = Book::open(sample(REVISED), choice);
        let at = book.find("雾散得很慢");
        book.replace(at, "很慢", "很快");
        let built = book.export(ExportOptions::CLEAN);
        reader::sound(&built.bytes);
        no_traces(&built.bytes);
        let mut wanted = book.texts(Part::Body);
        // 只有图的段落和空段不算。
        wanted.retain(|one| !one.is_empty());
        assert_eq!(
            reader::read(&built.bytes, BODY, View::Accept),
            wanted,
            "{choice:?}"
        );
        assert_eq!(
            reader::read(&built.bytes, BODY, View::Reject),
            wanted,
            "{choice:?}"
        );
        // 样式、脚注、图片还在。
        let body = xml(&built.bytes, BODY);
        for kept in [
            "w:val=\"YinWen\"",
            "footnoteReference w:id=\"2\"",
            "r:embed=\"rImage\"",
            "框里的字",
        ] {
            assert!(body.contains(kept), "{choice:?} {kept}");
        }
        let before = reader::unzip(&book.original);
        let after = reader::unzip(&built.bytes);
        for part in [
            "word/styles.xml",
            "word/footnotes.xml",
            "word/media/pixel.png",
            "word/header1.xml",
        ] {
            assert!(before[part] == after[part], "{part}");
        }
    }
}

#[test]
fn author_marks_kept_as_marks_are_answered_one_by_one() {
    let author = "w:author=\"样例作者\" w:date=\"2026-01-01T00:00:00Z\"";
    let body = [
        para(&format!(
            "{}<w:del w:id=\"1\" {author}><w:r><w:delText>表</w:delText></w:r></w:del>\
             <w:ins w:id=\"2\" {author}>{}</w:ins>{}",
            run("他看了看"),
            run("怀表"),
            run("。")
        )),
        para(&format!(
            "{}<w:ins w:id=\"3\" {author}>{}</w:ins>",
            run("他走了"),
            run("很远")
        )),
        para(&format!(
            "<w:commentRangeStart w:id=\"0\"/>{}<w:commentRangeEnd w:id=\"0\"/>\
             <w:r><w:commentReference w:id=\"0\"/></w:r>",
            run("雾很大。")
        )),
    ]
    .concat();
    let comment = format!(
        "<w:comment w:id=\"0\" {author}>{}</w:comment>",
        plain("写得具体些。")
    );
    let original = docx(&body, &[("comments", &comment)]);
    let mut book = Book::open(original, RevisionChoice::AsMarks);
    assert_eq!(book.marks.len(), 3);

    // 都没处置：一个字节不动。
    let built = book.export(ExportOptions::default());
    assert_eq!(xml(&built.bytes, BODY), xml(&book.original, BODY));
    assert_eq!(built.suggestions, 2);

    // 接受第一条，拒绝第二条，回复批注。
    book.replace(0, "表", "怀表");
    book.marks[0].state = MarkState::Accepted;
    book.marks[1].state = MarkState::Rejected;
    book.marks[2].replies.push(ai7_docx::export::Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "编辑".into(),
        body: "改过了。".into(),
        at: super::AT,
    });
    book.marks[2].state = MarkState::Resolved;
    let built = book.export(ExportOptions::default());
    reader::sound(&built.bytes);
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Accept),
        ["他看了看怀表。", "他走了", "雾很大。"]
    );
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Reject),
        ["他看了看表。", "他走了", "雾很大。"]
    );
    assert!(!xml(&built.bytes, BODY).contains("很远"));
    let written = comments(&built.bytes);
    assert_eq!(written.len(), 2);
    assert_eq!(written[0], ("样例作者".into(), "写得具体些。".into()));
    assert!(written[1].1.starts_with("改过了。〔"));
    assert!(xml(&built.bytes, "word/commentsExtended.xml").contains("w15:done=\"1\""));

    // 位置待确认的作者批注：原件里那一条照留。
    book.marks[2].placed = false;
    let built = book.export(ExportOptions::default());
    assert_eq!(comments(&built.bytes).len(), 1);

    // 删掉作者的批注。
    book.marks.pop();
    let built = book.export(ExportOptions::default());
    assert!(comments(&built.bytes).is_empty());
    assert!(!xml(&built.bytes, BODY).contains("w:comment"));

    // 不带建议：作者还没处置的修订也不带。
    let book = Book::open(book.original, RevisionChoice::AsMarks);
    let built = book.export(ExportOptions {
        suggestions: false,
        ..Default::default()
    });
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Accept),
        ["他看了看表。", "他走了", "雾很大。"]
    );
    assert_eq!(comments(&built.bytes).len(), 1);
}

#[test]
fn a_comment_over_two_paragraphs_is_written_once() {
    let mut book = book();
    let group = ai7_protocol::ids::BundleId::random();
    book.comment(0, "船。", "这两句重复。").group = Some(group);
    book.comment(1, "灯塔", "这两句重复。").group = Some(group);
    let built = book.export(ExportOptions::default());
    assert_eq!(comments(&built.bytes).len(), 1);
    let body = xml(&built.bytes, BODY);
    assert_eq!(body.matches("commentRangeStart").count(), 1);
    assert!(body.find("commentRangeStart").unwrap() < body.find("</w:p>").unwrap());
    assert!(body.find("commentRangeEnd").unwrap() > body.find("</w:p>").unwrap());
}

#[test]
fn a_suggestion_around_a_note_number_keeps_the_number() {
    let note = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
    let body = para(&format!("{}{note}{}", run("重修过两次"), run("。")));
    let footnotes = format!("<w:footnote w:id=\"2\">{}</w:footnote>", plain("注文。"));
    let original = docx(&body, &[("footnotes", &footnotes)]);
    let mut book = Book::open(original, RevisionChoice::IntoText);
    book.suggest(0, "两次。", "三回。");
    let built = book.export(ExportOptions::default());
    reader::sound(&built.bytes);
    let written = xml(&built.bytes, BODY);
    let reference = written.find("footnoteReference").unwrap();
    let removed = written[..reference].rfind("<w:del ");
    assert!(
        removed.is_none_or(|at| written[at..reference].contains("</w:del>")),
        "{written}"
    );
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Accept),
        ["重修过三回。"]
    );
    assert_eq!(
        reader::read(&built.bytes, BODY, View::Reject),
        ["重修过两次。"]
    );
}

/// 写进文件的东西换了一样，导出号就换：字数、时间都没变也一样。
#[test]
fn the_export_number_follows_every_word_that_goes_out() {
    let notes = footnotes(&[2]);
    let body = [
        para(&format!("{}{}", run("潮水记得船。"), note(2))),
        plain("末段。"),
    ];
    let parts = [("footnotes", &*notes)];
    let mut book = open(&body, &parts, RevisionChoice::AsMarks);
    book.comment(0, "潮水", "多高").replies = vec![Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: "编辑".into(),
        body: "同意改".into(),
        at: AT,
    }];
    book.suggest(0, "记得", "认得").body = Some("别字".into());
    let number = |book: &Book| book.export(SHOWN).number;
    let first = number(&book);
    assert_eq!(first, number(&book));
    type Way = (&'static str, fn(&mut Book));
    let ways: [Way; 9] = [
        ("回复的话", |book| {
            book.marks[0].replies[0].body = "不同意".into()
        }),
        ("回复的署名", |book| {
            book.marks[0].replies[0].author = "乙方".into()
        }),
        ("回复的时间", |book| book.marks[0].replies[0].at += 60),
        ("批注的话", |book| {
            book.marks[0].body = Some("多低".into())
        }),
        ("建议的字", |book| {
            book.marks[1].replacement = Some("晓得".into())
        }),
        ("建议的说明", |book| {
            book.marks[1].body = Some("错字".into())
        }),
        ("署名", |book| {
            book.marks[1].source = MarkSource::Model {
                name: "自拟".into(),
                tier: Some(ModelTier::Low),
            };
        }),
        ("标记的时间", |book| book.marks[1].at += 60),
        ("注号的位置", |book| {
            book.paragraphs[0].anchors[0].at = 2
        }),
    ];
    for (what, change) in ways {
        let mut other = open(&body, &parts, RevisionChoice::AsMarks);
        other.paragraphs = book.paragraphs.clone();
        other.origins = book.origins.clone();
        other.marks = book.marks.clone();
        change(&mut other);
        assert_ne!(first, number(&other), "{what}");
    }
}

/// 每条批注写了什么（AI7 写的末尾另有短号，不看），和它在回复关系表里解决了没有。
fn settled(bytes: &[u8]) -> Vec<(String, Option<bool>)> {
    let threads = reader::parse(&reader::unzip(bytes)["word/commentsExtended.xml"]);
    let part = reader::parse(&reader::unzip(bytes)["word/comments.xml"]);
    let one = |one: &reader::Node| {
        let paragraphs = one.every("w:p");
        let id = paragraphs.last().unwrap().attr("w14:paraId").unwrap();
        // 前缀可以是别的，看冒号后面的。
        let get = |one: &reader::Node, name: &str| {
            let mut all = one.attrs.iter();
            let found = all.find(|one| one.0.rsplit(':').next() == Some(name));
            found.map(|one| one.1.clone())
        };
        let mut mine = threads
            .kids
            .iter()
            .filter(|one| get(one, "paraId").as_deref() == Some(id));
        let done = mine.next().and_then(|one| get(one, "done"));
        assert!(mine.next().is_none(), "一条批注记了两遍");
        let text = one.every("w:t")[0].text.clone();
        let end = text.find(['。', '？']).unwrap() + "。".len();
        (text[..end].to_string(), done.map(|one| one == "1"))
    };
    part.every("w:comment").into_iter().map(one).collect()
}

fn resolve(book: &mut Book, body: &str, state: MarkState) {
    let mark = book.marks.iter_mut();
    let mut mark = mark.filter(|one| one.body.as_ref().is_some_and(|one| one.starts_with(body)));
    mark.next().unwrap().state = state;
}

/// AI7 导出的文件换一台电脑接着改：里面 AI7 写的批注标了已解决、又重新打开，每次导出的部件都读得通。
#[test]
fn comments_from_an_exported_file_can_be_resolved_and_reopened() {
    let body = [plain("潮水记得每一条船。"), plain("灯塔建于光绪年间。")];
    for options in [SHOWN, HIDDEN] {
        for choice in [RevisionChoice::AsMarks, RevisionChoice::IntoText] {
            let mut book = open(&body, &[], choice);
            book.comment(0, "潮水", "请核实。");
            book.comment(1, "灯塔", "哪一座？");
            let mut last = book.export(options).bytes;
            reader::sound(&last);
            for (state, done) in [(MarkState::Resolved, true), (MarkState::Open, false)] {
                let mut book = Book::open(last, RevisionChoice::AsMarks);
                resolve(&mut book, "请核实。", state);
                let built = book.export(options);
                reader::sound(&built.bytes);
                reader::lawful(&built.bytes);
                assert_eq!(
                    settled(&built.bytes),
                    [
                        ("请核实。".to_string(), Some(done)),
                        ("哪一座？".to_string(), Some(false)),
                    ],
                    "{options:?} {choice:?}"
                );
                last = built.bytes;
            }
        }
    }
}

/// 原件没有回复关系表，十来条批注都标了已解决：同一份稿子再导一次，一个字节也不差。
/// 断电以后靠字节全等认出已经写好的那一份。
#[test]
fn resolving_many_comments_writes_the_same_bytes_every_time() {
    let word = "http://schemas.microsoft.com/office/word/2010/wordml";
    let noted = |id: usize| {
        para(&format!(
            "<w:commentRangeStart w:id=\"{id}\"/>{}<w:commentRangeEnd w:id=\"{id}\"/>\
             <w:r><w:commentReference w:id=\"{id}\"/></w:r>",
            run("潮水")
        ))
    };
    let comment = |id: usize| {
        format!(
            "<w:comment w:id=\"{id}\" w:author=\"甲\"><w:p xmlns:w14=\"{word}\" \
             w14:paraId=\"0000{:02X}0A\">{}</w:p></w:comment>",
            id * 37 % 251,
            run(&format!("请核实第{id}处。"))
        )
    };
    let body: Vec<String> = (0..12).map(noted).collect();
    let comments: String = (0..12).map(comment).collect();
    let mut book = open(&body, &[("comments", &comments)], RevisionChoice::AsMarks);
    for mark in &mut book.marks {
        mark.state = MarkState::Resolved;
    }
    for options in [SHOWN, HIDDEN] {
        let [one, two] = [(); 2].map(|()| book.export(options).bytes);
        let done = settled(&one);
        assert_eq!(done.len(), 12);
        assert!(done.iter().all(|one| one.1 == Some(true)), "{done:?}");
        assert!(one == two, "两次导出来的不一样");
    }
}

/// 原件的回复关系表用的是别的前缀、别的写法，标已解决照它自己的写。
#[test]
fn a_comment_is_resolved_in_the_words_of_the_original() {
    let word = "http://schemas.microsoft.com/office/word";
    let body = [para(
        "<w:commentRangeStart w:id=\"0\"/><w:r><w:t>潮水</w:t></w:r><w:commentRangeEnd w:id=\"0\"/>\
         <w:r><w:commentReference w:id=\"0\"/></w:r>",
    )];
    let comment = format!(
        "<w:comment w:id=\"0\" w:author=\"甲\"><w:p xmlns:w14=\"{word}/2010/wordml\" \
         w14:paraId=\"0000000A\">{}</w:p></w:comment>",
        run("请核实。")
    );
    let ids = format!(
        "<w16cid:commentId xmlns:w16cid=\"{word}/2016/wordml/cid\" w16cid:paraId=\"0000000A\" \
         w16cid:durableId=\"1000000A\"/>"
    );
    for rest in [
        " w15:done=\"0\"/>",
        " w15:done=\"false\"></w15:commentEx>",
        " w15:done='0'/>",
        "/>",
        "></w15:commentEx>",
    ] {
        for prefix in ["w15", "x15"] {
            let extended = format!(
                "<w15:commentEx xmlns:w15=\"{word}/2012/wordml\" w15:paraId=\"0000000A\"{rest}"
            );
            let extended = extended.replace("w15", prefix);
            let parts = [
                ("comments", &*comment),
                ("commentsExtended", &*extended),
                ("commentsIds", &*ids),
            ];
            let mut book = open(&body, &parts, RevisionChoice::AsMarks);
            resolve(&mut book, "请核实。", MarkState::Resolved);
            for options in [SHOWN, HIDDEN] {
                let built = book.export(options);
                reader::sound(&built.bytes);
                let wanted = [("请核实。".to_string(), Some(true))];
                assert_eq!(settled(&built.bytes), wanted, "{extended}");
                // 编号表里没有“已解决”这回事，原样不动。
                let [before, after] =
                    [&book.original, &built.bytes].map(|bytes| xml(bytes, "word/commentsIds.xml"));
                assert_eq!(before, after);
            }
        }
    }
}
