//! 旧版 .doc（Word 97–2003，格式见微软公开的 [MS-DOC]）转成一份 docx，再走同一条读法。
//!
//! 转过去的是会进稿件、会影响章节和会列给编辑的那些：正文、脚注、尾注、批注、修订、表格、标题样式、
//! 自动编号、域显示的字、隐藏文字的几样格式。版式、页眉页脚、图片和文本框不转，逐类列明。
//! 原件不动；转换出来的这一份和原件一起收着。
//!
//! 文件是别人给的：每一处偏移都先查过再用，读不通就说转换不了，不猜。

mod parts;
mod write;

use std::io::{Cursor, Read};

use ai7_protocol::ops::import::{ImportHow, ImportItem, ImportWhat};

use super::ImportRefused;

pub(super) struct Converted {
    pub docx: Vec<u8>,
    pub lost: Vec<ImportItem>,
}

/// 读不通。
const BROKEN: ImportRefused = ImportRefused::OldFormat;

/// 正文、注、批注这些加起来最多多少个字符。
const MAX_CHARACTERS: usize = 10_000_000;

pub(super) fn convert(bytes: &[u8]) -> Result<Converted, ImportRefused> {
    let Ok(mut file) = cfb::CompoundFile::open(Cursor::new(bytes)) else {
        // 有的软件把加密外壳的目录排得不合规矩，库打不开；目录项的名字还认得出。
        let name: Vec<u8> = "EncryptedPackage"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let encrypted = bytes.windows(name.len()).any(|window| window == name);
        return Err(match encrypted {
            true => ImportRefused::Encrypted,
            false => ImportRefused::Damaged,
        });
    };
    // 加了密的 docx 也装在这种容器里。
    if file.exists("/EncryptedPackage") || file.exists("/EncryptionInfo") {
        return Err(ImportRefused::Encrypted);
    }
    if !file.exists("/WordDocument") {
        return Err(ImportRefused::NotWord);
    }
    if file.exists("/Macros/VBA") {
        return Err(ImportRefused::HasMacros);
    }
    let mut stream = |name: &str| -> Result<Vec<u8>, ImportRefused> {
        let mut content = Vec::new();
        if file.exists(name) {
            file.open_stream(name)
                .map_err(|_| ImportRefused::Damaged)?
                .take(bytes.len() as u64)
                .read_to_end(&mut content)
                .map_err(|_| ImportRefused::Damaged)?;
        }
        Ok(content)
    };
    let main = stream("/WordDocument")?;
    let flags = parts::u16_at(&main, 0x0a)?;
    if parts::u16_at(&main, 0)? != 0xa5ec {
        return Err(BROKEN);
    }
    if flags & 0x0100 != 0 {
        return Err(ImportRefused::Encrypted);
    }
    let table = stream(match flags & 0x0200 {
        0 => "/0Table",
        _ => "/1Table",
    })?;
    let data = stream("/Data")?;
    let source = parts::Source::read(&main, &table, &data)?;
    let written = write::docx(&source)?;

    let mut lost = vec![ImportItem {
        what: ImportWhat::OldFormat,
        how: ImportHow::Changed,
        count: 1,
    }];
    for (what, any) in [
        (ImportWhat::HeadersAndFooters, source.has_headers()),
        (ImportWhat::TextBoxes, source.has_text_boxes()),
        // 快速保存留下的属性简写没有套上。
        (ImportWhat::OldFormat, source.unread),
    ] {
        if any {
            lost.push(ImportItem {
                what,
                how: ImportHow::LeftOut,
                count: 1,
            });
        }
    }
    Ok(Converted {
        docx: written,
        lost,
    })
}
