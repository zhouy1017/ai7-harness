//! Word 到中间结构、章节预览和问题清单。
//!
//! 只在内存里读交进来的字节：不改原件，不写盘，不联网，不解析外部实体，不运行任何东西。
//! 读不了的照 [`ImportRefused`] 说原因。出错时不带文件内容。
//!
//! 入口是 [`open`]：得到一份 [`Preview`]，看章节、改章节，确认时用 [`Preview::manuscript`]
//! 取要存的样子。丢掉 `Preview` 就是取消。写库由服务做。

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
mod sight;
mod split;
mod styles;
mod xml;

use std::panic::{AssertUnwindSafe, catch_unwind};

pub use ai7_protocol::{
    error::ImportRefused,
    ops::{
        import::{HiddenWhy, ImportChange, ImportHow, ImportIssueKind, ImportWhat, RevisionChoice},
        manuscript::{ImageType, NotShownWhy as ImageNotShown, OriginalImage, Part},
    },
};
pub(crate) use combine::composed;
pub use image::image;
pub(crate) use marks::moved_out;
pub use marks::{Annotation, Concealed, Manuscript, Opening, Reply, Suggestion};
pub use own::{Exported, old_reply, own_mark, own_reply, without_code};
pub use preview::{NoSuchParagraph, Preview};
pub(crate) use sight::{Fix, Ground, Sight, Stress, Want};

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
