//! Word 样例的期望文件和样例本身对得上。这里自己从 XML 读一遍，不靠导入代码。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Cursor, Read},
};

use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};
use serde_json::{Value, json};

type Parts = Vec<(String, Vec<u8>)>;

/// 采纳全部修订（净稿），或者全部不采纳（原稿）。
#[derive(Clone, Copy, PartialEq)]
enum Reading {
    Clean,
    Original,
}

#[derive(Default)]
struct Paragraph {
    text: String,
    style: Option<String>,
    /// 位置都是段内的 UTF-16 码元数。
    comment_starts: Vec<(String, usize)>,
    comment_ends: Vec<(String, usize)>,
    comment_points: Vec<(String, usize)>,
    notes: Vec<(String, usize)>,
    styles: BTreeSet<String>,
}

impl Paragraph {
    fn at(&self) -> usize {
        self.text.encode_utf16().count()
    }

    /// 段落标记不在了，下一段接到本段后面。
    fn join(&mut self, next: Paragraph) {
        let shift = self.at();
        let moved = |marks: Vec<(String, usize)>| {
            marks
                .into_iter()
                .map(move |(id, at)| (id, at + shift))
                .collect::<Vec<_>>()
        };
        if self.text.is_empty() {
            self.style = next.style;
        }
        self.text.push_str(&next.text);
        self.comment_starts.extend(moved(next.comment_starts));
        self.comment_ends.extend(moved(next.comment_ends));
        self.comment_points.extend(moved(next.comment_points));
        self.notes.extend(moved(next.notes));
        self.styles.extend(next.styles);
    }
}

fn parts(file: &str) -> Parts {
    let bytes = fs::read(ai7_tests::fixture("word").join(file)).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..archive.len())
        .map(|index| {
            let mut part = archive.by_index(index).unwrap();
            let mut content = vec![];
            part.read_to_end(&mut content).unwrap();
            (part.name().unwrap().into_owned(), content)
        })
        .collect()
}

fn part(parts: &Parts, name: &str) -> String {
    let found = parts.iter().find(|(path, _)| path == name);
    found.map_or(String::new(), |(_, content)| {
        String::from_utf8(content.clone()).unwrap()
    })
}

fn attribute(tag: &BytesStart, name: &str) -> String {
    tag.attributes()
        .map(Result::unwrap)
        .find(|attribute| attribute.key.as_ref() == name)
        .map(|attribute| attribute.value.to_string())
        .unwrap_or_default()
}

/// 逐个标签走一遍。`visit` 收到外层标签名、当前事件和标签内文字。
fn walk(xml: &str, mut visit: impl FnMut(&[String], Option<&BytesStart>, &str)) {
    let mut reader = Reader::from_str(xml);
    let mut outer = vec![];
    loop {
        match reader.read_event().unwrap() {
            Event::Start(tag) => {
                visit(&outer, Some(&tag), "");
                outer.push(tag.name().as_ref().to_owned());
            }
            Event::Empty(tag) => visit(&outer, Some(&tag), ""),
            Event::End(tag) => {
                visit(&outer, None, "");
                assert_eq!(outer.pop().unwrap(), tag.name().as_ref());
            }
            Event::Text(text) => visit(&outer, None, &text),
            Event::Eof => return,
            _ => {}
        }
    }
}

/// 正文段落，按出现的顺序，不含空段和文本框里的字。
fn read(document: &str, reading: Reading) -> Vec<Paragraph> {
    let mut paragraphs: Vec<Paragraph> = vec![];
    let mut current = Paragraph::default();
    let mut joined = false;
    let mut joins_next = false;
    walk(document, |outer, tag, text| {
        let inside = |name: &str| outer.iter().any(|tag| tag == name);
        if inside("w:txbxContent") || inside("w:rt") {
            return;
        }
        let gone = match reading {
            Reading::Clean => inside("w:del") || inside("w:moveFrom"),
            Reading::Original => inside("w:ins") || inside("w:moveTo"),
        };
        let here = current.at();
        let Some(tag) = tag else {
            let holder = outer.last().map(String::as_str);
            if text.is_empty() {
                if holder == Some("w:p") {
                    let done = std::mem::take(&mut current);
                    if joined {
                        paragraphs.last_mut().unwrap().join(done);
                    } else {
                        paragraphs.push(done);
                    }
                    joined = std::mem::take(&mut joins_next);
                }
            } else if !gone && matches!(holder, Some("w:t" | "w:delText")) {
                // 导入时把组合字合成一个，样例里只有这一种。
                current.text.push_str(&text.replace("e\u{301}", "é"));
            }
            return;
        };
        let id = attribute(tag, "w:id");
        match tag.name().as_ref() {
            "w:pStyle" if !inside("w:pPrChange") => {
                current.style = Some(attribute(tag, "w:val"));
            }
            "w:rStyle" if !gone => {
                current.styles.insert(attribute(tag, "w:val"));
            }
            // 段落标记自己被删掉或插入
            "w:del" if inside("w:pPr") => joins_next = reading == Reading::Clean,
            "w:ins" if inside("w:pPr") => joins_next = reading == Reading::Original,
            "w:br" if !gone => current.text.push('\n'),
            "w:tab" if !gone && !inside("w:pPr") => current.text.push(' '),
            "w:commentRangeStart" => current.comment_starts.push((id, here)),
            "w:commentRangeEnd" => current.comment_ends.push((id, here)),
            "w:commentReference" => current.comment_points.push((id, here)),
            "w:footnoteReference" => current.notes.push((format!("footnote {id}"), here)),
            "w:endnoteReference" => current.notes.push((format!("endnote {id}"), here)),
            _ => {}
        }
    });
    paragraphs.retain(|paragraph| !paragraph.text.is_empty());
    paragraphs
}

