//! 认格式；两种压缩包（EPUB、ODT）和里面的 XML。包只读进内存，不往盘上解。

use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read as _},
};

use quick_xml::{
    NsReader, XmlVersion,
    escape::resolve_predefined_entity,
    events::{BytesStart, Event},
    name::ResolveResult,
};
use zip::{CompressionMethod, ZipArchive};

use super::{Format, Limits, Reason, Refused, html, isolate, refused, sink::Sink};

/// 认格式看内容，不看扩展名。
pub fn sniff(bytes: &[u8]) -> Format {
    if !bytes.starts_with(b"PK\x03\x04") {
        return flat_format(bytes);
    }
    let limits = Limits::default();
    if bytes.len() > limits.file_bytes {
        return Format::Unknown;
    }
    let bytes = bytes.to_vec();
    isolate::run(Some(limits.file_time), move || inspect(&bytes, &limits))
        .and_then(|format| format)
        .unwrap_or(Format::Unknown)
}

pub(super) fn inspect(bytes: &[u8], limits: &Limits) -> Result<Format, Refused> {
    if bytes.starts_with(b"PK\x03\x04") {
        directory(bytes, limits)?;
        return zipped(bytes, limits);
    }
    Ok(flat_format(bytes))
}

fn flat_format(bytes: &[u8]) -> Format {
    if bytes.starts_with(b"%PDF-") {
        return Format::Pdf;
    }
    if bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) {
        return Format::Word;
    }
    if bytes.starts_with(b"{\\rtf") {
        return Format::Rtf;
    }
    let marked = bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]);
    let head = &bytes[..bytes.len().min(64 * 1024)];
    if !marked && head.contains(&0) {
        return Format::Unknown;
    }
    if looks_html(head) {
        return Format::Html;
    }
    Format::Text
}

fn zipped(bytes: &[u8], limits: &Limits) -> Result<Format, Refused> {
    // 规范要求 `mimetype` 是第一个条目、不压缩。
    let media = bytes
        .get(30..38)
        .filter(|name| *name == b"mimetype")
        .map(|_| &bytes[38..bytes.len().min(38 + 100)]);
    let starts =
        |value: &[u8]| media.is_some_and(|m| m.windows(value.len()).take(20).any(|w| w == value));
    if starts(b"application/vnd.oasis.opendocument.text") {
        return Ok(Format::Odt);
    }
    if starts(b"application/epub+zip") {
        return Ok(Format::Epub);
    }
    let archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|_| damaged("the archive cannot be read"))?;
    if archive.len() > limits.entries {
        return Err(too_large("too many archive entries"));
    }
    let has = |name: &str| archive.index_for_name(name).is_some();
    Ok(if has("word/document.xml") {
        Format::Word
    } else if has("META-INF/container.xml") {
        Format::Epub
    } else if has("content.xml") {
        Format::Odt
    } else {
        Format::Unknown
    })
}

fn looks_html(head: &[u8]) -> bool {
    let text: String = head
        .iter()
        .take(4096)
        .filter(|&&b| b != 0)
        .map(|&b| b.to_ascii_lowercase() as char)
        .collect();
    let mut rest = text.trim_start_matches(['\u{ef}', '\u{bb}', '\u{bf}', '\u{ff}', '\u{fe}']);
    loop {
        rest = rest.trim_start();
        let skip = if rest.starts_with("<!--") {
            rest.find("-->").map(|at| at + 3)
        } else if rest.starts_with("<?") {
            rest.find('>').map(|at| at + 1)
        } else {
            None
        };
        match skip {
            Some(at) => rest = &rest[at..],
            None => break,
        }
    }
    let Some(tag) = rest.strip_prefix('<') else {
        return false;
    };
    let name = tag
        .split(|c: char| c.is_ascii_whitespace() || matches!(c, '/' | '>'))
        .next()
        .unwrap_or_default();
    matches!(
        name,
        "!doctype" | "!entity" | "!element" | "!attlist" | "!notation"
    ) || html::known_tag(name.rsplit(':').next().unwrap_or_default())
}

