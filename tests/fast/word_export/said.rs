//! 作者批注里藏着的字：引出来的话里不带，写出去的批注里还藏着。

use std::collections::{BTreeMap, BTreeSet};

use ai7_docx::{
    export::{Built, Reply},
    import::{
        self, Exported, HiddenWhy, ImportIssueKind,
        RevisionChoice::{AsMarks, IntoText},
        old_reply, own_mark, own_reply,
    },
};
use ai7_protocol::{
    ids::{BundleId, MarkId, ReplyId, SourceId},
    ops::{
        marks::{MarkChange, MarkKind, NewMark},
        restore::MergeSide,
    },
    position::Position,
};

use super::{
    AT, Book,
    dice::{Dice, rounds},
    library::{Desk, Library, stock},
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
    heard(&built.bytes)
}

pub fn heard(docx: &[u8]) -> Vec<String> {
    let all = whispers(docx).into_iter();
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

/// 字全藏着的样子。
fn veiled(text: &str) -> String {
    text.chars().map(|one| format!("[{one}]")).collect()
}

/// 改写过、整条藏着的几条，各说一声：不说藏着的是什么，说末尾的短号，短号真在那一条后面。
fn doubted(built: &Built, hidden: &str) -> usize {
    let texts = whispers(&built.bytes).into_iter().map(|one| {
        let all = one.iter().filter(|one| one.sight == '见');
        all.map(|one| one.letter).collect::<String>()
    });
    let texts: Vec<_> = texts.collect();
    // 圈着两段、段又换过先后的一条，中间夹进了别的字，另有一句“圈的地方可能多了”：那是圈的事，不是藏字的事，
    // 这里不数它，也不许它带出藏着的字。
    let ranged = |one: &&str| one.contains("圈的地方可能");
    for one in lost(built).into_iter().filter(ranged) {
        assert!(!one.chars().any(|one| hidden.contains(one)), "{one}");
    }
    let all: Vec<&str> = (lost(built).into_iter())
        .filter(|one| !ranged(one))
        .collect();
    let count = all.len();
    for one in all {
        let (_, code) = one.split_once("末尾的短号是").expect(one);
        let code = code.split_once('，').unwrap().0;
        assert_eq!(
            texts.iter().filter(|one| *one == code).count(),
            1,
            "{code} {texts:?}"
        );
        assert!(one.contains("整条都写成了隐藏的"), "{one}");
        assert!(!one.chars().any(|one| hidden.contains(one)), "{one}");
    }
    count
}

/// 编辑改过的作者批注另写一条：原件那一条里有藏着的字，分不清哪几个还该藏，整条藏着，说一声。没改过的回复照原件。
#[test]
fn a_rewritten_comment_with_hidden_words_is_hidden_whole() {
    for look in looks() {
        let first = dress("", "这里") + &dress(&look, "密语") + &dress("", "要查");
        let reply = dress(&look, "暗号") + &dress("", "收到");
        let file = thread("灯塔", &[first, reply]);
        for body in [
            "这里密语要查？",
            "密语",
            "语",
            "这里要查。",
            "语调不对",
            "全都重写了",
        ] {
            let mut book = Book::open(file.clone(), AsMarks);
            assert_eq!(book.marks[0].body.as_deref(), Some("这里密语要查"));
            book.marks[0].body = Some(body.into());
            for options in [SHOWN, PLAIN] {
                let built = check(&book, options).unwrap();
                assert_eq!(said(&built), [&*veiled(body), "[暗][号]收到"], "{look}");
                assert_eq!(doubted(&built, "密语"), 1);
            }
        }
    }
}

/// 藏着的字和看得见的字一样，删掉一个：看不出删的是哪一个，剩下的不能变成看得见。
#[test]
fn what_is_left_of_two_alike_letters_stays_hidden() {
    for (seen, hidden, left) in [("可", "可查", "可查"), ("甲", "甲", "甲")] {
        let file = thread("灯塔", &[dress("", seen) + &dress(VEILS[0], hidden)]);
        let mut book = Book::open(file, AsMarks);
        book.marks[0].body = Some(left.into());
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            assert_eq!(said(&built), [veiled(left)]);
            assert_eq!(doubted(&built, "可甲"), 1);
        }
    }
}

/// 编辑新写的碰巧和藏着的那条一字不差，照样看得见；原来那条照样藏着。
#[test]
fn what_the_editor_writes_is_seen_even_when_it_reads_the_same() {
    let hidden = |text: &str| dress(VEILS[0], text);
    let file = thread("灯塔", &[hidden("确认"), hidden("核实")]);
    for touched in [false, true] {
        let mut book = Book::open(file.clone(), AsMarks);
        // 那一段也改过的，要重写。
        if touched {
            book.replace(1, "后头", "末了");
            book.replace(1, "前", "开");
        }
        let new = Reply {
            id: ReplyId::random(),
            author: "作者".into(),
            body: "核实".into(),
            at: AT,
        };
        book.marks[0].replies.push(new.clone());
        book.comment(0, "头一段", "确认").replies.push(new);
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            let mut all = said(&built);
            all.sort();
            let wanted = ["[核][实]", "[确][认]", "核实", "核实", "确认"];
            assert_eq!(all, wanted, "{touched}");
            assert!(built.lost.is_empty(), "{:?}", built.lost);
        }
    }
}

/// 藏着的字和短号里的字一样，不耽误导出：短号不是批注里的话。
#[test]
fn a_code_is_not_taken_for_a_hidden_letter() {
    for hidden in ["1", "〔", "〕", "〔1〕"] {
        let file = thread("灯塔", &[dress("", "问") + &dress(VEILS[0], hidden)]);
        let mut book = Book::open(file, AsMarks);
        book.marks[0].body = Some("问？".into());
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            assert_eq!(said(&built), [veiled("问？")], "{hidden}");
            assert_eq!(built.lost.len(), 1);
        }
    }
}

