//! 作者批注里藏着的字：引出来的话里不带，写出去的批注里还藏着。

use std::collections::BTreeMap;

use ai7_docx::{
    export::{Built, Reply, comment_digest},
    import::{
        Exported,
        RevisionChoice::{AsMarks, IntoText},
    },
};
use ai7_protocol::ops::marks::MarkKind;

use super::{
    AT, Book,
    make::{docx, para, plain, run, zipped},
    reader::{self, unzip, whispers},
    returned::{bare, sent},
    veils::{EDITS, PLAIN, SHOWN, STYLES, VEILS, check, dress},
};

/// 引用点。
fn point(id: usize) -> String {
    format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>")
}

/// 圈着 `words` 的头一条批注，后面几条都是它的回复。`said` 是各条的段落里面写什么。
fn thread(words: &str, said: &[String]) -> Vec<u8> {
    let ids = 0..said.len();
    let start = "<w:commentRangeStart w:id=\"0\"/>";
    let body = [
        run("前头"),
        start.into(),
        run(words),
        "<w:commentRangeEnd w:id=\"0\"/>".into(),
        ids.map(point).collect(),
        run("后头"),
    ];
    let comments: String = said
        .iter()
        .enumerate()
        .map(|(id, said)| {
            format!(
                "<w:comment w:id=\"{id}\" w:author=\"作者\" w:date=\"2026-01-01T00:00:00Z\">\
                 <w:p w14:paraId=\"0000000{}\">{said}</w:p></w:comment>",
                id + 1
            )
        })
        .collect();
    let extended: String = (1..=said.len())
        .map(|id| {
            let parent = match id {
                1 => "",
                _ => " w15:paraIdParent=\"00000001\"",
            };
            format!("<w15:commentEx w15:paraId=\"0000000{id}\"{parent} w15:done=\"0\"/>")
        })
        .collect();
    let file = docx(
        &(plain("头一段。") + &para(&body.concat()) + &plain("末段。")),
        &[
            ("comments", &comments),
            ("commentsExtended", &extended),
            ("styles", STYLES),
        ],
    );
    // 段号、回复关系各有自己的命名空间。
    let mut parts = unzip(&file);
    let mut fix = |name: &str, old: &str, new: &str| {
        let part = parts.get_mut(name).unwrap();
        *part = String::from_utf8(part.clone())
            .unwrap()
            .replace(old, new)
            .into_bytes();
    };
    let word = "http://schemas.microsoft.com/office/word";
    fix(
        "word/comments.xml",
        "<w:comments ",
        &format!("<w:comments xmlns:w14=\"{word}/2010/wordml\" "),
    );
    fix(
        "word/commentsExtended.xml",
        "<w:commentsExtended ",
        &format!("<w15:commentsEx xmlns:w15=\"{word}/2012/wordml\" "),
    );
    fix(
        "word/commentsExtended.xml",
        "</w:commentsExtended>",
        "</w15:commentsEx>",
    );
    fix(
        "word/_rels/document.xml.rels",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentsExtended",
        "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
    );
    zipped(&parts)
}

/// 每条批注里的字：看得见的照写，藏着的写成 `[字]`。末尾的短号去掉。
fn said(built: &Built) -> Vec<String> {
    let all = whispers(&built.bytes).into_iter();
    all.map(|one| {
        let show = |one: &reader::Dressed| match one.sight {
            '见' => one.letter.to_string(),
            _ => format!("[{}]", one.letter),
        };
        let all: String = one.iter().map(show).collect();
        bare(&all).to_string()
    })
    .collect()
}

fn lost(built: &Built) -> Vec<&str> {
    built.lost.iter().map(|one| &*one.body).collect()
}

/// 几种藏法，和几种不藏。
fn looks() -> Vec<String> {
    let named = "<w:rStyle w:val=\"Veiled\"/>".to_string();
    VEILS.map(String::from).into_iter().chain([named]).collect()
}

