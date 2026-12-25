//! .doc 里的各张表：字在哪里、什么属性、样式、编号、注和批注。

use std::ops::Range;

use super::{BROKEN, MAX_CHARACTERS};
use crate::import::{ImportRefused, read::MAX_NAME};

pub(super) fn bytes_at(data: &[u8], at: usize, count: usize) -> Result<&[u8], ImportRefused> {
    at.checked_add(count)
        .and_then(|end| data.get(at..end))
        .ok_or(BROKEN)
}

pub(super) fn u8_at(data: &[u8], at: usize) -> Result<u8, ImportRefused> {
    data.get(at).copied().ok_or(BROKEN)
}

pub(super) fn u16_at(data: &[u8], at: usize) -> Result<u16, ImportRefused> {
    let bytes = bytes_at(data, at, 2)?;
    Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
}

pub(super) fn u32_at(data: &[u8], at: usize) -> Result<u32, ImportRefused> {
    let bytes = bytes_at(data, at, 4)?;
    Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

/// 长度在前的一串 UTF-16。
fn xst(data: &[u8], at: usize) -> Result<(String, usize), ImportRefused> {
    let length = usize::from(u16_at(data, at)?);
    let text = bytes_at(data, at + 2, length * 2)?;
    let (pairs, _) = text.as_chunks::<2>();
    let units: Vec<u16> = pairs.iter().map(|two| u16::from_le_bytes(*two)).collect();
    Ok((String::from_utf16_lossy(&units), 2 + length * 2))
}

/// 署名要在每一处修订、每一条批注上抄一遍，长得离谱的不收。
fn author(name: String) -> Result<String, ImportRefused> {
    match name.chars().count() > MAX_NAME {
        true => Err(ImportRefused::TooMuch),
        false => Ok(name),
    }
}

/// 一串属性修改（sprm），每个是操作码和它的参数。
pub(super) fn sprms(mut grpprl: &[u8]) -> impl Iterator<Item = (u16, &[u8])> {
    std::iter::from_fn(move || {
        let code = u16_at(grpprl, 0).ok()?;
        let (skip, length) = match code >> 13 {
            0 | 1 => (2, 1),
            2 | 4 | 5 => (2, 2),
            3 => (2, 4),
            7 => (2, 3),
            _ if code == 0xd608 => (4, usize::from(u16_at(grpprl, 2).ok()?).checked_sub(1)?),
            _ => {
                let length = usize::from(u8_at(grpprl, 2).ok()?);
                // 制表位多到 255 时另有算法，碰到就到此为止。
                if code == 0xc615 && length == 255 {
                    return None;
                }
                (3, length)
            }
        };
        let operand = bytes_at(grpprl, skip, length).ok()?;
        grpprl = &grpprl[skip + length..];
        Some((code, operand))
    })
}

/// 属性一段：文件里从 `from` 到 `to` 的字用它。
pub(super) struct Run<'a> {
    from: u32,
    to: u32,
    /// 段落属性才有。
    pub style: u16,
    pub grpprl: &'a [u8],
}

/// 按文件位置找属性。
pub(super) struct Runs<'a>(Vec<Run<'a>>);

impl<'a> Runs<'a> {
    pub(super) fn at(&self, place: u32) -> Option<&Run<'a>> {
        let upto = self.0.partition_point(|run| run.from <= place);
        let run = self.0.get(upto.checked_sub(1)?)?;
        (place < run.to).then_some(run)
    }
}

pub(super) struct Style {
    pub istd: u16,
    /// 内置样式的编号：1 到 9 是各级标题。
    pub builtin: u16,
    pub character: bool,
    pub based_on: Option<u16>,
    pub name: String,
    pub paragraph: Vec<u8>,
    pub run: Vec<u8>,
}

#[derive(Default, Clone)]
pub(super) struct Level {
    pub start: u32,
    pub format: u8,
    pub legal: bool,
    pub restart: Option<u8>,
    /// 占位的级别是 0 到 8 的控制字符。
    pub text: String,
}

