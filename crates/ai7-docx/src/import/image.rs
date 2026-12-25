//! 从原件取一张图。只读那一张；指向文件外面的不去取。

use ai7_protocol::ops::manuscript::{ImageType, MAX_IMAGE_BYTES, NotShownWhy, OriginalImage, Part};

use super::{ImportRefused, package::Package};

fn kind(bytes: &[u8]) -> Option<ImageType> {
    Some(match bytes {
        [0x89, b'P', b'N', b'G', ..] => ImageType::Png,
        [0xff, 0xd8, 0xff, ..] => ImageType::Jpeg,
        [b'G', b'I', b'F', b'8', ..] => ImageType::Gif,
        [b'B', b'M', ..] => ImageType::Bmp,
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => ImageType::Webp,
        _ => return None,
    })
}

/// `package` 是收下的原件（旧版 .doc 的是转换出来那一份），`part` 和 `source` 照锚点里的给。
pub fn image(package: &[u8], part: Part, source: &str) -> Result<OriginalImage, ImportRefused> {
    let mut package = Package::open(package)?;
    let main = package
        .rels("")?
        .into_iter()
        .find(|one| one.kind == "officeDocument" && !one.external)
        .map_or_else(|| "word/document.xml".to_string(), |one| one.target);
    let holder = match part {
        Part::Body => Some(main),
        Part::Footnote | Part::Endnote => {
            let wanted = match part {
                Part::Footnote => "footnotes",
                _ => "endnotes",
            };
            let rels = package.rels(&main)?.into_iter();
            rels.filter(|one| !one.external)
                .find(|one| one.kind == wanted)
                .map(|one| one.target)
        }
    };
    let not_shown = |why| Ok(OriginalImage::NotShown { why });
    let Some(holder) = holder else {
        return not_shown(NotShownWhy::Missing);
    };
    let Some(rel) = package
        .rels(&holder)?
        .into_iter()
        .find(|one| one.id == source)
    else {
        return not_shown(NotShownWhy::Missing);
    };
    if rel.external {
        return not_shown(NotShownWhy::Outside);
    }
    match package.head(&rel.target, MAX_IMAGE_BYTES) {
        None => not_shown(NotShownWhy::Missing),
        Some(bytes) if bytes.len() > MAX_IMAGE_BYTES => not_shown(NotShownWhy::TooLarge),
        Some(bytes) => match kind(&bytes) {
            Some(kind) => Ok(OriginalImage::of(kind, &bytes)),
            None => not_shown(NotShownWhy::Format),
        },
    }
}
