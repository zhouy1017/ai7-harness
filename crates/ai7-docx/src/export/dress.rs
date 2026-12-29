//! 字搬了地方、换了段落，看不看得见要和稿面一样，自己带着的粗体、斜体也跟着走：靠段落样式和底色才藏着（或者看得见）的，
//! 到别处要在字上另写明白。怎么算和读原件时是同一个算法，见 [`Sight`]。

use std::collections::HashMap;

use super::{
    Failed,
    veil::Veil,
    write::unchecked,
    xml::{El, Part, Patches, attribute},
};
use crate::import::{Fix, Ground, Sight};

/// 一行字落在哪里：文件里现在这一段，和接受修订以后会并到的那几段。连着几个段落标记都删掉了的，
/// 只接受前面几处也能并过去，中间的每一段都算。
pub(super) struct Grounds {
    pub here: Ground,
    pub later: Vec<Ground>,
    fixes: HashMap<Key, Option<Fix>>,
}

/// 照哪一处的格式（按它在部件里的开头）、原来在第几段、是什么字。
type Key = (Option<usize>, u32, Which);

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Which {
    /// 原件里的，是不是删掉的。
    Kept(bool),
    /// 新写的，要什么样子。
    Fresh(Veil),
}

impl Grounds {
    pub(super) fn new(here: Ground, all: &[Ground]) -> Self {
        let mut later: Vec<Ground> = Vec::new();
        for one in all {
            if *one != here && !later.contains(one) {
                later.push(one.clone());
            }
        }
        Self {
            later,
            here,
            fixes: HashMap::new(),
        }
    }

    /// 原件第 `own` 段的字写在这里，不用问就知道看着一样。
    pub(super) fn still(&self, sight: &Sight, own: u32) -> bool {
        self.later.is_empty() && sight.ground(own as usize, None, true) == self.here
    }

    /// 原件里的字，样子和原来一样。`own`：它原来那一段；还在原处的，拒绝以后也要对。`gone`：记成删掉的，
    /// 接受以后没有了，不看那时候的样子；为那时候另写格式，拒绝以后反倒和原件不一样。
    pub(super) fn kept(
        &mut self,
        sight: &Sight,
        look: Option<&El>,
        own: (u32, bool),
        gone: bool,
    ) -> Option<Fix> {
        let origin = sight.ground(own.0 as usize, None, true);
        let later = if gone { &[][..] } else { &self.later };
        if origin == self.here && later.is_empty() {
            return None;
        }
        let find = |name: &str, key: &str| look?.child(name).map(|one| one.attr(key));
        let key = (look.map(|one| one.start), own.0, Which::Kept(gone));
        let here = &self.here;
        let fix = self.fixes.entry(key).or_insert_with(|| {
            let want = (sight.sees(&origin, &find), sight.stress(&origin, &find));
            let back = own.1.then_some(&origin);
            let others: Vec<&Ground> = later.iter().chain(back).collect();
            sight.fix(here, &others, &find, want)
        });
        fix.clone()
    }

    /// 新写的字，藏不藏照稿面，粗体、斜体照它的格式原来在的那一段（原件第 `own` 段）。
    pub(super) fn fresh(
        &mut self,
        sight: &Sight,
        look: Option<&El>,
        own: u32,
        want: Veil,
    ) -> Option<Fix> {
        let find = |name: &str, key: &str| look?.child(name).map(|one| one.attr(key));
        let key = (look.map(|one| one.start), own, Which::Fresh(want));
        let (here, later) = (&self.here, &self.later);
        let fix = self.fixes.entry(key).or_insert_with(|| {
            let origin = sight.ground(own as usize, None, true);
            let others: Vec<&Ground> = later.iter().collect();
            sight.fix(here, &others, &find, (want, sight.stress(&origin, &find)))
        });
        fix.clone()
    }
}

/// 注音这类外壳里面的每一截字，在 `element` 里照先后。文本框里的是另外的段落，不算。
fn inner(element: &El) -> Vec<&El> {
    fn gather<'e>(element: &'e El, found: &mut Vec<&'e El>) {
        for one in &element.kids {
            if one.name == "w:r" {
                found.push(one);
            }
            if one.name != "w:txbxContent" {
                gather(one, found);
            }
        }
    }
    let mut found = Vec::new();
    gather(element, &mut found);
    found
}

/// 这个 run 里面还套着 run。
pub(super) fn layered(run: &El) -> bool {
    !inner(run).is_empty()
}

