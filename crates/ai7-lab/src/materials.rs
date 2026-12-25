//! 读埋错清单和稿件，并核对两者对得上。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

use ai7_text::TextRange;
use serde_json::Value;

use crate::{Error, Result, fields as f};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    /// 在段落数组里的下标（从 0）。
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
    pub expected: String,
    pub other_end: Option<Place>,
    pub tenth: u8,
    pub gap: Option<String>,
    /// `dev` 或 `holdout`。
    pub set: &'static str,
    /// `public` 或 `synthetic`。
    pub source: &'static str,
    pub trap: bool,
}

pub struct Materials {
    pub items: Vec<Item>,
    /// (底稿, 版本) 到段落。
    pub books: BTreeMap<(String, String), Vec<String>>,
    /// 清单文件的指纹。两次试验指纹不同就不能配对比。
    pub list_digest: String,
}

fn bad(reason: String) -> Error {
    Error::new("LAB_BAD_LIST", reason, "照 fields.rs 的字段补齐清单")
}

fn text(value: &Value, line: usize, name: &str) -> Result<String> {
    value[name]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| bad(format!("第 {line} 行缺字段 {name}（要字符串）")))
}

fn number(value: &Value, line: usize, name: &str) -> Result<u64> {
    value[name]
        .as_u64()
        .ok_or_else(|| bad(format!("第 {line} 行缺字段 {name}（要非负整数）")))
}

fn place(value: &Value, line: usize) -> Result<Place> {
    let paragraph = number(value, line, f::PARAGRAPH)? as usize;
    Ok(Place {
        paragraph: paragraph
            .checked_sub(f::FIRST_PARAGRAPH)
            .ok_or_else(|| bad(format!("第 {line} 行段号要从 {} 数起", f::FIRST_PARAGRAPH)))?,
        start: number(value, line, f::START)? as u32,
        end: number(value, line, f::END)? as u32,
    })
}

