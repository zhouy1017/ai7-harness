//! 把读出来的 .doc 写成一份最小的 docx。

use std::{
    collections::HashMap,
    fmt::Write as _,
    io::{Cursor, Write as _},
    ops::Range,
};

use zip::{ZipWriter, write::SimpleFileOptions};

use super::{
    BROKEN, MAX_CHARACTERS,
    parts::{Level, Source, sprms, u8_at, u16_at, u32_at},
};
use crate::import::{ImportRefused, package::MAX_XML_MB};

const SPACES: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
     xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"";

fn escape(text: &str, out: &mut String) {
    for one in text.chars() {
        match one {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            // XML 里写不了的控制字符换成看得出的记号，编辑会看到“乱码”。
            '\t' | '\n' => out.push(one),
            one if one.is_control() || matches!(one, '\u{fffe}' | '\u{ffff}') => {
                out.push('\u{fffd}');
            }
            one => out.push(one),
        }
    }
}

fn attribute(text: &str) -> String {
    let mut out = String::new();
    escape(text, &mut out);
    out
}

/// 修订的署名和时间。
#[derive(Clone, PartialEq, Default)]
struct Mark {
    author: u16,
    when: u32,
}

/// 一个字符的属性里要带过去的。
#[derive(Clone, PartialEq, Default)]
struct Chars {
    inserted: Option<Mark>,
    deleted: Option<Mark>,
    special: bool,
    embedded: bool,
    /// 图片位置记的是别的数据，不是图。
    other_data: bool,
    style: Option<u16>,
    hidden: Option<bool>,
    bold: bool,
    italic: bool,
    size: Option<u16>,
    colour: Option<String>,
    highlight: Option<u8>,
    symbol: Option<u16>,
}

const COLOURS: [&str; 16] = [
    "000000", "0000FF", "00FFFF", "00FF00", "FF00FF", "FF0000", "FFFF00", "FFFFFF", "000080",
    "008080", "008000", "800080", "800000", "808000", "808080", "C0C0C0",
];

fn chars(grpprl: &[u8]) -> Chars {
    let mut chars = Chars::default();
    let (mut inserted, mut deleted) = (Mark::default(), Mark::default());
    let (mut is_inserted, mut is_deleted) = (false, false);
    for (code, operand) in sprms(grpprl) {
        let byte = u8_at(operand, 0).unwrap_or(0);
        let short = u16_at(operand, 0).unwrap_or(0);
        let long = u32_at(operand, 0).unwrap_or(0);
        // 开关值：1 开，0x81 和样式相反，按开算。
        let on = byte == 1 || byte == 0x81;
        match code {
            0x0800 => is_deleted = on,
            0x0801 => is_inserted = on,
            0x4804 => inserted.author = short,
            0x6805 => inserted.when = long,
            0x4863 => deleted.author = short,
            0x6864 => deleted.when = long,
            0x0855 => chars.special = on,
            0x080a => chars.embedded = on,
            0x0806 => chars.other_data = on,
            0x4a30 => chars.style = Some(short),
            0x083c => chars.hidden = (byte != 0x80).then_some(on),
            0x0835 => chars.bold = on,
            0x0836 => chars.italic = on,
            0x4a43 => chars.size = Some(short),
            0x2a42 => {
                let nth = usize::from(byte).checked_sub(1);
                chars.colour = nth.and_then(|nth| COLOURS.get(nth)).map(|c| c.to_string());
            }
            0x6870 => {
                // 红、绿、蓝各一个字节，最高字节是“自动”。
                let [red, green, blue, auto] = long.to_le_bytes();
                chars.colour = (auto != 0xff).then(|| format!("{red:02X}{green:02X}{blue:02X}"));
            }
            0x2a0c => chars.highlight = Some(byte),
            0x6a09 => chars.symbol = u16_at(operand, 2).ok(),
            _ => {}
        }
    }
    chars.inserted = is_inserted.then_some(inserted);
    chars.deleted = is_deleted.then_some(deleted);
    chars
}

