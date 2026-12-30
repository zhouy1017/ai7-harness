//! 测试自己的 Word 读法：不用产品的导入器，直接从 XML 里数字。

use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet, VecDeque},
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
    /// 全部拒绝，只是新敲的回车算断开的。只有 [`dressed`] 认。
    Apart,
    /// 全部接受，只是删掉的回车还算断开的：每个字在它自己那一段里是什么样。只有 [`dressed`] 认。
    Stay,
    /// 删掉的字全退回来，删掉的回车照删：两个人分别删的，编辑可以这样处置。只有 [`dressed`] 认。
    Back,
}

fn gone(name: &str, view: View) -> bool {
    match view {
        View::Accept | View::Stay => matches!(name, "w:del" | "w:moveFrom"),
        View::Reject | View::Apart => matches!(name, "w:ins" | "w:moveTo"),
        View::Back => false,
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

/// 用到的前缀都声明过，`mc:Ignorable` 里列着的也是；换成命名空间以后，一个元素上没有两个一样的属性。
/// 不这样的不是合规矩的 XML（Namespaces in XML 1.0 第 5、6 节）。
fn declared(one: &Node, name: &str, known: &mut Vec<(String, String)>) {
    let outside = known.len();
    for (key, value) in &one.attrs {
        if let Some(prefix) = key.strip_prefix("xmlns") {
            known.push((prefix.trim_start_matches(':').into(), value.clone()));
        }
    }
    let find = |prefix: &str| {
        let found = known.iter().rev().find(|one| one.0 == prefix);
        match found {
            Some(found) => found.1.clone(),
            None if ["", "xml"].contains(&prefix) => String::new(),
            None => panic!(
                "{name} 里用了没声明的前缀 {prefix}：{} {:?}",
                one.name, one.attrs
            ),
        }
    };
    find(one.name.split_once(':').map_or("", |one| one.0));
    let mut names = Vec::new();
    for (key, value) in &one.attrs {
        let Some((prefix, local)) = key.split_once(':').filter(|one| one.0 != "xmlns") else {
            continue;
        };
        names.push((find(prefix), local));
        if local == "Ignorable" {
            value.split_whitespace().for_each(|prefix| _ = find(prefix));
        }
    }
    let count = names.len();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), count, "{name} 里有重复的属性：{:?}", one.attrs);
    for kid in &one.kids {
        declared(kid, name, known);
    }
    known.truncate(outside);
}