/// 注音里面的字另有自己的格式，只在外面写明白不够。`xml` 是 `element` 照抄出来的样子。
pub(super) fn inside(
    part: &Part,
    element: &El,
    xml: String,
    prefix: &str,
    mut fix: impl FnMut(Option<&El>) -> Option<Fix>,
) -> Result<String, Failed> {
    let fixes = inner(element)
        .into_iter()
        .map(|one| fix(one.child("w:rPr")));
    let fixes: Vec<Option<Fix>> = fixes.collect();
    if fixes.iter().all(Option::is_none) {
        return Ok(xml);
    }
    let spaces = part.prefixes.iter();
    let spaces = spaces.filter(|one| !one.1.is_empty() && one.1 != "xml");
    let spaces: Result<String, char> = spaces
        .map(|(space, prefix)| Ok(format!(" xmlns:{prefix}=\"{}\"", attribute(space)?)))
        .collect();
    let (open, close) = (format!("<ai7{}>", spaces.map_err(unchecked)?), "</ai7>");
    let whole = Part::parse(format!("{open}{xml}{close}").into_bytes())?;
    let mut patches = Patches::default();
    let runs = inner(&whole.root);
    if runs.len() != fixes.len() {
        return Err(Failed::broken("注音里的字对不上"));
    }
    for (run, fix) in runs.into_iter().zip(&fixes) {
        let Some(fix) = fix else { continue };
        let look = run.child("w:rPr");
        let range = look.map_or(run.open_end..run.open_end, El::range);
        patches.replace(range, dressed(&whole, look, true, fix, prefix));
    }
    patches.apply(&whole.source, open.len()..whole.source.len() - close.len())
}

/// 字的格式里各样的先后（ISO/IEC 29500-1 §17.3.2.28）。
const ORDER: [&str; 40] = [
    "w:rStyle",
    "w:rFonts",
    "w:b",
    "w:bCs",
    "w:i",
    "w:iCs",
    "w:caps",
    "w:smallCaps",
    "w:strike",
    "w:dstrike",
    "w:outline",
    "w:shadow",
    "w:emboss",
    "w:imprint",
    "w:noProof",
    "w:snapToGrid",
    "w:vanish",
    "w:webHidden",
    "w:color",
    "w:spacing",
    "w:w",
    "w:kern",
    "w:position",
    "w:sz",
    "w:szCs",
    "w:highlight",
    "w:u",
    "w:effect",
    "w:bdr",
    "w:shd",
    "w:fitText",
    "w:vertAlign",
    "w:rtl",
    "w:cs",
    "w:em",
    "w:lang",
    "w:eastAsianLayout",
    "w:specVanish",
    "w:oMath",
    "w:rPrChange",
];

/// 不认得的（各家自己加的）排在后面，还在格式的修订记录前面。
fn turn(name: &str) -> usize {
    let found = ORDER.iter().position(|one| *one == name);
    found.unwrap_or(ORDER.len() - 2)
}

/// 照 `look` 写的格式，`fix` 里的几样另写。
pub(super) fn dressed(
    part: &Part,
    look: Option<&El>,
    records: bool,
    fix: &Fix,
    prefix: &str,
) -> String {
    let mut own: Vec<(&str, String)> = Vec::new();
    for (name, value) in [
        ("w:b", fix.bold),
        ("w:i", fix.italic),
        ("w:vanish", fix.vanish),
    ] {
        let Some(value) = value else { continue };
        let value = match value {
            true => String::new(),
            false => format!(" {prefix}val=\"0\""),
        };
        own.push((name, format!("<{prefix}{}{value}/>", &name[2..])));
    }
    if let Some(color) = &fix.color {
        let xml = format!("<{prefix}color {prefix}val=\"{color}\"/>");
        own.push(("w:color", xml));
    }
    if let Some(size) = fix.size {
        own.push(("w:sz", format!("<{prefix}sz {prefix}val=\"{size}\"/>")));
    }
    if let Some(fill) = &fix.fill {
        let xml = format!(
            "<{prefix}shd {prefix}val=\"clear\" {prefix}color=\"auto\" {prefix}fill=\"{fill}\"/>"
        );
        own.push(("w:shd", xml));
    }
    let replaced = |one: &El| {
        // 荧光笔的颜色盖过底色。
        let bright = one.name == "w:highlight" && fix.fill.is_some();
        bright || own.iter().any(|own| own.0 == one.name)
    };
    let kids = look.map_or(&[][..], |one| &one.kids[..]).iter();
    let kids = kids.filter(|one| !replaced(one) && (records || one.name != "w:rPrChange"));
    let mut all: Vec<(usize, &str)> = kids
        .map(|one| (turn(&one.name), part.slice(one.range())))
        .collect();
    for (name, xml) in &own {
        let at = all.iter().position(|one| one.0 > turn(name));
        all.insert(at.unwrap_or(all.len()), (turn(name), xml));
    }
    let inner: String = all.into_iter().map(|one| one.1).collect();
    format!("<{prefix}rPr>{inner}</{prefix}rPr>")
}
