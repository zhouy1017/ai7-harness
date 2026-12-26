//! 不调模型，从正文里看这本书是什么年代、什么语体，先定一份审阅标准（FR-REF-066、069）。
//!
//! 只认正文里看得见的：用字、虚词、章回套语、引号样式、落款的年份。作者是谁不看。
//! 拿不准的取较宽的一档。各章分开看：今人写的导读和旧作正文各定各的。

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{
        Basis, Level, PartStandard, Quoted, ReviewStandard, SetBy, Standard, StandardPart,
    },
};

use crate::{
    context::{Form, Paragraph, is_verse},
    matching::Text,
};

/// 简体、繁体还是混着。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Script {
    Simplified,
    Traditional,
    Mixed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assessment {
    /// 落款里写明的写作年份。故事里提到的年份不算。
    pub written_year: Option<u16>,
    pub script: Script,
    /// 全书一份，另有导读、引文、诗词的。由 AI7 定。依据都在各自的 `basis` 里。
    pub standard: ReviewStandard,
}

/// 章回小说和文言、旧白话的几样痕迹。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Mark {
    /// “且听下回分解”“第几回”。
    Chaptered,
    /// 文言虚词多。
    Classical,
    /// 只用“他”，不用“她”。
    OnePronoun,
    /// 问话用“么”，不用“吗”。
    MoQuestion,
    /// “那里”作“哪里”。
    NaAsWhich,
    /// “著”作助词。
    ZhuParticle,
    /// 直角引号。
    CornerQuotes,
}

impl Mark {
    fn says(self) -> &'static str {
        match self {
            Self::Chaptered => "章回小说的套语或回目",
            Self::Classical => "文言虚词多",
            Self::OnePronoun => "指人不分“他”“她”",
            Self::MoQuestion => "问话用“么”不用“吗”",
            Self::NaAsWhich => "用“那”作“哪”",
            Self::ZhuParticle => "用“著”作助词",
            Self::CornerQuotes => "用直角引号",
        }
    }

    fn allowed(self) -> Option<&'static str> {
        match self {
            Self::OnePronoun => Some("“他”兼指女性和事物"),
            Self::MoQuestion => Some("“么”作疑问语气词"),
            Self::NaAsWhich => Some("“那”作“哪”"),
            Self::ZhuParticle => Some("“著”作助词"),
            Self::CornerQuotes => Some("直角引号『』「」"),
            Self::Chaptered | Self::Classical => None,
        }
    }
}

/// 一批段落里看到的东西。
#[derive(Default)]
struct Seen {
    chars: usize,
    old: Vec<(Mark, Option<Quoted>)>,
    /// 今天白话才有的几个字出现了几种。
    modern: Vec<(char, Quoted)>,
    year: Option<(u16, Quoted)>,
    quotation: Option<Quoted>,
    verse: Option<Quoted>,
}

pub fn assess(paragraphs: &[Paragraph]) -> Assessment {
    let whole = look(paragraphs.iter());
    // 章：按给的章号分；导读另看。
    let mut chapters: Vec<(ChapterId, Vec<&Paragraph>)> = Vec::new();
    for one in paragraphs {
        let Some(chapter) = one.chapter else { continue };
        match chapters.iter_mut().find(|(id, _)| *id == chapter) {
            Some((_, held)) => held.push(one),
            None => chapters.push((chapter, vec![one])),
        }
    }
    let introductions: Vec<(ChapterId, Seen)> = chapters
        .iter()
        .filter(|(_, held)| held.iter().any(|one| introduces(one)))
        .map(|(id, held)| (*id, look(held.iter().copied())))
        .filter(|(_, seen)| seen.old.is_empty() && seen.modern.len() >= 2)
        .collect();
    let body = if introductions.is_empty() {
        None
    } else {
        Some(look(paragraphs.iter().filter(|one| {
            !introductions.iter().any(|(id, _)| one.chapter == Some(*id))
        })))
    };
    let seen = body.as_ref().unwrap_or(&whole);
    let book = standard(seen);

    let mut parts = Vec::new();
    if !introductions.is_empty() && book.level != Level::Contemporary {
        let mut basis: Vec<Basis> = Vec::new();
        for (_, seen) in &introductions {
            basis.extend(modern_basis(seen));
        }
        parts.push(PartStandard {
            part: StandardPart::Chapters {
                chapters: introductions.iter().map(|(id, _)| *id).collect(),
            },
            standard: Standard {
                level: Level::Contemporary,
                allowed: Vec::new(),
                strict: Vec::new(),
                basis,
                set_by: SetBy::Ai7,
            },
        });
    }
    // 引来的旧诗文照原样，不按正文的尺子。
    if book.level != Level::Original {
        let kept = [
            (StandardPart::Verse {}, &seen.verse, "正文里引了诗词"),
            (StandardPart::Quotations {}, &seen.quotation, "正文里有引文"),
        ];
        for (part, found, says) in kept {
            let Some(found) = found else { continue };
            parts.push(PartStandard {
                part,
                standard: Standard {
                    level: Level::Original,
                    allowed: Vec::new(),
                    strict: Vec::new(),
                    basis: vec![Basis {
                        says: says.to_owned(),
                        seen: Some(found.clone()),
                    }],
                    set_by: SetBy::Ai7,
                },
            });
        }
    }

    Assessment {
        written_year: seen.year.as_ref().map(|(year, _)| *year),
        script: script(paragraphs),
        standard: ReviewStandard { book, parts },
    }
}