/// 包是完整的：每个关系指着的部件都在、每个部件都登记了类型、每个 XML 部件按带命名空间的规矩读得出来。
pub fn sound(docx: &[u8]) {
    let parts = unzip(docx);
    let types = parse(&parts["[Content_Types].xml"]);
    for (name, bytes) in &parts {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            declared(&parse(bytes), name, &mut Vec::new());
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

/// 一个图形是哪一张图、多宽：同一张图用在两处，大小可以不同。
pub fn pictured(one: &Node) -> String {
    let mut found = None;
    for inner in one.every("a:blip") {
        found = inner.attr("r:embed").or(found);
    }
    let found = found.unwrap_or("图形");
    match one.every("wp:extent").first() {
        Some(wide) => format!("[{found}×{}]", wide.attr("cx").unwrap()),
        None => format!("[{found}]"),
    }
}

/// 一段连着里面的东西：第几个字以前有什么。注号写成 `[2]`，图写成 `[rI3]`，写着多宽的写成
/// `[rI3×100]`，公式写成 `{x}`，批注的起、止、引用写成 `‹0`、`0›`、`^0`。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Line {
    pub text: Vec<char>,
    pub things: Vec<(usize, String)>,
}

impl Line {
    fn is_empty(&self) -> bool {
        self.text.is_empty() && self.things.is_empty()
    }

    /// 排成一行字，断言里好认。
    pub fn show(&self) -> String {
        let mut out = String::new();
        let mut things = self.things.iter().peekable();
        for at in 0..=self.text.len() {
            while let Some((_, thing)) = things.next_if(|one| one.0 == at) {
                out.push_str(thing);
            }
            out.extend(self.text.get(at));
        }
        out
    }

    fn put(&mut self, thing: String) {
        self.things.push((self.text.len(), thing));
    }

    /// `gone`：套在不要了的修订里，只有批注的记号还算。
    fn fill(&mut self, element: &Node, view: View, hidden: bool) {
        for one in &element.kids {
            let id = || one.attr("w:id").unwrap_or_default();
            let hidden = hidden || gone(&one.name, view);
            match one.name.as_str() {
                "w:commentRangeStart" => self.put(format!("‹{}", id())),
                "w:commentRangeEnd" => self.put(format!("{}›", id())),
                "w:commentReference" => self.put(format!("^{}", id())),
                // 注音不是正文的字，文本框里是另外的段落。
                "w:pPr" | "w:rPr" | "mc:Fallback" | "w:instrText" | "w:delInstrText" | "w:rt"
                | "w:txbxContent" => {}
                _ if hidden => self.fill(one, view, true),
                "w:footnoteReference" | "w:endnoteReference" => self.put(format!("[{}]", id())),
                "w:drawing" | "w:pict" | "w:object" => self.put(pictured(one)),
                "m:oMath" => {
                    let letters = one.every("m:t");
                    let letters: String = letters.iter().map(|one| &*one.text).collect();
                    self.put(format!("{{{letters}}}"));
                }
                "w:t" | "w:delText" => self.text.extend(one.text.chars()),
                "w:tab" => self.text.push(' '),
                "w:br" if matches!(one.attr("w:type"), Some("page" | "column")) => {}
                "w:br" | "w:cr" => self.text.push('\n'),
                _ => self.fill(one, view, false),
            }
        }
    }
}

/// 部件里的各段，连着注号、图和批注的位置。没有字也没有东西的段不算。
pub fn lines(part: &Node, view: View) -> Vec<Line> {
    fn walk(element: &Node, view: View, open: &mut Line, out: &mut Vec<Line>) {
        for one in &element.kids {
            if one.name != "w:p" {
                walk(one, view, open, out);
                if matches!(one.name.as_str(), "w:tc" | "w:footnote" | "w:endnote") {
                    out.push(std::mem::take(open));
                }
                continue;
            }
            open.fill(one, view, false);
            let mark = one.child("w:pPr").and_then(|one| one.child("w:rPr"));
            if !mark.is_some_and(|mark| mark.kids.iter().any(|one| gone(&one.name, view))) {
                out.push(std::mem::take(open));
            }
        }
    }
    let (mut open, mut out) = (Line::default(), Vec::new());
    walk(part, view, &mut open, &mut out);
    out.push(open);
    out.retain(|one| !one.is_empty());
    out
}

/// 正文里各段排成的字。
pub fn laid(docx: &[u8], view: View) -> Vec<String> {
    let body = parse(&unzip(docx)["word/document.xml"]);
    lines(&body, view).iter().map(Line::show).collect()
}

/// 正文和注文写得合规矩：每个部件里修订号不重复，修订的套法对，删掉的字用删掉的写法，格子以段落收尾，
/// run 里不直接套 run，批注的起、止、引用成一套，先后没有颠倒。
pub fn lawful(docx: &[u8]) {
    fn walk(one: &Node, within: &mut Vec<String>, ids: &mut Vec<String>, seen: &mut Vec<String>) {
        let inside = |name: &str| within.iter().any(|one| one == name);
        let id = || one.attr("w:id").unwrap_or_default().to_string();
        match one.name.as_str() {
            "w:ins" | "w:del" => {
                assert!(!inside(&one.name), "{} 里又套了一层", one.name);
                assert!(one.name == "w:del" || !inside("w:del"), "删掉的里面有插入");
                ids.push(id());
            }
            "w:pPrChange" | "w:rPrChange" | "w:sectPrChange" => ids.push(id()),
            "w:t" => assert!(!inside("w:del"), "删掉的字写成了留着的：{}", one.text),
            "w:delText" => assert!(inside("w:del"), "留着的字写成了删掉的：{}", one.text),
            // 只有注音的上下两行在 run 里另有 run（ISO/IEC 29500-1 §17.3.3.25），公式的 run 里没有。
            "w:r" | "m:r" => {
                let run = |one: &String| matches!(&**one, "w:r" | "m:r" | "w:rt" | "w:rubyBase");
                let outer = within.iter().rev().find(|one| run(one));
                assert!(
                    !outer.is_some_and(|one| one.ends_with(":r")),
                    "{} 套在 {} 里",
                    one.name,
                    outer.unwrap()
                );
            }
            "w:tc" => assert_eq!(one.kids.last().map(|one| &*one.name), Some("w:p")),
            "w:commentRangeStart" => seen.push(format!("起{}", id())),
            "w:commentRangeEnd" => seen.push(format!("止{}", id())),
            "w:commentReference" => seen.push(format!("引{}", id())),
            _ => {}
        }
        // 文本框里是另外一套段落（ISO/IEC 29500-1 §17.17.1）。删的是整个对象，它里面的字没有单独删过，
        // Word 自己也照原样写；§17.3.3.7 的 `w:delText` 说的是删除区里那些 run 的字。
        if one.name == "w:txbxContent" {
            for kid in &one.kids {
                walk(kid, &mut Vec::new(), ids, seen);
            }
            return;
        }
        // 兼容写法的两份是同一样东西：批注只算一处，另一份里要么没有，要么一模一样。
        if one.name == "mc:AlternateContent" {
            let from = seen.len();
            for kid in &one.kids {
                let mut own = Vec::new();
                walk(kid, within, ids, &mut own);
                match kid.name == "mc:Fallback" && seen.len() > from {
                    true => assert!(own.is_empty() || own == seen[from..], "{own:?}"),
                    false => seen.extend(own),
                }
            }
            return;
        }
        within.push(one.name.clone());
        for kid in &one.kids {
            walk(kid, within, ids, seen);
        }
        within.pop();
    }
    let parts = unzip(docx);
    // 批注也可以在脚注、尾注里。
    let mut seen = Vec::new();
    for name in ["document", "footnotes", "endnotes"] {
        let Some(bytes) = parts.get(&format!("word/{name}.xml")) else {
            continue;
        };
        let mut ids = Vec::new();
        walk(&parse(bytes), &mut Vec::new(), &mut ids, &mut seen);
        let count = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), count, "{name} 里修订号重复");
    }
    let part = parts.get("word/comments.xml").map(|one| parse(one));
    let listed = part.iter().flat_map(|part| &part.kids);
    let listed: Vec<&str> = listed.map(|one| one.attr("w:id").unwrap()).collect();
    for id in &listed {
        let own: Vec<&str> = seen
            .iter()
            .filter(|one| one.strip_prefix(['起', '止', '引']) == Some(*id))
            .map(|one| &one[..3])
            .collect();
        assert!(
            own == ["起", "止", "引"] || own == ["引"],
            "批注 {id}：{own:?}"
        );
    }
    let marks = seen.iter().filter(|one| one.starts_with('引')).count();
    assert_eq!(marks, listed.len(), "正文里有没登记的批注");
}

