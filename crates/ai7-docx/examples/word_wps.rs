//! 真 Word、WPS 往返的出稿和核对。
//!
//!   word_wps make <目录>                出两份待试的 Word：自拟稿 zini.docx、公开样书 yangshu.docx，
//!                                       另有几份对照稿和清单 drafts.tsv；目录里已有出稿就不覆盖
//!   word_wps check <出稿> <返回的文件> [<出稿> <返回的文件>…]
//!                                       一张表：逐项列出什么还在、什么变了、什么丢了
//!   word_wps probe <文件>               补试文件：只报读出几段几条，不打印任何内容
//!   word_wps self-test
//!
//! 输出里只有文件名以外的东西：不带路径；返回文件里出稿时没有的署名一律不打印。

use std::{
    collections::{HashMap, HashSet},
    fmt::Write as _,
    fs,
    io::{Cursor, Read, Write as _},
    path::{Path, PathBuf},
    process::ExitCode,
};

use ai7_docx::{
    export::{ExportOptions, Mark, Origin, Paragraph, Reply, Request, build},
    import::{self, RevisionChoice},
    model::{Anchor as Model, PARSER},
};
use ai7_protocol::{
    ids::{ImportId, MarkId, ParagraphId, ReplyId, SourceId},
    ops::{
        import::ImportWhat,
        manuscript::{Anchor, Anchored},
        marks::{MarkKind, MarkSource, MarkState, ModelTier},
    },
};
use quick_xml::{Reader, XmlVersion, escape::resolve_predefined_entity, events::Event};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

/// 写进文件的时间固定，两次出稿内容相同。
const AT: i64 = 1_798_156_800;
const OFFSET: i32 = 28_800;
const SAMPLE: &[u8] = include_bytes!("../../../SampleBooks/sample1.docx");

type Outcome<T> = Result<T, String>;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let done = match args[..] {
        ["make", dir] => make(Path::new(dir)),
        ["check", ref files @ ..] if !files.is_empty() && files.len() % 2 == 0 => {
            check(files).map(|table| print!("{table}"))
        }
        ["probe", file] => probe(Path::new(file)),
        ["self-test"] => self_test(),
        _ => Err(
            "用法：word_wps make <目录> | check <出稿> <返回的文件>… | probe <文件> | self-test"
                .into(),
        ),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}

/// 读写出错只说是哪个文件名，不带目录。
fn name_of(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default();
    name.to_string_lossy().into_owned()
}

fn read(path: &Path) -> Outcome<Vec<u8>> {
    fs::read(path).map_err(|error| format!("读不了 {}：{}", name_of(path), error.kind()))
}

// ---- 出稿 ----

/// 照服务确认导入的做法搭出“现在的稿件”，再像编辑那样改。
struct Book {
    original: Vec<u8>,
    paragraphs: Vec<Paragraph>,
    origins: Vec<Origin>,
    marks: Vec<Mark>,
}

fn units(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

impl Book {
    fn open(original: Vec<u8>) -> Outcome<Self> {
        let preview =
            import::open("稿.docx", &original).map_err(|why| format!("底稿读不出来：{why:?}"))?;
        let manuscript = preview.manuscript(RevisionChoice::AsMarks);
        let document = preview.document();
        let ids: Vec<ParagraphId> = manuscript
            .paragraphs
            .iter()
            .map(|_| ParagraphId::random())
            .collect();
        let mut notes = HashMap::new();
        for (at, one) in manuscript.paragraphs.iter().enumerate() {
            if let Some(note) = &document.paragraphs[one.from[0]].note {
                notes.entry((one.part, note.clone())).or_insert(ids[at]);
            }
        }
        let source = SourceId::random();
        let mut paragraphs = Vec::new();
        let mut origins = Vec::new();
        for (at, one) in manuscript.paragraphs.iter().enumerate() {
            let anchors = one.anchors.iter().filter_map(|(at, anchor)| {
                let what = match anchor {
                    Model::Note { part, id } => Anchored::Note {
                        note: notes[&(*part, id.clone())],
                    },
                    Model::Image { source: id } => Anchored::Image {
                        source: id.clone(),
                        original: source,
                        nth: None,
                    },
                    Model::Other { source } => Anchored::Other {
                        source: source.clone(),
                        original: None,
                        nth: None,
                    },
                    _ => return None,
                };
                Some(Anchor { at: *at, what })
            });
            paragraphs.push(Paragraph {
                id: ids[at],
                part: one.part,
                level: one.level,
                text: one.text.clone(),
                anchors: anchors.collect(),
                cell: one.cell,
            });
            origins.push(Origin {
                part: one.part,
                number: one.place.number,
                piece: one.place.piece,
                starts_at: one.place.starts_at,
                paragraph: ids[at],
            });
        }
        // 两份底稿都没有作者的批注和修订；有的话要照原件带回，这里不做。
        if !manuscript.comments.is_empty() || !manuscript.suggestions.is_empty() {
            return Err("底稿里已经有批注或修订，不能拿来出稿".into());
        }
        Ok(Self {
            original,
            paragraphs,
            origins,
            marks: Vec::new(),
        })
    }

    fn find(&self, words: &str) -> Outcome<usize> {
        let found = self
            .paragraphs
            .iter()
            .position(|one| one.text.contains(words));
        found.ok_or_else(|| format!("底稿里没有这几个字：{words}"))
    }

    fn mark(&mut self, kind: MarkKind, words: &str) -> Outcome<&mut Mark> {
        let at = self.find(words)?;
        let paragraph = &self.paragraphs[at];
        let start = units(&paragraph.text[..paragraph.text.find(words).unwrap_or(0)]);
        self.marks.push(Mark {
            id: MarkId::random(),
            kind,
            state: MarkState::Open,
            paragraph: paragraph.id,
            placed: true,
            start,
            end: start + units(words),
            replacement: None,
            body: None,
            source: MarkSource::Editor,
            imported: None,
            at: AT - 10,
            group: None,
            replies: Vec::new(),
        });
        Ok(self.marks.last_mut().expect("刚放进去"))
    }

    fn comment(&mut self, words: &str, body: &str, replies: &[&str]) -> Outcome<()> {
        let mark = self.mark(MarkKind::Comment, words)?;
        mark.body = Some(body.into());
        mark.replies = replies
            .iter()
            .map(|one| Reply {
                id: ReplyId::random(),
                author: "样例作者".into(),
                body: (*one).into(),
                at: AT - 5,
            })
            .collect();
        Ok(())
    }

    fn suggest(&mut self, words: &str, replacement: &str) -> Outcome<()> {
        let mark = self.mark(MarkKind::Suggestion, words)?;
        mark.replacement = Some(replacement.into());
        mark.source = MarkSource::Model {
            name: "试用".into(),
            tier: Some(ModelTier::High),
        };
        Ok(())
    }

    /// 编辑直接改字：导出时显示为修订。只用在没有锚点和标记的地方。
    fn edit(&mut self, old: &str, new: &str) -> Outcome<()> {
        let at = self.find(old)?;
        let text = &mut self.paragraphs[at].text;
        *text = text.replacen(old, new, 1);
        Ok(())
    }

    fn export(&self) -> Outcome<Vec<u8>> {
        let request = Request {
            original: &self.original,
            source: SourceId::random(),
            parser: PARSER,
            choice: RevisionChoice::AsMarks,
            paragraphs: &self.paragraphs,
            origins: &self.origins,
            marks: &self.marks,
            options: ExportOptions::default(),
            at: AT,
            offset: OFFSET,
        };
        let built = build(&request, &|| false).map_err(|why| format!("导不出来：{why:?}"))?;
        if !built.left_out.is_empty() {
            return Err(format!("有 {} 条标记没有带出去", built.left_out.len()));
        }
        Ok(built.bytes)
    }
}

/// 一像素的 PNG。
const PIXEL: [u8; 68] = [
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 4, 0,
    0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99, 252, 255, 31, 0, 3, 3, 2, 0,
    239, 162, 167, 91, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

const NAMESPACES: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
    xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" \
    xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" \
    xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" \
    xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WORD: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006";

/// 要挪的那一段开头几个字。
const MOVED: &str = "这一段要挪到后面";

/// 自拟稿的底稿：标题、几段正文、几个脚注；要挪的那一段带不带脚注、带不带图由参数定。
fn own_draft(footnote: bool, picture: bool) -> Outcome<Vec<u8>> {
    let run = |text: &str| format!("<w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r>");
    let para = |inner: &str| format!("<w:p>{inner}</w:p>");
    let image = "<w:r><w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\">\
        <wp:extent cx=\"360000\" cy=\"360000\"/><wp:docPr id=\"1\" name=\"示意图\"/>\
        <a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:pic>\
        <pic:nvPicPr><pic:cNvPr id=\"1\" name=\"pixel.png\"/><pic:cNvPicPr/></pic:nvPicPr>\
        <pic:blipFill><a:blip r:embed=\"rImage\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>\
        <pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"360000\" cy=\"360000\"/></a:xfrm>\
        <a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>\
        </wp:inline></w:drawing></w:r>";
    let reference = |id: u32| {
        format!(
            "<w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><w:footnoteReference w:id=\"{id}\"/></w:r>"
        )
    };
    // 要挪的那一段带的东西；不带的时候包里也不留没人指的脚注和图。
    let note_in_moved = if footnote {
        reference(1)
    } else {
        String::new()
    };
    let image_in_moved = if picture { image } else { "" };
    let body = [
        "<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr><w:r><w:t>第一章　渡口</w:t></w:r></w:p>".to_string(),
        para(&run("清晨的渡口很安静，老船工把缆绳绕了三圈。")),
        para(&[run(MOVED), run("，灯塔建于光绪年间"), note_in_moved, run("，塔下画着一张图"), image_in_moved.to_string(), run("。")].concat()),
        // 这一段的注比要挪的那一段多：导出时认作它留在原处、另一段挪了过去。
        para(&[run("潮水记得每一条船"), reference(2), run("，孩子们跑过来"), reference(3), run("问今天有没有鱼"), reference(4), run("。")].concat()),
        para(&run("傍晚船队回来，码头上又热闹了一阵。")),
    ]
    .concat();
    let note = |id: i32, kind: &str, inner: &str| {
        let kind = match kind {
            "" => String::new(),
            kind => format!(" w:type=\"{kind}\""),
        };
        format!("<w:footnote{kind} w:id=\"{id}\"><w:p><w:r>{inner}</w:r></w:p></w:footnote>")
    };
    let footnotes = [
        note(-1, "separator", "<w:separator/>"),
        note(0, "continuationSeparator", "<w:continuationSeparator/>"),
    ]
    .into_iter()
    .chain((if footnote { 1 } else { 2 }..=4).map(|id| format!("<w:footnote w:id=\"{id}\"><w:p><w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><w:footnoteRef/></w:r>{}</w:p></w:footnote>", run("自拟的脚注。"))))
    .collect::<Vec<_>>()
    .concat();
    let styles = "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>\
        <w:style w:type=\"paragraph\" w:styleId=\"Heading1\"><w:name w:val=\"heading 1\"/><w:basedOn w:val=\"Normal\"/>\
        <w:pPr><w:outlineLvl w:val=\"0\"/></w:pPr></w:style>";
    let declaration = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
    let part =
        |root: &str, inner: &str| format!("{declaration}<{root} {NAMESPACES}>{inner}</{root}>");
    let png = match picture {
        true => "<Default Extension=\"png\" ContentType=\"image/png\"/>",
        false => "",
    };
    let types = format!(
        "{declaration}<Types xmlns=\"{PACKAGE}/content-types\">\
         <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
         <Default Extension=\"xml\" ContentType=\"application/xml\"/>{png}\
         <Override PartName=\"/word/document.xml\" ContentType=\"{WORD}.document.main+xml\"/>\
         <Override PartName=\"/word/styles.xml\" ContentType=\"{WORD}.styles+xml\"/>\
         <Override PartName=\"/word/footnotes.xml\" ContentType=\"{WORD}.footnotes+xml\"/></Types>"
    );
    let relations = |inner: String| {
        format!(
            "{declaration}<Relationships xmlns=\"{PACKAGE}/relationships\">{inner}</Relationships>"
        )
    };
    let relation = |id: &str, kind: &str, target: &str| {
        format!("<Relationship Id=\"{id}\" Type=\"{OFFICE}/{kind}\" Target=\"{target}\"/>")
    };
    let mut inside = vec![
        relation("rStyles", "styles", "styles.xml"),
        relation("rNotes", "footnotes", "footnotes.xml"),
    ];
    if picture {
        inside.push(relation("rImage", "image", "media/pixel.png"));
    }
    let mut files: Vec<(&str, Vec<u8>)> = vec![
        ("[Content_Types].xml", types.into_bytes()),
        (
            "_rels/.rels",
            relations(relation("rDoc", "officeDocument", "word/document.xml")).into_bytes(),
        ),
        (
            "word/_rels/document.xml.rels",
            relations(inside.concat()).into_bytes(),
        ),
        (
            "word/document.xml",
            part("w:document", &format!("<w:body>{body}</w:body>")).into_bytes(),
        ),
        ("word/styles.xml", part("w:styles", styles).into_bytes()),
        (
            "word/footnotes.xml",
            part("w:footnotes", &footnotes).into_bytes(),
        ),
    ];
    if picture {
        files.push(("word/media/pixel.png", PIXEL.to_vec()));
    }
    zip_of(files.iter().map(|(name, bytes)| (*name, &bytes[..])))
}

fn zip_of<'a>(files: impl Iterator<Item = (&'a str, &'a [u8])>) -> Outcome<Vec<u8>> {
    let failed = |_| "装不成包".to_string();
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        zip.start_file(name, SimpleFileOptions::default())
            .map_err(failed)?;
        zip.write_all(bytes).map_err(|_| "装不成包".to_string())?;
    }
    Ok(zip.finish().map_err(failed)?.into_inner())
}

