//! 不调模型，从正文里看这本书是什么年代的写法，先定一份审阅标准（FR-REF-066、069）。
//!
//! 它给模型的判断作参考，模型用不了时直接用。错把旧作定严比错把当代稿定宽严重得多，所以：
//!
//! 1. 只在原貌保留和轻度规范之间选，不定当代标准：旧作和今人的赏析混在一起时，这里分不清。
//!    当代标准由模型或编辑定。
//! 2. 两样以上旧痕迹，或者两条回目、文言，或者篇末写着早年的日期，定原貌保留。不够的取轻度规范，
//!    其中自己有够多旧痕迹的章另定原貌保留。
//! 3. 今天才有的东西（1979 年以后的落款，民国时还没有的事物）都写进依据，写明在哪一章，不改变档位。
//!    只防着一件事：今人加的章再长，也不能把旧作的旧痕迹冲淡。除开这些章再看一遍，看得出是旧作的，
//!    剩下的几章都照原貌保留。
//! 4. 写作年代只看书末、篇末写明的落款，拿不准就空着；篇末读得出的年份都写进依据。落款是作者的还是后人序跋的，
//!    题目上不一定看得出，所以：
//!    - 落款要管得到差不多全书。一两篇落了款的，别的只能有一张扉页；三篇以上看得出是作者的习惯，九成就算。
//!      没有落款的序跋也算在“别的”里，旧作可能就夹在它那一章。
//!    - 落款前几段里有一个题目（“按：……”），或者旁边另起一行写着认不出的名字，说不准是谁的，空着。
//!    - 几处年份要连得上，最晚的一年不能只有一两篇写着。
//!    - 别处还有一行日期对不上，序跋写得比正文还早，或者正文说到了那时没有的事物，就空着。
//!    - 有回目、文言的书，落款多半是后人写的，空着。
//!    - 题目写明是序跋、说明、附录的，编者、校者、出版社写的，不当作写作年代，也不碍着正文的。
//!
//! 作者是谁不看，注释不看：注释常是后人加的。数都在 `tuning.rs`。

use std::{
    cell::LazyCell,
    collections::{BTreeSet, HashMap},
    ops::{Range, RangeInclusive},
};

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{
        Basis, Level, PartStandard, Quoted, ReviewStandard, SetBy, Standard, StandardPart,
    },
};
use ai7_text::Lexicon;

use crate::{
    colophon::{self, Dated, Stands, chars, digit, prose},
    context::{Context, Form, Paragraph, is_verse, spans},
    matching::{Edges, Text},
    tuning::{
        CLASSICAL_PER_THOUSAND, CLASSICAL_TIMES, EARLY_BEFORE, HABIT, NOTE_PARAGRAPHS, OLD_KINDS,
        OLD_TIMES, RETURNS, SIGNED_PERCENT, TITLE_CHARS, TITLE_PAGE_CHARS, TODAY_FROM, YEARS_APART,
    },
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
    /// 正文的落款写明的写作年份，从最早的一处到最晚的一处；只有一处时两头相同。序跋、附录的不算。
    /// 没有写明，管不到差不多全书，或者几处对不上，是空的，看 `standard` 里的依据。
    pub written: Option<RangeInclusive<u16>>,
    pub script: Script,
    /// 全书一份，另有旧作的章、引文、诗词的。由 AI7 定，没有当代标准。看到的今天的东西都在全书那份的
    /// 依据里。
    pub standard: ReviewStandard,
}

/// 同一个意思，旧的写法和今天的写法。旧的有几处、又比今天的多，才算一样旧痕迹。
struct Way {
    says: &'static str,
    allowed: &'static str,
    old: &'static [char],
    new: &'static [char],
    /// 看前后两个字，这一处是不是这个用法。
    fits: fn(Option<char>, Option<char>) -> bool,
}

