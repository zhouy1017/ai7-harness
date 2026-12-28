//! 学习里只算的那一半：从处置事件数出哪一类够格提规则建议、哪一条够格算习惯、哪条该停用。
//!
//! 只收普通值，不碰库、网络、模型和时钟。结果只看交进来的事件是哪些，和它们的先后、分几次来、
//! 重放几遍都没有关系，所以调用方每次交全量。给出的都只是建议，升不升、记不记由调用方和编辑定。

pub mod limits;
mod threshold;

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::{BookId, ChapterId, EventId, IntentId, MarkId, RuleId, SeriesId},
    ops::{findings::FindingCategory, marks::MarkState},
};

pub use threshold::{habit_needs, rule_needs};

/// 一件处置。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Disposal {
    pub event: EventId,
    /// 来源书。
    pub book: BookId,
    /// 空的是第一章以前的内容。
    pub chapter: Option<ChapterId>,
    /// 哪一处。同一处的几件只认最后一件。
    pub mark: MarkId,
    /// 写法：短片段，不是正文。
    pub wording: Option<String>,
    pub category: Option<FindingCategory>,
    pub rule: Option<RuleId>,
    /// 处置以后的状态。`Open` 是重新打开，和撤销一样；`Resolved` 不算赞成也不算反对。
    pub state: MarkState,
    /// 改过再接受。
    pub amended: bool,
    /// 拒绝时编辑点的是“AI 说错了”。没点的都算“说得对，但不改”。
    pub ai_wrong: bool,
    pub reason: Option<String>,
    /// 一起处置的同一个号。
    pub batch: Option<IntentId>,
    /// 这条建议受哪条习惯影响。
    pub habit: Option<String>,
    /// 这一处的处置撤销了。
    pub withdrawn: bool,
    /// 只用来排先后和对时段。
    pub at: i64,
}

/// 一段时间，含开头不含结尾。没有结尾的是到现在还这样。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Period {
    pub from: i64,
    pub until: Option<i64>,
}

impl Period {
    fn holds(self, at: i64) -> bool {
        at >= self.from && self.until.is_none_or(|until| at < until)
    }
}

/// 一条建议说的是什么。认“是不是同一条”只看它和依据，不看措辞。
/// 先后就是从窄到宽。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Subject {
    Wording(String),
    Rule(RuleId),
    Category(FindingCategory),
}

/// 编辑排除过的一条建议。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dismissed {
    pub subject: Subject,
    /// 当时凭的那几件。
    pub evidence: Vec<EventId>,
}

/// 正在生效的一条习惯。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveHabit {
    pub id: String,
    pub category: FindingCategory,
}

/// 停用了的习惯。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoppedHabit {
    pub category: FindingCategory,
}

#[derive(Debug, Clone, Default)]
pub struct Input {
    pub events: Vec<Disposal>,
    /// 哪本书在哪个书系。不在书系里的不列。
    pub series: BTreeMap<BookId, SeriesId>,
    /// 学习关着的几段时间。
    pub off: Vec<Period>,
    /// 书排除在外的时段。现在还排除着的书整本不数；放回来的，排除期间的不补数。
    pub excluded: Vec<(BookId, Period)>,
    pub dismissed: Vec<Dismissed>,
    pub habits: Vec<LiveHabit>,
    pub stopped: Vec<StoppedHabit>,
}

/// 建议放在哪一层。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Scope {
    Book(BookId),
    Series(SeriesId),
    House,
}

/// 建议能提什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Offer {
    /// 保留这种写法。
    KeepWording,
    /// 这一类、这一条以后别查。
    StopChecking,
}

/// 够格的一条规则建议。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suggestion {
    pub subject: Subject,
    pub scope: Scope,
    pub offer: Offer,
    /// 窗里不采纳几次、接受几次。
    pub rejected: u32,
    pub accepted: u32,
    /// 凭的是哪几件，按事件号排。
    pub evidence: Vec<EventId>,
}

