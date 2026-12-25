//! 部件读成一棵记着字节位置的树，改写就是对原来的字节打补丁：没打补丁的地方一个字节不变。
//!
//! 名字按命名空间换成惯用的前缀（和导入的读法一致）；写回新元素时用原件自己声明的前缀。

use std::{collections::HashMap, ops::Range};

use quick_xml::{
    Reader, XmlVersion,
    escape::resolve_predefined_entity,
    events::{BytesStart, Event},
};

use super::Failed;

const MAX_DEPTH: usize = 256;

pub(super) const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
pub(super) const W14: &str = "http://schemas.microsoft.com/office/word/2010/wordml";

#[derive(Debug)]
pub(super) struct El {
    /// 换成惯用前缀的名字。
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub kids: Vec<El>,
    /// 直接装着的文字。
    pub text: String,
    pub start: usize,
    /// 开始标签到哪里为止。空元素的 `<a/>`，和 `end` 相同。
    pub open_end: usize,
    /// 结束标签从哪里起。空元素的和 `end` 相同。
    pub close_start: usize,
    pub end: usize,
}

impl El {
    pub(super) fn attr(&self, name: &str) -> Option<&str> {
        let found = self.attrs.iter().find(|(one, _)| one == name);
        found.map(|(_, value)| &**value)
    }

    pub(super) fn child(&self, name: &str) -> Option<&El> {
        self.kids.iter().find(|one| one.name == name)
    }

    pub(super) fn range(&self) -> Range<usize> {
        self.start..self.end
    }

    pub(super) fn empty(&self) -> bool {
        self.open_end == self.end
    }

    /// 往下（含自己）每一个。
    pub(super) fn walk<'a>(&'a self, visit: &mut impl FnMut(&'a El)) {
        visit(self);
        for one in &self.kids {
            one.walk(visit);
        }
    }

    pub(super) fn has(&self, name: &str) -> bool {
        self.name == name || self.kids.iter().any(|one| one.has(name))
    }
}

/// 一个部件：原来的字节和读出来的树。
pub(super) struct Part {
    pub source: String,
    pub root: El,
    /// 根上声明的命名空间：网址到原件里用的前缀。
    pub prefixes: HashMap<String, String>,
}

impl Part {
    pub(super) fn parse(bytes: Vec<u8>) -> Result<Self, Failed> {
        let source = String::from_utf8(bytes).map_err(|_| Failed::broken("部件不是 UTF-8"))?;
        let (root, prefixes) = parse(&source)?;
        Ok(Self {
            source,
            root,
            prefixes,
        })
    }

    pub(super) fn slice(&self, range: Range<usize>) -> &str {
        &self.source[range]
    }

    /// 开始标签的原文。
    pub(super) fn open_tag(&self, element: &El) -> &str {
        self.slice(element.start..element.open_end)
    }

    /// 原件里元素自己写的标签名。
    pub(super) fn raw_name(&self, element: &El) -> &str {
        let tag = &self.source[element.start + 1..element.open_end];
        let end = tag.find(|one: char| one.is_whitespace() || one == '/' || one == '>');
        &tag[..end.unwrap_or(tag.len())]
    }

    /// 某个命名空间在这个部件里的前缀，带冒号。没声明的没有。
    pub(super) fn prefix(&self, namespace: &str) -> Option<String> {
        let found = self.prefixes.iter().find(|(one, _)| same(one, namespace));
        found.map(|(_, prefix)| format!("{prefix}:"))
    }
}

/// 过渡版和严格版网址不同，结尾一样。
fn same(one: &str, two: &str) -> bool {
    usual_prefix(one).is_some_and(|prefix| Some(prefix) == usual_prefix(two))
}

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

type Parsed = (El, HashMap<String, String>);