pub(super) struct List {
    id: u32,
    pub levels: Vec<Level>,
}

/// 一个编号实例：用第几套定义，哪几级另外起头。
pub(super) struct Numbered {
    pub list: usize,
    pub restarts: Vec<(u32, u32)>,
    /// 整级换掉的。
    pub levels: Vec<(u32, Level)>,
}

pub(super) struct Comment {
    /// 批注标记在正文里的位置。
    pub at: u32,
    pub author: String,
    pub range: Option<Range<u32>>,
    pub text: Range<u32>,
}

pub(super) struct Note {
    pub at: u32,
    pub text: Range<u32>,
}

pub(super) struct Source<'a> {
    /// 全部字符，和每一个在文件里的位置。
    pub units: Vec<u16>,
    pub places: Vec<u32>,
    pub paragraphs: Runs<'a>,
    pub runs: Runs<'a>,
    pub data: &'a [u8],
    /// 正文、脚注、页眉、批注、尾注、文本框各占的字符区间。
    pub body: Range<u32>,
    headers: Range<u32>,
    boxes: Range<u32>,
    pub footnotes: Vec<Note>,
    pub endnotes: Vec<Note>,
    pub comments: Vec<Comment>,
    pub styles: Vec<Style>,
    pub lists: Vec<List>,
    pub numbered: Vec<Numbered>,
    /// 修订的署名。
    pub authors: Vec<String>,
    /// 节在哪里结束。
    pub section_ends: Vec<u32>,
    /// 快速保存时另记的属性：管第几个字到第几个字，按先后。
    pub patches: Vec<(Range<u32>, &'a [u8])>,
    /// 有另记的属性没有读。
    pub unread: bool,
}

/// 一张“位置表”：n+1 个字符位置，后面 n 条定长记录。
fn plc(data: &[u8], size: usize) -> Result<(Vec<u32>, Vec<&[u8]>), ImportRefused> {
    if data.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let count = data.len().checked_sub(4).ok_or(BROKEN)? / (4 + size);
    if count > MAX_CHARACTERS {
        return Err(BROKEN);
    }
    let places = (0..=count)
        .map(|nth| u32_at(data, nth * 4))
        .collect::<Result<_, _>>()?;
    let records = (0..count)
        .map(|nth| bytes_at(data, (count + 1) * 4 + nth * size, size))
        .collect::<Result<_, _>>()?;
    Ok((places, records))
}

/// 压缩存放的一个字节是哪个字。
fn expand(byte: u8) -> u16 {
    const HIGH: [u16; 32] = [
        0x80, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039,
        0x152, 0x8d, 0x8e, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
        0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x9e, 0x178,
    ];
    match byte {
        0x80..=0x9f => HIGH[usize::from(byte - 0x80)],
        _ => u16::from(byte),
    }
}

/// 属性分在 512 字节一页的几页里。`paragraph` 决定页里每条记录的样子。
fn pages<'a>(main: &'a [u8], index: &[u8], paragraph: bool) -> Result<Runs<'a>, ImportRefused> {
    let (_, records) = plc(index, 4)?;
    let mut all = Vec::new();
    for record in records {
        let number = (u32_at(record, 0)? & 0x003f_ffff) as usize;
        let page = bytes_at(main, number.checked_mul(512).ok_or(BROKEN)?, 512)?;
        let count = usize::from(page[511]);
        for nth in 0..count {
            let from = u32_at(page, nth * 4)?;
            let to = u32_at(page, nth * 4 + 4)?;
            let size = if paragraph { 13 } else { 1 };
            let offset = 2 * usize::from(u8_at(page, (count + 1) * 4 + nth * size)?);
            let (mut style, mut grpprl): (u16, &[u8]) = (0, &[]);
            if offset != 0 {
                if paragraph {
                    let (start, length) = match u8_at(page, offset)? {
                        0 => (offset + 2, 2 * usize::from(u8_at(page, offset + 1)?)),
                        short => (offset + 1, 2 * usize::from(short) - 1),
                    };
                    let both = bytes_at(page, start, length)?;
                    style = u16_at(both, 0)?;
                    grpprl = &both[2..];
                } else {
                    let length = usize::from(u8_at(page, offset)?);
                    grpprl = bytes_at(page, offset + 1, length)?;
                }
            }
            all.push(Run {
                from,
                to,
                style,
                grpprl,
            });
            if all.len() > MAX_CHARACTERS {
                return Err(BROKEN);
            }
        }
    }
    all.sort_by_key(|run| run.from);
    Ok(Runs(all))
}