/// 一条里看得见的字，另一条里藏着：各核各的，不耽误导出。
#[test]
fn a_word_seen_in_one_comment_may_be_hidden_in_another() {
    let file = thread("灯塔", &[dress("", "核实"), dress(VEILS[0], "核实")]);
    let mut book = Book::open(file.clone(), IntoText);
    book.replace(1, "灯塔", "");
    let built = check(&book, PLAIN).unwrap();
    assert_eq!(lost(&built), ["核实"]);
    let mut book = Book::open(file, AsMarks);
    book.marks[0].body = Some("核实过".into());
    for options in [SHOWN, PLAIN] {
        let built = check(&book, options).unwrap();
        assert_eq!(said(&built), ["核实过", "[核][实]"]);
        assert!(built.lost.is_empty(), "{:?}", built.lost);
    }
}

/// 没写样式的一段默认就藏字的稿子：另写的批注、编辑新写的批注，连短号都要写明看得见。
#[test]
fn new_comments_are_seen_where_plain_words_are_hidden() {
    let shown = [
        "<w:vanish w:val=\"0\"/>",
        "<w:sz w:val=\"21\"/>",
        "<w:color w:val=\"000000\"/>",
    ];
    for (look, clear) in VEILS.into_iter().zip(shown) {
        let style = format!(
            "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\">\
             <w:name w:val=\"Normal\"/><w:rPr>{look}</w:rPr></w:style>"
        );
        let every = format!(
            "<w:docDefaults><w:rPrDefault><w:rPr>{look}</w:rPr></w:rPrDefault></w:docDefaults>"
        );
        for added in [style, every] {
            let mut parts = unzip(&thread("灯塔", &[dress(clear, "这里要查")]));
            let styles = String::from_utf8(parts["word/styles.xml"].clone()).unwrap();
            let at = styles.find("<w:style ").unwrap();
            let styles = format!("{}{added}{}", &styles[..at], &styles[at..]);
            parts.insert("word/styles.xml".into(), styles.into_bytes());
            let mut book = Book::open(zipped(&parts), AsMarks);
            book.marks[0].body = Some("这里要查一查".into());
            book.comment(0, "头一段", "新写的").replies = vec![Reply {
                id: ReplyId::random(),
                author: "编辑".into(),
                body: "新回的\n第二行".into(),
                at: AT,
            }];
            for options in [SHOWN, PLAIN] {
                let built = check(&book, options).unwrap();
                let all = whispers(&built.bytes);
                assert_eq!(all.len(), 3);
                for one in all.iter().flatten() {
                    assert_eq!(one.sight, '见', "{look} {}", one.letter);
                }
                assert!(built.lost.is_empty(), "{:?}", built.lost);
            }
        }
    }
}