fn properties(chars: &Chars) -> String {
    let mut out = String::new();
    if let Some(style) = chars.style {
        let _ = write!(out, "<w:rStyle w:val=\"s{style}\"/>");
    }
    if chars.bold {
        out.push_str("<w:b/>");
    }
    if chars.italic {
        out.push_str("<w:i/>");
    }
    match chars.hidden {
        Some(true) => out.push_str("<w:vanish/>"),
        Some(false) => out.push_str("<w:vanish w:val=\"0\"/>"),
        None => {}
    }
    if let Some(colour) = &chars.colour {
        let _ = write!(out, "<w:color w:val=\"{colour}\"/>");
    }
    if let Some(size) = chars.size {
        let _ = write!(out, "<w:sz w:val=\"{size}\"/>");
    }
    if let Some(colour) = chars
        .highlight
        .and_then(|nth| COLOURS.get(usize::from(nth).checked_sub(1)?))
    {
        let _ = write!(out, "<w:shd w:val=\"clear\" w:fill=\"{colour}\"/>");
    }
    match out.is_empty() {
        true => out,
        false => format!("<w:rPr>{out}</w:rPr>"),
    }
}

/// 段落属性里要用到的。
#[derive(Default, Clone)]
struct Para {
    style: Option<u16>,
    outline: Option<u8>,
    list: Option<u16>,
    level: Option<u8>,
    in_table: bool,
    row_end: bool,
    depth: u32,
    inner_end: bool,
    /// 表格一行的定义。
    row: Option<Shape>,
    /// 转到 Data 里读了多少字节。
    indirect: usize,
}

/// 一行里各格的左右边界，和竖着合并的标记。
type Shape = (Vec<i16>, Vec<u8>);

fn paragraph_properties(grpprl: &[u8], data: &[u8], para: &mut Para, deeper: bool) {
    for (code, operand) in sprms(grpprl) {
        let byte = u8_at(operand, 0).unwrap_or(0);
        match code {
            0x2416 => para.in_table = byte == 1,
            0x2417 => para.row_end = byte == 1,
            0x6649 => para.depth = u32_at(operand, 0).unwrap_or(0),
            0x244b => para.inner_end = byte == 1,
            0x244c => para.row_end |= byte == 1,
            0x2640 => para.outline = Some(byte),
            0x260a => para.level = Some(byte),
            // 快速保存时换了段落样式。
            0x4600 => para.style = u16_at(operand, 0).ok(),
            0x460b => para.list = u16_at(operand, 0).ok(),
            0xd608 => para.row = Some(row_shape(operand)),
            // 属性太长的放在 Data 里。
            0x6646 if !deeper => {
                let at = u32_at(operand, 0).unwrap_or(0) as usize;
                if let Ok(size) = u16_at(data, at)
                    && let Some(more) = data.get(at + 2..at + 2 + usize::from(size))
                {
                    para.indirect += more.len();
                    paragraph_properties(more, data, para, true);
                }
            }
            _ => {}
        }
    }
}

fn paragraph_xml(para: &Para, mark: &str) -> String {
    let mut out = String::new();
    if para.list.is_some() || para.level.is_some() {
        out.push_str("<w:numPr>");
        if let Some(level) = para.level {
            let _ = write!(out, "<w:ilvl w:val=\"{level}\"/>");
        }
        if let Some(list) = para.list {
            let _ = write!(out, "<w:numId w:val=\"{list}\"/>");
        }
        out.push_str("</w:numPr>");
    }
    if let Some(outline) = para.outline {
        let _ = write!(out, "<w:outlineLvl w:val=\"{outline}\"/>");
    }
    out.push_str(mark);
    out
}

struct Cell {
    paragraphs: String,
}

#[derive(Default)]
struct Table {
    /// 每行：各格的内容，和这一行的定义。
    rows: Vec<(Vec<Cell>, Shape)>,
    cells: Vec<Cell>,
    open: String,
}

/// 一行的定义里要用的。Word 的表格最多 63 列，多写的不记。
fn row_shape(definition: &[u8]) -> Shape {
    let count = usize::from(u8_at(definition, 0).unwrap_or(0)).min(63);
    let edges: Vec<i16> = (0..=count)
        .filter_map(|nth| u16_at(definition, 1 + nth * 2).ok())
        .map(|one| one as i16)
        .collect();
    let written = usize::from(u8_at(definition, 0).unwrap_or(0));
    let merges = (0..count)
        .map(|nth| {
            let at = 1 + (written + 1) * 2 + nth * 20;
            u16_at(definition, at).map_or(0, |flags| ((flags >> 5) & 3) as u8)
        })
        .collect();
    (edges, merges)
}

