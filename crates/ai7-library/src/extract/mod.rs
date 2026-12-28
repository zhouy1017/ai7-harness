//! 从资料里取字、分段、切块，看能不能用。由 T-526 写。只算，不碰库。
//!
//! 入口是 [`extract`]（给字节）和 [`from_paragraphs`]（服务用 `ai7-docx` 读好的 Word 段落）。
//! 一份资料在单独的线程里读，接得住崩溃；错误里只有原因和页码，没有资料内容。

mod chunk;
mod css;
mod decode;
mod html;
mod isolate;
mod layout;
mod package;
mod pdf;
mod rtf;
mod screen;
mod sink;
mod tuning;

use std::{sync::Arc, time::Duration};

pub use chunk::{Chunk, chunks};
pub use package::sniff;

/// 资料种类。名字和协议里将要用的一致（T-500）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Word，以及同类的 ODT、RTF。
    Word,
    Pdf,
    Epub,
    Text,
    Web,
    Pasted,
}

impl Kind {
    pub fn code(self) -> &'static str {
        match self {
            Self::Word => "word",
            Self::Pdf => "pdf",
            Self::Epub => "epub",
            Self::Text => "text",
            Self::Web => "web",
            Self::Pasted => "pasted",
        }
    }
}

/// 从内容认出来的格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Pdf,
    Epub,
    Odt,
    Rtf,
    Html,
    Text,
    /// DOCX 和旧版 DOC：不在这里读，交给 `ai7-docx`，读好的段落给 [`from_paragraphs`]。
    Word,
    Unknown,
}

/// 整份不能用的原因。取值名和 T-500 的 `MATERIAL_REFUSED` 一致。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Scanned,
    Garbled,
    Damaged,
    Encrypted,
    TooLarge,
    Unsupported,
    Empty,
}

impl Reason {
    pub fn code(self) -> &'static str {
        match self {
            Self::Scanned => "scanned",
            Self::Garbled => "garbled",
            Self::Damaged => "damaged",
            Self::Encrypted => "encrypted",
            Self::TooLarge => "too_large",
            Self::Unsupported => "unsupported",
            Self::Empty => "empty",
        }
    }
}

/// 拒收。`detail` 是写死的一句话，带不出资料内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub reason: Reason,
    pub detail: &'static str,
    /// 因为页读不出来才拒收时，是哪几页。
    pub unread: Vec<Unread>,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.reason.code(), self.detail)
    }
}

impl std::error::Error for Refused {}

pub(crate) fn refused(reason: Reason, detail: &'static str) -> Refused {
    Refused {
        reason,
        detail,
        unread: Vec::new(),
    }
}

/// 一页没读出来。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unread {
    /// 从 1 数。
    pub page: u32,
    pub why: PageFail,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageFail {
    Broken,
    Timeout,
    TooLarge,
    Garbled,
}

/// 一截字为什么没进正文。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    RunningHead,
    RunningFoot,
    /// PDF 里不可见的绘制方式。
    Invisible,
    White,
    Tiny,
    /// 被裁剪框挡住，看不见。
    Clipped,
    /// 网页、ODT、RTF 里标明隐藏的。
    Hidden,
    ZeroWidth,
    BidiControl,
    TagChar,
    /// 乱码页或解不通的行。
    Garbled,
    /// 西文行末拆词的连字符。
    LineHyphen,
    /// 同一个字在同一处画了两遍（假粗体）。
    Overprint,
    /// 电子书里的纸书页码记号。
    PageMark,
}

/// 没进正文的字。调用方看得到。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Removed {
    pub why: Why,
    /// PDF 的页码。
    pub page: Option<u32>,
    /// 其他格式：出现在第几段附近（从 0 数）。
    pub paragraph: Option<u32>,
    /// 解不通的行拿不出字，这里是空的。
    pub text: String,
}

/// 段落的一截落在 PDF 的哪一页。`start`、`len` 按字数，`start` 是这一页正文里的第几个字。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PagePart {
    pub page: u32,
    pub start: usize,
    pub len: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    pub text: String,
    /// 标题层级 1–6。
    pub heading: Option<u8>,
    pub footnote: bool,
    /// 只有 PDF 有。跨页的段有两截。
    pub pages: Vec<PagePart>,
    /// 电子书里的纸书页码。
    pub printed: Option<String>,
}