fn damaged(detail: &'static str) -> Refused {
    refused(Reason::Damaged, detail)
}

fn too_large(detail: &'static str) -> Refused {
    refused(Reason::TooLarge, detail)
}

/// 读目录记录：条目数要和尾部记的一致，有没有加密位。
fn directory(bytes: &[u8], limits: &Limits) -> Result<(), Refused> {
    let two = |at: usize| usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
    let four = |at: usize| two(at) | two(at + 2) << 16;
    let end = (bytes.len().saturating_sub(22 + 0xffff)..=bytes.len().saturating_sub(22))
        .rev()
        .find(|&at| bytes.get(at..at + 4) == Some(b"PK\x05\x06"))
        .filter(|&at| at + 22 <= bytes.len())
        .ok_or_else(|| damaged("the archive has no directory"))?;
    let (count, size) = (two(end + 10), four(end + 12));
    if count > limits.entries {
        return Err(too_large("too many archive entries"));
    }
    if count == 0xffff || size == 0xffff_ffff {
        return Ok(());
    }
    let mut at = end
        .checked_sub(size)
        .ok_or_else(|| damaged("the archive directory is damaged"))?;
    let mut found = 0;
    while at + 46 <= end && bytes[at..at + 4] == *b"PK\x01\x02" {
        if two(at + 8) & 1 != 0 {
            return Err(refused(Reason::Encrypted, "an archive entry is encrypted"));
        }
        at += 46 + two(at + 28) + two(at + 30) + two(at + 32);
        found += 1;
    }
    if found != count {
        return Err(damaged("the archive directory is damaged"));
    }
    Ok(())
}

/// 包里的路径照它的意思读：`./x` 是 `x`，`a//b` 是 `a/b`。绝对的、带反斜杠的、跑出包外的不收。
fn path(name: &str) -> Result<String, Refused> {
    let drive = name.as_bytes().get(1) == Some(&b':');
    if name.is_empty()
        || name.len() > 1024
        || name.contains(['\\', '\0'])
        || name.starts_with('/')
        || drive
    {
        return Err(damaged("an archive entry name is invalid"));
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in name.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts
                    .pop()
                    .ok_or_else(|| damaged("an archive entry name leaves the archive"))?;
            }
            part => parts.push(part),
        }
    }
    let mut out = parts.join("/");
    if name.ends_with('/') && !out.is_empty() {
        out.push('/');
    }
    Ok(out)
}

/// 每个条目都解开数一遍（哪个是炸弹都挡得住），只留 `keep` 要的。
fn archive(
    bytes: &[u8],
    limits: &Limits,
    keep: impl Fn(&str) -> bool,
) -> Result<HashMap<String, Vec<u8>>, Refused> {
    directory(bytes, limits)?;
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|_| damaged("the archive cannot be read"))?;
    if archive.len() > limits.entries {
        return Err(too_large("too many archive entries"));
    }
    let two = |at: usize| usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
    // 名字一模一样的条目，读包的库只留一个；和目录记的数对不上。
    let declared = bytes
        .windows(4)
        .rposition(|w| w == b"PK\x05\x06")
        .map_or(0, |end| two(end + 10));
    if declared != 0xffff && declared != archive.len() {
        return Err(damaged("an archive entry appears twice"));
    }
    let mut kept = HashMap::new();
    let mut seen = HashSet::new();
    let mut expanded = 0usize;
    let mut chunk = vec![0; 64 * 1024];
    for index in 0..archive.len() {
        let (name, size) = {
            let entry = archive
                .by_index_raw(index)
                .map_err(|_| damaged("an archive entry cannot be read"))?;
            if entry.encrypted() {
                return Err(refused(Reason::Encrypted, "an archive entry is encrypted"));
            }
            if !matches!(
                entry.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            ) {
                return Err(damaged("an archive entry uses an unknown compression"));
            }
            let name = entry
                .name()
                .map_err(|_| damaged("an archive entry name is invalid"))?;
            (path(name.as_ref())?, entry.size())
        };
        if !name.is_empty() && !seen.insert(name.to_lowercase()) {
            return Err(damaged("an archive entry appears twice"));
        }
        if size > limits.entry_bytes as u64 {
            return Err(too_large("an archive entry is too large"));
        }
        let mut entry = archive
            .by_index(index)
            .map_err(|_| damaged("an archive entry cannot be read"))?;
        let wanted = !name.is_empty() && !name.ends_with('/') && keep(&name);
        let mut content = Vec::new();
        let mut received = 0;
        loop {
            let n = entry
                .read(&mut chunk)
                .map_err(|_| damaged("an archive entry is damaged"))?;
            if n == 0 {
                break;
            }
            received += n;
            expanded += n;
            if received > limits.entry_bytes {
                return Err(too_large("an archive entry is too large"));
            }
            if expanded > limits.expanded_bytes {
                return Err(too_large("the archive expands too far"));
            }
            if expanded > 1 << 20 && expanded / bytes.len().max(1) > limits.ratio {
                return Err(too_large("the archive expands suspiciously far"));
            }
            if wanted {
                content.extend_from_slice(&chunk[..n]);
            }
        }
        if wanted {
            kept.insert(name, content);
        }
    }
    Ok(kept)
}

