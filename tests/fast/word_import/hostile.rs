//! 坏的、加密的、超大的、恶意的文件：各说各的原因，不崩溃。

use std::io::{Cursor, Read, Write};

use ai7_docx::{
    import::{self, ImportRefused as Refused},
    model::View,
};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::*;

#[test]
fn every_refused_sample_has_its_own_reason() {
    let reason = |name| open(name).err();
    assert_eq!(reason("macro.docx"), Some(Refused::HasMacros));
    assert_eq!(
        reason("external-entity.docx"),
        Some(Refused::OutsideContent)
    );
    assert!(matches!(
        reason("oversized.docx"),
        Some(Refused::TooLarge { limit_mb: 100.. })
    ));
    assert_eq!(reason("damaged.docx"), Some(Refused::Damaged));
    assert_eq!(reason("encrypted.docx"), Some(Refused::Encrypted));
    assert_eq!(reason("old-format.docx"), Some(Refused::OldFormat));
    assert_eq!(
        import::open("a.docx", b"%PDF-1.7 not word").err(),
        Some(Refused::NotWord)
    );
    assert_eq!(import::open("a.docx", b"").err(), Some(Refused::NotWord));
}

/// 在一份好样例上改几个部件：同名的换掉，新的加上。
fn repack(changes: &[(&str, &str)]) -> Vec<u8> {
    let original = sample("tests/fixtures09/word/point-comment.docx");
    let mut from = ZipArchive::new(Cursor::new(original)).unwrap();
    let mut into = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default();
    for at in 0..from.len() {
        let mut file = from.by_index(at).unwrap();
        let name = file.name().unwrap().into_owned();
        if changes.iter().any(|(changed, _)| *changed == name) {
            continue;
        }
        let mut content = Vec::new();
        file.read_to_end(&mut content).unwrap();
        into.start_file(name, options).unwrap();
        into.write_all(&content).unwrap();
    }
    for (name, content) in changes {
        into.start_file(*name, options).unwrap();
        into.write_all(content.as_bytes()).unwrap();
    }
    into.finish().unwrap().into_inner()
}

const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;

fn document(body: &str) -> String {
    let r = r#"xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
    format!("<w:document {W} {r}><w:body>{body}</w:body></w:document>")
}

fn refusal(changes: &[(&str, &str)]) -> Option<Refused> {
    import::open("x.docx", &repack(changes)).err()
}

#[test]
fn entity_expansion_is_refused_without_expanding() {
    let mut types = String::from("<!DOCTYPE w:document [<!ENTITY a0 \"哈哈哈哈哈哈哈哈\">");
    for level in 1..12 {
        let ten = format!("&a{};", level - 1).repeat(10);
        types += &format!("<!ENTITY a{level} \"{ten}\">");
    }
    types += "]>";
    let bomb = types + &document("<w:p><w:r><w:t>&a11;</w:t></w:r></w:p>");
    assert_eq!(
        refusal(&[("word/document.xml", &bomb)]),
        Some(Refused::Damaged)
    );
    // 没有声明的实体同样不认。
    let unknown = document("<w:p><w:r><w:t>&outside;</w:t></w:r></w:p>");
    assert_eq!(
        refusal(&[("word/document.xml", &unknown)]),
        Some(Refused::Damaged)
    );
}

#[test]
fn paths_that_leave_the_package_are_refused() {
    for name in [
        "../evil.xml",
        "word/../../evil.xml",
        "/etc/passwd",
        "word\\..\\a",
    ] {
        assert_eq!(refusal(&[(name, "x")]), Some(Refused::Damaged), "{name}");
    }
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../../outside.xml"/>
    </Relationships>"#;
    assert_eq!(
        refusal(&[("word/_rels/document.xml.rels", rels)]),
        Some(Refused::Damaged)
    );
}

#[test]
fn a_body_part_outside_the_file_is_refused() {
    for kind in ["aFChunk", "subDocument"] {
        let rels = format!(
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rX" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="file:///c:/secret.docx" TargetMode="External"/>
            </Relationships>"#
        );
        assert_eq!(
            refusal(&[("word/_rels/document.xml.rels", &rels)]),
            Some(Refused::OutsideContent),
            "{kind}"
        );
    }
}

#[test]
fn linked_pictures_are_never_fetched() {
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rP" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="http://127.0.0.1:1/a.png" TargetMode="External"/>
    </Relationships>"#;
    let body = document(
        r#"<w:p><w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:link="rP"/></w:drawing></w:r><w:r><w:t>图旁</w:t></w:r></w:p>"#,
    );
    let file = repack(&[
        ("word/document.xml", &body),
        ("word/_rels/document.xml.rels", rels),
    ]);
    let preview = import::open("x.docx", &file).unwrap();
    assert_eq!(preview.document().lay_out(View::Clean)[0].text, "图旁");
    use ai7_docx::import::{ImageNotShown, OriginalImage, Part};
    assert_eq!(
        import::image(&file, Part::Body, "rP").unwrap(),
        OriginalImage::NotShown {
            why: ImageNotShown::Outside
        }
    );
}