/// 几段的、带空格和制表的、字母拆开写的、一个字也没有的：没改过就不算改写，另写一遍还是一字不差，不提醒。
#[test]
fn unusual_comments_nobody_rewrote_are_not_doubted() {
    let next = "</w:p><w:p>";
    let hidden = |text: &str| dress(VEILS[0], text);
    let file = thread(
        "灯塔",
        &[
            run("要查"),
            dress("", "  头 一") + &hidden("密语 ") + next + &hidden("第二段") + &dress("", " 完 "),
            hidden("e\u{301}a") + "<w:r><w:tab/></w:r>" + &dress("", "尾") + &hidden("<w:br/>"),
            hidden("暗") + "<w:r><w:br/></w:r>" + &hidden("号") + next,
            String::new(),
        ]
        .map(|one| one.replace("<w:t xml:space=\"preserve\"><w:br/></w:t>", "<w:br/>")),
    );
    let mut book = Book::open(file.clone(), AsMarks);
    // 头一条改写过，下面的回复跟着另写。几段的那条不算它的回复，照抄。
    book.marks[0].body = Some("要查一查".into());
    // 空白藏不藏看不出来，字母拆不拆开是一个字，几条的先后也不管。头一条改过，不比。
    let flat = |docx: &[u8]| {
        let all = heard(docx).into_iter().map(|one| {
            let one = one.replace("[e][\u{301}]", "[é]");
            let one = one.replace("[ ]", "").replace("[\n]", "");
            one.split_whitespace().collect::<String>()
        });
        let mut all: Vec<_> = all.filter(|one| !one.contains("要查")).collect();
        all.sort();
        all
    };
    for options in [SHOWN, PLAIN] {
        let built = check(&book, options).unwrap();
        assert!(built.lost.is_empty(), "{:?}", lost(&built));
        assert_eq!(flat(&built.bytes), flat(&file));
        assert_eq!(flat(&file).len(), 4);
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
                id: ReplyId::random(),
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

/// 从这里导出去的批注和回复，别人在 Word 里把头一处 `words` 藏了又送回来的稿子，和导出账。
pub fn hidden_in_word(book: &Book, words: &[&str]) -> (Vec<u8>, Vec<Exported>) {
    let first = book.export(SHOWN);
    let mut parts = unzip(&first.bytes);
    let mut comments = String::from_utf8(parts["word/comments.xml"].clone()).unwrap();
    for one in words {
        let open = "<w:t xml:space=\"preserve\">";
        let hidden = format!("</w:t></w:r>{}<w:r>{open}", dress(VEILS[0], one));
        assert!(comments.contains(one));
        comments = comments.replacen(one, &hidden, 1);
    }
    parts.insert("word/comments.xml".into(), comments.into_bytes());
    (zipped(&parts), sent(&first).collect())
}

/// 收回来的自己的批注算编辑自己的，再导出去照样藏着；改过字的整条藏着，说一声。
#[test]
fn our_own_comment_hidden_in_word_stays_hidden() {
    let mut book = Book::open(docx(&plain("海上有灯塔。"), &[]), AsMarks);
    book.comment(0, "灯塔", "这里密语要查").replies = vec![Reply {
        id: ReplyId::random(),
        author: "编辑".into(),
        body: "暗号收到".into(),
        at: AT,
    }];
    let (bytes, ledger) = hidden_in_word(&book, &["密语", "暗号"]);
    let back = || Book::back(bytes.clone(), AsMarks, &ledger);
    assert!(back().marks.iter().all(|one| one.imported.is_none()));
    let as_it_was = ["这里[密][语]要查", "[暗][号]收到"];
    for options in [SHOWN, PLAIN] {
        let built = check(&back(), options).unwrap();
        assert_eq!(said(&built), as_it_was);
        assert!(built.lost.is_empty(), "{:?}", built.lost);
        for body in ["密语", "这里密语要查？", "要查"] {
            let mut changed = back();
            changed.marks[0].body = Some(body.into());
            // 编辑另写的一条，和藏着的那条原来的话一字不差。
            changed.comment(0, "海上", "这里密语要查");
            let built = check(&changed, options).unwrap();
            let mut all = said(&built);
            all.sort();
            let mut wanted = [&*veiled(body), as_it_was[1], "这里密语要查"];
            wanted.sort();
            assert_eq!(all, wanted);
            assert_eq!(doubted(&built, "密语"), 1);
        }
    }
    // 并入正文收的，原件里的那几条照抄。
    let into = Book::back(bytes.clone(), IntoText, &ledger);
    let built = check(&into, SHOWN).unwrap();
    assert_eq!(said(&built), as_it_was);
}

/// 圈着几段的一条，收回来是几部分，各有各的号，都认得回原件那一条：剩哪一部分都一样。
#[test]
fn every_part_of_our_own_comment_is_known() {
    let file = docx(
        &["甲段落。", "乙段落。", "丙段落。"].map(plain).concat(),
        &[],
    );
    let mut book = Book::open(file, AsMarks);
    let group = Some(BundleId::random());
    for (at, words) in ["段落。", "乙段落。", "丙段"].into_iter().enumerate() {
        let mark = book.comment(at, words, "这里密语要查");
        mark.group = group;
    }
    let (bytes, ledger) = hidden_in_word(&book, &["密语"]);
    let back = Book::back(bytes.clone(), AsMarks, &ledger);
    assert_eq!(back.marks.len(), 3);
    let ids: BTreeSet<_> = back.marks.iter().map(|one| one.id).collect();
    assert_eq!(ids.len(), 3);
    for kept in 0..3 {
        for (body, wanted) in [
            ("这里密语要查", "这里[密][语]要查".to_string()),
            ("密语要查", veiled("密语要查")),
        ] {
            let mut book = Book::back(bytes.clone(), AsMarks, &ledger);
            let mut mark = book.marks.swap_remove(kept);
            mark.body = Some(body.into());
            book.marks = vec![mark];
            let built = check(&book, SHOWN).unwrap();
            assert_eq!(said(&built), [wanted], "{kept}");
        }
    }
}

/// 收回来的自己的批注里藏着字的一份：头一条回复比第二条写得晚，两条一字不差，只有头一条里藏着。
pub fn returned() -> (Vec<u8>, Vec<Exported>) {
    let file = docx(&(plain("海上有灯塔。") + &plain("末段。")), &[]);
    let mut book = Book::open(file, AsMarks);
    let reply = |at| Reply {
        id: ReplyId::random(),
        author: "编辑".into(),
        body: "暗号收到".into(),
        at,
    };
    book.comment(0, "灯塔", "这里密语要查").replies = vec![reply(AT + 100), reply(AT)];
    hidden_in_word(&book, &["密语", "暗号"])
}

/// [`returned`] 那一份没有动过的时候。
pub const RETURNED: [&str; 3] = ["这里[密][语]要查", "[暗][号]收到", "暗号收到"];

/// 撤销、删了又撤、恢复旧版又返回、搬到另一台、两台合并：批注和回复都还认得是原件里的哪一条。
#[test]
fn comments_stay_known_wherever_the_library_goes() {
    let (bytes, ledger) = returned();
    let like = Book::back(bytes, AsMarks, &ledger);
    let id = like.marks[0].id;
    // `added` 是后来加的回复。
    let known = |desk: &Desk, what: &str, added: &[&str]| {
        let built = check(&desk.book(&like, None), SHOWN).unwrap();
        let mut all = said(&built);
        all.sort();
        let mut wanted = [&RETURNED[..], added].concat();
        wanted.sort();
        assert_eq!(all, wanted, "{what}");
        assert!(built.lost.is_empty(), "{what} {:?}", built.lost);
    };
    let library = stock(&like);
    let desk = library.desk();
    known(&desk, "刚收进来", &[]);

    // 号撞上了，不许盖掉原来那一条。
    let paragraph = like.paragraphs[0].id;
    let twin = NewMark {
        id,
        kind: MarkKind::Comment,
        position: Position {
            paragraph,
            start: 0,
            end: 2,
        },
        replacement: None,
        body: Some("撞号的一条".into()),
    };
    assert!(desk.try_add(vec![twin], None).is_err());
    known(&desk, "撞过号", &[]);

    desk.change(vec![MarkChange::Remove { mark: id }]).unwrap();
    assert!(desk.marks().is_empty());
    assert!(desk.undo());
    known(&desk, "删了又撤", &[]);

    let rewrite = MarkChange::Rewrite {
        mark: id,
        kind: MarkKind::Comment,
        replacement: None,
        body: Some("密语".into()),
    };
    desk.change(vec![rewrite]).unwrap();
    let built = check(&desk.book(&like, None), SHOWN).unwrap();
    assert_eq!(said(&built)[0], "[密][语]");
    assert_eq!(doubted(&built, "密语"), 1);
    assert!(desk.undo());
    known(&desk, "改写又撤", &[]);

    desk.retype(paragraph, "海上", "岸上");
    known(&desk, "改过正文", &[]);
    desk.restore(library.received).unwrap();
    known(&desk, "恢复旧版", &[]);
    assert!(desk.go_back());
    known(&desk, "从恢复返回", &[]);

    // 另一台从这台的备份恢复，两台各回一句，再合到一起。
    let there = Library {
        dir: ai7_tests::new_data_dir(),
        out: ai7_tests::new_data_dir(),
        ..library
    };
    desk.hand_over(&there.dir);
    let other = there.desk();
    known(&other, "恢复备份", &[]);
    let said = |desk: &Desk, body: &str| {
        let reply = MarkChange::Reply {
            reply: ReplyId::random(),
            mark: id,
            body: body.into(),
        };
        desk.change(vec![reply]).unwrap();
    };
    said(&desk, "这边回的");
    said(&other, "暗号收到");
    desk.merge(&other, MergeSide::Ours);
    other.close();
    let desk = library.desk();
    let both = ["这边回的", "暗号收到"];
    known(&desk, "两台合并", &both);
    // 导早先存下的那一版，后来回的也带着，藏着的还藏着；恢复到那一版、再返回，也一样。
    let old = |what: &str| {
        let built = check(&desk.book(&like, Some(library.received)), SHOWN).unwrap();
        let mut all = heard(&built.bytes);
        all.sort();
        let mut wanted = [&RETURNED[..], &both].concat();
        wanted.sort();
        assert_eq!(all, wanted, "{what}");
        assert!(built.lost.is_empty(), "{what}");
    };
    old("合并以后导旧版");
    desk.restore(library.received).unwrap();
    known(&desk, "合并以后恢复", &both);
    old("恢复以后导旧版");
    assert!(desk.go_back());
    known(&desk, "合并以后返回", &both);
    desk.close();
}

/// 来源不同、第几条不同，算出来的号都不一样；同样的再算一遍还是那个号，跟哪一次运行没有关系。
#[test]
fn numbers_never_meet() {
    let mut all = BTreeSet::new();
    let sources: Vec<_> = (0..20).map(|_| SourceId::random()).collect();
    for source in &sources {
        for nth in 0..5_000 {
            assert!(all.insert(own_mark(*source, nth).to_string()));
            assert!(all.insert(old_reply(*source, nth).to_string()));
            assert!(all.insert(own_reply(*source, nth).to_string()));
        }
    }
    let source = "00000000-0000-4000-8000-000000000001".parse().unwrap();
    let known = [
        own_mark(source, 0).to_string(),
        old_reply(source, 12).to_string(),
    ];
    // 库里已经存着这样算的号，算法不能悄悄换。
    let wanted = [
        "986070d7-58e1-8564-bb20-e1a48bea824a",
        "ce2c2d84-0bad-8ad4-88b3-938c06fcd462",
    ];
    assert_eq!(known, wanted);
}

/// 圈着几段的一条，下面还有回复：收回来每一部分、每条回复各有各的号，藏着的字都认得。
#[test]
fn replies_to_a_comment_across_paragraphs_are_known() {
    let file = docx(&["甲段落。", "乙段落。"].map(plain).concat(), &[]);
    let mut book = Book::open(file, AsMarks);
    let group = Some(BundleId::random());
    for (at, words) in ["段落。", "乙段"].into_iter().enumerate() {
        book.comment(at, words, "这里密语要查").group = group;
    }
    let reply = |body: &str| Reply {
        id: ReplyId::random(),
        author: "编辑".into(),
        body: body.into(),
        at: AT,
    };
    book.marks[0].replies = vec![reply("暗号收到"), reply("暗号收到")];
    let (bytes, ledger) = hidden_in_word(&book, &["密语", "暗号"]);
    let mut back = Book::back(bytes, AsMarks, &ledger);
    let ids: BTreeSet<_> = back.marks.iter().map(|one| one.id).collect();
    assert_eq!((back.marks.len(), ids.len()), (2, 2));
    let replies = back.marks.iter().flat_map(|one| &one.replies);
    let ids: BTreeSet<_> = replies.map(|one| one.id).collect();
    assert_eq!(ids.len(), 2);
    let whole = |built: &Built, wanted: &[&str]| {
        let (mut all, mut wanted) = (said(built), wanted.to_vec());
        all.sort();
        wanted.sort();
        assert_eq!(all, wanted);
        assert!(built.lost.is_empty(), "{:?}", lost(built));
    };
    for options in [SHOWN, PLAIN] {
        whole(&check(&back, options).unwrap(), &RETURNED);
    }
    // 编辑又回了一句一模一样的，照常看得见。
    let more = back.marks.iter_mut().find(|one| !one.replies.is_empty());
    more.unwrap().replies.push(reply("暗号收到"));
    let wanted = [&RETURNED[..], &["暗号收到"]].concat();
    for options in [SHOWN, PLAIN] {
        whole(&check(&back, options).unwrap(), &wanted);
    }
}

/// 没有认出来的只有带藏字的那一条：只藏它。后面原件里没有藏字的、编辑新写的（哪怕一字不差）照常看得见。
#[test]
fn only_the_reply_that_may_be_hidden_is_hidden() {
    let hidden = dress(VEILS[0], "暗号") + &run("收到");
    let file = thread(
        "灯塔",
        &[run("这里要查"), run("好的"), hidden, run("暗号收到")],
    );
    let mut book = Book::open(file, AsMarks);
    let mine = &mut book.marks[0].replies;
    let author = mine[0].author.clone();
    mine[1].id = ReplyId::random();
    mine.push(Reply {
        id: ReplyId::random(),
        author,
        body: "暗号收到".into(),
        at: AT,
    });
    for options in [SHOWN, PLAIN] {
        let built = check(&book, options).unwrap();
        let mut all = said(&built);
        all.sort();
        let mut wanted = ["[暗][号]收到", "这里要查", "好的", "暗号收到", "暗号收到"]
            .map(String::from)
            .to_vec();
        wanted.push(veiled("暗号收到"));
        wanted.sort();
        assert_eq!(all, wanted);
        assert_eq!(doubted(&built, "暗"), 1);
    }
}

/// 导入以前列给编辑看的，藏在批注、回复里的几处：挂在哪一段，怎么藏的，什么话。
fn listed(file: &[u8]) -> Vec<(u32, HiddenWhy, String)> {
    let all = import::open("稿.docx", file).unwrap().issues();
    let all = all.into_iter().filter_map(|one| match one.kind {
        ImportIssueKind::HiddenText { why } => Some((one.paragraph, why, one.excerpt)),
        _ => None,
    });
    all.collect()
}

/// 批注和回复里藏着的字，导入以前一处一处列出来：直接藏的、段落样式藏的、和底色一样的、字符样式藏的、零宽的。
/// 没有藏着字的不多列。
#[test]
fn hidden_words_in_comments_are_listed_before_import() {
    let styled = |style: &str| format!("<w:pPr><w:pStyle w:val=\"{style}\"/></w:pPr>");
    let file = thread(
        "灯塔",
        &[
            run("这里") + &dress(VEILS[0], "密语") + &run("要查") + &dress(VEILS[1], "小字"),
            styled("Unseen") + &run("整段"),
            styled("White") + &run("白字"),
            run("看得见的"),
            run("回") + &dress("<w:rStyle w:val=\"Veiled\"/>", "暗号"),
            run("零\u{200b}宽"),
        ],
    );
    use HiddenWhy::{Hidden, SameColour, TooSmall, ZeroWidth};
    let wanted = [
        (Hidden, "批注里：密语"),
        (TooSmall, "批注里：小字"),
        (Hidden, "回复里：整段"),
        (SameColour, "回复里：白字"),
        (Hidden, "回复里：暗号"),
        (ZeroWidth, "回复里：零宽"),
    ];
    assert_eq!(
        listed(&file),
        wanted.map(|(why, words)| (1, why, words.to_string()))
    );
    assert!(listed(&thread("灯塔", &[run("这里要查"), run("看得见")])).is_empty());
}

/// 我们自己的批注收回来，里面让人藏了字的，也列；圈着几段的只列一次，挂在头一段。
#[test]
fn hidden_words_in_our_own_comments_are_listed_too() {
    let (bytes, _) = returned();
    let wanted = [(0, "批注里：密语"), (0, "回复里：暗号")];
    let wanted = wanted.map(|(at, words)| (at, HiddenWhy::Hidden, words.to_string()));
    assert_eq!(listed(&bytes), wanted);

    let file = docx(&["甲。", "乙段落。", "丙段落。"].map(plain).concat(), &[]);
    let mut book = Book::open(file, AsMarks);
    let group = Some(BundleId::random());
    for at in [1, 2] {
        book.comment(at, "段落。", "这里密语要查").group = group;
    }
    let (bytes, _) = hidden_in_word(&book, &["密语"]);
    assert_eq!(
        listed(&bytes),
        [(1, HiddenWhy::Hidden, "批注里：密语".to_string())]
    );
}

/// 字母看得见、声调藏着的，和反过来的：不合成一个字，藏着的那一半列得出来，导出去还藏着。
#[test]
fn a_hidden_accent_does_not_become_a_seen_letter() {
    let half = |hidden: usize| {
        let look = |nth: usize| if nth == hidden { VEILS[0] } else { "" };
        run("甲") + &dress(look(0), "e") + &dress(look(1), "\u{301}") + &run("乙")
    };
    let shown = ["甲[e]\u{301}乙", "甲e[\u{301}]乙"];
    for hidden in [0, 1] {
        let words = ["e", "\u{301}"][hidden];
        let file = thread("灯塔", &[half(hidden), half(hidden)]);
        assert_eq!(
            listed(&file),
            ["批注里：", "回复里："].map(|one| (1, HiddenWhy::Hidden, format!("{one}{words}")))
        );
        for choice in [IntoText, AsMarks] {
            let mut book = Book::open(file.clone(), choice);
            book.replace(1, "后头", "末了");
            let built = check(&book, SHOWN).unwrap();
            assert_eq!(said(&built), [shown[hidden]; 2], "{choice:?}");
        }
        // 批注改写过，整条藏着；回复跟着另写，还照原件。
        let mut book = Book::open(file, AsMarks);
        book.marks[0].body = Some("甲乙".into());
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            let mut all = said(&built);
            all.sort();
            let mut wanted = [veiled("甲乙"), shown[hidden].to_string()];
            wanted.sort();
            assert_eq!(all, wanted);
        }
    }
}

/// 没有照原样带出去的标记，引出来的原文里也不带藏着的字：位置放得准的照现在的稿件看，说有几个；放不准的不引。
#[test]
fn words_of_marks_left_out_are_told_without_hidden_ones() {
    let hidden = dress(VEILS[0], "密语") + &run("海上有灯塔。");
    let file = docx(
        &(para(&hidden) + &plain("末段在这里。")),
        &[("styles", STYLES)],
    );
    let unsaid = |book: &Book, options, whole: usize| {
        let built = check(book, options).unwrap();
        assert_eq!(built.left_out.len(), whole);
        let all = built
            .left_out
            .iter()
            .map(|one| built.unsaid[&one.0].clone());
        let all: Vec<_> = all.collect();
        let told = lost(&built).into_iter().map(String::from);
        for one in all.iter().cloned().chain(told) {
            assert!(!one.contains(['密', '语']), "{one}");
        }
        all
    };
    for choice in [IntoText, AsMarks] {
        // 圈着的那一段删掉了。
        let mut book = Book::open(file.clone(), choice);
        book.comment(0, "密语海上", "查一查");
        book.remove(0);
        let all = unsaid(&book, SHOWN, 1);
        assert!(all[0].contains("没有写出来"), "{all:?}");

        // 段还在，位置说不准。
        let mut book = Book::open(file.clone(), choice);
        book.comment(0, "密语海上", "查一查").placed = false;
        let all = unsaid(&book, SHOWN, 1);
        assert!(all[0].starts_with("第 1 段里的一处"), "{all:?}");

        // 两条建议叠在一起：位置是准的，说有几个字藏着。带不带批注，说法一样。
        let mut book = Book::open(file.clone(), choice);
        book.suggest(0, "语海上有", "海里有");
        book.suggest(0, "密语海", "江");
        for options in [SHOWN, PLAIN] {
            let all = unsaid(&book, options, 1);
            assert!(all[0].contains("个字在原稿里是藏着的"), "{all:?}");
            assert!(all[0].contains('海'), "{all:?}");
        }
    }
    // 整本没有藏着的字的，照标记里存着的引。
    let mut book = Book::open(docx(&plain("海上有灯塔。"), &[]), AsMarks);
    book.comment(0, "灯塔", "查一查").placed = false;
    let built = check(&book, SHOWN).unwrap();
    assert_eq!((built.left_out.len(), built.unsaid.len()), (1, 0));
}

/// 原件带来的回复没有认出来，又有藏着字的一条没有下落：可能就是它，整条藏着，说一声。
#[test]
fn a_reply_that_may_be_the_hidden_one_is_hidden() {
    let file = thread(
        "灯塔",
        &[run("这里要查"), dress(VEILS[0], "暗号") + &run("收到")],
    );
    for changed in [false, true] {
        let mut book = Book::open(file.clone(), AsMarks);
        if changed {
            book.marks[0].body = Some("这里要查一查".into());
        }
        book.marks[0].replies[0].id = ReplyId::random();
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            let all = said(&built);
            assert_eq!(all.last().unwrap(), &veiled("暗号收到"), "{all:?}");
            assert!(!all.contains(&"暗号收到".to_string()), "{all:?}");
            assert_eq!(doubted(&built, "暗"), 1);
        }
    }
}