/// 每一种编号各有几个。兼容写法里的另一份不算：Word 自己就写成一样的。
fn numbered(docx: &[u8]) -> BTreeMap<(&'static str, String), usize> {
    fn walk(one: &Node, found: &mut impl FnMut(&'static str, Option<&str>)) {
        let local = one.name.rsplit(':').next().unwrap();
        match local {
            "docPr" => found("图的编号", one.attr("id")),
            "cNvPr" => found("图里面的编号", one.attr("id")),
            "OLEObject" => found("嵌入对象的编号", one.attr("ObjectID")),
            _ => {}
        }
        match one.name.as_str() {
            "w:footnote" => found("脚注", one.attr("w:id")),
            "w:endnote" => found("尾注", one.attr("w:id")),
            "w:footnoteReference" => found("脚注的引用", one.attr("w:id")),
            "w:endnoteReference" => found("尾注的引用", one.attr("w:id")),
            "w:bookmarkStart" => {
                found("书签", one.attr("w:id"));
                found("书签的名字", one.attr("w:name"));
            }
            "w:bookmarkEnd" => found("书签的收尾", one.attr("w:id")),
            "w:permStart" => found("许可", one.attr("w:id")),
            "w:permEnd" => found("许可的收尾", one.attr("w:id")),
            "w:sdtPr" => found(
                "内容控件",
                one.child("w:id").and_then(|one| one.attr("w:val")),
            ),
            "w:p" => found("段号", one.attr("w14:paraId")),
            "v:shapetype" => {}
            name if name.starts_with("v:") => found("图形的名字", one.attr("id")),
            _ => {}
        }
        for kid in one.kids.iter().filter(|kid| kid.name != "mc:Fallback") {
            walk(kid, found);
        }
    }
    let mut all = BTreeMap::new();
    for (name, bytes) in unzip(docx) {
        if name.starts_with("word/") && name.ends_with(".xml") {
            walk(&parse(&bytes), &mut |kind, id| {
                if let Some(id) = id {
                    *all.entry((kind, id.to_string())).or_default() += 1;
                }
            });
        }
    }
    all
}

/// 编号各用各的：图、书签、内容控件这些全份里不重复，每条注只有一个注号指着它，注号指着的注都在。
/// 原件自己就重了、就缺了的，不比原件更坏。真 Word 打不开重号的文件。
pub fn apart(docx: &[u8], original: &[u8]) {
    let (found, before) = (numbered(docx), numbered(original));
    for (key, count) in &found {
        let allowed = before.get(key).copied().unwrap_or(1).max(1);
        assert!(*count <= allowed, "{}重复：{} 有 {count} 个", key.0, key.1);
    }
    for (kind, id) in found.keys() {
        let note = match *kind {
            "脚注的引用" => "脚注",
            "尾注的引用" => "尾注",
            _ => continue,
        };
        let note = (note, id.clone());
        let known = before.contains_key(&(*kind, id.clone())) && !before.contains_key(&note);
        assert!(known || found.contains_key(&note), "{note:?} 没有注文");
    }
}

/// 一个字在 Word 里是什么样子。
#[derive(Debug, Clone, Copy)]
pub struct Dressed {
    pub letter: char,
    /// 设成隐藏的写 `藏`，小得看不见的写 `小`，和底色一样的写 `色`，看得见的写 `见`。
    pub sight: char,
    pub bold: bool,
    pub italic: bool,
    /// 段落给的粗体、斜体，和字自己带着的：直接写的，文字样式和段落不一样的。
    pub ground: [bool; 2],
    pub carried: [Option<bool>; 2],
    /// 表格只在几行几列里藏字，字上又没有写明的：藏不藏说不准。记着段落样式算藏还是不藏，整张表又藏不藏，
    /// 是文件里的哪一格：真 Word 里换一格就可能露。
    pub loose: Option<([bool; 2], *const Node)>,
}

/// 看着一样就是一样，不管是谁带来的。
impl PartialEq for Dressed {
    fn eq(&self, two: &Self) -> bool {
        let look = |one: &Self| (one.letter, one.sight, one.bold, one.italic);
        look(self) == look(two)
    }
}

/// 段落样式、段落、字各写了什么格式，后面的盖过前面的。
#[derive(Default, Clone)]
struct Look {
    /// 隐藏、粗体、斜体：样式里写了的，和别的合起来有另一套算法，见 [`Sheet::word`]。
    on: [bool; 3],
    size: Option<u32>,
    color: Option<String>,
    fill: Option<String>,
    /// 底色是黑色的突出显示。
    blot: bool,
    /// 段落样式绕成了一圈，圈里有写着隐藏的。
    ring: bool,
}

const SWITCHES: [&str; 3] = ["w:vanish", "w:b", "w:i"];

impl Look {
    fn over(mut self, properties: Option<&Node>) -> Self {
        let Some(properties) = properties else {
            return self;
        };
        let value = |name: &str, key: &str| {
            let one = properties.child(name)?.attr(key)?;
            (one != "auto").then(|| one.to_ascii_uppercase())
        };
        for (on, name) in self.on.iter_mut().zip(SWITCHES) {
            *on = properties.child(name).map_or(*on, switched);
        }
        let size = value("w:sz", "w:val").map(|one| one.parse().unwrap());
        self.size = size.or(self.size);
        // 写明了用自动颜色的，盖得掉样式里的。
        let color = properties
            .child("w:color")
            .and_then(|one| one.attr("w:val"));
        self.color = color.map(str::to_ascii_uppercase).or(self.color);
        if let Some(fill) = value("w:shd", "w:fill") {
            (self.fill, self.blot) = (Some(fill), false);
        }
        // 稿子里的突出显示只用这几种。
        match value("w:highlight", "w:val").as_deref() {
            None | Some("NONE") => {}
            Some("BLACK") => (self.fill, self.blot) = (Some("000000".into()), true),
            Some("YELLOW") => (self.fill, self.blot) = (Some("FFFF00".into()), false),
            Some(other) => panic!("没有写怎么认的突出显示：{other}"),
        }
        self
    }

    fn sight(&self, letter: char) -> char {
        let ground = self.fill.as_deref().unwrap_or("FFFFFF");
        match () {
            _ if self.on[0] => '藏',
            _ if self.size.is_some_and(|size| size < 4) => '小',
            // 空白和底色一样不一样都看不出来。
            _ if letter.is_whitespace() => '见',
            // 自动颜色在什么底色上都看得见，只有黑色的突出显示上看不见：真 Word 里量的。
            _ if self.blot && self.color.as_deref().is_none_or(|one| one == "AUTO") => '色',
            _ if self.color.as_deref() == Some(ground) => '色',
            _ => '见',
        }
    }
}

fn switched(one: &Node) -> bool {
    lit(one.attr("w:val"))
}

/// 开关写着的是不是开。没写值的算开。
fn lit(value: Option<&str>) -> bool {
    !matches!(value, Some("0" | "false" | "off"))
}

/// 样式表。
struct Sheet(Node);

impl Sheet {
    fn defaults(&self) -> Look {
        let all = self.0.child("w:docDefaults");
        let all = all.and_then(|one| one.child("w:rPrDefault"));
        Look::default().over(all.and_then(|one| one.child("w:rPr")))
    }

    /// 从最底下的样式到它自己。没写用哪个的，用这一类里默认的那个。
    fn chain(&self, kind: &str, id: Option<&str>) -> Vec<&Node> {
        let mine = |one: &&Node| one.name == "w:style" && one.attr("w:type") == Some(kind);
        let find = |id: &str| {
            let mut all = self.0.kids.iter().filter(mine);
            all.find(|one| one.attr("w:styleId") == Some(id))
        };
        let usual = || {
            let mut all = self.0.kids.iter().filter(mine);
            all.rfind(|one| one.attr("w:default").is_some_and(|one| lit(Some(one))))
        };
        let mut next = id.and_then(find).or_else(usual);
        let mut out: Vec<&Node> = Vec::new();
        while let Some(one) = next.filter(|one| !out.iter().any(|two| std::ptr::eq(*one, *two))) {
            out.push(one);
            let based = one.child("w:basedOn").and_then(|one| one.attr("w:val"));
            next = based.and_then(find);
        }
        out.reverse();
        out
    }

    /// 写坏了，绕成一圈，圈里又有写着隐藏的：真 Word 怎么算说不准，当藏着。
    fn ring(&self, chain: &[&Node]) -> bool {
        let id = |one: &Node| one.attr("w:styleId").map(str::to_owned);
        // 近的在后；最底下那个又照着链上的，就是一圈。
        let next = chain.first().and_then(|one| one.child("w:basedOn"));
        let next = next.and_then(|one| one.attr("w:val"));
        let mut from = chain.iter().rev();
        let within = next.is_some() && from.any(|one| id(one).as_deref() == next);
        let hides = |one: &&Node| {
            let look = one.child("w:rPr").and_then(|one| one.child("w:vanish"));
            look.is_some_and(switched)
        };
        within && chain.iter().any(hides)
    }

    /// 段落样式给字的格式，和段落的底色。
    fn paragraph(&self, properties: Option<&Node>, around: &Around) -> Look {
        let id = properties.and_then(|one| one.child("w:pStyle"));
        let chain = self.chain("paragraph", id.and_then(|one| one.attr("w:val")));
        let shade = |of: Option<&Node>| {
            let fill = of?.child("w:shd")?.attr("w:fill")?;
            (fill != "auto").then(|| fill.to_ascii_uppercase())
        };
        let styled = chain.iter().rev();
        let mut styled = styled.filter_map(|one| shade(one.child("w:pPr")));
        let mut look = self.defaults();
        look.fill = shade(properties)
            .or_else(|| styled.next())
            .or(around.fill.clone());
        look.ring = self.ring(&chain);
        let all = chain.into_iter();
        all.fold(look, |look, one| look.over(one.child("w:rPr")))
    }

    /// 表格样式带的隐藏：整张表藏不藏，和说不说得准。照着的一层层算下来，后写的盖过先写的；只写在头一行
    /// 这类条件里的说不准，整张表那个条件里写的不起作用。
    fn table(&self, id: Option<&str>) -> (bool, bool) {
        let chain = self.chain("table", id);
        let usual = self.defaults().on[0];
        let written = |of: &Node| {
            let look = of.child("w:rPr").and_then(|one| one.child("w:vanish"));
            look.map(switched)
        };
        let whole = chain.iter().filter_map(|one| written(one)).next_back();
        let parts = chain
            .iter()
            .flat_map(|one| &one.kids)
            .filter(|one| one.name == "w:tblStylePr" && one.attr("w:type") != Some("wholeTable"));
        let parts: Vec<bool> = parts.filter_map(written).collect();
        let hides = whole == Some(true);
        let unsure = parts.contains(&true)
            || hides && parts.contains(&false)
            || usual && (whole.is_some() || !parts.is_empty())
            || self.ring(&chain);
        (hides, unsure)
    }

    /// 一个字。真 Word 里量的：文字样式和文档默认一样时，照段落样式；不一样时，照段落样式反过来；
    /// 表格样式写了隐藏的再反过来一次；直接写在字上的最后算。
    fn word(&self, ground: &Look, direct: Option<&Node>, around: &Around) -> Look {
        let id = direct.and_then(|one| one.child("w:rStyle"));
        let id = id.and_then(|one| one.attr("w:val"));
        let chain = self.chain("character", id);
        let all = |look| {
            let chain = chain.iter();
            chain.fold(look, |look: Look, one| look.over(one.child("w:rPr")))
        };
        let usual = self.defaults();
        let named = all(usual.clone());
        let mut look = all(ground.clone());
        for nth in 0..SWITCHES.len() {
            look.on[nth] = ground.on[nth] != (named.on[nth] != usual.on[nth]);
        }
        look.on[0] ^= around.hides;
        look.on[0] |= around.unsure || ground.ring || self.ring(&chain);
        look.over(direct)
    }
}

/// 在哪样的格子里。
#[derive(Clone)]
struct Around {
    fill: Option<String>,
    /// 表格样式藏不藏字。说不准的当藏着。
    hides: bool,
    unsure: bool,
    /// 在哪一格里，按元素在内存里的地方认。没有的不在表格里。
    cell: *const Node,
}

impl Default for Around {
    fn default() -> Self {
        Self {
            fill: None,
            hides: false,
            unsure: false,
            cell: std::ptr::null(),
        }
    }
}

/// 一层里照先后的段落和表格。
fn blocks<'a>(element: &'a Node, out: &mut Vec<&'a Node>) {
    for one in &element.kids {
        match one.name.as_str() {
            "w:p" | "w:tbl" => out.push(one),
            _ => blocks(one, out),
        }
    }
}