fn parse(text: &str) -> Result<Parsed, Failed> {
    let damaged = || Failed::broken("原件的部件读不出来");
    let skipped = text.len() - text.trim_start_matches('\u{feff}').len();
    let mut reader = Reader::from_str(&text[skipped..]);
    let at = |reader: &Reader<&[u8]>| skipped + reader.buffer_position() as usize;
    let mut usual: HashMap<String, &'static str> = HashMap::new();
    let mut declared = HashMap::new();
    let mut open: Vec<El> = Vec::new();
    let mut root = None;
    loop {
        let start = at(&reader);
        let event = reader.read_event().map_err(|_| damaged())?;
        let mut element = |tag: &BytesStart<'_>,
                           usual: &mut HashMap<String, &'static str>|
         -> Result<El, Failed> {
            let mut raw = Vec::new();
            for attr in tag.attributes() {
                let attr = attr.map_err(|_| damaged())?;
                let value = attr
                    .normalized_value(XmlVersion::Implicit1_0)
                    .map_err(|_| damaged())?;
                let key = attr.key.as_ref();
                if let Some(prefix) = key.strip_prefix("xmlns") {
                    let prefix = prefix.trim_start_matches(':');
                    declared
                        .entry(value.to_string())
                        .or_insert_with(|| prefix.to_string());
                    if let Some(found) = usual_prefix(&value) {
                        usual.insert(prefix.to_string(), found);
                    }
                    continue;
                }
                raw.push((key.to_string(), value.into_owned()));
            }
            let name = |name: &str, element: bool| {
                let (prefix, local) = name.split_once(':').unwrap_or(("", name));
                match usual.get(prefix) {
                    Some(usual) if element || !prefix.is_empty() => format!("{usual}:{local}"),
                    _ => name.to_string(),
                }
            };
            Ok(El {
                name: name(tag.name().as_ref(), true),
                attrs: raw
                    .into_iter()
                    .map(|(key, value)| (name(&key, false), value))
                    .collect(),
                kids: Vec::new(),
                text: String::new(),
                start,
                open_end: 0,
                close_start: 0,
                end: 0,
            })
        };
        let closed = match event {
            Event::Start(tag) => {
                if open.len() >= MAX_DEPTH {
                    return Err(damaged());
                }
                let mut one = element(&tag, &mut usual)?;
                one.open_end = at(&reader);
                open.push(one);
                None
            }
            Event::Empty(tag) => {
                let mut one = element(&tag, &mut usual)?;
                one.end = at(&reader);
                one.open_end = one.end;
                one.close_start = one.end;
                Some(one)
            }
            Event::End(_) => {
                let mut one = open.pop().ok_or_else(damaged)?;
                one.close_start = start;
                one.end = at(&reader);
                Some(one)
            }
            Event::Text(part) => {
                push(&mut open, &part.xml10_content());
                None
            }
            Event::CData(part) => {
                push(&mut open, &part.xml10_content());
                None
            }
            Event::GeneralRef(part) => {
                let one = match part.resolve_char_ref() {
                    Ok(Some(one)) => one.to_string(),
                    Ok(None) => resolve_predefined_entity(&part)
                        .ok_or_else(damaged)?
                        .to_string(),
                    Err(_) => return Err(damaged()),
                };
                push(&mut open, &one);
                None
            }
            Event::DocType(_) => return Err(damaged()),
            Event::Eof => break,
            _ => None,
        };
        if let Some(one) = closed {
            match open.last_mut() {
                Some(parent) => parent.kids.push(one),
                None => root = Some(one),
            }
        }
    }
    match (root, open.is_empty()) {
        (Some(root), true) => Ok((root, declared)),
        _ => Err(damaged()),
    }
}

fn push(open: &mut [El], text: &str) {
    if let Some(element) = open.last_mut() {
        element.text.push_str(text);
    }
}

/// XML 里写不了的字。遇到就不导出：换掉它就是交出去一份错的稿子。
pub(super) fn writable(one: char) -> bool {
    matches!(one, '\t' | '\n') || !(one < ' ' || matches!(one, '\u{fffe}' | '\u{ffff}'))
}

pub(super) fn escape(text: &str, out: &mut String) -> Result<(), Failed> {
    for one in text.chars() {
        match one {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\r' => return Err(Failed::unwritable(one)),
            one if writable(one) => out.push(one),
            one => return Err(Failed::unwritable(one)),
        }
    }
    Ok(())
}

pub(super) fn attribute(text: &str) -> Result<String, Failed> {
    let mut out = String::new();
    escape(text, &mut out)?;
    // 属性值里的换行和制表符，读回来会变成空格。
    Ok(out.replace('\n', "&#10;").replace('\t', "&#9;"))
}

/// 对一段原文的改动。同一个位置的几处插入，按加进来的先后排。
#[derive(Default)]
pub(super) struct Patches(Vec<(Range<usize>, String)>);

impl Patches {
    pub(super) fn replace(&mut self, range: Range<usize>, with: impl Into<String>) {
        self.0.push((range, with.into()));
    }

    pub(super) fn insert(&mut self, at: usize, what: impl Into<String>) {
        self.0.push((at..at, what.into()));
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// `source` 里 `within` 这一截改完的样子。改动两两不重叠，不然就是程序错了，不交文件。
    pub(super) fn apply(mut self, source: &str, within: Range<usize>) -> Result<String, Failed> {
        // 稳定排序：同一处的插入保持先后，插入排在从这里起的替换前面。
        self.0.sort_by_key(|(range, _)| (range.start, range.end));
        let mut out = String::with_capacity(within.len());
        let mut at = within.start;
        for (range, with) in self.0 {
            if range.start < at || range.end > within.end {
                return Err(Failed::broken("两处改动叠在一起"));
            }
            out.push_str(&source[at..range.start]);
            out.push_str(&with);
            at = range.end;
        }
        out.push_str(&source[at..within.end]);
        Ok(out)
    }
}