impl Table {
    fn xml(self, out: &mut String) {
        let mut edges: Vec<i16> = self.rows.iter().flat_map(|row| row.1.0.clone()).collect();
        edges.sort_unstable();
        edges.dedup();
        out.push_str("<w:tbl><w:tblGrid>");
        for _ in 1..edges.len() {
            out.push_str("<w:gridCol/>");
        }
        out.push_str("</w:tblGrid>");
        let grid = |edge: i16| edges.binary_search(&edge).unwrap_or(0);
        for (cells, (own, merges)) in self.rows {
            out.push_str("<w:tr>");
            if let Some(&first) = own.first().filter(|&&first| grid(first) > 0) {
                let _ = write!(
                    out,
                    "<w:trPr><w:gridBefore w:val=\"{}\"/></w:trPr>",
                    grid(first)
                );
            }
            for (nth, cell) in cells.into_iter().enumerate() {
                out.push_str("<w:tc><w:tcPr>");
                if let (Some(&left), Some(&right)) = (own.get(nth), own.get(nth + 1)) {
                    let span = grid(right).saturating_sub(grid(left)).max(1);
                    let _ = write!(out, "<w:gridSpan w:val=\"{span}\"/>");
                }
                match merges.get(nth) {
                    Some(3) => out.push_str("<w:vMerge w:val=\"restart\"/>"),
                    Some(1) => out.push_str("<w:vMerge/>"),
                    _ => {}
                }
                out.push_str("</w:tcPr>");
                out.push_str(&cell.paragraphs);
                out.push_str("</w:tc>");
            }
            out.push_str("</w:tr>");
        }
        out.push_str("</w:tbl>");
    }
}

#[derive(Default)]
struct Writer {
    revision: u32,
    /// 下面几样防着小文件写出很大的东西：走过多少字、写出多少字节、转读了多少属性。
    walked: usize,
    written: usize,
    indirect: usize,
}

/// 转出来的部件加起来超过读得进去的量，写到一半就停。
const MAX_WRITTEN: usize = (MAX_XML_MB as usize) << 20;
const MAX_INDIRECT: usize = 256 << 20;

/// 一段里正在攒的一截字。
struct Text {
    chars: Chars,
    units: Vec<u16>,
}

impl Writer {
    fn wrap(&mut self, source: &Source<'_>, name: &str, mark: &Mark) -> String {
        self.revision += 1;
        let author = source
            .authors
            .get(usize::from(mark.author))
            .map_or("", |name| name);
        let mut out = format!(
            "<w:{name} w:id=\"{}\" w:author=\"{}\"",
            self.revision,
            attribute(author)
        );
        // 分、时、日、月、年各占几位。
        let when = mark.when;
        if when != 0 {
            let _ = write!(
                out,
                " w:date=\"{:04}-{:02}-{:02}T{:02}:{:02}:00Z\"",
                1900 + ((when >> 20) & 0x1ff),
                (when >> 16) & 0x0f,
                (when >> 11) & 0x1f,
                (when >> 6) & 0x1f,
                when & 0x3f
            );
        }
        out
    }

    /// 包上修订的一截 `w:r`。
    fn run(&mut self, source: &Source<'_>, out: &mut String, chars: &Chars, inner: &str) {
        let mut closing = Vec::new();
        for (name, mark) in [("ins", &chars.inserted), ("del", &chars.deleted)] {
            if let Some(mark) = mark {
                out.push_str(&self.wrap(source, name, mark));
                out.push('>');
                closing.push(name);
            }
        }
        let _ = write!(out, "<w:r>{}{inner}</w:r>", properties(chars));
        for name in closing.into_iter().rev() {
            let _ = write!(out, "</w:{name}>");
        }
    }

