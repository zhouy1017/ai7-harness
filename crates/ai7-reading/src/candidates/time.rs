//! 书中时间：读好的两头（[`Moment`]）换成从哪一天到哪一天，或者比另一处晚多久。
//!
//! 只认固定写法，不从原话里猜。

use ai7_protocol::work::{
    archive::BookTime,
    norm::{Date, Moment, Part, Unit},
};

use super::{
    Reason,
    calendar::{self, Day},
    tuning::*,
};

/// 没有边的一头。
pub(super) const OPEN: Day = 1_000_000_000;

/// 一天里从几点到几点，前一个算、后一个不算。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Clock {
    pub from: i64,
    pub to: i64,
}

impl Clock {
    pub const ALL_DAY: Self = Self { from: 0, to: 24 };

    /// 一天里从这一段到那一段。没写的一头到头。
    fn new(from: Option<Part>, to: Option<Part>) -> Self {
        Self {
            from: from.map_or(0, |part| PARTS[part as usize].0),
            to: to.map_or(24, |part| PARTS[part as usize].1),
        }
    }

    /// 写明了一先一后。
    pub fn apart(self, other: Self) -> bool {
        self.to <= other.from || other.to <= self.from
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

/// 比另一处晚多久（早的是负数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Shift {
    /// 按天算，最少、最多差几天。
    pub days: Span,
    /// 写的是几年：最少、最多差几个年头。
    years: Option<(i64, i64)>,
    /// 写的是正好几年，“三年后”三年半也算。
    round: bool,
    /// 写的是正好几个钟头。
    pub hours: Option<i64>,
}

impl Shift {
    /// 正好写着这么多。“三天后”和“第三天”、“一年后”和“次年”是同一种写法，两种意思都要盖住。
    fn exactly(count: i32, unit: Unit) -> Self {
        let tenth = count.abs() * LONG_SPAN_PERCENT / 100;
        let slack = match unit {
            Unit::Day if count.abs() > 1 => tenth.max(DAYS_SLACK),
            Unit::Day | Unit::Hour => 0,
            Unit::Month | Unit::Year => tenth,
        };
        let mut shift = Self::between((count - slack, unit), (count + slack, unit));
        shift.round = unit == Unit::Year && count != 0;
        shift.hours = (unit == Unit::Hour).then_some(i64::from(count));
        shift
    }

    /// 写着从多少到多少。
    fn between(from: (i32, Unit), to: (i32, Unit)) -> Self {
        let years = (from.1 == Unit::Year && to.1 == Unit::Year)
            .then_some((i64::from(from.0), i64::from(to.0)));
        Self {
            days: Span {
                from: days(from.0, from.1).0,
                to: days(to.0, to.1).1,
            },
            years,
            round: false,
            hours: None,
        }
    }

    /// 从 `anchor` 起隔了这么久是什么时候。
    pub fn after(self, anchor: Span) -> Span {
        self.by_calendar(anchor)
            .unwrap_or_else(|| self.counted(anchor))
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

    /// 按年头数的，公历和农历的年头都算上。
    pub fn by_calendar(self, anchor: Span) -> Option<Span> {
        let (from, to) = self.years.filter(|_| anchor.closed())?;
        let first = calendar::lunar_year_of(anchor.from).0 + from;
        let last = calendar::year_of(anchor.to).max(calendar::lunar_year_of(anchor.to).1) + to;
        let mut span = Span {
            from: calendar::day(first, 1, 1),
            to: calendar::new_year(last + 1).1 - 1,
        };
        if self.round && to > 0 {
            span.to = span.to.max(anchor.to + to * 366 + HALF_YEAR_DAYS);
        } else if self.round {
            span.from = span.from.min(anchor.from + from * 366 - HALF_YEAR_DAYS);
        }
        span.common(self.counted(anchor))
    }
}

/// 隔了这么多，最少、最多差几天。
fn days(count: i32, unit: Unit) -> (i64, i64) {
    let count = i64::from(count);
    // “下个月”：头一个月的月底到下个月的月初只隔一天，月初到月底隔着两个月。
    let calendar = |(short, long): (i64, i64)| {
        let least = if count > 0 {
            (count - 1) * short + 1
        } else {
            (count - 1) * long
        };
        let most = if count < 0 {
            (count + 1) * short - 1
        } else {
            (count + 1) * long
        };
        (least, most)
    };
    match unit {
        Unit::Hour if count < 0 => (-(23 - count) / 24, count / 24),
        Unit::Hour => (count / 24, (count + 23) / 24),
        Unit::Day => (count, count),
        Unit::Month => calendar(MONTH_DAYS),
        Unit::Year => calendar(YEAR_DAYS),
    }
}

/// 一处时间读出来的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Reading {
    /// 写着日子。
    At {
        span: Span,
        clock: Option<Clock>,
        /// 写到了哪一天。早年的农历换算出来是一段，写的字一样就还是同一天。
        day: bool,
    },
    /// 写着从别处算起隔了多久。
    After(Shift),
}

impl Reading {
    pub fn at(self) -> Option<Span> {
        match self {
            Self::At { span, .. } => Some(span),
            Self::After(_) => None,
        }
    }

