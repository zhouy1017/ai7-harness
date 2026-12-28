//! PDF：`pdf_oxide` 只取逐字和坐标，版面在 `layout`。一页一页读，各自限时。

use std::{
    collections::HashSet,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
};

use pdf_oxide::{PdfDocument, object::Object};

use super::{
    Extracted, Kind, Limits, PageFail, PagePart, Paragraph, Reason, Refused, Removed, Unread, Why,
    isolate,
    layout::{self, Glyph},
    refused, screen, tuning,
};

/// 一页读出来的东西。
#[derive(Default)]
pub(super) struct Read {
    pub glyphs: Vec<Glyph>,
    /// 藏字，按画的先后。
    pub hidden: Vec<(Why, String)>,
    pub recognised: bool,
}

pub(super) type Reader = Box<dyn FnMut(u32) -> Result<Read, PageFail>>;

pub(super) struct Opened {
    pub pages: u32,
    pub title: Option<String>,
    pub read: Reader,
}

pub(super) type Open = Arc<dyn Fn() -> Result<Opened, Refused> + Send + Sync>;

enum Message {
    Opened(Result<(u32, Option<String>), Refused>),
    Page(u32, Result<Read, PageFail>),
}

/// 一个读页的线程，从 `from` 页读到末尾。
fn worker(
    open: Open,
    from: u32,
    limit: u32,
) -> Result<(mpsc::Receiver<Message>, Arc<AtomicBool>), Refused> {
    let (send, receive) = mpsc::sync_channel(1);
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    isolate::spawn(move || {
        let opened = panic::catch_unwind(AssertUnwindSafe(|| open()))
            .unwrap_or_else(|_| Err(refused(Reason::Damaged, "the reader crashed on this file")));
        let mut opened = match opened {
            Ok(opened) => opened,
            Err(error) => {
                let _ = send.send(Message::Opened(Err(error)));
                return;
            }
        };
        if send
            .send(Message::Opened(Ok((opened.pages, opened.title.take()))))
            .is_err()
        {
            return;
        }
        for page in from..=opened.pages.min(limit) {
            // 超时被放弃以后，卡住的那一页一返回就收工。
            if stopped.load(Ordering::Relaxed) {
                return;
            }
            let read = panic::catch_unwind(AssertUnwindSafe(|| (opened.read)(page)))
                .unwrap_or(Err(PageFail::Broken));
            if send.send(Message::Page(page, read)).is_err() {
                return;
            }
        }
    })?;
    Ok((receive, stop))
}

/// 整份读完的结果。
#[derive(Default)]
pub(super) struct Driven {
    pub pages: u32,
    pub title: Option<String>,
    pub read: Vec<(u32, Read)>,
    pub unread: Vec<Unread>,
}

/// 全部页读一遍。超时的页放弃那个线程，另起一个从下一页接着读。
pub(super) fn drive(open: Open, limits: &Limits) -> Result<Driven, Refused> {
    let (mut pages, mut title);
    let (mut read, mut unread) = (Vec::new(), Vec::new());
    let (mut from, mut stuck, mut characters) = (1u32, 0usize, 0usize);
    loop {
        let (receive, stop) = worker(open.clone(), from, limits.pages)?;
        let opened = receive.recv_timeout(limits.page_time.saturating_mul(2));
        match opened {
            Ok(Message::Opened(Ok((count, name)))) => {
                if count == 0 {
                    return Err(refused(Reason::Damaged, "no pages"));
                }
                if count > limits.pages {
                    return Err(refused(Reason::TooLarge, "too many pages"));
                }
                (pages, title) = (count, name);
            }
            Ok(Message::Opened(Err(error))) => return Err(error),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                return Err(refused(Reason::TooLarge, "opening took too long"));
            }
            _ => return Err(refused(Reason::Damaged, "the reader crashed on this file")),
        }
        while from <= pages {
            match receive.recv_timeout(limits.page_time) {
                Ok(Message::Page(page, Ok(one))) => {
                    characters += one.glyphs.len()
                        + one
                            .hidden
                            .iter()
                            .map(|h| h.1.chars().count())
                            .sum::<usize>();
                    if characters > limits.characters {
                        stop.store(true, Ordering::Relaxed);
                        return Err(refused(Reason::TooLarge, "text is over its bound"));
                    }
                    read.push((page, one));
                    from = page + 1;
                }
                Ok(Message::Page(page, Err(why))) => {
                    unread.push(Unread { page, why });
                    from = page + 1;
                }
                Err(error) => {
                    stop.store(true, Ordering::Relaxed);
                    let why = match error {
                        mpsc::RecvTimeoutError::Timeout => PageFail::Timeout,
                        mpsc::RecvTimeoutError::Disconnected => PageFail::Broken,
                    };
                    unread.push(Unread { page: from, why });
                    from += 1;
                    stuck += 1;
                    break;
                }
                Ok(Message::Opened(_)) => {
                    return Err(refused(Reason::Damaged, "the reader crashed on this file"));
                }
            }
        }
        if from > pages {
            return Ok(Driven {
                pages,
                title,
                read,
                unread,
            });
        }
        if stuck >= limits.stuck_pages {
            unread.extend((from..=pages).map(|page| Unread {
                page,
                why: PageFail::Timeout,
            }));
            return Ok(Driven {
                pages,
                title,
                read,
                unread,
            });
        }
    }
}