/// 圈着的字删光了，那条批注跟着没了：引出来的话里不带藏着的字，说有几个。
#[test]
fn a_lost_comment_is_told_without_its_hidden_words() {
    for look in looks() {
        let inner = dress("", "这里") + &dress(&look, "密语") + &dress("", "要查");
        let mut book = Book::open(thread("灯塔", &[inner]), IntoText);
        book.replace(1, "灯塔", "");
        for options in [PLAIN, ai7_docx::export::ExportOptions::CLEAN] {
            let built = check(&book, options).unwrap();
            if options == PLAIN {
                let hint = "这里（这里有 2 个字在原稿里是藏着的，没有写出来）要查";
                assert_eq!(lost(&built), [hint], "{look}");
            }
            let all = format!("{:?}", lost(&built));
            assert!(!all.contains('密') && !all.contains('语'), "{all}");
        }
    }
    // 靠批注那一段的样式藏着的，直接写了不藏的。
    let inner = "<w:pPr><w:pStyle w:val=\"Unseen\"/></w:pPr>".to_string()
        + &dress("", "密语")
        + &dress("<w:vanish w:val=\"0\"/>", "明话");
    let mut book = Book::open(thread("灯塔", &[inner]), IntoText);
    book.replace(1, "灯塔", "");
    let built = check(&book, PLAIN).unwrap();
    assert_eq!(
        lost(&built),
        ["（这里有 2 个字在原稿里是藏着的，没有写出来）明话"]
    );
}

/// 引用在别处、那一处没有了的，也一样说。
#[test]
fn a_comment_left_without_its_place_is_told_without_its_hidden_words() {
    let inner = dress("", "这里") + &dress(VEILS[0], "密语");
    let comments =
        format!("<w:comment w:id=\"0\" w:author=\"作者\"><w:p>{inner}</w:p></w:comment>");
    let boxed = format!(
        "<w:r><w:pict><w:txbxContent>{}</w:txbxContent></w:pict></w:r>",
        para(&(run("框里") + &point(0)))
    );
    let body = plain("头一段。") + &para(&(run("前头") + &boxed + &run("后头"))) + &plain("末段。");
    for choice in [IntoText, AsMarks] {
        let mut book = Book::open(docx(&body, &[("comments", &comments)]), choice);
        book.remove(1);
        for options in [EDITS, SHOWN, PLAIN] {
            let built = book.export(options);
            let all = format!("{:?}{:?}", lost(&built), said(&built));
            assert!(!all.contains("这里密"), "{all}");
        }
        let built = book.export(PLAIN);
        if choice == IntoText {
            assert_eq!(
                lost(&built),
                ["这里（这里有 2 个字在原稿里是藏着的，没有写出来）"]
            );
        }
    }
}

/// 编辑改过的作者批注另写一条：留着的字照原来藏着，回复里的也是。
#[test]
fn a_rewritten_comment_keeps_its_hidden_words_hidden() {
    for look in looks() {
        let first = dress("", "这里") + &dress(&look, "密语") + &dress("", "要查");
        let reply = dress(&look, "暗号") + &dress("", "收到");
        let file = thread("灯塔", &[first, reply]);
        let edited = |body: &str| {
            let mut book = Book::open(file.clone(), AsMarks);
            assert_eq!(book.marks[0].body.as_deref(), Some("这里密语要查"));
            book.marks[0].body = Some(body.into());
            check(&book, SHOWN).unwrap()
        };
        for (body, wanted) in [
            ("这里密语要查？", "这里[密][语]要查？"),
            ("密语要查", "[密][语]要查"),
            ("这里语要查", "这里[语]要查"),
            // 前后挪过，照样是那几个字。
            ("要查这里密语", "要查这里[密][语]"),
            ("新添这里密语要查", "新添这里[密][语]要查"),
        ] {
            let built = edited(body);
            assert_eq!(said(&built), [wanted, "[暗][号]收到"], "{look}");
            assert!(built.lost.is_empty(), "{:?}", built.lost);
        }
        // 藏着的字没有了，又打了一样的一个：分不出来，写成藏着，说一声。
        let built = edited("语调不对");
        assert_eq!(said(&built)[0], "[语]调不对");
        assert_eq!(built.lost.len(), 1, "{:?}", built.lost);
        assert!(!built.lost[0].body.contains('语'), "{:?}", built.lost);
        // 藏着的字前后倒过来，也还是藏着。
        let built = edited("这里语密要查");
        assert_eq!(said(&built)[0], "这里[语][密]要查");
        assert_eq!(built.lost.len(), 1, "{:?}", built.lost);
        // 藏着的都去掉了的，剩下的都看得见。
        let built = edited("这里要查。");
        assert_eq!(said(&built)[0], "这里要查。");
        assert!(built.lost.is_empty(), "{:?}", built.lost);
    }
}