const WAYS: [Way; 4] = [
    Way {
        says: "问话用“么”不用“吗”",
        allowed: "“么”作疑问语气词",
        old: &['么', '麼'],
        new: &['吗', '嗎'],
        fits: |before, after| one_of(after, "？?！!") && !one_of(before, "什甚怎这這那多要"),
    },
    Way {
        says: "句末用“罢”不用“吧”",
        allowed: "“罢”作语气词",
        old: &['罢', '罷'],
        new: &['吧'],
        // “也罢、作罢、说罢”今天也说。
        fits: |before, after| one_of(after, "，。！？!?…—；、”』」") && !one_of(before, "也作说說"),
    },
    Way {
        says: "用“著”作助词",
        allowed: "“著”作助词",
        old: &['著'],
        new: &['着'],
        // “名著、著作”这些词里的不是助词。
        fits: |before, after| {
            !one_of(before, "名专專原显顯土编編卓昭论論译譯巨遗遺")
                && !one_of(after, "名作述者书書录錄称稱")
        },
    },
    Way {
        says: "用直角引号",
        allowed: "直角引号『』「」",
        old: &['「', '『'],
        new: &['“'],
        fits: |_, _| true,
    },
];

fn one_of(one: Option<char>, these: &str) -> bool {
    one.is_some_and(|one| these.contains(one))
}

/// 民国时还没有的事物。有别的旧义的不收：“短信”是短的信，“邮箱”是信筒，“快递”那时就有。
const TODAYS: [&str; 12] = [
    "手机",
    "电脑",
    "网络",
    "互联网",
    "网站",
    "微信",
    "微博",
    "电子邮件",
    "超市",
    "空调",
    "高铁",
    "二维码",
];

/// 一章。没有章号的，标题段当作分界；连标题样式也没有的，后面接着正文的一行短话当作标题。
struct Section<'a> {
    chapter: Option<ChapterId>,
    held: Vec<&'a Paragraph>,
    pieces: Vec<Piece>,
    dates: Vec<Dated>,
}

/// 从题目到题目算一篇。题目认标题样式，也认普通的一行。
struct Piece {
    at: Range<usize>,
    /// 是序跋、说明、附录，不是正文。
    beside: bool,
}

/// 一样旧痕迹。
struct Trace {
    says: &'static str,
    /// 本书容许的写法。回目和文言没有：它们是体裁。
    allowed: Option<&'static str>,
    /// 只有这一样，也够定原貌保留。
    enough: bool,
    at: Quoted,
}

/// 几章里看到的东西。
struct Seen {
    old: Vec<Trace>,
    /// [`TODAYS`] 里说到了哪几样，各自的第一处。
    todays: Vec<(&'static str, Quoted)>,
}

impl Seen {
    fn plainly_old(&self) -> bool {
        self.old.len() >= OLD_KINDS || self.old.iter().any(|one| one.enough)
    }

    /// 有回目，哪怕只有一回，或者是文言。
    fn old_kind(&self) -> bool {
        self.old.iter().any(|one| one.allowed.is_none())
    }
}

impl Section<'_> {
    /// 每一行日期里的每一个年份。
    fn years(&self) -> impl Iterator<Item = (&Dated, u16)> + Clone {
        let dates = self.dates.iter();
        dates.flat_map(|one| one.line.years.iter().map(move |year| (one, *year)))
    }

    /// 依据里怎样称呼这一章：开头那一行，太长的只取前面几个字。
    fn name(&self) -> String {
        let mut lines = self.held.iter().map(|one| one.text.trim());
        let title = lines.find(|one| !one.is_empty()).unwrap_or_default();
        match title.char_indices().nth(TITLE_CHARS) {
            Some((end, _)) => format!("“{}……”", &title[..end]),
            None => format!("“{title}”"),
        }
    }
}