    fn flush(&mut self, source: &Source<'_>, out: &mut String, text: &mut Option<Text>) {
        let Some(Text { chars, units }) = text.take() else {
            return;
        };
        let name = if chars.deleted.is_some() {
            "delText"
        } else {
            "t"
        };
        let mut inner = format!("<w:{name} xml:space=\"preserve\">");
        escape(&String::from_utf16_lossy(&units), &mut inner);
        let _ = write!(inner, "</w:{name}>");
        self.run(source, out, &chars, &inner);
    }

    /// 把 `range` 里的字写成段落。`extra` 是插在某个位置前面的东西（注和批注的标记）。
    fn story(
        &mut self,
        source: &Source<'_>,
        range: Range<u32>,
        extra: &HashMap<u32, Vec<String>>,
    ) -> Result<String, ImportRefused> {
        let mut out = String::new();
        let mut runs = String::new();
        let mut text: Option<Text> = None;
        let mut table: Option<Table> = None;
        // 正文、注、批注各是各的字，加起来不会超过全部字数；反复指着同一段的到此为止。
        self.walked += range.len();
        if self.walked > 2 * MAX_CHARACTERS {
            return Err(ImportRefused::TooMuch);
        }
        let mut read: Option<((u32, usize), Chars)> = None;
        for at in range.clone() {
            let at = at as usize;
            let (&unit, &place) = source
                .units
                .get(at)
                .zip(source.places.get(at))
                .ok_or(BROKEN)?;
            if self.written + runs.len() > MAX_WRITTEN || self.indirect > MAX_INDIRECT {
                return Err(ImportRefused::TooMuch);
            }
            let patch = source.patch(at as u32);
            let grpprl = source.runs.at(place).map_or(&[][..], |run| run.grpprl);
            // 挨着的字大多是同一套属性，认一次。
            let key = (patch.as_ptr() as u32, grpprl.as_ptr() as usize);
            let chars = match &read {
                Some((known, chars)) if *known == key => chars.clone(),
                _ => {
                    let chars = match patch.is_empty() {
                        true => chars(grpprl),
                        false => chars(&[grpprl, patch].concat()),
                    };
                    read = Some((key, chars.clone()));
                    chars
                }
            };
            if let Some(extra) = extra.get(&(at as u32)) {
                self.flush(source, &mut runs, &mut text);
                runs.extend(extra.iter().map(String::as_str));
            }
            let section_end =
                unit == 0x0c && source.section_ends.binary_search(&(at as u32 + 1)).is_ok();
            let last = at as u32 + 1 == range.end;
            // 段落到这里结束。
            if matches!(unit, 0x0d | 0x07) || section_end || last {
                if !matches!(unit, 0x0d | 0x07 | 0x0c) {
                    self.character(source, &mut runs, &mut text, unit, &chars);
                }
                self.flush(source, &mut runs, &mut text);
                let found = source.paragraphs.at(place);
                let style = found.map_or(0, |run| run.style);
                let mut para = Para::default();
                paragraph_properties(
                    found.map_or(&[], |run| run.grpprl),
                    source.data,
                    &mut para,
                    false,
                );
                paragraph_properties(patch, source.data, &mut para, false);
                self.indirect += para.indirect;
                let style = para.style.unwrap_or(style);
                let mut mark = String::new();
                for (name, revised) in [("ins", &chars.inserted), ("del", &chars.deleted)] {
                    if let Some(revised) = revised {
                        mark.push_str(&self.wrap(source, name, revised));
                        mark.push_str("/>");
                    }
                }
                if !mark.is_empty() {
                    mark = format!("<w:rPr>{mark}</w:rPr>");
                }
                let paragraph = format!(
                    "<w:p><w:pPr><w:pStyle w:val=\"s{style}\"/>{}</w:pPr>{}</w:p>",
                    paragraph_xml(&para, &mark),
                    std::mem::take(&mut runs)
                );
                self.written += paragraph.len();
                let depth = para.depth.max(u32::from(para.in_table));
                if depth == 0 {
                    if let Some(table) = table.take() {
                        table.xml(&mut out);
                    }
                    out.push_str(&paragraph);
                    continue;
                }
                let table = table.get_or_insert_default();
                if depth > 1 {
                    // 表里套的表：字归外层那一格。
                    if !para.row_end {
                        table.open.push_str(&paragraph);
                    }
                } else if para.row_end {
                    let row = std::mem::take(&mut table.cells);
                    let shape = para.row.unwrap_or_default();
                    self.written += 16 + 8 * shape.0.len();
                    table.rows.push((row, shape));
                } else {
                    table.open.push_str(&paragraph);
                    if unit == 0x07 {
                        let paragraphs = std::mem::take(&mut table.open);
                        table.cells.push(Cell { paragraphs });
                    }
                }
                continue;
            }
            self.character(source, &mut runs, &mut text, unit, &chars);
        }
        if let Some(mut table) = table {
            // 表格没有收尾的，里面的字也不能丢。
            let paragraphs = std::mem::take(&mut table.open);
            if !paragraphs.is_empty() {
                table.cells.push(Cell { paragraphs });
            }
            if !table.cells.is_empty() {
                let row = std::mem::take(&mut table.cells);
                table.rows.push((row, Shape::default()));
            }
            table.xml(&mut out);
        }
        Ok(out)
    }