/// 不管程序认成了哪一条，拿原件和写好的文件一条一条、一个字一个字直接比：没改过的和原件里一样，
/// 改过的有藏着字的一个字也看不见，编辑写的都看得见。
#[test]
fn written_comments_are_compared_with_the_original_itself() {
    let letters = |all: &[reader::Dressed]| -> Vec<(char, bool)> {
        let all = all.iter().map(|one| (one.letter, one.sight == '见'));
        let all: Vec<_> = all.collect();
        all
    };
    // 写出去的末尾才有短号，自己去，不用程序的。原件里的一个字也不去。
    let uncoded = |all: Vec<(char, bool)>| {
        let code = all.iter().rposition(|one| one.0 == '〔').unwrap();
        let digits = all[code + 1..all.len() - 1].iter();
        assert!(digits.clone().count() > 0 && digits.clone().all(|one| one.0.is_ascii_digit()));
        assert_eq!(all.last().unwrap().0, '〕');
        all[..code].to_vec()
    };
    let said_of = |nth: usize| {
        let look = VEILS[nth % 3];
        let word = |at: usize| ["甲", "乙", "丙", "丁"][(nth + at) % 4].repeat(1 + at);
        // 作者自己写的尾巴，有的正好像短号。
        let tail = ["", "〔1〕", "〔2〕", "〔x〕"][nth];
        dress("", &word(0))
            + &dress(look, &word(1))
            + &dress("", &word(2))
            + &dress(look, &word(0))
            + &dress("", tail)
    };
    let file = thread("灯塔", &[0, 1, 2, 3].map(said_of));
    let was: Vec<_> = whispers(&file).iter().map(|one| letters(one)).collect();
    assert!(was.iter().all(|one| one.iter().any(|one| !one.1)));
    for rewritten in [false, true] {
        let mut book = Book::open(file.clone(), AsMarks);
        if rewritten {
            let body = book.marks[0].body.as_mut().unwrap();
            body.pop();
        }
        book.replace(1, "前", "开");
        book.marks[0].replies.push(Reply {
            id: ReplyId::random(),
            author: "作者".into(),
            body: was[1].iter().map(|one| one.0).collect(),
            at: AT,
        });
        for options in [SHOWN, PLAIN] {
            let built = check(&book, options).unwrap();
            let now = whispers(&built.bytes);
            // 没有重写的几条照抄，没有加短号。
            let now = now.iter().map(|one| letters(one)).enumerate();
            let now = now.map(|(nth, one)| match nth == 4 || rewritten {
                true => uncoded(one),
                false => one,
            });
            let now: Vec<_> = now.collect();
            assert_eq!(now.len(), 5);
            assert_eq!(now[1..4], was[1..]);
            assert!(now[4].iter().all(|one| one.1));
            match rewritten {
                true => assert!(!now[0].iter().any(|one| one.1)),
                false => assert_eq!(now[0], was[0]),
            }
        }
    }
}

