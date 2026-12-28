//! RTF 正文。`\uN` 和 `\'hh` 按字体的代码页读；域代码、图片、页眉页脚、脚注、批注和各种表不读。

use std::collections::HashMap;

use encoding_rs::Encoding;

use super::{Limits, Reason, Refused, Why, refused, sink::Sink};

/// `\fcharset` 对应的代码页。
fn charset_page(charset: i64) -> Option<i64> {
    Some(match charset {
        0 => 1252,
        77 => 10000,
        128 => 932,
        129 => 949,
        134 => 936,
        136 => 950,
        161 => 1253,
        162 => 1254,
        163 => 1258,
        177 => 1255,
        178 => 1256,
        186 => 1257,
        204 => 1251,
        222 => 874,
        238 => 1250,
        _ => return None,
    })
}

fn code_page(page: i64) -> Option<&'static Encoding> {
    let label: &str = match page {
        874 => "windows-874",
        932 => "shift_jis",
        936 | 20936 => "gbk",
        949 => "euc-kr",
        950 => "big5",
        1250..=1258 => return Encoding::for_label(format!("windows-{page}").as_bytes()),
        10000 => "macintosh",
        54936 => "gb18030",
        65001 => "utf-8",
        _ => return None,
    };
    Encoding::for_label(label.as_bytes())
}

/// 这些目的地里不是正文。
const SKIPPED: &str = " colortbl stylesheet pict object objdata header headerl headerr headerf footer footerl \
    footerr footerf footnote annotation atnid atnauthor fldinst shp shpinst shppict nonshppict themedata \
    colorschememapping datastore latentstyles listtable listoverridetable rsidtbl generator xmlnstbl mmathPr \
    filetbl revtbl pgdsctbl xe tc txe template docvar private author operator subject keywords comment doccomm \
    company category manager hlinkbase creatim revtim printim buptim userprops bkmkstart bkmkend pntext pntxta \
    pntxtb listpicture background falt panose fname ";

