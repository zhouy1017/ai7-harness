//! 自检用的：文件里的一截字在 Word 里看不看得见、粗不粗、斜不斜，直接从 XML 算。
//!
//! 和导入、改写用的 [`Sight`](crate::import::Sight) 各写各的，不共用一个函数：一边算错了，这里拦得住。
//! 隐藏在几层样式里怎么合起来，是拿真 Word 量的，见 [`Seen::word`]。

use std::collections::HashMap;

use ai7_protocol::ops::import::HiddenWhy;

use super::{veil::Veil, xml::El};

const PAPER: &str = "FFFFFF";
/// 不到两磅的字看不见。单位是半磅。
const TINY: u32 = 4;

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
#[derive(Default, Clone, PartialEq, Eq)]
struct Cell {
    fill: Option<String>,
    table: Table,
}

/// 表格样式给格子里的字带来的隐藏，也是拿真 Word 量的：整张表写了隐藏的再翻一次，只管几行几列的条件里
/// 写了的说不准，当藏着；整张表那个条件里写的不算；里面套着的表只看自己的样式。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct Table {
    flips: bool,
    doubtful: bool,
    /// 算不准的，是第几格：换一格，藏不藏就可能不一样。
    place: usize,
}

/// 隐藏、粗体、斜体：几层样式合起来是同一个算法。
const TURNS: [&str; 3] = ["w:vanish", "w:b", "w:i"];

/// 一个样式连同它一层层照着的，合起来写了什么。
#[derive(Default, Clone, PartialEq, Eq)]
struct Layer {
    /// 照 [`TURNS`] 的先后。
    turns: [Option<bool>; 3],
    size: Option<u32>,
    /// 字的颜色，写明了自动颜色的记着 `AUTO`。
    ink: Option<String>,
    /// 高亮或者底纹；是不是高亮。
    fill: Option<(String, bool)>,
    /// 段落的底色。
    shade: Option<String>,
    /// 表格样式里头一行、头一列这些条件，有没有写藏的、有没有写不藏的。
    parts: (bool, bool),
    /// 照着照着绕成一圈，圈里有写了隐藏的：说不准，当藏着。
    ring: bool,
}

impl Layer {
    fn look(look: Option<&El>) -> Self {
        let Some(look) = look else {
            return Self::default();
        };
        Self {
            turns: TURNS.map(|name| look.child(name).map(on)),
            size: look
                .child("w:sz")
                .and_then(|one| one.attr("w:val")?.parse().ok()),
            // 写明了用自动颜色的，盖得掉样式里的。
            ink: look
                .child("w:color")
                .and_then(|one| Some(one.attr("w:val")?.to_ascii_uppercase())),
            fill: fill(look),
            ..Self::default()
        }
    }

    fn style(style: &El) -> Self {
        let mut parts = (false, false);
        for one in style.kids.iter().filter(|one| one.name == "w:tblStylePr") {
            // 这个条件写的是整张表，Word 不理。
            if one.attr("w:type") != Some("wholeTable") {
                match Self::look(one.child("w:rPr")).turns[0] {
                    Some(true) => parts.0 = true,
                    Some(false) => parts.1 = true,
                    None => {}
                }
            }
        }
        let shade = style.child("w:pPr").and_then(|one| one.child("w:shd"));
        Self {
            shade: colour(shade, "w:fill"),
            parts,
            ..Self::look(style.child("w:rPr"))
        }
    }

    /// 自己没写的照 `below`。
    fn upon(self, below: &Self) -> Self {
        let [hidden, bold, italic] = self.turns;
        Self {
            turns: [
                hidden.or(below.turns[0]),
                bold.or(below.turns[1]),
                italic.or(below.turns[2]),
            ],
            size: self.size.or(below.size),
            ink: self.ink.or_else(|| below.ink.clone()),
            fill: self.fill.or_else(|| below.fill.clone()),
            shade: self.shade.or_else(|| below.shade.clone()),
            parts: (self.parts.0 || below.parts.0, self.parts.1 || below.parts.1),
            ring: self.ring || below.ring,
        }
    }
}

