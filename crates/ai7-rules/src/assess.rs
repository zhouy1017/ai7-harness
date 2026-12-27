//! 不调模型，从正文里看这本书是什么年代的写法，先定一份审阅标准（FR-REF-066、069）。
//!
//! 它给模型的判断作参考，模型用不了时直接用。错把旧作定严比错把当代稿定宽严重得多，所以：
//!
//! 1. 只在原貌保留和轻度规范之间选，不定当代标准：旧作和今人的赏析混在一起时，这里分不清。
//!    当代标准由模型或编辑定。
//! 2. 两样以上旧痕迹，或者两条回目、文言，或者篇末有一行日期看不出是 1950 年以后的，定原貌保留。
//!    不够的取轻度规范，其中自己有够多旧痕迹的章另定原貌保留；没有章号的没法另定，全书跟着它取宽。
//! 3. 写着日期的行原样抄进依据，写明在哪一章。不给写作年代，也不说是谁写的：那由模型或编辑定。
//! 4. 今天才有的东西（1979 年以后的年份，民国时还没有的事物）都写进依据，不改变档位。
//!    只防着一件事：今人加的章再长，也不能把旧作的旧痕迹冲淡。除开这些章再看一遍，看得出是旧作的，
//!    剩下的几章都照原貌保留。
//!
//! 作者是谁不看。注释常是后人加的，只抄里面今天的年份。数都在 `tuning.rs`。

use std::{
    cell::LazyCell,
    collections::{BTreeSet, HashMap},
    ops::Range,
};

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{
        Basis, Level, PartStandard, Quoted, ReviewStandard, SetBy, Standard, StandardPart,
    },
};
use ai7_text::Lexicon;

