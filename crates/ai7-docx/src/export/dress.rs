//! 字搬了地方、换了段落，看不看得见要和稿面一样，自己带着的粗体、斜体也跟着走：靠段落样式和底色才藏着（或者看得见）的，
//! 到别处要在字上另写明白。怎么算和读原件时是同一个算法，见 [`Sight`]。

use std::collections::HashMap;

use super::{
    Failed,
    veil::Veil,
    write::unchecked,
    xml::{El, Part, Patches, attribute},
};
use crate::import::{Fix, Ground, HiddenWhy, Sight, Stress, Want};

/// 一行字落在哪里：文件里现在这一段，和接受修订以后会并到的那几段。连着几个段落标记都删掉了的，
/// 只接受前面几处也能并过去，中间的每一段都算。
pub(super) struct Grounds {
    here: Ground,
    later: Vec<Ground>,
    /// 新敲的回车退回以后，又会并到的那几段：到了那里，藏着的也得藏着，看得见的也得看得见。
    back: Vec<Ground>,
    /// 收在原件哪一段的段落标记上。别的段来的字是并过来的。
    own: Option<usize>,
    fixes: HashMap<Key, Option<Fix>>,
}

/// 照哪一处的格式（按它在部件里的开头）、原来在第几段、是什么字。
type Key = (Option<usize>, u32, Which);

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Which {
    Kept(Gone),
    /// 新写的，要什么样子。
    Fresh(Veil),
}

/// 原件里的字写成删掉的没有。
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Gone {
    No,
    /// 和后面的段落标记是同一个人连着一起删的：退回、接受都是一起的。
    Along,
    /// 可以单独退回来：段落标记那一处接受了，它就到后一段去了。
    Alone,
}

impl Grounds {
    pub(super) fn new(here: Ground, all: [&[Ground]; 2], own: Option<usize>) -> Self {
        let [mut later, mut back]: [Vec<Ground>; 2] = Default::default();
        for one in all[0] {
            if *one != here && !later.contains(one) {
                later.push(one.clone());
            }
        }
        for one in all[1] {
            if *one != here && !back.contains(one) {
                back.push(one.clone());
            }
        }
        Self {
            later,
            back,
            here,
            own,
            fixes: HashMap::new(),
        }
    }

    fn all(&self) -> impl Iterator<Item = &Ground> {
        self.later.iter().chain([&self.here])
    }

    /// 原件第 `own` 段的字在这里是并过来的、换了样式的，或者接受以后还要并走。
    fn moved(&self, sight: &Sight, own: u32) -> bool {
        let same = || sight.ground(own as usize, None, true) == self.here;
        let stays = self.later.is_empty() && self.back.is_empty();
        self.own != Some(own as usize) || !stays || !same()
    }

    /// 要藏着的字得在字上写明，哪怕算出来本来就藏着：表格样式带着隐藏，动过的字不靠它。
    fn plainly(&self, sight: &Sight, own: u32) -> bool {
        self.all().any(Ground::shaded) && self.moved(sight, own)
    }

    /// 原来就算不准的，原件第 `own` 段的字又动过；`sure` 是不管动没动都另写了的。新写的没有 `own`，看这里的
    /// 表格。
    pub(super) fn doubtful(&self, sight: &Sight, own: Option<(u32, bool)>) -> bool {
        match own {
            Some((own, sure)) => {
                let origin = sight.ground(own as usize, None, true);
                origin.doubtful() && (sure || self.moved(sight, own))
            }
            None => self.all().any(Ground::doubtful),
        }
    }

    /// 原件第 `own` 段的字写在这里，不用问就知道看着一样。
    pub(super) fn still(&self, sight: &Sight, own: u32) -> bool {
        self.later.is_empty()
            && self.back.is_empty()
            && sight.ground(own as usize, None, true) == self.here
            && !self.plainly(sight, own)
    }

    /// 原件里的字，样子和原来一样。`own`：它原来那一段；还在原处的，拒绝以后也要对。`gone`：记成删掉的，
    /// 全部接受以后就没有了，不看那时候的样子；能单独退回来的，只管藏着的到后一段去也藏着。
    /// `homes`：移来的字，退回移动以后会放到什么样的段里。
    pub(super) fn kept(
        &mut self,
        sight: &Sight,
        look: Option<&El>,
        own: (u32, bool),
        gone: Gone,
        homes: Option<&[Ground]>,
    ) -> Option<Fix> {
        let fix = self.stay(sight, look, own, gone);
        if homes.is_none() && self.back.is_empty() {
            return fix;
        }
        // 移来的：退回移动，这一份放回原处去，原处和它后面是什么样的段都要藏着（看得见的都要看得见）。新敲的回车
        // 退回以后并过去的也是。
        let homes = homes.unwrap_or_default();
        let find = |name: &str, key: &str| look?.child(name).map(|one| one.attr(key));
        let origin = sight.ground(own.0 as usize, None, true);
        let veil = sight.sees(&origin, &find);
        let far = homes.iter().chain(&self.later).chain(&self.back);
        // 记成删掉的那一份照原样：原来的写法到了那里就看不见的，不替他补。
        let still =
            |one: &&Ground| gone == Gone::No || veil.is_some() || sight.sees(one, &find).is_none();
        let far: Vec<&Ground> = far.filter(still).chain([&origin]).collect();
        let want = Want {
            veil,
            stress: Stress::default(),
            plainly: veil == Some(HiddenWhy::Hidden),
        };
        // 粗体、斜体不跟着到别处去。
        let (bold, italic) = fix.map_or((None, None), |one| (one.bold, one.italic));
        let fix = Fix {
            bold,
            italic,
            ..sight.fix(&self.here, &far, &find, want).unwrap_or_default()
        };
        (fix != Fix::default()).then_some(fix)
    }

