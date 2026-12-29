//! 自检用的：文件里的一截字在 Word 里看不看得见，直接从 XML 算。
//!
//! 和导入、改写用的 [`Sight`](crate::import::Sight) 各写各的，不共用一个函数：一边算错了，这里拦得住。
//! 隐藏在几层样式里怎么合起来，是拿真 Word 量的，见 [`Seen::hidden`]。

use std::collections::HashMap;

use ai7_protocol::ops::import::HiddenWhy;

use super::{veil::Veil, xml::El};

const PAPER: &str = "FFFFFF";
/// 不到两磅的字看不见。单位是半磅。
const TINY: u32 = 4;
/// 样式一层照着一层，绕圈的到这里为止。
const DEEP: usize = 21;

/// 荧光笔的颜色。
const BRIGHT: [(&str, &str); 16] = [
    ("black", "000000"),
    ("white", PAPER),
    ("yellow", "FFFF00"),
    ("green", "00FF00"),
    ("cyan", "00FFFF"),
    ("magenta", "FF00FF"),
    ("blue", "0000FF"),
    ("red", "FF0000"),
    ("darkBlue", "000080"),
    ("darkCyan", "008080"),
    ("darkGreen", "008000"),
    ("darkMagenta", "800080"),
    ("darkRed", "800000"),
    ("darkYellow", "808000"),
    ("darkGray", "808080"),
    ("lightGray", "C0C0C0"),
];

/// 在哪样的格子里。
#[derive(Default, Clone)]
struct Cell {
    fill: Option<String>,
    /// 表格样式写了隐藏。【待验】真 Word 怎么算没有量过，当藏着。
    hides: bool,
}

#[derive(Default)]
pub(super) struct Seen<'a> {
    styles: HashMap<&'a str, &'a El>,
    defaults: Option<&'a El>,
    /// 没写用哪个样式的段落、表格各用哪一个。
    plain: Option<&'a str>,
    table: Option<&'a str>,
    /// 表格里的段落，按它在内存里的地方记。
    cells: HashMap<*const El, Cell>,
}

/// 一段里大家共用的。
pub(super) struct Backdrop<'a> {
    /// 段落样式给字的格式，近的在前。
    looks: Vec<&'a El>,
    around: Option<String>,
    hides: bool,
}

fn on(one: &El) -> bool {
    !matches!(one.attr("w:val"), Some("0" | "false" | "off" | "none"))
}

/// 这几层格式里，头一个写了隐不隐藏的写的是什么。
fn hidden_in<'e>(mut looks: impl Iterator<Item = &'e El>) -> Option<bool> {
    looks.find_map(|one| one.child("w:vanish")).map(on)
}

fn colour(one: Option<&El>, key: &str) -> Option<String> {
    let value = one?.attr(key)?.to_ascii_uppercase();
    (value != "AUTO").then_some(value)
}

fn fill(look: &El) -> Option<String> {
    let bright = look
        .child("w:highlight")
        .and_then(|one| one.attr("w:val"))
        .and_then(|name| BRIGHT.iter().find(|one| one.0 == name));
    match bright {
        Some(one) => Some(one.1.to_string()),
        None => colour(look.child("w:shd"), "w:fill"),
    }
}

impl<'a> Seen<'a> {
    /// `styles` 是样式表的根，`parts` 是正文和注文各部件的根。
    pub(super) fn new(styles: Option<&'a El>, parts: impl Iterator<Item = &'a El>) -> Self {
        let mut out = Self::default();
        let all = styles.iter().flat_map(|one| &one.kids);
        for one in all.filter(|one| one.name == "w:style") {
            let Some(id) = one.attr("w:styleId") else {
                continue;
            };
            out.styles.insert(id, one);
            if matches!(one.attr("w:default"), Some("1" | "true")) {
                match one.attr("w:type") {
                    Some("paragraph") => out.plain = Some(id),
                    Some("table") => out.table = Some(id),
                    _ => {}
                }
            }
        }
        out.defaults = styles
            .and_then(|one| one.child("w:docDefaults"))
            .and_then(|one| one.child("w:rPrDefault"))
            .and_then(|one| one.child("w:rPr"));
        for part in parts {
            out.gather(part, &Cell::default(), false);
        }
        out
    }