/// 一条批注盖住的文字，跨段时一段一条。
fn span(paragraphs: &[Paragraph], id: &str) -> Vec<Value> {
    let find = |marks: fn(&Paragraph) -> &Vec<(String, usize)>| {
        paragraphs.iter().enumerate().find_map(|(index, found)| {
            let (_, at) = marks(found).iter().find(|(known, _)| known == id)?;
            Some((index, *at))
        })
    };
    let point = find(|paragraph| &paragraph.comment_points).unwrap();
    let start = find(|paragraph| &paragraph.comment_starts).unwrap_or(point);
    let end = find(|paragraph| &paragraph.comment_ends).unwrap_or(point);
    (start.0..=end.0)
        .map(|index| {
            let whole: Vec<u16> = paragraphs[index].text.encode_utf16().collect();
            let from = if index == start.0 { start.1 } else { 0 };
            let to = if index == end.0 { end.1 } else { whole.len() };
            json!({
                "paragraph": index, "from": from, "to": to,
                "text": String::from_utf16(&whole[from..to]).unwrap()
            })
        })
        .collect()
}

/// 部件里每个带编号的条目（批注、脚注）的文字和作者。
fn entries(xml: &str, name: &str) -> BTreeMap<String, (String, String)> {
    let mut found: BTreeMap<String, (String, String)> = BTreeMap::new();
    let mut current = String::new();
    walk(xml, |outer, tag, text| {
        if let Some(tag) = tag {
            if tag.name().as_ref() == name && attribute(tag, "w:type").is_empty() {
                current = attribute(tag, "w:id");
                found.insert(current.clone(), (attribute(tag, "w:author"), String::new()));
            }
        } else if outer.last().is_some_and(|tag| tag == "w:t") {
            found.get_mut(&current).unwrap().1.push_str(text);
        }
    });
    found
}

