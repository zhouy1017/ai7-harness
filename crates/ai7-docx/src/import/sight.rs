//! 一截字放在哪一段里看不看得见、粗不粗；该藏的没藏、不该藏的藏了，要改哪几样格式。
//!
//! 和读原件时标“看不见的字”是同一个算法。导出搬动、新写的字靠它，写完也按同一个算法核。

use super::{
    HiddenWhy,
    read::hidden,
    styles::{AUTO, Look, Shade, Styles, measured},
    xml::on,
};

/// 没写底色的，纸是白的。
pub(super) const PAPER: &str = "FFFFFF";
/// 比这小的（单位是半磅），看不见。
pub(super) const TINY: u32 = 4;

/// 原件的一段，和它的字看不看得见有关的几样。
#[derive(Debug, Clone, Default)]
pub(super) struct Spot {
    pub style: Option<String>,
    /// 段落自己写的底色，和所在格子的底色。
    pub fill: Option<String>,
    pub cell: Option<String>,
    /// 所在的表格带来的隐藏，和是第几个格子。
    pub shade: Shade,
    pub place: u32,
}

pub(crate) struct Sight {
    pub(super) styles: Styles,
    /// 和 [`Document::paragraphs`](crate::model::Document::paragraphs) 一一对应。
    pub(super) spots: Vec<Spot>,
    /// 每条批注里的每个字藏不藏，和 [`Document::comments`](crate::model::Document::comments) 一一对应。
    pub(super) said: Vec<Vec<Option<HiddenWhy>>>,
}

/// 一段里大家共用的：段落样式给字的格式，和段落的底色。
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Ground {
    look: Look,
    around: Option<String>,
    /// 段落样式写坏了，当藏着。
    veiled: bool,
    shade: Shade,
    /// 在算不准的表格里，是哪一格：换一格，藏不藏就可能不一样。
    place: Option<u32>,
}

/// 字的格式里要另写的几样。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Fix {
    pub vanish: Option<bool>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub color: Option<String>,
    pub size: Option<u32>,
    pub fill: Option<String>,
}

/// 要一截字最后是什么样子。
#[derive(Clone, Copy)]
pub(crate) struct Want {
    pub veil: Option<HiddenWhy>,
    pub stress: Stress,
    /// 要藏着的，算出来已经藏着也在字上写明。
    pub plainly: bool,
}

/// 字自己带着的粗体、斜体：文字样式让它和段落的不一样，到哪里都还是这个样子。跟着段落走的，和直接写在
/// 字上、到哪里都一样的，没有。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Stress {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
}

/// 字的格式里叫这个名字的那一样，和它的这个属性。没写这一样的没有。
pub(crate) type Find<'f, 'e> = &'f dyn Fn(&str, &str) -> Option<Option<&'e str>>;

/// 压在这个底色上看得清的颜色。
fn clear(ground: &str) -> &'static str {
    let part = |at: usize| u32::from_str_radix(ground.get(at..at + 2)?, 16).ok();
    match (part(0), part(2), part(4)) {
        (Some(red), Some(green), Some(blue)) if red * 3 + green * 6 + blue < 1280 => "FFFFFF",
        _ => "000000",
    }
}

fn small(look: &Look) -> bool {
    look.size.is_some_and(|size| size < TINY)
}

impl Ground {
    /// 在带隐藏的表格里。
    pub(crate) fn shaded(&self) -> bool {
        self.shade.any()
    }

    /// 在算不准的表格里：只管几行几列的条件里写了隐藏。
    pub(crate) fn doubtful(&self) -> bool {
        self.shade.doubtful
    }

    /// 只看样子，不管是哪一格。
    pub(crate) fn placeless(self) -> Self {
        Self {
            place: None,
            ..self
        }
    }

    fn under(&self, look: &Look) -> String {
        let fill = look.fill.clone().or_else(|| self.around.clone());
        fill.unwrap_or_else(|| PAPER.into())
    }

