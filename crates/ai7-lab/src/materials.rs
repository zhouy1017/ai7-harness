//! 读 T-302 拼出来的目录，并核对答案和稿件对得上。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Seek},
    ops::Range,
    path::Path,
};

use ai7_text::TextRange;
use quick_xml::{Reader, escape::resolve_predefined_entity, events::Event};
use serde_json::Value;
use zip::ZipArchive;

use crate::{Error, Result, fields as f};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    /// 段号，从 0 数。
    pub paragraph: usize,
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone)]
pub struct Item {
    pub id: String,
    pub book: String,
    pub variant: String,
    pub place: Place,
    pub original: String,
    pub changed: String,
    pub category: String,
    /// 埋错是应当怎样判，陷阱是为什么它是对的。
    pub expected: String,
    /// 依据。发现落在任一条上都算候选。
    pub evidence: Vec<Place>,
    /// 跨章。
    pub cross: bool,
    pub tenth: u8,
    pub gap: Option<String>,
    pub chapter: u32,
    /// `dev` 或 `holdout`。
    pub set: &'static str,
    /// `public` 或 `synthetic`。
    pub source: &'static str,
    pub trap: bool,
}

/// 写作年代的三类，各项结果都按它再分一次。
pub const ERAS: [&str; 3] = ["当代", "早期白话", "古典"];

/// 一部底稿属于哪一类。《老残游记》是晚清的章回小说，归古典。
pub fn era(book: &str) -> &'static str {
    match book {
        "luxun-nahan" | "luxun-zhaohua-xishi" => ERAS[1],
        "liue-laocan-youji" | "wujingzi-rulin-waishi" => ERAS[2],
        _ => ERAS[0],
    }
}

pub struct Materials {
    /// 同一个陷阱在每个版本里各有一条，编号相同，算分时只算一次。
    pub items: Vec<Item>,
    /// (底稿, 版本) 到段落。
    pub books: BTreeMap<(String, String), Vec<String>>,
    /// 每份稿件读哪几段。平时是整本，[`Materials::narrowed`] 以后只剩几章。
    pub spans: BTreeMap<(String, String), Vec<Range<usize>>>,
    /// 每份稿件各章的起始段。
    chapters: BTreeMap<(String, String), Vec<usize>>,
    /// 全部答案文件的指纹。两次试验指纹不同就不能配对比。
    pub list_digest: String,
}

fn bad(reason: String) -> Error {
    Error::new(
        "LAB_BAD_LIST",
        reason,
        "用 T-302 的 tool.py build 重新拼稿，或核对 fields.rs",
    )
}

fn text(value: &Value, at: &str, name: &str) -> Result<String> {
    value[name]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| bad(format!("{at} 缺字段 {name}（要字符串）")))
}

fn number(value: &Value, at: &str, name: &str) -> Result<u64> {
    value[name]
        .as_u64()
        .ok_or_else(|| bad(format!("{at} 缺字段 {name}（要非负整数）")))
}

fn place(value: &Value, at: &str) -> Result<Place> {
    let range = value[f::VARIANT_RANGE].as_array();
    let end = |i: usize| range.and_then(|r| r.get(i)?.as_u64());
    let (Some(start), Some(stop)) = (end(0), end(1)) else {
        return Err(bad(format!("{at} 缺字段 {}", f::VARIANT_RANGE)));
    };
    Ok(Place {
        paragraph: number(value, at, f::PARA)? as usize,
        start: start as u32,
        end: stop as u32,
    })
}

