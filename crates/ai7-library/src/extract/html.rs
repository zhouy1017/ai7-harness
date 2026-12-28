//! 网页和电子书的章节。自己拆标记，什么都不下载、不展开、不执行。

use std::collections::HashMap;

use super::{
    Limits, Reason, Refused,
    css::{self, Element, Styles},
    decode, refused,
    sink::Sink,
};

const BLOCKS: &[&str] = &[
    "address",
    "article",
    "aside",
    "blockquote",
    "body",
    "caption",
    "center",
    "dd",
    "details",
    "dialog",
    "dir",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hgroup",
    "hr",
    "html",
    "legend",
    "li",
    "listing",
    "main",
    "menu",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
];
/// 里面的单个 `<br>` 只是换行的块；别处的 `<br>` 分段。
const LINE_HOLDERS: &[&str] = &[
    "p",
    "li",
    "dd",
    "dt",
    "td",
    "th",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "pre",
    "listing",
    "caption",
    "figcaption",
    "summary",
    "legend",
    "address",
];
const VOID: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta", "param",
    "source", "track", "wbr",
];
/// 里面的东西页面上本来就不当正文显示，整个不读。
const UNREAD: &[&str] = &[
    "template", "noscript", "svg", "math", "object", "select", "button", "canvas", "audio",
    "video", "map", "datalist",
];
/// 内容原样到自己的结束标签为止。
const RAW: &[&str] = &[
    "script", "style", "xmp", "iframe", "noembed", "noframes", "textarea", "title",
];
const PREFORMATTED: &[&str] = &["pre", "listing", "plaintext"];
const INLINE: &[&str] = &[
    "a", "abbr", "b", "bdi", "bdo", "cite", "code", "dfn", "em", "i", "kbd", "label", "mark", "q",
    "rp", "rt", "ruby", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var",
];

pub(super) fn known_tag(name: &str) -> bool {
    BLOCKS.contains(&name)
        || UNREAD.contains(&name)
        || RAW.contains(&name)
        || VOID.contains(&name)
        || INLINE.contains(&name)
        || PREFORMATTED.contains(&name)
        || name == "head"
}
const SCOPE: &[&str] = &[
    "html", "table", "td", "th", "caption", "template", "object", "button", "marquee", "applet",
];

/// 一个开始标签会结束哪个还开着的元素：（要结束的，找到哪里为止）。
fn implied(name: &str) -> Option<(&'static [&'static str], &'static [&'static str])> {
    Some(match name {
        "li" => (&["li"], &["ul", "ol", "menu", "dir"]),
        "dt" | "dd" => (&["dt", "dd"], &["dl"]),
        "tr" => (&["tr"], &["html", "table", "template"]),
        "td" | "th" => (&["td", "th"], &["html", "table", "template", "tr"]),
        "option" => (&["option"], &["html", "select", "datalist", "template"]),
        _ => return None,
    })
}

struct Open {
    element: Element,
    unread: bool,
    hidden: bool,
    footnote: bool,
}

pub(super) struct Html<'a> {
    sink: &'a mut Sink,
    limits: Limits,
    stack: Vec<Open>,
    unread: usize,
    hidden: usize,
    styles: Styles,
    pub(super) title: Option<String>,
    /// 电子书的页码表：本章里哪个 id 是纸书第几页。
    pub(super) page_ids: HashMap<String, String>,
}

type ReadSheet<'a> = dyn Fn(&str) -> Option<String> + 'a;

fn heading(name: &str) -> Option<u8> {
    let level = name.strip_prefix('h')?.parse::<u8>().ok()?;
    (name.len() == 2 && (1..=6).contains(&level)).then_some(level)
}

impl<'a> Html<'a> {
    pub(super) fn new(sink: &'a mut Sink, limits: Limits) -> Self {
        Self {
            sink,
            limits,
            stack: Vec::new(),
            unread: 0,
            hidden: 0,
            styles: Styles::default(),
            title: None,
            page_ids: HashMap::new(),
        }
    }

    fn flush(&mut self) -> Result<(), Refused> {
        let level = self
            .stack
            .iter()
            .rev()
            .find_map(|o| heading(&o.element.name));
        self.sink.footnote = self.stack.iter().any(|o| o.footnote);
        let done = self.sink.flush(level);
        self.sink.footnote = false;
        done
    }

    fn quiet(&self) -> bool {
        self.unread == 0 && self.hidden == 0
    }

