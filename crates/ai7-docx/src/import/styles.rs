//! 样式表：标题层级、样式带的编号，和会让字看不见的那几样格式。

use std::collections::HashMap;

use super::{
    sight::PAPER,
    xml::{Element, on, switched},
};
use crate::model::Style;

/// 写明了用自动颜色：盖得掉样式里的颜色。没有写颜色的一路找到头，也是它。真 Word 里量过：段落、格子的底色和字的
/// 底纹是深的，它显示成白的，浅的显示成黑的；只有黑色的突出显示上，它还是黑的。
pub(super) const AUTO: &str = "auto";

/// 一处格式里和“看不看得见”、粗斜体、排章节有关的几样。没写的不盖掉上一层。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Look {
    pub vanish: Option<bool>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    /// 字的颜色，六位十六进制，大写；或者 [`AUTO`]。
    pub color: Option<String>,
    /// 底色：高亮或者底纹。
    pub fill: Option<String>,
    /// 底色是高亮给的。
    pub lit: bool,
    /// 字号，单位是半磅。
    pub size: Option<u32>,
}

/// 自动颜色的字落在这几种底色上，在真 Word 里量过，都看得见。
const MEASURED: [&str; 11] = [
    PAPER, "000000", "202020", "333333", "0000FF", "000080", "3C3C3C", "404040", "606060",
    "808080", "FF0000",
];

/// 在这个底色上，自动颜色的字看不看得清量过没有。
pub(super) fn measured(ground: &str) -> bool {
    MEASURED.contains(&ground)
}

impl Look {
    /// 照自动颜色显示的。
    pub(super) fn automatic(&self) -> bool {
        self.color.as_deref().is_none_or(|one| one == AUTO)
    }

    /// 自动颜色的字压在黑色的突出显示上，看不见。
    pub(super) fn blotted(&self) -> bool {
        self.automatic() && self.lit && self.fill.as_deref() == Some("000000")
    }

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
        let lit = value("w:highlight", "w:val").and_then(highlight);
        Self {
            vanish: find("w:vanish", "w:val").map(on),
            bold: find("w:b", "w:val").map(on),
            italic: find("w:i", "w:val").map(on),
            color: value("w:color", "w:val")
                .map(|one| colour(Some(one)).unwrap_or_else(|| AUTO.into())),
            fill: lit
                .map(str::to_string)
                .or_else(|| colour(value("w:shd", "w:fill"))),
            lit: lit.is_some(),
            size: value("w:sz", "w:val").and_then(|size| size.parse().ok()),
        }
    }

    pub(super) fn under(&mut self, over: &Self) {
        self.vanish = over.vanish.or(self.vanish);
        self.bold = over.bold.or(self.bold);
        self.italic = over.italic.or(self.italic);
        self.color = over.color.clone().or(self.color.take());
        if over.fill.is_some() {
            self.lit = over.lit;
        }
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
    /// 是表格样式，只管头一行、头一列这些的条件里，有没有写隐藏、有没有写不隐藏。整张表的那个条件里写的，
    /// Word 不理。
    parts: [bool; 2],
}

/// 表格样式带给格子里的字的隐藏。直接写在字上的盖过它。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Shade {
    /// 整张表写了隐藏：和段落样式、文字样式一样算一层，单数层藏、双数层显示。
    pub hides: bool,
    /// 只管几行几列的条件里写了隐藏，或者样式写坏了：说不准哪几个字藏着，都当藏着。
    pub doubtful: bool,
}

impl Shade {
    /// 和隐藏没关系的表格，什么也不用多写。
    pub(super) fn any(self) -> bool {
        self.hides || self.doubtful
    }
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
    /// 是表格样式，见 [`Entry::parts`]，链上哪一处写了都算。
    parts: [bool; 2],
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
        self.parts = [0, 1].map(|at| self.parts[at] || entry.parts[at]);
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
            if switched(style.attr("w:default")) {
                match style.attr("w:type") {
                    Some("paragraph") => styles.plain = Some(id.to_string()),
                    Some("table") => styles.table = Some(id.to_string()),
                    _ => {}
                }
            }
            let parts = style.elements().filter(|one| {
                one.name == "w:tblStylePr" && one.attr("w:type") != Some("wholeTable")
            });
            let parts = parts.filter_map(|one| Look::read(one.child("w:rPr")).vanish);
            let parts: Vec<bool> = parts.collect();
            let name = style.child("w:name").and_then(Element::val).unwrap_or(id);
            let entry = Entry {
                name: name.to_string(),
                based_on: style
                    .child("w:basedOn")
                    .and_then(Element::val)
                    .map(str::to_string),
                props: Props::read(style.child("w:pPr")),
                look: Look::read(style.child("w:rPr")),
                parts: [true, false].map(|one| parts.contains(&one)),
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

    /// 一截字的格式：段落的 `ground` 上面加文字样式，再加直接写在字上的。`veiled`：段落的样式写坏了，当
    /// 藏着；`table`：所在的表格带来的隐藏。
    ///
    /// 隐藏、粗体、斜体照真 Word 量出来的算：文字样式一路继承到底，没写的用文档默认；结果和文档默认
    /// 一样，照段落的，不一样，照段落的反过来。直接写在字上的最后算，写什么就是什么。
    ///
    /// 表格样式带的隐藏也在真 Word 里量过：整张表的和上面几层同样算，写了隐藏就再反过来一次；照
    /// `w:basedOn` 继承，下层写“不隐藏”盖得掉。没写样式的表用默认的那个；套在里面的表只看自己的。只写在
    /// 头一行、头一列条件里的只管那一行一列、盖过整张表的：不逐格去算，整张表当藏着。
    pub(super) fn word(
        &self,
        ground: &Look,
        (veiled, table): (bool, Shade),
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
        let veiled = veiled || table.doubtful || named.is_some_and(|one| one.veiled);
        look.vanish = Some(veiled || turned(|one| one.vanish) != table.hides);
        look.bold = Some(turned(|one| one.bold));
        look.italic = Some(turned(|one| one.italic));
        look.under(direct);
        look
    }

    /// 用这个样式的表格，给里面的字带来什么样的隐藏。没写的用默认的那个。
    pub(super) fn shade(&self, table: Option<&str>) -> Shade {
        let found = table.or(self.table.as_deref());
        let Some(found) = found.and_then(|id| self.settled.get(id)) else {
            return Shade::default();
        };
        let hides = found.look.vanish == Some(true);
        let [hidden, shown] = found.parts;
        // 文档默认就藏着的，表格再写什么怎么算没有量过。
        let usual = self.look.vanish == Some(true);
        let written = found.look.vanish.is_some() || hidden || shown;
        Shade {
            hides,
            doubtful: hidden || shown && hides || usual && written || found.veiled,
        }
    }
}
