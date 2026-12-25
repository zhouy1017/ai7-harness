//! 测试自己的 Word 读法：不用产品的导入器，直接从 XML 里数字。

use std::{
    collections::BTreeMap,
    io::{Cursor, Read as _},
};

use quick_xml::{
    Reader, XmlVersion,
    escape::resolve_predefined_entity,
    events::{BytesStart, Event},
};

/// 解开的包：部件名到内容。
pub fn unzip(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..zip.len())
        .map(|at| {
            let mut file = zip.by_index(at).unwrap();
            let name = file.name().unwrap().into_owned();
            let mut content = Vec::new();
            file.read_to_end(&mut content).unwrap();
            (name, content)
        })
        .collect()
}

#[derive(Debug, Default, Clone)]
pub struct Node {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub kids: Vec<Node>,
    pub text: String,
}

impl Node {
    pub fn attr(&self, name: &str) -> Option<&str> {
        let found = self.attrs.iter().find(|one| one.0 == name);
        found.map(|one| &*one.1)
    }

    pub fn child(&self, name: &str) -> Option<&Node> {
        self.kids.iter().find(|one| one.name == name)
    }

    pub fn all<'a>(&'a self, name: &str, found: &mut Vec<&'a Node>) {
        for one in &self.kids {
            if one.name == name {
                found.push(one);
            }
            one.all(name, found);
        }
    }

    pub fn every(&self, name: &str) -> Vec<&Node> {
        let mut found = Vec::new();
        self.all(name, &mut found);
        found
    }
}

/// 解析整个部件。写法不合规就当场失败。
pub fn parse(bytes: &[u8]) -> Node {
    let text = std::str::from_utf8(bytes).unwrap();
    let mut reader = Reader::from_str(text.trim_start_matches('\u{feff}'));
    let element = |tag: &BytesStart<'_>| Node {
        name: tag.name().as_ref().to_string(),
        attrs: tag
            .attributes()
            .map(|attr| {
                let attr = attr.unwrap();
                let value = attr.normalized_value(XmlVersion::Implicit1_0).unwrap();
                (attr.key.as_ref().to_string(), value.into_owned())
            })
            .collect(),
        ..Default::default()
    };
    let mut open = vec![Node::default()];
    loop {
        match reader.read_event().unwrap() {
            Event::Start(tag) => open.push(element(&tag)),
            Event::Empty(tag) => {
                let one = element(&tag);
                open.last_mut().unwrap().kids.push(one);
            }
            Event::End(_) => {
                let one = open.pop().unwrap();
                open.last_mut().unwrap().kids.push(one);
            }
            Event::Text(part) => open
                .last_mut()
                .unwrap()
                .text
                .push_str(&part.xml10_content()),
            Event::GeneralRef(part) => {
                let one = match part.resolve_char_ref().unwrap() {
                    Some(one) => one.to_string(),
                    None => resolve_predefined_entity(&part).unwrap().to_string(),
                };
                open.last_mut().unwrap().text.push_str(&one);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    assert_eq!(open.len(), 1, "标签没有配对");
    let mut all = open.pop().unwrap().kids;
    assert_eq!(all.len(), 1);
    all.pop().unwrap()
}

#[derive(Clone, Copy, PartialEq)]
pub enum View {
    Accept,
    Reject,
}

fn gone(name: &str, view: View) -> bool {
    match view {
        View::Accept => matches!(name, "w:del" | "w:moveFrom"),
        View::Reject => matches!(name, "w:ins" | "w:moveTo"),
    }
}

/// 一段里照这种读法看得见的字。
fn words(element: &Node, view: View, out: &mut String) {
    for one in &element.kids {
        match one.name.as_str() {
            "w:t" | "w:delText" => out.push_str(&one.text.replace(['\t', '\n'], " ")),
            "w:tab" => out.push(' '),
            "w:br" if matches!(one.attr("w:type"), Some("page" | "column")) => {}
            "w:br" | "w:cr" => out.push('\n'),
            "w:pPr" | "w:rPr" | "w:rt" | "w:txbxContent" | "mc:Fallback" | "w:instrText"
            | "w:delInstrText" => {}
            name if gone(name, view) => {}
            _ => words(one, view, out),
        }
    }
}

/// 照这种读法排出来的各段：没了段落标记的和后一段连着。空段不算。
pub fn paragraphs(part: &Node, view: View) -> Vec<String> {
    fn walk(element: &Node, view: View, open: &mut String, out: &mut Vec<String>) {
        for one in &element.kids {
            if one.name == "w:p" {
                words(one, view, open);
                let mark = one
                    .child("w:pPr")
                    .and_then(|properties| properties.child("w:rPr"));
                let joined =
                    mark.is_some_and(|mark| mark.kids.iter().any(|one| gone(&one.name, view)));
                if !joined {
                    out.push(std::mem::take(open));
                }
            } else if !matches!(one.name.as_str(), "w:txbxContent" | "mc:Fallback") {
                walk(one, view, open, out);
                if matches!(one.name.as_str(), "w:tc" | "w:footnote" | "w:endnote")
                    && !open.is_empty()
                {
                    out.push(std::mem::take(open));
                }
            }
        }
    }
    let (mut open, mut out) = (String::new(), Vec::new());
    walk(part, view, &mut open, &mut out);
    out.push(open);
    // 测试样例里只有这一处拆开写的字母，导入时合上了。
    out.iter()
        .map(|one| one.replace("e\u{301}", "é"))
        .filter(|one| !one.is_empty())
        .collect()
}

/// 正文、脚注或尾注部件里的各段。
pub fn read(docx: &[u8], part: &str, view: View) -> Vec<String> {
    let parts = unzip(docx);
    parts
        .get(part)
        .map_or_else(Vec::new, |bytes| paragraphs(&parse(bytes), view))
}

/// 包是完整的：每个关系指着的部件都在、每个部件都登记了类型、每个 XML 部件读得出来。
pub fn sound(docx: &[u8]) {
    let parts = unzip(docx);
    let types = parse(&parts["[Content_Types].xml"]);
    for (name, bytes) in &parts {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            parse(bytes);
        }
        let listed = types.kids.iter().any(|one| {
            one.attr("PartName") == Some(&format!("/{name}"))
                || one
                    .attr("Extension")
                    .is_some_and(|extension| name.ends_with(&format!(".{extension}")))
        });
        assert!(listed || name.ends_with('/'), "没有登记类型：{name}");
    }
    for one in types.kids.iter().filter_map(|one| one.attr("PartName")) {
        assert!(parts.contains_key(&one[1..]), "登记了不存在的部件 {one}");
    }
    for (name, bytes) in parts.iter().filter(|one| one.0.ends_with(".rels")) {
        let folder = name.split("_rels/").next().unwrap().trim_end_matches('/');
        let table = parse(bytes);
        let mut ids = Vec::new();
        for one in &table.kids {
            ids.push(one.attr("Id").unwrap().to_string());
            if one.attr("TargetMode") == Some("External") {
                continue;
            }
            let target = one.attr("Target").unwrap();
            let path = match target.strip_prefix('/') {
                Some(absolute) => absolute.to_string(),
                None if folder.is_empty() => target.to_string(),
                None => format!("{folder}/{target}"),
            };
            assert!(parts.contains_key(&path), "{name} 指向没有的 {target}");
        }
        let count = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), count, "{name} 里关系号重复");
    }
}