    fn pop(&mut self) -> Result<(), Refused> {
        if self.quiet()
            && self
                .stack
                .last()
                .is_some_and(|o| BLOCKS.contains(&o.element.name.as_str()))
        {
            self.flush()?;
        }
        if let Some(top) = self.stack.pop() {
            self.unread -= usize::from(top.unread);
            self.hidden -= usize::from(top.hidden);
            if top.hidden && self.hidden == 0 {
                self.sink.reveal();
            }
        }
        Ok(())
    }

    fn end_implied(&mut self, closes: &[&str], stops: &[&str]) -> Result<(), Refused> {
        let found = self.stack.iter().rposition(|o| {
            let name = o.element.name.as_str();
            closes.contains(&name) || stops.contains(&name) || UNREAD.contains(&name)
        });
        if let Some(at) = found
            && closes.contains(&self.stack[at].element.name.as_str())
        {
            while self.stack.len() > at {
                self.pop()?;
            }
        }
        Ok(())
    }

    fn start(
        &mut self,
        name: &str,
        closed: bool,
        attributes: Vec<(String, String)>,
    ) -> Result<(), Refused> {
        let element = Element {
            name: name.to_owned(),
            attributes,
        };
        let get = |key: &str| element.attribute(key);
        if name == "br" {
            if !self.quiet()
                || self
                    .styles
                    .hides(&element, self.stack.iter().rev().map(|o| &o.element))
            {
                return Ok(());
            }
            let holds = self
                .stack
                .iter()
                .rev()
                .find(|o| BLOCKS.contains(&o.element.name.as_str()))
                .is_some_and(|o| LINE_HOLDERS.contains(&o.element.name.as_str()));
            if self.sink.line_empty() {
                if self.sink.holds_text() {
                    self.flush()?;
                }
            } else if holds {
                self.sink.line_break();
            } else {
                self.flush()?;
            }
            return Ok(());
        }
        if BLOCKS.contains(&name) {
            self.end_implied(&["p"], SCOPE)?;
        }
        // 列表项的边界还包括 `SCOPE`；行、格子、选项只认自己那几个，不然会被外层的格子挡住。
        if let Some((closes, stops)) = implied(name) {
            if matches!(name, "li" | "dt" | "dd") {
                let stops: Vec<&str> = stops.iter().chain(SCOPE).copied().collect();
                self.end_implied(closes, &stops)?;
            } else {
                self.end_implied(closes, stops)?;
            }
        }
        if self.quiet() && BLOCKS.contains(&name) {
            self.flush()?;
        }
        // 纸书页码：页码表点到的元素，或者书里自己标的分页记号。
        let pagebreak = get("epub:type")
            .is_some_and(|t| t.split_whitespace().any(|t| t == "pagebreak"))
            || get("role") == Some("doc-pagebreak");
        if let Some(page) = get("id").and_then(|id| self.page_ids.get(id)) {
            self.sink.printed = Some(page.clone());
        } else if pagebreak && let Some(page) = get("title").or_else(|| get("aria-label")) {
            self.sink.printed = Some(page.trim().to_owned());
        }
        if VOID.contains(&name) || closed {
            return Ok(());
        }
        if self.stack.len() >= self.limits.depth {
            return Err(refused(Reason::TooLarge, "markup nests too deep"));
        }
        let unread = UNREAD.contains(&name);
        let hidden = self
            .styles
            .hides(&element, self.stack.iter().rev().map(|o| &o.element));
        self.unread += usize::from(unread);
        self.hidden += usize::from(hidden);
        let footnote = get("epub:type").is_some_and(|t| {
            t.split_whitespace()
                .any(|t| matches!(t, "footnote" | "endnote" | "rearnote"))
        }) || matches!(get("role"), Some("doc-footnote" | "doc-endnote"));
        self.stack.push(Open {
            element,
            unread,
            hidden,
            footnote,
        });
        Ok(())
    }

    fn end(&mut self, name: &str) -> Result<(), Refused> {
        match self.stack.iter().rposition(|o| o.element.name == name) {
            Some(at) => {
                while self.stack.len() > at {
                    self.pop()?;
                }
            }
            None if name == "p" && self.quiet() => self.flush()?,
            None => {}
        }
        Ok(())
    }

    fn text(&mut self, raw: &str) -> Result<(), Refused> {
        if self.unread > 0 || raw.is_empty() {
            return Ok(());
        }
        let text = references(raw);
        if self.hidden > 0 {
            return self.sink.conceal(&collapse(&text));
        }
        if self
            .stack
            .iter()
            .any(|o| PREFORMATTED.contains(&o.element.name.as_str()))
        {
            for (at, line) in text.replace("\r\n", "\n").split(['\r', '\n']).enumerate() {
                if at > 0 {
                    self.sink.line_break();
                }
                self.sink.text(line)?;
            }
            return Ok(());
        }
        self.sink.text(&collapse(&text))
    }