struct Element<'a> {
    namespace: &'a str,
    local: &'a str,
    attributes: &'a [(String, String)],
}

impl Element<'_> {
    /// 按本名取属性，不管前缀。
    fn attribute(&self, local: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|a| a.0.rsplit(':').next() == Some(local))
            .map(|a| a.1.as_str())
    }
}

enum Node<'a> {
    Open(Element<'a>),
    Close(&'a str, &'a str),
    Text(&'a str),
}

/// XML 部件的文字；带文档类型声明或实体声明的整个不收。
fn part(bytes: &[u8]) -> Result<String, Refused> {
    let text = html::decoded(bytes)?;
    let upper = text.as_bytes();
    let declares = upper
        .windows(9)
        .any(|w| w.eq_ignore_ascii_case(b"<!DOCTYPE"))
        || upper
            .windows(8)
            .any(|w| w.eq_ignore_ascii_case(b"<!ENTITY"));
    if declares {
        return Err(damaged("an XML part declares entities"));
    }
    Ok(text)
}

fn element_of(tag: &BytesStart<'_>) -> Result<Vec<(String, String)>, Refused> {
    let mut attributes = Vec::new();
    for attribute in tag.attributes() {
        let attribute = attribute.map_err(|_| damaged("an XML part is malformed"))?;
        let value = attribute
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|_| damaged("an XML part is malformed"))?;
        attributes.push((
            AsRef::<str>::as_ref(&attribute.key.as_ref()).to_owned(),
            value.into_owned(),
        ));
    }
    Ok(attributes)
}

fn namespace_of(resolved: &ResolveResult<'_>) -> String {
    match resolved {
        ResolveResult::Bound(namespace) => AsRef::<str>::as_ref(&namespace.as_ref()).to_owned(),
        _ => String::new(),
    }
}