#[derive(Default)]
pub(super) struct Seen<'a> {
    styles: HashMap<&'a str, Layer>,
    defaults: Layer,
    /// 没写用哪个样式的段落、表格各用哪一个。
    plain: Option<&'a str>,
    table: Option<&'a str>,
    /// 表格里的段落，按它在内存里的地方记。
    cells: HashMap<*const El, Cell>,
    /// 一共几格，套在里面的表也算。
    count: usize,
    /// 移动的每一头在叫什么的范围里。两头叫一样的是一处。
    moves: HashMap<*const El, &'a str>,
}

/// 一段里大家共用的。
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Backdrop {
    /// 段落样式给字的格式。
    layer: Layer,
    around: Option<String>,
    table: Table,
    /// 段落样式一路继承下来，是藏还是不藏。
    hidden: bool,
}

/// 一段里的字藏不藏，除了字自己写的还看什么：段落样式算藏还是不藏，和所在的表格。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Setting {
    hidden: bool,
    table: Table,
}

impl Backdrop {
    pub(super) fn setting(&self) -> Setting {
        Setting {
            hidden: self.hidden,
            table: self.table,
        }
    }
}

impl Setting {
    /// 在算不准的表格里，从那边来的字原来不在这一格里，或者段落样式不一样：字上没有写明的，两处藏不藏
    /// 可能不一样。
    pub(super) fn parts(&self, other: &Self) -> bool {
        self.table.doubtful && self != other
    }
}

/// 一截字最后是什么样子。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Look {
    pub veil: Veil,
    pub stress: Stress,
    /// 在带隐藏的表格里藏着，字上却没有直接写明。
    pub bare: bool,
}

/// 粗体、斜体：段落给的，和字自己定下来的（直接写的，文字样式和段落不一样的）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Stress {
    pub ground: [bool; 2],
    pub own: [Option<bool>; 2],
}

impl Stress {
    /// 最后粗不粗、斜不斜。
    pub(super) fn shown(&self) -> [bool; 2] {
        [0, 1].map(|at| self.own[at].unwrap_or(self.ground[at]))
    }

    /// 原件里这样的字，写到 `there` 那里去还是该有的样子：自己带着的跟着字走，别的跟着段落走。
    pub(super) fn kept(&self, there: &Self) -> bool {
        let wanted = Self {
            ground: there.ground,
            ..*self
        };
        there.shown() == wanted.shown()
    }
}

fn on(one: &El) -> bool {
    !matches!(one.attr("w:val"), Some("0" | "false" | "off" | "none"))
}

/// 样式是不是这一类里默认的那个。没写不算，写了的和别的开关一样认。
fn usual(style: &El) -> bool {
    let value = style.attr("w:default");
    value.is_some_and(|one| !matches!(one, "0" | "false" | "off" | "none"))
}

fn colour(one: Option<&El>, key: &str) -> Option<String> {
    let value = one?.attr(key)?.to_ascii_uppercase();
    (value != "AUTO").then_some(value)
}

fn fill(look: &El) -> Option<(String, bool)> {
    let bright = look
        .child("w:highlight")
        .and_then(|one| one.attr("w:val"))
        .and_then(|name| BRIGHT.iter().find(|one| one.0 == name));
    match bright {
        Some(one) => Some((one.1.to_string(), true)),
        None => Some((colour(look.child("w:shd"), "w:fill")?, false)),
    }
}

impl<'a> Seen<'a> {
    /// `styles` 是样式表的根，`parts` 是正文和注文各部件的根。
    pub(super) fn new(styles: Option<&'a El>, parts: impl Iterator<Item = &'a El>) -> Self {
        let mut out = Self::default();
        let mut all_styles: HashMap<&str, &El> = HashMap::new();
        let all = styles.iter().flat_map(|one| &one.kids);
        for one in all.filter(|one| one.name == "w:style") {
            let Some(id) = one.attr("w:styleId") else {
                continue;
            };
            all_styles.insert(id, one);
            if usual(one) {
                match one.attr("w:type") {
                    Some("paragraph") => out.plain = Some(id),
                    Some("table") => out.table = Some(id),
                    _ => {}
                }
            }
        }
        out.styles = layers(&all_styles);
        let usual = styles
            .and_then(|one| one.child("w:docDefaults"))
            .and_then(|one| one.child("w:rPrDefault"))
            .and_then(|one| one.child("w:rPr"));
        out.defaults = Layer::look(usual);
        for part in parts {
            out.gather(part, &Cell::default(), false);
            out.name(part, &mut [None; 2]);
        }
        out
    }