/// 自拟稿：建议、批注、回复、编辑直接改的字；`moved` 时再把要挪的那一段挪到最后。
fn own_export(footnote: bool, picture: bool, moved: bool) -> Outcome<Vec<u8>> {
    let mut book = Book::open(own_draft(footnote, picture)?)?;
    book.suggest("安静", "清静")?;
    book.comment(
        "老船工",
        "请核实：前文写的是老船夫。",
        &["作者回复：两处都指同一个人。"],
    )?;
    book.comment("潮水记得每一条船", "这一句很好，保留。", &[])?;
    book.comment("光绪年间", "请核实年代。", &["作者回复：查过县志。"])?;
    book.comment("码头上又热闹", "请核实。", &[])?;
    book.edit("一阵", "好一阵")?;
    if moved {
        let from = book.find(MOVED)?;
        let paragraph = book.paragraphs.remove(from);
        let to = book.find("傍晚船队")? + 1;
        book.paragraphs.insert(to, paragraph);
    }
    book.export()
}

/// 公开样书：挑几段够长的正文，各放一种标记。
fn sample_export() -> Outcome<Vec<u8>> {
    let mut book = Book::open(SAMPLE.to_vec())?;
    let picked: Vec<String> = book
        .paragraphs
        .iter()
        .filter(|one| one.level == 0 && one.anchors.is_empty() && one.cell.is_none())
        .filter(|one| one.text.chars().count() >= 30 && !one.text.contains('\n'))
        .take(3)
        .map(|one| one.text.clone())
        .collect();
    let [one, two, three] = &picked[..] else {
        return Err("公开样书里够长的段落不到三段".into());
    };
    let head = |text: &str| text.chars().take(6).collect::<String>();
    book.comment(&head(one), "请核实这一处。", &["作者回复：已核实。"])?;
    book.suggest(&head(two), &format!("{}（改）", head(two)))?;
    book.comment(&head(three), "请核实这一处。", &[])?;
    book.export()
}

const SENT: [&str; 2] = ["zini.docx", "yangshu.docx"];

/// 测试机上先一份份试打开的清单，按这个先后：文件名和它里头有什么。对照稿一份只比前面多一样东西。
const DRAFTS: [(&str, &str); 7] = [
    ("zini-a.docx", "自拟稿原件，没经过导出"),
    ("zini-b.docx", "导出过，没有挪动段"),
    ("zini-c.docx", "有挪动段，段里没有脚注和图"),
    ("zini-d.docx", "挪动段只带脚注"),
    ("zini-e.docx", "挪动段只带图片"),
    (SENT[0], "挪动段带脚注和图"),
    (SENT[1], "公开样书导出"),
];
const LIST: &str = "drafts.tsv";

fn make(dir: &Path) -> Outcome<()> {
    fs::create_dir_all(dir).map_err(|error| format!("建不了出稿目录：{}", error.kind()))?;
    let mut names = DRAFTS.iter().map(|one| one.0).chain([LIST]);
    if names.any(|name| dir.join(name).exists()) {
        return Err("这个目录里已经有出稿，没有覆盖：批注编号每次都不一样，盖掉以后核对会全报成变了。下一步：换一个空目录。".into());
    }
    let files = [
        own_draft(true, true)?,
        own_export(true, true, false)?,
        own_export(false, false, true)?,
        own_export(true, false, true)?,
        own_export(false, true, true)?,
        own_export(true, true, true)?,
        sample_export()?,
    ];
    let mut list = String::new();
    for ((name, about), bytes) in DRAFTS.iter().zip(&files) {
        fs::write(dir.join(name), bytes)
            .map_err(|error| format!("写不了 {name}：{}", error.kind()))?;
        let _ = writeln!(list, "{name}\t{about}");
        let found = Snapshot::read(bytes)?;
        println!(
            "{name}（{about}）：批注 {}（其中回复 {}），修订 {}，脚注和尾注引用 {}，图片 {}",
            found.comments.len(),
            found
                .comments
                .iter()
                .filter(|one| one.parent.is_some())
                .count(),
            found.revisions.len(),
            found.notes,
            found.images
        );
    }
    fs::write(dir.join(LIST), list).map_err(|error| format!("写不了 {LIST}：{}", error.kind()))
}

// ---- 读一份 Word 里要核对的东西 ----

#[derive(Default)]
struct El {
    name: String,
    attrs: Vec<(String, String)>,
    kids: Vec<El>,
    text: String,
}

impl El {
    fn attr(&self, name: &str) -> Option<&str> {
        let found = self.attrs.iter().find(|one| one.0 == name);
        found.map(|one| &*one.1)
    }

    fn child(&self, name: &str) -> Option<&El> {
        self.kids.iter().find(|one| one.name == name)
    }

    fn each<'a>(&'a self, name: &str, found: &mut Vec<&'a El>) {
        for one in &self.kids {
            if one.name == name {
                found.push(one);
            }
            one.each(name, found);
        }
    }
}

/// 换了前缀写的文件也认得出。
fn usual_prefix(namespace: &str) -> Option<&'static str> {
    let ends = [
        ("wordprocessingml/2006/main", "w"),
        ("office/word/2010/wordml", "w14"),
        ("office/word/2012/wordml", "w15"),
        ("office/word/2016/wordml/cid", "w16cid"),
        ("markup-compatibility/2006", "mc"),
    ];
    let found = ends.iter().find(|one| namespace.ends_with(one.0));
    found.map(|one| one.1)
}

fn parse(text: &str) -> Outcome<El> {
    let bad = || "部件里的 XML 读不懂".to_string();
    let mut reader = Reader::from_str(text.trim_start_matches('\u{feff}'));
    let mut prefixes: HashMap<String, &'static str> = HashMap::new();
    let mut open = vec![El::default()];
    loop {
        let event = reader.read_event().map_err(|_| bad())?;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(tag) | Event::Empty(tag) => {
                let mut raw = Vec::new();
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| bad())?;
                    let value = attr
                        .normalized_value(XmlVersion::Implicit1_0)
                        .map_err(|_| bad())?;
                    let key = attr.key.as_ref();
                    match key.strip_prefix("xmlns:") {
                        Some(prefix) => {
                            if let Some(usual) = usual_prefix(&value) {
                                prefixes.insert(prefix.to_string(), usual);
                            }
                        }
                        None => raw.push((key.to_string(), value.into_owned())),
                    }
                }
                let rename = |name: &str| match name.split_once(':') {
                    Some((prefix, local)) => match prefixes.get(prefix) {
                        Some(usual) => format!("{usual}:{local}"),
                        None => name.to_string(),
                    },
                    None => name.to_string(),
                };
                let one = El {
                    name: rename(tag.name().as_ref()),
                    attrs: raw
                        .into_iter()
                        .map(|(key, value)| (rename(&key), value))
                        .collect(),
                    ..Default::default()
                };
                if empty {
                    open.last_mut().ok_or_else(bad)?.kids.push(one);
                } else if open.len() > 256 {
                    return Err(bad());
                } else {
                    open.push(one);
                }
            }
            Event::End(_) => {
                let one = open.pop().ok_or_else(bad)?;
                open.last_mut().ok_or_else(bad)?.kids.push(one);
            }
            Event::Text(part) => open
                .last_mut()
                .ok_or_else(bad)?
                .text
                .push_str(&part.xml10_content()),
            Event::GeneralRef(part) => {
                let one = match part.resolve_char_ref().map_err(|_| bad())? {
                    Some(one) => one.to_string(),
                    None => resolve_predefined_entity(&part)
                        .ok_or_else(bad)?
                        .to_string(),
                };
                open.last_mut().ok_or_else(bad)?.text.push_str(&one);
            }
            Event::DocType(_) => return Err(bad()),
            Event::Eof => break,
            _ => {}
        }
    }
    open.pop()
        .and_then(|mut root| root.kids.pop())
        .ok_or_else(bad)
}

