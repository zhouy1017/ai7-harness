//! 样式表：标题层级、样式带的编号，和会让字看不见的那几样格式。

use std::collections::HashMap;

use super::xml::{Element, on};
use crate::model::Style;

/// 一处格式里和“看不看得见”、排章节有关的几样。没写的不盖掉上一层。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Look {
    pub vanish: Option<bool>,
    /// 字的颜色，六位十六进制，大写。
    pub color: Option<String>,
    /// 底色：高亮或者底纹。
    pub fill: Option<String>,
    /// 字号，单位是半磅。
    pub size: Option<u32>,
}

impl Look {
    pub(super) fn read(run_properties: Option<&Element>) -> Self {
        let Some(rpr) = run_properties else {
            return Self::default();
        };
        Self::gather(|name, key| rpr.child(name).map(|one| one.attr(key)))
    }

    /// `find`：字的格式里叫这个名字的那一样，和它的这个属性。没写这一样的没有。
    pub(super) fn gather<'e>(find: impl Fn(&str, &str) -> Option<Option<&'e str>>) -> Self {
        let value = |name: &str, key: &str| find(name, key).flatten();
        let colour = |value: Option<&str>| {
            let value = value?.to_ascii_uppercase();
            (value != "AUTO").then_some(value)
        };
        Self {
            vanish: find("w:vanish", "w:val").map(on),
            color: colour(value("w:color", "w:val")),
            fill: value("w:highlight", "w:val")
                .and_then(highlight)
                .map(str::to_string)
                .or_else(|| colour(value("w:shd", "w:fill"))),
            size: value("w:sz", "w:val").and_then(|size| size.parse().ok()),
        }
    }

    pub(super) fn under(&mut self, over: &Self) {
        self.vanish = over.vanish.or(self.vanish);
        self.color = over.color.clone().or(self.color.take());
        self.fill = over.fill.clone().or(self.fill.take());
        self.size = over.size.or(self.size);
    }
}

fn highlight(name: &str) -> Option<&'static str> {
    Some(match name {
        "black" => "000000",
        "white" => "FFFFFF",
        "yellow" => "FFFF00",
        "green" => "00FF00",
        "cyan" => "00FFFF",
        "magenta" => "FF00FF",
        "blue" => "0000FF",
        "red" => "FF0000",
        "darkBlue" => "000080",
        "darkCyan" => "008080",
        "darkGreen" => "008000",
        "darkMagenta" => "800080",
        "darkRed" => "800000",
        "darkYellow" => "808000",
        "darkGray" => "808080",
        "lightGray" => "C0C0C0",
        _ => return None,
    })
}

/// 段落属性里要用到的几样。
#[derive(Debug, Clone, Default)]
pub(super) struct Props {
    /// `outlineLvl`：0 到 8 是标题，9 是正文。
    pub outline: Option<u32>,
    pub num: Option<String>,
    pub level: Option<u32>,
    pub fill: Option<String>,
}

impl Props {
    pub(super) fn read(ppr: Option<&Element>) -> Self {
        let Some(ppr) = ppr else {
            return Self::default();
        };
        let number = |element: Option<&Element>| element?.val()?.parse().ok();
        let numbering = ppr.child("w:numPr");
        Self {
            outline: number(ppr.child("w:outlineLvl")),
            num: numbering
                .and_then(|one| one.child("w:numId"))
                .and_then(Element::val)
                .map(str::to_string),
            level: number(numbering.and_then(|one| one.child("w:ilvl"))),
            fill: ppr
                .child("w:shd")
                .and_then(|shade| shade.attr("w:fill"))
                .filter(|fill| *fill != "auto")
                .map(str::to_ascii_uppercase),
        }
    }

    fn under(&mut self, over: &Self) {
        self.outline = over.outline.or(self.outline);
        self.num = over.num.clone().or(self.num.take());
        self.level = over.level.or(self.level);
        self.fill = over.fill.clone().or(self.fill.take());
    }
}

struct Entry {
    name: String,
    based_on: Option<String>,
    props: Props,
    look: Look,
    /// 是表格样式，里面哪一处写了隐藏：整张表的，或者头一行、头一列这些的。
    hides: bool,
}

#[derive(Default)]
pub(super) struct Styles {
    entries: HashMap<String, Entry>,
    /// 没有指定样式的段落用的那一个。
    plain: Option<String>,
    /// 没有指定样式的表格用的那一个。
    table: Option<String>,
    look: Look,
    pub list: Vec<Style>,
}

/// 一条样式链连到头的结果。
#[derive(Debug, Clone, Default)]
pub(super) struct Resolved {
    pub props: Props,
    pub look: Look,
    /// 标题层级，0 是普通段落。
    pub level: u32,
    /// 链上有没有叫这类名字的。
    pub toc: bool,
    pub title: bool,
}