fn one_of(
    value: &Value,
    at: &str,
    name: &str,
    choices: &[(&str, &'static str)],
) -> Result<&'static str> {
    let found = text(value, at, name)?;
    choices
        .iter()
        .find(|(written, _)| *written == found)
        .map(|(_, meant)| *meant)
        .ok_or_else(|| bad(format!("{at} 的 {name} 取值不认识")))
}

/// 编号、底稿、版本会进报告，只许短的字母数字写法，稿件文字混不进来。
pub(crate) fn is_name(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 60
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

/// 读一条埋错或陷阱，并核对位置上确实是它说的文字。
fn item(
    value: &Value,
    book: &str,
    variant: &str,
    paragraphs: &[String],
    trap: bool,
) -> Result<Item> {
    let id = text(value, "答案里有一条", f::ID)?;
    if !is_name(&id) {
        return Err(bad("编号只许字母数字和 -_.".into()));
    }
    let at = id.as_str();
    let holds = |place: Place, wanted: &str| -> Result<()> {
        let slice = paragraphs
            .get(place.paragraph)
            .and_then(|p| TextRange::new(place.start, place.end).slice(p).ok());
        if slice == Some(wanted) {
            Ok(())
        } else {
            Err(bad(format!(
                "{at} 在第 {} 段的区间上取不出它写的文字",
                place.paragraph
            )))
        }
    };
    let here = place(value, at)?;
    let (category, original, changed, expected) = if trap {
        let shown = text(value, at, f::TRAP_TEXT)?;
        (
            text(value, at, f::TRAP_TYPE)?,
            shown.clone(),
            shown,
            text(value, at, f::TRAP_WHY)?,
        )
    } else {
        (
            text(value, at, f::CATEGORY)?,
            text(value, at, f::OLD)?,
            text(value, at, f::NEW)?,
            text(value, at, f::EXPECT)?,
        )
    };
    holds(here, &changed)?;
    if category.chars().count() > 12 {
        return Err(bad(format!("{at} 的类别太长")));
    }
    let evidence = value[f::EVIDENCE]
        .as_array()
        .map_or(&[][..], Vec::as_slice)
        .iter()
        .map(|one| {
            let found = place(one, at)?;
            holds(found, &text(one, at, f::QUOTE)?)?;
            Ok(found)
        })
        .collect::<Result<Vec<_>>>()?;
    let cross = !trap && text(value, at, f::SCOPE)? == f::CROSS_CHAPTER;
    if cross && evidence.is_empty() {
        return Err(bad(format!("{at} 是跨章的，却没有依据")));
    }
    let tenth = number(value, at, f::DECILE)?;
    if !(1..=10).contains(&tenth) {
        return Err(bad(format!("{at} 的 {} 要在 1 到 10", f::DECILE)));
    }
    let gap = if cross {
        let choices = [("近", "近"), ("中", "中"), ("远", "远")];
        Some(one_of(value, at, f::GAP, &choices)?.to_owned())
    } else {
        None
    };
    let chapter = number(value, at, f::CHAPTER)? as u32;
    let set = one_of(value, at, f::SET, &[("dev", "dev"), ("holdout", "holdout")])?;
    let source = one_of(
        value,
        at,
        f::ORIGIN,
        &[("公开样书", "public"), ("自拟", "synthetic")],
    )?;
    Ok(Item {
        id,
        book: book.to_owned(),
        variant: variant.to_owned(),
        place: here,
        original,
        changed,
        category,
        expected,
        evidence,
        cross,
        tenth: tenth as u8,
        gap,
        chapter,
        set,
        source,
        trap,
    })
}

/// 读一份稿件：`.docx` 取正文段落，别的按一行一段。
pub fn read_paragraphs(path: &Path) -> Result<Vec<String>> {
    if path.extension().is_some_and(|end| end == "docx") {
        let file = fs::File::open(path).map_err(|error| Error::io("打开稿件", &error))?;
        plain_paragraphs(file)
            .map_err(|_| Error::new("LAB_BAD_MANUSCRIPT", "Word 文件读不懂", "换一份文件"))
    } else {
        let text = fs::read_to_string(path).map_err(|error| Error::io("读稿件", &error))?;
        Ok(text.lines().map(str::to_owned).collect())
    }
}

/// 不是读得懂的 Word 文件。里面不带文件内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct NotReadable;

/// 正文里的段落，按先后。表格里的段落也在内，文本框里的不取。
/// 素材的段号照这套规则数，和 `tool.py` 一样：产品的导入怎么改，这里都不跟着改。
fn plain_paragraphs(file: impl Read + Seek) -> std::result::Result<Vec<String>, NotReadable> {
    let mut xml = String::new();
    ZipArchive::new(file)
        .map_err(|_| NotReadable)?
        .by_name("word/document.xml")
        .map_err(|_| NotReadable)?
        .read_to_string(&mut xml)
        .map_err(|_| NotReadable)?;

    let mut reader = Reader::from_str(&xml);
    let mut found = Vec::new();
    let mut paragraph: Option<String> = None;
    let mut in_text = false;
    loop {
        match reader.read_event().map_err(|_| NotReadable)? {
            Event::Start(tag) => match tag.name().as_ref() {
                "w:p" => paragraph = Some(String::new()),
                "w:t" => in_text = true,
                "w:drawing" | "w:pict" | "mc:AlternateContent" => {
                    reader.read_to_end(tag.name()).map_err(|_| NotReadable)?;
                }
                _ => {}
            },
            Event::Empty(tag) => match (tag.name().as_ref(), &mut paragraph) {
                ("w:p", _) => found.push(String::new()),
                ("w:tab", Some(text)) => text.push('\t'),
                ("w:br" | "w:cr", Some(text)) => text.push('\n'),
                _ => {}
            },
            Event::Text(part) if in_text => {
                if let Some(text) = &mut paragraph {
                    text.push_str(&part.xml10_content());
                }
            }
            Event::GeneralRef(part) if in_text => {
                if let Some(text) = &mut paragraph {
                    match part.resolve_char_ref().map_err(|_| NotReadable)? {
                        Some(one) => text.push(one),
                        None => text.push_str(resolve_predefined_entity(&part).ok_or(NotReadable)?),
                    }
                }
            }
            Event::End(tag) => match tag.name().as_ref() {
                "w:p" => found.extend(paragraph.take()),
                "w:t" => in_text = false,
                _ => {}
            },
            Event::Eof => return Ok(found),
            _ => {}
        }
    }
}

impl Materials {
    pub fn load(directory: &Path) -> Result<Self> {
        let entries = fs::read_dir(directory).map_err(|error| Error::io("读素材目录", &error))?;
        let mut answers: Vec<_> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.to_string_lossy().ends_with(f::ANSWERS_SUFFIX))
            .collect();
        answers.sort();
        let mut items = Vec::new();
        let mut books = BTreeMap::new();
        let (mut spans, mut chapters) = (BTreeMap::new(), BTreeMap::new());
        let mut seen = BTreeSet::new();
        let mut everything = String::new();
        for path in answers {
            let written = fs::read_to_string(&path).map_err(|error| Error::io("读答案", &error))?;
            let value: Value = serde_json::from_str(&written)
                .map_err(|_| bad("答案文件不是合法的 JSON".into()))?;
            let book = text(&value, "答案文件", f::BASE)?;
            let variant = text(&value, "答案文件", f::VERSION)?;
            if !is_name(&book) || !is_name(&variant) {
                return Err(bad("底稿和版本只许字母数字和 -_.".into()));
            }
            let paragraphs = read_paragraphs(&directory.join(format!("{book}-{variant}.txt")))?;
            for (field, trap) in [(f::ERRORS, false), (f::TRAPS, true)] {
                let listed = value[field]
                    .as_array()
                    .ok_or_else(|| bad(format!("{book}-{variant} 缺字段 {field}")))?;
                for one in listed {
                    let one = item(one, &book, &variant, &paragraphs, trap)?;
                    // 埋错全局唯一；陷阱各版本都带着，同一版里不许重。
                    let scope = trap.then(|| variant.clone());
                    if !seen.insert((one.id.clone(), scope)) {
                        return Err(bad(format!("编号 {} 重复", one.id)));
                    }
                    items.push(one);
                }
            }
            let starts = value[f::CHAPTERS]
                .as_array()
                .ok_or_else(|| bad(format!("{book}-{variant} 缺字段 {}", f::CHAPTERS)))?
                .iter()
                .map(|one| Ok(number(one, "章", f::PARA)? as usize))
                .collect::<Result<Vec<_>>>()?;
            if !starts.is_sorted() || starts.last().is_some_and(|last| *last >= paragraphs.len()) {
                return Err(bad(format!("{book}-{variant} 的章起始段不对")));
            }
            let key = (book, variant);
            spans.insert(key.clone(), std::iter::once(0..paragraphs.len()).collect());
            chapters.insert(key.clone(), starts);
            books.insert(key, paragraphs);
            everything += &written;
        }
        if items.is_empty() {
            return Err(bad("目录里没有读到任何埋错或陷阱".into()));
        }
        Ok(Self {
            items,
            books,
            spans,
            chapters,
            list_digest: crate::digest(&everything),
        })
    }

    /// 只留有章内埋错的章，给细查用：别的章里只会多出误报，不值得花钱。
    /// 清单跟着变，所以指纹也变，不能和整本的结果配对比。
    pub fn narrowed(mut self) -> Self {
        let kept: BTreeSet<(String, String, u32)> = self
            .items
            .iter()
            .filter(|i| !i.trap && !i.cross)
            .map(|i| (i.book.clone(), i.variant.clone(), i.chapter))
            .collect();
        let inside = |key: &(String, String), chapter: u32| {
            kept.contains(&(key.0.clone(), key.1.clone(), chapter))
        };
        self.items
            .retain(|i| !i.cross && inside(&(i.book.clone(), i.variant.clone()), i.chapter));
        for (key, spans) in &mut self.spans {
            let starts = &self.chapters[key];
            let end = self.books[key].len();
            *spans = (0..starts.len())
                .filter(|&chapter| inside(key, chapter as u32))
                .map(|chapter| starts[chapter]..starts.get(chapter + 1).copied().unwrap_or(end))
                .collect();
        }
        self.list_digest = crate::digest(&format!("{} 只留有章内埋错的章", self.list_digest));
        self
    }

    /// 这一段在哪一章，从 0 数。
    pub fn chapter(&self, book: &str, variant: &str, paragraph: usize) -> usize {
        let starts = self.chapters.get(&(book.to_owned(), variant.to_owned()));
        starts.map_or(0, |s| s.partition_point(|&one| one <= paragraph).max(1) - 1)
    }

    /// 这一段在不在要读的范围里。
    pub fn reads(&self, book: &str, variant: &str, paragraph: usize) -> bool {
        let spans = self.spans.get(&(book.to_owned(), variant.to_owned()));
        spans.is_some_and(|all| all.iter().any(|one| one.contains(&paragraph)))
    }

    /// 送出去的正文，每章多少字。
    pub fn chapter_chars(&self) -> BTreeMap<(String, String, usize), u64> {
        let mut out = BTreeMap::new();
        for ((book, variant), spans) in &self.spans {
            for at in spans.iter().cloned().flatten() {
                let key = (
                    book.clone(),
                    variant.clone(),
                    self.chapter(book, variant, at),
                );
                let chars = self.books[&(book.clone(), variant.clone())][at]
                    .chars()
                    .count();
                *out.entry(key).or_default() += chars as u64;
            }
        }
        out
    }

    /// 送出去的正文有多少字。
    pub fn chars(&self) -> usize {
        self.spans
            .iter()
            .flat_map(|(key, spans)| spans.iter().flat_map(|one| &self.books[key][one.clone()]))
            .map(|paragraph| paragraph.chars().count())
            .sum()
    }
}

impl Item {
    /// 改稿对比里，一条旧结论当一个条目算。
    pub(crate) fn conclusion(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            book: "update".into(),
            variant: "v".into(),
            place: Place {
                paragraph: 0,
                start: 0,
                end: 0,
            },
            original: String::new(),
            changed: String::new(),
            category: String::new(),
            expected: String::new(),
            evidence: Vec::new(),
            cross: false,
            tenth: 1,
            gap: None,
            chapter: 0,
            set: "dev",
            source: "synthetic",
            trap: false,
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::io::{Cursor, Write};

    use serde_json::json;
    use zip::{ZipWriter, write::SimpleFileOptions};

    use super::*;

    /// 一份自拟的小素材：改稿两段，一条章内错字、一条跨章数目、一个陷阱。
    pub(crate) fn sample() -> (&'static str, Value) {
        let paragraphs = "他知到自己三十岁。
后来他说自己四十岁。
";
        let common = json!({"base": "own-x", "version": "v1", "set": "dev", "origin": "自拟"});
        let with = |extra: Value| {
            let mut value = common.clone();
            value
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            value
        };
        let answers = json!({
            "base": "own-x", "version": "v1", "chapters": [{"para": 0}, {"para": 1}],
            "errors": [
                with(json!({"id": "A-1", "scope": "章内", "cat": "错字", "para": 0, "range": [1, 3],
                    "variant_range": [1, 3], "old": "知道", "new": "知到", "expect": "应为知道",
                    "evidence": [], "decile": 1, "chapter": 0})),
                with(json!({"id": "F-1", "scope": "跨章", "cat": "数目", "para": 1, "range": [6, 9],
                    "variant_range": [6, 9], "old": "三十岁", "new": "四十岁", "expect": "应为三十岁",
                    "evidence": [{"para": 0, "range": [5, 8], "variant_range": [5, 8], "quote": "三十岁"}],
                    "decile": 10, "distance": 14, "gap": "近", "set": "holdout", "chapter": 1})),
            ],
            "traps": [
                {"id": "T-1", "base": "own-x", "type": "同名", "para": 1, "range": [0, 2],
                 "variant_range": [0, 2], "text": "后来", "why": "没有错", "decile": 6,
                 "set": "dev", "origin": "自拟", "chapter": 1},
            ],
        });
        (paragraphs, answers)
    }

    fn load(change: impl Fn(&mut Value)) -> Result<Materials> {
        let (paragraphs, mut answers) = sample();
        change(&mut answers);
        let dir = ai7_tests::new_data_dir();
        fs::write(dir.join("own-x-v1.txt"), paragraphs).unwrap();
        fs::write(dir.join("own-x-v1.answers.json"), answers.to_string()).unwrap();
        Materials::load(&dir)
    }

    /// 同一份小素材，加一份写全的计划。
    pub(crate) fn loaded() -> (Materials, crate::report::Plan) {
        let plan = json!({"criteria": "差十个百分点", "samples": 1, "stop": "跑完", "recipes": []});
        (load(|_| {}).unwrap(), serde_json::from_value(plan).unwrap())
    }

    #[test]
    fn built_directory_is_read() {
        let materials = load(|_| {}).unwrap();
        assert_eq!(materials.items.len(), 3);
        let cross = &materials.items[1];
        assert!(cross.cross && cross.evidence.len() == 1 && cross.chapter == 1);
        assert!(materials.items[2].trap);
    }

    #[test]
    fn narrowing_keeps_only_chapters_with_local_errors() {
        let whole = load(|_| {}).unwrap();
        let digest = whole.list_digest.clone();
        assert_eq!(whole.chars(), 19);
        let narrow = whole.narrowed();
        // 第二章只有跨章埋错和一个陷阱，都不留。
        let ids: Vec<&str> = narrow.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["A-1"]);
        let spans = narrow.spans.values().next().unwrap();
        assert_eq!((spans.len(), &spans[0]), (1, &(0..1)));
        assert_eq!(narrow.chars(), 9);
        let own = |at| {
            (
                narrow.chapter("own-x", "v1", at),
                narrow.reads("own-x", "v1", at),
            )
        };
        assert_eq!((own(0), own(1)), ((0, true), (1, false)));
        let key = ("own-x".to_owned(), "v1".to_owned(), 0);
        assert_eq!(narrow.chapter_chars(), BTreeMap::from([(key, 9)]));
        assert_ne!(narrow.list_digest, digest, "不能和整本的配对比");
    }

    #[test]
    fn a_missing_field_is_named() {
        for name in [
            f::VARIANT_RANGE,
            f::DECILE,
            f::SET,
            f::CHAPTER,
            f::ORIGIN,
            f::GAP,
        ] {
            let error = load(|a| {
                a["errors"][1].as_object_mut().unwrap().remove(name);
            })
            .err()
            .unwrap();
            assert!(error.reason.contains(name), "{error}");
        }
    }

    #[test]
    fn positions_come_from_the_variant_and_must_hold_the_text() {
        // 指底稿的 range 写错不影响；variant_range 错了要报，依据的也一样。
        assert!(load(|a| a["errors"][0]["range"] = json!([0, 9])).is_ok());
        assert!(load(|a| a["errors"][0]["variant_range"] = json!([0, 2])).is_err());
        assert!(load(|a| a["errors"][1]["evidence"][0]["variant_range"] = json!([0, 3])).is_err());
    }

    #[test]
    fn a_public_sample_book_reads_in_order() {
        let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../SampleBooks");
        let read = |name: &str| {
            plain_paragraphs(std::fs::File::open(samples.join(name)).unwrap()).unwrap()
        };
        // 有字的段数和 SampleBooks/README.md 记的一样。
        let sample1 = read("sample1.docx");
        assert_eq!(sample1.iter().filter(|text| !text.is_empty()).count(), 97);
        let nahan = read("luxun-nahan.docx");
        assert_eq!(nahan.len(), 1006);
        assert_eq!(nahan[0], "呐喊");
    }

    #[test]
    fn escaped_characters_and_breaks_are_kept() {
        let xml = "<w:document><w:body><w:p><w:r><w:t>甲&amp;乙&#x20BB7;</w:t><w:br/>\
                   <w:t xml:space=\"preserve\"> 丙</w:t><w:instrText>域</w:instrText></w:r></w:p>\
                   <w:p/></w:body></w:document>";
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("word/document.xml", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
        let file = zip.finish().unwrap();
        assert_eq!(
            plain_paragraphs(file),
            Ok(vec!["甲&乙𠮷\n 丙".into(), "".into()])
        );
        assert_eq!(
            plain_paragraphs(Cursor::new(b"not a zip")),
            Err(NotReadable)
        );
    }
}