/// 这张表自己的格子，里面套着的表的不算。
fn own<'a>(table: &'a Node, out: &mut Vec<&'a Node>) {
    for one in &table.kids {
        match one.name.as_str() {
            "w:tc" => out.push(one),
            "w:tbl" => {}
            _ => own(one, out),
        }
    }
}

/// 每个字照这种读法是什么样子，一段一行，没有字的段不算：先是正文，再是脚注、尾注，文本框里的不算。
/// 段落标记没了的，字归后一段，段落样式和底色也照后一段的：Word 接受或拒绝以后就是这样。
pub fn dressed(docx: &[u8], view: View) -> Vec<Vec<Dressed>> {
    /// 哪份文件、哪种读法，读出了什么。
    type Read = (Vec<u8>, View, Vec<Vec<Dressed>>);
    thread_local! {
        // 同一份原件，一局里要读几十遍。
        static LAST: RefCell<VecDeque<Read>> = const { RefCell::new(VecDeque::new()) };
    }
    LAST.with_borrow_mut(|all| {
        let known = all.iter().position(|one| one.1 == view && one.0 == docx);
        let read = known.and_then(|at| all.remove(at));
        let read = read.unwrap_or_else(|| (docx.to_vec(), view, dressed_anew(docx, view)));
        let out = read.2.clone();
        // 刚用过的放最前，留最近的八份。
        all.push_front(read);
        all.truncate(8);
        out
    })
}

fn dressed_anew(docx: &[u8], view: View) -> Vec<Vec<Dressed>> {
    let parts = unzip(docx);
    let sheet = sheet(&parts);
    let mut out = Vec::new();
    for name in ["document", "footnotes", "endnotes"] {
        let part = parts.get(&format!("word/{name}.xml"));
        for one in part.iter().flat_map(|part| parse(part).kids) {
            dress(
                &one,
                view,
                (&sheet, &Around::default()),
                &mut Vec::new(),
                &mut out,
            );
        }
    }
    out.retain(|one| !one.is_empty());
    out
}