/// 一个字的位置：PDF 是页码加页内字序，其余是段序加段内字序。
/// `Paragraph` 的 `index` 等于该段字数时，指向该段之后的换行（PDF 也一样）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Position {
    Page { page: u32, index: usize },
    Paragraph { paragraph: usize, index: usize },
}

/// 一段引文的位置，首尾两个字都算在内。跨页时两个页码不同。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Span {
    pub first: Position,
    pub last: Position,
    /// 第一个字所在段的纸书页码。
    pub printed: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Extracted {
    pub kind: Kind,
    pub title: Option<String>,
    /// PDF 的总页数。
    pub pages: Option<u32>,
    pub paragraphs: Vec<Paragraph>,
    pub removed: Vec<Removed>,
    pub unread: Vec<Unread>,
    /// 这几页的字来自文字识别，可能有错。
    pub recognised: Vec<u32>,
}

impl Extracted {
    /// 全部正文，段与段之间一个换行。
    pub fn body(&self) -> String {
        let mut body = String::new();
        for (at, paragraph) in self.paragraphs.iter().enumerate() {
            if at > 0 {
                body.push('\n');
            }
            body.push_str(&paragraph.text);
        }
        body
    }

    /// 正文里第 `from` 到第 `to`（不含）个字的位置，段间换行也有自己的位置。
    pub fn span(&self, from: usize, to: usize) -> Option<Span> {
        Places::new(self).span(from, to)
    }

    /// 照位置取回原文；位置对不上就没有，不拼凑。
    pub fn fetch(&self, span: &Span) -> Option<String> {
        let places = Places::new(self);
        let (from, to) = (places.offset(span.first)?, places.offset(span.last)?);
        if from > to {
            return None;
        }
        Some(self.body().chars().skip(from).take(to + 1 - from).collect())
    }
}

/// 每段在正文里从第几个字开始。
pub(crate) struct Places<'a> {
    of: &'a Extracted,
    starts: Vec<usize>,
    lengths: Vec<usize>,
}

impl<'a> Places<'a> {
    pub(crate) fn new(of: &'a Extracted) -> Self {
        let lengths: Vec<usize> = of
            .paragraphs
            .iter()
            .map(|p| p.text.chars().count())
            .collect();
        let mut at = 0;
        let starts = lengths
            .iter()
            .map(|length| {
                let start = at;
                at += length + 1;
                start
            })
            .collect();
        Self {
            of,
            starts,
            lengths,
        }
    }

    /// 段间换行记在前一段末尾。
    fn within(&self, offset: usize) -> Option<(usize, usize)> {
        let paragraph = self
            .starts
            .partition_point(|&start| start <= offset)
            .checked_sub(1)?;
        let index = offset - self.starts[paragraph];
        (index < self.lengths[paragraph]
            || (index == self.lengths[paragraph] && paragraph + 1 < self.lengths.len()))
        .then_some((paragraph, index))
    }

    fn position(&self, paragraph: usize, mut index: usize) -> Position {
        if index == self.lengths[paragraph] {
            return Position::Paragraph { paragraph, index };
        }
        for part in &self.of.paragraphs[paragraph].pages {
            if index < part.len {
                return Position::Page {
                    page: part.page,
                    index: part.start + index,
                };
            }
            index -= part.len;
        }
        Position::Paragraph { paragraph, index }
    }

    pub(crate) fn span(&self, from: usize, to: usize) -> Option<Span> {
        if from >= to {
            return None;
        }
        let first = self.within(from)?;
        let last = self.within(to - 1)?;
        Some(Span {
            first: self.position(first.0, first.1),
            last: self.position(last.0, last.1),
            printed: self.of.paragraphs[first.0].printed.clone(),
        })
    }

    fn offset(&self, position: Position) -> Option<usize> {
        match position {
            Position::Paragraph { paragraph, index } => {
                let length = *self.lengths.get(paragraph)?;
                (index < length || (index == length && paragraph + 1 < self.lengths.len()))
                    .then(|| self.starts[paragraph] + index)
            }
            Position::Page { page, index } => {
                for (paragraph, one) in self.of.paragraphs.iter().enumerate() {
                    let mut before = 0;
                    for part in &one.pages {
                        if part.page == page && (part.start..part.start + part.len).contains(&index)
                        {
                            return Some(self.starts[paragraph] + before + index - part.start);
                        }
                        before += part.len;
                    }
                }
                None
            }
        }
    }
}

