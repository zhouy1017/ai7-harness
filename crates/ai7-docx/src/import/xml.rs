//! 一个部件读成一棵树，每个元素记着它在部件里的字节区间。
//!
//! 不认文档类型声明：实体展开、引用外面的文件都从这里挡住。名字按命名空间换成惯用的前缀，
//! 换了前缀写的文件也读得出来，一个字不会因此漏掉。

use std::{collections::HashMap, ops::Range};

use quick_xml::{
    Reader, XmlVersion,
    escape::resolve_predefined_entity,
    events::{BytesStart, Event},
};

use super::ImportRefused;

const MAX_DEPTH: usize = 256;
const MAX_NODES: usize = 6_000_000;

/// 这个元素的这个属性，读法会不会照抄很多遍：编号、署名、时间跟着每一截字和每一段注文，
/// 样式名、列表号、颜色跟着每一段、每一截。照抄的在读到时限住长度，超了整份不导；
/// 别的属性（控件标签、图和表的说明这些）多长都行。
fn copied(element: &str, attribute: &str) -> bool {
    matches!(
        (element, attribute),
        (_, "w:id" | "w:author" | "w:date")
            | ("w:style", "w:styleId")
            | (
                "w:pStyle" | "w:rStyle" | "w:name" | "w:numId" | "w:abstractNumId" | "w:color",
                "w:val"
            )
            | ("w:shd", "w:fill")
            | (
                "w:bookmarkStart" | "w:moveFromRangeStart" | "w:moveToRangeStart",
                "w:name"
            )
            | ("w:p", "w14:paraId")
            | ("w16cid:commentId", "w16cid:durableId")
            | (
                "a:blip" | "v:imagedata" | "o:OLEObject",
                "r:embed" | "r:id" | "r:link"
            )
            | ("Default" | "Override", "ContentType")
    )
}

/// 开关类属性写着的 `w:val` 是不是开。
pub(super) fn on(value: Option<&str>) -> bool {
    !matches!(value, Some("0" | "false" | "off" | "none"))
}

/// 开关是一个属性的，如默认样式的 `w:default`：没写这个属性就是关着，写了的和上面一样认。
pub(super) fn switched(value: Option<&str>) -> bool {
    value.is_some() && on(value)
}

#[derive(Debug)]
pub(super) struct Element {
    pub name: String,
    attrs: Vec<(String, String)>,
    pub children: Vec<Node>,
    pub bytes: Range<usize>,
}

#[derive(Debug)]
pub(super) enum Node {
    Element(Element),
    Text(String),
}

impl Element {
    pub(super) fn attr(&self, name: &str) -> Option<&str> {
        let mut attrs = self.attrs.iter();
        attrs
            .find(|(one, _)| one == name)
            .map(|(_, value)| &**value)
    }

    /// `w:val`。
    pub(super) fn val(&self) -> Option<&str> {
        self.attr("w:val")
    }

    /// 开关类属性：写了元素、没写 `w:val` 就是开。
    pub(super) fn on(&self) -> bool {
        on(self.val())
    }

    pub(super) fn elements(&self) -> impl Iterator<Item = &Element> {
        self.children.iter().filter_map(|node| match node {
            Node::Element(element) => Some(element),
            Node::Text(_) => None,
        })
    }

    pub(super) fn child(&self, name: &str) -> Option<&Element> {
        self.elements().find(|one| one.name == name)
    }

    /// 往下第一个叫这个名字的。
    pub(super) fn find(&self, name: &str) -> Option<&Element> {
        self.elements().find_map(|one| match one.name == name {
            true => Some(one),
            false => one.find(name),
        })
    }

    /// 往下全部叫这个名字的，找到了就不再往里找。
    pub(super) fn all<'a>(&'a self, name: &str, found: &mut Vec<&'a Element>) {
        for one in self.elements() {
            if one.name == name {
                found.push(one);
            } else {
                one.all(name, found);
            }
        }
    }

    /// 直接装着的文字。
    pub(super) fn text(&self) -> String {
        let text = self.children.iter().filter_map(|node| match node {
            Node::Text(text) => Some(&**text),
            Node::Element(_) => None,
        });
        text.collect()
    }
}

/// 常见命名空间的惯用前缀。过渡版和严格版网址不同，结尾一样。
fn usual_prefix(namespace: &str) -> Option<&'static str> {
    Some(match namespace.trim_end_matches('/') {
        one if one.ends_with("wordprocessingml/2006/main") => "w",
        one if one.ends_with("wordprocessingml/main") => "w",
        one if one.ends_with("officeDocument/2006/relationships") => "r",
        one if one.ends_with("officeDocument/relationships") => "r",
        one if one.ends_with("officeDocument/2006/math") => "m",
        one if one.ends_with("officeDocument/math") => "m",
        one if one.ends_with("markup-compatibility/2006") => "mc",
        one if one.ends_with("drawingml/2006/main") => "a",
        one if one.ends_with("drawingml/main") => "a",
        one if one.ends_with("urn:schemas-microsoft-com:vml") => "v",
        one if one.ends_with("office/word/2010/wordml") => "w14",
        one if one.ends_with("office/word/2012/wordml") => "w15",
        one if one.ends_with("office/word/2016/wordml/cid") => "w16cid",
        _ => return None,
    })
}