#[test]
fn a_picture_is_taken_out_of_the_original_on_demand() {
    use ai7_docx::import::{ImageNotShown, ImageType, OriginalImage, Part};
    let file = sample("tests/fixtures09/word/revised.docx");
    let shown = import::image(&file, Part::Body, "rImage").unwrap();
    assert!(matches!(
        shown,
        OriginalImage::Shown {
            media_type: ImageType::Png,
            ..
        }
    ));
    assert_eq!(
        import::image(&file, Part::Body, "rNothing").unwrap(),
        OriginalImage::NotShown {
            why: ImageNotShown::Missing
        }
    );
}

#[test]
fn depth_and_sheer_number_have_limits() {
    let deep = document(&format!(
        "{}{}",
        "<w:sdt><w:sdtContent>".repeat(5000),
        "</w:sdtContent></w:sdt>".repeat(5000)
    ));
    assert_eq!(
        refusal(&[("word/document.xml", &deep)]),
        Some(Refused::Damaged)
    );
    let many = document(&"<w:p/>".repeat(600_000));
    assert!(matches!(
        refusal(&[("word/document.xml", &many)]),
        Some(Refused::TooLarge { .. })
    ));
}

#[test]
fn text_in_wrappers_nobody_knows_is_still_read() {
    let body = document(
        "<w:p><w:smartTag><w:customXml><w:r><w:t>甲</w:t></w:r></w:customXml></w:smartTag>\
         <w:someday><w:r><w:t>乙</w:t></w:r></w:someday><w:dir><w:r><w:t>丙</w:t></w:r></w:dir>\
         <w:fldSimple w:instr=\"PAGE\"><w:r><w:t>丁</w:t></w:r></w:fldSimple></w:p>\
         <w:p><w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:t>没有收尾的域里的字</w:t></w:r></w:p>",
    );
    let file = repack(&[("word/document.xml", &body)]);
    let preview = import::open("x.docx", &file).unwrap();
    let laid = preview.document().lay_out(View::Clean);
    let texts: Vec<_> = laid.iter().map(|one| &*one.text).collect();
    assert_eq!(texts, ["甲乙丙丁", "没有收尾的域里的字"]);
}

#[test]
fn deep_but_allowed_nesting_is_read() {
    let body = document(&format!(
        "{}<w:p><w:r><w:t>深处</w:t></w:r></w:p>{}",
        "<w:sdt><w:sdtContent>".repeat(120),
        "</w:sdtContent></w:sdt>".repeat(120)
    ));
    let preview = import::open("x.docx", &repack(&[("word/document.xml", &body)])).unwrap();
    assert_eq!(preview.document().lay_out(View::Clean)[0].text, "深处");
}

/// 一大段里塞满软回车和几千行的合并格：也要很快读完。
#[test]
fn large_odd_shapes_stay_fast() {
    let long = format!(
        "<w:p>{}</w:p>",
        "<w:r><w:t>很长的一句话。</w:t><w:br/></w:r>".repeat(60_000)
    );
    let row = |merge| {
        format!(
            "<w:tr><w:tc><w:tcPr><w:vMerge{merge}/></w:tcPr><w:p><w:r><w:t>格</w:t></w:r></w:p></w:tc></w:tr>"
        )
    };
    let table = format!(
        "<w:tbl>{}{}</w:tbl>",
        row(" w:val=\"restart\""),
        row("").repeat(20_000)
    );
    let body = document(&format!("{long}{table}"));
    let preview = import::open("x.docx", &repack(&[("word/document.xml", &body)])).unwrap();
    let stored = preview.manuscript(import::RevisionChoice::IntoText);
    let last = stored.paragraphs.last().unwrap().cell.unwrap();
    assert_eq!((last.row, last.row_span, last.rows), (0, 20_001, 20_001));
}

/// 截断和翻字节的文件：要么读出来，要么说原因，不许崩。
#[test]
fn mangled_files_never_crash() {
    for path in [
        "tests/fixtures09/word/revised.docx",
        "tests/fixtures09/word-doc/sample.doc",
    ] {
        let good = sample(path);
        for cut in (0..good.len()).step_by(good.len() / 60 + 1) {
            let _ = import::open("x", &good[..cut]);
        }
        let mut seed = 0x2026_u64;
        for _ in 0..300 {
            let mut bad = good.clone();
            for _ in 0..4 {
                seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                let at = (seed >> 33) as usize % bad.len();
                bad[at] ^= (seed >> 8) as u8 | 1;
            }
            let _ = import::open("x", &bad);
        }
    }
}
