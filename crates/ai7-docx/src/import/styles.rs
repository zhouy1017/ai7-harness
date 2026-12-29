//! 样式表：标题层级、样式带的编号，和会让字看不见的那几样格式。

use std::collections::HashMap;

use super::xml::{Element, on};
use crate::model::Style;

/// 一处格式里和“看不看得见”、粗斜体、排章节有关的几样。没写的不盖掉上一层。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Look {
    pub vanish: Option<bool>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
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
            bold: find("w:b", "w:val").map(on),
            italic: find("w:i", "w:val").map(on),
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
        self.bold = over.bold.or(self.bold);
        self.italic = over.italic.or(self.italic);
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
    /// 每个样式一层层叠到它自己的结果，文档默认不算在里面。
    settled: HashMap<String, Resolved>,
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
    /// 是表格样式，链上哪一处写了隐藏。
    hides: bool,
    /// 样式写坏了，一个照着一个绕成一圈，圈里有写了隐藏的：说不准，当藏着。
    pub veiled: bool,
}

impl Resolved {
    /// 上面再叠一层。
    fn over(mut self, entry: &Entry) -> Self {
        self.props.under(&entry.props);
        self.look.under(&entry.look);
        let name = entry.name.to_ascii_lowercase();
        let numbered = name
            .strip_prefix("heading ")
            .or_else(|| name.strip_prefix("标题 "))
            .and_then(|level| level.parse().ok());
        if let Some(outline) = entry.props.outline {
            self.level = if outline < 9 { outline + 1 } else { 0 };
        } else if let Some(level) = numbered {
            self.level = level;
        }
        self.toc |= name.starts_with("toc") || name.starts_with("目录");
        self.title = name == "title" || name == "标题";
        self.hides |= entry.hides;
        self
    }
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
        styles.settle();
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

    /// 每个样式都一路叠到底，几层都算。算过的不再算，绕回来了的停下。
    fn settle(&mut self) {
        let mut settled: HashMap<&str, Resolved> = HashMap::new();
        for id in self.entries.keys() {
            // 近的在前，到没有了、算过了或者绕回来了为止。
            let mut chain: Vec<(&str, &Entry)> = Vec::new();
            let mut places: HashMap<&str, usize> = HashMap::new();
            let mut next = Some(id.as_str());
            while let Some(id) = next.filter(|id| !settled.contains_key(id)) {
                let Some(entry) = self.entries.get(id) else {
                    break;
                };
                if places.contains_key(id) {
                    break;
                }
                places.insert(id, chain.len());
                chain.push((id, entry));
                next = entry.based_on.as_deref();
            }
            let mut now = next.and_then(|id| settled.get(id)).cloned();
            if let Some(&start) = next.and_then(|id| places.get(id)) {
                // 圈里的先叠一遍打底，谁也不缺谁写的。
                let ring = &chain[start..];
                let first = ring
                    .iter()
                    .rev()
                    .fold(Resolved::default(), |now, one| now.over(one.1));
                let veiled = ring.iter().any(|one| one.1.look.vanish == Some(true));
                now = Some(Resolved { veiled, ..first });
            }
            let mut now = now.unwrap_or_default();
            for (id, entry) in chain.into_iter().rev() {
                now = now.over(entry);
                settled.insert(id, now.clone());
            }
        }
        let settled = settled.into_iter().map(|(id, one)| (id.to_string(), one));
        self.settled = settled.collect();
    }

    pub(super) fn paragraph(&self, id: Option<&str>) -> Resolved {
        let found = id
            .or(self.plain.as_deref())
            .and_then(|id| self.settled.get(id));
        let mut found = found.cloned().unwrap_or_default();
        let mut look = self.look.clone();
        look.under(&found.look);
        found.look = look;
        found
    }

    /// 一截字的格式：段落的 `ground` 上面加文字样式，再加直接写在字上的。`veiled`：在带隐藏的表格里。
    ///
    /// 隐藏、粗体、斜体照真 Word 量出来的算：文字样式一路继承到底，没写的用文档默认；结果和文档默认
    /// 一样，照段落的，不一样，照段落的反过来。直接写在字上的最后算，写什么就是什么。
    ///
    /// 【待验】表格样式带的隐藏，真 Word 怎么算没有量过：当藏着，列给编辑看。
    pub(super) fn word(
        &self,
        ground: &Look,
        veiled: bool,
        style: Option<&str>,
        direct: &Look,
    ) -> Look {
        let named = style.and_then(|id| self.settled.get(id));
        let mut look = ground.clone();
        if let Some(named) = named {
            look.under(&named.look);
        }
        let turned = |which: fn(&Look) -> Option<bool>| {
            let named = named.and_then(|one| which(&one.look));
            let on = |look: &Look| which(look) == Some(true);
            on(ground) != named.is_some_and(|named| named != on(&self.look))
        };
        let veiled = veiled || named.is_some_and(|one| one.veiled);
        look.vanish = Some(veiled || turned(|one| one.vanish));
        look.bold = Some(turned(|one| one.bold));
        look.italic = Some(turned(|one| one.italic));
        look.under(direct);
        look
    }

    /// 这样的表格里，字会不会给表格样式藏起来。
    pub(super) fn hides(&self, table: Option<&str>) -> bool {
        let found = table.or(self.table.as_deref());
        found
            .and_then(|id| self.settled.get(id))
            .is_some_and(|one| one.hides)
    }
}