    pub fn shift(self) -> Option<Shift> {
        match self {
            Self::At { .. } => None,
            Self::After(shift) => Some(shift),
        }
    }
}

/// 读一条事实、一件事的书中时间。
pub(super) fn read(time: &BookTime) -> Result<Reading, Reason> {
    let filled = |text: &'_ Option<String>| {
        let text = text.as_deref().filter(|text| !text.trim().is_empty());
        text.map(str::to_owned)
    };
    let end = |text: &Option<String>| {
        let read = |text: String| Moment::parse(&text).ok_or(Reason::Unread);
        filled(text).map(read).transpose()
    };
    match (end(&time.from)?, end(&time.to)?) {
        (None, None) if time.from.is_none() && time.to.is_none() => Err(Reason::NoTime),
        (None, None) => Err(Reason::Unread),
        (from, to) => match (on(&from), on(&to), since(&from)?, since(&to)?) {
            (from, to, None, None) => dates(from, to),
            (None, None, from, to) => gap(from, to).map(Reading::After),
            // 两头写法要一样。
            _ => Err(Reason::Unread),
        },
    }
}

fn on(end: &Option<Moment>) -> Option<&Date> {
    match end {
        Some(Moment::On(date)) => Some(date),
        _ => None,
    }
}

fn since(end: &Option<Moment>) -> Result<Option<(i32, Unit)>, Reason> {
    match end {
        Some(Moment::Since { count, unit, .. }) => {
            let far = days(count.saturating_abs(), *unit).1 > FURTHEST_YEAR * 366;
            if far {
                Err(Reason::Uncertain)
            } else {
                Ok(Some((*count, *unit)))
            }
        }
        _ => Ok(None),
    }
}

/// 只写了一头的，那一头以后（以前）都算。
fn gap(from: Option<(i32, Unit)>, to: Option<(i32, Unit)>) -> Result<Shift, Reason> {
    // 先比较写出的间隔，再给日历换算留余量，避免把“从一年后到三天后”读成有效范围。
    let hours = |(count, unit)| {
        i64::from(count)
            * match unit {
                Unit::Hour => 1,
                Unit::Day => 24,
                Unit::Month => 30 * 24,
                Unit::Year => 365 * 24,
            }
    };
    let shift = match (from, to) {
        (Some(from), Some(to)) if from == to => Shift::exactly(from.0, from.1),
        (Some(from), Some(to)) if hours(from) > hours(to) => return Err(Reason::Backwards),
        (Some(from), Some(to)) => Shift::between(from, to),
        (from, to) => {
            let one = from.or(to).unwrap_or((0, Unit::Day));
            let mut shift = Shift::between(one, one);
            shift.years = None;
            if from.is_none() {
                shift.days.from = -OPEN;
            } else {
                shift.days.to = OPEN;
            }
            shift
        }
    };
    if shift.days.from > shift.days.to {
        return Err(Reason::Backwards);
    }
    Ok(shift)
}

fn dates(from: Option<&Date>, to: Option<&Date>) -> Result<Reading, Reason> {
    let read = |date: Option<&Date>| {
        date.map(|date| span(date).ok_or(Reason::Uncertain))
            .transpose()
    };
    let (first, last) = (read(from)?, read(to)?);
    let span = Span {
        from: first.map_or(-OPEN, |span| span.from),
        to: last.map_or(OPEN, |span| span.to),
    };
    let whole = |date: &Date| Date {
        part: None,
        ..date.clone()
    };
    let mut clock = None;
    let mut day = false;
    if let (Some(from), Some(to)) = (from, to)
        && whole(from) == whole(to)
        && from.day.is_some()
    {
        day = !from.leap;
        if from.part.or(to.part).is_some() {
            clock = Some(Clock::new(from.part, to.part));
        }
    }
    if span.from > span.to || clock.is_some_and(|clock| clock.from >= clock.to) {
        return Err(Reason::Backwards);
    }
    Ok(Reading::At { span, clock, day })
}