    fn gather(&mut self, element: &'a El, around: &Cell, within: bool) {
        for one in &element.kids {
            match one.name.as_str() {
                "w:p" if within || around.hides => {
                    self.cells.insert(one, around.clone());
                }
                "w:p" => {}
                "w:tbl" => {
                    let style = one.child("w:tblPr");
                    let style = style.and_then(|one| one.child("w:tblStyle"));
                    let style = style.and_then(|one| one.attr("w:val")).or(self.table);
                    let hides = self.chain(style).iter().any(|one| self.ghostly(one));
                    let hides = around.hides || hides;
                    self.gather(
                        one,
                        &Cell {
                            hides,
                            ..around.clone()
                        },
                        within,
                    );
                }
                // 表里套的表，照外层那一格的底色。
                "w:tc" if !within => {
                    let shade = one.child("w:tcPr").and_then(|one| one.child("w:shd"));
                    let cell = Cell {
                        fill: colour(shade, "w:fill"),
                        ..around.clone()
                    };
                    self.gather(one, &cell, true);
                }
                _ => self.gather(one, around, within),
            }
        }
    }

    /// 表格样式里整张表的、头一行头一列这些的，哪一处写了隐藏。
    fn ghostly(&self, style: &El) -> bool {
        let table = style.attr("w:type") == Some("table");
        let own = std::iter::once(style).chain(&style.kids);
        let mut looks = own.filter_map(|one| one.child("w:rPr"));
        table && looks.any(|one| one.child("w:vanish").is_some_and(on))
    }

    /// 这个样式和它一层层照着的，近的在前。
    fn chain(&self, id: Option<&str>) -> Vec<&'a El> {
        let find = |id: &str| self.styles.get(id).copied();
        let based = |one: &&'a El| one.child("w:basedOn")?.attr("w:val").and_then(find);
        let all = std::iter::successors(id.and_then(find), based);
        all.take(DEEP).collect()
    }

    fn looks(&self, id: Option<&str>) -> Vec<&'a El> {
        let all = self.chain(id).into_iter();
        all.filter_map(|one| one.child("w:rPr")).collect()
    }

    pub(super) fn paragraph(&self, element: &El) -> Backdrop<'a> {
        let properties = element.child("w:pPr");
        let id = properties.and_then(|one| one.child("w:pStyle"));
        let id = id.and_then(|one| one.attr("w:val")).or(self.plain);
        let shade = |one: Option<&El>| colour(one.and_then(|one| one.child("w:shd")), "w:fill");
        let styled = || {
            let mut all = self.chain(id).into_iter();
            all.find_map(|one| shade(one.child("w:pPr")))
        };
        let cell = self.cells.get(&std::ptr::from_ref(element));
        Backdrop {
            looks: self.looks(id),
            around: shade(properties)
                .or_else(styled)
                .or_else(|| cell?.fill.clone()),
            hides: cell.is_some_and(|one| one.hides),
        }
    }

    /// 直接写在字上的说了算。没写的看两头：段落样式一路继承下来是藏还是不藏，文字样式一路继承下来
    /// 是藏还是不藏，没写的都用文档默认。文字样式的和文档默认一样，就照段落的；不一样，就和段落的相反。
    fn hidden(&self, back: &Backdrop<'a>, named: &[&El], direct: Option<&El>) -> bool {
        if let Some(own) = hidden_in(direct.into_iter()) {
            return own;
        }
        let usual = hidden_in(self.defaults.into_iter()).unwrap_or(false);
        let paragraph = hidden_in(back.looks.iter().copied()).unwrap_or(usual);
        let word = hidden_in(named.iter().copied()).unwrap_or(usual);
        back.hides
            || match word == usual {
                true => paragraph,
                false => !paragraph,
            }
    }

    /// 这样格式的字在这一段里藏不藏、怎么藏的。
    pub(super) fn word(&self, back: &Backdrop<'a>, direct: Option<&El>) -> Veil {
        let id = direct.and_then(|one| one.child("w:rStyle"));
        let named = match id.and_then(|one| one.attr("w:val")) {
            Some(id) => self.looks(Some(id)),
            None => Vec::new(),
        };
        if self.hidden(back, &named, direct) {
            return Some(HiddenWhy::Hidden);
        }
        let near = || {
            let styled = named.iter().chain(&back.looks).copied();
            direct.into_iter().chain(styled).chain(self.defaults)
        };
        let size = |one: &El| one.child("w:sz")?.attr("w:val")?.parse::<u32>().ok();
        if near().find_map(size).is_some_and(|size| size < TINY) {
            return Some(HiddenWhy::TooSmall);
        }
        let ink = near().find_map(|one| colour(one.child("w:color"), "w:val"));
        let ground = near().find_map(fill).or_else(|| back.around.clone());
        let same = ink? == ground.as_deref().unwrap_or(PAPER);
        same.then_some(HiddenWhy::SameColour)
    }
}