/// 够格的一条习惯：这位编辑通常不接受这一类。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Habit {
    pub category: FindingCategory,
    pub rejected: u32,
    pub accepted: u32,
    pub evidence: Vec<EventId>,
}

/// 该自动停用的一条习惯。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Retired {
    pub id: String,
    pub overturned: u32,
    pub total: u32,
}

impl Retired {
    /// 规则页上写给编辑看的理由。
    pub fn reason(&self) -> String {
        format!(
            "受这条习惯影响的 {} 条建议里，有 {} 条又被改掉了，已经自动停用。",
            self.total, self.overturned
        )
    }
}

/// 全部书合起来，一件事数出来多少。“AI 说错了”单独数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tally {
    pub subject: Subject,
    pub rejected: u32,
    pub accepted: u32,
    pub ai_wrong: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Output {
    pub suggestions: Vec<Suggestion>,
    pub habits: Vec<Habit>,
    pub retired: Vec<Retired>,
    pub tallies: Vec<Tally>,
}

/// 交进来的文字太长，整批退回，一件不算。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TooLong {
    /// 哪一件。习惯清单、排除清单里的超长没有。
    pub event: Option<EventId>,
    pub field: &'static str,
    pub chars: usize,
}

impl TooLong {
    pub fn code(&self) -> &'static str {
        "learning.text_too_long"
    }
}

impl std::fmt::Display for TooLong {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "交给学习的一段文字有 {} 个字，超过了 {} 个字的上限。只交短片段，不要交正文。",
            self.chars,
            limits::MAX_TEXT_CHARS
        )
    }
}

impl std::error::Error for TooLong {}

/// 从全部处置里算一遍。
pub fn calculate(input: &Input) -> Result<Output, TooLong> {
    check_lengths(input)?;
    if input.off.iter().any(|period| period.until.is_none()) {
        return Ok(Output::default());
    }
    let counted = counted(input);
    let retired = retired(input, &counted);
    let (suggestions, tallies) = suggestions(input, &counted);
    let habits = habits(input, &counted);
    Ok(Output {
        suggestions,
        habits,
        retired,
        tallies,
    })
}

fn check_lengths(input: &Input) -> Result<(), TooLong> {
    let too_long = |event, field, text: Option<&str>| {
        let chars = text.map_or(0, |text| text.chars().count());
        (chars > limits::MAX_TEXT_CHARS).then_some(TooLong {
            event,
            field,
            chars,
        })
    };
    let events = input.events.iter().flat_map(|one| {
        let event = Some(one.event);
        [
            too_long(event, "wording", one.wording.as_deref()),
            too_long(event, "reason", one.reason.as_deref()),
            too_long(event, "habit", one.habit.as_deref()),
        ]
    });
    let habits = input
        .habits
        .iter()
        .map(|habit| too_long(None, "habit", Some(&habit.id)));
    let dismissed = input.dismissed.iter().map(|old| match &old.subject {
        Subject::Wording(text) => too_long(None, "dismissed", Some(text)),
        Subject::Rule(_) | Subject::Category(_) => None,
    });
    // 有几处超长时回哪一处也不随先后变。
    let worst = events
        .chain(habits)
        .chain(dismissed)
        .flatten()
        .min_by_key(|one| (one.event, one.field, one.chars));
    worst.map_or(Ok(()), Err)
}

/// 排先后的键。时间一样时撤销算在后面，其次按少提建议的那一边。后面几项只为重放对不上时结果仍然固定。
fn order(one: &Disposal) -> impl Ord + '_ {
    let rank = match one.state {
        _ if one.withdrawn => 4,
        MarkState::Open => 3,
        MarkState::Resolved => 2,
        MarkState::Accepted => 1,
        MarkState::Rejected => 0,
    };
    (
        (one.at, rank, one.event, one.mark),
        (one.chapter, &one.wording, one.category, one.rule),
        (
            one.amended,
            one.ai_wrong,
            &one.reason,
            one.batch,
            &one.habit,
        ),
    )
}