    fn character(
        &mut self,
        source: &Source<'_>,
        runs: &mut String,
        text: &mut Option<Text>,
        unit: u16,
        chars: &Chars,
    ) {
        let element = match unit {
            0x09 => Some("<w:tab/>".to_string()),
            0x0b => Some("<w:br/>".to_string()),
            0x0c => Some("<w:br w:type=\"page\"/>".to_string()),
            0x0e => Some("<w:br w:type=\"column\"/>".to_string()),
            0x1e => Some("<w:noBreakHyphen/>".to_string()),
            0x1f => Some("<w:softHyphen/>".to_string()),
            0x13 => Some("<w:fldChar w:fldCharType=\"begin\"/>".to_string()),
            0x14 => Some("<w:fldChar w:fldCharType=\"separate\"/>".to_string()),
            0x15 => Some("<w:fldChar w:fldCharType=\"end\"/>".to_string()),
            _ if chars.special && chars.symbol.is_some() => chars
                .symbol
                .map(|symbol| format!("<w:sym w:char=\"{symbol:04X}\"/>")),
            // 嵌入的别的文件；图和画的图形。
            0x01 if chars.embedded => Some("<w:object/>".to_string()),
            0x01 if chars.other_data => Some(String::new()),
            0x01 | 0x08 => Some("<w:drawing/>".to_string()),
            // 脚注、尾注、批注的记号另外按位置插。
            0x02 | 0x05 if chars.special => Some(String::new()),
            0x00..=0x1f => Some(String::new()),
            _ => None,
        };
        match element {
            Some(element) => {
                self.flush(source, runs, text);
                if !element.is_empty() {
                    self.run(source, runs, chars, &element);
                }
            }
            None => {
                if text.as_ref().is_some_and(|one| one.chars != *chars) {
                    self.flush(source, runs, text);
                }
                text.get_or_insert_with(|| Text {
                    chars: chars.clone(),
                    units: Vec::new(),
                })
                .units
                .push(unit);
            }
        }
    }

    /// 域的指令在 .doc 里是普通字符，写成 `w:instrText` 才不进正文。
    fn instructions(xml: String) -> String {
        let mut out = String::with_capacity(xml.len());
        let mut fields: Vec<bool> = Vec::new();
        let mut rest = &*xml;
        while let Some(at) = rest.find('<') {
            let (before, tail) = rest.split_at(at);
            out.push_str(before);
            let end = tail.find('>').map_or(tail.len(), |end| end + 1);
            let (tag, after) = tail.split_at(end);
            if tag.starts_with("<w:fldChar") {
                if tag.contains("\"begin\"") {
                    fields.push(true);
                } else if tag.contains("\"separate\"") {
                    if let Some(field) = fields.last_mut() {
                        *field = false;
                    }
                } else {
                    fields.pop();
                }
            }
            let instruction = fields.last() == Some(&true);
            match tag {
                "<w:t xml:space=\"preserve\">" if instruction => {
                    out.push_str("<w:instrText xml:space=\"preserve\">");
                }
                "</w:t>" if instruction => out.push_str("</w:instrText>"),
                "<w:delText xml:space=\"preserve\">" if instruction => {
                    out.push_str("<w:delInstrText xml:space=\"preserve\">");
                }
                "</w:delText>" if instruction => out.push_str("</w:delInstrText>"),
                _ => out.push_str(tag),
            }
            rest = after;
        }
        out.push_str(rest);
        out
    }
}

