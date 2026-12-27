//! 一处待配的新旧两边，列出所有够像的配法：一对一、一拆多、多并一。
//!
//! 平常全都列。大片段落都长得差不多时，配法多得比不完也放不下：先估出每一段照先后大约该在对面的哪里
//! （[`Course`]），每段只和离那里最近的几段比。封顶按次数算，不按时间，结果和机器快慢无关。

use std::ops::Range;

use crate::{
    align::Link,
    course::{Course, Home},
    diff::matching,
    like::{Counter, Item, count_work, least_similar, mostly_from, same_in_order, similar_enough},
    nearby::{Common, Letters, Nearby, Numbers, Seen},
    quick::QuickMap,
    tuning::{
        EXACT_COUNT_WORK, EXACT_DIFF_WORK, MAX_PIECES, MAX_REPEATS, MAX_WORK_PER_CHAR,
        OPTIONS_PER_CHAR, SIMILAR_PERCENT, SWAP_REACH,
    },
};

/// 各种活抵得上几次比较，一个机器字比一次算一：查一处表、筛一眼一段、记下一种配法。
const LOOKUP: usize = 4;
const GLANCE: usize = 16;
const RECORD: usize = 250;

/// 一处待配的新旧两边，和找配法要用的表。
pub(crate) struct Gap<'a> {
    old: &'a [&'a Item<'a>],
    new: &'a [&'a Item<'a>],
    /// 接起来的两截之间的分界，拆段并段不跨过它。
    old_break: Option<usize>,
    new_break: Option<usize>,
    /// 两边一共多少个字。
    chars: usize,
    letters: Letters,
    /// 两边每一段的字的编号。
    old_letters: Numbers,
    new_letters: Numbers,
    nearby: Nearby,
}

impl<'a> Gap<'a> {
    pub(crate) fn new(
        old: &'a [&'a Item<'a>],
        new: &'a [&'a Item<'a>],
        old_break: Option<usize>,
        new_break: Option<usize>,
    ) -> Self {
        let mut letters = Letters::default();
        Self {
            chars: old.iter().chain(new).map(|item| item.key().len()).sum(),
            old_letters: letters.number(old),
            new_letters: letters.number(new),
            nearby: Nearby::new(new),
            letters,
            old,
            new,
            old_break,
            new_break,
        }
    }

    /// `spare` 是整次配对共用的余量，段少的地方全都比，超出按字数给的那一份时从里面扣。
    pub(crate) fn options(&self, spare: &mut usize) -> Options {
        let lookups: usize = self.old.iter().map(|item| self.nearby.lookups(item)).sum();
        let mut effort = Effort {
            left: self.chars * MAX_WORK_PER_CHAR + *spare,
            each: false,
        };
        effort.spend(lookups * LOOKUP);
        let all = self.list(None, &mut effort);
        *spare = effort.left.min(*spare);
        all.unwrap_or_else(|| {
            let course = Course::new(self.old, &self.nearby);
            effort.each = true;
            self.list(Some(&course), &mut effort).unwrap_or_default()
        })
    }

    /// 不给 `course` 时全都比，太多了就停下来返回 `None`。
    fn list(&self, course: Option<&Course>, effort: &mut Effort) -> Option<Options> {
        let (old, new) = (self.old, self.new);
        let too_many = |effort: &Effort| course.is_none() && effort.left == 0;
        if too_many(effort) {
            return None;
        }
        let mut options = Options::default();
        self.twins(course, &mut options, effort);

        let mut common = Common::new(&self.letters);
        let mut seen = Seen::default();
        // 每个新段里可能装着哪些旧段。
        let mut inside = vec![Vec::new(); new.len()];
        for (at, item) in old.iter().enumerate() {
            if too_many(effort) {
                return None;
            }
            common.set(self.old_letters.of(at));
            let own = item.key().len();
            let home = course.map(|course| course.old[at]);
            let (near, cut) = self.nearby.near(item, home, &mut seen);
            effort.spend(near.len() * GLANCE);
            let (mut likely, mut pieces) = (Vec::new(), Vec::new());
            for other in near {
                let other = other as usize;
                // 一对一、拆段、并段都至少要短的那段有这么多字出自长的那段。
                let their = self.nearby.length(other);
                if !mostly_from(self.nearby.most_shared(item, other), own.min(their)) {
                    continue;
                }
                let same = common.with(self.new_letters.of(other));
                if mostly_from(same, their) {
                    pieces.push(other);
                }
                if mostly_from(same, own) {
                    inside[other].push(at);
                }
                if similar_enough(same, own + their) && item.key() != new[other].key() {
                    likely.push(other);
                }
            }

            let mut left_out = LeftOut(cut);
            left_out.keep_closest(&mut likely, home, own);
            let first = options.links.len();
            effort.begin(item, home);
            let mut counter = None;
            for (done, &other) in likely.iter().enumerate() {
                if !effort.allows(done) {
                    left_out.add(other, home);
                    break;
                }
                let their = new[other].key().len();
                effort.spend(own.div_ceil(64) * their);
                let least = least_similar(own + their);
                if let Some(same) = same_in_order(&mut counter, item, new[other], least) {
                    let link = Link::new(at..at + 1, other..other + 1, same);
                    options.links.push(link);
                }
            }

            left_out.keep_closest(&mut pieces, home, own);
            effort.begin(item, home);
            let shared = |piece: usize| common.with(self.new_letters.of(piece));
            for (many, same) in divided(item, new, self.new_break, &pieces, shared, effort) {
                options.links.push(Link::new(at..at + 1, many, same));
            }
            if left_out.0.is_some() {
                options.skipped.push(at);
            }
            options.doubt(first, home, &left_out);
            effort.spend((options.links.len() - first) * RECORD);
        }
        for (at, item) in new.iter().enumerate() {
            if too_many(effort) {
                return None;
            }
            common.set(self.new_letters.of(at));
            let home = course.map(|course| course.new[at]);
            let mut left_out = LeftOut(None);
            left_out.keep_closest(&mut inside[at], home, item.key().len());
            let first = options.links.len();
            effort.begin(item, home);
            let shared = |piece: usize| common.with(self.old_letters.of(piece));
            let pieces = &inside[at];
            for (many, same) in divided(item, old, self.old_break, pieces, shared, effort) {
                options.links.push(Link::new(many, at..at + 1, same));
            }
            options.doubt(first, home, &left_out);
            effort.spend((options.links.len() - first) * RECORD);
        }
        (!too_many(effort)).then_some(options)
    }