/// 批注里的每一个字，末尾的短号也照写：看得见的照写，藏着的写成 `[字]`。
pub fn raw(docx: &[u8]) -> Vec<String> {
    let all = whispers(docx).into_iter();
    let show = |one: &reader::Dressed| match one.sight {
        '见' => one.letter.to_string(),
        _ => format!("[{}]", one.letter),
    };
    all.map(|one| one.iter().map(show).collect()).collect()
}

/// 作者自己写的话，末尾碰巧像短号：不是我们加的，去掉了再比，就会把改写过的当成没改过，藏着的字露出来。
/// 编辑只删掉那个尾巴，也是改写过，整条藏着、列一条。回复一样：头一条改写过，下面的跟着重写。
#[test]
fn what_looks_like_a_code_is_the_authors_own_words() {
    let one = dress("", "1") + &dress(VEILS[0], "〔1〕");
    let tail = |tail: &str| dress("", "甲") + &dress(VEILS[0], "乙") + &dress("", tail);
    for (inner, body, wanted, hidden) in [
        (one, "1", "[1]", ""),
        (tail("〔1〕"), "甲乙", "[甲][乙]", "甲乙"),
        (tail("〔x〕"), "甲乙", "[甲][乙]", "甲乙"),
    ] {
        let file = thread("灯塔", &[inner.clone(), inner]);
        let whole = raw(&file)[1].clone();
        for (first, second) in [(true, false), (true, true)] {
            let mut book = Book::open(file.clone(), AsMarks);
            if first {
                book.marks[0].body = Some(body.into());
            }
            if second {
                book.marks[0].replies[0].body = body.into();
            }
            for options in [SHOWN, PLAIN] {
                let built = check(&book, options).unwrap();
                let reply = if second { wanted } else { &whole };
                let wanted = [format!("{wanted}〔1〕"), format!("{reply}〔2〕")];
                assert_eq!(raw(&built.bytes), wanted, "{:?}", lost(&built));
                assert_eq!(doubted(&built, hidden), 1 + usize::from(second));
            }
        }
        // 一个字也没有动过的，照原件。
        let built = check(&Book::open(file.clone(), AsMarks), SHOWN).unwrap();
        assert_eq!(raw(&built.bytes), raw(&file));
    }
}

