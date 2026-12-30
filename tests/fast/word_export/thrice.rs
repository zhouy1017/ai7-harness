//! 导出去、当新书收回来、再导出去：随机的几份，和一处一处定死的几种样子。

use ai7_docx::{
    export::{LeftOut, Reply, Which},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::BundleId,
    ops::marks::{MarkKind, MarkSource, MarkState},
};

use super::{
    book::{AT, Book},
    dice::rounds,
    make::{docx, para, plain, run},
    reader::{self, View},
    returned::{Lean, Thread, bare, play, received, sent, threads},
    veils::SHOWN,
};

const DATE: &str = "w:date=\"2026-01-01T00:00:00Z\"";
const JOINED: &str = "作者把这一段和下一段合并了。";

fn ins(id: u32, text: &str) -> String {
    let run = run(text);
    format!("<w:ins w:id=\"{id}\" w:author=\"甲\" {DATE}>{run}</w:ins>")
}

fn del(id: u32, text: &str) -> String {
    let run = format!("<w:r><w:delText>{text}</w:delText></w:r>");
    format!("<w:del w:id=\"{id}\" w:author=\"甲\" {DATE}>{run}</w:del>")
}

/// 段落标记上有一处修订的一段。
fn marked(name: &str, inner: &str) -> String {
    let mark = format!("<w:{name} w:id=\"90\" w:author=\"甲\" {DATE}/>");
    para(&format!("<w:pPr><w:rPr>{mark}</w:rPr></w:pPr>{inner}"))
}

fn comment(id: u32, body: &str) -> String {
    let body = para(&run(body));
    format!("<w:comment w:id=\"{id}\" w:author=\"甲\">{body}</w:comment>")
}

fn starts(id: u32) -> String {
    format!("<w:commentRangeStart w:id=\"{id}\"/>")
}

fn ends(id: u32) -> String {
    format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>")
}

fn reply(author: &str, body: &str) -> Reply {
    Reply {
        id: ai7_protocol::ids::ReplyId::random(),
        author: author.into(),
        body: body.into(),
        at: AT - 5,
    }
}

/// 说着这句话的标记是第几条。
fn said(book: &Book, body: &str) -> usize {
    let mut all = book.marks.iter();
    all.position(|one| one.body.as_deref() == Some(body))
        .unwrap()
}

/// 把一条标记挪到第几段的头一个字上，像编辑重新放过的那样。
fn place(book: &mut Book, mark: usize, paragraph: usize) {
    let to = book.paragraphs[paragraph].id;
    let mark = &mut book.marks[mark];
    (mark.paragraph, mark.start, mark.end, mark.placed) = (to, 0, 1, true);
}

/// 走三遍：改字、拆并挪段、加批注和回复、处置。更多的在 `extended` 里。
#[test]
fn a_few_books_go_out_and_come_back_three_times() {
    rounds([0, 223, 531], |seed| play(seed, Lean::None));
}

/// 批注多半圈着作者插进来的字。几个都是认错过的，更多的在 `extended` 里。
#[test]
fn a_few_books_with_circled_insertions_come_back_three_times() {
    let seeds = [2_002_048, 2_003_199, 2_003_590];
    rounds(seeds, |seed| play(seed, Lean::Inserted));
}

/// 作者的建议编辑还改写几个字。几个都是弄坏了会红的，更多的在 `extended` 里。
#[test]
fn a_few_books_with_reworded_suggestions_come_back_three_times() {
    let seeds = [4_550_003, 4_550_018, 4_550_045];
    rounds(seeds, |seed| play(seed, Lean::Reworded));
}

