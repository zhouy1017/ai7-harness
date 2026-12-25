//! 一个字不少：原件各部件里的字，等于稿件各段拼起来，加上切长段时去掉的软回车，
//! 再加上回执里列明进不来的那几样。原件这一边这里自己读，不用被测的读法。
//!
//! 旧版 .doc 没法这样对：`old_doc.rs` 把它的正文、脚注、尾注、批注逐字对着生成它的脚本。

use std::io::{Cursor, Read};

use ai7_docx::{
    import::{self, ImportWhat as What, RevisionChoice},
    model::Laid,
};
use quick_xml::{Reader, escape::resolve_predefined_entity, events::Event};
use zip::ZipArchive;

use super::{
    preview::{docx, plain},
    *,
};

#[derive(Clone, Copy, PartialEq)]
enum Keep {
    /// 修订全部采纳。
    Clean,
    /// 修订一处也不采纳。
    Original,
    /// 只取插入的字，不算移过来的。
    Inserted,
}

#[derive(Default)]
struct Source {
    text: String,
    /// 一个 `w:p` 一条，和读出来的段落一一对应。
    paragraphs: Vec<String>,
    /// 整个跳过的几样里有字的，回执里要有这一类。
    left_out: Vec<What>,
}

/// 一个部件里照这种读法该有的字。
fn read(xml: &str, keep: Keep, found: &mut Source) {
    let mut reader = Reader::from_str(xml);
    // 外面套着的元素。
    let mut around: Vec<String> = Vec::new();
    loop {
        let event = reader.read_event().unwrap();
        let inside = |name: &str| around.iter().any(|one| one == name);
        // 文本框和兼容备份里的段落不算稿件的段落。
        let counted = !inside("w:txbxContent") && !inside("mc:Fallback");
        if let Event::Start(tag) | Event::Empty(tag) = &event {
            // 分隔线那两条注不进稿件。
            if tag.name().as_ref() == "w:p" && counted && !inside("separator") {
                found.paragraphs.push(String::new());
            }
        }
        let wanted = match keep {
            Keep::Clean => !inside("w:del") && !inside("w:moveFrom"),
            Keep::Original => !inside("w:ins") && !inside("w:moveTo"),
            Keep::Inserted => inside("w:ins"),
        };
        // 文本框、公式、注音的小字不进稿件；兼容写法的备份和上面那份是同样的字。
        let skipped = [
            ("w:txbxContent", What::TextBoxes),
            ("m:oMath", What::Formulas),
            ("w:rt", What::Ruby),
        ]
        .into_iter()
        .find(|one| inside(one.0));
        let in_run = inside("w:r") && !inside("w:rPr") && !inside("w:pPr");
        let mut say = |words: &str| match skipped {
            _ if inside("mc:Fallback") => {}
            Some((_, what)) => found.left_out.push(what),
            None if wanted => {
                found.text.push_str(words);
                if let Some(paragraph) = found.paragraphs.last_mut() {
                    paragraph.push_str(words);
                }
            }
            None => {}
        };
        let text_here = matches!(
            around.last().map(String::as_str),
            Some("w:t" | "w:delText" | "m:t")
        );
        match event {
            Event::Start(tag) => {
                let name = tag.name().as_ref().to_string();
                let separator = matches!(&*name, "w:footnote" | "w:endnote")
                    && tag.try_get_attribute("w:type").unwrap().is_some();
                around.push(if separator { "separator".into() } else { name });
            }
            Event::End(_) => {
                around.pop();
            }
            Event::Empty(tag) if in_run => match tag.name().as_ref() {
                "w:tab" | "w:ptab" => say(" "),
                "w:cr" => say("\n"),
                "w:br" => {
                    let kind = tag.try_get_attribute("w:type").unwrap();
                    if kind.is_none() {
                        say("\n");
                    }
                }
                "w:noBreakHyphen" => say("\u{2011}"),
                "w:softHyphen" => say("\u{ad}"),
                _ => {}
            },
            Event::Text(part) if text_here => say(&part.xml10_content()),
            Event::GeneralRef(part) if text_here => match part.resolve_char_ref().unwrap() {
                Some(one) => say(one.encode_utf8(&mut [0; 4])),
                None => say(resolve_predefined_entity(&part).unwrap()),
            },
            Event::Eof => return,
            _ => {}
        }
    }
}

fn part(file: &[u8], name: &str) -> Option<String> {
    let mut zip = ZipArchive::new(Cursor::new(file)).unwrap();
    let mut xml = String::new();
    zip.by_name(name).ok()?.read_to_string(&mut xml).unwrap();
    Some(xml)
}