#[derive(Default)]
struct Prefixes(HashMap<String, &'static str>);

impl Prefixes {
    fn name(&self, name: &str, element: bool) -> String {
        let (prefix, local) = name.split_once(':').unwrap_or(("", name));
        // 没有前缀的属性不属于任何命名空间。
        match self.0.get(prefix) {
            Some(usual) if element || !prefix.is_empty() => format!("{usual}:{local}"),
            _ => name.to_string(),
        }
    }

    fn element(&mut self, tag: &BytesStart<'_>, start: usize) -> Result<Element, ImportRefused> {
        let mut raw = Vec::new();
        for attr in tag.attributes() {
            let attr = attr.map_err(|_| ImportRefused::Damaged)?;
            let value = attr
                .normalized_value(XmlVersion::Implicit1_0)
                .map_err(|_| ImportRefused::Damaged)?;
            let key = attr.key.as_ref();
            if let Some(prefix) = key.strip_prefix("xmlns") {
                if let Some(usual) = usual_prefix(&value) {
                    self.0
                        .insert(prefix.trim_start_matches(':').to_string(), usual);
                }
                continue;
            }
            raw.push((key.to_string(), value.into_owned()));
        }
        let name = self.name(tag.name().as_ref(), true);
        let attrs: Vec<(String, String)> = raw
            .into_iter()
            .map(|(key, value)| (self.name(&key, false), value))
            .collect();
        let long = |value: &str| value.chars().nth(super::read::MAX_NAME).is_some();
        if attrs
            .iter()
            .any(|(key, value)| copied(&name, key) && long(value))
        {
            return Err(ImportRefused::TooMuch);
        }
        Ok(Element {
            name,
            attrs,
            children: Vec::new(),
            bytes: start..start,
        })
    }
}

pub(super) fn parse(bytes: &[u8]) -> Result<Element, ImportRefused> {
    let text = std::str::from_utf8(bytes).map_err(|_| ImportRefused::Damaged)?;
    let skipped = text.len() - text.trim_start_matches('\u{feff}').len();
    let mut reader = Reader::from_str(&text[skipped..]);
    let at = |reader: &Reader<&[u8]>| skipped + reader.buffer_position() as usize;
    let mut prefixes = Prefixes::default();
    let mut open: Vec<Element> = Vec::new();
    let mut root = None;
    let mut nodes = 0;
    loop {
        let start = at(&reader);
        let event = reader.read_event().map_err(|_| ImportRefused::Damaged)?;
        nodes += 1;
        if nodes > MAX_NODES {
            return Err(ImportRefused::TooMuch);
        }
        let closed = match event {
            Event::Start(tag) => {
                if open.len() >= MAX_DEPTH {
                    return Err(ImportRefused::Damaged);
                }
                open.push(prefixes.element(&tag, start)?);
                None
            }
            Event::Empty(tag) => Some(prefixes.element(&tag, start)?),
            Event::End(_) => Some(open.pop().ok_or(ImportRefused::Damaged)?),
            Event::Text(part) => {
                push_text(&mut open, &part.xml10_content());
                None
            }
            Event::CData(part) => {
                push_text(&mut open, &part.xml10_content());
                None
            }
            Event::GeneralRef(part) => {
                let one = match part.resolve_char_ref() {
                    Ok(Some(one)) => one.to_string(),
                    Ok(None) => resolve_predefined_entity(&part)
                        .ok_or(ImportRefused::Damaged)?
                        .to_string(),
                    Err(_) => return Err(ImportRefused::Damaged),
                };
                push_text(&mut open, &one);
                None
            }
            Event::DocType(declared) => {
                let declared = declared.xml10_content();
                let outside = declared.contains("SYSTEM") || declared.contains("PUBLIC");
                return Err(match outside {
                    true => ImportRefused::OutsideContent,
                    false => ImportRefused::Damaged,
                });
            }
            Event::Eof => break,
            _ => None,
        };
        if let Some(mut element) = closed {
            element.bytes.end = at(&reader);
            match open.last_mut() {
                Some(parent) => parent.children.push(Node::Element(element)),
                None => root = Some(element),
            }
        }
    }
    match (root, open.is_empty()) {
        (Some(root), true) => Ok(root),
        _ => Err(ImportRefused::Damaged),
    }
}

/// 紧挨着的几截文字并成一个。
fn push_text(open: &mut [Element], text: &str) {
    let Some(element) = open.last_mut() else {
        return;
    };
    match element.children.last_mut() {
        Some(Node::Text(before)) => before.push_str(text),
        _ => element.children.push(Node::Text(text.to_string())),
    }
}