/// 作者的批注只圈着插入的字、只圈着段落标记、停在一个点上：书库里扩成了旁边一个字，文件里它还在
/// 原处，不能说成放错了地方，整份导不出去。
#[test]
fn a_comment_that_covers_no_kept_word_does_not_stop_the_book() {
    let (s, e, r) = (starts(0), ends(0), run);
    let shapes = [
        para(&(r("光绪") + &s + &ins(70, "条年") + &e + &r("末"))),
        para(&(r("光绪") + &s + &ins(70, "条年") + &e)),
        para(&(s.clone() + &ins(70, "条年") + &e + &r("光绪"))),
        para(&(s.clone() + &ins(70, "条年") + &e)) + &plain("别段"),
        para(&(r("水") + &s)) + &para(&(e.clone() + &r("光一"))),
        para(&(r("水") + &s + &del(71, "船") + &e + &r("光一"))),
        para(&(r("水") + &s + &e + &r("光一"))),
        plain("水") + &para(&(s.clone() + &e)) + &plain("光一"),
        plain("水") + &para(&s) + &para(&e) + &plain("光一"),
        para(&(r("水") + &s + &ins(70, "船") + &r("光") + &e + &r("一"))),
        para(&(r("水") + &s + &r("光") + &ins(70, "船") + &e + &r("一"))),
        para(&(r("水") + &s + &ins(70, "船"))) + &para(&(ins(71, "船") + &e + &r("一"))),
    ];
    let first = |book: &Book| book.paragraphs[0].text.chars().next();
    type Edit<'a> = (&'a str, &'a dyn Fn(&mut Book));
    let edits: [Edit; 6] = [
        ("不动", &|_| {}),
        ("加一条批注", &|book| {
            if let Some(word) = first(book) {
                book.comment(0, &word.to_string(), "新批");
            }
        }),
        ("改头一个字", &|book| {
            if first(book).is_some() {
                book.change(0, 0, 1, "改");
            }
        }),
        ("段末加字", &|book| {
            let end = Book::units(&book.paragraphs[0].text);
            book.change(0, end, end, "尾");
        }),
        ("前面加一段", &|book| book.insert(0, "新段")),
        ("拒绝修订", &|book| {
            let all = book.marks.iter_mut();
            for one in all.filter(|one| one.kind == MarkKind::Suggestion) {
                one.state = MarkState::Rejected;
            }
        }),
    ];
    for (nth, shape) in shapes.iter().enumerate() {
        let body = shape.clone() + &plain("末段。");
        let original = docx(&body, &[("comments", &comment(0, "请核实。"))]);
        for choice in [AsMarks, IntoText] {
            for (name, edit) in &edits {
                let mut book = Book::open(original.clone(), choice);
                edit(&mut book);
                let built = book.build(SHOWN);
                let built = built.unwrap_or_else(|why| panic!("第 {nth} 种 {name}：{why:?}"));
                let found = threads(&built.bytes);
                if *name == "不动" {
                    assert_eq!(found, threads(&original), "第 {nth} 种");
                }
                let kept = found.iter().any(|one| one.0.body == "请核实。");
                assert!(kept || !built.left_out.is_empty(), "第 {nth} 种 {name}");
            }
        }
    }
}

/// 换上的字挨着别的批注时，写在它们外面，不能多圈进去几个字。
#[test]
fn new_words_stay_outside_the_comments_beside_them() {
    // 1 只停在一个点上，在 0 的开头。
    let inner = run("水船") + &starts(0) + &starts(1) + &ends(1) + &run("灯塔") + &ends(0);
    let notes = comment(0, "这一句留着。") + &comment(1, "多高？");
    let original = docx(&para(&inner), &[("comments", &notes)]);
    let mut book = Book::open(original, AsMarks);
    let mark = book.suggest(0, "灯", "潮");
    (mark.end, mark.source) = (mark.start, MarkSource::Editor);
    let built = book.export(SHOWN);
    let found = threads(&built.bytes).into_iter();
    let found: Vec<_> = found.map(|one| (one.0.body, one.1)).collect();
    assert_eq!(
        found,
        [
            ("这一句留着。".into(), "灯塔".into()),
            ("多高？".into(), "".into())
        ]
    );
}

/// 批注从作者换上的几个字中间起头，圈到后一段：一处不改也导得出去，圈着的字一个不少。
#[test]
fn a_comment_that_starts_inside_the_authors_words_does_not_stop_the_book() {
    let words = del(70, "年间") + &ins(71, "条") + &starts(0) + &ins(71, "慢");
    let first = para(&(run("光绪") + &words));
    let last = para(&(run("记得") + &ends(0) + &run("灯塔")));
    let original = docx(&(first + &last), &[("comments", &comment(0, "多高？"))]);
    let mut book = Book::open(original, AsMarks);
    for round in 0..2 {
        let found = threads(&book.export(SHOWN).bytes);
        assert!(found[0].1.contains("记得"), "{round} {found:?}");
        book.insert(1, "条。条");
    }
}