struct Package(ZipArchive<Cursor<Vec<u8>>>);

impl Package {
    fn open(bytes: &[u8]) -> Outcome<Self> {
        let zip = ZipArchive::new(Cursor::new(bytes.to_vec()));
        zip.map(Self).map_err(|_| "不是 docx".to_string())
    }

    fn text(&mut self, name: &str) -> Outcome<Option<String>> {
        let Ok(file) = self.0.by_name(name) else {
            return Ok(None);
        };
        let mut text = String::new();
        let read = file.take(64 << 20).read_to_string(&mut text);
        read.map(|_| Some(text))
            .map_err(|_| "部件读不出来".to_string())
    }

    fn part(&mut self, name: &str) -> Outcome<Option<El>> {
        self.text(name)?.map(|text| parse(&text)).transpose()
    }

    /// 正文的关系表里这一种部件在哪儿；表里没有的按惯用的名字找。
    fn related(&mut self, kind: &str) -> Outcome<Option<El>> {
        let mut name = format!("word/{kind}.xml");
        if let Some(rels) = self.part("word/_rels/document.xml.rels")? {
            let of_kind = |one: &&El| {
                one.attr("Type")
                    .is_some_and(|it| it.ends_with(&format!("/{kind}")))
            };
            if let Some(target) = rels
                .kids
                .iter()
                .find(of_kind)
                .and_then(|one| one.attr("Target"))
            {
                name = match target.strip_prefix('/') {
                    Some(whole) => whole.to_string(),
                    None => format!("word/{target}"),
                };
            }
        }
        self.part(&name)
    }
}

#[derive(Debug, Default, Clone)]
struct Comment {
    id: String,
    para: Option<String>,
    durable: Option<String>,
    /// 回的那一条的 `paraId`。
    parent: Option<String>,
    author: String,
    text: String,
    start: bool,
    end: bool,
    reference: bool,
    anchored: String,
    /// 圈着的字在正文里、插入里还是删除里，按先后。
    inside: Vec<&'static str>,
    /// 起、止、引用三处在哪儿。
    at: [Option<Place>; 3],
}

/// 一处东西在哪儿。整篇的字连成一串，段与段之间是“¶”。
#[derive(Debug, Default, Clone)]
struct Place {
    /// 在这串字里从哪儿到哪儿。
    from: usize,
    to: usize,
    paragraph: usize,
    before: String,
    after: String,
}

impl Place {
    fn new(from: usize) -> Self {
        Self {
            from,
            to: from,
            ..Default::default()
        }
    }

    /// 走完整篇以后，取前后各十来个字。
    fn settle(&mut self, all: &[char]) {
        let (from, to) = (self.from.min(all.len()), self.to.min(all.len()));
        self.paragraph = all[..from].iter().filter(|one| **one == '¶').count();
        self.before = all[from.saturating_sub(12)..from].iter().collect();
        self.after = all[to..(to + 12).min(all.len())].iter().collect();
    }

    /// 前面或后面有一头对得上就是原地：紧挨着的一头改了字、段末打了字，都不算挪了。
    /// 挪到别处的，两头都对不上。
    fn near(&self, other: &Place) -> bool {
        self.before == other.before || self.after == other.after
    }

    fn say(&self) -> String {
        let count = self.before.chars().count();
        let before: String = self.before.chars().skip(count.saturating_sub(8)).collect();
        let after: String = self.after.chars().take(8).collect();
        format!("第{}段，前“{before}”后“{after}”", self.paragraph)
    }
}

impl Comment {
    /// 末尾的短号“〔37〕”。
    fn code(&self) -> Option<&str> {
        let inner = self.text.trim_end().strip_suffix('〕')?;
        let (_, code) = inner.rsplit_once('〔')?;
        (!code.is_empty() && code.bytes().all(|one| one.is_ascii_digit())).then_some(code)
    }

    fn body(&self) -> &str {
        match self.code() {
            Some(code) => {
                let whole = self.text.trim_end();
                &whole[..whole.len() - code.len() - "〔〕".len()]
            }
            None => &self.text,
        }
    }

    fn label(&self) -> String {
        match self.code() {
            Some(code) => format!("〔{code}〕"),
            None => format!("“{}”", short(&self.text)),
        }
    }
}

#[derive(Debug, Clone)]
struct Revision {
    kind: &'static str,
    author: String,
    date: String,
    text: String,
    at: Place,
}