/// 正文的每个文本框里的字，样子也写上。
pub fn framed(docx: &[u8], view: View) -> Vec<Vec<Vec<Dressed>>> {
    let parts = unzip(docx);
    let sheet = sheet(&parts);
    let body = parse(&parts["word/document.xml"]);
    let boxes = body.every("w:txbxContent").into_iter();
    let boxes = boxes.map(|one| {
        let mut out = Vec::new();
        dress(
            one,
            view,
            (&sheet, &Around::default()),
            &mut Vec::new(),
            &mut out,
        );
        out
    });
    boxes.collect()
}

/// 每条批注里的字，样子也写上，照文件里的先后。
pub fn whispers(docx: &[u8]) -> Vec<Vec<Dressed>> {
    let parts = unzip(docx);
    let sheet = sheet(&parts);
    let part = parts.get("word/comments.xml").map(|part| parse(part));
    let all = part.iter().flat_map(|part| part.every("w:comment"));
    let all = all.map(|one| {
        let mut out = Vec::new();
        dress(
            one,
            View::Stay,
            (&sheet, &Around::default()),
            &mut Vec::new(),
            &mut out,
        );
        out.concat()
    });
    all.collect()
}

fn sheet(parts: &BTreeMap<String, Vec<u8>>) -> Sheet {
    let styles = parts.get("word/styles.xml");
    Sheet(styles.map(|bytes| parse(bytes)).unwrap_or_default())
}

impl Sheet {
    /// 这个字在这样的段里是什么样子。
    fn letter(
        &self,
        ground: &Look,
        letter: char,
        direct: Option<&Node>,
        around: &Around,
    ) -> Dressed {
        let look = self.word(ground, direct, around);
        let own = |nth: usize| direct.is_some_and(|one| one.child(SWITCHES[nth]).is_some());
        let carried = |nth| (own(nth) || look.on[nth] != ground.on[nth]).then_some(look.on[nth]);
        Dressed {
            letter,
            sight: look.sight(letter),
            bold: look.on[1],
            italic: look.on[2],
            ground: [ground.on[1], ground.on[2]],
            carried: [1, 2].map(carried),
            loose: (around.unsure && !own(0))
                .then_some(([ground.on[0], around.hides], around.cell)),
        }
    }
}

/// 单独退回一处、接受另一处时会变样的一个字：段落标记删掉了的一段里的，和移走的。
pub struct Merged {
    /// 在正文（注文另外接着数）的第几个段落里。
    pub nth: usize,
    /// 它自己也删掉了，而且和段落标记不是同一个人连着一起删的：可以单独退回来。
    pub cut: bool,
    /// 移走的：退回来放在自己那一段里、放在接受段落标记以后并到的各段里，会不会露。
    pub away: Option<[Shows; 2]>,
    /// 退回作者新敲的一个回车会露的：那个回车在第几个段落末尾，还要先处置什么（不用、别的段落标记、退回删掉的
    /// 字、退回移走的字），露不露。
    pub joined: Option<(usize, usize, Shows)>,
    /// 退回新敲的一个回车，本来看得见的到了后面会看不见：那个回车在第几个段落末尾，还要先处置什么。
    pub faded: Option<(usize, usize)>,
    /// 在自己那一段里，和接受以后会并到的各段里：连着几个标记都删掉了的，只接受前面几处也算。
    pub own: Dressed,
    pub later: Vec<Dressed>,
}

/// 露不露。从小到大。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Shows {
    No,
    Maybe,
    Yes,
}

/// 正文里照先后的一段。
struct Row<'a> {
    node: &'a Node,
    ground: Look,
    around: Around,
    /// 后面紧挨着的也是一段，或者在格子里、后面紧跟着套在里面的表：并进它的第一格。
    next: bool,
    letters: Vec<Letter<'a>>,
}

#[derive(Clone, Copy)]
struct Letter<'a> {
    letter: char,
    direct: Option<&'a Node>,
    /// 删它的、移走它的那一处。
    cut: Option<&'a Node>,
    /// 移它来的那一处。
    came: Option<&'a Node>,
}

fn rows<'a>(element: &'a Node, sheet: &Sheet, around: &Around, out: &mut Vec<Row<'a>>) {
    let inside = element.name == "w:tc";
    fn letters<'a>(element: &'a Node, now: Letter<'a>, out: &mut Vec<Letter<'a>>) {
        for one in &element.kids {
            let mut push = |letter| out.push(Letter { letter, ..now });
            match one.name.as_str() {
                "w:pPr" | "w:rPr" | "w:rt" | "w:txbxContent" | "mc:Fallback" | "w:instrText"
                | "w:delInstrText" => {}
                "w:t" | "w:delText" => one.text.chars().for_each(push),
                "w:tab" => push(' '),
                "w:br" | "w:cr" if one.attr("w:type").is_none() => push('\n'),
                "w:del" | "w:moveFrom" => {
                    let now = Letter {
                        cut: Some(one),
                        ..now
                    };
                    letters(one, now, out);
                }
                "w:moveTo" => {
                    let now = Letter {
                        came: Some(one),
                        ..now
                    };
                    letters(one, now, out);
                }
                // 图、注号、文本框不是字，隔在中间的，前后就不是连着的一处。
                "w:footnoteReference"
                | "w:endnoteReference"
                | "w:drawing"
                | "w:pict"
                | "w:object" => push('\u{fffc}'),
                "w:r" => {
                    let direct = one.child("w:rPr");
                    letters(one, Letter { direct, ..now }, out);
                }
                _ => letters(one, now, out),
            }
        }
    }
    let mut all = Vec::new();
    blocks(element, &mut all);
    for (nth, one) in all.iter().copied().enumerate() {
        if one.name == "w:tbl" {
            cells(one, sheet, around, &mut |cell, around| {
                rows(cell, sheet, around, out);
            });
            continue;
        }
        let mut mine = Vec::new();
        let none = Letter {
            letter: ' ',
            direct: None,
            cut: None,
            came: None,
        };
        letters(one, none, &mut mine);
        out.push(Row {
            node: one,
            ground: sheet.paragraph(one.child("w:pPr"), around),
            around: around.clone(),
            next: all
                .get(nth + 1)
                .is_some_and(|one| one.name == "w:p" || inside && one.name == "w:tbl"),
            letters: mine,
        });
    }
}