/// 期望和样例对不上的地方。
fn problems(parts: &Parts, expected: &Value) -> Vec<String> {
    let mut found = vec![];
    let mut verdicts = vec![];
    collect(expected, "verdict", &mut verdicts);
    for verdict in verdicts {
        if !["保留", "提示转换", "拒绝"].contains(&verdict.as_str().unwrap()) {
            found.push(format!("不认识的处理：{}", verdict.as_str().unwrap()));
        }
    }
    let names: Vec<_> = parts.iter().map(|(name, _)| name.as_str()).collect();
    let mut used = vec![];
    collect(expected, "part", &mut used);
    if expected["parts"] != json!(names)
        || used
            .iter()
            .any(|part| !names.contains(&part.as_str().unwrap()))
    {
        found.push("部件不同".to_owned());
    }
    if expected["clean"].is_null() {
        return found;
    }

    let document = part(parts, "word/document.xml");
    let clean = read(&document, Reading::Clean);
    let original = read(&document, Reading::Original);
    let texts = |paragraphs: &[Paragraph]| -> Value {
        paragraphs.iter().map(|one| one.text.as_str()).collect()
    };
    if expected["clean"] != texts(&clean) {
        found.push("净稿不同".to_owned());
    }
    if !expected["original"].is_null() && expected["original"] != texts(&original) {
        found.push("原稿不同".to_owned());
    }

    let names = style_names(&part(parts, "word/styles.xml"));
    for style in list(expected, "styles") {
        let id = style["id"].as_str().unwrap();
        let places: Vec<_> = (0..clean.len())
            .filter(|index| {
                clean[*index].style.as_deref() == Some(id) || clean[*index].styles.contains(id)
            })
            .collect();
        if style["paragraphs"] != json!(places)
            || names.get(id).map(String::as_str) != style["name"].as_str()
        {
            found.push(format!("样式 {id} 不同"));
        }
    }

    let mut told_notes = BTreeSet::new();
    for note in list(expected, "notes") {
        let (kind, id) = (note["kind"].as_str().unwrap(), note["id"].as_str().unwrap());
        let name = format!("{kind} {id}");
        let place = clean.iter().enumerate().find_map(|(index, one)| {
            let (_, at) = one.notes.iter().find(|(known, _)| *known == name)?;
            Some(json!([index, at]))
        });
        let body = entries(
            &part(parts, &format!("word/{kind}s.xml")),
            &format!("w:{kind}"),
        );
        if place != Some(json!([note["paragraph"], note["at"]]))
            || body.get(id).map(|(_, text)| text.as_str()) != note["text"].as_str()
        {
            found.push(format!("脚注 {name} 不同"));
        }
        told_notes.insert(name);
    }
    let notes: BTreeSet<_> = clean
        .iter()
        .chain(&original)
        .flat_map(|one| one.notes.iter().map(|(name, _)| name.clone()))
        .collect();
    if notes != told_notes {
        found.push("脚注没有逐条列出".to_owned());
    }

    let revisions = revisions(&document);
    let mut told_revisions = BTreeMap::new();
    for revision in list(expected, "revisions") {
        for id in revision["ids"].as_array().unwrap() {
            let author = revision["author"].as_str().unwrap().to_owned();
            told_revisions.insert(id.as_str().unwrap().to_owned(), author);
        }
    }
    if revisions != told_revisions {
        found.push("修订没有逐条列出".to_owned());
    }

    let comments = entries(&part(parts, "word/comments.xml"), "w:comment");
    let threads = threads(parts);
    let mut told_comments = BTreeSet::new();
    for comment in list(expected, "comments") {
        let id = comment["id"].as_str().unwrap();
        let (author, body) = &comments[id];
        let (parent, resolved) = threads.get(id).cloned().unwrap_or_default();
        // 回复没有自己的范围，跟着它回复的那一条。
        let spans = |paragraphs: &[Paragraph]| -> Value {
            if parent.is_some() {
                json!([])
            } else {
                json!(span(paragraphs, id))
            }
        };
        if comment["author"] != *author
            || comment["body"] != *body
            || comment["replyTo"].as_str() != parent.as_deref()
            || comment["resolved"] != resolved
            || comment["clean"] != spans(&clean)
            || comment["original"] != spans(&original)
        {
            found.push(format!("批注 {id} 不同"));
        }
        told_comments.insert(id.to_owned());
    }
    if told_comments != comments.into_keys().collect() {
        found.push("批注没有逐条列出".to_owned());
    }
    found
}

fn list<'a>(value: &'a Value, name: &str) -> impl Iterator<Item = &'a Value> {
    value[name].as_array().into_iter().flatten()
}

fn collect<'a>(value: &'a Value, name: &str, found: &mut Vec<&'a Value>) {
    match value {
        Value::Object(map) => {
            for (key, value) in map {
                if key == name {
                    found.push(value);
                }
                collect(value, name, found);
            }
        }
        Value::Array(values) => {
            for value in values {
                collect(value, name, found);
            }
        }
        _ => {}
    }
}

fn style_names(xml: &str) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    let mut id = String::new();
    walk(xml, |_, tag, _| match tag.map(|tag| (tag, tag.name())) {
        Some((tag, name)) if name.as_ref() == "w:style" => id = attribute(tag, "w:styleId"),
        Some((tag, name)) if name.as_ref() == "w:name" => {
            found.insert(id.clone(), attribute(tag, "w:val"));
        }
        _ => {}
    });
    found
}

/// 全部修订的编号和作者。
fn revisions(document: &str) -> BTreeMap<String, String> {
    let kinds = [
        "w:ins",
        "w:del",
        "w:moveFrom",
        "w:moveTo",
        "w:rPrChange",
        "w:pPrChange",
    ];
    let mut found = BTreeMap::new();
    walk(document, |_, tag, _| {
        if let Some(tag) = tag
            && kinds.contains(&tag.name().as_ref())
        {
            found.insert(attribute(tag, "w:id"), attribute(tag, "w:author"));
        }
    });
    found
}