fn introduces(one: &Paragraph) -> bool {
    one.form == Form::Heading
        && [
            "导读",
            "导言",
            "出版说明",
            "出版前言",
            "编者",
            "解读",
            "赏析",
            "校注说明",
        ]
        .iter()
        .any(|word| one.text.contains(word))
}

fn standard(seen: &Seen) -> Standard {
    let strong = seen
        .old
        .iter()
        .any(|(mark, _)| matches!(mark, Mark::Chaptered | Mark::Classical));
    let old = seen.old.len();
    let modern = seen.modern.len();
    let year = seen.year.as_ref().map(|(year, _)| *year);
    let early = year.is_some_and(|year| year < 1950);
    let level = if strong || old >= 2 || (early && old >= 1) {
        Level::Original
    } else if old == 1 || early || year.is_some_and(|year| year < 1979) {
        Level::Light
    } else if modern >= 2 || (year.is_some() && modern >= 1) {
        Level::Contemporary
    } else {
        // 看不出来，取较宽的。
        Level::Light
    };

    let mut basis: Vec<Basis> = seen
        .old
        .iter()
        .map(|(mark, at)| Basis {
            says: mark.says().to_owned(),
            seen: at.clone(),
        })
        .collect();
    if let Some((year, at)) = &seen.year {
        basis.push(Basis {
            says: format!("落款写于 {year} 年"),
            seen: Some(at.clone()),
        });
    }
    if level == Level::Contemporary {
        basis.extend(modern_basis(seen));
    }
    if basis.is_empty() {
        basis.push(Basis {
            says: "正文里看不出写作年代，先取较宽的一档".to_owned(),
            seen: None,
        });
    }
    let allowed = if level == Level::Contemporary {
        Vec::new()
    } else {
        seen.old
            .iter()
            .filter_map(|(mark, _)| mark.allowed().map(str::to_owned))
            .collect()
    };
    Standard {
        level,
        allowed,
        strict: Vec::new(),
        basis,
        set_by: SetBy::Ai7,
    }
}

fn modern_basis(seen: &Seen) -> impl Iterator<Item = Basis> {
    seen.modern.iter().map(|(one, at)| Basis {
        says: format!("用“{one}”，是今天的白话"),
        seen: Some(at.clone()),
    })
}

fn look<'a>(paragraphs: impl Iterator<Item = &'a Paragraph>) -> Seen {
    let mut seen = Seen::default();
    let paragraphs: Vec<&Paragraph> = paragraphs.collect();
    // 每一样：出现几次、第一处在哪。
    let mut counts: std::collections::BTreeMap<&str, (usize, Option<Quoted>)> = Default::default();
    for (nth, paragraph) in paragraphs.iter().enumerate() {
        let text = paragraph.text.as_str();
        seen.chars += text.chars().count();
        let view = Text::new(paragraph);
        let quoted = |byte: usize, length: usize| Quoted {
            at: view.position(byte..byte + length),
            quote: text[byte..byte + length].to_owned(),
        };
        let mut count = |key: &'static str, needle: &str| {
            for (byte, _) in text.match_indices(needle) {
                let held = counts.entry(key).or_default();
                held.0 += 1;
                held.1.get_or_insert_with(|| quoted(byte, needle.len()));
            }
        };
        for needle in ["且听下回分解", "话说", "却说", "看官"] {
            count("formula", needle);
        }
        for needle in ["矣", "焉", "哉", "乎", "曰"] {
            count("classical", needle);
        }
        for needle in ["他", "她", "它", "吗", "哪"] {
            count(needle, needle);
        }
        for needle in ["么？", "么?", "么，你", "么！"] {
            count("mo", needle);
        }
        for needle in [
            "那里知道",
            "那里有",
            "那知",
            "那能",
            "那见",
            "那里还",
            "那里肯",
        ] {
            count("na", needle);
        }
        for needle in [
            "笑著", "看著", "听著", "坐著", "站著", "拿著", "说著", "道著", "带著", "走著", "跟著",
            "望著", "等著", "念著", "陪著", "吃著",
        ] {
            count("zhu", needle);
        }
        for needle in ["『", "「"] {
            count("corner", needle);
        }
        count("curly", "“");

        if text.starts_with('第') && text.chars().take(8).any(|one| one == '回') {
            count("return", "第");
        }
        let last = nth + 1 == paragraphs.len()
            || paragraphs[nth + 1].form == Form::Heading
            || paragraphs[nth + 1].chapter != paragraph.chapter;
        if let Some(year) = signed_year(text, last || nth < 3)
            && seen.year.as_ref().is_none_or(|(held, _)| year < *held)
        {
            seen.year = Some((year, quoted(0, text.len())));
        }
        if seen.verse.is_none() && (paragraph.form == Form::Verse || is_verse(text)) {
            seen.verse = Some(quoted(0, text.len()));
        }
        if seen.quotation.is_none() && paragraph.form == Form::Quotation {
            seen.quotation = Some(quoted(0, text.len()));
        }
    }

    let times = |key: &str| counts.get(key).map_or(0, |one| one.0);
    let at = |key: &str| counts.get(key).and_then(|one| one.1.clone());
    let mut mark = |mark: Mark, there: bool, key: &str| {
        if there {
            seen.old.push((mark, at(key)));
        }
    };
    mark(
        Mark::Chaptered,
        times("return") >= 2 || times("formula") >= 3,
        "formula",
    );
    mark(
        Mark::Classical,
        times("classical") >= 5 && times("classical") * 1000 >= seen.chars * 4,
        "classical",
    );
    mark(
        Mark::OnePronoun,
        times("他") >= 10 && times("她") == 0,
        "他",
    );
    mark(Mark::MoQuestion, times("mo") >= 2 && times("吗") == 0, "mo");
    mark(Mark::NaAsWhich, times("na") >= 2, "na");
    mark(Mark::ZhuParticle, times("zhu") >= 3, "zhu");
    mark(
        Mark::CornerQuotes,
        times("corner") >= 5 && times("corner") > times("curly"),
        "corner",
    );
    for one in ["吗", "哪", "她", "它"] {
        // 偶尔一处不算数。
        if times(one) >= 2 {
            let first = at(one).expect("数到了就有第一处");
            seen.modern
                .push((one.chars().next().expect("一个字"), first));
        }
    }
    seen
}