fn styles(source: &Source<'_>) -> String {
    let mut out = format!("<w:styles {SPACES}>");
    for style in &source.styles {
        let name = match style.builtin {
            1..=9 => format!("heading {}", style.builtin),
            19..=27 => format!("toc {}", style.builtin - 18),
            62 => "Title".to_string(),
            _ => style.name.clone(),
        };
        let kind = if style.character {
            "character"
        } else {
            "paragraph"
        };
        let _ = write!(
            out,
            "<w:style w:type=\"{kind}\" w:styleId=\"s{}\"><w:name w:val=\"{}\"/>",
            style.istd,
            attribute(&name)
        );
        if let Some(base) = style.based_on {
            let _ = write!(out, "<w:basedOn w:val=\"s{base}\"/>");
        }
        let mut para = Para::default();
        paragraph_properties(&style.paragraph, source.data, &mut para, true);
        if para.outline.is_none() && (1..=9).contains(&style.builtin) {
            para.outline = Some((style.builtin - 1) as u8);
        }
        let _ = write!(out, "<w:pPr>{}</w:pPr>", paragraph_xml(&para, ""));
        out.push_str(&properties(&chars(&style.run)));
        out.push_str("</w:style>");
    }
    out.push_str("</w:styles>");
    out
}

fn numbering(source: &Source<'_>) -> String {
    let mut out = format!("<w:numbering {SPACES}>");
    for (nth, list) in source.lists.iter().enumerate() {
        let _ = write!(out, "<w:abstractNum w:abstractNumId=\"{nth}\">");
        for (at, level) in list.levels.iter().enumerate() {
            level_xml(&mut out, at as u32, level);
        }
        out.push_str("</w:abstractNum>");
    }
    for (nth, number) in source.numbered.iter().enumerate() {
        let _ = write!(
            out,
            "<w:num w:numId=\"{}\"><w:abstractNumId w:val=\"{}\"/>",
            nth + 1,
            number.list
        );
        let mut levels: Vec<u32> = number.restarts.iter().map(|one| one.0).collect();
        levels.extend(number.levels.iter().map(|one| one.0));
        levels.sort_unstable();
        levels.dedup();
        for at in levels {
            let _ = write!(out, "<w:lvlOverride w:ilvl=\"{at}\">");
            if let Some((_, start)) = number.restarts.iter().find(|one| one.0 == at) {
                let _ = write!(out, "<w:startOverride w:val=\"{start}\"/>");
            }
            if let Some((_, level)) = number.levels.iter().find(|one| one.0 == at) {
                level_xml(&mut out, at, level);
            }
            out.push_str("</w:lvlOverride>");
        }
        out.push_str("</w:num>");
    }
    out.push_str("</w:numbering>");
    out
}

fn level_xml(out: &mut String, at: u32, level: &Level) {
    let format = match level.format {
        1 => "upperRoman",
        2 => "lowerRoman",
        3 => "upperLetter",
        4 => "lowerLetter",
        18 => "decimalEnclosedCircle",
        22 => "decimalZero",
        23 => "bullet",
        30 => "ideographTraditional",
        31 => "ideographZodiac",
        11 | 34..=37 | 39 => "chineseCounting",
        38 => "chineseLegalSimplified",
        0xff => "none",
        _ => "decimal",
    };
    let mut text = String::new();
    for one in level.text.chars() {
        match one {
            '\0'..='\u{8}' => {
                let _ = write!(text, "%{}", u32::from(one) + 1);
            }
            one => text.push_str(&attribute(one.encode_utf8(&mut [0; 4]))),
        }
    }
    let legal = if level.legal { "<w:isLgl/>" } else { "" };
    let restart = level.restart.map_or_else(String::new, |upto| {
        format!("<w:lvlRestart w:val=\"{upto}\"/>")
    });
    let _ = write!(
        out,
        "<w:lvl w:ilvl=\"{at}\"><w:start w:val=\"{}\"/><w:numFmt w:val=\"{format}\"/>{legal}{restart}\
         <w:lvlText w:val=\"{text}\"/></w:lvl>",
        level.start
    );
}