/// 没动过的照原件抄；只加了回复的，原来那几条也照抄。
#[test]
fn an_untouched_comment_is_copied_as_it_is() {
    let first = dress("", "这里") + &dress(VEILS[0], "密语");
    let file = thread("灯塔", &[first]);
    for choice in [IntoText, AsMarks] {
        let mut book = Book::open(file.clone(), choice);
        book.replace(1, "后头", "末了");
        if choice == AsMarks {
            book.marks[0].replies.push(Reply {
                author: "编辑".into(),
                body: "密语是什么？".into(),
                at: AT,
            });
        }
        let built = check(&book, SHOWN).unwrap();
        let all = said(&built);
        assert_eq!(all[0], "这里[密][语]");
        assert!(built.lost.is_empty(), "{:?}", built.lost);
        // 编辑自己打的，不是从原件里带来的。
        if choice == AsMarks {
            assert_eq!(all[1], "密语是什么？");
        }
    }
}

/// 从这里导出去的批注，别人在 Word 里藏了几个字又送回来：收回来算编辑自己的，再导出去照样藏着，
/// 改过几个字也是。
#[test]
fn our_own_comment_hidden_in_word_stays_hidden() {
    let mut book = Book::open(docx(&plain("海上有灯塔。"), &[]), AsMarks);
    book.comment(0, "灯塔", "这里密语要查").replies = vec![Reply {
        author: "编辑".into(),
        body: "暗号收到".into(),
        at: AT,
    }];
    let first = book.export(SHOWN);
    let mut parts = unzip(&first.bytes);
    let comments = String::from_utf8(parts["word/comments.xml"].clone()).unwrap();
    let hide = |words: &str| {
        let open = "<w:t xml:space=\"preserve\">";
        format!("</w:t></w:r>{}<w:r>{open}", dress(VEILS[0], words))
    };
    let comments = comments.replace("密语", &hide("密语"));
    let comments = comments.replace("暗号", &hide("暗号"));
    parts.insert("word/comments.xml".into(), comments.into_bytes());
    let bytes = zipped(&parts);
    let ledger: Vec<Exported> = sent(&first)
        .map(|one| Exported {
            digest: one.digest.clone(),
            ..one
        })
        .collect();
    let back = || Book::back(bytes.clone(), AsMarks, &ledger);
    assert!(back().marks.iter().all(|one| one.imported.is_none()));
    let built = check(&back(), SHOWN).unwrap();
    let all = said(&built);
    assert_eq!(all, ["这里[密][语]要查", "[暗][号]收到"]);
    let mut changed = back();
    changed.marks[0].body = Some("这里密语要查？".into());
    let built = check(&changed, SHOWN).unwrap();
    assert_eq!(said(&built), ["这里[密][语]要查？", "[暗][号]收到"]);
    // 并入正文收的，原件里的那几条照抄。
    let into = Book::back(bytes.clone(), IntoText, &ledger);
    let built = check(&into, SHOWN).unwrap();
    assert_eq!(said(&built), all);
    assert_eq!(comment_digest("甲"), comment_digest("甲"));
}

/// 原件里没有藏着的字的，新批注怎么写都看得见。
#[test]
fn ordinary_comments_are_never_hidden() {
    let file = thread("灯塔", &[run("这里要查"), run("收到")]);
    let mut book = Book::open(file, AsMarks);
    book.marks[0].body = Some("这里要查一查".into());
    book.mark(MarkKind::Note, 0, "头一段").body = Some("记着".into());
    let built = check(&book, SHOWN).unwrap();
    assert!(said(&built).iter().all(|one| !one.contains('[')));
    let xml: BTreeMap<_, _> = unzip(&built.bytes);
    let xml = String::from_utf8(xml["word/comments.xml"].clone()).unwrap();
    assert!(!xml.contains("vanish"), "{xml}");
}