    fn stay(
        &mut self,
        sight: &Sight,
        look: Option<&El>,
        own: (u32, bool),
        gone: Gone,
    ) -> Option<Fix> {
        let origin = sight.ground(own.0 as usize, None, true);
        let later = if gone == Gone::Along {
            &[][..]
        } else {
            &self.later
        };
        let plainly = match gone {
            Gone::No => self.plainly(sight, own.0),
            _ => !later.is_empty() && self.all().any(Ground::shaded),
        };
        if origin == self.here && later.is_empty() && !plainly {
            return None;
        }
        let find = |name: &str, key: &str| look?.child(name).map(|one| one.attr(key));
        let key = (look.map(|one| one.start), own.0, Which::Kept(gone));
        let here = &self.here;
        let fix = self.fixes.entry(key).or_insert_with(|| {
            let want = Want {
                veil: sight.sees(&origin, &find),
                stress: sight.stress(&origin, &find),
                plainly,
            };
            let back = own.1.then_some(&origin);
            let near: Vec<&Ground> = back.into_iter().collect();
            let far: Vec<&Ground> = later.iter().chain(back).collect();
            if gone != Gone::Alone {
                return sight.fix(here, &far, &find, want);
            }
            let fix = sight.fix(
                here,
                &near,
                &find,
                Want {
                    plainly: false,
                    ..want
                },
            );
            if want.veil.is_none() {
                return fix;
            }
            // 粗体、斜体不跟着到后一段去。
            let (bold, italic) = fix.map_or((None, None), |one| (one.bold, one.italic));
            let stress = Stress::default();
            let fix = sight.fix(here, &far, &find, Want { stress, ..want });
            let fix = Fix {
                bold,
                italic,
                ..fix.unwrap_or_default()
            };
            (fix != Fix::default()).then_some(fix)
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
        let plainly = self.all().any(Ground::shaded);
        let (here, later, back) = (&self.here, &self.later, &self.back);
        let fix = self.fixes.entry(key).or_insert_with(|| {
            let origin = sight.ground(own as usize, None, true);
            let others: Vec<&Ground> = later.iter().collect();
            let want = Want {
                veil: want,
                stress: sight.stress(&origin, &find),
                plainly,
            };
            let fix = sight.fix(here, &others, &find, want);
            if back.is_empty() {
                return fix;
            }
            // 粗体、斜体不跟着到那里去。
            let (bold, italic) = fix.map_or((None, None), |one| (one.bold, one.italic));
            let others: Vec<&Ground> = later.iter().chain(back).collect();
            let want = Want {
                stress: Stress::default(),
                plainly: plainly || want.veil == Some(HiddenWhy::Hidden),
                ..want
            };
            let fix = Fix {
                bold,
                italic,
                ..sight.fix(here, &others, &find, want).unwrap_or_default()
            };
            (fix != Fix::default()).then_some(fix)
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

/// 一片里面有几截字，各照哪个 run 的格式、几个字，换行不算。自己不带 run 的照外面的，给空的。注音的上一行、
/// 文本框里的不算。
pub(super) fn spelled(element: &El) -> Vec<(Option<&El>, usize)> {
    fn gather<'e>(element: &'e El, run: Option<&'e El>, found: &mut Vec<(Option<&'e El>, usize)>) {
        match element.name.as_str() {
            "w:t" | "w:delText" => {
                let count = element.text.chars().filter(|one| *one != '\n').count();
                found.push((run, count));
            }
            "w:tab" => found.push((run, 1)),
            "w:rPr" | "w:rt" | "w:txbxContent" | "mc:Fallback" => {}
            _ => {
                let run = if element.name == "w:r" {
                    Some(element)
                } else {
                    run
                };
                element.kids.iter().for_each(|one| gather(one, run, found));
            }
        }
    }
    let mut found = Vec::new();
    gather(element, None, &mut found);
    found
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

/// 批注里没有写样式的一段，字要写什么格式才看得见。本来就看得见的不用写。
pub(super) fn shown(sight: &Sight) -> String {
    let want = Want {
        veil: None,
        stress: Stress::default(),
        plainly: false,
    };
    let fix = sight.fix(&sight.plain(), &[], &|_, _| None, want);
    let own = fix.map(|fix| written(&fix, "w:"));
    let own = own.iter().flatten().map(|one| &*one.1).collect::<String>();
    match own.is_empty() {
        true => own,
        false => format!("<w:rPr>{own}</w:rPr>"),
    }
}

/// `fix` 里的几样，照在格式里的先后。
fn written(fix: &Fix, prefix: &str) -> Vec<(&'static str, String)> {
    let mut own: Vec<(&'static str, String)> = Vec::new();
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
    own
}

/// 照 `look` 写的格式，`fix` 里的几样另写。
pub(super) fn dressed(
    part: &Part,
    look: Option<&El>,
    records: bool,
    fix: &Fix,
    prefix: &str,
) -> String {
    let own = written(fix, prefix);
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