    /// 只看文字和数字一字不差的，一对一。
    fn twins(&self, course: Option<&Course>, options: &mut Options, effort: &mut Effort) {
        let mut same_key: QuickMap<&[char], (usize, Vec<usize>)> = QuickMap::default();
        for (number, item) in self.new.iter().enumerate() {
            same_key.entry(item.key()).or_default().1.push(number);
        }
        for item in self.old {
            if let Some((count, _)) = same_key.get_mut(item.key()) {
                *count += 1;
            }
        }
        for (at, item) in self.old.iter().enumerate() {
            let Some((count, found)) = same_key.get(item.key()) else {
                continue;
            };
            if count * found.len() > MAX_REPEATS {
                continue;
            }
            effort.spend(found.len() * RECORD);
            if course.is_none() && effort.left == 0 {
                return;
            }
            let mut found = found.clone();
            let home = course.map(|course| course.old[at]);
            let mut left_out = LeftOut(None);
            left_out.keep_closest(&mut found, home, item.key().len());
            let first = options.links.len();
            for other in found {
                let exact = item.text == self.new[other].text;
                if exact || !item.wordless {
                    let mut link = Link::new(at..at + 1, other..other + 1, item.key().len());
                    link.weight += u32::from(exact);
                    link.exact = exact;
                    options.links.push(link);
                }
            }
            options.doubt(first, home, &left_out);
        }
    }
}

/// 列出来的配法，不排次序。
#[derive(Default)]
pub(crate) struct Options {
    pub(crate) links: Vec<Link>,
    /// `links` 里靠不住的：收窄以后，真正的去处可能不在比过的里面。
    pub(crate) doubtful: Vec<usize>,
    /// 哪些旧段还有像的没有比。
    pub(crate) skipped: Vec<usize>,
}

impl Options {
    /// 从第 `first` 种起都是给同一段列的。没比的里面有可能是真正的去处时，它们都靠不住。
    fn doubt(&mut self, first: usize, home: Option<Home>, left_out: &LeftOut) {
        if let (Some(home), LeftOut(Some(away))) = (home, left_out)
            && *away <= home.doubt
        {
            self.doubtful.extend(first..self.links.len());
        }
    }
}

/// 收窄时没有比的里面，最近的一段离该在的地方有几段远。
struct LeftOut(Option<usize>);

impl LeftOut {
    fn add(&mut self, other: usize, home: Option<Home>) {
        let away = home.map(|home| other.abs_diff(home.at));
        self.0 = self.0.into_iter().chain(away).min();
    }

    /// 太多时只留离 `home` 最近的几段，近的在前。
    fn keep_closest(&mut self, list: &mut Vec<usize>, home: Option<Home>, length: usize) {
        let Some(Home {
            at: middle, scale, ..
        }) = home
        else {
            return;
        };
        list.sort_unstable_by_key(|&at| (at.abs_diff(middle), at));
        let most = (length * scale * OPTIONS_PER_CHAR).max(2 * SWAP_REACH);
        if let Some(&next) = list.get(most) {
            self.add(next, home);
            list.truncate(most);
        }
    }
}

/// 还能比多少，按一个机器字比一次算一。
struct Effort {
    left: usize,
    /// 每一段各算各的；不然是全部加在一起。
    each: bool,
}

