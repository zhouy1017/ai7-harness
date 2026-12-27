//! 不调模型，从正文里看这本书是什么年代的写法，先定一份审阅标准（FR-REF-066、069）。
//!
//! 它给模型的判断作参考，模型用不了时直接用。错把旧作定严比错把当代稿定宽严重得多，所以：
//!
//! 1. 当代标准要有正面证据：1979 年以后的落款，或者民国时还没有的事物说得够多；又没有旧痕迹。
//!    证据只管它旁边的文字：落款只管它所在的那一章；几章合起来才说得够多的，只管自己说到了的章，
//!    剩下的不跟着定当代。一章里也可能有旧作，又有今人的导读、赏析，所以事物要说得满章都有，
//!    不能连着空出一多半；分了小标题的，一节一节都要有证据。只有“她、它、吗、哪”的，最多定到轻度规范。
//! 2. 两样以上旧痕迹，或者回目、文言，或者篇末写明的早年落款，定原貌保留。一样旧痕迹取轻度规范。
//! 3. 写作年代只看书末、篇末写明的落款。别处还有对不上的日期，或者正文说到了那时没有的事物，
//!    就空着；看到的年份都写进依据。
//! 4. 自己有正面证据的章另定当代标准，剩下的合起来看，定的就是全书那一份：只剩一张扉页的，
//!    全书就是今天写的。全书定得比较严时，自己有旧痕迹的章也另定。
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
    colophon::{self, Stands, digit},
    context::{Context, Form, Paragraph, is_verse, spans},
    matching::{Edges, Text},
    tuning::{
        CLASSICAL_PER_THOUSAND, CLASSICAL_TIMES, EARLY_BEFORE, OLD_KINDS, OLD_TIMES, RETURNS,
        SILENT_PERCENT, TITLE_CHARS, TITLE_PAGE_CHARS, TODAY_FROM, TODAY_KINDS, TODAY_SLICE,
        TODAY_SLICES,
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
    /// 落款写明的写作年份，从最早的一处到最晚的一处；只有一处时两头相同。
    /// 没有写明，或者几处对不上，是空的，看 `standard` 里的依据。
    pub written: Option<RangeInclusive<u16>>,
    pub script: Script,
    /// 全书一份，另有今人写的章、引文、诗词的。由 AI7 定。依据都在各自的 `basis` 里。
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
}

/// 一样旧痕迹。
struct Trace {
    says: &'static str,
    /// 本书容许的写法。回目和文言没有：它们是体裁，一样就够定原貌保留。
    allowed: Option<&'static str>,
    at: Quoted,
}

/// 一行日期里的一个年份。
#[derive(Clone)]
struct Dated {
    year: u16,
    /// 在篇末，后面没有成句的正文。
    closing: bool,
    /// 不在篇末，也像是哪一篇的落款。
    signed: bool,
    /// 这一行里还有年份没读出来。
    partial: bool,
    stands: Stands,
    at: Quoted,
}

/// 几章里看到的东西。
#[derive(Default)]
struct Seen {
    old: Vec<Trace>,
    dates: Vec<Dated>,
    /// [`TODAYS`] 里说到了哪几样，各自的第一处。
    todays: Vec<(&'static str, Quoted)>,
    /// 说到的地方散在大半的正文里，没有连着空出一多半。
    spread: bool,
    /// 有一节什么证据也没有：没说到今天的事物，也没有落款。没有小标题的，一章是一节。
    bare: bool,
    /// 一共多少字。
    chars: usize,
}

impl Seen {
    fn plainly_old(&self) -> bool {
        self.old.len() >= OLD_KINDS || self.old.iter().any(|one| one.allowed.is_none())
    }

    /// 没有旧痕迹，也没有像落款的旧日期。
    fn nothing_old(&self) -> bool {
        self.old.is_empty()
            && !self
                .dates
                .iter()
                .any(|one| one.year < TODAY_FROM && (one.closing || one.signed))
    }

    /// 说得够多：样数够，也散得开。
    fn todays_enough(&self) -> bool {
        self.todays.len() >= TODAY_KINDS && self.spread
    }

    /// 单看这一章，是不是今天写的。
    fn written_today(&self) -> bool {
        let signed = |one: &Dated| one.stands == Stands::Colophon;
        let proved = self.todays_enough() || self.dates.iter().any(signed);
        self.nothing_old() && !self.bare && proved
    }

    /// 这一章自己说到了今天，只是样数不一定够。
    fn speaks(&self) -> bool {
        self.nothing_old() && !self.bare && self.spread
    }

