//! 段落标记和旁边的字是两个人分别删的：退回一处、接受另一处，藏着的字也不许露。

use ai7_docx::{
    export::Built,
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::ParagraphId,
    ops::manuscript::{EditChange, Half, TextChange},
};

use super::{
    Book,
    library::{Desk, stock},
    make::{docx, para, plain},
    reader::{self, View, dressed},
    veils::{ALL, EDITS, STYLES, check, dress},
};

const UNSEEN: &str = "<w:pStyle w:val=\"Unseen\"/>";
const SHOWS: &str = "<w:vanish w:val=\"0\"/>";

fn by(id: u32, who: &str) -> String {
    format!("w:id=\"{id}\" w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\"")
}

/// 一段，段落标记是甲删掉的。
fn torn(id: u32, style: &str, inner: &str) -> String {
    let mark = format!("<w:rPr><w:del {}/></w:rPr>", by(id, "甲"));
    para(&format!("<w:pPr>{style}{mark}</w:pPr>{inner}"))
}

/// `who` 删掉的一截字。
fn cut(id: u32, who: &str, look: &str, text: &str) -> String {
    let run = dress(look, text).replace("w:t>", "w:delText>");
    let run = run.replace("<w:t ", "<w:delText ");
    format!("<w:del {}>{run}</w:del>", by(id, who))
}

fn text(paragraph: ParagraphId, start: u32, end: u32, text: &str) -> EditChange {
    EditChange::Text(TextChange {
        paragraph,
        start,
        end,
        text: text.into(),
        before_anchors: false,
    })
}

fn edited(book: &Book, change: impl Fn(&Desk)) -> [Built; 4] {
    let library = stock(book);
    let desk = library.desk();
    change(&desk);
    let now = desk.book(book, None);
    desk.close();
    ALL.map(|options| check(&now, options).unwrap_or_else(|why| panic!("{options:?}\n{why}")))
}

fn body(built: &Built) -> String {
    String::from_utf8(reader::unzip(&built.bytes)["word/document.xml"].clone()).unwrap()
}

/// `words` 这几个字在这种读法里各是什么样子。
fn sights(built: &Built, view: View, words: &str) -> String {
    let all = dressed(&built.bytes, view).concat();
    let mine = all.iter().filter(|one| words.contains(one.letter));
    mine.map(|one| one.sight).collect()
}

/// `words` 所在的那个 run 直接写的格式。
fn look(built: &Built, words: &str) -> String {
    let body = body(built);
    let at = body.find(words).unwrap();
    let run = body[..at].rfind("<w:r>").unwrap();
    body[run..at].to_string()
}

/// 乙删的字旁边留着一个写明不藏的，靠段落样式藏着的、表格藏着的各一份。
fn parted() -> [Vec<u8>; 2] {
    let inner = cut(2, "乙", "", "暗号") + &dress(SHOWS, "明");
    let free = plain("头一段。") + &torn(1, UNSEEN, &inner) + &plain("后段。") + &plain("末段。");
    let cell = torn(1, "", &inner)
        + &para(&format!("<w:pPr>{UNSEEN}</w:pPr>{}", dress("", "后段。")))
        + &plain("格末");
    let table = format!(
        "<w:tbl><w:tblPr><w:tblStyle w:val=\"Ghost\"/></w:tblPr><w:tblGrid><w:gridCol/></w:tblGrid>\
         <w:tr><w:tc>{cell}</w:tc></w:tr></w:tbl>"
    );
    let table = plain("头一段。") + &table + &plain("末段。");
    [free, table].map(|one| docx(&one, &[("styles", STYLES)]))
}