fn latest<'a, K: Ord>(
    events: impl IntoIterator<Item = &'a Disposal>,
    key: impl Fn(&Disposal) -> K,
) -> Vec<&'a Disposal> {
    let mut kept = BTreeMap::<K, &Disposal>::new();
    for one in events {
        let slot = kept.entry(key(one)).or_insert(one);
        if order(one) > order(slot) {
            *slot = one;
        }
    }
    kept.into_values().collect()
}

/// 数得上的处置：每一处只剩最后一件，它是接受或拒绝，书没有排除，时间不在关着的时段里。
/// 先挑最后一件再看时段：关着的时候撤掉的，也不能让撤掉以前那件还算着。
fn counted(input: &Input) -> Vec<&Disposal> {
    let places = latest(&input.events, |one| (one.book, one.mark));
    let shut = |one: &Disposal| {
        input.off.iter().any(|period| period.holds(one.at))
            || input.excluded.iter().any(|&(book, period)| {
                book == one.book && (period.until.is_none() || period.holds(one.at))
            })
    };
    places
        .into_iter()
        .filter(|one| !one.withdrawn && !shut(one))
        .filter(|one| matches!(one.state, MarkState::Accepted | MarkState::Rejected))
        .collect()
}

/// 一次机会：一件，或者一起处置的同一批里同是接受、同是拒绝的几件。
/// 这一批里有一件改过，整批这一次就算又改掉了。
struct Chance<'a> {
    rejected: bool,
    overturned: bool,
    events: Vec<&'a Disposal>,
}

impl Chance<'_> {
    fn when(&self) -> (i64, EventId) {
        let each = self.events.iter().map(|one| (one.at, one.event));
        each.max().expect("一次机会至少有一件")
    }
}

/// 归成一次次机会，只留最近的 [`limits::WINDOW`] 次。“AI 说错了”不是偏好，不算机会。
fn chances<'a>(events: &[&'a Disposal]) -> Vec<Chance<'a>> {
    let mut grouped = BTreeMap::new();
    for &one in events {
        let rejected = one.state == MarkState::Rejected;
        if rejected && one.ai_wrong {
            continue;
        }
        let key = match one.batch {
            Some(batch) => (one.book, Some(batch), None, rejected),
            None => (one.book, None, Some(one.event), rejected),
        };
        let chance = grouped.entry(key).or_insert_with(|| Chance {
            rejected,
            overturned: rejected,
            events: Vec::new(),
        });
        chance.overturned |= one.amended;
        chance.events.push(one);
    }
    let mut all: Vec<_> = grouped.into_values().collect();
    all.sort_by_key(|chance| std::cmp::Reverse(chance.when()));
    all.truncate(limits::WINDOW);
    all
}

/// 窗里的数目和依据。
struct Weighed<'a> {
    rejected: u32,
    accepted: u32,
    against: Vec<&'a Disposal>,
}

impl<'a> Weighed<'a> {
    fn new(events: &[&'a Disposal]) -> Self {
        let mut weighed = Self {
            rejected: 0,
            accepted: 0,
            against: Vec::new(),
        };
        for chance in chances(events) {
            if chance.rejected {
                weighed.rejected += 1;
                weighed.against.extend(chance.events);
            } else {
                weighed.accepted += 1;
            }
        }
        weighed
    }

    fn enough(&self, needs: fn(u32) -> Option<u32>) -> bool {
        let chapters: BTreeSet<_> = self
            .against
            .iter()
            .map(|one| (one.book, one.chapter))
            .collect();
        chapters.len() >= limits::MIN_CHAPTERS
            && needs(self.accepted).is_some_and(|needed| self.rejected >= needed)
    }

    fn evidence(&self) -> Vec<EventId> {
        let mut evidence: Vec<_> = self.against.iter().map(|one| one.event).collect();
        evidence.sort_unstable();
        evidence
    }

    /// 依据里每本书各有几次不采纳。一批算一次。
    fn books(&self) -> BTreeMap<BookId, u32> {
        let mut seen = BTreeSet::new();
        let mut books = BTreeMap::new();
        for one in &self.against {
            if seen.insert((
                one.book,
                one.batch,
                one.batch.is_none().then_some(one.event),
            )) {
                *books.entry(one.book).or_insert(0) += 1;
            }
        }
        books
    }
}

fn subjects(one: &Disposal) -> impl Iterator<Item = Subject> {
    let wording = one.wording.as_deref().map(str::trim);
    [
        wording
            .filter(|text| !text.is_empty())
            .map(|text| Subject::Wording(text.to_owned())),
        one.rule.map(Subject::Rule),
        one.category.map(Subject::Category),
    ]
    .into_iter()
    .flatten()
}

fn soft(category: Option<FindingCategory>) -> bool {
    category.is_some_and(|category| limits::SOFT.contains(&category))
}

/// 编辑排除过的那些建议。
struct Rejections<'a> {
    input: &'a Input,
    /// 当时依据的那几处。按处认：同一处再处置一遍，事件号是新的。
    places: BTreeSet<(BookId, MarkId)>,
}