/// 并段以后，前一段末尾和后一段开头作者各插了几个字：先写的还在前面。
#[test]
fn insertions_that_meet_keep_the_authors_order() {
    let body = para(&(run("光绪") + &ins(70, "条年"))) + &para(&(ins(71, "慢慢") + &run("记得")));
    let mut book = Book::open(docx(&body, &[]), AsMarks);
    // 并起来以后留后一段的号，后一段的修订认得出还在原处。
    let rear = book.paragraphs[1].id;
    let front = book.paragraphs[0].id;
    book.merge(0);
    book.paragraphs[0].id = rear;
    for one in book.marks.iter_mut().filter(|one| one.paragraph == front) {
        one.paragraph = rear;
    }
    let built = book.export(SHOWN);
    assert_eq!(
        reader::laid(&built.bytes, View::Accept),
        ["光绪条年慢慢记得"]
    );
}

/// 有一段并段说明的稿子：第一段的说明，第三段没动过。
fn joined() -> Book {
    let body = marked("del", &run("光绪年间")) + &plain("建的灯塔") + &plain("潮水记得");
    let book = Book::open(docx(&body, &[]), AsMarks);
    assert_eq!(book.marks.len(), 1);
    assert_eq!(book.marks[0].body.as_deref(), Some(JOINED));
    book
}

/// 编辑把说明挪到了别的段，又改写了原来那一段：说明要么写进文件，要么列在带不出去的里面。
#[test]
fn a_note_moved_away_is_written_or_listed() {
    for gone in [false, true] {
        let mut book = joined();
        place(&mut book, 0, 2);
        book.replace(0, "光绪", "同治");
        let id = book.marks[0].id;
        if gone {
            book.remove(2);
        }
        let built = book.export(SHOWN);
        let found = threads(&built.bytes);
        if gone {
            assert_eq!(built.left_out, [(id, LeftOut::NoParagraph)]);
            assert!(found.is_empty());
        } else {
            let note = found.iter().find(|one| one.0.body == JOINED);
            assert_eq!(note.map(|one| &*one.1), Some("潮"));
            assert!(built.left_out.is_empty());
        }
    }
}

/// 在说明下面回了话、标了已解决，单靠修订说不出来，要写出去。
#[test]
fn a_note_that_was_answered_or_resolved_is_written() {
    let mut book = joined();
    book.marks[0].replies = vec![reply("编辑", "查过了。")];
    let thread = Thread {
        who: "甲".into(),
        body: JOINED.into(),
        done: false,
        replies: vec![("编辑".into(), "查过了。".into())],
    };
    let built = book.export(SHOWN);
    let found = threads(&built.bytes);
    assert_eq!(found[0].0, thread);

    let mut book = joined();
    book.marks[0].state = MarkState::Resolved;
    let found = threads(&book.export(SHOWN).bytes);
    assert!(found[0].0.done && found[0].0.body == JOINED, "{found:?}");
}

/// 写成批注的说明，再收回来还是作者的说明，不是编辑说的话；末尾没有短号。
#[test]
fn a_note_comes_back_as_a_note() {
    let mut book = joined();
    place(&mut book, 0, 2);
    book.replace(0, "光绪", "同治");
    let mut ledger = Vec::new();
    for round in 1..=3 {
        let built = book.export(SHOWN);
        let count = threads(&built.bytes).len();
        assert_eq!(count, 1, "第 {round} 遍");
        // 头一遍写进去以后就是原件里的那一条，不再写一条新的换掉它。
        let new = sent(&built).count();
        assert_eq!(new, usize::from(round == 1), "第 {round} 遍");
        ledger.extend(sent(&built));
        book = Book::back(built.bytes, AsMarks, &ledger);
        received(&book, &[]).unwrap();
        let note = said(&book, JOINED);
        let note = &book.marks[note];
        assert_eq!(note.source, MarkSource::Author { name: "甲".into() });
        assert!(matches!(
            note.imported.map(|one| one.which),
            Some(Which::Comment(_))
        ));
    }
}

