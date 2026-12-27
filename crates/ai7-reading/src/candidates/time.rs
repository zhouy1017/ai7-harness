//! 读书中时间：“民国二十六年腊月”“1937-07-07”换成日子的起止，“三天后”“次年正月”换成隔了多久。
//!
//! 整句都认得才算认得。剩下的字里还有“前、后、年、天”这类说时间的，或者时间词前面紧挨着“大、小、上、下、近”
//! 这类会改意思、又不知道改成了什么的，就当没认出来，不猜。

use ai7_protocol::work::archive::BookTime;

use super::{
    Reason,
    calendar::{self, Day},
    number::{self, leading, starts_with, tidy},
    tuning::*,
};

/// 没有边的一头。
pub(super) const OPEN: Day = 1_000_000_000;

/// 一天里的什么时候。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Clock {
    /// 几点到几点。
    pub from: i64,
    pub to: i64,
    /// 写的是第几个时段。写到了几点的没有。
    part: Option<u8>,
}

const SMALL_HOURS: Clock = Clock::part(0, 0, 6);
const DAWN: Clock = Clock::part(1, 4, 9);
const MORNING: Clock = Clock::part(2, 4, 10);
const FORENOON: Clock = Clock::part(3, 6, 12);
const NOON: Clock = Clock::part(4, 11, 14);
const AFTERNOON: Clock = Clock::part(5, 12, 19);
const DUSK: Clock = Clock::part(6, 16, 20);
const EVENING: Clock = Clock::part(7, 17, 24);
/// “夜里”“半夜”分不清是前半夜还是后半夜，钟点没有用；和“晚上”也分不开，算一个时段。
const NIGHT: Clock = Clock::part(7, 0, 24);

impl Clock {
    const fn part(nth: u8, from: i64, to: i64) -> Self {
        Self {
            from,
            to,
            part: Some(nth),
        }
    }

    const fn hours(from: i64, to: i64) -> Self {
        Self {
            from,
            to,
            part: None,
        }
    }

    /// 写明了一先一后。两个不同的时段（“下午”和“晚上”）就算，钟点上挨着也不管。
    pub fn apart(self, other: Self) -> bool {
        let daytime = |hours: Self| hours.from >= 6 && hours.to <= 18;
        match (self.part, other.part) {
            (Some(one), Some(other)) => one != other,
            (Some(_), None) if self == NIGHT => daytime(other),
            (None, Some(_)) if other == NIGHT => daytime(self),
            _ => self.to <= other.from || other.to <= self.from,
        }
    }

    /// 在一个时段里，却是两种说法：“晚上”和“夜里”。
    pub fn loose(self, other: Self) -> bool {
        self != other && self.part.is_some() && self.part == other.part
    }

    /// 照先后排的时候用。“夜里”排在“晚上”后面。
    pub fn order(self) -> (i64, i64, bool) {
        let night = self == NIGHT;
        let one = if night { EVENING } else { self };
        (one.from, one.to, night)
    }
}

/// 从哪一天到哪一天，两头都算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Span {
    pub from: Day,
    pub to: Day,
}

impl Span {
    pub fn touches(self, other: Self) -> bool {
        self.from <= other.to && other.from <= self.to
    }

    pub fn closed(self) -> bool {
        self.from > -OPEN / 2 && self.to < OPEN / 2
    }

    fn joined(self, other: Self) -> Self {
        Self {
            from: self.from.min(other.from),
            to: self.to.max(other.to),
        }
    }

    pub fn common(self, other: Self) -> Option<Self> {
        self.touches(other).then(|| Self {
            from: self.from.max(other.from),
            to: self.to.min(other.to),
        })
    }

    fn widened(self, days: i64) -> Self {
        Self {
            from: self.from - days,
            to: self.to + days,
        }
    }
}

/// 几段时间，能很快查出有没有哪一段碰着给定的一段。
pub(super) struct Spans {
    /// 照开头排好；第二个数是到这里为止最晚的结尾，第三个数说是哪一条的。
    ends: Vec<(i64, i64, usize)>,
}

impl Spans {
    /// 每段带着它是哪一条的。
    pub fn new(mut spans: Vec<(Span, usize)>) -> Self {
        spans.sort_by_key(|&(span, at)| (span.from, span.to, at));
        let mut last = (i64::MIN, 0);
        let ends = spans.iter().map(|&(span, at)| {
            if span.to > last.0 {
                last = (span.to, at);
            }
            (span.from, last.0, last.1)
        });
        Self {
            ends: ends.collect(),
        }
    }

    /// 碰着的是哪一条。
    pub fn touch(&self, span: Span) -> Option<usize> {
        let before = self.ends.partition_point(|end| end.0 <= span.to);
        let last = self.ends[..before].last()?;
        (last.1 >= span.from).then_some(last.2)
    }
}

/// 比另一件事晚多久（早的是负数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Shift {
    /// 按天算，最少、最多差几天。
    pub days: Span,
    /// “次年”“去年”按年头数，最少、最多差几年。
    years: Option<(i64, i64)>,
    /// “次年正月”里的“正月”。
    part: Option<Part>,
}

impl Shift {
    fn days(from: i64, to: i64) -> Self {
        Self {
            days: Span { from, to },
            years: None,
            part: None,
        }
    }

    fn years(from: i64, to: i64) -> Self {
        // 农历有闰月的一年是 384 天；头年的年尾到次年的年头只隔一天。
        let short = |years: i64| {
            if years > 0 {
                (years - 1) * 354 + 1
            } else {
                (years - 1) * 384
            }
        };
        let long = |years: i64| {
            if years < 0 {
                (years + 1) * 354 - 1
            } else {
                (years + 1) * 384
            }
        };
        Self {
            days: Span {
                from: short(from),
                to: long(to),
            },
            years: Some((from, to)),
            part: None,
        }
    }

    /// 从 `anchor` 起隔了这么久是什么时候。`dated` 说明 `anchor` 是真的日子，不是只知道相隔几天。
    pub fn after(self, anchor: Span, dated: bool) -> Span {
        let counted = self.counted(anchor);
        if dated && self.years.is_some() && anchor.closed() {
            // 闰月对不上、日子不存在的，只按隔了几天算。
            return self.by_calendar(anchor).unwrap_or(counted);
        }
        counted
    }

    /// 只按隔了几天算。
    fn counted(self, anchor: Span) -> Span {
        Span {
            from: (anchor.from + self.days.from).max(-OPEN),
            to: (anchor.to + self.days.to).min(OPEN),
        }
    }

    /// 反过来：这件事在 `end`，它前面那件事是什么时候。
    pub fn before(self, end: Span) -> Span {
        Span {
            from: (end.from - self.days.to).max(-OPEN),
            to: (end.to - self.days.from).min(OPEN),
        }
    }

    /// 按年头数的，照公历和农历各算一遍，取并集。
    pub fn by_calendar(self, anchor: Span) -> Option<Span> {
        let (from, to) = self.years.filter(|_| anchor.closed())?;
        let first = calendar::lunar_year_of(anchor.from).0 + from;
        let last = calendar::year_of(anchor.to).max(calendar::lunar_year_of(anchor.to).1) + to;
        let year = |number, kind| Year {
            from: number,
            to: number,
            kind,
        };
        let one = |number| {
            let western = year(number, Kind::Western).span(self.part);
            let lunar = year(number, Kind::Lunar).span(self.part);
            match (western, lunar) {
                (Some(one), Some(other)) => Some(one.joined(other)),
                (one, other) => one.or(other),
            }
        };
        let (first, last) = (one(first)?, one(last)?);
        first.joined(last).common(self.counted(anchor))
    }
}