fn styles(data: &[u8]) -> Result<Vec<Style>, ImportRefused> {
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let header = usize::from(u16_at(data, 0)?);
    let count = u16_at(data, 2)?;
    let base = usize::from(u16_at(data, 4)?);
    let mut at = 2 + header;
    let mut all = Vec::new();
    for istd in 0..count.min(4096) {
        let size = usize::from(u16_at(data, at)?);
        let std = bytes_at(data, at + 2, size)?;
        at += 2 + size + size % 2;
        if size == 0 {
            continue;
        }
        let builtin = u16_at(std, 0)? & 0x0fff;
        let kind = u16_at(std, 2)?;
        let based_on = kind >> 4;
        let mut upx = usize::from(u16_at(std, 4)? & 0x000f);
        let (name, length) = xst(std, base)?;
        if name.chars().count() > MAX_NAME {
            return Err(ImportRefused::TooMuch);
        }
        // 名字后面还有一个结束的零。
        let mut next = base + length + 2;
        let mut read = || -> Option<Vec<u8>> {
            if upx == 0 {
                return None;
            }
            upx -= 1;
            next += next % 2;
            let size = usize::from(u16_at(std, next).ok()?);
            let found = bytes_at(std, next + 2, size).ok()?;
            next += 2 + size;
            Some(found.to_vec())
        };
        let character = kind & 0x000f == 2;
        let paragraph = match kind & 0x000f {
            // 段落样式的头两个字节是它自己的号。
            1 => read().map_or_else(Vec::new, |one| one.get(2..).unwrap_or_default().to_vec()),
            _ => Vec::new(),
        };
        let run = match kind & 0x000f {
            1 | 2 => read().unwrap_or_default(),
            _ => Vec::new(),
        };
        all.push(Style {
            istd,
            builtin,
            character,
            based_on: (based_on != 0x0fff).then_some(based_on),
            name,
            paragraph,
            run,
        });
    }
    Ok(all)
}

/// 一级编号的定义。返回它和占的字节数。
fn level(data: &[u8], at: usize) -> Result<(Level, usize), ImportRefused> {
    let fixed = bytes_at(data, at, 28)?;
    let start = u32_at(fixed, 0)?;
    let format = fixed[4];
    let legal = fixed[5] & 0x04 != 0;
    // 不随上级重新数的，另记着从哪一级起不管。
    let restart = (fixed[5] & 0x08 != 0).then_some(fixed[26]);
    let mut next = at + 28 + usize::from(fixed[24]) + usize::from(fixed[25]);
    let (text, length) = xst(data, next)?;
    next += length;
    if text.chars().count() > MAX_NAME {
        return Err(ImportRefused::TooMuch);
    }
    let level = Level {
        start,
        format,
        legal,
        restart,
        text,
    };
    Ok((level, next - at))
}

fn lists(table: &[u8], start: usize, size: usize) -> Result<Vec<List>, ImportRefused> {
    if size == 0 {
        return Ok(Vec::new());
    }
    let count = usize::from(u16_at(table, start)?);
    let mut heads = Vec::new();
    for nth in 0..count.min(4096) {
        let head = bytes_at(table, start + 2 + nth * 28, 28)?;
        let levels = if head[26] & 1 != 0 { 1 } else { 9 };
        heads.push((u32_at(head, 0)?, levels));
    }
    // 各级的定义紧跟在这张表后面。
    let mut at = start + 2 + count * 28;
    let mut all = Vec::new();
    for (id, count) in heads {
        let mut levels = Vec::new();
        for _ in 0..count {
            let (one, length) = level(table, at)?;
            levels.push(one);
            at += length;
        }
        all.push(List { id, levels });
    }
    Ok(all)
}