impl<'a> Rejections<'a> {
    fn new(input: &'a Input) -> Self {
        let cited: BTreeSet<_> = input
            .dismissed
            .iter()
            .flat_map(|old| &old.evidence)
            .collect();
        let places = input
            .events
            .iter()
            .filter(|one| cited.contains(&one.event))
            .map(|one| (one.book, one.mark))
            .collect();
        Self { input, places }
    }

    /// 排除过的：说的是同一件事，或者换了个说法，但依据过半还是旧的。旧的是指当时那几处，
    /// 和归在某条排除过的、更窄的说法名下的。只对更宽的说法这样认：排除了一类，不挡以后某个写法。
    fn cover(&self, subject: &Subject, against: &[&Disposal]) -> bool {
        let said: Vec<_> = self
            .input
            .dismissed
            .iter()
            .map(|old| match &old.subject {
                Subject::Wording(text) => Subject::Wording(text.trim().to_owned()),
                other => other.clone(),
            })
            .collect();
        let old = against.iter().filter(|one| {
            self.places.contains(&(one.book, one.mark))
                || subjects(one).any(|own| own < *subject && said.contains(&own))
        });
        said.contains(subject) || old.count() * 2 > against.len()
    }
}

fn suggestions(input: &Input, counted: &[&Disposal]) -> (Vec<Suggestion>, Vec<Tally>) {
    let mut about = BTreeMap::<Subject, Vec<&Disposal>>::new();
    for &one in counted {
        for subject in subjects(one) {
            about.entry(subject).or_default().push(one);
        }
    }
    let rejections = Rejections::new(input);
    let mut found = Vec::new();
    let mut said: Vec<BTreeSet<EventId>> = Vec::new();
    let mut tallies = Vec::new();
    for (subject, events) in about {
        let whole = Weighed::new(&events);
        // 一批还是算一次；它不参与门槛，所以不设窗。
        let ai_wrong: BTreeSet<_> = events
            .iter()
            .filter(|one| one.state == MarkState::Rejected && one.ai_wrong)
            .map(|one| {
                (
                    one.book,
                    one.batch,
                    one.batch.is_none().then_some(one.event),
                )
            })
            .collect();
        tallies.push(Tally {
            subject: subject.clone(),
            rejected: whole.rejected,
            accepted: whole.accepted,
            ai_wrong: u32::try_from(ai_wrong.len()).unwrap_or(u32::MAX),
        });
        // 这一条名下只要处置过硬伤或事实类的，停查就会连它一起不查。看全部数得上的处置，
        // 不只是依据：接受了的、AI 说错了的、窗外的、别的书的都算。
        let only_soft = events.iter().all(|one| soft(one.category));
        for (scope, weighed) in placed(input, &events, whole) {
            let offer = match subject {
                Subject::Wording(_) => Offer::KeepWording,
                _ if only_soft => Offer::StopChecking,
                _ => continue,
            };
            let evidence = weighed.evidence();
            // 窄的说法已经把这些依据都说了（提出了也好、被排除过也好），不换个说法再提一遍。
            let covered = said
                .iter()
                .any(|old| evidence.iter().all(|event| old.contains(event)));
            if covered {
                continue;
            }
            said.push(evidence.iter().copied().collect());
            if rejections.cover(&subject, &weighed.against) {
                continue;
            }
            found.push(Suggestion {
                subject: subject.clone(),
                scope,
                offer,
                rejected: weighed.rejected,
                accepted: weighed.accepted,
                evidence,
            });
        }
    }
    (found, tallies)
}