/// 一处时间读出来的：确切的日子、隔了多久，两样至少有一样。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Reading {
    pub at: Option<Span>,
    pub shift: Option<Shift>,
    /// 写到几点的，只对写到哪一天的有意义。
    pub clock: Option<Clock>,
}

/// 公历的年、农历的年（年号），还是两样都可能（民国）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Western,
    Lunar,
    Either,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Year {
    from: i64,
    to: i64,
    kind: Kind,
}

/// 月日按哪种历法。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum By {
    /// 写明了公历。
    Solar,
    /// 写明了农历，或者用了“正月”“初七”这类只有农历才有的说法。
    Lunar,
    /// “七月七日”“7月”：除非是年号纪年，当公历。
    LikelySolar,
    /// “八月十五”“八月”：分不清。
    Unclear,
}

/// 一年里的哪一段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Part {
    /// 几月到几月，这几个月里的几日到几日。
    Dates {
        months: (i64, i64),
        leap: bool,
        dates: Option<(i64, i64)>,
        by: By,
    },
    /// 除夕。
    LastDay,
    /// 几月几日到几月几日，月份超过十二的是下一年。
    Fixed((i64, i64), (i64, i64)),
}

impl Year {
    /// 这一年（里的这一段）是哪天到哪天。没有这一天、这个闰月时是 `None`。
    fn span(self, part: Option<Part>) -> Option<Span> {
        let first = Self::one(self.from, self.kind, part)?;
        let last = Self::one(self.to, self.kind, part)?;
        let span = first.joined(last);
        let old = self.kind == Kind::Western && self.from <= 1582;
        Some(if old {
            span.widened(OLD_CALENDAR_DAYS)
        } else {
            span
        })
    }

    fn one(year: i64, kind: Kind, part: Option<Part>) -> Option<Span> {
        let fixed = |(month, date): (i64, i64)| {
            let (year, month) = (year + (month - 1) / 12, (month - 1) % 12 + 1);
            calendar::day(year, month, date.min(calendar::days_in_month(year, month)))
        };
        let western = Span {
            from: fixed((1, 1)),
            to: fixed((12, 31)),
        };
        let lunar_whole = Span {
            from: calendar::new_year(year).0,
            to: calendar::new_year(year + 1).1 - 1,
        };
        Some(match part {
            None if kind == Kind::Lunar => lunar_whole,
            None => western,
            Some(Part::Fixed(from, to)) => Span {
                from: fixed(from),
                to: fixed(to),
            },
            Some(Part::LastDay) => {
                let of = |year| {
                    let (from, to) = calendar::lunar_last_day(year);
                    Span { from, to }
                };
                match kind {
                    Kind::Lunar => of(year),
                    // “1937年除夕”可能是年头那个，也可能是年尾那个。
                    _ => of(year - 1).joined(of(year)),
                }
            }
            Some(Part::Dates {
                months,
                leap,
                dates,
                by,
            }) => {
                let solar = || solar(year, months, dates);
                let lunar = || {
                    let own = lunar(year, months, leap, dates);
                    // “1937年腊月”也可能是那年年头，还没过年的时候。
                    let before = (kind != Kind::Lunar && months.1 >= 11)
                        .then(|| lunar(year - 1, months, leap, dates))
                        .flatten()
                        .filter(|span| span.touches(western));
                    match (own, before) {
                        (Some(own), Some(before)) => Some(own.joined(before)),
                        (own, before) => own.or(before),
                    }
                };
                match (by, kind) {
                    (By::Solar, _) => solar()?,
                    (By::Lunar, _) | (_, Kind::Lunar) => lunar()?,
                    (By::LikelySolar, _) => solar()?,
                    (By::Unclear, Kind::Western) if dates.is_none() => solar()?,
                    (By::Unclear, _) => match (solar(), lunar()) {
                        (Some(one), Some(other)) => one.joined(other),
                        (one, other) => one.or(other)?,
                    },
                }
            }
        })
    }
}

fn solar(year: i64, months: (i64, i64), dates: Option<(i64, i64)>) -> Option<Span> {
    let last = calendar::days_in_month(year, months.1);
    if months.0 < 1 || last == 0 {
        return None;
    }
    let (from, to) = dates.unwrap_or((1, last));
    // “下旬”写到三十一日，小月到月底为止。
    let to = if to > from { to.min(last) } else { to };
    (from >= 1 && to <= last).then(|| Span {
        from: calendar::day(year, months.0, from),
        to: calendar::day(year, months.1, to),
    })
}

fn lunar(year: i64, months: (i64, i64), leap: bool, dates: Option<(i64, i64)>) -> Option<Span> {
    let first = calendar::lunar_month(year, months.0, leap)?;
    let last = calendar::lunar_month(year, months.1, leap)?;
    let Some((from, to)) = dates else {
        return Some(Span {
            from: first.0,
            to: last.1,
        });
    };
    let start = calendar::lunar_day(year, months.0, leap, from)?;
    let end = if to > from {
        calendar::lunar_day(year, months.1, leap, to.min(30)).map_or(last.1, |day| day.1)
    } else {
        start.1
    };
    Some(Span {
        from: start.0,
        to: end,
    })
}

/// 读一条事实、一件事的书中时间。
pub(super) fn read(time: &BookTime) -> Result<Reading, Reason> {
    let blank = |text: &Option<String>| text.as_ref().is_none_or(|text| text.trim().is_empty());
    let field = |text: &Option<String>| {
        if blank(text) {
            return Ok(None);
        }
        let reading = parse(text.as_deref().unwrap_or_default())?;
        reading.at.map(Some).ok_or(Reason::Unread)
    };
    let given = match (field(&time.from)?, field(&time.to)?) {
        (None, None) => None,
        (Some(from), Some(to)) if from.from > to.to => return Err(Reason::Backwards),
        (from, to) => Some(Span {
            from: from.map_or(-OPEN, |span| span.from),
            to: to.map_or(OPEN, |span| span.to),
        }),
    };
    if blank(&time.text) {
        return given.map_or(Err(Reason::NoTime), |at| {
            Ok(Reading {
                at: Some(at),
                shift: None,
                clock: None,
            })
        });
    }
    match (parse(time.text.as_deref().unwrap_or_default()), given) {
        (Ok(reading), Some(given)) => {
            let at = match reading.at {
                Some(at) => at.common(given).ok_or(Reason::Mismatch)?,
                None => given,
            };
            Ok(Reading {
                at: Some(at),
                ..reading
            })
        }
        (Ok(reading), None) => Ok(reading),
        (Err(_), Some(at)) => Ok(Reading {
            at: Some(at),
            shift: None,
            clock: None,
        }),
        (Err(reason), None) => Err(reason),
    }
}

/// 读一句说日子的话，出生年月也用它。
pub(super) fn parse(text: &str) -> Result<Reading, Reason> {
    let chars = tidy(text);
    let whole = Scan::new(&chars).run();
    if whole.is_ok() {
        return whole;
    }
    // “1937年7月至9月”：两头分开读，后一头没写年的沿用前一头的。
    for (at, _) in chars
        .iter()
        .enumerate()
        .filter(|(_, c)| "至到~".contains(**c))
    {
        let (left, right) = (&chars[..at], &chars[at + 1..]);
        let mut first = Scan::new(left);
        let Ok(Reading { at: Some(from), .. }) = first.run() else {
            continue;
        };
        // “1938年快到中秋”不是从年头到中秋。
        if first.follows(left.len(), CHANGING) {
            continue;
        }
        let mut second = Scan::new(right);
        second.lent = first.year;
        if let Ok(Reading { at: Some(to), .. }) = second.run()
            && from.from <= to.to
            && from.closed()
            && to.closed()
        {
            return Ok(Reading {
                at: Some(from.joined(to)),
                shift: None,
                clock: None,
            });
        }
    }
    whole
}