fn symbol(word: &str) -> Option<&'static str> {
    Some(match word {
        "tab" | "cell" | "nestcell" => "\t",
        "emdash" => "—",
        "endash" => "–",
        "emspace" => "\u{2003}",
        "enspace" => "\u{2002}",
        "qmspace" => "\u{2005}",
        "bullet" => "•",
        "lquote" => "‘",
        "rquote" => "’",
        "ldblquote" => "“",
        "rdblquote" => "”",
        "zwj" => "\u{200d}",
        "zwnj" => "\u{200c}",
        "ltrmark" => "\u{200e}",
        "rtlmark" => "\u{200f}",
        _ => return None,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum To {
    Body,
    Title,
    Info,
    Fonts,
    Skip,
    Upr,
}

#[derive(Clone, Copy)]
struct Group {
    to: To,
    /// 一个 `\u` 后面跟着几个替身字符。
    stand_ins: i64,
    font: Option<i64>,
    hidden: bool,
    deleted: bool,
    /// `\upr` 外面的去处，它的 `\ud` 那一支照它读。
    around: Option<To>,
    outline: Option<i64>,
}

struct Rtf<'a> {
    sink: &'a mut Sink,
    group: Group,
    stack: Vec<Group>,
    fonts: HashMap<i64, i64>,
    page: i64,
    defining: Option<i64>,
    pending: Vec<u8>,
    pending_page: i64,
    skip: i64,
    ignorable: bool,
    high: Option<u16>,
    title: String,
    hiding: bool,
}

impl Rtf<'_> {
    fn reading(&self) -> bool {
        matches!(self.group.to, To::Body | To::Title) && !self.group.deleted
    }

    fn emit(&mut self, text: &str) -> Result<(), Refused> {
        if self.group.to == To::Title {
            if !self.group.hidden && self.title.len() < 4096 {
                self.title.push_str(text);
            }
            return Ok(());
        }
        if self.group.hidden {
            self.hiding = true;
            return self.sink.conceal(text);
        }
        if self.hiding {
            self.hiding = false;
            self.sink.reveal();
        }
        self.sink.text(text)
    }

    fn bytes(&mut self) -> Result<(), Refused> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let encoding = code_page(self.pending_page)
            .ok_or_else(|| refused(Reason::Unsupported, "an unknown code page"))?;
        let pending = std::mem::take(&mut self.pending);
        match encoding.decode_without_bom_handling_and_without_replacement(&pending) {
            Some(text) => self.emit(&text),
            None => {
                self.sink.unreadable += pending.len();
                self.sink.remove(Why::Garbled, String::new());
                Ok(())
            }
        }
    }

    fn byte(&mut self, value: u8) -> Result<(), Refused> {
        if !self.reading() {
            return Ok(());
        }
        let page = self
            .group
            .font
            .and_then(|f| self.fonts.get(&f).copied())
            .unwrap_or(self.page);
        if page != self.pending_page {
            self.bytes()?;
        }
        self.pending_page = page;
        self.pending.push(value);
        Ok(())
    }

    fn text(&mut self, value: &str) -> Result<(), Refused> {
        self.bytes()?;
        if self.reading() {
            self.emit(value)?;
        }
        Ok(())
    }

    fn style(&self) -> Option<u8> {
        self.group
            .outline
            .filter(|&o| (0..6).contains(&o))
            .map(|o| o as u8 + 1)
    }

    fn paragraph(&mut self) -> Result<(), Refused> {
        self.bytes()?;
        if self.group.to == To::Body {
            self.sink.reveal();
            self.sink.flush(self.style())?;
        }
        Ok(())
    }

    fn control(&mut self, word: &str, parameter: Option<i64>) -> Result<(), Refused> {
        let starred = std::mem::take(&mut self.ignorable);
        if word == "u" {
            self.bytes()?;
            if let Some(value) = parameter
                && self.reading()
            {
                let unit = (value.rem_euclid(65_536)) as u16;
                match (self.high.take(), unit) {
                    (_, 0xd800..=0xdbff) => self.high = Some(unit),
                    (Some(high), low) => {
                        let text: String = char::decode_utf16([high, low])
                            .map(|c| c.unwrap_or('\u{fffd}'))
                            .collect();
                        self.emit(&text)?;
                    }
                    (None, unit) => {
                        let c = char::from_u32(u32::from(unit)).unwrap_or('\u{fffd}');
                        self.emit(c.encode_utf8(&mut [0; 4]))?;
                    }
                }
            }
            self.skip = self.group.stand_ins;
            return Ok(());
        }
        if self.skip > 0 {
            self.skip -= 1;
            return Ok(());
        }
        match word {
            "uc" => self.group.stand_ins = parameter.unwrap_or(1).clamp(0, 8),
            "ansicpg" => {
                if let Some(page) = parameter.filter(|&p| p > 0) {
                    self.page = page;
                }
            }
            "ansi" => self.page = 1252,
            "mac" => self.page = 10_000,
            "fonttbl" | "info" | "title" => {
                self.bytes()?;
                self.group.to = match word {
                    "fonttbl" => To::Fonts,
                    "info" => To::Info,
                    _ if self.group.to == To::Info => To::Title,
                    _ => To::Skip,
                };
            }
            "f" => {
                if let Some(font) = parameter {
                    self.bytes()?;
                    if self.group.to == To::Fonts {
                        self.defining = Some(font);
                    } else {
                        self.group.font = Some(font);
                    }
                }
            }
            "fcharset" | "cpg" => {
                if self.group.to == To::Fonts
                    && let (Some(font), Some(value)) = (self.defining, parameter)
                    && let Some(page) = if word == "cpg" {
                        Some(value)
                    } else {
                        charset_page(value)
                    }
                    && self.fonts.len() < 10_000
                {
                    self.fonts.insert(font, page);
                }
            }
            "pard" => self.group.outline = None,
            "outlinelevel" => self.group.outline = parameter.map(|p| p.max(0)),
            "plain" => {
                self.bytes()?;
                (self.group.hidden, self.group.deleted) = (false, false);
            }
            "v" => {
                self.bytes()?;
                self.group.hidden = parameter != Some(0);
            }
            "deleted" => {
                self.bytes()?;
                self.group.deleted = parameter != Some(0);
            }
            "line" | "lbr" => {
                self.bytes()?;
                if self.group.to == To::Body && !self.group.hidden && !self.group.deleted {
                    self.sink.line_break();
                }
            }
            // `{\upr{ANSI}{\*\ud{Unicode}}}`：跳过前一支，在原来的去处读后一支。
            "upr" => {
                self.bytes()?;
                if self.group.to != To::Upr {
                    self.group.around = Some(self.group.to);
                }
                self.group.to = To::Upr;
            }
            "ud" => {
                let direct =
                    self.stack.last().is_some_and(|p| p.to == To::Upr) && self.group.to == To::Upr;
                let around = self.stack.last().and_then(|p| p.around);
                self.group.to = match around {
                    Some(to) if direct => to,
                    _ => To::Skip,
                };
            }
            "par" | "sect" | "page" | "row" | "nestrow" => self.paragraph()?,
            _ => {
                if let Some(value) = symbol(word) {
                    self.text(value)?;
                } else if starred || SKIPPED.split_whitespace().any(|s| s == word) {
                    self.bytes()?;
                    self.group.to = To::Skip;
                }
            }
        }
        Ok(())
    }
}