/// 上限。默认值沿用 0.8.2；测试传小的。
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// 原件字节数。
    pub file_bytes: usize,
    pub pages: u32,
    /// 全文字数。
    pub characters: usize,
    pub paragraphs: usize,
    /// PDF 一页。
    pub page_time: Duration,
    /// 其他格式整份。
    pub file_time: Duration,
    /// PDF 一页的绘制指令解开后的字节数：超了这一页不读，免得内存暴涨。
    pub page_content_bytes: usize,
    /// PDF 一页取出的字数。
    pub page_characters: usize,
    /// 一份 PDF 里最多放弃几个超时的页，再往后整份剩下的页都不读了。
    pub stuck_pages: usize,
    /// 压缩包：条目数、单个条目、合计解开、压缩比。
    pub entries: usize,
    pub entry_bytes: usize,
    pub expanded_bytes: usize,
    pub ratio: usize,
    /// 标记嵌套层数。
    pub depth: usize,
    /// 一个标签或声明的字节数。
    pub markup_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            file_bytes: 64 * 1024 * 1024,
            pages: 2_000,
            characters: 10_000_000,
            paragraphs: 100_000,
            page_time: Duration::from_secs(5),
            file_time: Duration::from_secs(60),
            page_content_bytes: 4 * 1024 * 1024,
            page_characters: 200_000,
            stuck_pages: 4,
            entries: 4_096,
            entry_bytes: 64 * 1024 * 1024,
            expanded_bytes: 96 * 1024 * 1024,
            ratio: 2_000,
            depth: 128,
            markup_bytes: 32_768 * 3,
        }
    }
}

/// 读一份资料。
pub fn extract(bytes: &[u8], limits: &Limits) -> Result<Extracted, Refused> {
    if bytes.len() > limits.file_bytes {
        return Err(refused(Reason::TooLarge, "file is over the size bound"));
    }
    if bytes.is_empty() {
        return Err(refused(Reason::Empty, "file has no bytes"));
    }
    let bytes = Arc::new(bytes.to_vec());
    let limits = *limits;
    if bytes.starts_with(b"%PDF-") {
        // 每页自己限时，外面这一层只接崩溃。
        isolate::run(None, move || pdf::read(bytes, &limits))?
    } else {
        isolate::run(Some(limits.file_time), move || {
            let format = package::inspect(&bytes, &limits)?;
            let kind = match format {
                Format::Epub => Kind::Epub,
                Format::Html => Kind::Web,
                Format::Text => Kind::Text,
                _ => Kind::Word,
            };
            let mut sink = sink::Sink::new(limits);
            let title = match format {
                Format::Epub => package::epub(&bytes, &limits, &mut sink)?,
                Format::Odt => package::odt(&bytes, &limits, &mut sink)?,
                Format::Rtf => rtf::read(&bytes, &limits, &mut sink)?,
                Format::Html => html::page(&bytes, &limits, &mut sink)?,
                Format::Text => {
                    decode::plain(&bytes, &mut sink)?;
                    None
                }
                Format::Word => {
                    return Err(refused(
                        Reason::Unsupported,
                        "Word is read by the document reader",
                    ));
                }
                Format::Pdf | Format::Unknown => {
                    return Err(refused(Reason::Unsupported, "unrecognised format"));
                }
            };
            sink.finish(kind, title)
        })?
    }
}

/// 已经分好段的文字：Word（`ai7-docx` 读好的）、粘贴的。`heading` 是标题层级。
pub fn from_paragraphs(
    kind: Kind,
    title: Option<&str>,
    paragraphs: &[(Option<u8>, &str)],
    limits: &Limits,
) -> Result<Extracted, Refused> {
    let mut sink = sink::Sink::new(*limits);
    for (heading, text) in paragraphs {
        for (at, line) in text.split(['\n', '\r']).enumerate() {
            if at > 0 {
                sink.line_break();
            }
            sink.text(line)?;
        }
        sink.flush(*heading)?;
    }
    sink.finish(kind, title.map(str::to_owned))
}

#[cfg(test)]
mod tests;