    /// 没有单独成立的章以后，剩下的合起来定哪一档。落款各管各的章，在这里只有早年的还算数。
    fn level(&self) -> Level {
        let early = |one: &Dated| one.closing && one.year < EARLY_BEFORE;
        if self.plainly_old() || self.dates.iter().any(early) {
            Level::Original
        } else if self.nothing_old() && self.todays_enough() {
            Level::Contemporary
        } else {
            Level::Light
        }
    }
}

pub fn assess(paragraphs: &[Paragraph]) -> Assessment {
    let sections = sections(paragraphs);
    let each: Vec<Seen> = sections.iter().map(|one| look([one])).collect();
    let mut today: Vec<bool> = each.iter().map(Seen::written_today).collect();
    let rest = |today: &[bool]| {
        let left = sections.iter().zip(today).filter(|(_, today)| !**today);
        look(left.map(|(one, _)| one))
    };
    let mut left = rest(&today);
    // 自己有旧痕迹的章另定得了，不用替它担心。
    let apart = |nth: usize| sections[nth].chapter.is_some() && !each[nth].old.is_empty();
    let silent = 0..sections.len();
    let silent = silent.filter(|nth| !today[*nth] && !each[*nth].speaks() && !apart(*nth));
    let silent: usize = silent.map(|nth| each[nth].chars).sum();
    if left.level() == Level::Contemporary && silent > TITLE_PAGE_CHARS {
        for (nth, today) in today.iter_mut().enumerate() {
            *today |= each[nth].speaks();
        }
        left = rest(&today);
        // 剩下的各章自己没有说到，凑起来也不算。
        left.spread = false;
    }
    // 除了今天写的章，只剩一张扉页，全书就是今天写的。
    let wholly = today.contains(&true) && left.nothing_old() && left.chars <= TITLE_PAGE_CHARS;
    let alone = |nth: usize| !wholly && today[nth];
    let (level, rest) = if wholly {
        (Level::Contemporary, look(&sections))
    } else {
        (left.level(), left)
    };

    let dates = each.iter().flat_map(|one| {
        one.dates.iter().map(|date| match date.stands {
            // 扉页、作者小传上的不是写作时间。
            Stands::Colophon if one.chars <= TITLE_PAGE_CHARS => Dated {
                stands: Stands::Unclear,
                ..date.clone()
            },
            _ => date.clone(),
        })
    });
    let dates: Vec<Dated> = dates.collect();
    let written = written(&dates, level, &rest);
    let mut basis = old_basis(&rest);
    basis.extend(date_basis(&dates, written.as_ref()));
    basis.extend(today_basis(&rest));
    if level == Level::Light && rest.old.is_empty() {
        basis.push(Basis {
            says: "今天才有的东西不够作证，先取较宽的一档".to_owned(),
            seen: None,
        });
    }
    let book = by_ai7(level, [&rest], basis);

    let own = |nth: usize| match &each[nth] {
        _ if alone(nth) => Level::Contemporary,
        one if one.old.is_empty() => level,
        one => one.level().min(level),
    };
    let mut parts = Vec::new();
    for other in [Level::Original, Level::Light, Level::Contemporary] {
        let apart = (0..sections.len()).filter(|nth| other != level && own(*nth) == other);
        // 没有章号的没法另定，跟着全书走。
        let apart: Vec<(ChapterId, &Seen)> = apart
            .filter_map(|nth| Some((sections[nth].chapter?, &each[nth])))
            .collect();
        if apart.is_empty() {
            continue;
        }
        let basis = apart.iter().flat_map(|(_, seen)| {
            let mut basis = old_basis(seen);
            let signed = seen.dates.iter();
            let signed = signed.filter(|one| one.stands == Stands::Colophon);
            basis.extend(
                signed.map(|one| seen_at(format!("这一章落款写于 {} 年", one.year), &one.at)),
            );
            basis.extend(today_basis(seen));
            basis
        });
        parts.push(PartStandard {
            part: StandardPart::Chapters {
                chapters: apart.iter().map(|(chapter, _)| *chapter).collect(),
            },
            standard: by_ai7(other, apart.iter().map(|(_, seen)| *seen), basis.collect()),
        });
    }
    // 引来的旧诗文照原样，不按正文的尺子。接在旧作前后的今人的章，句子中间引的也算。
    for (part, context, says) in [
        (StandardPart::Verse {}, Context::Verse, "正文里引了诗词"),
        (
            StandardPart::Quotations {},
            Context::Quotation,
            "正文里有引文",
        ),
    ] {
        let mut held = (0..sections.len())
            .filter(|nth| own(*nth) != Level::Original)
            .flat_map(|nth| sections[nth].held.iter().map(move |one| (*one, alone(nth))));
        if let Some(at) = held.find_map(|(one, inline)| kept(one, context, inline)) {
            parts.push(PartStandard {
                part,
                standard: by_ai7(Level::Original, [], vec![seen_at(says.to_owned(), &at)]),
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

/// 落款写明的写作年份。别处还有一行日期对不上，就空着，不替看的人挑。
fn written(dates: &[Dated], level: Level, rest: &Seen) -> Option<RangeInclusive<u16>> {
    // 今天写的书里，早年的日期是故事里的；旧作里，今天的日期是别人加的。
    let todays = level == Level::Contemporary;
    let others = |year: u16| match year >= TODAY_FROM {
        true => !todays && rest.plainly_old(),
        false => todays,
    };
    let dates = dates
        .iter()
        .filter(|one| one.stands != Stands::Life && !others(one.year));
    let signed = dates.clone().filter(|one| one.stands == Stands::Colophon);
    let signed: Vec<u16> = signed.map(|one| one.year).collect();
    let years = *signed.iter().min()?..=*signed.iter().max()?;
    let agree = |one: &Dated| !one.partial && years.contains(&one.year);
    // 1950 到 1978 年的，正文有旧痕迹时，可能是作者改定，也可能是别人校订。
    let early = *years.end() < EARLY_BEFORE;
    let between = *years.start() >= EARLY_BEFORE && *years.end() < TODAY_FROM;
    let sound = todays || rest.todays.is_empty() && (early || between && !rest.plainly_old());
    (sound && dates.clone().all(agree)).then_some(years)
}

/// 看到的年份都写出来，同一年的只写一处，先写落款。
fn date_basis(dates: &[Dated], written: Option<&RangeInclusive<u16>>) -> Vec<Basis> {
    let mut known = BTreeSet::new();
    let mut basis = Vec::new();
    for signed in [true, false] {
        let same = |one: &&Dated| (one.stands == Stands::Colophon) == signed;
        for one in dates.iter().filter(same) {
            if !known.insert(one.year) {
                continue;
            }
            let year = one.year;
            let says = if !signed {
                format!("有一行日期是 {year} 年，看不准是不是写作时间")
            } else if written.is_some_and(|years| years.contains(&year)) {
                format!("落款写于 {year} 年")
            } else if year >= TODAY_FROM {
                format!("有一处落款写于 {year} 年，只管它所在的那一部分")
            } else {
                format!("有一处落款写于 {year} 年，和别处对不上")
            };
            basis.push(seen_at(says, &one.at));
        }
    }
    basis
}

fn today_basis(seen: &Seen) -> impl Iterator<Item = Basis> {
    seen.todays
        .iter()
        .map(|(one, at)| seen_at(format!("说到“{one}”，民国时还没有"), at))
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
            });
        }
        sections[at].held.push(one);
    }
    sections
}

/// 不知道分章时，这一段是不是一篇的开头：标题，或者正文前后的一行短话。旧诗、白文一行一行都不像正文，
/// 它的题目要看前面那一段。
fn starts(held: &[&Paragraph], nth: usize) -> bool {
    let ends = |text: &str| {
        text.contains(['。', '！', '？', '…', '；', '!', '?', ';']) || text.trim().ends_with('.')
    };
    // 太长的不是标题，哪怕没有标点。
    let long = |text: &str| text.trim().chars().count() > TITLE_CHARS;
    let prose = |one: &Paragraph| ends(&one.text) || long(&one.text);
    let dated = |one: &Paragraph| !colophon::read(&one.text).years.is_empty();
    let blank = |one: &Paragraph| one.text.trim().is_empty();
    let title = held[nth];
    let before = held[..nth].iter().rfind(|one| !blank(one));
    let next = held[nth + 1..].iter().find(|one| !blank(one));
    title.form == Form::Heading
        || (!blank(title)
            && !prose(title)
            && !dated(title)
            && next.is_some_and(|next| {
                !dated(next) && (prose(next) || before.is_some_and(|one| prose(one)))
            }))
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

    /// 够这么多处，才算一样旧痕迹。
    fn trace(
        self,
        enough: usize,
        says: &'static str,
        allowed: Option<&'static str>,
    ) -> Option<Trace> {
        self.first
            .filter(|_| self.times >= enough)
            .map(|at| Trace { says, allowed, at })
    }
}

fn look<'a>(sections: impl IntoIterator<Item = &'a Section<'a>>) -> Seen {
    let mut seen = Seen::default();
    let mut chars = 0;
    let (mut returns, mut classical) = (Found::default(), Found::default());
    // 每一种写法：旧的，和今天的有几处。
    let mut ways = [(); WAYS.len()].map(|()| (Found::default(), 0));
    // 在第几个字说到了今天的事物；落款在第几个字；每一节从第几个字起。
    let (mut told, mut signed, mut pieces) = (Vec::new(), Vec::new(), Vec::new());
    let lexicon = Lexicon::new([""; 0]);
    for section in sections {
        let dates = colophon::dates(&section.held);
        let colophons = dates.iter().filter(|one| one.stands == Stands::Colophon);
        let colophons: Vec<usize> = colophons.map(|one| one.nth).collect();
        for date in dates {
            let text = section.held[date.nth].text.as_str();
            let at = Text::new(section.held[date.nth]).position(0..text.len());
            seen.dates.extend(date.line.years.iter().map(|year| Dated {
                year: *year,
                closing: date.closing,
                signed: date.line.signed,
                partial: date.line.partial,
                stands: date.stands,
                at: Quoted {
                    at,
                    quote: text.to_owned(),
                },
            }));
        }
        for (nth, paragraph) in section.held.iter().enumerate() {
            if nth == 0 || paragraph.form == Form::Heading {
                pieces.push(chars);
            }
            if colophons.contains(&nth) {
                signed.push(chars);
            }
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
            }
            if is_return(text) {
                returns.add(|| quoted(0..text.len()));
            }
            let edges = LazyCell::new(|| Edges::new(&lexicon, text));
            for word in TODAYS {
                for (byte, _) in text.match_indices(word) {
                    if edges.cross(&view.position(byte..byte + word.len())) {
                        continue;
                    }
                    told.push(chars + text[..byte].chars().count());
                    if !seen.todays.iter().any(|(known, _)| *known == word) {
                        seen.todays.push((word, quoted(clause(text, byte))));
                    }
                }
            }
            chars += text.chars().count();
        }
    }
    seen.chars = chars;
    pieces.push(chars);
    seen.bare = pieces.windows(2).any(|two| {
        let inside = |at: &usize| (two[0]..two[1]).contains(at);
        two[1] - two[0] > TITLE_PAGE_CHARS && !told.iter().chain(&signed).any(inside)
    });
    let slice = TODAY_SLICE.min(chars.div_ceil(TODAY_SLICES)).max(1);
    let slices: BTreeSet<usize> = told.iter().map(|at| at / slice).collect();
    told.extend([0, chars]);
    told.sort_unstable();
    let silent = told.windows(2).map(|two| two[1] - two[0]).max();
    seen.spread = slices.len() * 2 > chars.div_ceil(slice)
        && silent.is_some_and(|silent| silent * 100 <= chars * SILENT_PERCENT);