fn numbered(data: &[u8], lists: &[List]) -> Result<Vec<Numbered>, ImportRefused> {
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let count = (u32_at(data, 0)? as usize).min(4096);
    let mut heads = Vec::new();
    for nth in 0..count {
        let head = bytes_at(data, 4 + nth * 16, 16)?;
        let id = u32_at(head, 0)?;
        let list = lists.iter().position(|one| one.id == id);
        heads.push((list.unwrap_or(usize::MAX), head[12]));
    }
    let mut at = 4 + count * 16;
    let mut all = Vec::new();
    for (list, overrides) in heads {
        at += 4;
        let mut restarts = Vec::new();
        let mut levels = Vec::new();
        for _ in 0..overrides.min(9) {
            let start = u32_at(data, at)?;
            let flags = u32_at(data, at + 4)?;
            at += 8;
            if flags & 0x10 != 0 {
                restarts.push((flags & 0x0f, start));
            }
            if flags & 0x20 != 0 {
                let (one, length) = level(data, at)?;
                levels.push((flags & 0x0f, one));
                at += length;
            }
        }
        all.push(Numbered {
            list,
            restarts,
            levels,
        });
    }
    Ok(all)
}

/// 一张名字表。
fn names(data: &[u8]) -> Result<Vec<String>, ImportRefused> {
    if data.len() < 6 || u16_at(data, 0)? != 0xffff {
        return Ok(Vec::new());
    }
    let count = u16_at(data, 2)?;
    let extra = usize::from(u16_at(data, 4)?);
    let mut at = 6;
    let mut all = Vec::new();
    for _ in 0..count {
        let (name, length) = xst(data, at)?;
        at += length + extra;
        all.push(author(name)?);
    }
    Ok(all)
}

impl<'a> Source<'a> {
    pub(super) fn read(
        main: &'a [u8],
        table: &'a [u8],
        data: &'a [u8],
    ) -> Result<Self, ImportRefused> {
        // Word 6、95 的字按当时电脑的代码页存，这里不认。
        if u16_at(main, 2)? < 0x00c0 {
            return Err(BROKEN);
        }
        let words = usize::from(u16_at(main, 32)?);
        let longs_at = 34 + words * 2;
        let longs = usize::from(u16_at(main, longs_at)?);
        let long = |nth: usize| u32_at(main, longs_at + 2 + nth * 4);
        let pairs_at = longs_at + 2 + longs * 4;
        let pairs = usize::from(u16_at(main, pairs_at)?);
        let found = |nth: usize| -> Result<(usize, usize), ImportRefused> {
            if nth >= pairs {
                return Ok((0, 0));
            }
            let at = pairs_at + 2 + nth * 8;
            Ok((u32_at(main, at)? as usize, u32_at(main, at + 4)? as usize))
        };
        let part = |nth: usize| -> Result<&'a [u8], ImportRefused> {
            let (at, size) = found(nth)?;
            match size {
                0 => Ok(&[]),
                _ => bytes_at(table, at, size),
            }
        };

        // 各部分的字依次排开。
        let mut end = 0_u32;
        let mut story = |nth: usize| -> Result<Range<u32>, ImportRefused> {
            let start = end;
            end = start.checked_add(long(nth)?).ok_or(BROKEN)?;
            Ok(start..end)
        };
        let body = story(3)?;
        let footnote_text = story(4)?;
        let headers = story(5)?;
        story(6)?;
        let comment_text = story(7)?;
        let endnote_text = story(8)?;
        let boxes = story(9)?;
        story(10)?;
        if end as usize > MAX_CHARACTERS {
            return Err(ImportRefused::TooMuch);
        }