pub fn assess(paragraphs: &[Paragraph]) -> Assessment {
    let sections = sections(paragraphs);
    let each: Vec<Seen> = sections.iter().map(|one| look([one])).collect();
    let whole = look(&sections);
    // 有今天的东西、自己又没有旧痕迹的章，多半是今人加的。除开它们再看一遍。
    let added = |nth: &usize| {
        let signed =
            |(one, year): (&Dated, u16)| (one.closing || one.is_colophon()) && year >= TODAY_FROM;
        let today = !each[*nth].todays.is_empty() || sections[*nth].years().any(signed);
        today && each[*nth].old.is_empty()
    };
    let others: Vec<usize> = (0..sections.len()).filter(|nth| !added(nth)).collect();
    let rest = look(others.iter().map(|nth| &sections[*nth]));
    let work = match whole.plainly_old() || !rest.plainly_old() {
        true => &whole,
        false => &rest,
    };
    // 没有章号的没法另定，全书跟着它取宽。
    let nameless = |nth: &usize| {
        sections[*nth].chapter.is_none() && chars(&sections[*nth].held) > TITLE_PAGE_CHARS
    };
    let early = |(one, year): (&Dated, u16)| one.closing && year < EARLY_BEFORE;
    let original = whole.plainly_old()
        || rest.plainly_old() && others.iter().any(nameless)
        || sections.iter().flat_map(Section::years).any(early);
    let (level, book) = match original {
        true => (Level::Original, work),
        false => (Level::Light, &whole),
    };
    // 看得出正文是旧作的，今人加的章说到的不算它说的。
    let said = if work.plainly_old() { &rest } else { &whole };
    // 有回目、文言的，前后常有后人的序和重印说明，分不清哪一处落款是谁的。
    let old_kind = each.iter().chain([&whole]).any(Seen::old_kind);
    let written = written(&sections, work, !said.todays.is_empty()).filter(|_| !old_kind);
    let mut basis = old_basis(book);
    basis.extend(date_basis(&sections, written.as_ref()));
    for (section, seen) in sections.iter().zip(&each) {
        let name = section.name();
        basis.extend(seen.todays.iter().map(|(one, at)| {
            let says = format!("{name}里说到“{one}”，民国时还没有");
            seen_at(says, at)
        }));
    }
    if basis.is_empty() {
        basis.push(Basis {
            says: "看不出是什么年代的写法，先取较宽的一档".to_owned(),
            seen: None,
        });
    }
    let book = by_ai7(level, [book], basis);

    // 全书定轻度规范的，旧作那几章另定：合起来看得出是旧作的一起定，不然只定自己有够多旧痕迹的。
    let apart = |nth: &usize| {
        let old = rest.plainly_old() || each[*nth].plainly_old();
        level == Level::Light && old && sections[*nth].chapter.is_some()
    };
    let apart: Vec<usize> = others.into_iter().filter(apart).collect();
    let mut parts = Vec::new();
    if !apart.is_empty() {
        let chapters = apart.iter().filter_map(|nth| sections[*nth].chapter);
        let chapters = chapters.collect();
        let seen: Vec<&Seen> = match rest.plainly_old() {
            true => vec![&rest],
            false => apart.iter().map(|nth| &each[*nth]).collect(),
        };
        let basis = seen.iter().flat_map(|one| old_basis(one)).collect();
        parts.push(PartStandard {
            part: StandardPart::Chapters { chapters },
            standard: by_ai7(Level::Original, seen, basis),
        });
    }
    // 引来的旧诗文照原样，不按正文的尺子。
    for (part, context, says) in [
        (StandardPart::Verse {}, Context::Verse, "正文里引了诗词"),
        (
            StandardPart::Quotations {},
            Context::Quotation,
            "正文里有引文",
        ),
    ] {
        let mut held = (0..sections.len())
            .filter(|nth| level != Level::Original && !apart.contains(nth))
            .flat_map(|nth| &sections[nth].held);
        if let Some(one) = held.find(|one| is_kept(one, context)) {
            let basis = vec![seen_at(says.to_owned(), &quoted(one))];
            parts.push(PartStandard {
                part,
                standard: by_ai7(Level::Original, [], basis),
            });
        }
    }

    Assessment {
        written,
        script: script(paragraphs),
        standard: ReviewStandard { book, parts },
    }
}

/// 一份 AI7 定的标准。容许的写法来自 `seen` 里的旧痕迹。
fn by_ai7<'a>(
    level: Level,
    seen: impl IntoIterator<Item = &'a Seen>,
    basis: Vec<Basis>,
) -> Standard {
    let mut allowed: Vec<String> = Vec::new();
    for one in seen.into_iter().flat_map(|one| &one.old) {
        let new = one.allowed.map(str::to_owned);
        allowed.extend(new.filter(|new| !allowed.contains(new)));
    }
    Standard {
        level,
        allowed,
        strict: Vec::new(),
        basis,
        set_by: SetBy::Ai7,
    }
}