/// 一个字一个字往下认。
struct Scan<'a> {
    chars: &'a [char],
    at: usize,
    /// 从哪里起的字还没认出来，到 `at` 为止。
    unread: usize,
    /// 不认识的字，最后看里面有没有说时间的。
    rest: Vec<char>,
    year: Option<Year>,
    /// 前一头的年份，自己没写年时用。
    lent: Option<Year>,
    /// 写明的历法。
    by: Option<By>,
    stem: Option<i64>,
    part: Option<Part>,
    shift: Option<Shift>,
    clock: Option<Clock>,
    about: bool,
    /// 隔了多久是量出来的（“三年后”），不是照年头数的（“次年”）。
    measured: bool,
    /// 以后是真，以前是假。
    onward: Option<bool>,
    wrong: Option<Reason>,
}

/// 隔几天的说法。
const DAY_WORDS: &[(&[&str], i64, i64, Option<Clock>)] = &[
    (&["当晚", "那天晚上", "那晚", "今晚"], 0, 0, Some(EVENING)),
    (&["当夜", "那夜"], 0, 0, Some(NIGHT)),
    (
        &[
            "同一天",
            "当天",
            "当日",
            "同日",
            "同天",
            "那天",
            "那一天",
            "这一天",
            "这天",
            "那日",
            "这日",
            "是日",
            "今天",
            "今日",
        ],
        0,
        0,
        None,
    ),
    (&["次日清晨", "次晨", "翌晨"], 1, 1, Some(DAWN)),
    (&["次早", "第二天早上", "第二天一早"], 1, 1, Some(MORNING)),
    (
        &["第二天", "第二日", "次日", "翌日", "明天", "明日", "转天"],
        1,
        1,
        None,
    ),
    (&["隔天", "隔日"], 1, 2, None),
    (&["大后天"], 3, 3, None),
    (&["后天"], 2, 2, None),
    (&["前一晚", "昨晚"], -1, -1, Some(EVENING)),
    (&["昨夜"], -1, -1, Some(NIGHT)),
    (
        &["前一天", "前一日", "头一天", "头天", "昨天", "昨日"],
        -1,
        -1,
        None,
    ),
    (&["前夕", "前夜"], -1, 0, None),
    (&["大前天"], -3, -3, None),
    (&["前天"], -2, -2, None),
    // 这个月的月头到下下个月的月头，月尾到月尾。
    (&["下下个月", "下下月", "大下个月"], 29, 92, None),
    (&["上上个月", "上上月", "大上个月"], -92, -29, None),
    (&["第二个月", "下个月", "次月", "翌月", "下月"], 1, 62, None),
    (
        &["那个月", "这个月", "当月", "本月", "同月", "那月"],
        -30,
        30,
        None,
    ),
    (&["前一个月", "上个月", "上月"], -62, -1, None),
];

/// 隔几个年头的说法。
const YEAR_WORDS: &[(&[&str], i64, i64)] = &[
    (&["第二年", "次年", "翌年", "来年", "转年", "明年"], 1, 1),
    (&["隔年"], 1, 2),
    (&["大后年"], 3, 3),
    (&["后年"], 2, 2),
    (
        &[
            "同一年",
            "那一年",
            "这一年",
            "当年",
            "同年",
            "那年",
            "这年",
            "今年",
            "是年",
            "本年",
        ],
        0,
        0,
    ),
    (&["前一年", "头一年", "上一年", "去年"], -1, -1),
    (&["大前年"], -3, -3),
    (&["前年"], -2, -2),
];

/// 紧挨在隔了多久前面的：最少、最多这么久，差一点到这么久。
const AT_LEAST: &[&str] = &["至少", "最少", "起码", "少说"];
const AT_MOST: &[&str] = &["至多", "最多", "顶多"];
const NEARLY: &[&str] = &["近", "快", "快要"];
/// 紧挨在时间词前面，会改意思的。没认出来改成了什么，就不能当没看见。
const CHANGING: &[&str] = &["大", "小", "上", "下", "多", "近", "快", "快到", "快要到"];

/// 只说了先后。
const LATER: &[&str] = &[
    "后来",
    "此后",
    "随后",
    "其后",
    "尔后",
    "事后",
    "接着",
    "不久以后",
    "不久之后",
    "不久后",
    "不久",
];
const EARLIER: &[&str] = &["此前", "先前", "早先", "事前"];
const ONWARD: &[&str] = &["以后", "之后", "过后", "以来", "后", "起"];
const BACK: &[&str] = &["以前", "之前", "前"];

const ABOUT: &[&str] = &[
    "大约",
    "大概",
    "约莫",
    "差不多",
    "左右",
    "前后",
    "上下",
    "约",
];

/// 一天里的时候。
const CLOCKS: &[(&[&str], Clock)] = &[
    (&["凌晨"], SMALL_HOURS),
    (&["大清早", "清晨", "拂晓", "黎明"], DAWN),
    (&["早上", "早晨", "清早", "一早", "早"], MORNING),
    (&["上午"], FORENOON),
    (&["正午", "中午", "晌午"], NOON),
    (&["下午", "午后"], AFTERNOON),
    (&["傍晚", "黄昏"], DUSK),
    (&["晚上", "晚间", "入夜", "晚"], EVENING),
    (
        &["深夜", "半夜", "午夜", "夜里", "夜晚", "夜间", "夜"],
        NIGHT,
    ),
];

/// 农历的节日是几月初几。
const FESTIVALS: &[(&[&str], i64, i64, i64)] = &[
    (&["春节", "大年初一"], 1, 1, 15),
    (&["元宵节", "元宵"], 1, 15, 15),
    (&["端午节", "端午"], 5, 5, 5),
    (&["七夕"], 7, 7, 7),
    (&["中元节", "中元"], 7, 15, 15),
    (&["中秋节", "中秋"], 8, 15, 15),
    (&["重阳节", "重阳"], 9, 9, 9),
    (&["腊八"], 12, 8, 8),
    (&["小年"], 12, 23, 25),
];

/// 剩下的字里有这些，就是还有话没认出来。
const TELLING: &str =
    "0123456789年月日号天岁旬周纪季代朝前后次翌隔第过每历不非未没或某能似据春夏秋冬初末底闰";
/// 这几个词里的“日”“天”不是说时间。
const HARMLESS: &[&str] = &["日军", "日本", "日寇", "日伪", "抗日", "天津", "天安门"];

impl<'a> Scan<'a> {
    fn new(chars: &'a [char]) -> Self {
        Self {
            chars,
            at: 0,
            unread: 0,
            rest: Vec::new(),
            year: None,
            lent: None,
            by: None,
            stem: None,
            part: None,
            shift: None,
            clock: None,
            about: false,
            measured: false,
            onward: None,
            wrong: None,
        }
    }