/// 放在哪一层。够升本社的只提本社；否则够升书系的书系提书系，其余的书各提各的。
fn placed<'a>(
    input: &Input,
    events: &[&'a Disposal],
    whole: Weighed<'a>,
) -> Vec<(Scope, Weighed<'a>)> {
    let kin = |book: &BookId| match input.series.get(book) {
        Some(series) => Scope::Series(*series),
        None => Scope::Book(*book),
    };
    if whole.enough(rule_needs) {
        let unrelated: BTreeSet<_> = whole.books().keys().map(kin).collect();
        if unrelated.len() >= limits::HOUSE_BOOKS {
            return vec![(Scope::House, whole)];
        }
    }
    let mut families = BTreeMap::<Scope, Vec<&Disposal>>::new();
    for &one in events {
        families.entry(kin(&one.book)).or_default().push(one);
    }
    let mut placed = Vec::new();
    for (family, events) in families {
        if let Scope::Series(_) = family {
            let weighed = Weighed::new(&events);
            let books = weighed.books();
            let strong = books.values().filter(|&&n| n >= limits::SERIES_EVIDENCE);
            if strong.count() >= limits::SERIES_BOOKS && weighed.enough(rule_needs) {
                placed.push((family, weighed));
                continue;
            }
        }
        let mut books = BTreeMap::<BookId, Vec<&Disposal>>::new();
        for one in events {
            books.entry(one.book).or_default().push(one);
        }
        for (book, events) in books {
            let weighed = Weighed::new(&events);
            if weighed.enough(rule_needs) {
                placed.push((Scope::Book(book), weighed));
            }
        }
    }
    placed
}

fn habits(input: &Input, counted: &[&Disposal]) -> Vec<Habit> {
    let taken = |category| {
        input.habits.iter().any(|one| one.category == category)
            || input.stopped.iter().any(|one| one.category == category)
    };
    let mut about = BTreeMap::<FindingCategory, Vec<&Disposal>>::new();
    for &one in counted {
        if let Some(category) = one.category.filter(|&c| soft(Some(c)) && !taken(c)) {
            about.entry(category).or_default().push(one);
        }
    }
    about
        .into_iter()
        .filter_map(|(category, events)| {
            let weighed = Weighed::new(&events);
            weighed.enough(habit_needs).then(|| Habit {
                category,
                rejected: weighed.rejected,
                accepted: weighed.accepted,
                evidence: weighed.evidence(),
            })
        })
        .collect()
}

fn retired(input: &Input, counted: &[&Disposal]) -> Vec<Retired> {
    let ids: BTreeSet<&str> = input.habits.iter().map(|one| one.id.as_str()).collect();
    ids.into_iter()
        .filter_map(|id| {
            let events: Vec<_> = counted
                .iter()
                .copied()
                .filter(|one| one.habit.as_deref() == Some(id))
                .collect();
            let chances = chances(&events);
            let total = u32::try_from(chances.len()).unwrap_or(u32::MAX);
            let overturned = chances.iter().filter(|one| one.overturned).count();
            let overturned = u32::try_from(overturned).unwrap_or(u32::MAX);
            (overturned >= limits::RETIRE_FLOOR && overturned * 2 > total).then(|| Retired {
                id: id.to_owned(),
                overturned,
                total,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{limits::WINDOW, *};

    #[test]
    fn every_count_inside_the_window_can_be_weighed() {
        for accepted in 0..=u32::try_from(WINDOW).unwrap() {
            assert!(rule_needs(accepted).is_some() && habit_needs(accepted).is_some());
        }
        // 大到算不了的不提，不出错。
        assert_eq!(rule_needs(u32::MAX), None);
    }
}