/// 正文、脚注、尾注，按先后。
fn source(file: &[u8], keep: Keep) -> Source {
    let mut found = Source::default();
    for name in [
        "word/document.xml",
        "word/footnotes.xml",
        "word/endnotes.xml",
    ] {
        if let Some(xml) = part(file, name) {
            read(&xml, keep, &mut found);
        }
    }
    // 拆开写的字在稿件里合成一个。样例里只有这一对。
    for text in found.paragraphs.iter_mut().chain([&mut found.text]) {
        *text = text.replace("e\u{301}", "é");
    }
    found
}

/// 稿件各段拼起来；同一段切成的几截之间，空出来的那一个位置是去掉的软回车。
fn stored(paragraphs: &[Laid]) -> String {
    let mut text = String::new();
    let mut end = 0;
    for laid in paragraphs {
        let length = laid.text.encode_utf16().count();
        assert!(length <= 8000, "一段 {length} 个码元，超过上限");
        if laid.place.piece > 1 && laid.place.starts_at == end + 1 {
            text.push('\n');
        }
        text.push_str(&laid.text);
        end = laid.place.starts_at + length as u32;
    }
    text
}

/// 逐段对：稿件里的每一段（切开的几截算一段）正是它来自的那几个 `w:p` 里的字。
fn each_paragraph(name: &str, paragraphs: &[Laid], source: &[String]) {
    for group in paragraphs.chunk_by(|one, two| two.place.piece > 1 && one.from == two.from) {
        let from = group[0].from.iter();
        let want: String = from.map(|&at| &*source[at]).collect();
        assert_eq!(stored(group), want, "{name}：第 {:?} 段", group[0].from);
    }
}

fn check(name: &str, file: &[u8]) {
    let preview = import::open(name, file).unwrap();
    let items = preview.items();
    let listed = |what| items.iter().any(|one| one.what == what);

    let clean = source(file, Keep::Clean);
    for what in &clean.left_out {
        assert!(listed(*what), "{name}：进不来却没有列明 {what:?}");
    }
    let into = preview.manuscript(RevisionChoice::IntoText);
    assert_eq!(stored(&into.paragraphs), clean.text, "{name}：并入正文");
    let count = preview.document().paragraphs.len();
    assert_eq!(clean.paragraphs.len(), count, "{name}：段数");
    each_paragraph(name, &into.paragraphs, &clean.paragraphs);

    let marked = preview.manuscript(RevisionChoice::AsMarks);
    let original = source(file, Keep::Original);
    assert_eq!(stored(&marked.paragraphs), original.text, "{name}：底稿");
    each_paragraph(name, &marked.paragraphs, &original.paragraphs);
    let replaced = marked.suggestions.iter().map(|one| &*one.replacement);
    let inserted = source(file, Keep::Inserted).text;
    assert_eq!(replaced.collect::<String>(), inserted, "{name}：建议里的字");

    if let Some(xml) = part(file, "word/comments.xml") {
        let mut all = Source::default();
        read(&xml, Keep::Clean, &mut all);
        let carried: String = preview
            .document()
            .comments
            .iter()
            .map(|comment| {
                let top = marked.comments.iter().any(|one| one.body == comment.text);
                let reply = marked
                    .comments
                    .iter()
                    .flat_map(|one| &one.replies)
                    .any(|one| one.body == comment.text);
                assert!(top || reply, "{name}：批注没有带过来");
                comment.text.replace('\n', "")
            })
            .collect();
        assert_eq!(carried, all.text.replace('\n', ""), "{name}：批注");
    }

    // 页眉页脚里的字留在原件里，要在回执里。
    let mut around = Source::default();
    let zip = ZipArchive::new(Cursor::new(file)).unwrap();
    for one in zip.file_names().map(Result::unwrap) {
        if one.starts_with("word/header") || one.starts_with("word/footer") {
            read(&part(file, &one).unwrap(), Keep::Clean, &mut around);
        }
    }
    if !around.text.trim().is_empty() {
        assert!(listed(What::HeadersAndFooters), "{name}：页眉页脚没有列明");
    }
}

#[test]
fn every_readable_sample_keeps_every_character() {
    for name in [
        "revised",
        "chapters",
        "point-comment",
        "foreign-chunk",
        "embedded-object",
    ] {
        let file = sample(&format!("tests/fixtures09/word/{name}.docx"));
        check(name, &file);
    }
    for name in [
        "sample1",
        "luxun-nahan",
        "luxun-zhaohua-xishi",
        "liue-laocan-youji",
        "wujingzi-rulin-waishi",
    ] {
        check(name, &sample(&format!("SampleBooks/{name}.docx")));
    }
}