/// 一处没改的照抄，要说一声，不引那几个字；改过别处的补上隐藏，退回乙的、再接受甲的也不露。
#[test]
fn hidden_words_someone_else_deleted_stay_hidden_when_only_they_come_back() {
    for file in parted() {
        for choice in [IntoText, AsMarks] {
            let book = Book::open(file.clone(), choice);
            // 转成标记收的，甲删掉的段落标记另写成说明，不会照抄。
            if choice == IntoText {
                let built = check(&book, EDITS).unwrap();
                assert_eq!(
                    body(&built),
                    String::from_utf8(reader::unzip(&file)["word/document.xml"].clone()).unwrap()
                );
                let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
                assert_eq!(said.len(), 1, "{said:?}");
                assert!(said[0].contains("原来藏着的 2 个字就会露出来"), "{said:?}");
                assert!(
                    !said[0].contains('暗') && !said[0].contains('号'),
                    "{said:?}"
                );
                // 照抄的，真的会露：这条路要说的就是它。
                assert_eq!(sights(&built, View::Back, "暗号"), "见见");
            }

            let all = edited(&book, |desk| {
                let one = desk.paragraphs()[0].id;
                desk.edit(vec![text(one, 1, 1, "新")]).unwrap();
            });
            for built in &all[1..3] {
                assert!(built.lost.is_empty(), "{:?}", built.lost);
                assert_eq!(sights(built, View::Back, "暗号"), "藏藏");
                assert_eq!(sights(built, View::Reject, "暗号"), "藏藏");
                assert_eq!(sights(built, View::Back, "明"), "见");
                assert!(choice == AsMarks || look(built, "暗号").contains("<w:vanish/>"));
            }
        }
    }
}

/// 字是编辑自己删的，段落标记是作者删的，也是两个人。
#[test]
fn hidden_words_the_editor_deleted_beside_a_deleted_mark_stay_hidden() {
    let inner = dress("", "暗号") + &dress(SHOWS, "明");
    let out = plain("头一段。") + &torn(1, UNSEEN, &inner) + &plain("后段。") + &plain("末段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&out, &[("styles", STYLES)]), choice);
        let all = edited(&book, |desk| {
            let one = desk.paragraphs()[1].id;
            desk.edit(vec![text(one, 0, 2, "")]).unwrap();
        });
        for built in &all[1..3] {
            assert_eq!(sights(built, View::Back, "暗号"), "藏藏", "{}", body(built));
            assert_eq!(sights(built, View::Reject, "暗号"), "藏藏");
        }
    }
}

/// 反过来，字是作者删的，编辑又把两段并成一段。
#[test]
fn hidden_words_the_author_deleted_stay_hidden_when_the_editor_joins() {
    let inner = cut(2, "乙", "", "暗号") + &dress(SHOWS, "明");
    let line = para(&format!("<w:pPr>{UNSEEN}</w:pPr>{inner}"));
    let out = plain("头一段。") + &line + &plain("后段。") + &plain("末段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&out, &[("styles", STYLES)]), choice);
        for kept in [Half::Front, Half::Rear] {
            let all = edited(&book, |desk| {
                let now = desk.paragraphs();
                let (front, rear) = (now[1].id, now[2].id);
                desk.edit(vec![EditChange::Merge { front, rear, kept }])
                    .unwrap();
            });
            for built in &all[1..3] {
                assert_eq!(sights(built, View::Back, "暗号"), "藏藏", "{}", body(built));
                assert_eq!(sights(built, View::Reject, "暗号"), "藏藏");
            }
        }
    }
}

/// 同一个人连字带段落标记一起删的，Word 当一处修订，退回接受都是一起的：不用说，也不另写。
#[test]
fn a_paragraph_deleted_whole_is_left_as_it_is() {
    let inner = dress(SHOWS, "明") + &cut(2, "甲", "", "暗号");
    let out = plain("头一段。") + &torn(1, UNSEEN, &inner) + &plain("后段。") + &plain("末段。");
    for choice in [IntoText, AsMarks] {
        let book = Book::open(docx(&out, &[("styles", STYLES)]), choice);
        let built = check(&book, EDITS).unwrap();
        assert!(built.lost.is_empty(), "{:?}", built.lost);
    }
    // 编辑整段删掉的藏着的字，也照原样删。
    let whole = para(&format!("<w:pPr>{UNSEEN}</w:pPr>{}", dress("", "暗号")));
    let out = plain("头一段。") + &whole + &plain("后段。");
    let book = Book::open(docx(&out, &[("styles", STYLES)]), IntoText);
    let all = edited(&book, |desk| {
        let paragraph = desk.paragraphs()[1].id;
        desk.edit(vec![EditChange::Remove { paragraph }]).unwrap();
    });
    assert!(!look(&all[1], "暗号").contains("vanish"));
}