        // 字分成几块存在文件各处，按这张表接起来。
        let mut clx = part(33)?;
        // 快速保存的文件把后来改的属性（删掉、藏起来等）另外记着，跟着文字块走。
        let mut changes = Vec::new();
        while clx.first() == Some(&1) {
            let size = usize::from(u16_at(clx, 1)?);
            changes.push(bytes_at(clx, 3, size)?);
            clx = clx.get(3 + size..).ok_or(BROKEN)?;
        }
        if clx.first() != Some(&2) {
            return Err(BROKEN);
        }
        let size = u32_at(clx, 1)? as usize;
        let (starts, pieces) = plc(bytes_at(clx, 5, size)?, 8)?;
        let mut units = Vec::new();
        let mut places = Vec::new();
        let mut patches = Vec::new();
        let mut unread = false;
        for (nth, piece) in pieces.iter().enumerate() {
            let count = starts[nth + 1].checked_sub(starts[nth]).ok_or(BROKEN)? as usize;
            if starts[nth] as usize != units.len() || units.len() + count > MAX_CHARACTERS {
                return Err(BROKEN);
            }
            let place = u32_at(piece, 2)?;
            let narrow = place & 0x4000_0000 != 0;
            let place = place & 0x3fff_ffff;
            let (at, step) = match narrow {
                true => (place / 2, 1),
                false => (place, 2),
            };
            let text = bytes_at(main, at as usize, count * step)?;
            let prm = u16_at(piece, 6)?;
            if prm & 1 != 0 {
                if let Some(&grpprl) = changes.get(usize::from(prm >> 1)) {
                    let from = units.len() as u32;
                    patches.push((from..from + count as u32, grpprl));
                }
            } else if prm != 0 {
                // 只带一个属性的简写，不认。
                unread = true;
            }
            for (nth, one) in text.chunks_exact(step).enumerate() {
                units.push(match narrow {
                    true => expand(one[0]),
                    false => u16::from_le_bytes([one[0], one[1]]),
                });
                places.push(at + (nth * step) as u32);
            }
        }
        if units.len() < end as usize || body.is_empty() {
            return Err(BROKEN);
        }

        // 脚注、尾注、批注：引用在正文哪里，内容是哪一段字。
        let within = |story: &Range<u32>, from: u32, to: u32| {
            let at = |one: u32| story.start.saturating_add(one).min(story.end);
            at(from)..at(to).max(at(from))
        };
        let notes = |marks: usize, texts: usize, story: &Range<u32>| {
            let (at, records) = plc(part(marks)?, 2)?;
            let (text, _) = plc(part(texts)?, 0)?;
            let all = records.iter().enumerate().filter_map(|(nth, _)| {
                Some(Note {
                    at: at[nth],
                    text: within(story, *text.get(nth)?, *text.get(nth + 1)?),
                })
            });
            Ok::<_, ImportRefused>(all.collect::<Vec<_>>())
        };
        let footnotes = notes(2, 3, &footnote_text)?;
        let endnotes = notes(46, 47, &endnote_text)?;

        let mut owners = Vec::new();
        let list = part(36)?;
        let mut at = 0;
        while at < list.len() {
            let (name, length) = xst(list, at)?;
            owners.push(author(name)?);
            at += length;
        }
        // 批注的范围另外记着，用一个标签和批注对上。
        let tags = {
            let data = part(37)?;
            let mut tags = Vec::new();
            if data.len() >= 6 && u16_at(data, 0)? == 0xffff {
                let extra = usize::from(u16_at(data, 4)?);
                let mut at = 6;
                for _ in 0..u16_at(data, 2)? {
                    at += xst(data, at)?.1;
                    tags.push(u32_at(data, at + 2)?);
                    at += extra;
                }
            }
            tags
        };
        let (starts_of, firsts) = plc(part(42)?, 4)?;
        let (ends_of, _) = plc(part(43)?, 0)?;
        let (at, records) = plc(part(4)?, 30)?;
        let (text, _) = plc(part(5)?, 0)?;
        let mut comments = Vec::new();
        for (nth, record) in records.iter().enumerate() {
            let (Some(&from), Some(&to)) = (text.get(nth), text.get(nth + 1)) else {
                break;
            };
            let owner = usize::from(u16_at(record, 20)?);
            let tag = u32_at(record, 26)?;
            let range = (tag != u32::MAX)
                .then(|| tags.iter().position(|&one| one == tag))
                .flatten()
                .and_then(|bookmark| {
                    let start = *starts_of.get(bookmark)?;
                    let last = usize::from(u16_at(firsts.get(bookmark)?, 0).ok()?);
                    Some(start..*ends_of.get(last)?)
                });
            comments.push(Comment {
                at: at[nth],
                author: owners.get(owner).cloned().unwrap_or_default(),
                range,
                text: within(&comment_text, from, to),
            });
        }