/// 读一个部件，层数有限，不认任何声明。
fn xml(
    text: &str,
    limits: &Limits,
    mut handle: impl FnMut(Node<'_>) -> Result<(), Refused>,
) -> Result<(), Refused> {
    let malformed = || damaged("an XML part is malformed");
    let mut reader = NsReader::from_str(text);
    let mut depth = 0;
    loop {
        let (namespace, event) = reader.read_resolved_event().map_err(|_| malformed())?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                if depth >= limits.depth {
                    return Err(too_large("an XML part nests too deep"));
                }
                let namespace = namespace_of(&namespace);
                let attributes = element_of(tag)?;
                let local = tag.local_name();
                let local: &str = local.as_ref();
                handle(Node::Open(Element {
                    namespace: &namespace,
                    local,
                    attributes: &attributes,
                }))?;
                if matches!(event, Event::Empty(_)) {
                    handle(Node::Close(&namespace, local))?;
                } else {
                    depth += 1;
                }
            }
            Event::End(tag) => {
                depth = depth.checked_sub(1).ok_or_else(malformed)?;
                let namespace = namespace_of(&namespace);
                let local = tag.local_name();
                handle(Node::Close(&namespace, local.as_ref()))?;
            }
            Event::Text(t) => handle(Node::Text(&t.xml10_content()))?,
            Event::CData(t) => handle(Node::Text(&t.xml10_content()))?,
            Event::GeneralRef(reference) => {
                let one = match reference.resolve_char_ref() {
                    Ok(Some(c)) => c.to_string(),
                    Ok(None) => resolve_predefined_entity(&reference)
                        .ok_or_else(malformed)?
                        .to_owned(),
                    Err(_) => return Err(malformed()),
                };
                handle(Node::Text(&one))?;
            }
            Event::DocType(_) | Event::PI(_) => return Err(malformed()),
            Event::Eof => break,
            _ => {}
        }
    }
    if depth != 0 {
        return Err(malformed());
    }
    Ok(())
}

/// 部件里第一个叫这个名字的元素的文字。
fn first_text(text: &str, local: &str, limits: &Limits) -> Result<Option<String>, Refused> {
    let (mut inside, mut value, mut found) = (0usize, String::new(), None);
    xml(text, limits, |node| {
        match node {
            Node::Open(e) => {
                if found.is_none() && (inside > 0 || e.local == local) {
                    inside += 1;
                }
            }
            Node::Text(t) => {
                if inside > 0 && value.len() < 4096 {
                    value.push_str(t);
                }
            }
            Node::Close(..) => {
                if inside > 0 {
                    inside -= 1;
                    if inside == 0 {
                        found = Some(value.clone());
                    }
                }
            }
        }
        Ok(())
    })?;
    Ok(found)
}

// ---- EPUB --------------------------------------------------------------------------------------------------------

/// 只藏字体、不藏文字的两种混淆。
const FONT_OBFUSCATION: &[&str] = &[
    "http://www.idpf.org/2008/embedding",
    "http://ns.adobe.com/pdf/enc#RC",
];
const BINARY: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "ico", "svg", "ttf", "otf", "woff",
    "woff2", "eot", "mp3", "mp4", "m4a", "m4v", "aac", "ogg", "oga", "webm", "wav", "js", "pdf",
];