fn old_basis(seen: &Seen) -> Vec<Basis> {
    let old = seen.old.iter();
    old.map(|one| seen_at(one.says.to_owned(), &one.at))
        .collect()
}

fn seen_at(says: String, at: &Quoted) -> Basis {
    Basis {
        says,
        seen: Some(at.clone()),
    }
}

/// 落款写明的写作年份。落款要管得到差不多全书，几处还要对得上；不然空着，不替看的人挑。
/// `todays` 是正文说到了民国时还没有的事物。
fn written(sections: &[Section], work: &Seen, todays: bool) -> Option<RangeInclusive<u16>> {
    let old = work.plainly_old();
    // 旧作里，今天的日期是别人加的。
    let counts = |(one, year): &(&Dated, u16)| {
        let others = one.beside || matches!(one.stands, Stands::Life | Stands::Edited);
        !others && !(old && *year >= TODAY_FROM)
    };
    let years = agreed(signed(sections, counts)?)?;
    let today = *years.start() >= TODAY_FROM;
    let sound = if today {
        work.old.is_empty()
    } else {
        // 1950 到 1978 年的，正文有旧痕迹时，可能是作者改定，也可能是别人校订。
        let early = *years.end() < EARLY_BEFORE;
        let between = *years.start() >= EARLY_BEFORE && *years.end() < TODAY_FROM;
        !todays && (early || between && !old)
    };
    // 别处还有一行日期对不上的，也空着。
    let agree = |(one, year): (&Dated, u16)| {
        // 叙述里的不算；今天写的书里，正文里早年的日期是故事里的，除非它也像落款。
        let told = one.line.told || today && year < TODAY_FROM && !one.line.signed;
        let told = told && !one.closing;
        told || !one.line.partial && years.contains(&year)
    };
    let dates = sections.iter().flat_map(Section::years);
    // 序跋总比正文写得晚。写在前头的，可能是正文的落款，题目没有认出来。
    let earlier =
        |(one, year): (&Dated, u16)| one.beside && one.is_colophon() && year < *years.start();
    let sound = sound && !dates.clone().any(earlier);
    (sound && dates.filter(counts).all(agree)).then_some(years)
}

/// 落了款的每一篇写着哪几年。编了号的几节，连同没有编号的开头，跟着最后一节的落款。
///
/// 还有正文没落款的，就是空的：看到的落款只管它那一篇，或者是后人的序跋。落款的多了，是作者的习惯，
/// 漏了一两篇不要紧。题目写明是序跋、说明、附录的不算在内。
fn signed(
    sections: &[Section],
    counts: impl Fn(&(&Dated, u16)) -> bool,
) -> Option<Vec<RangeInclusive<u16>>> {
    let pieces = sections.iter().rev().flat_map(|section| {
        let pieces = section.pieces.iter().rev();
        pieces.map(move |piece| (section, piece))
    });
    let mut found = Vec::new();
    let (mut held, mut rest) = (0, 0);
    // 后面一节跟着一处落款，这里该是第几节才接得上；没有编号的开头是第零节。
    let mut next = None;
    for (section, piece) in pieces {
        let dates = section.years();
        let dates = dates.filter(|(one, _)| piece.at.contains(&one.nth) && one.is_colophon());
        // 看到序跋的落款才知道它完了：后面可能接着正文，题目认不出，或者没有题目，分了章也一样。
        if piece.beside && dates.clone().next().is_some() {
            next = None;
            continue;
        }
        let dates = dates.filter(&counts);
        let years: Vec<u16> = dates.map(|(_, year)| year).collect();
        let held_here = &section.held[piece.at.clone()];
        let number = ordinal(&held_here[0].text).unwrap_or(0);
        let size = chars(held_here);
        if let (Some(from), Some(to)) = (years.iter().min(), years.iter().max()) {
            found.push(*from..=*to);
        } else if next != Some(number) {
            rest += size;
            next = None;
            continue;
        }
        held += size;
        next = number.checked_sub(1);
    }
    let enough = match found.len() < HABIT {
        true => rest <= TITLE_PAGE_CHARS,
        false => held * 100 >= (held + rest) * SIGNED_PERCENT,
    };
    enough.then_some(found)
}