    pub(super) fn read(&mut self, source: &str) -> Result<(), Refused> {
        self.read_with_sheets(source, None)
    }

    pub(super) fn read_with_sheets(
        &mut self,
        source: &str,
        load: Option<&ReadSheet<'_>>,
    ) -> Result<(), Refused> {
        let has = |tag: &[u8]| {
            source
                .as_bytes()
                .windows(tag.len())
                .any(|w| w.eq_ignore_ascii_case(tag))
        };
        if has(b"<style") || (load.is_some() && has(b"<link")) {
            self.scan(source, true, load)?;
        }
        self.scan(source, false, None)
    }

    fn scan(
        &mut self,
        source: &str,
        styles_only: bool,
        load: Option<&ReadSheet<'_>>,
    ) -> Result<(), Refused> {
        let bytes = source.as_bytes();
        let find = |token: &str, from: usize| {
            source[from..]
                .find(token)
                .map_or(source.len(), |at| from + at)
        };
        let too_long = || refused(Reason::TooLarge, "a tag is over its bound");
        let (mut at, mut template_depth, mut sheet_bytes) = (0, 0usize, 0usize);
        while at < source.len() {
            let open = find("<", at);
            if !styles_only {
                self.text(&source[at..open])?;
            }
            at = open;
            if at >= source.len() {
                break;
            }
            let rest = &source[at..];
            if rest.starts_with("<!--") {
                at = (find("-->", at + 4) + 3).min(source.len());
                continue;
            }
            if rest.starts_with("<![CDATA[") {
                let end = find("]]>", at + 9);
                if !styles_only {
                    self.text(&source[at + 9..end].replace('&', "&amp;"))?;
                }
                at = (end + 3).min(source.len());
                continue;
            }
            if rest.starts_with("<!") || rest.starts_with("<?") {
                let end = find(">", at);
                if end - at > self.limits.markup_bytes {
                    return Err(too_long());
                }
                let declaration = source[at + 2..end].to_ascii_uppercase();
                let declares = ["ENTITY", "ELEMENT", "ATTLIST", "NOTATION"]
                    .iter()
                    .any(|w| declaration.starts_with(w))
                    || (declaration.starts_with("DOCTYPE") && declaration.contains('['));
                if declares {
                    return Err(refused(Reason::Damaged, "the file declares entities"));
                }
                at = (end + 1).min(source.len());
                continue;
            }
            let closing = bytes.get(at + 1) == Some(&b'/');
            let from = at + if closing { 2 } else { 1 };
            let length = bytes[from.min(bytes.len())..]
                .iter()
                .take(128)
                .take_while(|b| b.is_ascii_alphanumeric() || b":_.-".contains(b))
                .count();
            if length == 0 || !bytes[from].is_ascii_alphabetic() {
                if !styles_only {
                    self.text("&lt;")?;
                }
                at += 1;
                continue;
            }
            let qualified = source[from..from + length].to_ascii_lowercase();
            let name = qualified.rsplit(':').next().unwrap_or_default().to_owned();
            // 标签到第一个不在引号里的 `>` 为止。
            let (mut cursor, mut quote, mut previous) = (from + length, None, 0u8);
            while cursor < bytes.len() {
                let b = bytes[cursor];
                match quote {
                    Some(q) if b == q => quote = None,
                    Some(_) => {}
                    None if (b == b'"' || b == b'\'') && previous == b'=' => quote = Some(b),
                    None if b == b'>' => break,
                    None => {}
                }
                if !b.is_ascii_whitespace() {
                    previous = b;
                }
                cursor += 1;
                if cursor - at > self.limits.markup_bytes {
                    return Err(too_long());
                }
            }
            let closed = bytes[cursor - 1] == b'/';
            let attributes = attributes(&source[from + length..cursor]);
            at = (cursor + 1).min(source.len());
            let get = |key| {
                attributes
                    .iter()
                    .find(|(name, _)| name == key)
                    .map(|(_, value)| value.as_str())
            };
            if styles_only && name == "template" {
                if closing {
                    template_depth = template_depth.saturating_sub(1);
                } else if !closed {
                    template_depth += 1;
                }
            }
            if closing {
                if !styles_only {
                    self.end(&name)?;
                }
                continue;
            }
            if RAW.contains(&name.as_str()) && !closed {
                let (end, after) = raw_end(source, at, &name);
                if styles_only
                    && name == "style"
                    && template_depth == 0
                    && get("media").is_none_or(css::screen_media)
                    && get("type").is_none_or(|t| t.eq_ignore_ascii_case("text/css"))
                {
                    self.styles.read(&source[at..end]);
                }
                if !styles_only && name == "title" && self.title.is_none() && self.unread == 0 {
                    self.title = Some(references(&source[at..end]));
                }
                at = after;
                continue;
            }
            if styles_only
                && template_depth == 0
                && name == "link"
                && get("rel").is_some_and(|rel| {
                    let words = rel.split_ascii_whitespace();
                    words
                        .clone()
                        .any(|word| word.eq_ignore_ascii_case("stylesheet"))
                        && !words
                            .clone()
                            .any(|word| word.eq_ignore_ascii_case("alternate"))
                })
                && get("disabled").is_none()
                && get("media").is_none_or(css::screen_media)
                && let Some(sheet) = get("href").and_then(|href| load.and_then(|read| read(href)))
            {
                sheet_bytes += sheet.len();
                if sheet_bytes > self.limits.expanded_bytes {
                    return Err(refused(Reason::TooLarge, "the stylesheets are too large"));
                }
                self.styles.read(&sheet);
            }
            if !styles_only {
                self.start(&name, closed, attributes)?;
            }
        }
        Ok(())
    }

