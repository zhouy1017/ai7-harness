//! Word 到中间结构。
//!
//! 现在只有 [`plain_paragraphs`]：骨架要有一本真书可以打开，就按先后取出正文各段的文字。
//! 它不认标题、表格、脚注、批注和修订，也不设大小上限，正式导入（T-202）做好后删掉。

use std::io::{Read, Seek};

use quick_xml::{Reader, escape::resolve_predefined_entity, events::Event};
use zip::ZipArchive;

/// 不是读得懂的 Word 文件。里面不带文件内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotReadable;

/// 正文里的段落，按先后。表格里的段落也在内，文本框里的不取。
pub fn plain_paragraphs(file: impl Read + Seek) -> Result<Vec<String>, NotReadable> {
    let mut xml = String::new();
    ZipArchive::new(file)
        .map_err(|_| NotReadable)?
        .by_name("word/document.xml")
        .map_err(|_| NotReadable)?
        .read_to_string(&mut xml)
        .map_err(|_| NotReadable)?;

    let mut reader = Reader::from_str(&xml);
    let mut found = Vec::new();
    let mut paragraph: Option<String> = None;
    let mut in_text = false;
    loop {
        match reader.read_event().map_err(|_| NotReadable)? {
            Event::Start(tag) => match tag.name().as_ref() {
                "w:p" => paragraph = Some(String::new()),
                "w:t" => in_text = true,
                "w:drawing" | "w:pict" | "mc:AlternateContent" => {
                    reader.read_to_end(tag.name()).map_err(|_| NotReadable)?;
                }
                _ => {}
            },
            Event::Empty(tag) => match (tag.name().as_ref(), &mut paragraph) {
                ("w:p", _) => found.push(String::new()),
                ("w:tab", Some(text)) => text.push('\t'),
                ("w:br" | "w:cr", Some(text)) => text.push('\n'),
                _ => {}
            },
            Event::Text(part) if in_text => {
                if let Some(text) = &mut paragraph {
                    text.push_str(&part.xml10_content());
                }
            }
            Event::GeneralRef(part) if in_text => {
                if let Some(text) = &mut paragraph {
                    match part.resolve_char_ref().map_err(|_| NotReadable)? {
                        Some(one) => text.push(one),
                        None => text.push_str(resolve_predefined_entity(&part).ok_or(NotReadable)?),
                    }
                }
            }
            Event::End(tag) => match tag.name().as_ref() {
                "w:p" => found.extend(paragraph.take()),
                "w:t" => in_text = false,
                _ => {}
            },
            Event::Eof => return Ok(found),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Cursor, Write},
        path::Path,
    };

    use zip::{ZipWriter, write::SimpleFileOptions};

    use super::*;

    #[test]
    fn a_public_sample_book_reads_in_order() {
        let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../SampleBooks");
        let read = |name: &str| {
            plain_paragraphs(std::fs::File::open(samples.join(name)).unwrap()).unwrap()
        };
        // 有字的段数和 SampleBooks/README.md 记的一样。
        let sample1 = read("sample1.docx");
        assert_eq!(sample1.iter().filter(|text| !text.is_empty()).count(), 97);
        let nahan = read("luxun-nahan.docx");
        assert_eq!(nahan.len(), 1006);
        assert_eq!(nahan[0], "呐喊");
    }

    #[test]
    fn escaped_characters_and_breaks_are_kept() {
        let xml = "<w:document><w:body><w:p><w:r><w:t>甲&amp;乙&#x20BB7;</w:t><w:br/>\
                   <w:t xml:space=\"preserve\"> 丙</w:t><w:instrText>域</w:instrText></w:r></w:p>\
                   <w:p/></w:body></w:document>";
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("word/document.xml", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
        let file = zip.finish().unwrap();
        assert_eq!(
            plain_paragraphs(file),
            Ok(vec!["甲&乙𠮷\n 丙".into(), "".into()])
        );
        assert_eq!(
            plain_paragraphs(Cursor::new(b"not a zip")),
            Err(NotReadable)
        );
    }
}