/// 几篇的年份合起来是哪几年。中间断开的，和最晚的一年只有一两篇写着的，都空着：晚写的可能是后人的一序一跋。
fn agreed(mut found: Vec<RangeInclusive<u16>>) -> Option<RangeInclusive<u16>> {
    found.sort_unstable_by_key(|one| *one.start());
    let from = *found.first()?.start();
    let mut to = from;
    for one in &found {
        if one.start().saturating_sub(to) >= YEARS_APART {
            return None;
        }
        to = to.max(*one.end());
    }
    let latest = found.iter().filter(|one| *one.end() == to).count();
    (latest >= HABIT || latest == found.len()).then_some(from..=to)
}

/// 看到的年份都写出来，同一章里同一年的只写一处，先写落款。
fn date_basis(sections: &[Section], written: Option<&RangeInclusive<u16>>) -> Vec<Basis> {
    let mut known = BTreeSet::new();
    let mut basis = Vec::new();
    for signed in [true, false] {
        for (nth, section) in sections.iter().enumerate() {
            for (one, year) in section.years() {
                if one.is_colophon() != signed || !known.insert((nth, year)) {
                    continue;
                }
                let name = section.name();
                let says = match one.stands {
                    Stands::Colophon if one.beside => format!(
                        "{name}的落款写于 {year} 年，是序跋、说明、附录一类的，不当作写作年代"
                    ),
                    Stands::Edited => format!(
                        "{name}的落款是 {year} 年，编者、校者、出版社写的，或者重印、再版时写的，不当作写作年代"
                    ),
                    Stands::Colophon if written.is_some_and(|years| years.contains(&year)) => {
                        format!("{name}的落款写于 {year} 年")
                    }
                    Stands::Colophon => format!(
                        "{name}的落款写于 {year} 年，只管它所在的那一部分，定不了全书的写作年代"
                    ),
                    _ => format!("{name}里有一行日期是 {year} 年，看不准是不是写作时间"),
                };
                let held = section.held[one.nth];
                basis.push(seen_at(says, &quoted(held)));
            }
        }
    }
    basis
}

fn sections(paragraphs: &[Paragraph]) -> Vec<Section<'_>> {
    let held: Vec<&Paragraph> = paragraphs
        .iter()
        .filter(|one| one.form != Form::Note)
        .collect();
    let mut sections: Vec<Section> = Vec::new();
    let mut known: HashMap<ChapterId, usize> = HashMap::new();
    for (nth, one) in held.iter().enumerate() {
        let at = match one.chapter {
            Some(chapter) => *known.entry(chapter).or_insert(sections.len()),
            None if starts(&held, nth) => sections.len(),
            None => match sections.last() {
                Some(last) if last.chapter.is_none() => sections.len() - 1,
                _ => sections.len(),
            },
        };
        if at == sections.len() {
            sections.push(Section {
                chapter: one.chapter,
                held: Vec::new(),
                pieces: Vec::new(),
                dates: Vec::new(),
            });
        }
        sections[at].held.push(one);
    }
    // 只有一行题目的“附录”，后面几篇都在里面。
    let mut appendix = false;
    for section in &mut sections {
        section.dates = colophon::dates(&section.held);
        let held = &section.held;
        let title = |nth: &usize| *nth == 0 || starts(held, *nth);
        let mut from: Vec<usize> = (0..held.len()).filter(title).collect();
        from.push(held.len());
        for two in from.windows(2) {
            let (at, title) = (two[0]..two[1], &held[two[0]].text);
            let beside = is_beside(held, 0) || is_beside(held, two[0]);
            let lines = held[at.clone()].iter().filter(|one| !blank(one));
            appendix |= beside && !prose(title) && title.contains("附") && lines.count() == 1;
            let beside = beside || appendix;
            // 带着年份的叙述，只留篇末的，后面至多还有一两段附注。
            let ends = at.start + colophon::begins(&held[at.clone()]);
            section.dates.retain(|one| {
                let inside = at.start <= one.nth && one.nth + NOTE_PARAGRAPHS + 1 < ends;
                !inside || !one.line.told || one.closing
            });
            for one in &mut section.dates {
                one.beside |= beside && at.contains(&one.nth);
            }
            section.pieces.push(Piece { at, beside });
        }
    }
    sections
}