use crate::{
    colophon::{self, Dated, When, digit, is_dated, is_wordless, prose},
    context::{Context, Form, Paragraph, is_verse, spans},
    matching::{Edges, Text},
    tuning::{
        CLASSICAL_PER_THOUSAND, CLASSICAL_TIMES, OLD_KINDS, OLD_TIMES, RETURNS, TITLE_CHARS,
        TITLE_PAGE_CHARS,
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
    pub script: Script,
    /// 全书一份，另有旧作的章、引文、诗词的。由 AI7 定，没有当代标准。写着日期的行、看到的今天的东西，
    /// 都在全书那份的依据里。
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

/// 一章。没有章号的，标题段当作分界；连标题样式也没有的，挨着正文的一行短话当作标题。
struct Section<'a> {
    chapter: Option<ChapterId>,
    /// 注释以外的。
    held: Vec<&'a Paragraph>,
    notes: Vec<&'a Paragraph>,
    /// 到这里为止是猜的：下一段没有章号，也不是标题样式，只是像题目。
    guessed: bool,
    dates: Vec<Dated<'a>>,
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
}

impl Section<'_> {
    /// 依据里怎样称呼这一章：开头那一行，太长的只取前面几个字。
    fn name(&self) -> String {
        let lines = self.held.iter().chain(&self.notes);
        let mut lines = lines.map(|one| one.text.trim());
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
        let today = sections[*nth].dates.iter().any(|one| one.when.is_today());
        (today || !each[*nth].todays.is_empty()) && each[*nth].old.is_empty()
    };
    let others: Vec<usize> = (0..sections.len()).filter(|nth| !added(nth)).collect();
    let rest = look(others.iter().map(|nth| &sections[*nth]));
    // 没有章号的没法另定，全书跟着它取宽。
    let nameless = |nth: &usize| {
        let held = sections[*nth].held.iter();
        let chars: usize = held.map(|one| one.text.chars().count()).sum();
        sections[*nth].chapter.is_none() && chars > TITLE_PAGE_CHARS
    };
    let alone = others
        .iter()
        .any(|nth| nameless(nth) && each[*nth].plainly_old());
    let mut dates = sections.iter().flat_map(|one| &one.dates);
    let original = whole.plainly_old()
        || rest.plainly_old() && others.iter().any(nameless)
        || alone
        || dates.any(|one| one.closing && one.when == When::Early);
    let level = match original {
        true => Level::Original,
        false => Level::Light,
    };
    // 旧痕迹从哪里看出来的：全书，除开今人加的章，或者自己就看得出的那几篇。
    let book: Vec<&Seen> = match original && !whole.plainly_old() {
        true if rest.plainly_old() => vec![&rest],
        true if alone => each.iter().filter(|one| one.plainly_old()).collect(),
        _ => vec![&whole],
    };
    let mut basis: Vec<Basis> = book.iter().flat_map(|one| old_basis(one)).collect();
    basis.extend(sections.iter().flat_map(date_basis));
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
    let book = by_ai7(level, book, basis);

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
            let basis = vec![seen_at(says.to_owned(), &quoted(one, 0..one.text.len()))];
            parts.push(PartStandard {
                part,
                standard: by_ai7(Level::Original, [], basis),
            });
        }
    }

    Assessment {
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

/// 写着日期的行，原样抄下来。篇末的都抄；别处今天的年份，一章里同一年抄一处就够，注释里的也抄。
fn date_basis(section: &Section) -> Vec<Basis> {
    let name = section.name();
    let mut notes = colophon::dates(&section.notes, false);
    notes.retain(|one| one.when.is_today());
    notes.iter_mut().for_each(|one| one.closing = false);
    let (mut years, mut lines) = (BTreeSet::new(), BTreeSet::new());
    let mut basis = Vec::new();
    for one in section.dates.iter().chain(&notes) {
        let known = matches!(one.when, When::Today(year) if !years.insert(year));
        let again = known && !one.closing;
        if again || !lines.insert((one.paragraph.id, one.line.start)) {
            continue;
        }
        let says = match one.when {
            When::Today(_) if !one.closing => format!("{name}里有一行写着今天的年份"),
            _ if one.closing => format!("{name}末尾有一行写着日期，看不出是谁写的"),
            _ => format!("{name}里有一行写着日期，看不出是谁写的"),
        };
        basis.push(seen_at(says, &quoted(one.paragraph, one.line.clone())));
    }
    basis
}

fn sections(paragraphs: &[Paragraph]) -> Vec<Section<'_>> {
    let is_note = |one: &Paragraph| one.form == Form::Note;
    let held: Vec<&Paragraph> = paragraphs.iter().filter(|one| !is_note(one)).collect();
    let mut sections: Vec<Section> = Vec::new();
    let mut known: HashMap<ChapterId, usize> = HashMap::new();
    let mut nth = 0;
    for one in paragraphs {
        let last = sections.len().saturating_sub(1);
        let at = match (one.chapter, sections.last()) {
            (Some(chapter), _) => *known.entry(chapter).or_insert(sections.len()),
            (None, Some(_)) if is_note(one) => last,
            (None, Some(open)) if open.chapter.is_none() && !starts(&held, nth) => last,
            (None, _) => sections.len(),
        };
        if at == sections.len() {
            if let Some(open) = sections.last_mut() {
                let named = open.chapter.or(one.chapter).is_some();
                open.guessed = !named && one.form != Form::Heading;
            }
            sections.push(Section {
                chapter: one.chapter,
                held: Vec::new(),
                notes: Vec::new(),
                guessed: false,
                dates: Vec::new(),
            });
        }
        match is_note(one) {
            true => sections[at].notes.push(one),
            false => sections[at].held.push(one),
        }
        nth += usize::from(!is_note(one));
    }
    for section in &mut sections {
        section.dates = colophon::dates(&section.held, section.guessed);
    }
    sections
}

/// 不知道分章时，这一段是不是一篇的开头：标题，或者挨着正文、落款的一行短话。没有一个字的行当作空行，
/// “* * *”不是题目。旧诗、白文一行一行都不像正文，它的题目要看前面那一段；正文和日期中间的一行是署名。
/// 写着日期的一行多半是落款，上一行已经是落款、后面又接着正文的才是题目：“民国二十六年的汉口码头”。
fn starts(held: &[&Paragraph], nth: usize) -> bool {
    let title = held[nth];
    if title.form == Form::Heading {
        return true;
    }
    let blank = |one: &Paragraph| is_wordless(&one.text);
    if blank(title) || prose(&title.text) {
        return false;
    }
    let before = held[..nth].iter().rfind(|one| !blank(one));
    let Some(next) = held[nth + 1..].iter().find(|one| !blank(one)) else {
        return false;
    };
    let signed = before.is_some_and(|one| is_dated(&one.text));
    if is_dated(&title.text) {
        return signed && prose(&next.text);
    }
    signed
        || prose(&next.text)
        || before.is_some_and(|one| prose(&one.text)) && !is_dated(&next.text)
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

/// 段落里的一处，连同原话。
fn quoted(paragraph: &Paragraph, range: Range<usize>) -> Quoted {
    Quoted {
        at: Text::new(paragraph).position(range.clone()),
        quote: paragraph.text[range].to_owned(),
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