    /// `open`：移走的、移来的各在哪个范围里，它的号和名字。
    fn name(&mut self, element: &'a El, open: &mut [Option<(&'a str, &'a str)>; 2]) {
        for one in &element.kids {
            let id = || one.attr("w:id").unwrap_or_default();
            let nth = usize::from(one.name.starts_with("w:moveTo"));
            match one.name.as_str() {
                "w:moveFromRangeStart" | "w:moveToRangeStart" => {
                    open[nth] = one.attr("w:name").map(|name| (id(), name));
                }
                "w:moveFromRangeEnd" | "w:moveToRangeEnd" => {
                    open[nth].take_if(|one| one.0 == id());
                }
                "w:moveFrom" | "w:moveTo" => {
                    if let Some((_, name)) = open[nth] {
                        self.moves.insert(one, name);
                    }
                    self.name(one, open);
                }
                _ => self.name(one, open),
            }
        }
    }

    /// 移动的这一头叫什么。不在范围里的没有，找不到另一头。
    pub(super) fn moved(&self, element: &El) -> Option<&'a str> {
        self.moves.get(&std::ptr::from_ref(element)).copied()
    }

    fn gather(&mut self, element: &'a El, around: &Cell, within: bool) {
        for one in &element.kids {
            match one.name.as_str() {
                "w:p" if within => {
                    self.cells.insert(one, around.clone());
                }
                "w:p" => {}
                "w:tbl" => {
                    let style = one.child("w:tblPr");
                    let style = style.and_then(|one| one.child("w:tblStyle"));
                    let style = style.and_then(|one| one.attr("w:val")).or(self.table);
                    let style = style.and_then(|id| self.styles.get(id));
                    let cell = Cell {
                        table: style.map(|one| self.table(one)).unwrap_or_default(),
                        ..around.clone()
                    };
                    self.gather(one, &cell, within);
                }
                // 表里套的表，照外层那一格的底色。
                "w:tc" if !within => {
                    let shade = one.child("w:tcPr").and_then(|one| one.child("w:shd"));
                    let cell = Cell {
                        fill: colour(shade, "w:fill"),
                        ..self.placed(around)
                    };
                    self.gather(one, &cell, true);
                }
                "w:tc" => {
                    let cell = self.placed(around);
                    self.gather(one, &cell, true);
                }
                _ => self.gather(one, around, within),
            }
        }
    }

    /// 又一格。
    fn placed(&mut self, around: &Cell) -> Cell {
        self.count += 1;
        let mut cell = around.clone();
        if cell.table.doubtful {
            cell.table.place = self.count;
        }
        cell
    }

    fn table(&self, style: &Layer) -> Table {
        let whole = style.turns[0];
        let written = whole.is_some() || style.parts != (false, false);
        // 文档默认就藏着的，表格里再写怎么算没有量过。
        let hidden = self.defaults.turns[0] == Some(true);
        Table {
            flips: whole == Some(true),
            doubtful: style.parts.0
                || style.parts.1 && whole == Some(true)
                || written && hidden
                || style.ring,
            place: 0,
        }
    }

    pub(super) fn paragraph(&self, element: &El) -> Backdrop {
        let properties = element.child("w:pPr");
        let id = properties.and_then(|one| one.child("w:pStyle"));
        let id = id.and_then(|one| one.attr("w:val")).or(self.plain);
        let layer = id.and_then(|id| self.styles.get(id));
        let layer = layer.cloned().unwrap_or_default();
        let shade = properties.and_then(|one| one.child("w:shd"));
        let cell = self.cells.get(&std::ptr::from_ref(element));
        Backdrop {
            around: colour(shade, "w:fill")
                .or_else(|| layer.shade.clone())
                .or_else(|| cell?.fill.clone()),
            table: cell.map(|one| one.table).unwrap_or_default(),
            hidden: layer.turns[0].unwrap_or(self.defaults.turns[0] == Some(true)),
            layer,
        }
    }

    /// 这样格式的字在这一段里藏不藏、怎么藏的，粗不粗、斜不斜。
    ///
    /// 直接写在字上的说了算。没写的看两头：段落样式一路继承下来是藏还是不藏，文字样式一路继承下来
    /// 是藏还是不藏，没写的都用文档默认。文字样式的和文档默认一样，就照段落的；不一样，就和段落的相反。
    /// 粗体、斜体也这样算。隐藏还要看表格样式，见 [`Table`]。
    pub(super) fn word(&self, back: &Backdrop, direct: Option<&El>) -> Look {
        let id = direct.and_then(|one| one.child("w:rStyle"));
        let id = id.and_then(|one| one.attr("w:val"));
        let named = id.and_then(|id| self.styles.get(id));
        let direct = Layer::look(direct);
        let turn = |at: usize| {
            let usual = self.defaults.turns[at].unwrap_or(false);
            let paragraph = back.layer.turns[at].unwrap_or(usual);
            let word = named.and_then(|one| one.turns[at]).unwrap_or(usual);
            let own = direct.turns[at].or((word != usual).then_some(!paragraph));
            (paragraph, own)
        };
        let [hidden, bold, italic] = [0, 1, 2].map(turn);
        let stress = Stress {
            ground: [bold.0, italic.0],
            own: [bold.1, italic.1],
        };
        let ring = back.layer.ring || named.is_some_and(|one| one.ring);
        let Table {
            flips, doubtful, ..
        } = back.table;
        let hidden = match direct.turns[0] {
            Some(own) => own,
            None => ring || doubtful || hidden.1.unwrap_or(hidden.0) != flips,
        };
        let bare = hidden && direct.turns[0].is_none() && (flips || doubtful);
        let look = |veil| Look { veil, stress, bare };
        if hidden {
            return look(Some(HiddenWhy::Hidden));
        }
        let all = direct.upon(named.unwrap_or(&Layer::default()));
        let all = all.upon(&back.layer).upon(&self.defaults);
        if all.size.is_some_and(|size| size < TINY) {
            return look(Some(HiddenWhy::TooSmall));
        }
        let ground = all.fill.as_ref().map(|one| &*one.0);
        let ground = ground.or(back.around.as_deref()).unwrap_or(PAPER);
        // 没写颜色的也是自动颜色：什么底色上都看得见，只有黑色的突出显示盖得住它。真 Word 里量的。
        let same = match all.ink.as_deref() {
            None | Some("AUTO") => all.fill == Some(("000000".into(), true)),
            Some(ink) => ink == ground,
        };
        look(same.then_some(HiddenWhy::SameColour))
    }
}