    fn left(&self) -> &'a [char] {
        &self.chars[self.at..]
    }

    /// 第 `start` 个字前面紧挨着的、没认出来的那些字，是不是以这些词之一结尾。
    fn follows(&self, start: usize, words: &[&str]) -> bool {
        let ahead: String = self.chars[self.unread..start].iter().collect();
        words.iter().any(|word| ahead.ends_with(word))
    }

    /// 眼前是这些词之一就跳过去。
    fn eat(&mut self, words: &[&str]) -> bool {
        let len = leading(self.left(), words);
        self.at += len.unwrap_or(0);
        len.is_some()
    }

    fn run(&mut self) -> Result<Reading, Reason> {
        while self.at < self.chars.len() {
            let start = self.at;
            let dated = self.calendar_name()
                || self.dynasty_year()
                || self.western_year()
                || self.stem_year()
                || self.interval()
                || self.date();
            // “大冬天”“大半夜”还是冬天、半夜。
            let season = !dated && self.season();
            if dated && self.follows(start, CHANGING)
                || season && self.follows(start, &CHANGING[1..])
            {
                self.wrong = Some(Reason::Unread);
            }
            if self.wrong.is_some() {
                break;
            }
            if dated || season || self.hour() || self.around() {
                self.unread = self.at;
            } else {
                self.rest.push(self.chars[self.at]);
                self.at += 1;
            }
        }
        if let Some(reason) = self.wrong {
            return Err(reason);
        }
        if self.rest.iter().any(|c| TELLING.contains(*c)) {
            return Err(Reason::Unread);
        }
        if let (Some(stem), Some(year)) = (self.stem, self.year)
            && year.from == year.to
            && calendar::sexagenary_of(year.from) != stem
        {
            return Err(Reason::Mismatch);
        }
        let at = self.absolute()?;
        let mut shift = self.shift;
        if let Some(shift) = &mut shift {
            if self.onward.is_some() || (self.part.is_some() && shift.years.is_none()) {
                return Err(Reason::Unread);
            }
            shift.part = self.part;
            if self.measured && self.part.is_none() {
                // 头年年尾到第四年年头，三年零几个月，也说“三年后”。
                shift.years = None;
            }
            if self.about {
                let slack = |days: i64| match days.abs() {
                    OPEN => 0,
                    days => days * ABOUT_PERCENT / 100,
                };
                shift.days.from -= slack(shift.days.from);
                shift.days.to += slack(shift.days.to);
            }
        }
        if at.is_none() && shift.is_none() {
            // 只有干支的，六十年一轮，不知道是哪一轮。
            return Err(if self.stem.is_some() {
                Reason::Uncertain
            } else {
                Reason::Unread
            });
        }
        Ok(Reading {
            at,
            shift,
            clock: self.clock,
        })
    }

    fn absolute(&self) -> Result<Option<Span>, Reason> {
        let Some(year) = self.year.or(self.lent.filter(|_| self.shift.is_none())) else {
            return Ok(None);
        };
        let mut span = year.span(self.part).ok_or(Reason::Uncertain)?;
        if self.about {
            let days = match self.part {
                Some(Part::Dates { dates: Some(_), .. } | Part::LastDay) => ABOUT_DAYS,
                Some(_) => MONTH_DAYS.1,
                None => ABOUT_YEARS * YEAR_DAYS.1,
            };
            span = span.widened(days);
        }
        match self.onward {
            Some(true) => span.to = OPEN,
            Some(false) => span.from = -OPEN,
            None => {}
        }
        Ok(Some(span))
    }

    fn calendar_name(&mut self) -> bool {
        if self.eat(&["农历", "阴历", "旧历", "夏历"]) {
            self.by = Some(By::Lunar);
        } else if self.eat(&["公历", "阳历", "新历", "西历"]) {
            self.by = Some(By::Solar);
        } else {
            return false;
        }
        true
    }

    fn set_year(&mut self, from: i64, to: i64, kind: Kind) {
        // “农历1937年”说的是农历那一年。
        let kind = if self.by == Some(By::Lunar) {
            Kind::Lunar
        } else {
            kind
        };
        match self.year {
            Some(year) if (year.from, year.to) == (from, to) => {
                if kind == Kind::Lunar {
                    self.year = Some(Year { from, to, kind });
                }
            }
            Some(_) => self.wrong = Some(Reason::Mismatch),
            None => self.year = Some(Year { from, to, kind }),
        }
    }

    /// 紧跟着年份的“初、中、底”。
    fn of_year(&mut self) {
        // “初冬”“中秋”不是年初、年中。
        if self
            .chars
            .get(self.at + 1)
            .is_some_and(|c| "春夏秋冬元".contains(*c))
        {
            return;
        }
        let part = if self.eat(&["年初", "初", "年头"]) {
            YEAR_START
        } else if self.eat(&["年底", "年末", "年尾", "年关", "底", "末", "尾"]) {
            YEAR_END
        } else if self.eat(&["年中", "中"]) {
            YEAR_MIDDLE
        } else if self.eat(&["上半年"]) {
            FIRST_HALF
        } else if self.eat(&["下半年"]) {
            SECOND_HALF
        } else {
            return;
        };
        self.set_part(Part::Fixed(part.0, part.1));
    }

    fn set_part(&mut self, part: Part) {
        if self.part.is_some() {
            self.wrong = Some(Reason::Unread);
        }
        self.part = Some(part);
    }

    /// “光绪二十年”“民国二十六年”“光绪甲午年”“康熙年间”。
    fn dynasty_year(&mut self) -> bool {
        let left = self.left();
        let (len, used, kind) = if starts_with(left, "民国") {
            (2, calendar::minguo(), Kind::Either)
        } else if let Some((len, used)) = calendar::era(left) {
            (len, used, Kind::Lunar)
        } else {
            return false;
        };
        let start = self.at;
        self.at += len;
        let number = if self.eat(&["元年"]) {
            Some(1)
        } else {
            match number::read(self.chars, self.at) {
                Some(count)
                    if count.from == count.to
                        && matches!(self.chars.get(count.end), Some('年' | '载')) =>
                {
                    self.at = count.end + 1;
                    Some(count.from)
                }
                _ => None,
            }
        };
        let stem = calendar::sexagenary(self.left());
        if stem.is_some() {
            self.at += 2;
            self.eat(&["年"]);
        }
        if number.is_none() && stem.is_none() {
            let whole = self.eat(&["年间", "初年", "末年", "中叶", "年代", "时期", "时", "朝"]);
            match used[..] {
                [(first, years)] if whole => self.set_year(first, first + years - 1, kind),
                // “大观楼”“中和路”不是年号。
                _ if !whole => self.at = start,
                _ => self.wrong = Some(Reason::Uncertain),
            }
            return whole;
        }
        let mut years: Vec<i64> = used
            .iter()
            .flat_map(|&(first, count)| (first..first + count).map(move |year| (first, year)))
            .filter(|&(first, year)| number.is_none_or(|number| year - first + 1 == number))
            .filter(|&(_, year)| stem.is_none_or(|stem| calendar::sexagenary_of(year) == stem))
            .map(|(_, year)| year)
            .collect();
        years.sort_unstable();
        years.dedup();
        match years[..] {
            [year] => {
                self.set_year(year, year, kind);
                self.of_year();
            }
            // 没有这一年，或者同一个年号有两个、一甲子里有两回。
            _ => self.wrong = Some(Reason::Uncertain),
        }
        true
    }

    /// “1937年”“一九三七年”“公元前221年”“1937-07-07”“二十世纪三十年代”。
    fn western_year(&mut self) -> bool {
        let named = self.eat(&["公元"]);
        let before = named && self.eat(&["前"]);
        let Some(count) = number::read(self.chars, self.at) else {
            if named {
                self.wrong = Some(Reason::Unread);
            }
            return named;
        };
        let digits = |at: usize| {
            let rest = self.chars.get(at..).unwrap_or_default();
            rest.iter().take_while(|c| c.is_ascii_digit()).count()
        };
        let mark = |at: usize| matches!(self.chars.get(at), Some('-' | '/' | '.'));
        let value = |at: usize, len: usize| {
            let text: String = self.chars[at..at + len].iter().collect();
            text.parse::<i64>().unwrap_or(0)
        };
        // 1937-07-07、1937/7
        if digits(self.at) == 4 && mark(self.at + 4) && matches!(digits(self.at + 5), 1 | 2) {
            let year = value(self.at, 4);
            let (at, len) = (self.at + 5, digits(self.at + 5));
            let month = value(at, len);
            self.at = at + len;
            let mut dates = None;
            if mark(self.at) && matches!(digits(self.at + 1), 1 | 2) {
                let len = digits(self.at + 1);
                let date = value(self.at + 1, len);
                dates = Some((date, date));
                self.at += 1 + len;
            }
            self.set_year(year, year, Kind::Western);
            self.set_part(Part::Dates {
                months: (month, month),
                leap: false,
                dates,
                by: By::Solar,
            });
            return true;
        }
        let after = &self.chars[count.end..];
        // 二十世纪三十年代
        if starts_with(after, "世纪") && count.from == count.to {
            if let Some(tens) = number::read(self.chars, count.end + 2)
                && starts_with(&self.chars[tens.end..], "年代")
                && tens.from == tens.to
                && tens.from % 10 == 0
            {
                let first = (count.from - 1) * 100 + tens.from;
                self.at = tens.end + 2;
                self.set_year(first, first + 9, Kind::Western);
                return true;
            }
            return false;
        }
        let plausible = named || (1000..3000).contains(&count.from) && count.to < 3000;
        if !plausible {
            if named {
                self.wrong = Some(Reason::Unread);
            }
            return named;
        }
        if starts_with(after, "年代") && count.from == count.to && count.from % 10 == 0 {
            self.at = count.end + 2;
            self.set_year(count.from, count.from + 9, Kind::Western);
            return true;
        }
        // “1937”自己成句，或者后面只跟着“春”“初”。
        let alone = digits(self.at) == 4
            && after
                .first()
                .is_none_or(|c| "春夏秋冬初末底~至到".contains(*c));
        if !after.starts_with(&['年']) && !alone && !named {
            return false;
        }
        self.at = count.end;
        self.eat(&["年"]);
        if before {
            self.set_year(1 - count.to, 1 - count.from, Kind::Western);
        } else {
            self.set_year(count.from, count.to, Kind::Western);
        }
        self.of_year();
        true
    }

    /// 只写干支的年。
    fn stem_year(&mut self) -> bool {
        let Some(stem) = calendar::sexagenary(self.left()) else {
            return false;
        };
        let year = self.chars.get(self.at + 2) == Some(&'年');
        if !year && self.year.is_none() {
            return false;
        }
        self.at += 2 + usize::from(year);
        self.stem = Some(stem);
        true
    }

    fn set_shift(&mut self, shift: Shift) {
        // “1937年7月7日那天”里的“那天”没有多说什么；“1937年的前一年”却不是 1937 年，不知道怎么数。
        if self.year.is_some() {
            if shift.days.from > 0 || shift.days.to < 0 {
                self.wrong = Some(Reason::Unread);
            }
        } else if self.shift.is_some() {
            self.wrong = Some(Reason::Unread);
        } else {
            self.shift = Some(shift);
        }
    }

    /// “次日”“三天后”“过了两年”“第三天”。
    fn interval(&mut self) -> bool {
        for &(words, from, to, clock) in DAY_WORDS {
            if self.eat(words) {
                self.clock = self.clock.or(clock);
                self.set_shift(Shift::days(from, to));
                return true;
            }
        }
        for &(words, from, to) in YEAR_WORDS {
            if self.eat(words) {
                self.set_shift(Shift::years(from, to));
                self.of_year();
                return true;
            }
        }
        if self.eat(LATER) {
            self.set_shift(Shift::days(0, OPEN));
            return true;
        }
        if self.eat(EARLIER) {
            self.set_shift(Shift::days(-OPEN, 0));
            return true;
        }
        self.ordinal() || self.duration()
    }

    /// “第三天”是两天后，也有人当三天后。
    fn ordinal(&mut self) -> bool {
        if self.left().first() != Some(&'第') {
            return false;
        }
        let Some(count) = number::read(self.chars, self.at + 1) else {
            return false;
        };
        let after = &self.chars[count.end..];
        let (low, high) = (count.from - 1, if count.to > 1 { count.to } else { 0 });
        let Some((len, unit)) = Unit::at(after) else {
            return false;
        };
        self.at = count.end + len;
        self.set_shift(match unit {
            Unit::Year => Shift::years(low, high),
            Unit::Day => Shift::days(low, high),
            Unit::Month => Shift::days((low * 30 - 30).max(0), high * 31 + 30),
            Unit::Week => Shift::days((low * 7 - 6).max(0), high * 7 + 6),
            Unit::Ten => Shift::days((low * 10 - 9).max(0), high * 10 + 9),
        });
        true
    }

    fn duration(&mut self) -> bool {
        let start = self.at;
        let passed = self.eat(&["又过了", "过了", "隔了", "时隔", "相隔", "又过", "过"]);
        if self.eat(&["多年", "好多年", "很多年"]) {
            return self.directed(
                start,
                passed,
                Shift::days(2 * YEAR_DAYS.0, MANY_YEARS * YEAR_DAYS.1),
                None,
            );
        }
        for (words, (from, to)) in [
            (&["大半年"][..], MOST_OF_A_YEAR_DAYS),
            (&["小半年"], LESS_THAN_HALF_YEAR_DAYS),
            (&["大半个月", "大半月"], MOST_OF_A_MONTH_DAYS),
            (&["小半个月", "小半月"], LESS_THAN_HALF_MONTH_DAYS),
            (&["半年多"], OVER_HALF_YEAR_DAYS),
            (&["半年"], HALF_YEAR_DAYS),
            (&["半个多月", "半月多"], OVER_HALF_MONTH_DAYS),
            (&["半个月", "半月"], HALF_MONTH_DAYS),
        ] {
            if self.eat(words) {
                return self.directed(start, passed, Shift::days(from, to), None);
            }
        }
        self.eat(&["好"]);
        let Some(count) = number::read(self.chars, self.at) else {
            self.at = start;
            return false;
        };
        let after = &self.chars[count.end..];
        // “一个半月”
        let (half, after) = match after.strip_prefix(&['个', '半']) {
            Some(rest) => (true, rest),
            None => (false, after),
        };
        // “一个半月”去掉“个半”剩“月”。单写“七月后”分不清是七月以后还是七个月后，不认。
        let month = || (half && after.first() == Some(&'月')).then_some((1, Unit::Month));
        let Some((len, unit)) = Unit::at(after).or_else(month) else {
            self.at = start;
            return false;
        };
        self.at = count.end + if half { 2 } else { 0 } + len;
        // “两年多”“三个多月”“十余年”：满了这么多，再加一个就不到了。
        let more = ['多', '余'];
        let inside = self.chars[count.end - 1..self.at].iter();
        let over = inside.clone().any(|c| more.contains(c));
        let half = half || !over && self.eat(&["半"]);
        let over = over || !half && self.eat(&["多", "余"]);
        let (from, to) = if over {
            unit.over(count.from, count.to)
        } else {
            unit.days(count.from, count.to, half)
        };
        // “三年后的春天”可能落在第三个年头，也可能在第四个。
        let years = (unit == Unit::Year).then_some((count.from, count.to + 1));
        self.directed(start, passed, Shift::days(from, to), years)
    }

    /// 后面要写着“后”或“前”，或者前面写着“过了”，才是隔了多久；光说“三天”的不是。
    fn directed(
        &mut self,
        start: usize,
        passed: bool,
        shift: Shift,
        years: Option<(i64, i64)>,
    ) -> bool {
        self.about |= self.eat(&["左右", "上下"]);
        let later = self.eat(ONWARD) || passed;
        if !later && !self.eat(BACK) {
            self.at = start;
            return false;
        }
        self.measured = true;
        let Span { mut from, mut to } = shift.days;
        // “至少三年后”没有上限，“最多三年后”没有下限；“近三年后”差一点到三年。
        let (least, most) = (self.follows(start, AT_LEAST), self.follows(start, AT_MOST));
        let nearly = self.follows(start, NEARLY);
        if least {
            to = OPEN;
        } else if most {
            from = 0;
        } else if nearly {
            from -= from * ABOUT_PERCENT / 100;
        }
        let bounded = least || most || nearly;
        let years = years.filter(|_| !bounded);
        // 已经算进去了，不再当成没认出来的。
        if bounded {
            self.unread = start;
        }
        self.set_shift(if later {
            Shift {
                days: Span { from, to },
                years,
                ..shift
            }
        } else {
            Shift {
                days: Span {
                    from: -to,
                    to: -from,
                },
                years: years.map(|(from, to)| (-to, -from)),
                ..shift
            }
        });
        true
    }

    /// 月、日、节日。
    fn date(&mut self) -> bool {
        if self.eat(&["除夕", "大年三十"]) {
            self.set_part(Part::LastDay);
            return true;
        }
        for &(words, month, from, to) in FESTIVALS {
            if self.eat(words) {
                self.set_part(Part::Dates {
                    months: (month, month),
                    leap: false,
                    dates: Some((from, to)),
                    by: By::Lunar,
                });
                return true;
            }
        }
        for (word, from, to) in [
            ("清明", (4, 4), (4, 6)),
            ("冬至", (12, 21), (12, 23)),
            ("元旦", (1, 1), (1, 1)),
        ] {
            if self.eat(&[word]) {
                self.set_part(Part::Fixed(from, to));
                return true;
            }
        }
        let start = self.at;
        let leap = self.eat(&["闰"]);
        let arabic = self.left().first().is_some_and(char::is_ascii_digit);
        let (months, mut by) = if self.eat(&["正月"]) {
            ((1, 1), By::Lunar)
        } else if self.eat(&["冬月"]) {
            ((11, 11), By::Lunar)
        } else if self.eat(&["腊月"]) {
            ((12, 12), By::Lunar)
        } else if self.eat(&["元月"]) {
            ((1, 1), By::Unclear)
        } else if let Some(count) = number::read(self.chars, self.at)
            && self.chars.get(count.end) == Some(&'月')
        {
            self.at = count.end + 1;
            let by = if arabic { By::LikelySolar } else { By::Unclear };
            ((count.from, count.to), by)
        } else {
            self.at = start;
            return false;
        };
        if leap {
            by = By::Lunar;
        }
        self.eat(&["份"]);
        let dates = self.day_of_month(&mut by);
        // 写明历法的，照写明的。
        if let Some(named) = self.by {
            by = named;
        }
        self.set_part(Part::Dates {
            months,
            leap,
            dates,
            by,
        });
        true
    }

    fn day_of_month(&mut self, by: &mut By) -> Option<(i64, i64)> {
        self.eat(&["的"]);
        for (words, from, to) in [
            (&["上旬"][..], 1, 10),
            (&["中旬"], 11, 20),
            (&["下旬"], 21, 31),
            (&["底", "末"], 20, 31),
        ] {
            if self.eat(words) {
                return Some((from, to));
            }
        }
        if self.left().first() == Some(&'初') {
            if let Some(count) = number::read(self.chars, self.at + 1)
                && count.to <= 10
            {
                self.at = count.end;
                self.eat(&["日"]);
                *by = By::Lunar;
                return Some((count.from, count.to));
            }
            self.at += 1;
            return Some((1, 10));
        }
        let twenties = self.left().first() == Some(&'廿');
        let arabic = self.left().first().is_some_and(char::is_ascii_digit);
        let count = number::read(self.chars, self.at)?;
        let marked = matches!(self.chars.get(count.end), Some('日' | '号'));
        // “七月三天后”里的“三”不是日子。
        let next_is_unit = Unit::at(&self.chars[count.end..]).is_some() && !marked;
        let next_is_hour = matches!(self.chars.get(count.end), Some('点' | '时'));
        if next_is_unit || next_is_hour || !(1..=31).contains(&count.to) {
            return None;
        }
        self.at = count.end + usize::from(marked);
        *by = match by {
            By::Lunar => By::Lunar,
            _ if twenties => By::Lunar,
            _ if marked || arabic => By::LikelySolar,
            _ => By::Unclear,
        };
        Some((count.from, count.to))
    }

    fn season(&mut self) -> bool {
        let left = self.left();
        let lead = usize::from(
            left.first()
                .is_some_and(|c| "初早仲孟阳暮晚季残深盛寒隆中开入立".contains(*c)),
        );
        let Some(which) = left
            .get(lead)
            .and_then(|c| "春夏秋冬".chars().position(|one| one == *c))
        else {
            let whole = [
                (&["年初", "年头"][..], YEAR_START),
                (&["年底", "年末", "年尾", "年关", "岁末", "岁尾"], YEAR_END),
                (&["年中"], YEAR_MIDDLE),
                (&["上半年"], FIRST_HALF),
                (&["下半年"], SECOND_HALF),
            ];
            for (words, (from, to)) in whole {
                if self.eat(words) {
                    self.set_part(Part::Fixed(from, to));
                    return true;
                }
            }
            return false;
        };
        self.at += lead + 1;
        self.eat(&["天", "季", "日", "末", "初"]);
        let (from, to) = SEASONS[which];
        self.set_part(Part::Fixed(from, to));
        true
    }

    fn hour(&mut self) -> bool {
        if let Some(count) = number::read(self.chars, self.at)
            && matches!(self.chars.get(count.end), Some('点' | '时'))
        {
            self.at = count.end + 1;
            self.eat(&["钟", "半", "整", "多"]);
            if let Some(minutes) = number::read(self.chars, self.at)
                && matches!(self.chars.get(minutes.end), Some('分' | '刻'))
            {
                self.at = minutes.end + 1;
            }
            let evening = self.clock.is_some_and(|clock| clock.from >= 12);
            let morning = self.clock.is_some_and(|clock| clock.to <= 12);
            // “八点”不说早晚，分不清。
            self.clock = match (count.from, count.to) {
                (from, to) if to > 24 || from > to => None,
                (from, to) if from > 12 || morning => Some(Clock::hours(from, to + 1)),
                (from, to) if evening && to < 12 => Some(Clock::hours(from + 12, to + 13)),
                _ => self.clock,
            };
            return true;
        }
        let branch = self
            .left()
            .first()
            .and_then(|c| "子丑寅卯辰巳午未申酉戌亥".chars().position(|one| one == *c));
        if let Some(branch) = branch
            && self.chars.get(self.at + 1) == Some(&'时')
        {
            self.at += 2;
            let branch = branch as i64;
            self.clock = (branch > 0).then_some(Clock::hours(branch * 2 - 1, branch * 2 + 1));
            return true;
        }
        for &(words, clock) in CLOCKS {
            if self.eat(words) {
                self.clock = Some(clock);
                return true;
            }
        }
        false
    }

    /// “左右”“以后”，和说了等于没说的字。
    fn around(&mut self) -> bool {
        if self.eat(HARMLESS) {
            return true;
        }
        if self.eat(ABOUT) {
            self.about = true;
            return true;
        }
        if self.year.is_none() {
            // 自己成句的“以后”“之前”。
            let alone = self.at == 0 && self.shift.is_none();
            if alone && leading(self.left(), &ONWARD[..2]) == Some(self.chars.len()) {
                self.shift = Some(Shift::days(0, OPEN));
                self.at = self.chars.len();
                return true;
            }
            if alone && leading(self.left(), &BACK[..2]) == Some(self.chars.len()) {
                self.shift = Some(Shift::days(-OPEN, 0));
                self.at = self.chars.len();
                return true;
            }
            return false;
        }
        if self.eat(ONWARD) {
            self.onward = Some(true);
            return true;
        }
        if self.eat(BACK) {
            self.onward = Some(false);
            return true;
        }
        false
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unit {
    Day,
    Week,
    Ten,
    Month,
    Year,
}

impl Unit {
    fn at(chars: &[char]) -> Option<(usize, Self)> {
        [
            (&["天", "日"][..], Self::Day),
            (
                &[
                    "个多星期",
                    "个多礼拜",
                    "个星期",
                    "个礼拜",
                    "星期",
                    "礼拜",
                    "周",
                ],
                Self::Week,
            ),
            (&["旬"], Self::Ten),
            (&["个多月", "个月"], Self::Month),
            (&["个年头", "年", "载"], Self::Year),
        ]
        .into_iter()
        .find_map(|(words, unit)| Some((leading(chars, words)?, unit)))
    }

    /// 一个这样的单位最少、最多是几天，说得粗时前后各放宽几天。
    fn size(self) -> (i64, i64, i64) {
        match self {
            Self::Day => (1, 1, 1),
            Self::Week => (7, 7, 3),
            Self::Ten => (10, 10, 3),
            Self::Month => (MONTH_DAYS.0, MONTH_DAYS.1, 15),
            Self::Year => (YEAR_DAYS.0, YEAR_DAYS.1, 183),
        }
    }

    /// “两年多”：满了两年，不到三年，两头都不再放宽。
    fn over(self, from: i64, to: i64) -> (i64, i64) {
        let (short, long, _) = self.size();
        // “二十多天”的数里已经带着“多”了，到二十九天。
        let more = if from == to {
            1
        } else {
            i64::from(self != Self::Day)
        };
        (from * short, (to + more) * long)
    }

    /// 从几个到几个这样的单位，最少、最多是几天。前后各放宽半个单位，数大了按百分之几放宽。
    fn days(self, from: i64, to: i64, half: bool) -> (i64, i64) {
        let (short, long, slack) = self.size();
        let half = |days: i64| if half { days / 2 } else { 0 };
        let (from, to) = (from * short + half(short), to * long + half(long));
        // “一天后”是第二天，至多第三天。“几天后”本来就是一段。
        if self == Self::Day && from != to {
            return (from, to);
        }
        let wide = |days: i64| slack.max(days * LONG_SPAN_PERCENT / 100);
        ((from - wide(from)).max(1), to + wide(to))
    }
}

#[cfg(test)]
mod tests {
    use super::{calendar::day, *};

    fn at(text: &str) -> Option<(Day, Day)> {
        parse(text).ok()?.at.map(|span| (span.from, span.to))
    }

    fn whole(year: i64) -> (Day, Day) {
        (day(year, 1, 1), day(year, 12, 31))
    }

    fn one(year: i64, month: i64, date: i64) -> (Day, Day) {
        (day(year, month, date), day(year, month, date))
    }

    #[test]
    fn one_day_written_in_every_calendar() {
        for text in [
            "1937年7月7日",
            "1937-07-07",
            "1937/7/7",
            "１９３７年７月７日",
            "一九三七年七月七日",
            "公元1937年7月7号",
            "民国二十六年七月七日",
            "民国26年7月7日",
            "民国丁丑年七月七日",
            "农历丁丑年五月廿九（1937年）",
            "1937年七月七日卢沟桥事变那天",
            "一九三七年七月七日，日军进攻的那天",
        ] {
            assert_eq!(at(text), Some(one(1937, 7, 7)), "{text}");
        }
    }

    #[test]
    fn a_year_and_parts_of_it() {
        for (text, from, to) in [
            ("1937年", (1937, 1, 1), (1937, 12, 31)),
            ("1937", (1937, 1, 1), (1937, 12, 31)),
            ("民国二十六年", (1937, 1, 1), (1937, 12, 31)),
            ("1937年7月", (1937, 7, 1), (1937, 7, 31)),
            ("1937-07", (1937, 7, 1), (1937, 7, 31)),
            ("1937年7月上旬", (1937, 7, 1), (1937, 7, 10)),
            ("1937年2月下旬", (1937, 2, 21), (1937, 2, 28)),
            ("1937年7月至9月", (1937, 7, 1), (1937, 9, 30)),
            ("1937年到1939年", (1937, 1, 1), (1939, 12, 31)),
            ("二十世纪三十年代", (1930, 1, 1), (1939, 12, 31)),
            ("1930年代", (1930, 1, 1), (1939, 12, 31)),
            ("1937年上半年", (1937, 1, 1), (1937, 7, 31)),
            // 冬天跨年。
            ("1937年冬", (1937, 10, 20), (1938, 2, 28)),
            ("1937年底", (1937, 11, 1), (1938, 2, 20)),
            ("民国二十六年初冬", (1937, 10, 20), (1938, 2, 28)),
            // 约数不当确数。
            ("1937年前后", (1934, 12, 31), (1940, 1, 2)),
        ] {
            let day = |(year, month, date)| day(year, month, date);
            let found = at(text).unwrap();
            assert!(
                (found.0 - day(from)).abs() <= 2 && (found.1 - day(to)).abs() <= 2,
                "{text} {found:?}"
            );
        }
    }

    /// 腊月落在下一年，闰月只认那一年真有的。
    #[test]
    fn lunar_months_cross_the_year() {
        // 民国二十六年腊月是 1938 年 1 月；说的也可能是年头那个腊月。
        assert_eq!(
            at("民国二十六年腊月"),
            Some((day(1937, 1, 13), day(1938, 1, 30)))
        );
        assert_eq!(
            at("农历1937年腊月"),
            Some((day(1938, 1, 2), day(1938, 1, 30)))
        );
        assert_eq!(at("农历1937年腊月廿三"), Some(one(1938, 1, 24)));
        assert_eq!(at("1937年中秋"), Some(one(1937, 9, 19)));
        assert_eq!(at("1938年闰七月初一"), Some(one(1938, 8, 25)));
        assert_eq!(
            parse("1937年闰七月初一"),
            Err(Reason::Uncertain),
            "那年没有闰月"
        );
        assert_eq!(parse("1937年2月30日"), Err(Reason::Uncertain));
        // 1938 年 1 月和“民国二十六年腊月”对得上。
        let (from, to) = at("1938年1月").unwrap();
        let (first, last) = at("民国二十六年腊月").unwrap();
        assert!(from <= last && first <= to);
        // 光绪二十年腊月在 1895 年 1 月，没有表，只给盖得住的起止。
        let (from, to) = at("光绪二十年腊月").unwrap();
        assert!(from < day(1895, 1, 1) && to >= day(1895, 1, 25));
    }

    #[test]
    fn eras_only_when_certain() {
        let touches = |text: &str, year: i64| {
            let (from, to) = at(text).unwrap();
            from <= whole(year).1 && whole(year).0 <= to && to - from < 420
        };
        for (text, year) in [
            ("光绪二十年", 1894),
            ("清光绪二十年", 1894),
            ("光绪甲午年", 1894),
            ("光绪二十年甲午", 1894),
            ("贞观三年", 629),
            ("至元二十年", 1283),
            ("唐元和三年", 808),
            ("公元前221年", -220),
        ] {
            assert!(touches(text, year), "{text}");
        }
        for text in [
            "甲午年",
            "至元三年",
            "元和三年",
            "光绪四十年",
            "康熙壬寅年",
            "民国五十年",
        ] {
            assert_eq!(parse(text), Err(Reason::Uncertain), "{text}");
        }
        assert_eq!(parse("光绪二十一年甲午"), Err(Reason::Uncertain));
        assert_eq!(parse("1895年甲午"), Err(Reason::Mismatch));
        assert_eq!(at("康熙年间"), at("清康熙年间"));
        for text in [
            "",
            "某年",
            "那时候",
            "三十年代",
            "37年",
            "7月7日",
            "大观楼",
            "很久以前",
            "不是1937年",
            "1937年的前一年",
            "三天",
            "他十七岁那年",
            "1937年后第三年",
        ] {
            assert!(parse(text).is_err(), "{text}");
        }
    }

    #[test]
    fn how_long_after() {
        let gap = |text: &str| {
            let reading = parse(text).unwrap_or_else(|reason| panic!("{text} {reason:?}"));
            assert_eq!(reading.at, None, "{text}");
            let days = reading.shift.unwrap().days;
            (days.from, days.to)
        };
        for (text, from, to) in [
            ("当天", 0, 0),
            ("第二天", 1, 1),
            ("次日清晨", 1, 1),
            ("第三天", 2, 3),
            ("前一天", -1, -1),
            ("三天后", 2, 4),
            ("过了三天", 2, 4),
            ("三天前", -4, -2),
            ("几天后", 2, 9),
            ("十来天后", 8, 15),
            ("一周后", 4, 10),
            ("两个月后", 41, 77),
            ("半年后", 150, 200),
            ("一个半月后", 27, 61),
            // “多”是满了还有余，不到下一个；两头都不放宽。
            ("一年多后", 365, 732),
            ("两年多后", 730, 1098),
            ("过了两年多", 730, 1098),
            ("两年多以前", -1098, -730),
            ("十多年后", 3650, 7320),
            ("十余年后", 3650, 7320),
            ("三个多月后", 84, 124),
            ("三个月多后", 84, 124),
            ("一个多月后", 28, 62),
            ("一个多星期后", 7, 14),
            ("二十余天后", 20, 29),
            ("二十多天后", 20, 29),
            ("半年多后", 180, 366),
            ("半个多月后", 15, 31),
            ("大半年后", 150, 340),
            ("小半年前", -200, -90),
            ("近半年后", 120, 200),
            ("最多三天后", 0, 4),
            ("起码三天后", 2, OPEN),
            ("上上个月", -92, -29),
            ("后来", 0, OPEN),
            ("之前", -OPEN, 0),
        ] {
            assert_eq!(gap(text), (from, to), "{text}");
        }
        // “三年后”是两年半到三年半，“三年前”反过来。
        let (from, to) = gap("三年后");
        assert!((900..=915).contains(&from) && (1270..=1290).contains(&to));
        assert_eq!(gap("三年前"), (-to, -from));
        assert_eq!(gap("时隔三年"), (from, to));
    }

    /// “次年”按年头数：年尾到下一年年头只隔一天，不是三百六十五天。
    #[test]
    fn next_year_goes_by_the_calendar() {
        let after = |text: &str, year, month, date| {
            let (from, to) = one(year, month, date);
            let span = parse(text)
                .unwrap()
                .shift
                .unwrap()
                .after(Span { from, to }, true);
            (span.from, span.to)
        };
        let (from, to) = after("次年", 1937, 7, 7);
        assert_eq!(from, day(1938, 1, 1));
        assert!(to >= day(1938, 12, 31) && to < day(1939, 3, 1));
        // 1938 年 1 月 24 日还在丁丑年腊月，“次年正月”是一个星期以后。
        let (from, to) = after("次年正月", 1938, 1, 24);
        assert!(from <= day(1938, 1, 31) && to >= day(1939, 3, 20));
        assert_eq!(after("次年正月初一", 1937, 7, 7).0, day(1938, 1, 31));
        let (from, to) = after("那年冬天", 1937, 7, 7);
        assert!(from <= day(1937, 11, 1) && from > day(1937, 7, 7) && to >= day(1938, 2, 28));
        let (from, to) = after("三年后的春天", 1937, 7, 7);
        assert!(from >= day(1940, 1, 1) && to < day(1941, 2, 1));
        // 量出来的不看年头：头年十一月到第四年二月，也是“三年后”。
        let (from, to) = after("三年后", 1937, 11, 1);
        assert!(from < day(1940, 6, 1) && to > day(1941, 2, 1));
        // 不知道是哪一年时，只知道至少隔一天。
        let gap = parse("次年").unwrap().shift.unwrap().days;
        assert_eq!(gap.from, 1);
        assert!(gap.to >= 730);
    }

    #[test]
    fn hours_when_written() {
        let clock = |text: &str| {
            let clock = parse(text).unwrap().clock?;
            Some((clock.from, clock.to))
        };
        assert_eq!(clock("1937年7月7日上午"), Some((6, 12)));
        assert_eq!(clock("1937年7月7日晚八点"), Some((20, 21)));
        assert_eq!(clock("1937年7月7日15时30分"), Some((15, 16)));
        assert_eq!(clock("1937年7月7日八点"), None, "分不清早晚");
        assert_eq!(clock("当天傍晚"), Some((16, 20)));
        // 夜里分不清是前半夜还是后半夜：说不出比什么时候早、比什么时候晚。
        assert_eq!(clock("1937年7月7日夜"), Some((0, 24)));
        assert_eq!(clock("当夜"), Some((0, 24)));
    }

    #[test]
    fn the_written_words_and_the_given_range() {
        let time = |text: Option<&str>, from: Option<&str>, to: Option<&str>| BookTime {
            text: text.map(Into::into),
            from: from.map(Into::into),
            to: to.map(Into::into),
        };
        let span = |time: &BookTime| read(time).unwrap().at.map(|span| (span.from, span.to));
        assert_eq!(read(&time(None, None, None)), Err(Reason::NoTime));
        assert_eq!(read(&time(Some(" "), None, None)), Err(Reason::NoTime));
        assert_eq!(
            span(&time(None, Some("1937"), Some("1938-03"))),
            Some((day(1937, 1, 1), day(1938, 3, 31)))
        );
        assert_eq!(
            span(&time(None, Some("1937"), None)),
            Some((day(1937, 1, 1), OPEN))
        );
        assert_eq!(
            read(&time(None, Some("1938"), Some("1937"))),
            Err(Reason::Backwards)
        );
        assert_eq!(
            read(&time(Some("1937年"), Some("1938"), Some("1938"))),
            Err(Reason::Mismatch)
        );
        assert_eq!(read(&time(None, Some("开战"), None)), Err(Reason::Unread));
        // 原话只说“三天后”，换算好的日子也在：两样都留着。
        let both = read(&time(
            Some("三天后"),
            Some("1937-07-10"),
            Some("1937-07-10"),
        ))
        .unwrap();
        assert!(both.at.is_some() && both.shift.is_some());
        assert_eq!(
            span(&time(Some("那年夏天"), Some("1937"), Some("1937"))),
            Some(whole(1937))
        );
    }
}