pub(super) fn docx(source: &Source<'_>) -> Result<Vec<u8>, ImportRefused> {
    let mut writer = Writer::default();
    let none = HashMap::new();

    // 脚注、尾注、批注的记号插在正文的哪些位置。同一位置的，范围结束在前、开始在后。
    let mut marks: HashMap<u32, Vec<String>> = HashMap::new();
    let mut add = |at: u32, mark: String| marks.entry(at).or_default().push(mark);
    for (nth, comment) in source.comments.iter().enumerate() {
        if let Some(range) = &comment.range {
            add(range.end, format!("<w:commentRangeEnd w:id=\"{nth}\"/>"));
        }
    }
    for (kind, notes) in [
        ("footnote", &source.footnotes),
        ("endnote", &source.endnotes),
    ] {
        for (nth, note) in notes.iter().enumerate() {
            add(
                note.at,
                format!("<w:r><w:{kind}Reference w:id=\"{}\"/></w:r>", nth + 1),
            );
        }
    }
    for (nth, comment) in source.comments.iter().enumerate() {
        add(
            comment.at,
            format!("<w:r><w:commentReference w:id=\"{nth}\"/></w:r>"),
        );
        if let Some(range) = &comment.range {
            add(
                range.start,
                format!("<w:commentRangeStart w:id=\"{nth}\"/>"),
            );
        }
    }

    let body = Writer::instructions(writer.story(source, source.body.clone(), &marks)?);
    let mut parts = vec![
        (
            "word/document.xml",
            format!("<w:document {SPACES}><w:body>{body}</w:body></w:document>"),
        ),
        ("word/styles.xml", styles(source)),
        ("word/numbering.xml", numbering(source)),
    ];
    for (name, kind, notes) in [
        ("word/footnotes.xml", "footnote", &source.footnotes),
        ("word/endnotes.xml", "endnote", &source.endnotes),
    ] {
        let mut out = format!("<w:{kind}s {SPACES}>");
        for (nth, note) in notes.iter().enumerate() {
            let paragraphs = writer.story(source, note.text.clone(), &none)?;
            let _ = write!(
                out,
                "<w:{kind} w:id=\"{}\">{}</w:{kind}>",
                nth + 1,
                Writer::instructions(paragraphs)
            );
        }
        let _ = write!(out, "</w:{kind}s>");
        parts.push((name, out));
    }
    let mut comments = format!("<w:comments {SPACES}>");
    for (nth, comment) in source.comments.iter().enumerate() {
        if comments.len() > MAX_WRITTEN {
            return Err(ImportRefused::TooMuch);
        }
        let paragraphs = writer.story(source, comment.text.clone(), &none)?;
        let _ = write!(
            comments,
            "<w:comment w:id=\"{nth}\" w:author=\"{}\">{}</w:comment>",
            attribute(&comment.author),
            Writer::instructions(paragraphs)
        );
    }
    comments.push_str("</w:comments>");
    parts.push(("word/comments.xml", comments));

    let kinds = ["styles", "numbering", "footnotes", "endnotes", "comments"];
    let mut types = String::from(
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
         <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
         <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
         <Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>",
    );
    let mut rels = String::from(
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
    );
    const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    for (nth, kind) in kinds.iter().enumerate() {
        let _ = write!(
            types,
            "<Override PartName=\"/word/{kind}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml\"/>"
        );
        let _ = write!(
            rels,
            "<Relationship Id=\"rId{}\" Type=\"{OFFICE}/{kind}\" Target=\"{kind}.xml\"/>",
            nth + 1
        );
    }
    types.push_str("</Types>");
    rels.push_str("</Relationships>");
    parts.push(("[Content_Types].xml", types));
    parts.push(("word/_rels/document.xml.rels", rels));
    parts.push((
        "_rels/.rels",
        format!(
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
             <Relationship Id=\"rId1\" Type=\"{OFFICE}/officeDocument\" Target=\"word/document.xml\"/></Relationships>"
        ),
    ));

    // 不写时间，同一份原件每次转出来一个样。
    let options = SimpleFileOptions::default();
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in parts {
        zip.start_file(name, options).map_err(|_| BROKEN)?;
        zip.write_all(content.as_bytes()).map_err(|_| BROKEN)?;
    }
    Ok(zip.finish().map_err(|_| BROKEN)?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        import::{doc::parts::Comment, read},
        model::View,
    };

    /// 标成删掉的属性。
    const DELETED: &[u8] = &[0x00, 0x08, 0x01];

    /// 一份只有正文的 .doc：每个字占一个位置，`text` 要以段落记号结束。
    fn source(text: &str) -> Source<'static> {
        let units: Vec<u16> = text.encode_utf16().collect();
        let count = units.len() as u32;
        Source::plain(units, (0..count).collect())
    }

    fn texts(docx: &[u8], view: View) -> Vec<String> {
        let loaded = read::read(docx).unwrap();
        let laid = loaded.document.lay_out(view);
        laid.into_iter().map(|one| one.text).collect()
    }

    /// 删掉的拼音指南：指令不能变成正文。
    #[test]
    fn instructions_of_a_deleted_field_stay_instructions() {
        let text = "\u{13}EQ \\o\\ac(○,印)\u{15}\r";
        let mut source = source(text);
        source.patches = vec![(0..source.units.len() as u32 - 1, DELETED)];
        let written = docx(&source).unwrap();
        assert!(texts(&written, View::Clean).is_empty());
        assert_eq!(texts(&written, View::Original), ["印"]);
    }

    /// 快速保存另记的删除标记要套上。
    #[test]
    fn changes_kept_beside_the_pieces_are_applied() {
        let mut source = source("留下删掉\r");
        source.patches = vec![(2..4, DELETED)];
        let written = docx(&source).unwrap();
        assert_eq!(texts(&written, View::Clean), ["留下"]);
        assert_eq!(texts(&written, View::Original), ["留下删掉"]);
    }

    /// 很多条批注指着同一大段字。
    #[test]
    fn the_same_text_cannot_be_written_over_and_over() {
        let text = format!("{}\r", "字".repeat(100_000));
        let mut source = source(&text);
        let all = 0..source.units.len() as u32;
        source.comments = (0..1000)
            .map(|_| Comment {
                at: 0,
                author: String::new(),
                range: None,
                text: all.clone(),
            })
            .collect();
        assert!(matches!(docx(&source), Err(ImportRefused::TooMuch)));
    }

    /// 只有自动编号、没打字的段：普通段和一级标题都要留下。
    #[test]
    fn a_number_only_paragraph_stays() {
        const ORDINARY: &[u8] = &[0x0b, 0x46, 0x01, 0x00];
        const HEADING: &[u8] = &[0x0b, 0x46, 0x01, 0x00, 0x40, 0x26, 0x00];
        for grpprl in [ORDINARY, HEADING] {
            let mut source = source("\r甲\r");
            source.chapter_list(grpprl);
            let loaded = read::read(&docx(&source).unwrap()).unwrap();
            let laid = loaded.document.lay_out(View::Clean);
            let found: Vec<_> = laid
                .iter()
                .map(|one| {
                    let paragraph = &loaded.document.paragraphs[one.from[0]];
                    (paragraph.numbering.as_deref(), one.text.as_str())
                })
                .collect();
            assert_eq!(
                found,
                [(Some("第一章"), ""), (Some("第二章"), "甲")],
                "{grpprl:?}"
            );
        }
    }

    /// 快速保存另记的段落样式要套上。
    #[test]
    fn a_style_changed_in_a_fast_save_is_applied() {
        let mut source = source("甲\r");
        source.patches = vec![(0..2, &[0x00, 0x46, 0x05, 0x00])];
        let loaded = read::read(&docx(&source).unwrap()).unwrap();
        assert_eq!(loaded.document.paragraphs[0].style.as_deref(), Some("s5"));
    }

    #[test]
    fn a_row_definition_is_kept_small() {
        let mut definition = vec![200_u8];
        definition.resize(65_000, 0);
        let (edges, merges) = row_shape(&definition);
        assert!(edges.len() <= 64 && merges.len() <= 63);
    }
}