    /// 文档到头：还开着的一起结束。
    pub(super) fn finish(mut self) -> Result<Option<String>, Refused> {
        while !self.stack.is_empty() {
            self.pop()?;
        }
        self.sink.footnote = false;
        self.sink.flush(None)?;
        Ok(self.title)
    }
}

/// `</name` 在哪里，以及那个标签之后。
fn raw_end(source: &str, from: usize, name: &str) -> (usize, usize) {
    let bytes = source.as_bytes();
    let mut at = from;
    while let Some(found) = source[at..].find("</") {
        let start = at + found;
        let after = start + 2 + name.len();
        if bytes
            .get(start + 2..after)
            .is_some_and(|n| n.eq_ignore_ascii_case(name.as_bytes()))
            && bytes
                .get(after)
                .is_some_and(|&b| b == b'>' || b == b'/' || b.is_ascii_whitespace())
        {
            let close = source[start..]
                .find('>')
                .map_or(source.len(), |c| start + c + 1);
            return (start, close);
        }
        at = start + 2;
    }
    (source.len(), source.len())
}

/// 开始标签里的属性，名字转小写，值里的字符引用解开。
fn attributes(mut rest: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let skip = |c: char| c.is_ascii_whitespace() || c == '/' || c == '"' || c == '\'';
    loop {
        rest = rest.trim_start_matches(|c| skip(c) || c == '=' || c == '<');
        if rest.is_empty() || out.len() >= 64 {
            return out;
        }
        let end = rest
            .find(|c| skip(c) || c == '=' || c == '<')
            .unwrap_or(rest.len());
        let name = rest[..end].to_ascii_lowercase();
        rest = rest[end..].trim_start();
        let mut value = "";
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start();
            match after.chars().next() {
                Some(q @ ('"' | '\'')) => {
                    let body = &after[1..];
                    let end = body.find(q).unwrap_or(body.len());
                    value = &body[..end];
                    rest = &body[(end + 1).min(body.len())..];
                }
                _ => {
                    let end = after
                        .find(|c: char| c.is_ascii_whitespace())
                        .unwrap_or(after.len());
                    value = &after[..end];
                    rest = &after[end..];
                }
            }
        }
        out.push((name, references(value)));
    }
}

fn collapse(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = false;
    for c in text.chars() {
        if matches!(c, '\t' | '\n' | '\u{c}' | '\r' | ' ') {
            if !space {
                out.push(' ');
            }
            space = true;
        } else {
            out.push(c);
            space = false;
        }
    }
    out
}

