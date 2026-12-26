//! 上回写好、没来得及记账的那一份，再来时认得出来：只看是不是同一份，不看导出的时间。

use ai7_docx::{
    export::{Built, ExportOptions, build, same},
    import::RevisionChoice::AsMarks,
};
use ai7_protocol::ops::marks::MarkSource;

use super::{
    AT, Book,
    make::{para, plain, run},
    places::{ALL, HIDDEN, SHOWN, comments, ins, noted, open},
    reader,
};

fn book() -> Book {
    let texts = comments(&[(1, "甲", "多高？")]);
    let body = [
        para(&format!("{}{}", noted(1, &run("灯塔")), run("很高。"))),
        para(&format!(
            "{}{}",
            run("潮水"),
            ins(3, "编辑", &run("记得船。"))
        )),
        plain("末段。"),
    ];
    let mut book = open(&body, &[("comments", &texts)], AsMarks);
    book.replace(0, "很高", "极高");
    book.suggest(1, "潮水", "海水").source = MarkSource::Editor;
    book.comment(2, "末", "再看看。");
    book
}

fn at(book: &Book, options: ExportOptions, at: i64) -> Built {
    build(&book.request(options, at), &|| false).unwrap()
}

/// 那份文件和这回做的是不是同一份，上面写的是什么时候。
fn found(book: &Book, options: ExportOptions, file: &[u8]) -> Option<i64> {
    let request = book.request(options, AT + 90);
    let built = build(&request, &|| false).unwrap();
    same(file, &built, &request, &|| false).unwrap()
}

#[test]
fn a_file_written_before_is_the_same_file() {
    let book = book();
    for options in ALL {
        let first = at(&book, options, AT + 7);
        // 编辑改过的地方写成修订的，上面有时间；别的做多少遍都是一样的字节。
        let when = if options.show_edits { AT + 7 } else { AT + 90 };
        assert_eq!(found(&book, options, &first.bytes), Some(when));
    }
}

#[test]
fn anything_else_is_another_file() {
    let old = book();
    let first = at(&old, SHOWN, AT + 7).bytes;
    let mut changed = book();
    changed.replace(2, "末", "尾");
    assert_eq!(found(&changed, SHOWN, &first), None);
    assert_eq!(found(&old, HIDDEN, &first), None);
    // 用别的软件打开存过：导出号还在，字动过。
    let mut files = reader::unzip(&first);
    let body = files.get_mut("word/document.xml").unwrap();
    *body = String::from_utf8(body.clone())
        .unwrap()
        .replace("末段", "尾段")
        .into_bytes();
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, content) in files {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        std::io::Write::write_all(&mut zip, &content).unwrap();
    }
    let saved = zip.finish().unwrap().into_inner();
    assert_eq!(found(&old, SHOWN, &saved), None);
    for other in [&b""[..], b"PK", b"hello", &old.original] {
        assert_eq!(found(&old, SHOWN, other), None);
        assert_eq!(found(&old, ExportOptions::CLEAN, other), None);
    }
}