    let dense = CLASSICAL_TIMES.max((chars * CLASSICAL_PER_THOUSAND).div_ceil(1000));
    let returns = returns.trace(RETURNS, "章回小说的回目", None);
    let classical = classical.trace(dense, "句末多用文言虚词", None);
    seen.old = returns.into_iter().chain(classical).collect();
    for (way, (old, new)) in WAYS.iter().zip(ways) {
        let enough = OLD_TIMES.max(new + 1);
        seen.old
            .extend(old.trace(enough, way.says, Some(way.allowed)));
    }
    seen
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
    let Some(rest) = text.trim_start().strip_prefix('第') else {
        return false;
    };
    let after = rest.trim_start_matches(|one| digit(one).is_some() || "十百".contains(one));
    after.len() < rest.len()
        && after.strip_prefix('回').is_some_and(|title| {
            let next = title.chars().next();
            next.is_none_or(|one| one.is_whitespace() || "：:".contains(one))
        })
}

/// 这一段里照原样的那一处。`inline` 时句子中间引的也算。
fn kept(paragraph: &Paragraph, context: Context, inline: bool) -> Option<Quoted> {
    let text = paragraph.text.as_str();
    let whole = match context {
        Context::Verse => paragraph.form == Form::Verse || is_verse(text),
        _ => paragraph.form == Form::Quotation,
    };
    let range = if whole {
        0..text.len()
    } else {
        let around = spans(paragraph);
        inline.then(|| around.first(context)).flatten()?
    };
    Some(Quoted {
        at: Text::new(paragraph).position(range.clone()),
        quote: text[range].to_owned(),
    })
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