fn one_of(
    value: &Value,
    line: usize,
    name: &str,
    choices: &[(&str, &'static str)],
) -> Result<&'static str> {
    let found = text(value, line, name)?;
    choices
        .iter()
        .find(|(written, _)| *written == found)
        .map(|(_, meant)| *meant)
        .ok_or_else(|| bad(format!("第 {line} 行的 {name} 取值不认识")))
}

/// 编号、底稿、版本会进报告，只许短的字母数字写法，稿件文字混不进来。
pub(crate) fn is_name(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 60
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn item(value: &Value, line: usize) -> Result<Item> {
    let name = |field| {
        let found = text(value, line, field)?;
        if is_name(&found) {
            Ok(found)
        } else {
            Err(bad(format!("第 {line} 行的 {field} 只许字母数字和 -_.")))
        }
    };
    let category = text(value, line, f::CATEGORY)?;
    if category.chars().count() > 12 {
        return Err(bad(format!("第 {line} 行的类别太长")));
    }
    let tenth = number(value, line, f::TENTH)?;
    if !(1..=10).contains(&tenth) {
        return Err(bad(format!("第 {line} 行的 {} 要在 1 到 10", f::TENTH)));
    }
    let other_end = match &value[f::OTHER_END] {
        Value::Null => None,
        other => Some(place(other, line)?),
    };
    let gap = match other_end {
        None => None,
        Some(_) => Some(
            one_of(
                value,
                line,
                f::GAP,
                &[
                    ("near", "近"),
                    ("mid", "中"),
                    ("far", "远"),
                    ("近", "近"),
                    ("中", "中"),
                    ("远", "远"),
                ],
            )?
            .to_owned(),
        ),
    };
    Ok(Item {
        id: name(f::ID)?,
        book: name(f::BOOK)?,
        variant: name(f::VARIANT)?,
        place: place(value, line)?,
        original: text(value, line, f::ORIGINAL)?,
        changed: text(value, line, f::CHANGED)?,
        category,
        expected: text(value, line, f::EXPECTED)?,
        other_end,
        tenth: tenth as u8,
        gap,
        set: one_of(
            value,
            line,
            f::SET,
            &[
                ("dev", "dev"),
                ("开发", "dev"),
                ("holdout", "holdout"),
                ("留出", "holdout"),
            ],
        )?,
        source: one_of(
            value,
            line,
            f::SOURCE,
            &[
                ("public", "public"),
                ("公开样书", "public"),
                ("synthetic", "synthetic"),
                ("自拟", "synthetic"),
            ],
        )?,
        trap: one_of(
            value,
            line,
            f::KIND,
            &[
                ("planted", "p"),
                ("埋错", "p"),
                ("trap", "t"),
                ("陷阱", "t"),
            ],
        )? == "t",
    })
}

pub fn parse_list(text: &str) -> Result<Vec<Item>> {
    let mut seen = BTreeSet::new();
    let mut items = Vec::new();
    for (index, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let value: Value = serde_json::from_str(line)
            .map_err(|_| bad(format!("第 {} 行不是合法的 JSON", index + 1)))?;
        let one = item(&value, index + 1)?;
        if !seen.insert(one.id.clone()) {
            return Err(bad(format!("编号 {} 重复", one.id)));
        }
        items.push(one);
    }
    if items.is_empty() {
        return Err(bad("清单是空的".into()));
    }
    Ok(items)
}

/// 读一份稿件：`.docx` 取正文段落，别的按一行一段。
pub fn read_paragraphs(path: &Path) -> Result<Vec<String>> {
    if path.extension().is_some_and(|end| end == "docx") {
        let file = fs::File::open(path).map_err(|error| Error::io("打开稿件", &error))?;
        ai7_docx::import::plain_paragraphs(file)
            .map_err(|_| Error::new("LAB_BAD_MANUSCRIPT", "Word 文件读不懂", "换一份文件"))
    } else {
        let text = fs::read_to_string(path).map_err(|error| Error::io("读稿件", &error))?;
        Ok(text.lines().map(str::to_owned).collect())
    }
}

/// 清单里的位置要能在稿件上解开，并且那里确实是改文。
pub fn check(item: &Item, paragraphs: &[String]) -> Result<()> {
    let at = |place: Place| -> Result<&str> {
        let paragraph = paragraphs
            .get(place.paragraph)
            .ok_or_else(|| bad(format!("{} 的段号超出稿件", item.id)))?;
        TextRange::new(place.start, place.end)
            .slice(paragraph)
            .map_err(|_| bad(format!("{} 的区间在这一段上解不开", item.id)))
    };
    if at(item.place)? != item.changed {
        return Err(bad(format!(
            "{} 的位置上不是改文（区间要指向变体稿里改过的文字，段号从 {} 数起）",
            item.id,
            f::FIRST_PARAGRAPH
        )));
    }
    if let Some(other) = item.other_end {
        at(other)?;
    }
    Ok(())
}

impl Materials {
    pub fn load(list: &Path, manuscripts: &Path) -> Result<Self> {
        let written = fs::read_to_string(list).map_err(|error| Error::io("读埋错清单", &error))?;
        let items = parse_list(&written)?;
        let mut books = BTreeMap::new();
        for one in &items {
            let key = (one.book.clone(), one.variant.clone());
            if !books.contains_key(&key) {
                let stem = format!("{}-{}", one.book, one.variant);
                let path = ["docx", "txt"]
                    .iter()
                    .map(|end| manuscripts.join(format!("{stem}.{end}")))
                    .find(|path| path.is_file())
                    .ok_or_else(|| bad(format!("找不到稿件 {stem}.docx 或 .txt")))?;
                books.insert(key.clone(), read_paragraphs(&path)?);
            }
            check(one, &books[&key])?;
        }
        Ok(Self {
            items,
            books,
            list_digest: crate::digest(&written),
        })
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
            other_end: None,
            tenth: 1,
            gap: None,
            set: "dev",
            source: "synthetic",
            trap: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn line() -> Value {
        json!({
            "id": "A-001", "book": "b1", "variant": "v1", "paragraph": 1, "start": 1, "end": 2,
            "original": "到", "changed": "道", "category": "A", "expected": "改回",
            "tenth": 1, "set": "dev", "source": "synthetic", "kind": "planted",
        })
    }

    #[test]
    fn a_missing_field_is_named() {
        for name in [f::ID, f::PARAGRAPH, f::TENTH, f::SET, f::KIND, f::SOURCE] {
            let mut value = line();
            value.as_object_mut().unwrap().remove(name);
            let error = parse_list(&value.to_string()).unwrap_err();
            assert!(error.reason.contains(name), "{error}");
        }
        let mut value = line();
        value[f::OTHER_END] = json!({"paragraph": 2, "start": 0, "end": 1});
        assert!(
            parse_list(&value.to_string())
                .unwrap_err()
                .reason
                .contains(f::GAP)
        );
    }

    #[test]
    fn the_range_must_point_at_the_changed_text() {
        let items = parse_list(&line().to_string()).unwrap();
        assert!(check(&items[0], &["知道了".into()]).is_ok());
        assert!(check(&items[0], &["知到了".into()]).is_err());
        // 代理对切开要报错，不能悄悄扩。
        assert!(check(&items[0], &["𠮷道".into()]).is_err());
    }
}