/// 每一处移动在叫什么的范围里：按元素在内存里的地方记。
fn names<'a>(
    element: &'a Node,
    open: &mut BTreeMap<(bool, &'a str), &'a str>,
    out: &mut BTreeMap<*const Node, &'a str>,
) {
    for one in &element.kids {
        let from = one.name.starts_with("w:moveFrom");
        let key = (from, one.attr("w:id").unwrap_or_default());
        if one.name.starts_with("w:move") && one.name.ends_with("RangeStart") {
            open.insert(key, one.attr("w:name").unwrap());
        } else if one.name.starts_with("w:move") && one.name.ends_with("RangeEnd") {
            open.remove(&key);
        } else if matches!(&*one.name, "w:moveFrom" | "w:moveTo") {
            let mut mine = open
                .iter()
                .filter(|open| open.0.0 == from)
                .map(|one| *one.1);
            if let Some(name) = mine.next_back() {
                out.insert(one, name);
            }
        }
        names(one, open, out);
    }
}

/// 作者或者编辑删掉的段落标记，前面那些字接受以后各会变成什么样子；移走的字，退回来以后露不露。连着标记
/// 一起删掉的字不算。真 Word 里量过：退回移动，放回来的是移到那边的那一份，格式也照那边。
pub fn merged(docx: &[u8]) -> Vec<Merged> {
    let parts = unzip(docx);
    let sheet = sheet(&parts);
    let mut out = Vec::new();
    for name in ["document", "footnotes", "endnotes"] {
        let Some(part) = parts.get(&format!("word/{name}.xml")) else {
            continue;
        };
        let part = parse(part);
        let mut all = Vec::new();
        // 一条注一条注地看，前一条的末段并不进后一条。
        for one in &part.kids {
            rows(one, &sheet, &Around::default(), &mut all);
        }
        let mut named = BTreeMap::new();
        names(&part, &mut BTreeMap::new(), &mut named);
        let name = |one: Option<&Node>| named.get(&std::ptr::from_ref(one?)).copied();
        let whole = |cut: &dyn Fn(&Letter<'_>) -> bool| {
            let each = all.iter().enumerate();
            let each = each.flat_map(|(nth, row)| row.letters.iter().map(move |one| (nth, *one)));
            each.filter(|one| cut(&one.1)).collect::<Vec<_>>()
        };
        let moved = |one: &Letter<'_>| one.cut.is_some_and(|cut| cut.name == "w:moveFrom");
        let (went, came) = (whole(&moved), whole(&|one| one.came.is_some()));
        let look = |one: &Letter<'_>, row: usize| {
            let row = &all[row];
            sheet.letter(&row.ground, one.letter, one.direct, &row.around)
        };
        let mut gone = went.iter().enumerate();
        for (nth, row) in all.iter().enumerate() {
            let mark = row.node.child("w:pPr").and_then(|one| one.child("w:rPr"));
            let mark = mark.and_then(|mark| {
                let mut all = mark.kids.iter();
                all.find(|one| self::gone(&one.name, View::Accept))
            });
            let mark = mark.filter(|_| row.next);
            let who = |one: &Node| {
                let who = ["w:author", "w:date"].map(|key| one.attr(key).map(String::from));
                (one.name.clone(), who)
            };
            let along = |one: &&Letter<'_>| {
                let mine = one.cut.zip(mark);
                mine.is_some_and(|(cut, mark)| who(cut) == who(mark))
            };
            let along = row.letters.iter().rev().take_while(along).count();
            let along = row.letters.len() - along;
            // 接受以后会并到的各段。
            let mut later = Vec::new();
            let mut at = nth;
            while mark.is_some() && all[at].next {
                at += 1;
                later.push(at);
                let next = all[at]
                    .node
                    .child("w:pPr")
                    .and_then(|one| one.child("w:rPr"));
                let mut next = next.iter().flat_map(|mark| &mark.kids);
                if !next.any(|one| self::gone(&one.name, View::Accept)) {
                    break;
                }
            }
            // 新敲的回车退回以后也没了：后面的每一段，到那里为止头一个新敲的回车在哪一段末尾。
            let mut ahead: Vec<(usize, Option<usize>)> = Vec::new();
            let (mut at, mut typed) = (nth, None);
            while all[at].next {
                let mark = all[at].node.child("w:pPr");
                let mark = mark.and_then(|one| one.child("w:rPr"));
                let has = |view: View| {
                    mark.is_some_and(|mark| mark.kids.iter().any(|one| self::gone(&one.name, view)))
                };
                match (has(View::Accept), has(View::Reject)) {
                    (true, _) => {}
                    (false, true) => typed = typed.or(Some(at)),
                    (false, false) => break,
                }
                at += 1;
                ahead.push((at, typed));
            }
            for (place, one) in row.letters.iter().enumerate() {
                let own = look(one, nth);
                let turn = |from: &Dressed, now: &Dressed| match () {
                    _ if from.sight == '见' => Shows::No,
                    _ if now.sight == '见' => Shows::Yes,
                    _ if now.loose.is_some() && now.loose != from.loose => Shows::Maybe,
                    _ => Shows::No,
                };
                let mut back_of = None;
                let away = moved(one).then(|| {
                    let (at, _) = gone.next().unwrap();
                    let name = name(one.cut);
                    let mine = |all: &[(usize, Letter<'_>)], came: bool| {
                        let name = |one: &Letter<'_>| self::name_of(&named, one, came) == name;
                        let all = all.iter().enumerate().filter(|one| name(&one.1.1));
                        all.map(|one| one.0).collect::<Vec<_>>()
                    };
                    let (from, to) = (mine(&went, false), mine(&came, true));
                    let word = |all: &[(usize, Letter<'_>)], these: &[usize]| {
                        let all = these.iter().map(|&at| all[at].1.letter);
                        all.collect::<String>()
                    };
                    let paired = name.is_some() && word(&went, &from) == word(&came, &to);
                    // 放回来的可能是哪几个。
                    let back: Vec<(usize, Letter<'_>)> = match paired {
                        true => {
                            let nth = from.iter().position(|one| *one == at).unwrap();
                            vec![came[to[nth]]]
                        }
                        false => {
                            let all = to.iter().filter(|_| name.is_some());
                            all.map(|&at| came[at]).chain([(nth, *one)]).collect()
                        }
                    };
                    back_of = paired.then(|| back[0].1);
                    let shows = |places: &[usize]| {
                        let each = back.iter().flat_map(|(at, one)| {
                            let from = look(one, *at);
                            let places = places.iter();
                            places.map(move |&place| turn(&from, &look(one, place)))
                        });
                        let most = each.max().unwrap_or(Shows::No);
                        match own.sight == '见' {
                            true => Shows::No,
                            false if paired && place < along => most,
                            false => most.min(Shows::Maybe),
                        }
                    };
                    let own = shows(&[nth]);
                    let later = match own == Shows::No && place < along {
                        true => shows(&later),
                        false => Shows::No,
                    };
                    let ahead: Vec<_> = ahead.iter().map(|one| shows(&[one.0])).collect();
                    ([own, later], ahead)
                });
                let each: Vec<Shows> = match &away {
                    Some((_, each)) => each.clone(),
                    None => {
                        let each = ahead.iter().map(|ahead| turn(&own, &look(one, ahead.0)));
                        each.collect()
                    }
                };
                // 看得见的到了后面还看不看得见。移走的照放回来的那一份；两头对不上的，说不准放回来的是哪一份，照这一份。
                let faded = || {
                    let from = back_of.unwrap_or(*one);
                    if look(&from, nth).sight != '见' {
                        return None;
                    }
                    let fades = |at: usize| look(&from, at).sight != '见';
                    let at = ahead.iter().position(|one| fades(one.0))?;
                    let needs = match one.cut {
                        Some(cut) if cut.name == "w:moveFrom" => 3,
                        Some(_) => 2,
                        None => usize::from((at, ahead[at].1) != (0, Some(nth))),
                    };
                    Some((ahead[at].1?, needs))
                };
                let faded = (own.sight == '见' && place < along).then(faded).flatten();
                let away = away.map(|one| one.0);
                // 不用退回回车就露的，算在别处。
                let free = |one: &(&(usize, Option<usize>), &Shows)| {
                    one.0.1.is_some() || *one.1 == Shows::No
                };
                let fine = away.is_none_or(|away| away == [Shows::No; 2]) && place < along;
                let fine = fine && ahead.iter().zip(&each).all(|one| free(&one));
                let find = |how: Shows| each.iter().position(|one| *one == how);
                let found = find(Shows::Yes).or_else(|| find(Shows::Maybe));
                let joined = found.filter(|_| fine).map(|at| {
                    let typed = ahead[at].1.unwrap();
                    let needs = match one.cut {
                        Some(cut) if cut.name == "w:moveFrom" => 3,
                        Some(_) => 2,
                        None => usize::from((at, typed) != (0, nth)),
                    };
                    (typed, needs, each[at])
                });
                if faded.is_none()
                    && joined.is_none()
                    && away.is_none()
                    && (mark.is_none() || place >= along)
                {
                    continue;
                }
                out.push(Merged {
                    nth,
                    cut: one.cut.is_some(),
                    later: match away {
                        Some(_) => Vec::new(),
                        None => later.iter().map(|&at| look(one, at)).collect(),
                    },
                    away,
                    joined,
                    faded,
                    own,
                });
            }
        }
    }
    out
}