const NAMED: &[(&str, char)] = &[
    ("amp", '&'),
    ("lt", '<'),
    ("gt", '>'),
    ("quot", '"'),
    ("apos", '\''),
    ("nbsp", '\u{a0}'),
    ("ensp", '\u{2002}'),
    ("emsp", '\u{2003}'),
    ("thinsp", '\u{2009}'),
    ("zwnj", '\u{200c}'),
    ("zwj", '\u{200d}'),
    ("lrm", '\u{200e}'),
    ("rlm", '\u{200f}'),
    ("ndash", '–'),
    ("mdash", '—'),
    ("lsquo", '‘'),
    ("rsquo", '’'),
    ("sbquo", '‚'),
    ("ldquo", '“'),
    ("rdquo", '”'),
    ("bdquo", '„'),
    ("hellip", '…'),
    ("middot", '·'),
    ("bull", '•'),
    ("copy", '©'),
    ("reg", '®'),
    ("trade", '™'),
    ("deg", '°'),
    ("plusmn", '±'),
    ("times", '×'),
    ("divide", '÷'),
    ("laquo", '«'),
    ("raquo", '»'),
    ("lsaquo", '‹'),
    ("rsaquo", '›'),
    ("iexcl", '¡'),
    ("iquest", '¿'),
    ("cent", '¢'),
    ("pound", '£'),
    ("yen", '¥'),
    ("euro", '€'),
    ("sect", '§'),
    ("para", '¶'),
    ("shy", '\u{ad}'),
    ("prime", '′'),
    ("Prime", '″'),
    ("micro", 'µ'),
    ("frac12", '½'),
    ("frac14", '¼'),
    ("frac34", '¾'),
    ("sup1", '¹'),
    ("sup2", '²'),
    ("sup3", '³'),
    ("larr", '←'),
    ("rarr", '→'),
    ("uarr", '↑'),
    ("darr", '↓'),
];
/// 浏览器认得不带分号写法的几个。
const BARE: &[&str] = &["amp", "lt", "gt", "quot", "nbsp", "copy", "reg"];
/// 128 到 159 的数字引用，按 windows-1252 读。
const C1: [u32; 32] = [
    0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039,
    0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc,
    0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];

fn numbered(digits: &str, radix: u32) -> char {
    let digits = digits.trim_start_matches('0');
    let value = if digits.is_empty() {
        0
    } else {
        u32::from_str_radix(digits, radix).unwrap_or(u32::MAX)
    };
    let value = match value {
        0x80..=0x9f => C1[value as usize - 0x80],
        value => value,
    };
    match char::from_u32(value) {
        Some(c) if value > 0 => c,
        _ => '\u{fffd}',
    }
}

/// 解开字符引用；不认识的名字原样留着，绝不展开。
pub(super) fn references(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let body = &rest.as_bytes()[1..];
        let count =
            |from: usize, ok: fn(&u8) -> bool| body[from..].iter().take_while(|b| ok(b)).count();
        let (decoded, used) = match body {
            [b'#', b'x' | b'X', ..] => {
                let n = count(2, u8::is_ascii_hexdigit);
                ((n > 0).then(|| numbered(&rest[3..3 + n], 16)), 3 + n)
            }
            [b'#', ..] => {
                let n = count(1, u8::is_ascii_digit);
                ((n > 0).then(|| numbered(&rest[2..2 + n], 10)), 2 + n)
            }
            _ => {
                let n = count(0, u8::is_ascii_alphanumeric).min(32);
                let name = &rest[1..1 + n];
                let semicolon = body.get(n) == Some(&b';');
                (
                    NAMED
                        .iter()
                        .find(|e| e.0 == name && (semicolon || BARE.contains(&name)))
                        .map(|e| e.1),
                    1 + n,
                )
            }
        };
        match decoded {
            Some(c) => {
                out.push(c);
                let semicolon = usize::from(rest.as_bytes().get(used) == Some(&b';'));
                rest = &rest[used + semicolon..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// 文件开头自己写的编码名：XML 声明的，或 `<meta>` 的。
fn declared(bytes: &[u8]) -> Option<String> {
    let head: String = bytes
        .iter()
        .take(1024)
        .map(|&b| b.to_ascii_lowercase() as char)
        .collect();
    let at = if head.starts_with("<?xml") {
        let end = head.find('>')?;
        head[..end].find("encoding").map(|at| at + 8)
    } else {
        None
    };
    let at = at.or_else(|| {
        let meta = head.find("<meta")?;
        head[meta..].find("charset").map(|at| meta + at + 7)
    })?;
    let rest = head[at..]
        .trim_start()
        .strip_prefix('=')?
        .trim_start_matches([' ', '"', '\'']);
    let name: String = rest
        .chars()
        .take(40)
        .take_while(|c| c.is_ascii_alphanumeric() || "._-".contains(*c))
        .collect();
    (!name.is_empty()).then_some(name)
}

pub(super) fn decoded(bytes: &[u8]) -> Result<String, Refused> {
    decode::markup(bytes, declared(bytes).as_deref())
}

pub(super) fn page(
    bytes: &[u8],
    limits: &Limits,
    sink: &mut Sink,
) -> Result<Option<String>, Refused> {
    let source = decoded(bytes)?;
    let mut html = Html::new(sink, *limits);
    html.read(&source)?;
    html.finish()
}