    fn sees(&self, look: &Look) -> Option<HiddenWhy> {
        hidden(look, self.around.as_deref(), "字")
    }
}

impl Fix {
    fn over(&self, mut look: Look) -> Look {
        look.under(&Look {
            vanish: self.vanish,
            bold: self.bold,
            italic: self.italic,
            color: self.color.clone(),
            fill: self.fill.clone(),
            lit: false,
            size: self.size,
        });
        look
    }
}

impl Sight {
    /// 照原件的这一段。`style`：换成了别的段落样式的；`cell`：还在不在原来的格子里。
    pub(crate) fn ground(
        &self,
        paragraph: usize,
        style: Option<Option<&str>>,
        cell: bool,
    ) -> Ground {
        let spot = &self.spots[paragraph];
        let resolved = self
            .styles
            .paragraph(style.unwrap_or(spot.style.as_deref()));
        let around = spot.fill.clone().or(resolved.props.fill);
        let shade = if cell { spot.shade } else { Shade::default() };
        Ground {
            look: resolved.look,
            around: around.or_else(|| spot.cell.clone().filter(|_| cell)),
            veiled: resolved.veiled,
            shade,
            place: shade.doubtful.then_some(spot.place),
        }
    }

    /// 没有写样式、不在表格里的一段。
    pub(crate) fn plain(&self) -> Ground {
        let resolved = self.styles.paragraph(None);
        Ground {
            look: resolved.look,
            around: resolved.props.fill,
            veiled: resolved.veiled,
            shade: Shade::default(),
            place: None,
        }
    }

    fn look(&self, ground: &Ground, find: Find<'_, '_>) -> Look {
        let style = find("w:rStyle", "w:val").flatten();
        let direct = Look::gather(find);
        self.styles
            .word(&ground.look, (ground.veiled, ground.shade), style, &direct)
    }

    /// 这样格式的字放在这里，藏不藏、怎么藏的。
    pub(crate) fn sees(&self, ground: &Ground, find: Find<'_, '_>) -> Option<HiddenWhy> {
        ground.sees(&self.look(ground, find))
    }

    /// 这样格式的字在这里，粗体、斜体有哪样是它自己带着的。
    pub(crate) fn stress(&self, ground: &Ground, find: Find<'_, '_>) -> Stress {
        let look = self.look(ground, find);
        let own = |name: &str, word: Option<bool>, paragraph: Option<bool>| {
            let carried = find(name, "w:val").is_none() && word != Some(paragraph == Some(true));
            word.filter(|_| carried)
        };
        Stress {
            bold: own("w:b", look.bold, ground.look.bold),
            italic: own("w:i", look.italic, ground.look.italic),
        }
    }