/// 是序跋、说明、附录的题目，或者题目和话写在一段里：“重印说明：……”
fn is_beside(held: &[&Paragraph], nth: usize) -> bool {
    let title = held[nth];
    let text = title.text.as_str();
    let text = if title.form == Form::Heading || !prose(text) {
        text
    } else {
        let next = held.get(nth + 1).map_or("", |one| &one.text);
        colophon::label(text, next).unwrap_or_default()
    };
    !is_chapter(text) && colophon::beside(text)
}

/// 编了号的章总是正文，哪怕是“第一章　序”。
fn is_chapter(title: &str) -> bool {
    after_number(title).is_some_and(|one| one.starts_with(['章', '回']))
}

/// 不知道分章时，这一段是不是一篇的开头：标题，或者正文前后的一行短话。旧诗、白文一行一行都不像正文，
/// 它的题目要看前面那一段。带着年份的一行，后面接着正文的才像题目：“民国二十六年的汉口码头”。写明是说明、附记的，
/// 和话写在一段里也算。
fn starts(held: &[&Paragraph], nth: usize) -> bool {
    let title = held[nth];
    if title.form == Form::Heading {
        return true;
    }
    if blank(title) {
        return false;
    }
    if prose(&title.text) {
        return is_beside(held, nth);
    }
    let dated = |one: &Paragraph| colophon::is_date(&one.text);
    let before = held[..nth].iter().rfind(|one| !blank(one));
    let Some(next) = held[nth + 1..].iter().find(|one| !blank(one)) else {
        return false;
    };
    let line = colophon::read(&title.text);
    // “一九三五年重印说明”“鲁迅的一九三五年”是题目，“一九三五年六月”是落款。
    let years = !line.years.is_empty();
    let title = colophon::beside(&title.text)
        || years && (line.loose || line.edited || title.text.contains('的'));
    if dated(next) || years && !title {
        return false;
    }
    prose(&next.text) || !years && before.is_some_and(|one| prose(&one.text) || dated(one) && title)
}

fn blank(one: &Paragraph) -> bool {
    one.text.trim().is_empty()
}

/// 只有一个数的小标题：“一”“（二）”“3.”。
fn is_number(title: &str) -> bool {
    let mut title = title.trim().chars();
    title.all(|one| digit(one).is_some() || "十百（）()、.．".contains(one))
}

/// 编了号的题目是第几：“三”“（二）”“第四章　序”。
fn ordinal(title: &str) -> Option<u32> {
    let numbered = is_number(title) || is_chapter(title);
    let digits = title.trim().trim_start_matches(['第', '（', '(']).chars();
    let digits = digits.take_while(|one| digit(*one).is_some() || "十百".contains(*one));
    let digits: Vec<char> = digits.collect();
    (numbered && !digits.is_empty()).then(|| colophon::number(&digits))?
}

/// 一样东西出现了几处，第一处在哪。
#[derive(Default)]
struct Found {
    times: usize,
    first: Option<Quoted>,
}

impl Found {
    fn add(&mut self, at: impl FnOnce() -> Quoted) {
        self.times += 1;
        self.first.get_or_insert_with(at);
    }

    /// 够 `times` 处，才算一样旧痕迹；够 `alone` 处的，只有这一样也行。
    fn trace(
        self,
        times: usize,
        alone: usize,
        says: &'static str,
        allowed: Option<&'static str>,
    ) -> Option<Trace> {
        let enough = self.times >= alone;
        self.first.filter(|_| self.times >= times).map(|at| Trace {
            says,
            allowed,
            enough,
            at,
        })
    }
}

