//! 测试里现拼的小 Word 文件。文字全部自拟。

use std::{
    fmt::Write as _,
    io::{Cursor, Write as _},
};

const W: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
                 xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MIME: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml";

/// 一个 run。
pub fn run(text: &str) -> String {
    format!("<w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r>")
}

pub fn bold(text: &str) -> String {
    format!("<w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">{text}</w:t></w:r>")
}

pub fn para(inner: &str) -> String {
    format!("<w:p>{inner}</w:p>")
}

pub fn plain(text: &str) -> String {
    para(&run(text))
}

/// 正文是 `body`；`parts` 是另加的部件：类型（如 `comments`）和根元素里面的内容。
pub fn docx(body: &str, parts: &[(&str, &str)]) -> Vec<u8> {
    let mut types = format!(
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
         <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
         <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
         <Override PartName=\"/word/document.xml\" ContentType=\"{MIME}.document.main+xml\"/>"
    );
    let mut rels = String::from(
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
    );
    let mut files = vec![(
        "word/document.xml".to_string(),
        format!("<w:document {W}><w:body>{body}</w:body></w:document>"),
    )];
    for (nth, (kind, inner)) in parts.iter().enumerate() {
        let root = match *kind {
            "header" => "hdr",
            other => other,
        };
        let _ = write!(
            types,
            "<Override PartName=\"/word/{kind}.xml\" ContentType=\"{MIME}.{kind}+xml\"/>"
        );
        let _ = write!(
            rels,
            "<Relationship Id=\"rId{nth}\" Type=\"{OFFICE}/{kind}\" Target=\"{kind}.xml\"/>"
        );
        files.push((
            format!("word/{kind}.xml"),
            format!("<w:{root} {W}>{inner}</w:{root}>"),
        ));
    }
    types.push_str("</Types>");
    rels.push_str("</Relationships>");
    files.push(("[Content_Types].xml".into(), types));
    files.push(("word/_rels/document.xml.rels".into(), rels));
    files.push((
        "_rels/.rels".into(),
        format!(
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
             <Relationship Id=\"rId1\" Type=\"{OFFICE}/officeDocument\" Target=\"word/document.xml\"/></Relationships>"
        ),
    ));
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in files {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

/// 一张图。
pub fn image(id: u32) -> String {
    format!(
        "<w:r><w:drawing><a:blip xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" r:embed=\"rI{id}\"/></w:drawing></w:r>"
    )
}

/// 拆开改过的部件装回去。
pub fn zipped(files: &std::collections::BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in files {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(content).unwrap();
    }
    zip.finish().unwrap().into_inner()
}