/// 真的从这里导出去、收的时候去掉了短号的，一字没改就逐字照原件藏；话自己的末尾又像短号的，只去一个。
#[test]
fn only_the_code_we_wrote_is_taken_off() {
    let mut book = Book::open(docx(&plain("海上有灯塔。"), &[]), AsMarks);
    book.comment(0, "灯塔", "密语〔7〕").replies = vec![Reply {
        id: ReplyId::random(),
        author: "编辑".into(),
        body: "暗号〔8〕".into(),
        at: AT,
    }];
    let (bytes, ledger) = hidden_in_word(&book, &["密", "暗"]);
    assert_eq!(raw(&bytes), ["[密]语〔7〕〔1〕", "[暗]号〔8〕〔2〕"]);
    for (body, reply) in [
        ("密语〔7〕", "暗号〔8〕"),
        ("密语", "暗号〔8〕"),
        ("密语〔7〕", "暗号"),
    ] {
        let mut back = Book::back(bytes.clone(), AsMarks, &ledger);
        assert_eq!(back.marks[0].body.as_deref(), Some("密语〔7〕"));
        assert_eq!(back.marks[0].replies[0].body, "暗号〔8〕");
        back.marks[0].body = Some(body.into());
        back.marks[0].replies[0].body = reply.into();
        // 添一句，整串都要另写。
        back.marks[0].replies.push(Reply {
            id: ReplyId::random(),
            author: "编辑".into(),
            body: "又回一句".into(),
            at: AT,
        });
        for options in [SHOWN, PLAIN] {
            let built = check(&back, options).unwrap();
            let word = |body: &str, was: &str, now: &str| match body.ends_with('〕') {
                true => was.to_string(),
                false => veiled(now),
            };
            let wanted = [
                word(body, "[密]语〔7〕", "密语"),
                word(reply, "[暗]号〔8〕", "暗号"),
                "又回一句".into(),
            ];
            let wanted: Vec<_> = (1..).zip(wanted).collect();
            let wanted = wanted.iter().map(|(nth, one)| format!("{one}〔{nth}〕"));
            assert_eq!(raw(&built.bytes), wanted.collect::<Vec<_>>());
            let both = [body, reply];
            let changed = both.iter().filter(|one| !one.ends_with('〕')).count();
            assert_eq!(doubted(&built, "密暗"), changed);
        }
    }
}