#[cfg(test)]
mod tests {
    use super::{super::xml::Part, *};

    const W: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"";
    /// 真 Word 的答案：段落样式 N、A、B、B0、B2、B3，各配文字样式 没有、C、C0、D、D0，各配直接写的
    /// 没有、开、关。头一行是文档默认没写的，后一行是写了开的。
    const ANSWERS: [&str; 2] = [
        "010110010110010110010110010110110010110010110010110010110010110010110010110110010110010110",
        "110110010110010110110010110010110110010110010010010110010110110110010110010110110010110010",
    ];

    fn part(xml: &str) -> Part {
        Part::parse(format!("<w:styles {W}>{xml}</w:styles>").into_bytes()).unwrap()
    }

    #[test]
    fn styles_add_up_as_real_word_does() {
        for (default, answers) in ["", "<w:vanish/>"].into_iter().zip(ANSWERS) {
            let style = |kind: &str, id: &str, based: &str, look: &str| {
                let look = match look {
                    "1" => "<w:vanish/>",
                    "0" => "<w:vanish w:val=\"0\"/>",
                    _ => "",
                };
                format!(
                    "<w:style w:type=\"{kind}\" w:styleId=\"{id}\"><w:basedOn w:val=\"{based}\"/>\
                     <w:rPr>{look}</w:rPr></w:style>"
                )
            };
            let sheet = [
                format!(
                    "<w:docDefaults><w:rPrDefault><w:rPr>{default}</w:rPr></w:rPrDefault></w:docDefaults>"
                ),
                style("paragraph", "N", "", ""),
                style("paragraph", "A", "N", "1"),
                style("paragraph", "B", "A", "1"),
                style("paragraph", "B0", "A", "0"),
                style("paragraph", "B2", "A", ""),
                style("paragraph", "B3", "B", "1"),
                style("character", "C", "DC", "1"),
                style("character", "C0", "DC", "0"),
                style("character", "D", "C", "1"),
                style("character", "D0", "C", "0"),
            ];
            let sheet = part(&sheet.concat());
            let mut all = String::new();
            for id in ["N", "A", "B", "B0", "B2", "B3"] {
                for word in ["", "C", "C0", "D", "D0"] {
                    for direct in ["", "<w:vanish/>", "<w:vanish w:val=\"0\"/>"] {
                        all += &format!(
                            "<w:p><w:pPr><w:pStyle w:val=\"{id}\"/></w:pPr>\
                             <w:r><w:rPr><w:rStyle w:val=\"{word}\"/>{direct}</w:rPr></w:r></w:p>"
                        );
                    }
                }
            }
            let body = part(&all);
            let seen = Seen::new(Some(&sheet.root), std::iter::once(&body.root));
            let found = body.root.kids.iter().map(|one| {
                let look = one.child("w:r").and_then(|run| run.child("w:rPr"));
                match seen.word(&seen.paragraph(one), look) {
                    Some(HiddenWhy::Hidden) => '1',
                    None => '0',
                    other => panic!("{other:?}"),
                }
            });
            assert_eq!(found.collect::<String>(), answers);
        }
    }
}