/// 作者批注下面由我们写的回复：每一遍至多一个短号，回复一条不多；编辑改写过作者那句话的也一样。
#[test]
fn a_reply_carries_one_code_at_most() {
    for rewritten in [false, true] {
        let inner = starts(0) + &run("光绪") + &ends(0) + &run("年间");
        let original = docx(&para(&inner), &[("comments", &comment(0, "多高？"))]);
        let mut book = Book::open(original, AsMarks);
        book.marks[0].replies = vec![reply("编辑", "三丈。")];
        if rewritten {
            book.marks[0].body = Some("塔多高？".into());
        }
        let mut ledger = Vec::new();
        for round in 1..=3 {
            let built = book.export(SHOWN);
            let part = reader::unzip(&built.bytes).remove("word/comments.xml");
            let part = reader::parse(&part.unwrap());
            let all = part.every("w:comment").into_iter().map(|one| {
                let words = one.every("w:t").into_iter().map(|one| &*one.text);
                words.collect::<String>()
            });
            let all: Vec<String> = all.collect();
            let what = format!("第 {round} 遍，改写过 {rewritten}：{all:?}");
            assert_eq!(all.len(), 2, "{what}");
            let twice = all.iter().any(|one| bare(bare(one)) != bare(one));
            assert!(!twice, "{what}");
            // 没改写过的，头一遍以后都是原件里的那几条，不再写新的。
            let new = sent(&built).count();
            assert!(rewritten || new == usize::from(round == 1), "{what}");
            ledger.extend(sent(&built));
            book = Book::back(built.bytes, AsMarks, &ledger);
            received(&book, &[]).unwrap();
            let replies = &book.marks[0].replies;
            assert_eq!(replies.len(), 1, "{what}");
            assert_eq!(replies[0].body, "三丈。", "{what}");
        }
    }
}

/// 跨段的一条批注，回复给在每一部分上：挪过段以后也带出去，只写一遍。
#[test]
fn replies_go_once_with_a_comment_whose_paragraphs_were_swapped() {
    let original = docx(&(plain("光绪年间") + &plain("潮水记得")), &[]);
    let mut book = Book::open(original, AsMarks);
    let group = Some(BundleId::random());
    for (at, words) in [(0, "年间"), (1, "潮水")] {
        let part = book.comment(at, words, "连着看。");
        part.group = group;
        part.replies = vec![reply("编辑", "查过了。")];
    }
    book.shift(0, 1);
    let found = threads(&book.export(SHOWN).bytes);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].0.replies, [("编辑".into(), "查过了。".into())]);
}

/// 没经过这里导出去的稿子，作者自己写的批注碰巧和我们的说明一样、末尾也带着短号：还是作者的批注。编辑只
/// 删掉末尾的号，也是改过了，照改过的写出去，不能悄悄丢掉。
#[test]
fn an_authors_words_that_look_like_a_note_are_still_the_authors() {
    let said = "作者删掉了这一段。〔12〕";
    let inner = starts(0) + &run("光绪") + &ends(0) + &run("年间");
    let original = docx(&para(&inner), &[("comments", &comment(0, said))]);
    let mut book = Book::open(original, AsMarks);
    assert_eq!(book.marks[0].body.as_deref(), Some(said));
    // 没动过的，照原样留着。
    let built = book.export(SHOWN);
    assert!(sent(&built).next().is_none());
    let words = |built: &ai7_docx::export::Built| {
        let part = reader::unzip(&built.bytes).remove("word/comments.xml");
        String::from_utf8(part.unwrap()).unwrap()
    };
    assert!(words(&built).contains(said));

    book.marks[0].body = Some("作者删掉了这一段。".into());
    let built = book.export(SHOWN);
    assert_eq!(sent(&built).count(), 1);
    assert!(!words(&built).contains("〔12〕"), "{}", words(&built));
    assert_eq!(threads(&built.bytes).len(), 1);
    assert_eq!(threads(&built.bytes)[0].0.body, "作者删掉了这一段。");
}