impl Styles {
    pub(super) fn read(root: Option<&Element>) -> Self {
        let mut styles = Self::default();
        let Some(root) = root else {
            return styles;
        };
        styles.look = Look::read(
            root.child("w:docDefaults")
                .and_then(|defaults| defaults.find("w:rPr")),
        );
        let mut order = Vec::new();
        for style in root.elements().filter(|one| one.name == "w:style") {
            let Some(id) = style.attr("w:styleId") else {
                continue;
            };
            let inline = style.attr("w:type") == Some("character");
            let table = style.attr("w:type") == Some("table");
            if matches!(style.attr("w:default"), Some("1" | "true")) {
                match style.attr("w:type") {
                    Some("paragraph") => styles.plain = Some(id.to_string()),
                    Some("table") => styles.table = Some(id.to_string()),
                    _ => {}
                }
            }
            let hides = |one: &Element| {
                let look = Look::read(one.child("w:rPr"));
                look.vanish == Some(true)
            };
            let name = style.child("w:name").and_then(Element::val).unwrap_or(id);
            let entry = Entry {
                name: name.to_string(),
                based_on: style
                    .child("w:basedOn")
                    .and_then(Element::val)
                    .map(str::to_string),
                props: Props::read(style.child("w:pPr")),
                look: Look::read(style.child("w:rPr")),
                hides: table && (hides(style) || style.elements().any(hides)),
            };
            order.push((id.to_string(), inline));
            styles.entries.insert(id.to_string(), entry);
        }
        styles.list = order
            .into_iter()
            .map(|(id, inline)| Style {
                name: styles.entries[&id].name.clone(),
                level: match inline {
                    true => 0,
                    false => styles.paragraph(Some(&id)).level,
                },
                id,
                inline,
            })
            .collect();
        styles
    }

    /// 从最底下的样式到它自己。绕圈的到二十层为止。
    fn chain(&self, id: Option<&str>) -> Vec<&Entry> {
        let mut chain = Vec::new();
        let mut next = id;
        while let Some(entry) = next.and_then(|id| self.entries.get(id)) {
            chain.push(entry);
            next = entry.based_on.as_deref();
            if chain.len() > 20 {
                break;
            }
        }
        chain.reverse();
        chain
    }

    pub(super) fn paragraph(&self, id: Option<&str>) -> Resolved {
        let mut resolved = Resolved {
            look: self.look.clone(),
            ..Default::default()
        };
        for entry in self.chain(id.or(self.plain.as_deref())) {
            resolved.props.under(&entry.props);
            resolved.look.under(&entry.look);
            let name = entry.name.to_ascii_lowercase();
            let numbered = name
                .strip_prefix("heading ")
                .or_else(|| name.strip_prefix("标题 "))
                .and_then(|level| level.parse().ok());
            if let Some(outline) = entry.props.outline {
                resolved.level = if outline < 9 { outline + 1 } else { 0 };
            } else if let Some(level) = numbered {
                resolved.level = level;
            }
            resolved.toc |= name.starts_with("toc") || name.starts_with("目录");
            resolved.title = name == "title" || name == "标题";
        }
        resolved
    }

    /// 一截字的格式：段落的 `ground` 上面加文字样式，再加直接写在字上的。`veiled`：在带隐藏的表格里。
    ///
    /// 隐藏照真 Word 量出来的算：文字样式一路继承到底，没写的用文档默认；结果和文档默认一样，照段落的，
    /// 不一样，照段落的反过来。直接写在字上的最后算，写什么就是什么。
    ///
    /// 【待验】表格样式带的隐藏，真 Word 怎么算没有量过：当藏着，列给编辑看。
    pub(super) fn word(
        &self,
        ground: &Look,
        veiled: bool,
        style: Option<&str>,
        direct: &Look,
    ) -> Look {
        let on = |look: &Look| look.vanish == Some(true);
        let named = style.map_or_else(Vec::new, |id| self.chain(Some(id)));
        let mut look = ground.clone();
        for entry in &named {
            look.under(&entry.look);
        }
        let named = named.iter().rev().find_map(|one| one.look.vanish);
        let turned = named.is_some_and(|named| named != on(&self.look));
        look.vanish = Some(veiled || on(ground) != turned);
        look.under(direct);
        look
    }

    /// 这样的表格里，字会不会给表格样式藏起来。
    pub(super) fn hides(&self, table: Option<&str>) -> bool {
        let chain = self.chain(table.or(self.table.as_deref()));
        chain.iter().any(|one| one.hides)
    }
}
