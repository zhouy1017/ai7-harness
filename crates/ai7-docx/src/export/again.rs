//! 认出上回写好的那一份：文件换名成功、记账以前断了的，再来时只补账，不再写一遍。

use super::{
    Built, Failed, Request,
    build::{Texts, build, main_part},
    marks::{EDITOR, time},
    package::Package,
};
use crate::import;

/// 现成的文件 `found` 是不是 `request` 做出来的同一份。是的话给出它上面写的导出时间。
///
/// 编辑的修订上写着导出的时间，晚一秒做出来的字节就不同，所以照文件上的时间重做一遍再比，
/// 一个字节也不能差。编辑用 Word 打开存过的、别的文件，都不是。
pub fn same(
    found: &[u8],
    built: &Built,
    request: &Request<'_>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Option<i64>, Failed> {
    if found == built.bytes {
        return Ok(Some(request.at));
    }
    let Some(at) = exported_at(found, &built.number, request.offset) else {
        return Ok(None);
    };
    let again = build(&Request { at, ..*request }, cancelled)?;
    Ok((again.bytes == found).then_some(at))
}

/// 记着这个导出号的文件是什么时候导出的：编辑署名的修订里最晚的那个时间。
fn exported_at(found: &[u8], number: &str, offset: i32) -> Option<i64> {
    // 先照导入的规矩读一遍：编辑选中的可以是任何文件，坏的、太大的在这里就挡下。
    import::open("现成的.docx", found).ok()?;
    let mut package = Package::open(found).ok()?;
    if package.exported().ok()?? != number {
        return None;
    }
    let main = main_part(&mut package).ok()?;
    let rels = package.rels(&main).ok()?;
    let texts = Texts::read(&mut package, &main, &rels).ok()?;
    let mut last = String::new();
    for part in texts.parts.iter().flatten() {
        part.root.walk(&mut |one| {
            if one.attr("w:author") == Some(EDITOR)
                && let Some(date) = one.attr("w:date")
                && *date > *last
            {
                last = date.to_string();
            }
        });
    }
    moment(&last, offset)
}

/// 文件里写的时间是哪一刻。不是 [`time`] 写得出来的，没有。
fn moment(date: &str, offset: i32) -> Option<i64> {
    // 写法固定的时间，先后和字的先后一样，所以二分着找，不另写一份反着算的公历。到公元 9999 年为止。
    let (mut low, mut high) = (0, 253_402_300_800_i64);
    while low < high {
        let middle = low + (high - low) / 2;
        match *time(middle, offset) < *date {
            true => low = middle + 1,
            false => high = middle,
        }
    }
    (time(low, offset) == date).then_some(low)
}