fn percent_decoded(href: &str) -> Option<String> {
    let bytes = href.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let hex = href.get(at + 1..at + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// 相对某个部件的链接指向包里哪个文件，带哪个 `#` 后面的名字。
fn target(from: &str, href: &str) -> Option<(String, String)> {
    let (file, fragment) = href.split_once('#').unwrap_or((href, ""));
    let file = percent_decoded(file)?;
    let folder = from.rfind('/').map_or("", |at| &from[..=at]);
    let full = if file.is_empty() {
        from.to_owned()
    } else {
        path(&format!("{folder}{file}")).ok()?
    };
    Some((full, fragment.to_owned()))
}

/// 导航文档里的纸书页码表：(章节文件, id) → 页码。表写得不规整就当没有。
fn page_list(nav: &str, at: &str, limits: &Limits) -> HashMap<String, HashMap<String, String>> {
    let mut out: HashMap<String, HashMap<String, String>> = HashMap::new();
    let (mut depth, mut inside, mut link, mut label) = (0usize, None, None, String::new());
    // 导航文档常带一行不含内部子集的类型声明，读 XML 前拿掉。
    let mut nav = nav.to_owned();
    if let Some(from) = nav.find("<!DOCTYPE")
        && let Some(length) = nav[from..].find('>')
        && !nav[from..from + length].contains('[')
    {
        nav.replace_range(from..=from + length, "");
    }
    let read = xml(&nav, limits, |node| {
        match node {
            Node::Open(e) => {
                depth += 1;
                let listed = e
                    .attribute("type")
                    .is_some_and(|t| t.split_whitespace().any(|t| t == "page-list"));
                if e.local == "nav" && listed {
                    inside = Some(depth);
                }
                if inside.is_some() && e.local == "a" {
                    link = e.attribute("href").and_then(|h| target(at, h));
                    label.clear();
                }
            }
            Node::Text(t) => {
                if link.is_some() && label.len() < 64 {
                    label.push_str(t);
                }
            }
            Node::Close(_, local) => {
                if local == "a"
                    && let Some((file, id)) = link.take()
                {
                    out.entry(file)
                        .or_default()
                        .insert(id, label.trim().to_owned());
                }
                if inside == Some(depth) {
                    inside = None;
                }
                depth -= 1;
            }
        }
        Ok(())
    });
    if read.is_err() {
        out.clear();
    }
    out
}

/// 正文章节按书脊次序读，每章只读一次，目录页不读。带 DRM 或加密的不收。
pub(super) fn epub(
    bytes: &[u8],
    limits: &Limits,
    sink: &mut Sink,
) -> Result<Option<String>, Refused> {
    let entries = archive(bytes, limits, |name| {
        let extension = name
            .rsplit('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        !BINARY.contains(&extension.as_str())
    })?;
    if entries.contains_key("META-INF/rights.xml") || entries.contains_key("META-INF/sinf.xml") {
        return Err(refused(Reason::Encrypted, "the book carries DRM"));
    }
    if let Some(encryption) = entries.get("META-INF/encryption.xml") {
        xml(&part(encryption)?, limits, |node| match node {
            Node::Open(e)
                if e.local == "EncryptionMethod"
                    && !FONT_OBFUSCATION
                        .contains(&e.attribute("Algorithm").unwrap_or_default()) =>
            {
                Err(refused(
                    Reason::Encrypted,
                    "the book's content is encrypted",
                ))
            }
            _ => Ok(()),
        })?;
    }
    let container = entries
        .get("META-INF/container.xml")
        .ok_or_else(|| damaged("the book has no container"))?;
    let mut package = None;
    xml(&part(container)?, limits, |node| {
        if let Node::Open(e) = node
            && e.local == "rootfile"
            && package.is_none()
            && e.attribute("media-type")
                .is_none_or(|t| t == "application/oebps-package+xml")
        {
            package = e.attribute("full-path").map(path).transpose()?;
        }
        Ok(())
    })?;
    let at = package
        .filter(|p| !p.is_empty())
        .ok_or_else(|| damaged("the book names no package"))?;
    let package = part(
        entries
            .get(&at)
            .ok_or_else(|| damaged("the book's package is missing"))?,
    )?;
    let mut manifest: HashMap<String, (String, String, bool)> = HashMap::new();
    let mut spine = Vec::new();
    xml(&package, limits, |node| {
        if let Node::Open(e) = node {
            if e.local == "item"
                && let (Some(id), Some(href)) = (e.attribute("id"), e.attribute("href"))
            {
                let nav = e
                    .attribute("properties")
                    .is_some_and(|p| p.split_whitespace().any(|p| p == "nav"));
                let kind = e.attribute("media-type").unwrap_or_default();
                manifest.insert(id.to_owned(), (href.to_owned(), kind.to_owned(), nav));
            } else if e.local == "itemref"
                && let Some(id) = e.attribute("idref")
            {
                spine.push(id.to_owned());
            }
        }
        Ok(())
    })?;
    let title = first_text(&package, "title", limits)?;
    let mut pages = HashMap::new();
    for (href, _, nav) in manifest.values() {
        if *nav
            && let Some((file, _)) = target(&at, href)
            && let Some(content) = entries.get(&file)
            && let Ok(text) = html::decoded(content)
        {
            pages = page_list(&text, &file, limits);
        }
    }
    let mut read = HashSet::new();
    let mut markup = 0;
    for id in spine {
        let Some((href, kind, nav)) = manifest.get(&id) else {
            continue;
        };
        if *nav || !matches!(kind.as_str(), "application/xhtml+xml" | "text/html") {
            continue;
        }
        let Some((file, _)) = target(&at, href) else {
            continue;
        };
        if !read.insert(file.clone()) {
            continue;
        }
        let Some(chapter) = entries.get(&file) else {
            continue;
        };
        let source = html::decoded(chapter)?;
        markup += source.len();
        if markup > limits.expanded_bytes {
            return Err(too_large("the chapters are too large"));
        }
        let mut reader = html::Html::new(sink, *limits);
        if let Some(ids) = pages.get(&file) {
            reader.page_ids = ids.clone();
        }
        // A chapter may refer to a stylesheet shipped in this archive. The
        // resolver only returns contained parts, and never follows external URLs.
        reader.read_with_sheets(
            &source,
            Some(&|href| {
                let href = href.trim();
                if href.starts_with('/') || href.split('/').next()?.contains(':') {
                    return None;
                }
                let (path, _) = target(&file, href)?;
                if !path.rsplit_once('.')?.1.eq_ignore_ascii_case("css") {
                    return None;
                }
                html::decoded(entries.get(&path)?).ok()
            }),
        )?;
        reader.finish()?;
    }
    Ok(title)
}

// ---- ODT ---------------------------------------------------------------------------------------------------------

const TEXT: &str = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const OFFICE: &str = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const DRAW: &str = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const STYLE: &str = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";

/// 注、批注、修订删掉的、框里的：不是正文。
fn skipped(namespace: &str, local: &str) -> bool {
    matches!(
        (namespace, local),
        (
            TEXT,
            "note" | "tracked-changes" | "sequence-decls" | "variable-decls"
        ) | (OFFICE, "annotation" | "forms")
            | (DRAW, "frame" | "custom-shape" | "rect" | "g")
    )
}

#[derive(Default)]
struct Styles {
    /// （族, 名）→（父样式, 是否隐藏；没写就随父样式）。
    all: HashMap<(String, String), (Option<String>, Option<bool>)>,
    current: Option<(String, String)>,
}

impl Styles {
    fn open(&mut self, e: &Element<'_>) {
        if e.namespace != STYLE {
            return;
        }
        if e.local == "style" {
            self.current = None;
            let (Some(name), Some(family)) = (e.attribute("name"), e.attribute("family")) else {
                return;
            };
            let key = (family.to_owned(), name.to_owned());
            if self.all.len() >= 10_000 && !self.all.contains_key(&key) {
                return;
            }
            let parent = e.attribute("parent-style-name").map(str::to_owned);
            self.all.insert(key.clone(), (parent, None));
            self.current = Some(key);
        } else if e.local == "text-properties"
            && let Some(display) = e.attribute("display")
            && let Some(style) = self.current.as_ref().and_then(|k| self.all.get_mut(k))
        {
            style.1 = Some(display == "none");
        }
    }

    fn hidden(&self, family: &str, name: Option<&str>) -> bool {
        let mut name = name.map(str::to_owned);
        for _ in 0..32 {
            let Some(style) = name.and_then(|n| self.all.get(&(family.to_owned(), n))) else {
                return false;
            };
            if let Some(hidden) = style.1 {
                return hidden;
            }
            name = style.0.clone();
        }
        false
    }
}

pub(super) fn odt(
    bytes: &[u8],
    limits: &Limits,
    sink: &mut Sink,
) -> Result<Option<String>, Refused> {
    let entries = archive(bytes, limits, |name| {
        matches!(
            name,
            "content.xml" | "styles.xml" | "meta.xml" | "META-INF/manifest.xml"
        )
    })?;
    if let Some(manifest) = entries.get("META-INF/manifest.xml") {
        xml(&part(manifest)?, limits, |node| match node {
            Node::Open(e) if e.local == "encryption-data" => {
                Err(refused(Reason::Encrypted, "the document has a password"))
            }
            _ => Ok(()),
        })?;
    }
    let content = entries
        .get("content.xml")
        .ok_or_else(|| damaged("the document has no content"))?;
    let title = match entries.get("meta.xml") {
        Some(meta) => first_text(&part(meta)?, "title", limits)?,
        None => None,
    };
    let mut styles = Styles::default();
    if let Some(common) = entries.get("styles.xml") {
        xml(&part(common)?, limits, |node| {
            match node {
                Node::Open(e) => styles.open(&e),
                Node::Close(STYLE, "style") => styles.current = None,
                _ => {}
            }
            Ok(())
        })?;
    }
    let (mut body, mut skip, mut hide) = (0usize, 0usize, 0usize);
    // 域里藏的字有时只写在属性上；元素里另有字时以元素里的为准。
    let mut recorded: Option<String> = None;
    // 当前位置外面开着的段：（标题层级, 整段是否隐藏）。
    let mut open: Vec<(Option<u8>, bool)> = Vec::new();
    let end = |sink: &mut Sink, paragraph: Option<(Option<u8>, bool)>| match paragraph {
        Some((_, true)) => {
            sink.discard();
            Ok(())
        }
        Some((heading, false)) => sink.flush(heading),
        None => sink.flush(None),
    };
    xml(&part(content)?, limits, |node| {
        match node {
            Node::Open(e) => {
                if e.namespace == OFFICE && e.local == "body" {
                    body += 1;
                }
                if body == 0 {
                    styles.open(&e);
                } else if skip > 0 || skipped(e.namespace, e.local) {
                    skip += 1;
                } else if hide > 0
                    || (e.namespace == TEXT
                        && (e.local == "hidden-text"
                            || (e.local == "section" && e.attribute("display") == Some("none"))
                            || (e.local == "span"
                                && styles.hidden("text", e.attribute("style-name")))))
                {
                    hide += 1;
                    if e.local == "hidden-text" {
                        recorded = e.attribute("string-value").map(str::to_owned);
                    }
                } else if e.namespace == TEXT {
                    match e.local {
                        "p" | "h" => {
                            if let Some(&around) = open.last() {
                                end(sink, Some(around))?;
                            }
                            let level = e
                                .attribute("outline-level")
                                .and_then(|l| l.parse::<u8>().ok())
                                .unwrap_or(1)
                                .clamp(1, 6);
                            open.push((
                                (e.local == "h").then_some(level),
                                styles.hidden("paragraph", e.attribute("style-name")),
                            ));
                        }
                        "hidden-paragraph" if e.attribute("is-hidden") == Some("true") => {
                            if let Some(paragraph) = open.last_mut() {
                                paragraph.1 = true;
                            }
                        }
                        "s" if !open.is_empty() => {
                            let count = e
                                .attribute("c")
                                .and_then(|c| c.parse().ok())
                                .unwrap_or(1usize);
                            sink.text(&" ".repeat(count.clamp(1, 1024)))?;
                        }
                        "tab" if !open.is_empty() => sink.text("\t")?,
                        "line-break" if !open.is_empty() => sink.line_break(),
                        _ => {}
                    }
                }
            }
            Node::Text(t) => {
                if body > 0 && skip == 0 {
                    if hide > 0 {
                        recorded = None;
                        sink.conceal(t)?;
                    } else if !open.is_empty() {
                        sink.text(&t.replace(['\t', '\r', '\n'], " "))?;
                    }
                }
            }
            Node::Close(namespace, local) => {
                if body == 0 {
                    if namespace == STYLE && local == "style" {
                        styles.current = None;
                    }
                } else if skip > 0 {
                    skip -= 1;
                } else if hide > 0 {
                    hide -= 1;
                    if let Some(value) = recorded.take() {
                        sink.conceal(&value)?;
                    }
                    if hide == 0 {
                        sink.reveal();
                    }
                } else if namespace == TEXT && matches!(local, "p" | "h") {
                    end(sink, open.pop())?;
                } else if namespace == OFFICE && local == "body" {
                    body -= 1;
                }
            }
        }
        Ok(())
    })?;
    Ok(title)
}