/// 批注编号到（它回复的那一条，是否已解决）。
fn threads(parts: &Parts) -> BTreeMap<String, (Option<String>, bool)> {
    let mut comment_of = BTreeMap::new();
    let mut id = String::new();
    walk(&part(parts, "word/comments.xml"), |_, tag, _| {
        if let Some(tag) = tag {
            match tag.name().as_ref() {
                "w:comment" => id = attribute(tag, "w:id"),
                "w:p" => {
                    comment_of.insert(attribute(tag, "w14:paraId"), id.clone());
                }
                _ => {}
            }
        }
    });
    let mut found = BTreeMap::new();
    walk(&part(parts, "word/commentsExtended.xml"), |_, tag, _| {
        if let Some(tag) = tag
            && tag.name().as_ref() == "w15:commentEx"
        {
            let parent = comment_of.get(&attribute(tag, "w15:paraIdParent")).cloned();
            let done = attribute(tag, "w15:done") == "1";
            found.insert(
                comment_of[&attribute(tag, "w15:paraId")].clone(),
                (parent, done),
            );
        }
    });
    found
}

fn expected() -> Value {
    super::json("word/expected.json")
}

#[test]
fn expectations_match_the_samples() {
    let expected = expected();
    let files = expected["files"].as_object().unwrap();
    for (name, file) in files {
        assert!(expected["verdicts"][file["verdict"].as_str().unwrap()].is_string());
        if file["parts"].is_array() {
            let found = problems(&parts(name), file);
            assert_eq!(found, Vec::<String>::new(), "{name}");
        }
    }
    let on_disk: BTreeSet<_> = fs::read_dir(ai7_tests::fixture("word"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.ends_with(".docx"))
        .collect();
    assert_eq!(on_disk, files.keys().cloned().collect());
}

#[test]
fn a_wrong_expectation_is_found() {
    let parts = parts("revised.docx");
    let file = expected()["files"]["revised.docx"].clone();
    let changed = |path: &str, value: Value| {
        let mut file = file.clone();
        *file.pointer_mut(path).unwrap() = value;
        problems(&parts, &file)
    };
    assert_eq!(
        changed("/clean/5", json!("他看了看表，差一刻六点。")),
        ["净稿不同"]
    );
    assert_eq!(changed("/original/5", json!("")), ["原稿不同"]);
    assert_eq!(
        changed("/parts/12", json!("word/media/other.png")),
        ["部件不同"]
    );
    assert_eq!(
        changed("/styles/3/paragraphs", json!([4])),
        ["样式 YinWen 不同"]
    );
    assert_eq!(changed("/notes/0/at", json!(9)), ["脚注 footnote 2 不同"]);
    assert_eq!(changed("/comments/3/clean/0/to", json!(8)), ["批注 3 不同"]);
    assert_eq!(changed("/comments/1/replyTo", json!("2")), ["批注 1 不同"]);
    assert_eq!(
        changed("/comments/2/resolved", json!(false)),
        ["批注 2 不同"]
    );
    assert_eq!(
        changed("/revisions/0/ids", json!(["101"])),
        ["修订没有逐条列出"]
    );
    assert_eq!(
        changed("/items/3/verdict", json!("看情况")),
        ["不认识的处理：看情况"]
    );
    // 少一条批注，和样例里的批注对不上。
    let mut fewer = file.clone();
    fewer["comments"].as_array_mut().unwrap().pop();
    assert_eq!(problems(&parts, &fewer), ["批注没有逐条列出"]);
}

/// 不能照常导入的几份，确实带着该被认出来的东西。
#[test]
fn refused_samples_carry_their_cause() {
    let raw = |name: &str| fs::read(ai7_tests::fixture("word").join(name)).unwrap();
    assert!(
        part(&parts("external-entity.docx"), "word/document.xml")
            .contains("<!ENTITY outside SYSTEM")
    );
    assert!(part(&parts("macro.docx"), "[Content_Types].xml").contains("macroEnabled"));
    assert!(part(&parts("embedded-object.docx"), "word/document.xml").contains("<o:OLEObject"));
    assert!(part(&parts("foreign-chunk.docx"), "word/document.xml").contains("<w:altChunk"));
    assert!(zip::ZipArchive::new(Cursor::new(raw("damaged.docx"))).is_err());
    let container = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1";
    for (name, stream) in [
        ("encrypted.docx", "EncryptedPackage"),
        ("old-format.docx", "WordDocument"),
    ] {
        let bytes = raw(name);
        let wide: Vec<u8> = stream.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert!(bytes.starts_with(container));
        assert!(bytes.windows(wide.len()).any(|window| window == wide));
    }
    let oversized = raw("oversized.docx");
    assert!(oversized.len() < 1 << 20);
    let mut archive = zip::ZipArchive::new(Cursor::new(oversized)).unwrap();
    assert!(archive.by_name("word/document.xml").unwrap().size() > 200 << 20);
}
