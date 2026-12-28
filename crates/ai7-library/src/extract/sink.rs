//! 没有版面的格式（网页、电子书、ODT、RTF、纯文字、Word 段落）收段落的地方。

use super::{Extracted, Kind, Limits, Paragraph, Reason, Refused, Removed, Why, refused, screen};

pub(super) struct Sink {
    limits: Limits,
    paragraphs: Vec<Paragraph>,
    removed: Vec<Removed>,
    /// 当前段里写完的行。
    lines: Vec<String>,
    line: String,
    /// 还没记下的藏字。
    hidden: String,
    characters: usize,
    /// 解不通的行和收下的行各多少字节。
    pub(super) unreadable: usize,
    pub(super) footnote: bool,
    pub(super) printed: Option<String>,
    started: Option<String>,
}

impl Sink {
    pub(super) fn new(limits: Limits) -> Self {
        Self {
            limits,
            paragraphs: Vec::new(),
            removed: Vec::new(),
            lines: Vec::new(),
            line: String::new(),
            hidden: String::new(),
            characters: 0,
            unreadable: 0,
            footnote: false,
            printed: None,
            started: None,
        }
    }

    fn count(&mut self, text: &str) -> Result<(), Refused> {
        self.characters += text.chars().count();
        if self.characters > self.limits.characters {
            return Err(refused(Reason::TooLarge, "text is over its bound"));
        }
        Ok(())
    }

    fn here(&self) -> Option<u32> {
        Some(self.paragraphs.len() as u32)
    }

    pub(super) fn remove(&mut self, why: Why, text: String) {
        let paragraph = self.here();
        if let Some(last) = self.removed.last_mut()
            && last.why == why
            && last.paragraph == paragraph
            && why != Why::Garbled
        {
            last.text.push_str(&text);
            return;
        }
        self.removed.push(Removed {
            why,
            page: None,
            paragraph,
            text,
        });
    }

    pub(super) fn text(&mut self, value: &str) -> Result<(), Refused> {
        self.count(value)?;
        for c in value.chars() {
            if let Some(why) = screen::unseen(c) {
                self.remove(why, c.to_string());
                continue;
            }
            let c = match c {
                '\r' | '\n' => ' ',
                c if screen::control(c) => continue,
                c => c,
            };
            if self.line.is_empty() {
                if c.is_whitespace() {
                    continue;
                }
                if self.lines.is_empty() {
                    self.started = self.printed.clone();
                }
            }
            self.line.push(c);
        }
        Ok(())
    }

    /// 读者看不见的字：记下来，不进正文。
    pub(super) fn conceal(&mut self, value: &str) -> Result<(), Refused> {
        self.count(value)?;
        self.hidden
            .extend(value.chars().filter(|&c| !screen::control(c)));
        Ok(())
    }

    /// 一截藏字到头了。
    pub(super) fn reveal(&mut self) {
        let hidden = std::mem::take(&mut self.hidden);
        if !hidden.trim().is_empty() {
            self.remove(Why::Hidden, hidden.trim().to_owned());
        }
    }

    pub(super) fn line_empty(&self) -> bool {
        self.line.is_empty()
    }

    pub(super) fn holds_text(&self) -> bool {
        !self.lines.is_empty() || !self.line.is_empty()
    }

    pub(super) fn line_break(&mut self) {
        if !self.line.is_empty() {
            let line = std::mem::take(&mut self.line);
            self.lines.push(line.trim_end().to_owned());
        }
    }

    pub(super) fn flush(&mut self, heading: Option<u8>) -> Result<(), Refused> {
        self.line_break();
        if self.lines.is_empty() {
            return Ok(());
        }
        if self.paragraphs.len() >= self.limits.paragraphs {
            return Err(refused(Reason::TooLarge, "too many paragraphs"));
        }
        self.paragraphs.push(Paragraph {
            text: std::mem::take(&mut self.lines).join("\n"),
            heading,
            footnote: self.footnote,
            pages: Vec::new(),
            printed: self.started.take(),
        });
        Ok(())
    }

    /// 这一段整个是藏起来的。
    pub(super) fn discard(&mut self) {
        self.line_break();
        let text = std::mem::take(&mut self.lines).join("\n");
        if !text.is_empty() {
            self.remove(Why::Hidden, text);
        }
    }

    pub(super) fn finish(
        mut self,
        kind: Kind,
        title: Option<String>,
    ) -> Result<Extracted, Refused> {
        self.flush(None)?;
        self.reveal();
        let bytes: usize = self.paragraphs.iter().map(|p| p.text.len()).sum();
        if screen::garbled(self.paragraphs.iter().flat_map(|p| p.text.chars()))
            || (self.unreadable > 0
                && self.unreadable as f32
                    >= (self.unreadable + bytes) as f32 * super::tuning::GARBLED_SHARE)
        {
            return Err(refused(Reason::Garbled, "the text does not decode"));
        }
        if self.paragraphs.is_empty() {
            return Err(refused(Reason::Empty, "no text"));
        }
        Ok(Extracted {
            kind,
            title: screen::title(title),
            pages: None,
            paragraphs: self.paragraphs,
            removed: self.removed,
            unread: Vec::new(),
            recognised: Vec::new(),
        })
    }
}