/// 圈着两段的一条自己的批注，藏着字的那条回复认不出号了，写的时候又是第二段那一片领头：原来的回复都记在头
/// 一片下面，要整组去找。那一条藏着、列一次，后面一字不差的照常看得见。
#[test]
fn an_unknown_reply_across_paragraphs_is_still_hidden() {
    let file = docx(&["甲段落。", "乙段落。"].map(plain).concat(), &[]);
    let mut book = Book::open(file, AsMarks);
    let group = Some(BundleId::random());
    for (at, words) in ["段落。", "乙段"].into_iter().enumerate() {
        book.comment(at, words, "这里要查").group = group;
    }
    let reply = || Reply {
        id: ReplyId::random(),
        author: "编辑".into(),
        body: "暗号收到".into(),
        at: AT,
    };
    book.marks[0].replies = vec![reply()];
    let (bytes, ledger) = hidden_in_word(&book, &["暗号"]);
    // `lost_head`：领头的那一片自己的号也认不出来，靠同一组的另一片找。
    for (swapped, lost_head) in [(false, false), (true, false), (false, true)] {
        let mut back = Book::back(bytes.clone(), AsMarks, &ledger);
        let head = back.marks.iter().position(|one| !one.replies.is_empty());
        let mut replies = back.marks[head.unwrap()].replies.clone();
        replies[0].id = ReplyId::random();
        replies.push(reply());
        // 和服务一样，每一片都给上。
        for mark in &mut back.marks {
            mark.replies = replies.clone();
        }
        if swapped {
            back.paragraphs.swap(0, 1);
        }
        if lost_head {
            back.marks[0].id = MarkId::random();
        }
        for options in [SHOWN, PLAIN] {
            let built = check(&back, options).unwrap();
            let mut all = said(&built);
            all.sort();
            let mut wanted = [
                "这里要查".to_string(),
                veiled("暗号收到"),
                "暗号收到".into(),
            ];
            wanted.sort();
            assert_eq!(all, wanted, "{swapped} {:?}", lost(&built));
            assert_eq!(doubted(&built, "暗"), 1);
        }
    }
}