fn name_of<'a>(
    named: &BTreeMap<*const Node, &'a str>,
    one: &Letter<'_>,
    came: bool,
) -> Option<&'a str> {
    let one = if came { one.came } else { one.cut };
    named.get(&std::ptr::from_ref(one?)).copied()
}

/// 找得到另一头的移动，移来的那几处：转成标记的，那一份不写，也不成建议。
pub fn paired(part: &Node) -> BTreeSet<*const Node> {
    let mut named = BTreeMap::new();
    names(part, &mut BTreeMap::new(), &mut named);
    let name = |one: &Node| named.get(&std::ptr::from_ref(one)).copied();
    let from = part.every("w:moveFrom").into_iter().filter_map(name);
    let from: BTreeSet<&str> = from.collect();
    let to = part.every("w:moveTo").into_iter();
    let to = to.filter(|one| name(one).is_some_and(|one| from.contains(one)));
    to.map(std::ptr::from_ref).collect()
}

/// 算不准的表格里直接写着隐藏的字，一格一格分开。格子套着格子的，各算各的。
#[derive(Default)]
pub struct Forced {
    pub cells: Vec<BTreeMap<char, usize>>,
    /// 其中写在删掉、移走的里面的。
    pub gone: Vec<BTreeMap<char, usize>>,
    /// 说不清的几格：字从一张表并进套着的另一张、两张一张算得准一张算不准的，并过去的那一格单看文件说不清
    /// 是谁动的。
    pub crossed: BTreeSet<usize>,
    /// 正文、脚注、尾注里的第几段的字在哪一格，不在格子里的没有。段落标记没了的，照并过去的那一格。
    pub of: [Vec<Option<usize>>; 3],
}