/// 每个样式各合起来写了什么，继承几层都算。
fn layers<'a>(styles: &HashMap<&'a str, &'a El>) -> HashMap<&'a str, Layer> {
    let mut done: HashMap<&'a str, Layer> = HashMap::new();
    for &id in styles.keys() {
        // 照着谁，一层层往下找；`round` 是绕回来的那一处。
        let mut path: Vec<(&str, Layer)> = Vec::new();
        let mut met: HashMap<&str, usize> = HashMap::new();
        let mut round = None;
        let mut below = None;
        let mut at = Some(id);
        while let Some(id) = at {
            below = done.get(id).cloned();
            round = met.get(id).copied();
            let (None, None, Some(style)) = (&below, round, styles.get(id)) else {
                break;
            };
            met.insert(id, path.len());
            path.push((id, Layer::style(style)));
            at = style.child("w:basedOn").and_then(|one| one.attr("w:val"));
        }
        let mut below = below.unwrap_or_default();
        if let Some(round) = round {
            // 从绕回来的那一处起，一圈里最近的写了什么算什么。
            for (_, one) in path[round..].iter().rev() {
                below = one.clone().upon(&below);
            }
            below.ring = path[round..].iter().any(|one| one.1.turns[0] == Some(true));
        }
        for (id, one) in path.into_iter().rev() {
            below = one.upon(&below);
            done.insert(id, below.clone());
        }
    }
    done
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
                match seen.word(&seen.paragraph(one), look).veil {
                    Some(HiddenWhy::Hidden) => '1',
                    None => '0',
                    other => panic!("{other:?}"),
                }
            });
            assert_eq!(found.collect::<String>(), answers);
        }
    }
}