impl Effort {
    fn begin(&mut self, item: &Item, home: Option<Home>) {
        if let Some(home) = home {
            self.left = item.key().len() * home.scale * MAX_WORK_PER_CHAR;
        }
    }

    fn spend(&mut self, work: usize) {
        let work = work.min(self.left);
        count_work(work);
        self.left -= work;
    }

    /// 已经比了 `done` 段，还能不能再比一段。各算各的时，附近的几段再长也要比。
    fn allows(&self, done: usize) -> bool {
        self.left > 0 || self.each && done < 2 * SWAP_REACH
    }
}

/// 一段对 `many` 里相连的几段。`near` 是可能出自这一段的，拆开的第一小段从里面找；
/// `shared` 数一小段有几个字也在这一段里，不看次序。
fn divided(
    one: &Item,
    many: &[&Item],
    wall: Option<usize>,
    near: &[usize],
    shared: impl Fn(usize) -> usize,
    effort: &mut Effort,
) -> Vec<(Range<usize>, usize)> {
    let mut found = Vec::new();
    let own = one.key().len();
    let length = |piece: usize| many[piece].key().len();
    // 只有一个字的段没有“连着的两个字”，由它后面那段带出来。
    let short = near.iter().filter_map(|start| start.checked_sub(1));
    let short = short.filter(|&start| length(start) == 1);
    let mut counter = None;
    for (done, start) in near.iter().copied().chain(short).enumerate() {
        if !effort.allows(done) {
            break;
        }
        // 已经按先后数过的有几小段、几个字。
        let (mut fed, mut fed_length) = (start, 0);
        let (mut total, mut most) = (own, 0);
        'pieces: for end in start + 1..=many.len().min(start + MAX_PIECES) {
            total += length(end - 1);
            // 每一小段都要有这么多字出自这一段，合起来太长就不可能了。先看两小段的长短，不够格的最多。
            let next = if end - start < 2 && end < many.len() {
                length(end)
            } else {
                0
            };
            if end - start > 1 && wall == Some(end - 1)
                || many[end - 1].wordless
                || !mostly_from(own, total + next - own)
            {
                break;
            }
            let same = shared(end - 1);
            if !mostly_from(same, length(end - 1)) {
                break;
            }
            most += same;
            if end - start < 2 || !similar_enough(most, total) {
                continue;
            }
            if own.saturating_mul(total - own) <= EXACT_COUNT_WORK {
                let counter = counter.get_or_insert_with(|| Counter::new(one.key()));
                if fed == start {
                    counter.restart();
                }
                while fed < end {
                    fed_length += length(fed);
                    effort.spend(own.div_ceil(64) * length(fed));
                    let least = (fed_length * SIMILAR_PERCENT).div_ceil(100);
                    if !counter.feed_for(many[fed].key(), least) {
                        break 'pieces;
                    }
                    fed += 1;
                }
                most = counter.same();
                if !similar_enough(most, total) {
                    continue;
                }
            }
            if let Some(same) =
                pieces_match(one.key(), &many[start..end], most, &mut counter, effort)
            {
                found.push((start..end, same));
            }
            // 上面另外数过，再接下一小段要从头数起。
            (fed, fed_length) = (start, 0);
        }
    }
    found
}

/// 合起来够像，而且每一小段都确实出自这一段，才算拆开的。返回相同的字数，最多是 `most`。
fn pieces_match(
    one: &[char],
    pieces: &[&Item],
    most: usize,
    counter: &mut Option<Counter>,
    effort: &mut Effort,
) -> Option<usize> {
    let length: usize = pieces.iter().map(|piece| piece.key().len()).sum();
    if one.len().saturating_mul(length) <= EXACT_DIFF_WORK
        && let Some(counter) = counter
    {
        // 逐字比对慢，先估每一小段至少有几个字对得上：别的小段最多各占去这么多，剩下的都是它的。
        effort.spend(one.len().div_ceil(64) * length);
        let own: Vec<_> = pieces
            .iter()
            .map(|piece| counter.count(piece.key()))
            .collect();
        let all: usize = own.iter().sum();
        let sure = |(piece, own): (&&Item, &usize)| {
            mostly_from((most + own).saturating_sub(all), piece.key().len())
        };
        if pieces.iter().zip(&own).all(sure) {
            return Some(most);
        }
    }
    let total = one.len() + length;
    effort.spend(total * (total - 2 * most) / 2);
    let joined: Vec<char> = pieces
        .iter()
        .flat_map(|piece| piece.key())
        .copied()
        .collect();
    let blocks = matching(one, &joined);
    let mut start = 0;
    for piece in pieces {
        let end = start + piece.key().len();
        let same = blocks
            .iter()
            .map(|&(_, at, len)| end.min(at + len).saturating_sub(start.max(at)))
            .sum();
        if !mostly_from(same, piece.key().len()) {
            return None;
        }
        start = end;
    }
    let same = blocks.iter().map(|block| block.2).sum();
    similar_enough(same, total).then_some(same)
}