/// 算不准的表格里，直接写着隐藏的字各有几个，删掉的也算。换行和注音的上一行不算。`view`：修订先照这样处置过；没有的，
/// 是转成标记的稿子：两头配得上的移动，移来的那一份不写。
pub fn forced(docx: &[u8], view: Option<View>, marked: bool) -> Forced {
    /// 一共几个，删掉、移走的几个。
    type Count = BTreeMap<char, [usize; 2]>;
    type Skip<'a> = &'a dyn Fn(&Node) -> bool;
    fn letters(element: &Node, (hidden, gone): (bool, bool), skip: Skip<'_>, out: &mut Count) {
        let add = |letter: char, out: &mut Count| {
            let count = out.entry(letter).or_default();
            count[0] += 1;
            count[1] += usize::from(gone);
        };
        for one in &element.kids {
            match one.name.as_str() {
                "w:pPr" | "w:rPr" | "w:rt" | "w:txbxContent" | "mc:Fallback" | "w:tbl"
                | "w:instrText" | "w:delInstrText" => {}
                _ if skip(one) => {}
                "w:t" | "w:delText" if hidden => {
                    one.text.chars().for_each(|one| add(one, out));
                }
                "w:tab" if hidden => add(' ', out),
                "w:r" => {
                    let look = one.child("w:rPr").and_then(|one| one.child("w:vanish"));
                    letters(one, (look.is_some_and(switched), gone), skip, out);
                }
                "w:del" | "w:moveFrom" => letters(one, (hidden, true), skip, out),
                _ => letters(one, (hidden, gone), skip, out),
            }
        }
    }
    // `waiting`：并到这里的头一段来的字。
    fn walk(
        element: &Node,
        (view, skip): (Option<View>, Skip<'_>),
        (sheet, around): (&Sheet, &Around),
        (waiting, pending, out): (&mut Count, &mut Vec<usize>, &mut Forced),
        (part, here): (usize, Option<usize>),
    ) {
        let mut all = Vec::new();
        blocks(element, &mut all);
        let mut joined = false;
        let mut all = all.into_iter().peekable();
        while let Some(one) = all.next() {
            if one.name == "w:tbl" {
                let (unsure, mut joined) = (around.unsure, std::mem::take(&mut joined));
                cells(one, sheet, around, &mut |cell, around| {
                    // 只并进头一格。
                    if std::mem::take(&mut joined) && around.unsure != unsure {
                        out.crossed.insert(out.cells.len());
                    }
                    let here = (part, Some(out.cells.len()));
                    out.cells.push(BTreeMap::new());
                    out.gone.push(BTreeMap::new());
                    walk(
                        cell,
                        (view, skip),
                        (sheet, around),
                        (waiting, pending, out),
                        here,
                    );
                });
                continue;
            }
            out.of[part].push(None);
            pending.push(out.of[part].len() - 1);
            letters(one, (false, false), skip, waiting);
            let mark = one.child("w:pPr").and_then(|one| one.child("w:rPr"));
            let mut mark = mark.iter().flat_map(|mark| &mark.kids);
            let gone = view.is_some_and(|view| mark.any(|one| gone(&one.name, view)));
            joined = gone;
            let next = all.peek().map(|next| &*next.name);
            let inside = element.name == "w:tc" && next == Some("w:tbl");
            if gone && (inside || next == Some("w:p")) {
                continue;
            }
            for one in pending.drain(..) {
                out.of[part][one] = here;
            }
            for (letter, [count, gone]) in std::mem::take(waiting) {
                if let Some(here) = here.filter(|_| around.unsure) {
                    *out.cells[here].entry(letter).or_default() += count;
                    *out.gone[here].entry(letter).or_default() += gone;
                }
            }
        }
    }
    // 转成标记的，作者敲的回车都收掉。
    let (only, view) = (view, view.or(marked.then_some(View::Reject)));
    let parts = unzip(docx);
    let sheet = sheet(&parts);
    let mut out = Forced::default();
    for (nth, name) in ["document", "footnotes", "endnotes"].iter().enumerate() {
        let Some(part) = parts.get(&format!("word/{name}.xml")) else {
            continue;
        };
        let part = parse(part);
        let paired = paired(&part);
        let skip = |one: &Node| {
            only.is_some_and(|view| gone(&one.name, view))
                || marked && paired.contains(&std::ptr::from_ref(one))
        };
        for one in &part.kids {
            let mut waiting = BTreeMap::new();
            let around = (&sheet, &Around::default());
            walk(
                one,
                (view, &skip),
                around,
                (&mut waiting, &mut Vec::new(), &mut out),
                (nth, None),
            );
        }
    }
    out
}

/// 这张表的每一格，和格子里的字照什么算。
fn cells<'a>(
    table: &'a Node,
    sheet: &Sheet,
    around: &Around,
    each: &mut dyn FnMut(&'a Node, &Around),
) {
    let id = table.child("w:tblPr");
    let id = id.and_then(|one| one.child("w:tblStyle"));
    let (hides, unsure) = sheet.table(id.and_then(|one| one.attr("w:val")));
    let mut all = Vec::new();
    own(table, &mut all);
    for cell in all {
        let shade = cell.child("w:tcPr").and_then(|one| one.child("w:shd"));
        let fill = shade.and_then(|one| one.attr("w:fill"));
        let fill = fill.filter(|one| *one != "auto").map(str::to_uppercase);
        // 表里套的表，照外层那一格的底色，藏不藏只看自己的样式。
        let around = Around {
            fill: match around.cell.is_null() {
                true => fill,
                false => around.fill.clone(),
            },
            hides,
            unsure,
            cell,
        };
        each(cell, &around);
    }
}

/// `waiting`：前面一段的段落标记没有了，并到这里的头一段来的字。
fn dress<'a>(
    element: &'a Node,
    view: View,
    (sheet, around): (&Sheet, &Around),
    waiting: &mut Vec<(char, Option<&'a Node>)>,
    out: &mut Vec<Vec<Dressed>>,
) {
    fn letters<'a>(
        element: &'a Node,
        view: View,
        direct: Option<&'a Node>,
        out: &mut Vec<(char, Option<&'a Node>)>,
    ) {
        for one in &element.kids {
            match one.name.as_str() {
                "w:pPr" | "w:rPr" | "w:rt" | "w:txbxContent" | "mc:Fallback" | "w:instrText"
                | "w:delInstrText" => {}
                "w:t" | "w:delText" => out.extend(one.text.chars().map(|one| (one, direct))),
                "w:tab" => out.push((' ', direct)),
                "w:br" | "w:cr" if one.attr("w:type").is_none() => out.push(('\n', direct)),
                name if gone(name, view) => {}
                "w:r" => letters(one, view, one.child("w:rPr"), out),
                _ => letters(one, view, direct, out),
            }
        }
    }
    // 格子里紧跟着套在里面的表，并进它的第一格。真 Word 里量过。
    let inside = element.name == "w:tc";
    let mut all = Vec::new();
    blocks(element, &mut all);
    let mut all = all.into_iter().peekable();
    while let Some(one) = all.next() {
        if one.name == "w:tbl" {
            cells(one, sheet, around, &mut |cell, around| {
                dress(cell, view, (sheet, around), waiting, out);
            });
            continue;
        }
        letters(one, view, None, waiting);
        let properties = one.child("w:pPr");
        let mark = properties.and_then(|one| one.child("w:rPr"));
        // 一格、一条注、整份的最后一段，标记没有了字也还在：后面没有段可并。
        let marks = match view {
            View::Back => View::Accept,
            view => view,
        };
        let gone = mark.is_some_and(|mark| mark.kids.iter().any(|one| gone(&one.name, marks)));
        let gone = gone && !matches!(view, View::Apart | View::Stay);
        let next = all.peek().map(|next| &*next.name);
        if gone && (next == Some("w:p") || inside && next == Some("w:tbl")) {
            continue;
        }
        let ground = sheet.paragraph(properties, around);
        let line = waiting.drain(..);
        let line = line.map(|(letter, direct)| sheet.letter(&ground, letter, direct, around));
        out.push(line.collect::<Vec<_>>());
    }
}