/// 页面和它用到的表单里，绘制指令解开后一共多大。
fn content_size(document: &PdfDocument, page: usize, limit: usize) -> usize {
    let mut size = document
        .get_page_content_data(page)
        .map_or(0, |data| data.len());
    let resolve = |object: &Object| match object.as_reference() {
        Some(at) => document.load_object(at).ok(),
        None => Some(object.clone()),
    };
    let mut seen = HashSet::new();
    let mut resources: Vec<Object> = document
        .get_page(page)
        .ok()
        .and_then(|p| p.as_dict().and_then(|d| d.get("Resources").cloned()))
        .into_iter()
        .collect();
    while let Some(one) = resources.pop() {
        let Some(forms) = resolve(&one)
            .and_then(|r| r.as_dict().and_then(|d| d.get("XObject").cloned()))
            .and_then(|x| resolve(&x))
        else {
            continue;
        };
        let Some(forms) = forms.as_dict() else {
            continue;
        };
        for reference in forms.values().filter_map(Object::as_reference) {
            if size > limit || !seen.insert((reference.id, reference.r#gen)) {
                continue;
            }
            let Ok(form) = document.load_object(reference) else {
                continue;
            };
            let Some(dictionary) = form.as_dict() else {
                continue;
            };
            if dictionary.get("Subtype").and_then(Object::as_name) == Some("Form") {
                size += form.decode_stream_data().map_or(0, |data| data.len());
                resources.extend(dictionary.get("Resources").cloned());
            }
        }
    }
    size
}

/// 页上有没有盖住大半页的图。
fn big_image(document: &PdfDocument, page: usize) -> bool {
    let Ok((x0, y0, x1, y1)) = document.get_page_media_box(page) else {
        return false;
    };
    let whole = ((x1 - x0) * (y1 - y0)).abs();
    document.page_image_handles(page).is_ok_and(|images| {
        images
            .iter()
            .any(|i| (i.bbox.width * i.bbox.height).abs() >= whole * tuning::BIG_IMAGE)
    })
}

fn read_page(document: &PdfDocument, page: u32, limits: &Limits) -> Result<Read, PageFail> {
    let at = page as usize - 1;
    // 解不开的绘制指令取字库只记一条告警、当空页交回，这里要当这一页坏了。
    document
        .get_page_content_data(at)
        .map_err(|_| PageFail::Broken)?;
    if content_size(document, at, limits.page_content_bytes) > limits.page_content_bytes {
        return Err(PageFail::TooLarge);
    }
    let mut chars = document.extract_chars(at).map_err(|_| PageFail::Broken)?;
    if chars.len() > limits.page_characters {
        return Err(PageFail::TooLarge);
    }
    chars.retain(|c| !c.synthetic);
    chars.sort_by_key(|c| c.sequence);
    let unpainted = |mode: u8| matches!(mode, 3 | 7);
    // 整页的字都不可见、底下是大图：扫描件的识别层，算正文。
    let recognised = chars.iter().any(|c| !c.char.is_whitespace())
        && chars
            .iter()
            .all(|c| c.char.is_whitespace() || unpainted(c.render_mode))
        && big_image(document, at);
    let mut read = Read {
        recognised,
        ..Read::default()
    };
    for c in chars {
        if screen::control(c.char) {
            continue;
        }
        let white = |color: &pdf_oxide::layout::Color| {
            color.r >= tuning::WHITE && color.g >= tuning::WHITE && color.b >= tuning::WHITE
        };
        let stroke = c.stroke_color.as_ref().is_some_and(white);
        let finite = [c.bbox.x, c.bbox.y, c.bbox.width, c.bbox.height, c.font_size]
            .iter()
            .all(|v| v.is_finite() && v.abs() < 1.0e7);
        let why = if c.char.is_whitespace() {
            None
        } else if let Some(why) = screen::unseen(c.char) {
            Some(why)
        } else if recognised {
            None
        } else if unpainted(c.render_mode) {
            Some(Why::Invisible)
        } else if match c.render_mode {
            1 | 5 => stroke,
            2 | 6 => stroke && white(&c.color),
            _ => white(&c.color),
        } {
            Some(Why::White)
        } else if !finite || c.font_size.abs() < tuning::TINY_POINTS {
            Some(Why::Tiny)
        } else if c.clipped {
            Some(Why::Clipped)
        } else {
            None
        };
        match why {
            Some(why) => match read.hidden.last_mut() {
                Some((last, text)) if *last == why => text.push(c.char),
                _ => read.hidden.push((why, c.char.to_string())),
            },
            None if finite => {
                let turn = (c.rotation_degrees / 90.0).round().rem_euclid(4.0) as u16 * 90;
                let (width, height) = (c.bbox.width, c.bbox.height);
                read.glyphs.push(Glyph {
                    c: c.char,
                    x0: c.bbox.x.min(c.bbox.x + width),
                    y0: c.bbox.y.min(c.bbox.y + height),
                    x1: c.bbox.x.max(c.bbox.x + width),
                    y1: c.bbox.y.max(c.bbox.y + height),
                    size: c.font_size.abs().max(0.1),
                    turn,
                });
            }
            None => {}
        }
    }
    Ok(read)
}

fn open(bytes: Arc<Vec<u8>>, limits: Limits) -> Open {
    Arc::new(move || {
        let locked = || refused(Reason::Encrypted, "the file needs a password");
        let asks = bytes.windows(8).any(|w| w == b"/Encrypt");
        let document = PdfDocument::from_bytes(bytes.clone()).map_err(|_| {
            if asks {
                locked()
            } else {
                refused(Reason::Damaged, "the structure cannot be read")
            }
        })?;
        if document.is_encrypted() && !document.is_authenticated() {
            return Err(locked());
        }
        let pages = document
            .page_count()
            .map_err(|_| refused(Reason::Damaged, "the pages cannot be found"))?;
        let title = document.document_info().ok().and_then(|info| info.title);
        Ok(Opened {
            pages: u32::try_from(pages).unwrap_or(u32::MAX),
            title,
            read: Box::new(move |page| read_page(&document, page, &limits)),
        })
    })
}

pub(super) fn read(bytes: Arc<Vec<u8>>, limits: &Limits) -> Result<Extracted, Refused> {
    assemble(drive(open(bytes, *limits), limits)?, limits)
}

fn assemble(driven: Driven, limits: &Limits) -> Result<Extracted, Refused> {
    let Driven {
        pages: count,
        title,
        read,
        mut unread,
    } = driven;
    let mut removed = Vec::new();
    let remove = |removed: &mut Vec<Removed>, why, page, text: String| {
        removed.push(Removed {
            why,
            page: Some(page),
            paragraph: None,
            text,
        });
    };
    let mut pages = Vec::new();
    let mut recognised = Vec::new();
    let mut letters = 0;
    for (number, one) in read {
        for (why, text) in one.hidden {
            remove(&mut removed, why, number, text);
        }
        letters += one
            .glyphs
            .iter()
            .filter(|g| {
                !g.c.is_ascii_digit() && !g.c.is_ascii_punctuation() && !g.c.is_whitespace()
            })
            .count();
        if screen::garbled(one.glyphs.iter().map(|g| g.c)) {
            let text = one.glyphs.iter().map(|g| g.c).collect();
            remove(&mut removed, Why::Garbled, number, text);
            unread.push(Unread {
                page: number,
                why: PageFail::Garbled,
            });
            continue;
        }
        if one.recognised {
            recognised.push(number);
        }
        pages.push(layout::Page {
            number,
            glyphs: one.glyphs,
        });
    }
    unread.sort_by_key(|u| u.page);
    let whole = |reason, detail| Refused {
        reason,
        detail,
        unread: unread.clone(),
    };
    let fails = |why: PageFail| unread.iter().filter(|u| u.why == why).count();
    if fails(PageFail::Garbled) > 0 && pages.iter().all(|p| p.glyphs.is_empty()) {
        return Err(whole(Reason::Garbled, "no page decodes"));
    }
    if unread.len() == count as usize {
        return Err(if fails(PageFail::Broken) == unread.len() {
            whole(Reason::Damaged, "no page can be read")
        } else {
            whole(Reason::TooLarge, "no page can be read within the bounds")
        });
    }
    if letters
        < tuning::SCAN_LETTERS_PER_PAGE
            * (count as usize - (unread.len() - fails(PageFail::Garbled)))
    {
        return Err(whole(Reason::Scanned, "there is no text layer to speak of"));
    }
    let (blocks, taken) = layout::arrange(pages);
    for one in taken {
        remove(&mut removed, one.why, one.page, one.text);
    }
    removed.sort_by_key(|r| r.page);
    if blocks.len() > limits.paragraphs {
        return Err(whole(Reason::TooLarge, "too many paragraphs"));
    }
    let mut at = vec![0usize; count as usize + 1];
    let paragraphs: Vec<Paragraph> = blocks
        .into_iter()
        .map(|block| {
            let mut text = String::new();
            let parts = block
                .parts
                .into_iter()
                .map(|(page, piece)| {
                    let len = piece.chars().count();
                    let start = at[page as usize];
                    at[page as usize] += len;
                    text.push_str(&piece);
                    PagePart { page, start, len }
                })
                .collect();
            Paragraph {
                text,
                heading: None,
                footnote: block.footnote,
                pages: parts,
                printed: None,
            }
        })
        .collect();
    if paragraphs.is_empty() {
        return Err(whole(Reason::Empty, "no visible text"));
    }
    Ok(Extracted {
        kind: Kind::Pdf,
        title: screen::title(title),
        pages: Some(count),
        paragraphs,
        removed,
        unread,
        recognised,
    })
}