/// 批注里有兼容写法的：几份写的是同一样东西，导入只取一份，自检取的也要是那一份，不能把正常的稿子拦下。引的话
/// 里只有取的那一份看得见的字。
#[test]
fn a_comment_written_two_ways_does_not_stop_the_book() {
    let choice = |name: &str, inner: &str| {
        let needs = match name {
            "Choice" => " Requires=\"w14\"",
            _ => "",
        };
        format!("<mc:{name}{needs}>{inner}</mc:{name}>")
    };
    let both = |all: &[(&str, String)]| {
        let all = all.iter().map(|(name, inner)| choice(name, inner));
        format!(
            "<mc:AlternateContent>{}</mc:AlternateContent>",
            all.collect::<String>()
        )
    };
    let hidden = dress(VEILS[0], "乙");
    let blank = "<w:r><w:rPr/></w:r>".to_string();
    for (inner, wanted) in [
        (both(&[("Choice", blank), ("Fallback", run("甲"))]), "甲"),
        (both(&[("Choice", run("甲")), ("Choice", run("丙"))]), "甲"),
        (
            both(&[("Choice", run("甲")), ("Fallback", run("丙"))]),
            "甲",
        ),
        (
            both(&[("Choice", run("甲") + &hidden), ("Choice", run("丙"))]),
            "甲（这里有 1 个字在原稿里是藏着的，没有写出来）",
        ),
    ] {
        let mut book = Book::open(thread("灯塔", std::slice::from_ref(&inner)), IntoText);
        book.replace(1, "灯塔", "");
        let built = check(&book, PLAIN).unwrap();
        assert_eq!(lost(&built), [wanted], "{inner}");
        // 转成标记收的，改写过的、只添了回复的也交得出去。
        for rewritten in [false, true] {
            let mut book = Book::open(thread("灯塔", std::slice::from_ref(&inner)), AsMarks);
            let body = book.marks[0].body.clone().unwrap();
            assert!(!body.contains('丙'), "{body}");
            if rewritten {
                book.marks[0].body = Some("另写".into());
            }
            book.marks[0].replies.push(Reply {
                id: ReplyId::random(),
                author: "编辑".into(),
                body: "好的".into(),
                at: AT,
            });
            check(&book, SHOWN).unwrap();
        }
    }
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

/// 随机拼批注、随机改，四种选项都导：原来藏着的字一个也不露，提醒里也没有；没改过的看得见的字、编辑写的字都
/// 看得见；改写过的整条藏着，几条就说几声。藏着的字、看得见的字、编辑写的字各用各的，直接照字认，不问程序。
pub fn play(seed: u64) -> Result<(), String> {
    const HIDDEN: &str = "秘暗潜伏匿踪";
    const PLAIN_WORDS: &str = "天地山川日月";
    let some = |dice: &mut Dice, from: &str, most: usize| -> String {
        let all: Vec<char> = from.chars().collect();
        let count = 1 + dice.under(most);
        (0..count).map(|_| all[dice.under(all.len())]).collect()
    };
    let mut dice = Dice::new(seed);
    let count = 1 + dice.under(4);
    let mut mixed = Vec::new();
    let all: Vec<_> = (0..count)
        .map(|_| {
            let parts = 1 + dice.under(4);
            let all = (0..parts).map(|_| match dice.under(2) {
                0 => {
                    let word = some(&mut dice, PLAIN_WORDS, 3);
                    (dress("", &word), false)
                }
                _ => {
                    let look = VEILS[dice.under(3)];
                    (dress(look, &some(&mut dice, HIDDEN, 3)), true)
                }
            });
            let (all, hides): (Vec<_>, Vec<_>) = all.unzip();
            mixed.push(hides.contains(&true));
            all.concat()
        })
        .collect();
    let file = thread("灯塔", &all);
    let choice = [AsMarks, IntoText][dice.under(2)];
    let mut book = Book::open(file.clone(), choice);
    // 改写过的那一条里原来有藏着的字的，改成了什么。
    let mut doubted = None;
    if choice == AsMarks {
        if dice.under(2) == 0 {
            let mut body: Vec<char> = book.marks[0].body.as_ref().unwrap().chars().collect();
            match dice.under(3) {
                0 => drop(body.remove(dice.under(body.len()))),
                1 => body.insert(dice.under(body.len() + 1), '改'),
                _ => body = vec!['改'],
            }
            let body: String = body.into_iter().collect();
            doubted = mixed[0].then(|| body.clone());
            book.marks[0].body = Some(body);
        }
        for _ in 0..dice.under(3) {
            book.marks[0].replies.push(Reply {
                id: ReplyId::random(),
                author: "作者".into(),
                body: "编者说".into(),
                at: AT,
            });
        }
    }
    match dice.under(4) {
        0 => book.replace(1, "前头", "起头"),
        1 => book.replace(1, "灯塔", ""),
        2 => book.remove(1),
        _ => {}
    }
    book.comment(0, "头一段", "编者写");
    for options in [EDITS, SHOWN, PLAIN] {
        let built = check(&book, options)?;
        let old: Vec<_> = whispers(&file)
            .iter()
            .map(|one| one.iter().map(|one| one.letter).collect::<String>())
            .collect();
        for one in whispers(&built.bytes) {
            let text: String = one.iter().map(|one| one.letter).collect();
            let code = text.rfind('〔').unwrap_or(text.len());
            let words = text[..code].to_string();
            let same = doubted.as_ref() != Some(&words) && old.contains(&words);
            let editors = text.starts_with("编者");
            let hides = |one: &char| HIDDEN.contains(*one);
            let shown: Vec<_> = one.iter().filter(|one| one.sight == '见').collect();
            if shown.iter().any(|one| hides(&one.letter)) {
                return Err(format!("露了：{text}"));
            }
            let own = text.chars().filter(|one| !hides(one)).count();
            if (same || editors) && shown.len() != own {
                return Err(format!("该看见的看不见：{text}"));
            }
        }
        let told = lost(&built).concat();
        if told.chars().any(|one| HIDDEN.contains(one)) {
            return Err(format!("提醒里露了：{told}"));
        }
        let there = said(&built).iter().any(|one| {
            let letters: String = one.chars().filter(|one| !"[]".contains(*one)).collect();
            doubted == Some(letters)
        });
        let count = told.matches("整条都写成了隐藏的").count();
        if count != usize::from(there) {
            return Err(format!("改写过的在不在：{there}，说了 {count} 声"));
        }
        let whole = doubted.as_deref().map(veiled);
        if there && !said(&built).contains(whole.as_ref().unwrap()) {
            return Err("改写过的没有整条藏着".into());
        }
    }
    Ok(())
}

/// 弄坏了会红的几个，更多的在 `extended` 里。
#[test]
fn hidden_letters_of_comments_never_show_in_random_books() {
    rounds([0, 2], play);
}