pub(super) fn read(
    source: &[u8],
    limits: &Limits,
    sink: &mut Sink,
) -> Result<Option<String>, Refused> {
    let damaged = |detail| refused(Reason::Damaged, detail);
    let mut rtf = Rtf {
        sink,
        group: Group {
            to: To::Body,
            stand_ins: 1,
            font: None,
            hidden: false,
            deleted: false,
            around: None,
            outline: None,
        },
        stack: Vec::new(),
        fonts: HashMap::new(),
        page: 1252,
        defining: None,
        pending: Vec::new(),
        pending_page: 1252,
        skip: 0,
        ignorable: false,
        high: None,
        title: String::new(),
        hiding: false,
    };
    let mut at = 0;
    while at < source.len() {
        match source[at] {
            b'{' => {
                rtf.bytes()?;
                if rtf.stack.len() >= limits.depth {
                    return Err(refused(Reason::TooLarge, "groups nest too deep"));
                }
                rtf.stack.push(rtf.group);
                rtf.group.around = None;
                rtf.skip = 0;
                at += 1;
            }
            b'}' => {
                rtf.bytes()?;
                (rtf.skip, rtf.ignorable) = (0, false);
                if rtf.group.to == To::Fonts {
                    rtf.defining = None;
                }
                at += 1;
                // 文件自己那一层收了，后面的不是 RTF。
                if rtf.stack.len() <= 1 {
                    break;
                }
                if let Some(outer) = rtf.stack.pop() {
                    rtf.group = outer;
                }
            }
            b'\\' => {
                let next = source.get(at + 1).copied().unwrap_or(0);
                if next.is_ascii_alphabetic() {
                    let mut end = at + 1;
                    while end < source.len() && source[end].is_ascii_alphabetic() && end - at <= 33
                    {
                        end += 1;
                    }
                    if end - at - 1 > 32 {
                        return Err(damaged("a control word is too long"));
                    }
                    let word = std::str::from_utf8(&source[at + 1..end]).unwrap_or_default();
                    let negative = source.get(end) == Some(&b'-')
                        && source.get(end + 1).is_some_and(u8::is_ascii_digit);
                    let digits = end + usize::from(negative);
                    let mut parameter = None;
                    if source.get(digits).is_some_and(u8::is_ascii_digit) {
                        end = digits;
                        let mut value = 0i64;
                        while let Some(d) = source.get(end).filter(|d| d.is_ascii_digit()) {
                            value = value * 10 + i64::from(d - b'0');
                            end += 1;
                            if end - digits > 10 {
                                return Err(damaged("a control parameter is too long"));
                            }
                        }
                        parameter = Some(if negative { -value } else { value });
                    }
                    if source.get(end) == Some(&b' ') {
                        end += 1;
                    }
                    at = end;
                    if word == "bin" {
                        let count = parameter.unwrap_or(0).max(0) as usize;
                        if count > source.len() - at {
                            return Err(damaged("binary data runs past the file"));
                        }
                        at += count;
                        continue;
                    }
                    rtf.control(word, parameter)?;
                    continue;
                }
                if next == b'\'' {
                    let value = source
                        .get(at + 2..at + 4)
                        .and_then(|h| std::str::from_utf8(h).ok())
                        .and_then(|h| u8::from_str_radix(h, 16).ok());
                    at += 4;
                    match value {
                        Some(_) if rtf.skip > 0 => rtf.skip -= 1,
                        Some(value) => rtf.byte(value)?,
                        None => {}
                    }
                    continue;
                }
                at += 2;
                if next == b'*' {
                    rtf.ignorable = true;
                    continue;
                }
                if rtf.skip > 0 {
                    rtf.skip -= 1;
                    continue;
                }
                match next {
                    b'\\' => rtf.text("\\")?,
                    b'{' => rtf.text("{")?,
                    b'}' => rtf.text("}")?,
                    b'~' => rtf.text("\u{a0}")?,
                    b'_' => rtf.text("\u{2011}")?,
                    b'\r' | b'\n' => rtf.paragraph()?,
                    _ => {}
                }
            }
            b'\r' | b'\n' => at += 1,
            _ if rtf.skip > 0 => {
                rtf.skip -= 1;
                at += 1;
            }
            b'\t' => {
                rtf.text("\t")?;
                at += 1;
            }
            byte if byte >= 0x80 => {
                rtf.byte(byte)?;
                at += 1;
            }
            _ => {
                let length = source[at..]
                    .iter()
                    .take_while(|&&b| (0x20..0x80).contains(&b) && !b"\\{}".contains(&b))
                    .count()
                    .max(1);
                if source[at] >= 0x20 {
                    let run = std::str::from_utf8(&source[at..at + length]).unwrap_or_default();
                    rtf.text(run)?;
                }
                at += length;
            }
        }
    }
    rtf.bytes()?;
    rtf.sink.reveal();
    if rtf.group.to == To::Body {
        rtf.sink.flush(rtf.style())?;
    }
    let title = rtf.title.clone();
    Ok((!title.is_empty()).then_some(title))
}