/// 一个日子是哪天到哪天。没有这一天、这个闰月，年号不认得、分不清是哪一个的是 `None`。
pub(super) fn span(date: &Date) -> Option<Span> {
    let year = i64::from(date.year);
    if year.abs() > FURTHEST_YEAR {
        return None;
    }
    let Some(era) = &date.era else {
        // 没有公元零年：公元前一年的后一年就是公元一年。
        let year = year + i64::from(year < 0);
        return if date.lunar {
            lunar(year, date, true)
        } else {
            solar(year, date)
        };
    };
    let (used, minguo) = calendar::era(era);
    if calendar::ambiguous(era) {
        return None;
    }
    let mut years = used
        .iter()
        .filter(|one| (1..=one.1).contains(&year))
        .map(|one| one.0 + year - 1);
    let (year, other) = (years.next()?, years.next());
    if other.is_some() {
        return None;
    }
    // 民国以前没有用公历的，年号后面的月和日都是农历。
    if minguo && !date.lunar {
        solar(year, date)
    } else {
        lunar(year, date, minguo)
    }
}

fn solar(year: i64, date: &Date) -> Option<Span> {
    let (first, last) = date
        .month
        .map_or((1, 12), |month| (i64::from(month), i64::from(month)));
    let length = calendar::days_in_month(year, last);
    let (from, to) = date
        .day
        .map_or((1, length), |day| (i64::from(day), i64::from(day)));
    let slack = if year <= 1582 { OLD_CALENDAR_DAYS } else { 0 };
    (to <= length).then(|| Span {
        from: calendar::day(year, first, from) - slack,
        to: calendar::day(year, last, to) + slack,
    })
}

