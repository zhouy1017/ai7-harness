//! Word 到中间结构、章节预览和问题清单。
//!
//! 只在内存里读交进来的字节：不改原件，不写盘，不联网，不解析外部实体，不运行任何东西。
//! 读不了的照 [`ImportRefused`] 说原因。出错时不带文件内容。
//!
//! 入口是 [`open`]：得到一份 [`Preview`]，看章节、改章节，确认时用 [`Preview::manuscript`]
//! 取要存的样子。丢掉 `Preview` 就是取消。写库由服务做。
//!
//! 另有 [`plain_paragraphs`]，是骨架时期的简单读法，服务和实验工具还在用。

mod chapters;
mod combine;
mod doc;
mod fields;
mod image;
mod marks;
mod numbering;
mod numerals;
mod own;
mod package;
mod preview;
mod read;
mod split;
mod styles;
mod xml;

use std::{
    io::{Read, Seek},
    panic::{AssertUnwindSafe, catch_unwind},
};

use quick_xml::{Reader, escape::resolve_predefined_entity, events::Event};
use zip::ZipArchive;

pub use ai7_protocol::{
    error::ImportRefused,
    ops::{
        import::{HiddenWhy, ImportChange, ImportHow, ImportIssueKind, ImportWhat, RevisionChoice},
        manuscript::{ImageType, NotShownWhy as ImageNotShown, OriginalImage, Part},
    },
};
pub use image::image;
pub use marks::{Annotation, Concealed, Manuscript, Opening, Reply, Suggestion};
pub use own::Exported;
pub use preview::{NoSuchParagraph, Preview};

/// 交进来的文件最大多少。初值。
pub const MAX_FILE_MB: u32 = 512;

/// 旧版 .doc 和加了密的 docx 都装在这种容器里。
const COMPOUND: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/// 读一份稿件文件。按内容认格式，不看扩展名；`file_name` 只用来建议书名和给编辑看。
pub fn open(file_name: &str, bytes: &[u8]) -> Result<Preview, ImportRefused> {
    if bytes.len() > (MAX_FILE_MB as usize) << 20 {
        return Err(ImportRefused::TooLarge {
            limit_mb: MAX_FILE_MB,
        });
    }
    // 解析别人给的文件，哪一步想不到的写法都不能拖垮服务。
    catch_unwind(AssertUnwindSafe(|| {
        if bytes.starts_with(&COMPOUND) {
            let converted = doc::convert(bytes)?;
            let loaded = read::read(&converted.docx)?;
            Preview::new(file_name, loaded, Some(converted.docx), converted.lost)
        } else if bytes.starts_with(b"PK") {
            Preview::new(file_name, read::read(bytes)?, None, Vec::new())
        } else {
            Err(ImportRefused::NotWord)
        }
    }))
    .unwrap_or(Err(ImportRefused::Damaged))
}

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