/// 落款里的年份：括起来的日期，或“某年某月某日某某记”。故事里说到的年份不是。
fn signed_year(text: &str, at_an_end: bool) -> Option<u16> {
    let text = text.trim();
    if !at_an_end || text.chars().count() > 40 {
        return None;
    }
    if ["出版", "版次", "印刷", "ISBN", "印次"]
        .iter()
        .any(|word| text.contains(word))
    {
        return None;
    }
    let bracketed = text.starts_with(['（', '(', '〔']);
    let inner = text.trim_start_matches(['（', '(', '〔']);
    let (year, rest) = read_year(inner)?;
    if !rest.starts_with('年') {
        return None;
    }
    let dated_only = rest.chars().all(|one| {
        "年月日元初末春夏秋冬夜晨之一二三四五六七八九十〇零0123456789。，）)〕 、".contains(one)
    });
    let colophon = ["记", "写", "识", "序于", "书于", "于"]
        .iter()
        .any(|word| rest.contains(word))
        && text.ends_with(['。', '记', '识', '）', ')', '写', '序']);
    (bracketed || dated_only || colophon).then_some(year)
}

/// 开头的年份，公元或民国，连同后面剩下的字。
fn read_year(text: &str) -> Option<(u16, &str)> {
    let digit = |one: char| {
        one.to_digit(10)
            .or_else(|| {
                "〇一二三四五六七八九"
                    .chars()
                    .position(|d| d == one)
                    .map(|d| d as u32)
            })
            .or_else(|| (one == '零' || one == '○').then_some(0))
    };
    if let Some(rest) = text.strip_prefix("民国") {
        let mut year = 0u32;
        let mut end = 0;
        for (at, one) in rest.char_indices() {
            match one {
                '十' => year = if year == 0 { 10 } else { year * 10 },
                _ => match digit(one) {
                    Some(d) if year > 0 && year.is_multiple_of(10) => year += d,
                    Some(d) => year = year * 10 + d,
                    None => break,
                },
            }
            end = at + one.len_utf8();
        }
        return (1..=38)
            .contains(&year)
            .then(|| (1911 + year as u16, &rest[end..]));
    }
    let mut chars = text.char_indices();
    let mut year = 0u32;
    for _ in 0..4 {
        let (_, one) = chars.next()?;
        year = year * 10 + digit(one)?;
    }
    let end = chars.next().map_or(text.len(), |(at, _)| at);
    (1600..=2100)
        .contains(&year)
        .then(|| (year as u16, &text[end..]))
}

fn script(paragraphs: &[Paragraph]) -> Script {
    const PAIRS: &str =
        "個个 們们 這这 來来 說说 時时 國国 過过 會会 對对 與与 為为 學学 點点 開开 關关";
    let (mut traditional, mut simplified) = (0usize, 0usize);
    for one in paragraphs.iter().flat_map(|one| one.text.chars()) {
        for pair in PAIRS.split_whitespace() {
            let mut pair = pair.chars();
            if pair.next() == Some(one) {
                traditional += 1;
            } else if pair.next() == Some(one) {
                simplified += 1;
            }
        }
    }
    if traditional * 10 <= simplified {
        Script::Simplified
    } else if simplified * 10 <= traditional {
        Script::Traditional
    } else {
        Script::Mixed
    }
}