/// `western` 说明年份是照公历写的：“1937年腊月”可能是那年年头还没过年的时候，也可能是年尾。
fn lunar(year: i64, date: &Date, western: bool) -> Option<Span> {
    let Some(month) = date.month.map(i64::from) else {
        return Some(Span {
            from: calendar::new_year(year).0,
            to: calendar::new_year(year + 1).1 - 1,
        });
    };
    let of = |year| {
        let found = match date.day {
            Some(day) => calendar::lunar_day(year, month, date.leap, i64::from(day)),
            None => calendar::lunar_month(year, month, date.leap),
        };
        found.map(|(from, to)| Span { from, to })
    };
    let whole = Span {
        from: calendar::day(year, 1, 1),
        to: calendar::day(year, 12, 31),
    };
    let before = (western && month >= 11).then(|| of(year - 1)).flatten();
    match (of(year), before.filter(|span| span.touches(whole))) {
        (Some(own), Some(before)) => Some(own.joined(before)),
        (own, before) => own.or(before),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn time(from: &str, to: &str) -> Result<Reading, Reason> {
        let end = |text: &str| (!text.is_empty()).then(|| text.to_owned());
        read(&BookTime {
            text: Some("原话".into()),
            from: end(from),
            to: end(to),
        })
    }

    fn at(text: &str) -> (i64, i64) {
        let span = time(text, text).unwrap().at().unwrap();
        (span.from, span.to)
    }

    fn one(year: i64, month: i64, date: i64) -> i64 {
        calendar::day(year, month, date)
    }

    #[test]
    fn dates_in_every_calendar() {
        for (text, from, to) in [
            ("1937", one(1937, 1, 1), one(1937, 12, 31)),
            ("1936-02", one(1936, 2, 1), one(1936, 2, 29)),
            ("1937-07-07", one(1937, 7, 7), one(1937, 7, 7)),
            ("民国26-07-07", one(1937, 7, 7), one(1937, 7, 7)),
            ("农历1937-08-15", one(1937, 9, 19), one(1937, 9, 19)),
            ("农历1938-闰07-01", one(1938, 8, 25), one(1938, 8, 25)),
            // 照公历写的年份，腊月可能在年头，也可能在年尾。
            ("农历1937-12-08", one(1937, 1, 20), one(1938, 1, 9)),
            ("农历民国26-12-08", one(1937, 1, 20), one(1938, 1, 9)),
            // 早年的公历按十天放宽；公元前一年是历法上的零年。
            ("1500-03-01", one(1500, 2, 19), one(1500, 3, 11)),
            ("-1", one(0, 1, 1) - 10, one(0, 12, 31) + 10),
        ] {
            assert_eq!(at(text), (from, to), "{text}");
        }
        // 光绪年间没有公历：不写“农历”也照农历。
        assert_eq!(at("光绪20-08-15"), at("农历光绪20-08-15"));
        assert_eq!(at("至元10").0, calendar::new_year(1273).0);
        for text in [
            "1937-02-30",
            "农历1937-闰03-01",
            "农历1937-06-30",
            "昭和12",
            "至元3",
            "元和5",
            "民国60",
            "99999",
        ] {
            assert_eq!(time(text, text), Err(Reason::Uncertain), "{text}");
        }
    }

    #[test]
    fn both_ends_and_one_end() {
        let span = |from, to| time(from, to).unwrap().at().unwrap();
        assert_eq!(span("1937", "1938-03").to, one(1938, 3, 31));
        assert_eq!(span("1937", "").to, OPEN);
        assert_eq!(span("", "1937").from, -OPEN);
        let clock = |from, to| match time(from, to) {
            Ok(Reading::At { clock, .. }) => clock.map(|clock| (clock.from, clock.to)),
            _ => None,
        };
        assert_eq!(clock("1937-07-07 上午", "1937-07-07 上午"), Some((8, 11)));
        assert_eq!(clock("1937-07-07 上午", "1937-07-07 傍晚"), Some((8, 19)));
        assert_eq!(clock("1937-07-07 傍晚", "1937-07-07"), Some((17, 24)));
        assert_eq!(clock("1937-07-07 傍晚", "1937-07-08 凌晨"), None);
        for (from, to, reason) in [
            ("1938", "1937", Reason::Backwards),
            ("1937-07-07 晚上", "1937-07-07 上午", Reason::Backwards),
            ("+5天", "+3天", Reason::Backwards),
            ("+1年", "+3天", Reason::Backwards),
            ("1937", "+3天", Reason::Unread),
            ("三天后", "三天后", Reason::Unread),
            (" ", " ", Reason::Unread),
            ("+2000000000年", "+2000000000年", Reason::Uncertain),
        ] {
            assert_eq!(time(from, to), Err(reason), "{from} {to}");
        }
        assert_eq!(read(&BookTime::default()), Err(Reason::NoTime));
    }

    #[test]
    fn gaps_are_as_wide_as_what_they_may_mean() {
        let days = |from: &str, to: &str| {
            let shift = time(from, to).unwrap().shift().unwrap();
            (shift.days.from, shift.days.to)
        };
        for (from, to, least, most) in [
            ("+0天", "+0天", 0, 0),
            ("+1天", "+1天", 1, 1),
            ("-1天", "-1天", -1, -1),
            ("+3天", "+3天", 2, 4),
            ("+30天", "+30天", 27, 33),
            ("+2天", "+9天", 2, 9),
            ("+1个月", "+1个月", 1, 62),
            ("+0个月", "+0个月", -31, 31),
            ("-1个月", "-1个月", -62, -1),
            ("+1年", "+1年", 1, 768),
            ("+2小时", "+2小时", 0, 1),
            ("+48小时", "+48小时", 2, 2),
            ("-2小时", "-2小时", -1, 0),
            ("+3天", "+1个月", 3, 62),
            ("+0天", "", 0, OPEN),
            ("", "-1天", -OPEN, -1),
        ] {
            assert_eq!(days(from, to), (least, most), "{from} {to}");
        }
    }

    /// “次年”“一年后”写法一样：第二个年头里都算，一年半以内也算；同一年里的不算。
    #[test]
    fn years_go_by_the_calendar() {
        let after = |date: &str, gap: &str| {
            let span = span(&Date::parse(date).unwrap()).unwrap();
            time(gap, gap).unwrap().shift().unwrap().after(span)
        };
        for (from, gap, to, fits) in [
            ("1937-12-28", "+1年", "1938-01-03", true),
            ("1938-01-24", "+1年", "1938-02-03", true),
            ("1937-07-07", "+1年", "1938-12-30", true),
            ("1937-07-07", "+3年", "1940-12-30", true),
            ("1937-12-07", "+3年", "1941-05-30", true),
            ("1937-07-07", "+20年", "1955-03-01", true),
            ("1937-03-07", "-1年", "1936-02-01", true),
            ("1937-03-07", "+1年", "1937-10-01", false),
            ("1937-07-07", "+1年", "1940-03-01", false),
            ("1937-07-07", "-1年", "1937-03-01", false),
            ("1937-07-07", "+3年", "1943-01-01", false),
        ] {
            let to = span(&Date::parse(to).unwrap()).unwrap();
            assert_eq!(after(from, gap).touches(to), fits, "{from} {gap}");
        }
    }
}