    /// 要这样格式的字放在 `here` 照 `want` 的样子藏着（或者看得见）、粗着、斜着，另写哪几样。
    /// `others`：接受、拒绝修订以后它会到那样的段里去，到那时也要是这个样子。不用另写的没有。
    pub(crate) fn fix(
        &self,
        here: &Ground,
        others: &[&Ground],
        find: Find<'_, '_>,
        Want {
            veil: want,
            stress,
            plainly,
        }: Want,
    ) -> Option<Fix> {
        let look = self.look(here, find);
        let mut fix = Fix::default();
        // 要看得见，写什么颜色。字自己带着底色的，到哪里都压在那上面；别的写成自动颜色：接受、拒绝修订以后落到
        // 深底、浅底上都看得见，写死了黑的白的就不一定。没有量过的底色上，原来不是自动颜色的，不拿它去猜。
        let sure = |ground: &&Ground| {
            let look = self.look(ground, find);
            look.automatic() || measured(&ground.under(&look))
        };
        let sure = look.fill.is_none() && others.iter().chain([&here]).all(sure);
        let clear = |ground: &str| if sure { AUTO } else { clear(ground) };
        for ground in others.iter().chain([&here]) {
            let look = self.look(ground, find);
            fix.bold = fix
                .bold
                .or(stress.bold.filter(|_| look.bold != stress.bold));
            fix.italic = fix
                .italic
                .or(stress.italic.filter(|_| look.italic != stress.italic));
        }
        if here.sees(&look) != want {
            if want == Some(HiddenWhy::Hidden) {
                fix.vanish = Some(true);
            } else if look.vanish == Some(true) {
                fix.vanish = Some(false);
            }
            match want {
                Some(HiddenWhy::Hidden) => {}
                Some(HiddenWhy::TooSmall) => fix.size = (!small(&look)).then_some(2),
                _ => {
                    // 没有写多大的是五号字。
                    let usual = here.look.size.filter(|&size| size >= TINY).unwrap_or(21);
                    fix.size = small(&look).then_some(usual);
                    let ground = here.under(&look);
                    let same = look.color.as_ref() == Some(&ground) || look.blotted();
                    if want.is_some() {
                        fix.color = (!same).then_some(ground);
                    } else if same {
                        let usual = here.look.color.clone().filter(|one| *one != ground);
                        let usual = usual.filter(|one| one != AUTO || !look.lit);
                        fix.color = Some(usual.unwrap_or_else(|| clear(&ground).into()));
                    }
                }
            }
        }
        let seen = |fix: &Fix, ground: &Ground| ground.sees(&fix.over(self.look(ground, find)));
        let settled = |fix: &Fix| {
            let mut all = others.iter().chain([&here]);
            all.all(|ground| seen(fix, ground) == want)
        };
        if !settled(&fix) {
            // 现在靠段落才是这个样子的，写到字上，到哪里都一样。缺哪样写哪样：写多了，全部拒绝以后又到了
            // 别的底色上，反倒和原件不一样。
            let now = fix.over(look);
            let ground = here.under(&now);
            let elsewhere = |other: &&Ground| other.under(&self.look(other, find)) != ground;
            let fill = others.iter().any(elsewhere).then(|| ground.clone());
            // 为了看得见换上的颜色，到了那边又和底色一样：也写成自动颜色。
            let kept = now
                .color
                .clone()
                .filter(|_| fix.color.is_none() || want.is_some());
            let color = kept.unwrap_or_else(|| clear(&ground).into());
            // 哪里也不藏着的，不多写一个“不隐藏”：头一行、头一列的条件里带隐藏的表格，多写了它，Word 导成
            // PDF 反而没有字。
            let veiled = |ground: &&Ground| self.look(ground, find).vanish == Some(true);
            if want == Some(HiddenWhy::Hidden) {
                fix.vanish = Some(true);
            } else if others.iter().chain([&here]).any(veiled) {
                fix.vanish = Some(false);
            }
            if !settled(&fix) {
                fix.size = Some(now.size.unwrap_or(21));
            }
            if !settled(&fix) {
                fix.color = Some(color);
            }
            if !settled(&fix) {
                fix.fill = fill;
            }
        }
        let written = find("w:vanish", "w:val").map(on) == Some(true);
        if plainly && want == Some(HiddenWhy::Hidden) && !written {
            fix.vanish = Some(true);
        }
        (fix != Fix::default()).then_some(fix)
    }

    /// 每条批注里的每个字藏不藏。
    pub(crate) fn said(&self) -> &[Vec<Option<HiddenWhy>>] {
        &self.said
    }

    /// 原件的第几段在第几个格子里，套在里面的表也一格格数。不在格子里的是 0。
    pub(crate) fn cell(&self, paragraph: usize) -> u32 {
        self.spots.get(paragraph).map_or(0, |spot| spot.place)
    }

    /// 原件的这一段用的段落样式。
    pub(crate) fn style(&self, paragraph: usize) -> Option<&str> {
        self.spots[paragraph].style.as_deref()
    }
}