/// 插入和移来是一头，删除和移走是另一头。
fn side(kind: &'static str) -> &'static str {
    match kind {
        "插入" | "移来" => "插入里",
        "删除" | "移走" => "删除里",
        other => other,
    }
}

#[derive(Default)]
struct Snapshot {
    comments: Vec<Comment>,
    revisions: Vec<Revision>,
    notes: usize,
    images: usize,
    export: Option<String>,
    /// 正文、脚注、尾注里有字的段：在哪个部件，字是什么（删掉的和插入的都算）。
    texts: Vec<(&'static str, String)>,
}

fn short(text: &str) -> String {
    let flat = text.replace(['\n', '\t', '|'], " ");
    match flat.chars().count() > 16 {
        true => format!("{}…", flat.chars().take(16).collect::<String>()),
        false => flat,
    }
}

fn revision_kind(name: &str) -> Option<&'static str> {
    Some(match name {
        "w:ins" => "插入",
        "w:del" => "删除",
        "w:moveFrom" => "移走",
        "w:moveTo" => "移来",
        _ => return None,
    })
}

#[derive(Default)]
struct Walk {
    found: Snapshot,
    /// 圈着字还没收尾的批注。
    open: HashSet<String>,
    /// 现在这一处修订，和它在 `revisions` 里的号。挨着的同一种、同一个人的算一处。
    within: Option<(&'static str, String, String)>,
    last: Option<usize>,
    paragraph: String,
    /// 正在读哪个部件，和这一段里的字（不含脚注号和图）。
    part: &'static str,
    typed: String,
    /// 整篇的字，记位置用。
    all: Vec<char>,
}

impl Walk {
    fn say(&mut self, words: &str) {
        self.paragraph.push_str(words);
        let from = self.all.len();
        self.all.extend(words.chars());
        let inside = self.within.as_ref().map_or("正文里", |one| side(one.0));
        for one in &mut self.found.comments {
            if self.open.contains(&one.id) {
                one.anchored.push_str(words);
                if one.inside.last() != Some(&inside) {
                    one.inside.push(inside);
                }
            }
        }
        let Some((kind, author, date)) = &self.within else {
            self.last = None;
            return;
        };
        if let Some(at) = self.last {
            let before = &mut self.found.revisions[at];
            if before.kind == *kind && before.author == *author {
                before.text.push_str(words);
                before.at.to = self.all.len();
                return;
            }
        }
        self.last = Some(self.found.revisions.len());
        self.found.revisions.push(Revision {
            kind,
            author: author.clone(),
            date: date.clone(),
            text: words.into(),
            at: Place {
                to: self.all.len(),
                ..Place::new(from)
            },
        });
    }

    /// 段里打出来的字。
    fn typed(&mut self, words: &str) {
        self.typed.push_str(words);
        self.say(words);
    }

    fn comment(&mut self, el: &El) -> Option<&mut Comment> {
        let id = el.attr("w:id")?;
        self.found.comments.iter_mut().find(|one| one.id == id)
    }

    /// 段落标记、格式这类没有字的修订，用段落开头几个字认。
    fn formal(&mut self, kind: &'static str, el: &El) {
        let text = format!("段“{}”", self.paragraph.chars().take(8).collect::<String>());
        let author = el.attr("w:author").unwrap_or_default().to_string();
        let date = el.attr("w:date").unwrap_or_default().to_string();
        self.found.revisions.push(Revision {
            kind,
            author,
            date,
            text,
            at: Place::new(self.all.len()),
        });
    }

    fn walk(&mut self, el: &El) {
        match el.name.as_str() {
            "w:p" => {
                self.paragraph.clear();
                self.last = None;
                let around = std::mem::take(&mut self.typed);
                self.all.push('¶');
                let start = self.all.len();
                el.kids.iter().for_each(|one| self.walk(one));
                let properties = el.child("w:pPr");
                let mark = properties.and_then(|one| one.child("w:rPr"));
                for one in mark.iter().flat_map(|one| &one.kids) {
                    match revision_kind(&one.name) {
                        Some("插入") => self.formal("段落标记插入", one),
                        Some("删除") => self.formal("段落标记删除", one),
                        Some("移走") => self.formal("段落标记移走", one),
                        Some(_) => self.formal("段落标记移来", one),
                        None => {}
                    }
                }
                if let Some(change) = properties.and_then(|one| one.child("w:pPrChange")) {
                    self.formal("段落格式", change);
                }
                self.last = None;
                let typed = std::mem::replace(&mut self.typed, around);
                if !typed.is_empty() {
                    self.found.texts.push((self.part, typed));
                }
                // 空段落不占位置：Word、WPS 常自己添一段、减一段。
                if self.all.len() == start {
                    self.all.pop();
                }
            }
            "w:pPr" => {}
            "w:rPr" => {
                if let Some(change) = el.child("w:rPrChange") {
                    self.formal("字的格式", change);
                }
            }
            name if revision_kind(name).is_some() => {
                let kind = revision_kind(name).unwrap_or_default();
                let author = el.attr("w:author").unwrap_or_default().to_string();
                let date = el.attr("w:date").unwrap_or_default().to_string();
                let outer = self.within.replace((kind, author, date));
                el.kids.iter().for_each(|one| self.walk(one));
                self.within = outer;
            }
            "w:t" | "w:delText" => self.typed(&el.text),
            "w:tab" => self.typed("\t"),
            "w:br" | "w:cr" => self.typed("\n"),
            "w:footnoteReference" | "w:endnoteReference" => {
                self.found.notes += 1;
                self.say("[注]");
            }
            "w:drawing" | "w:pict" | "w:object" => {
                self.found.images += 1;
                self.say("[图]");
            }
            "w:commentRangeStart" => {
                let here = Place::new(self.all.len());
                if let Some(one) = self.comment(el) {
                    one.start = true;
                    one.at[0] = Some(here);
                    let id = one.id.clone();
                    self.open.insert(id);
                }
            }
            "w:commentRangeEnd" => {
                let here = Place::new(self.all.len());
                if let Some(one) = self.comment(el) {
                    one.end = true;
                    one.at[1] = Some(here);
                    let id = one.id.clone();
                    self.open.remove(&id);
                }
            }
            "w:commentReference" => {
                let here = Place::new(self.all.len());
                if let Some(one) = self.comment(el) {
                    one.reference = true;
                    one.at[2] = Some(here);
                }
            }
            // 同一样东西的两种写法只数一种。
            "mc:AlternateContent" => {
                if let Some(one) = el.child("mc:Choice").or_else(|| el.child("mc:Fallback")) {
                    self.walk(one);
                }
            }
            _ => el.kids.iter().for_each(|one| self.walk(one)),
        }
    }
}

impl Snapshot {
    fn read(bytes: &[u8]) -> Outcome<Self> {
        let mut package = Package::open(bytes)?;
        let mut walk = Walk::default();
        let extended = package.related("commentsExtended")?;
        let ids = package.related("commentsIds")?;
        let by_para = |part: &Option<El>, key: &str, para: &Option<String>, want: &str| {
            let para = para.as_deref()?;
            let kids = part.iter().flat_map(|one| &one.kids);
            let mut same = kids.filter(|one| one.attr(key) == Some(para));
            same.find_map(|one| one.attr(want).map(str::to_string))
        };
        if let Some(comments) = package.related("comments")? {
            for one in comments.kids.iter().filter(|one| one.name == "w:comment") {
                let mut paragraphs = Vec::new();
                one.each("w:p", &mut paragraphs);
                let text = paragraphs.iter().map(|paragraph| {
                    let mut runs = Vec::new();
                    paragraph.each("w:t", &mut runs);
                    runs.iter().map(|one| &*one.text).collect::<String>()
                });
                let para = paragraphs
                    .last()
                    .and_then(|one| one.attr("w14:paraId"))
                    .map(str::to_string);
                walk.found.comments.push(Comment {
                    id: one.attr("w:id").unwrap_or_default().to_string(),
                    durable: by_para(&ids, "w16cid:paraId", &para, "w16cid:durableId"),
                    parent: by_para(&extended, "w15:paraId", &para, "w15:paraIdParent"),
                    para,
                    author: one.attr("w:author").unwrap_or_default().to_string(),
                    text: text.collect::<Vec<_>>().join("\n"),
                    ..Default::default()
                });
            }
        }
        let main = package.part("word/document.xml")?.ok_or("没有正文部件")?;
        walk.part = "正文";
        walk.walk(&main);
        for (kind, name) in [("footnotes", "脚注"), ("endnotes", "尾注")] {
            if let Some(part) = package.related(kind)? {
                walk.part = name;
                walk.open.clear();
                walk.walk(&part);
            }
        }
        if let Some(custom) = package.part("docProps/custom.xml")? {
            let mut properties = custom.kids.iter();
            walk.found.export = properties
                .find(|one| one.attr("name") == Some("AI7Export"))
                .and_then(|one| one.kids.first())
                .map(|one| one.text.clone());
        }
        let Walk { mut found, all, .. } = walk;
        let comments = found.comments.iter_mut();
        let places = comments.flat_map(|one| one.at.iter_mut().flatten());
        let revisions = found.revisions.iter_mut().map(|one| &mut one.at);
        places.chain(revisions).for_each(|one| one.settle(&all));
        Ok(found)
    }
}

// ---- 核对 ----

/// 表里的一行。
struct Row {
    name: &'static str,
    total: usize,
    kept: usize,
    changed: Vec<String>,
    lost: Vec<String>,
}

impl Row {
    fn new(name: &'static str) -> Self {
        Self {
            name,
            total: 0,
            kept: 0,
            changed: Vec::new(),
            lost: Vec::new(),
        }
    }

    fn one(&mut self, label: &str, before: &str, after: Option<&str>) {
        self.total += 1;
        match after {
            Some(after) if after == before => self.kept += 1,
            Some(after) => self.changed.push(format!("{label} {before}→{after}")),
            None => self.lost.push(format!("{label} {before}")),
        }
    }
}

struct Report {
    rows: Vec<Row>,
    /// 出稿时没有的批注、修订和段，各写种类和开头几个字。
    new_comments: Vec<String>,
    new_revisions: Vec<String>,
    new_texts: Vec<String>,
}

impl Report {
    fn row(&self, name: &str) -> &Row {
        let found = self.rows.iter().find(|one| one.name == name);
        found.expect("表里有这一行")
    }

    /// 这一份返回文件在表里的几行。
    fn lines(&self, file: &str) -> String {
        let mut out = String::new();
        for row in &self.rows {
            let mut detail = Vec::new();
            if !row.changed.is_empty() {
                detail.push(format!("变了：{}", row.changed.join("；")));
            }
            if !row.lost.is_empty() {
                detail.push(format!("丢了：{}", row.lost.join("；")));
            }
            let _ = writeln!(
                out,
                "| {file} | {} | {} | {} | {} | {} | {} |",
                row.name,
                row.total,
                row.kept,
                row.changed.len(),
                row.lost.len(),
                detail.join("。").replace(['\n', '|'], " ")
            );
        }
        for (name, found) in [
            ("多出来的批注", &self.new_comments),
            ("多出来的修订", &self.new_revisions),
            ("多出来的段", &self.new_texts),
        ] {
            let mut said = found.len().to_string();
            if !found.is_empty() {
                let list = found.join("；").replace(['\n', '|'], " ");
                let _ = write!(said, "：{list}");
            }
            let _ = writeln!(out, "| {file} | {name} | — | — | — | — | {said} |");
        }
        out
    }
}

const HEAD: &str = "| 返回的文件 | 项目 | 出稿 | 原样 | 变了 | 丢了 | 变成什么样、丢了哪些 |\n|---|---|---|---|---|---|---|\n";

/// 出稿的每一条各对上返回文件里的哪一条：短号、全文、去掉短号的文字、durableId、paraId。
/// 只有 `w:id` 相同不算，Word 常从 0 重新编号。
fn pair_comments(sent: &[Comment], back: &[Comment]) -> Vec<Option<usize>> {
    type Same = fn(&Comment, &Comment) -> bool;
    let ways: [Same; 5] = [
        |one, two| one.code().is_some() && one.code() == two.code(),
        |one, two| one.text == two.text,
        |one, two| one.body() == two.body(),
        |one, two| one.durable.is_some() && one.durable == two.durable,
        |one, two| one.para.is_some() && one.para == two.para,
    ];
    let mut found = vec![None; sent.len()];
    let mut used = vec![false; back.len()];
    for same in ways {
        for (at, one) in sent.iter().enumerate() {
            if found[at].is_some() {
                continue;
            }
            let free = (0..back.len()).find(|&two| !used[two] && same(one, &back[two]));
            if let Some(two) = free {
                used[two] = true;
                found[at] = Some(two);
            }
        }
    }
    found
}

fn anchor_of(comment: &Comment) -> String {
    let mark = |on: bool, name: &'static str| if on { name } else { "" };
    format!(
        "{}{}{}圈着“{}”",
        mark(comment.start, "起"),
        mark(comment.end, "止"),
        mark(comment.reference, "引用"),
        comment.anchored.replace('\n', " ")
    )
}

/// 标记齐不齐、圈着什么、在不在原处。
fn same_anchor(one: &Comment, two: &Comment) -> bool {
    let near = |(one, two): (&Option<Place>, &Option<Place>)| match (one, two) {
        (Some(one), Some(two)) => one.near(two),
        (one, two) => one.is_none() && two.is_none(),
    };
    anchor_of(one) == anchor_of(two)
        && one.inside == two.inside
        && one.at.iter().zip(&two.at).all(near)
}

/// 变了的锚点写成什么样：圈着什么，在哪儿。
fn whole_anchor(comment: &Comment) -> String {
    let place = comment.at.iter().flatten().next();
    format!(
        "{}（{}{}）",
        anchor_of(comment),
        place.map_or_else(String::new, |one| format!("{}，", one.say())),
        comment.inside.join("、")
    )
}

/// 两段字从不一样的地方往前几个字起各取一截，截短了也看得见差在哪儿。
fn difference(one: &str, two: &str) -> String {
    let same = one.chars().zip(two.chars()).take_while(|(a, b)| a == b);
    let from = same.count().saturating_sub(6);
    let cut = |text: &str| {
        let mut rest = text.chars().skip(from);
        let shown: String = rest.by_ref().take(16).collect();
        let head = if from > 0 { "…" } else { "" };
        let tail = if rest.next().is_some() { "…" } else { "" };
        format!("“{head}{}{tail}”", shown.replace(['\n', '\t', '|'], " "))
    };
    format!("{}→{}", cut(one), cut(two))
}

/// `few` 的字按先后都在 `many` 里。
fn within(few: &str, many: &str) -> bool {
    let mut rest = many.chars();
    few.chars().all(|one| rest.any(|two| two == one))
}

/// 两段字去掉一样的开头和结尾：一样的有几个字，中间各剩什么。
fn middles(one: &str, two: &str) -> (usize, String, String) {
    let (one, two): (Vec<char>, Vec<char>) = (one.chars().collect(), two.chars().collect());
    let head = one.iter().zip(&two).take_while(|(a, b)| a == b).count();
    let tails = one[head..].iter().rev().zip(two[head..].iter().rev());
    let tail = tails.take_while(|(a, b)| a == b).count();
    let cut = |all: &[char]| all[head..all.len() - tail].iter().collect();
    (head + tail, cut(&one), cut(&two))
}

/// 一字不差、先后也没变的各是哪一段：照先后能对上最多的一种对法。头尾一样的先认掉，
/// 几段字一模一样时，报得出是哪一段出的事。
fn in_order(sent: &[(&str, String)], back: &[(&str, String)]) -> Vec<Option<usize>> {
    let mut found = vec![None; sent.len()];
    let head = sent.iter().zip(back).take_while(|(a, b)| a == b).count();
    let tails = sent[head..].iter().rev().zip(back[head..].iter().rev());
    let tail = tails.take_while(|(a, b)| a == b).count();
    let (one, two) = (
        &sent[head..sent.len() - tail],
        &back[head..back.len() - tail],
    );
    // 从第几段、第几段往后最多对得上几段。
    let wide = two.len() + 1;
    let mut most = vec![0_u32; (one.len() + 1) * wide];
    for a in (0..one.len()).rev() {
        for b in (0..two.len()).rev() {
            most[a * wide + b] = match one[a] == two[b] {
                true => most[(a + 1) * wide + b + 1] + 1,
                false => most[(a + 1) * wide + b].max(most[a * wide + b + 1]),
            };
        }
    }
    let (mut a, mut b) = (0, 0);
    while a < one.len() && b < two.len() {
        if one[a] == two[b] {
            found[head + a] = Some(head + b);
            (a, b) = (a + 1, b + 1);
        } else if most[(a + 1) * wide + b] >= most[a * wide + b + 1] {
            a += 1;
        } else {
            b += 1;
        }
    }
    for (nth, one) in found[..head].iter_mut().enumerate() {
        *one = Some(nth);
    }
    for nth in 1..=tail {
        found[sent.len() - nth] = Some(back.len() - nth);
    }
    found
}

/// 逐段对字：先认一字不差的，剩下的认同一部件里头尾最像的一段。只多了字、换了先后算变了，少了字算丢了。
/// 返回多出来的段。
fn compare_texts(
    row: &mut Row,
    sent: &[(&'static str, String)],
    back: &[(&'static str, String)],
) -> Vec<String> {
    let label = |all: &[(&str, String)], at: usize| {
        let nth = all[..=at].iter().filter(|one| one.0 == all[at].0).count();
        format!("{}第{nth}段", all[at].0)
    };
    let mut pairs = in_order(sent, back);
    let mut used = vec![false; back.len()];
    for two in pairs.iter().flatten() {
        used[*two] = true;
    }
    row.total = sent.len();
    row.kept = pairs.iter().flatten().count();
    // 换了先后的一字不差的，比头尾像的先认。
    let same =
        |used: &[bool], at: usize| (0..back.len()).find(|&b| !used[b] && sent[at] == back[b]);
    let mut twins = vec![None; sent.len()];
    for at in 0..sent.len() {
        if pairs[at].is_none()
            && let Some(two) = same(&used, at)
        {
            used[two] = true;
            twins[at] = Some(two);
        }
    }
    for (at, (part, text)) in sent.iter().enumerate() {
        if pairs[at].is_some() {
            continue;
        }
        let name = label(sent, at);
        let near = || {
            (0..back.len())
                .filter(|&two| !used[two] && back[two].0 == *part)
                .map(|two| (middles(text, &back[two].1), two))
                .filter(|(found, _)| found.0 > 0)
                .max_by_key(|(found, two)| (found.0, std::cmp::Reverse(*two)))
        };
        let twin = twins[at].map(|two| ((0, String::new(), String::new()), two));
        let Some(((_, gone, came), two)) = twin.or_else(near) else {
            row.lost.push(format!("{name}整段“{}”", short(text)));
            continue;
        };
        used[two] = true;
        // 和已经对上的比，前后颠倒了没有。
        let mut others = pairs.iter().enumerate();
        let moved = others.any(|(a, b)| b.is_some_and(|b| (a < at) != (b < two)));
        let moved = match moved {
            true => format!("，换到了{}的位置", label(back, two)),
            false => {
                pairs[at] = Some(two);
                String::new()
            }
        };
        if twins[at].is_some() && moved.is_empty() {
            row.kept += 1;
        } else if twins[at].is_some() {
            row.changed.push(format!("{name}“{}”{moved}", short(text)));
        } else if within(&gone, &came) {
            // 多出来的字：中间剩下的里头去掉原来有的。
            let mut old = gone.chars().peekable();
            let added: String = came
                .chars()
                .filter(|one| old.next_if_eq(one).is_none())
                .collect();
            row.changed
                .push(format!("{name}多了“{}”{moved}", short(&added)));
        } else {
            let differs = difference(text, &back[two].1);
            row.lost.push(format!("{name}丢了字 {differs}{moved}"));
        }
    }
    let extra = (0..back.len()).filter(|&two| !used[two]);
    extra
        .map(|two| format!("{}“{}”", label(back, two), short(&back[two].1)))
        .collect()
}

fn compare(sent: &Snapshot, back: &Snapshot) -> Report {
    let mut rows: [Row; 12] = [
        "批注 w:id",
        "批注 paraId",
        "批注 durableId",
        "批注短号",
        "批注署名和文字",
        "批注锚点",
        "回复关系",
        "修订",
        "脚注和尾注引用",
        "图片",
        "导出号",
        "正文和脚注的字",
    ]
    .map(Row::new);
    let [
        id,
        para,
        durable,
        code,
        words,
        anchor,
        reply,
        revision,
        notes,
        images,
        export,
        texts,
    ] = &mut rows;
    // 返回文件里出稿时没有的署名可能是试的人的账号名，不打印。
    let known: HashSet<&str> = sent
        .comments
        .iter()
        .map(|one| &*one.author)
        .chain(sent.revisions.iter().map(|one| &*one.author))
        .collect();
    let by = |author: &str| match known.contains(author) {
        true => author.to_string(),
        false => "另一个署名".to_string(),
    };

    let pairs = pair_comments(&sent.comments, &back.comments);
    for (one, pair) in sent.comments.iter().zip(&pairs) {
        let two = pair.map(|at| &back.comments[at]);
        let label = one.label();
        id.one(&label, &one.id, two.map(|two| &*two.id));
        for (row, before, after) in [
            (
                &mut *para,
                &one.para,
                two.and_then(|two| two.para.as_deref()),
            ),
            (
                &mut *durable,
                &one.durable,
                two.and_then(|two| two.durable.as_deref()),
            ),
        ] {
            if let Some(before) = before {
                row.one(&label, before, after);
            }
        }
        if let Some(before) = one.code() {
            code.one(&label, before, two.and_then(Comment::code));
        }
        let said =
            |comment: &Comment| format!("{}：{}", by(&comment.author), short(comment.body()));
        // 比整段文字，不比截短给人看的那几个字。
        words.total += 1;
        match two {
            Some(two) if two.author == one.author && two.body() == one.body() => words.kept += 1,
            Some(two) => words
                .changed
                .push(format!("{label} {}→{}", said(one), said(two))),
            None => words.lost.push(format!("{label} {}", said(one))),
        }
        anchor.total += 1;
        match two {
            Some(two) if same_anchor(one, two) => anchor.kept += 1,
            Some(two) => anchor.changed.push(format!(
                "{label} {}→{}",
                whole_anchor(one),
                whole_anchor(two)
            )),
            None => anchor.lost.push(format!("{label} {}", whole_anchor(one))),
        }
        if let Some(parent) = &one.parent {
            let above = sent
                .comments
                .iter()
                .position(|it| it.para.as_ref() == Some(parent));
            let expected = above
                .and_then(|at| pairs[at])
                .and_then(|at| back.comments[at].para.as_ref());
            reply.total += 1;
            match two.and_then(|two| two.parent.as_ref()) {
                Some(found) if Some(found) == expected => reply.kept += 1,
                Some(_) => reply.changed.push(format!("{label} 挂到了别的批注上")),
                None if two.is_none() => reply.lost.push(format!("{label} 整条不见了")),
                None => reply.lost.push(format!("{label} 不再是回复")),
            }
        }
    }

    // 先认原地原样的，再认挪了地方的；字改过的最后按种类、署名和位置认。
    let mut used = vec![false; back.revisions.len()];
    let mut found: Vec<Option<usize>> = vec![None; sent.revisions.len()];
    type Same = fn(&Revision, &Revision) -> bool;
    let ways: [Same; 7] = [
        |one, two| {
            (one.kind, &one.text, &one.author) == (two.kind, &two.text, &two.author)
                && one.at.near(&two.at)
        },
        |one, two| (one.kind, &one.text) == (two.kind, &two.text) && one.at.near(&two.at),
        |one, two| one.text == two.text && side(one.kind) == side(two.kind) && one.at.near(&two.at),
        |one, two| (one.kind, &one.text, &one.author) == (two.kind, &two.text, &two.author),
        |one, two| (one.kind, &one.text) == (two.kind, &two.text),
        |one, two| one.text == two.text,
        |one, two| {
            side(one.kind) == side(two.kind) && one.author == two.author && one.at.near(&two.at)
        },
    ];
    for same in ways {
        for (at, one) in sent.revisions.iter().enumerate() {
            if found[at].is_none() {
                let free = (0..back.revisions.len())
                    .find(|&two| !used[two] && same(one, &back.revisions[two]));
                if let Some(two) = free {
                    used[two] = true;
                    found[at] = Some(two);
                }
            }
        }
    }
    for (one, pair) in sent.revisions.iter().zip(&found) {
        let label = format!("{}“{}”", one.kind, short(&one.text));
        revision.total += 1;
        let Some(two) = pair.map(|at| &back.revisions[at]) else {
            revision.lost.push(label);
            continue;
        };
        let mut differs = Vec::new();
        if two.text != one.text {
            differs.push(format!("字 {}", difference(&one.text, &two.text)));
        }
        if !one.at.near(&two.at) || side(one.kind) != side(two.kind) {
            differs.push(format!("位置 {}→{}", one.at.say(), two.at.say()));
        }
        if two.kind != one.kind {
            differs.push(format!("种类→{}", two.kind));
        }
        if two.author != one.author {
            differs.push(format!("署名 {}→{}", one.author, by(&two.author)));
        }
        if two.date != one.date {
            differs.push(format!("时间 {}→{}", one.date, two.date));
        }
        match differs.is_empty() {
            true => revision.kept += 1,
            false => revision
                .changed
                .push(format!("{label} {}", differs.join("，"))),
        }
    }

    for (row, before, after) in [
        (notes, sent.notes, back.notes),
        (images, sent.images, back.images),
    ] {
        row.total = before;
        row.kept = before.min(after);
        if after < before {
            row.lost = vec!["一处".to_string(); before - after];
        }
        if after > before {
            row.changed.push(format!("多了 {} 处", after - before));
        }
    }
    if let Some(before) = &sent.export {
        export.one("", before, back.export.as_deref());
    }
    let new_texts = compare_texts(texts, &sent.texts, &back.texts);
    let paired: HashSet<usize> = pairs.iter().flatten().copied().collect();
    let new_comments = back.comments.iter().enumerate();
    let new_comments = new_comments
        .filter(|(at, _)| !paired.contains(at))
        .map(|(_, one)| format!("{}：{}", by(&one.author), short(one.body())));
    let new_revisions = back.revisions.iter().zip(&used);
    let new_revisions = new_revisions
        .filter(|(_, used)| !**used)
        .map(|(one, _)| format!("{}（{}）“{}”", one.kind, by(&one.author), short(&one.text)));
    Report {
        new_comments: new_comments.collect(),
        new_revisions: new_revisions.collect(),
        new_texts,
        rows: rows.into(),
    }
}

/// `files` 两个一对：出稿、返回的文件。
fn check(files: &[&str]) -> Outcome<String> {
    let mut table = String::from(HEAD);
    for [sent, back] in files.as_chunks::<2>().0 {
        let (sent, back) = (Path::new(sent), Path::new(back));
        let (before, after) = (read(sent)?, read(back)?);
        let name = name_of(back);
        // 没有真的存过盘的文件，核对出来样样都在，不能算数。
        if before == after {
            let _ = writeln!(
                table,
                "| {name} | 无效：和出稿一个字节不差，没有真的被存过 | — | — | — | — | — |"
            );
            continue;
        }
        let one = Snapshot::read(&before).map_err(|why| format!("{}：{why}", name_of(sent)))?;
        match Snapshot::read(&after) {
            Ok(two) => table.push_str(&compare(&one, &two).lines(&name)),
            Err(why) => {
                let _ = writeln!(table, "| {name} | 读不了：{why} | — | — | — | — | — |");
            }
        }
    }
    Ok(table)
}

// ---- 补试文件 ----

fn what(one: ImportWhat) -> &'static str {
    use ImportWhat::*;
    match one {
        InlineFormat => "行内格式",
        Footnotes => "脚注尾注",
        Tables => "表格",
        Images => "图片",
        TextBoxes => "文本框",
        Formulas => "公式",
        Fields => "域",
        Links => "链接",
        Bookmarks => "书签",
        ContentControls => "内容控件",
        Numbering => "自动编号",
        Ruby => "注音",
        Tabs => "制表符",
        CombinedCharacters => "拆开写的字",
        HeadersAndFooters => "页眉页脚",
        Sections => "分节",
        EmbeddedFiles => "嵌入文件",
        ForeignParts => "外来内容块",
        FormatRevisions => "格式修订",
        StructureRevisions => "移动合并删段修订",
        HiddenText => "隐藏文字",
        LongParagraphs => "超长段落",
        OldFormat => "旧版格式转换不了的",
    }
}

/// Mendeley 引文两种写法：旧插件的域，新插件的内容控件。
fn citations(docx: &[u8]) -> Outcome<(usize, usize)> {
    let mut package = Package::open(docx)?;
    let (mut fields, mut controls) = (0, 0);
    for name in [
        "word/document.xml",
        "word/footnotes.xml",
        "word/endnotes.xml",
    ] {
        let Some(part) = package.part(name)? else {
            continue;
        };
        let mut instructions = Vec::new();
        part.each("w:instrText", &mut instructions);
        let all: String = instructions.iter().map(|one| &*one.text).collect();
        fields += all.matches("ADDIN CSL_CITATION").count();
        let mut tags = Vec::new();
        part.each("w:tag", &mut tags);
        let mendeley = |one: &&&El| {
            one.attr("w:val")
                .is_some_and(|it| it.starts_with("MENDELEY_CITATION"))
        };
        controls += tags.iter().filter(mendeley).count();
    }
    Ok((fields, controls))
}

fn probe(file: &Path) -> Outcome<()> {
    let bytes = read(file)?;
    let preview =
        import::open("补试", &bytes).map_err(|why| format!("AI7 读不了这份文件：{why:?}"))?;
    let summary = preview.summary(ImportId::random());
    println!("| 项目 | 读出 |\n|---|---|");
    println!(
        "| 旧版 .doc 转换 | {} |",
        if summary.converted { "是" } else { "否" }
    );
    for (name, count) in [
        ("章", summary.chapters),
        ("段", summary.paragraphs),
        ("字", summary.characters),
        ("修订", summary.revisions),
        ("批注", summary.comments),
        ("要看一眼的地方", summary.issues),
    ] {
        println!("| {name} | {count} |");
    }
    for item in &summary.items {
        println!("| {}（{:?}） | {} |", what(item.what), item.how, item.count);
    }
    let (fields, controls) = citations(preview.converted().unwrap_or(&bytes))?;
    println!("| Mendeley 引文域 | {fields} |\n| Mendeley 引文内容控件 | {controls} |");
    Ok(())
}

// ---- 自测 ----

/// 把一个部件改掉（给 `None` 就删掉），别的照抄。
fn tamper(bytes: &[u8], part: &str, change: impl Fn(&str) -> Option<String>) -> Outcome<Vec<u8>> {
    let mut package = Package::open(bytes)?;
    let mut files = Vec::new();
    for nth in 0..package.0.len() {
        let mut file = package.0.by_index(nth).map_err(|_| "读不出部件")?;
        let name = file.name().map_err(|_| "读不出部件")?.into_owned();
        let mut content = Vec::new();
        file.read_to_end(&mut content).map_err(|_| "读不出部件")?;
        if name == part {
            let text = String::from_utf8(content).map_err(|_| "部件不是文字")?;
            let Some(changed) = change(&text) else {
                continue;
            };
            assert_ne!(changed, text, "自测没有改到 {part}");
            content = changed.into_bytes();
        }
        files.push((name, content));
    }
    zip_of(files.iter().map(|(name, content)| (&**name, &content[..])))
}

/// 去掉头一个 `open` 开始的那一对标签，里面的字留着。
fn unwrap_first(text: &str, open: &str, close: &str) -> String {
    let Some(start) = text.find(open) else {
        return text.to_string();
    };
    let inner = start + text[start..].find('>').unwrap_or(0) + 1;
    let end = inner + text[inner..].find(close).unwrap_or(0);
    [
        &text[..start],
        &text[inner..end],
        &text[end + close.len()..],
    ]
    .concat()
}

/// 表里只有 `off` 列出的行不是原样，各变了几条、丢了几条；多出来的批注和修订各几条。
fn expect(report: &Report, what: &str, off: &[(&str, usize, usize)], new: (usize, usize)) {
    for row in &report.rows {
        let (changed, lost) = off
            .iter()
            .find(|one| one.0 == row.name)
            .map_or((0, 0), |one| (one.1, one.2));
        assert_eq!(
            (row.kept, row.changed.len(), row.lost.len()),
            (row.total - changed - lost, changed, lost),
            "{what}：{}。{}",
            row.name,
            report.lines("试")
        );
    }
    let shown = report.lines("试");
    for (name, count) in [
        ("多出来的批注", new.0),
        ("多出来的修订", new.1),
        ("多出来的段", 0),
    ] {
        let line = format!("| {name} | — | — | — | — | {count}");
        assert!(shown.contains(&line), "{what}：{shown}");
    }
}

/// 去掉头一段从 `from` 到 `to` 的字（两头都算），返回剩下的和去掉的。
fn cut(text: &str, from: &str, to: &str) -> (String, String) {
    let start = text.find(from).expect("自测找不到开头");
    let end = start + text[start..].find(to).expect("自测找不到结尾") + to.len();
    let rest = [&text[..start], &text[end..]].concat();
    (rest, text[start..end].to_string())
}

/// 把 `from` 以后头一处 `old` 换掉。
fn replace_after(text: &str, from: &str, old: &str, new: &str) -> String {
    let start = text.find(from).expect("自测找不到开头");
    [&text[..start], &text[start..].replacen(old, new, 1)].concat()
}

/// 按表里的每一行各改一份，看报得对不对。
fn self_test_changes(bytes: &[u8], sent: &Snapshot) -> Outcome<()> {
    const BODY: &str = "word/document.xml";
    const COMMENTS: &str = "word/comments.xml";
    const EXTENDED: &str = "word/commentsExtended.xml";
    let against = |changed: Vec<u8>| -> Outcome<(Report, String)> {
        let report = compare(sent, &Snapshot::read(&changed)?);
        let shown = report.lines("试");
        Ok((report, shown))
    };
    let one =
        |part: &str, change: &dyn Fn(&str) -> Option<String>| against(tamper(bytes, part, change)?);
    let starts = |words: &str| {
        let found = sent.comments.iter().find(|one| one.text.starts_with(words));
        found.expect("自拟稿里有这条批注")
    };
    let kept = starts("这一句很好");
    let para = kept.para.clone().unwrap_or_default();

    let mut renamed = bytes.to_vec();
    for part in [COMMENTS, EXTENDED, "word/commentsIds.xml"] {
        renamed = tamper(&renamed, part, |text| {
            Some(text.replace(&format!("paraId=\"{para}\""), "paraId=\"0BADCAFE\""))
        })?;
    }
    let (report, _) = against(renamed)?;
    expect(&report, "paraId 改掉", &[("批注 paraId", 1, 0)], (0, 0));

    let (report, _) = one(COMMENTS, &|text| {
        Some(text.replace(&format!(" w14:paraId=\"{para}\""), ""))
    })?;
    let off = [("批注 paraId", 0, 1), ("批注 durableId", 0, 1)];
    expect(&report, "paraId 去掉", &off, (0, 0));

    let gone = &starts("请核实。").id;
    let changed = tamper(bytes, COMMENTS, |text| {
        let from = format!("<w:comment w:id=\"{gone}\"");
        Some(cut(text, &from, "</w:comment>").0)
    })?;
    let changed = tamper(&changed, BODY, |text| {
        let mut out = text.to_string();
        for marker in [
            format!("<w:commentRangeStart w:id=\"{gone}\"/>"),
            format!("<w:commentRangeEnd w:id=\"{gone}\"/>"),
            format!("<w:r><w:commentReference w:id=\"{gone}\"/></w:r>"),
        ] {
            out = out.replace(&marker, "");
        }
        Some(out)
    })?;
    let (report, _) = against(changed)?;
    let off = [
        "批注 w:id",
        "批注 paraId",
        "批注 durableId",
        "批注短号",
        "批注署名和文字",
        "批注锚点",
    ]
    .map(|name| (name, 0, 1));
    expect(&report, "整条批注删掉", &off, (0, 0));

    let (report, shown) = one(BODY, &|text| Some(text.replace(">清静<", ">寂静<")))?;
    let off = [("修订", 1, 0), ("正文和脚注的字", 0, 1)];
    expect(&report, "修订改字", &off, (0, 0));
    assert!(shown.contains("“清静”→“寂静”"), "{shown}");

    let (report, shown) = one(BODY, &|text| {
        Some(replace_after(text, "<w:ins ", "T07:59:50Z", "T09:00:00Z"))
    })?;
    expect(&report, "修订改时间", &[("修订", 1, 0)], (0, 0));
    assert!(shown.contains("T09:00:00Z"), "{shown}");

    let (report, shown) = one(BODY, &|text| Some(text.replace(">老船工<", ">老船<")))?;
    let off = [("批注锚点", 2, 0), ("正文和脚注的字", 0, 1)];
    expect(&report, "圈着的字变短", &off, (0, 0));
    assert!(shown.contains("圈着“老船”"), "{shown}");

    let (report, shown) = one(BODY, &|text| {
        Some(cut(text, "<w:r><w:drawing>", "</w:drawing></w:r>").0)
    })?;
    let off = [("修订", 1, 0), ("图片", 0, 1)];
    expect(&report, "删除修订里少一张图", &off, (0, 0));
    assert!(shown.contains("[图]"), "{shown}");

    let (report, _) = one("docProps/custom.xml", &|_| None)?;
    expect(&report, "导出号去掉", &[("导出号", 0, 1)], (0, 0));

    let (report, _) = one(EXTENDED, &|text| {
        let above = starts("请核实：").para.clone().unwrap_or_default();
        Some(text.replace(
            &format!("paraIdParent=\"{above}\""),
            &format!("paraIdParent=\"{para}\""),
        ))
    })?;
    expect(&report, "回复改挂", &[("回复关系", 1, 0)], (0, 0));

    let (report, shown) = one(COMMENTS, &|text| {
        let from = format!("w:id=\"{}\"", kept.id);
        Some(replace_after(text, &from, "编辑", "某位用户"))
    })?;
    expect(&report, "批注改署名", &[("批注署名和文字", 1, 0)], (0, 0));
    assert!(
        shown.contains("另一个署名") && !shown.contains("某位用户"),
        "{shown}"
    );

    let code = kept.code().unwrap_or_default();
    let (report, shown) = one(COMMENTS, &|text| {
        Some(text.replace(&format!("〔{code}〕"), "〔99〕"))
    })?;
    expect(&report, "短号改掉", &[("批注短号", 1, 0)], (0, 0));
    assert!(shown.contains(&format!("{code}→99")), "{shown}");

    // 照“改一处再存”做：段末带修订打字，给第一条批注加一条回复。别的都得是原样。
    let changed = tamper(bytes, COMMENTS, |text| {
        let reply = "<w:comment w:id=\"999\" w:author=\"某位用户\"><w:p><w:r><w:t>试回复</w:t></w:r></w:p></w:comment></w:comments>";
        Some(text.replace("</w:comments>", reply))
    })?;
    let changed = tamper(&changed, BODY, |text| {
        let text = text.replace(">老船工<", "><");
        let text = text.replacen(
            "<w:t xml:space=\"preserve\"><",
            "<w:t xml:space=\"preserve\">老船工<",
            1,
        );
        let text = text.replacen(
            "<w:commentRangeStart ",
            "<w:commentRangeStart w:id=\"999\"/><w:commentRangeStart ",
            1,
        );
        let text = text.replacen(
            "把缆绳绕了三圈。</w:t></w:r>",
            "把缆绳绕了三圈。</w:t></w:r><w:commentRangeEnd w:id=\"999\"/><w:r><w:commentReference w:id=\"999\"/></w:r><w:ins w:id=\"998\" w:author=\"某位用户\"><w:r><w:t>（试改）</w:t></w:r></w:ins>",
            1,
        );
        Some(text)
    })?;
    let (report, shown) = against(changed)?;
    expect(&report, "改一处再存", &[("正文和脚注的字", 1, 0)], (1, 1));
    assert!(shown.contains("正文第2段多了“（试改）”"), "{shown}");
    for words in ["另一个署名：试回复", "插入（另一个署名）“（试改）”"] {
        assert!(shown.contains(words), "{shown}");
    }
    assert!(!shown.contains("某位用户"), "{shown}");

    // 没开修订就打了字，也不能把旁边的东西说成挪了。
    let (report, _) = one(BODY, &|text| {
        Some(text.replace("三圈。<", "三圈。（试改）<"))
    })?;
    expect(&report, "段末直接打字", &[("正文和脚注的字", 1, 0)], (0, 0));

    // 两条批注从新位置的“光绪年间”搬到原位置已删掉的那一份，圈着的字一样。
    let moved = [starts("请核实年代"), starts("作者回复：查过")].map(|one| one.id.clone());
    let (report, shown) = one(BODY, &|text| {
        let mut out = text.to_string();
        let (mut before, mut after) = (String::new(), String::new());
        for id in &moved {
            let start = format!("<w:commentRangeStart w:id=\"{id}\"/>");
            let end = format!("<w:commentRangeEnd w:id=\"{id}\"/>");
            let reference = format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>");
            out = out
                .replace(&start, "")
                .replace(&end, "")
                .replace(&reference, "");
            before += &start;
            after += &format!("{end}{reference}");
        }
        let run = |words: &str| format!("<w:r><w:delText>{words}</w:delText></w:r>");
        Some(out.replace(
            "<w:r><w:delText xml:space=\"preserve\">，灯塔建于光绪年间</w:delText></w:r>",
            &[run("，灯塔建于"), before, run("光绪年间"), after].concat(),
        ))
    })?;
    expect(
        &report,
        "批注挪到删掉的那一份上",
        &[("批注锚点", 2, 0)],
        (0, 0),
    );
    assert!(
        shown.contains("插入里") && shown.contains("删除里"),
        "{shown}"
    );

    // 插入的“好”从最后一段搬到第二段末尾。
    let (report, shown) = one(BODY, &|text| {
        let (rest, whole) = cut(text, "<w:ins w:id=\"9\" ", "</w:ins>");
        assert!(whole.contains(">好<"), "{whole}");
        Some(rest.replacen(
            "把缆绳绕了三圈。</w:t></w:r>",
            &format!("把缆绳绕了三圈。</w:t></w:r>{whole}"),
            1,
        ))
    })?;
    // “好”搬走的那一段丢了字，搬到的那一段多了字。
    let off = [("修订", 1, 0), ("正文和脚注的字", 1, 1)];
    expect(&report, "修订挪了地方", &off, (0, 0));
    assert!(
        shown.contains("位置") && shown.contains("三圈。"),
        "{shown}"
    );

    // 只搬走批注的引用标记：起止和圈着的字都没动。
    let reference = format!("<w:r><w:commentReference w:id=\"{}\"/></w:r>", kept.id);
    let (report, _) = one(BODY, &|text| {
        let out = text.replacen(&reference, "", 1);
        Some(out.replacen(
            "把缆绳绕了三圈。</w:t></w:r>",
            &format!("把缆绳绕了三圈。</w:t></w:r>{reference}"),
            1,
        ))
    })?;
    expect(&report, "引用标记搬走", &[("批注锚点", 1, 0)], (0, 0));

    // 删掉一条回复，连它的标记。
    let answer = &starts("作者回复：两处").id;
    let changed = tamper(bytes, COMMENTS, |text| {
        let from = format!("<w:comment w:id=\"{answer}\"");
        Some(cut(text, &from, "</w:comment>").0)
    })?;
    let changed = tamper(&changed, BODY, |text| {
        let mut out = text.to_string();
        for marker in [
            format!("<w:commentRangeStart w:id=\"{answer}\"/>"),
            format!("<w:commentRangeEnd w:id=\"{answer}\"/>"),
            format!("<w:r><w:commentReference w:id=\"{answer}\"/></w:r>"),
        ] {
            out = out.replace(&marker, "");
        }
        Some(out)
    })?;
    let (report, shown) = against(changed)?;
    let off = [
        "批注 w:id",
        "批注 paraId",
        "批注 durableId",
        "批注短号",
        "批注署名和文字",
        "批注锚点",
        "回复关系",
    ]
    .map(|name| (name, 0, 1));
    expect(&report, "删掉一条回复", &off, (0, 0));
    assert!(shown.contains("整条不见了"), "{shown}");

    // 段落标记上的修订去掉一处。
    let (report, shown) = one(BODY, &|text| {
        let from = "<w:pPr><w:rPr><w:del ";
        let start = text.find(from).expect("自测找不到段落标记的修订");
        let mark = start + "<w:pPr><w:rPr>".len();
        let end = mark + text[mark..].find("/>").expect("自测找不到结尾") + "/>".len();
        Some([&text[..mark], &text[end..]].concat())
    })?;
    expect(&report, "段落标记的修订去掉", &[("修订", 0, 1)], (0, 0));
    assert!(shown.contains("段落标记删除"), "{shown}");

    let (report, shown) = one(BODY, &|text| {
        let (_, whole) = cut(text, "<w:ins w:id=\"9\" ", "</w:ins>");
        let moved = whole
            .replace("<w:ins ", "<w:moveTo ")
            .replace("</w:ins>", "</w:moveTo>");
        Some(text.replace(&whole, &moved))
    })?;
    expect(&report, "插入改成移动", &[("修订", 1, 0)], (0, 0));
    assert!(shown.contains("种类→移来"), "{shown}");

    let export = sent.export.as_deref().unwrap_or_default();
    let (report, _) = one("docProps/custom.xml", &|text| {
        Some(text.replace(export, "0000"))
    })?;
    expect(&report, "导出号改值", &[("导出号", 1, 0)], (0, 0));

    // 脚注号和图各多出一处。
    for (row, from, to) in [
        (
            "脚注和尾注引用",
            "<w:footnoteReference w:id=\"2\"/>",
            "</w:r>",
        ),
        ("图片", "<w:drawing>", "</w:drawing>"),
    ] {
        let (report, _) = one(BODY, &|text| {
            let (_, whole) = cut(text, from, if from == "<w:drawing>" { to } else { from });
            Some(text.replacen(&whole, &whole.repeat(2), 1))
        })?;
        assert_eq!(
            report.row(row).changed,
            ["多了 1 处"],
            "{}",
            report.lines("试")
        );
        let words = report.row("正文和脚注的字");
        assert_eq!(words.kept, words.total, "{}", report.lines("试"));
    }

    let (report, shown) = one("word/footnotes.xml", &|text| {
        Some(replace_after(
            text,
            "<w:footnote w:id=\"3\"",
            "自拟的脚注。",
            "自拟脚注。",
        ))
    })?;
    expect(&report, "脚注丢字", &[("正文和脚注的字", 0, 1)], (0, 0));
    assert!(shown.contains("脚注第4段丢了字"), "{shown}");

    let (report, shown) = one(BODY, &|text| {
        Some(text.replace("<w:t>第一章　渡口</w:t>", ""))
    })?;
    expect(&report, "整段字没了", &[("正文和脚注的字", 0, 1)], (0, 0));
    assert!(shown.contains("正文第1段整段“第一章"), "{shown}");

    self_test_paragraphs(&against, bytes)
}

/// 段多了、少了、换了先后，各改一份看报得对不对。
fn self_test_paragraphs(
    against: &dyn Fn(Vec<u8>) -> Outcome<(Report, String)>,
    bytes: &[u8],
) -> Outcome<()> {
    let row = "正文和脚注的字";
    let one = |change: &dyn Fn(&str) -> String| {
        against(tamper(bytes, "word/document.xml", |text| {
            Some(change(text))
        })?)
    };
    // 头一段和第二段之间。
    let after_first = |text: &str, new: &str| text.replacen("</w:p>", &format!("</w:p>{new}"), 1);
    let new = "<w:p><w:r><w:t>多出来的一段，原来没有。</w:t></w:r></w:p>";

    let (report, shown) = one(&|text| after_first(text, new))?;
    let words = report.row(row);
    assert_eq!(words.kept, words.total, "后面几段只是往后错了一段：{shown}");
    let line = "| 多出来的段 | — | — | — | — | 1：正文第2段“多出来的一段，原来没有。” |";
    assert!(shown.contains(line), "{shown}");

    // 和原来一模一样的一段又来一份，也是多出来的。
    let (report, shown) = one(&|text| {
        let (_, first) = cut(text, "<w:p>", "</w:p>");
        after_first(text, &first)
    })?;
    assert_eq!(
        (report.row(row).kept, report.new_texts.len()),
        (words.total, 1),
        "{shown}"
    );

    // 头两段对调：字一个不少，先后不对。
    let swap = |text: &str| {
        let (rest, first) = cut(text, "<w:p>", "</w:p>");
        after_first(&rest, &first)
    };
    let (report, shown) = one(&swap)?;
    expect(&report, "两段对调", &[(row, 1, 0)], (0, 0));
    assert!(shown.contains("换到了正文第"), "{shown}");

    // 对调了又改了字：两样都报。
    let (report, shown) = one(&|text| swap(&text.replace("渡口<", "老渡口<")))?;
    expect(&report, "对调又改字", &[(row, 1, 0)], (0, 0));
    let said = &report.row(row).changed[0];
    assert!(
        said.contains("多了“老”") && said.contains("换到了"),
        "{shown}"
    );
    Ok(())
}

/// 图里每一块的校验码都要对：错一个，Word 可能整份打不开。
fn check_pixel() {
    let mut rest = &PIXEL[8..];
    while !rest.is_empty() {
        let length = u32::from_be_bytes(rest[..4].try_into().expect("四个字节")) as usize;
        let mut crc = !0u32;
        for byte in &rest[4..8 + length] {
            crc ^= u32::from(*byte);
            for _ in 0..8 {
                crc = (crc >> 1) ^ (0xedb8_8320 & 0u32.wrapping_sub(crc & 1));
            }
        }
        assert_eq!(
            (!crc).to_be_bytes(),
            rest[8 + length..12 + length],
            "PNG 校验码"
        );
        rest = &rest[12 + length..];
    }
}

/// 对照稿一份只比前面多一样东西。
fn check_drafts(dir: &Path) -> Outcome<()> {
    // 名字、有没有挪动段、挪动段带几个脚注号和几张图。
    for (name, moved, note, picture) in [
        ("zini-b.docx", false, false, false),
        ("zini-c.docx", true, false, false),
        ("zini-d.docx", true, true, false),
        ("zini-e.docx", true, false, true),
        (SENT[0], true, true, true),
    ] {
        let found = Snapshot::read(&read(&dir.join(name))?)?;
        for kind in ["删除", "插入"] {
            let segment = found
                .revisions
                .iter()
                .filter(|one| one.kind == kind && one.text.contains(MOVED))
                .map(|one| (one.text.contains("[注]"), one.text.contains("[图]")))
                .collect::<Vec<_>>();
            match moved {
                true => assert_eq!(segment, [(note, picture)], "{name} {kind}"),
                false => assert!(segment.is_empty(), "{name} 不该有挪动段"),
            }
        }
        assert!(!found.comments.is_empty(), "{name}");
    }
    let raw = Snapshot::read(&read(&dir.join("zini-a.docx"))?)?;
    assert!(raw.comments.is_empty() && raw.revisions.is_empty() && raw.export.is_none());
    let list = String::from_utf8(read(&dir.join(LIST))?).map_err(|_| "清单不是文字")?;
    assert_eq!(list.lines().count(), DRAFTS.len());
    assert!(DRAFTS.iter().all(|one| dir.join(one.0).is_file()));
    Ok(())
}

fn self_test() -> Outcome<()> {
    let base = std::env::var_os("AI7_DATA_DIR").map_or_else(std::env::temp_dir, PathBuf::from);
    let dir = base.join(format!("word-wps-{}", std::process::id()));
    make(&dir)?;
    let before = read(&dir.join(SENT[0]))?;
    let again = make(&dir).expect_err("已有出稿要拒绝覆盖");
    assert!(again.contains("没有覆盖") && !again.contains(&*dir.to_string_lossy()));
    assert_eq!(read(&dir.join(SENT[0]))?, before);
    check_drafts(&dir)?;
    check_pixel();
    for name in SENT {
        let bytes = read(&dir.join(name))?;
        let found = Snapshot::read(&bytes)?;
        assert!(
            !found.comments.is_empty() && !found.revisions.is_empty(),
            "{name}"
        );
        let whole = |one: &Comment| {
            one.para.is_some()
                && one.durable.is_some()
                && one.code().is_some()
                && one.start
                && one.end
                && one.reference
        };
        assert!(
            found.comments.iter().all(whole),
            "{name} 的批注少了编号、短号或锚点"
        );
        assert!(
            found.comments.iter().any(|one| one.parent.is_some()),
            "{name} 没有回复"
        );
        assert!(found.export.is_some(), "{name} 没有导出号");
        let report = compare(&found, &found);
        for row in &report.rows {
            assert!(
                row.kept == row.total && row.changed.is_empty() && row.lost.is_empty(),
                "{name} 自己对自己：{}",
                row.name
            );
        }
        assert!(report.new_comments.is_empty() && report.new_revisions.is_empty());
    }

    let bytes = read(&dir.join(SENT[0]))?;
    let sent = Snapshot::read(&bytes)?;
    // 挪动的那一段：原处删、新处插，两头都带着脚注和图。
    for kind in [["删除", "移走"], ["插入", "移来"]] {
        let carried = |one: &Revision| {
            kind.contains(&one.kind) && one.text.contains("[注]") && one.text.contains("[图]")
        };
        assert!(
            sent.revisions.iter().any(carried),
            "挪动过的段没有带着脚注和图：{:?}",
            sent.revisions
        );
    }
    assert!(sent.notes >= 1 && sent.images >= 1);
    let total = sent.comments.len();
    let against =
        |changed: Vec<u8>| -> Outcome<Report> { Ok(compare(&sent, &Snapshot::read(&changed)?)) };

    let report = against(tamper(&bytes, "word/commentsIds.xml", |_| None)?)?;
    assert_eq!(report.row("批注 durableId").lost.len(), total);
    assert_eq!(report.row("批注 w:id").kept, total);

    // 像 Word 那样把 w:id 从 0 重编：锚点还在，只有编号变了。
    let renumber = |text: &str| {
        let mut out = text.to_string();
        for (nth, one) in sent.comments.iter().enumerate() {
            out = out.replace(&format!("w:id=\"{}\"", one.id), &format!("w:id=\"{nth}\""));
        }
        Some(out)
    };
    let changed = tamper(&bytes, "word/comments.xml", renumber)?;
    let report = against(tamper(&changed, "word/document.xml", renumber)?)?;
    assert_eq!(report.row("批注 w:id").changed.len(), total);
    assert_eq!(report.row("批注锚点").kept, total);
    assert!(
        report
            .lines("试")
            .contains(&format!("{}→0", sent.comments[0].id))
    );

    let code = sent.comments[0].code().unwrap_or_default().to_string();
    let report = against(tamper(&bytes, "word/comments.xml", |text| {
        Some(text.replace(&format!("〔{code}〕"), ""))
    })?)?;
    assert_eq!(report.row("批注短号").lost.len(), 1);
    assert_eq!(report.row("批注署名和文字").kept, total);

    let report = against(tamper(&bytes, "word/comments.xml", |text| {
        Some(text.replacen("请核实", "请再核实", 1))
    })?)?;
    assert_eq!(report.row("批注署名和文字").changed.len(), 1);

    let first = format!("<w:commentRangeStart w:id=\"{}\"/>", sent.comments[0].id);
    let report = against(tamper(&bytes, "word/document.xml", |text| {
        Some(text.replace(&first, ""))
    })?)?;
    assert_eq!(report.row("批注锚点").changed.len(), 1);

    let report = against(tamper(&bytes, "word/commentsExtended.xml", |text| {
        Some(text.replace("w15:paraIdParent", "w15:was"))
    })?)?;
    assert!(!report.row("回复关系").lost.is_empty());

    let report = against(tamper(&bytes, "word/document.xml", |text| {
        Some(unwrap_first(text, "<w:ins ", "</w:ins>"))
    })?)?;
    assert_eq!(report.row("修订").lost.len(), 1);

    let report = against(tamper(&bytes, "word/document.xml", |text| {
        Some(
            text.replace("w:author=\"编辑\"", "w:author=\"某位用户\"")
                .replace("footnoteReference", "nothing"),
        )
    })?)?;
    assert!(!report.row("修订").changed.is_empty());
    assert_eq!(report.row("脚注和尾注引用").lost.len(), sent.notes);
    let shown = report.lines("试");
    assert!(
        shown.contains("另一个署名") && !shown.contains("某位用户"),
        "出稿里没有的署名被打印了"
    );
    let directory = dir.to_string_lossy().into_owned();
    assert!(!shown.contains(&directory));
    let [out, gone] =
        [SENT[0], "没有这个.docx"].map(|name| dir.join(name).to_string_lossy().into_owned());
    let missing = check(&[&out, &gone]).expect_err("缺文件要报错");
    assert!(!missing.contains(&directory), "报错带了目录");
    let same = check(&[&out, &out])?;
    assert!(
        same.contains("无效") && !same.contains(&directory),
        "没存过的文件当成了通过"
    );

    self_test_changes(&bytes, &sent)?;

    // 补试的读法：数得出引文，不打印内容。
    let cited = tamper(&own_draft(true, true)?, "word/document.xml", |text| {
        Some(text.replace("</w:body>", "<w:sdt><w:sdtPr><w:tag w:val=\"MENDELEY_CITATION_v3\"/></w:sdtPr><w:sdtContent/></w:sdt><w:p><w:r><w:instrText>ADDIN CSL_</w:instrText></w:r><w:r><w:instrText>CITATION {}</w:instrText></w:r></w:p></w:body>"))
    })?;
    assert_eq!(citations(&cited)?, (1, 1));
    probe(&dir.join(SENT[0]))?;

    fs::remove_dir_all(&dir).map_err(|error| format!("自测目录删不掉：{}", error.kind()))?;
    println!("self-test 通过");
    Ok(())
}