fn look<'a>(sections: impl IntoIterator<Item = &'a Section<'a>>) -> Seen {
    let mut chars = 0;
    let mut todays: Vec<(&'static str, Quoted)> = Vec::new();
    let (mut returns, mut classical) = (Found::default(), Found::default());
    // 每一种写法：旧的，和今天的有几处。
    let mut ways = [(); WAYS.len()].map(|()| (Found::default(), 0));
    let lexicon = Lexicon::new([""; 0]);
    for paragraph in sections.into_iter().flat_map(|one| &one.held) {
        let text = paragraph.text.as_str();
        let view = LazyCell::new(|| Text::new(paragraph));
        let quoted = |range: Range<usize>| Quoted {
            at: view.position(range.clone()),
            quote: text[range].to_owned(),
        };
        let around = LazyCell::new(|| spans(paragraph));
        let mut before = None;
        let mut rest = text.char_indices().peekable();
        while let Some((byte, one)) = rest.next() {
            let after = rest.peek().map(|(_, one)| *one);
            for (way, (old, new)) in WAYS.iter().zip(&mut ways) {
                if way.old.contains(&one) && (way.fits)(before, after) {
                    old.add(|| quoted(clause(text, byte)));
                }
                *new += usize::from(way.new.contains(&one));
            }
            // 引来的古话不是这本书自己的话。
            if "矣焉哉乎也".contains(one)
                && one_of(after, "，。！？；：")
                && around.at(byte) == Context::Narration
            {
                classical.add(|| quoted(clause(text, byte)));
            }
            before = Some(one);
            chars += 1;
        }
        if is_return(text) {
            returns.add(|| quoted(0..text.len()));
        }
        let edges = LazyCell::new(|| Edges::new(&lexicon, text));
        for word in TODAYS {
            if todays.iter().any(|(known, _)| *known == word) {
                continue;
            }
            let mut places = text.match_indices(word).map(|(byte, _)| byte);
            let alone = |byte: &usize| !edges.cross(&view.position(*byte..*byte + word.len()));
            if let Some(byte) = places.find(alone) {
                todays.push((word, quoted(clause(text, byte))));
            }
        }
    }

    let dense = CLASSICAL_TIMES.max((chars * CLASSICAL_PER_THOUSAND).div_ceil(1000));
    let returns = returns.trace(1, RETURNS, "章回小说的回目", None);
    let classical = classical.trace(dense, dense, "句末多用文言虚词", None);
    let mut old: Vec<Trace> = returns.into_iter().chain(classical).collect();
    for (way, (was, new)) in WAYS.iter().zip(ways) {
        let enough = OLD_TIMES.max(new + 1);
        old.extend(was.trace(enough, usize::MAX, way.says, Some(way.allowed)));
    }
    Seen { old, todays }
}

/// 这个字所在的小句。只引一个字，看不出说的是什么。
fn clause(text: &str, byte: usize) -> Range<usize> {
    let mark = |one: char| "，。！？；：、…“”‘’「」『』!?".contains(one);
    let start = text[..byte].rfind(mark).map_or(0, |at| {
        at + text[at..].chars().next().map_or(0, char::len_utf8)
    });
    let mut after = text[byte..].char_indices().skip(1);
    let end = after
        .find(|(_, one)| mark(*one))
        .map_or(text.len(), |(at, one)| byte + at + one.len_utf8());
    start..end
}

/// 段首的“第几回”，后面空开。“第一回是民国元年”不是。
fn is_return(text: &str) -> bool {
    let title = after_number(text).and_then(|one| one.strip_prefix('回'));
    title.is_some_and(|title| {
        let next = title.chars().next();
        next.is_none_or(|one| one.is_whitespace() || "：:".contains(one))
    })
}

/// 段首“第几”后面的话。
fn after_number(text: &str) -> Option<&str> {
    let rest = text.trim_start().strip_prefix('第')?;
    let after = rest.trim_start_matches(|one| digit(one).is_some() || "十百".contains(one));
    (after.len() < rest.len()).then_some(after)
}

/// 整段是引文或者诗词的。
fn is_kept(paragraph: &Paragraph, context: Context) -> bool {
    match context {
        Context::Verse => paragraph.form == Form::Verse || is_verse(&paragraph.text),
        _ => paragraph.form == Form::Quotation,
    }
}

/// 整个这一段。
fn quoted(paragraph: &Paragraph) -> Quoted {
    Quoted {
        at: Text::new(paragraph).position(0..paragraph.text.len()),
        quote: paragraph.text.clone(),
    }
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