/// 修订让段落合起来、拆开，和长段切开的地方，也一个字不少。
#[test]
fn revised_paragraphs_keep_every_character() {
    let run = |text: &str| format!("<w:r><w:t>{text}</w:t></w:r>");
    let inserted = |text: &str| format!("<w:ins w:id=\"1\" w:author=\"甲\">{}</w:ins>", run(text));
    let new = "<w:pPr><w:rPr><w:ins w:id=\"2\" w:author=\"甲\"/></w:rPr></w:pPr>";
    let p = |inner: String| format!("<w:p>{inner}</w:p>");
    // 除了字不少，还逐段对：底稿是哪几段，每一处改动挂在哪一段的哪里。
    let exactly = |name: &str, body: String, paragraphs: &[&str], changes: &[Change]| {
        let file = docx(&body);
        check(name, &file);
        let preview = import::open(name, &file).unwrap();
        let marked = preview.manuscript(RevisionChoice::AsMarks);
        let texts: Vec<_> = marked.paragraphs.iter().map(|one| &*one.text).collect();
        assert!(texts == paragraphs, "{name}：分段不对");
        let found: Vec<_> = marked
            .suggestions
            .iter()
            .map(|one| (one.paragraph, one.start, &*one.quote, &*one.replacement))
            .collect();
        assert_eq!(found, changes, "{name}");
    };
    // 没改过段落标记的整段插入；一段后面接连加两段；从中间敲回车又打字。
    exactly(
        "整段插入",
        p(run("甲")) + &p(inserted("补写的一段")),
        &["甲", ""],
        &[(1, 0, "", "补写的一段")],
    );
    let added = p(format!("{new}{}", run("甲")))
        + &p(format!("{new}{}", inserted("新一段")))
        + &p(inserted("新二段"));
    exactly(
        "接连加段",
        added,
        &["甲", "", ""],
        &[(1, 0, "", "新一段"), (2, 0, "", "新二段")],
    );
    let split = p(format!("{new}{}", run("甲乙")))
        + &p(format!("{new}{}", inserted("新")))
        + &p(run("丙丁"));
    exactly("拆段", split, &["甲乙丙丁"], &[(0, 2, "", "新")]);
    // 正好在切口那个软回车上的插入和删除。
    let (first, second) = ("甲".repeat(5000), "乙".repeat(5000));
    let around = |middle: &str| p(format!("{}{middle}{}", run(&first), run(&second)));
    let at_return = format!("{}<w:r><w:br/></w:r>", inserted("插入"));
    exactly(
        "切口插入",
        around(&at_return),
        &[&first, &second],
        &[(0, 5000, "", "插入")],
    );
    // 删掉的回车不能在它身上切：第一段要带着它。
    let gone = "<w:del w:id=\"3\" w:author=\"甲\"><w:r><w:br/></w:r></w:del>";
    let head = format!("{first}\n");
    exactly(
        "切口删除",
        around(gone),
        &[&head, &second],
        &[(0, 5000, "\n", "")],
    );
}

/// 一处建议：第几段、从哪里起、原来的字、改成的字。
type Change = (usize, u32, &'static str, &'static str);

#[test]
fn split_long_paragraphs_keep_every_character() {
    let long = format!(
        "{}</w:t><w:br/><w:t>{}",
        "灯塔还亮着。".repeat(2000),
        "船还没有回来。".repeat(2000)
    );
    check("长段", &plain(&["第一章 长夜", &long, &"𠮷".repeat(9000)]));
}

/// 约一百万字的书，每几个字一个带格式的 `w:r`，像 Word 存出来的那样碎。
/// 用时和内存另外量，这里只管读得完、字数对。
#[test]
fn a_million_character_book_opens() {
    let run = "<w:r w:rsidRPr=\"00A1B2C3\"><w:rPr><w:rFonts w:hint=\"eastAsia\"/><w:sz w:val=\"21\"/>\
               </w:rPr><w:t>天还没有亮，船就已经出了港口，风从东南边吹过来。</w:t></w:r>";
    let paragraph = format!("<w:p w:rsidR=\"00A1B2C3\">{}</w:p>", run.repeat(8));
    let mut body = String::new();
    for chapter in 1..=100 {
        body.push_str(&format!(
            "<w:p><w:r><w:t>第{chapter}章 出海</w:t></w:r></w:p>"
        ));
        body.push_str(&paragraph.repeat(52));
    }
    let file = docx(&body);
    let started = std::time::Instant::now();
    let preview = import::open("长书.docx", &file).unwrap();
    let opened = started.elapsed();
    let summary = preview.summary(import_id());
    let summed = started.elapsed();
    let manuscript = preview.manuscript(RevisionChoice::AsMarks);
    println!(
        "{} 字，XML {} MB，读 {opened:?}，到总账 {summed:?}，到稿件 {:?}",
        summary.characters,
        body.len() >> 20,
        started.elapsed()
    );
    assert!(summary.characters > 990_000);
    assert_eq!(summary.chapters, 100);
    assert_eq!(manuscript.paragraphs.len(), 5300);
}