        let (at, size) = found(73)?;
        let lists = lists(table, at, size)?;
        let numbered = numbered(part(74)?, &lists)?;
        let section_ends = plc(part(6)?, 12)?.0.into_iter().skip(1).collect();
        Ok(Self {
            paragraphs: pages(main, part(13)?, true)?,
            runs: pages(main, part(12)?, false)?,
            styles: styles(part(1)?)?,
            patches,
            unread,
            authors: names(part(51)?)?,
            units,
            places,
            data,
            body,
            headers,
            boxes,
            footnotes,
            endnotes,
            comments,
            lists,
            numbered,
            section_ends,
        })
    }

    fn any_text(&self, story: &Range<u32>) -> bool {
        let units = self.units.get(story.start as usize..story.end as usize);
        units.is_some_and(|units| units.iter().any(|&one| one > 0x20 && one != 0x3000))
    }

    pub(super) fn patch(&self, at: u32) -> &'a [u8] {
        let upto = self.patches.partition_point(|one| one.0.start <= at);
        let found = upto.checked_sub(1).map(|nth| &self.patches[nth]);
        found
            .filter(|one| one.0.contains(&at))
            .map_or(&[], |one| one.1)
    }

    pub(super) fn has_headers(&self) -> bool {
        self.any_text(&self.headers)
    }

    pub(super) fn has_text_boxes(&self) -> bool {
        self.any_text(&self.boxes)
    }
}

#[cfg(test)]
impl Source<'static> {
    /// 每一段都挂在“第%1章”这套自动编号上；`grpprl` 是各段的属性。
    pub(super) fn chapter_list(&mut self, grpprl: &'static [u8]) {
        let level = Level {
            start: 1,
            format: 39,
            text: "第\0章".to_string(),
            ..Default::default()
        };
        self.lists = vec![List {
            id: 1,
            levels: vec![level],
        }];
        self.numbered = vec![Numbered {
            list: 0,
            restarts: Vec::new(),
            levels: Vec::new(),
        }];
        self.paragraphs = Runs(vec![Run {
            from: 0,
            to: self.units.len() as u32,
            style: 0,
            grpprl,
        }]);
    }

    /// 测试里拼的：只有正文，别的都空着。
    pub(super) fn plain(units: Vec<u16>, places: Vec<u32>) -> Self {
        let body = 0..units.len() as u32;
        Self {
            units,
            places,
            paragraphs: Runs(Vec::new()),
            runs: Runs(Vec::new()),
            data: &[],
            body,
            headers: 0..0,
            boxes: 0..0,
            footnotes: Vec::new(),
            endnotes: Vec::new(),
            comments: Vec::new(),
            styles: Vec::new(),
            lists: Vec::new(),
            numbered: Vec::new(),
            authors: Vec::new(),
            section_ends: Vec::new(),
            patches: Vec::new(),
            unread: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_absurd_author_name_is_refused() {
        // 一张只有一个名字、名字 70 000 个字节的表。
        let mut table = vec![0xff, 0xff, 1, 0, 0, 0];
        table.extend(35_000_u16.to_le_bytes());
        table.resize(table.len() + 70_000, b'a');
        assert!(matches!(names(&table), Err(ImportRefused::TooMuch)));
    }
}
