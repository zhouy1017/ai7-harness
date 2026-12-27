//! 一处待配的新旧两边，列出所有够像的配法：一对一、一拆多、多并一。
//!
//! 平常全都列。大片段落都长得差不多时，配法多得比不完也放不下：先估出每一段照先后大约该在对面的哪里
//! （[`Course`]），每段只和离那里最近的几段比。封顶按次数算，不按时间，结果和机器快慢无关。

use crate::{
    align::{Link, Unclear},
    course::{Course, Home},
    like::{Item, count_work, least_similar, mostly_from, same_in_order, similar_enough},
    nearby::{Common, Letters, Nearby, Numbers, Seen},
    pieces::Whole,
    quick::QuickMap,
    tuning::{MAX_REPEATS, MAX_WORK_PER_CHAR, NARROW_WORK_PER_CHAR, OPTIONS_PER_CHAR, SWAP_REACH},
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
        effort.charge(lookups * LOOKUP);
        let all = self.list(None, &mut effort);
        *spare = effort.left.min(*spare);
        all.unwrap_or_else(|| {
            let course = Course::new(self.old, self.new, &self.nearby);
            effort.each = true;
            self.list(Some(&course), &mut effort).unwrap_or_default()
        })
    }

    /// 不给 `course` 时全都比，太多了就停下来返回 `None`。
    fn list(&self, course: Option<&Course>, effort: &mut Effort) -> Option<Options> {
        let (old, new) = (self.old, self.new);
        let too_many = |effort: &Effort| course.is_none() && effort.left == 0;
        let mut options = Options::default();
        self.twins(course, &mut options, effort);

        let mut common = Common::new(&self.letters, &self.new_letters);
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
            let (mut near, cut) = self.nearby.near(item, home, &mut seen);
            effort.spend(near.len() * GLANCE);
            // 一对一、拆段、并段都至少要短的那段有这么多字出自长的那段。
            near.retain(|&other| {
                let least = own.min(self.nearby.length(other as usize));
                mostly_from(self.nearby.most_shared(item, other as usize), least)
            });
            effort.begin(item, home);
            let mut left_out = LeftOut(cut);
            left_out.keep_countable(&mut near, home, &mut common, effort);
            let (mut likely, mut pieces) = (Vec::new(), Vec::new());
            for other in near {
                let other = other as usize;
                let their = self.nearby.length(other);
                let same = common.with(other);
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

            left_out.keep_closest(&mut likely, home, own);
            let first = options.links.len();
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
            let mut whole = Whole::new(item, new, self.new_break, &mut common);
            whole.divided(&pieces, effort, |many, same| {
                options.links.push(Link::new(at..at + 1, many, same));
            });
            left_out.add_all(whole.unread, home);
            options.close(first, home, &left_out);
            if left_out.0.is_some() {
                options.skipped.0.push(at);
            }
            effort.spend((options.links.len() - first) * RECORD);
        }
        let mut common = Common::new(&self.letters, &self.old_letters);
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
            let mut whole = Whole::new(item, old, self.old_break, &mut common);
            whole.divided(&inside[at], effort, |many, same| {
                options.links.push(Link::new(many, at..at + 1, same));
            });
            left_out.add_all(whole.unread, home);
            options.close(first, home, &left_out);
            if left_out.0.is_some() {
                options.skipped.1.push(at);
            }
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
            options.close(first, home, &left_out);
        }
    }
}

/// 列出来的配法，不排次序。
#[derive(Default)]
pub(crate) struct Options {
    pub(crate) links: Vec<Link>,
    /// `links` 里靠不住的：收窄以后，真正的去处可能不在比过的里面。
    pub(crate) doubtful: Vec<usize>,
    /// 哪些旧段、哪些新段还有像的没有比。
    pub(crate) skipped: Unclear,
}

impl Options {
    /// 从第 `first` 种起都是给同一段列的。没比的里面有可能是真正的去处时，它们都靠不住。
    fn close(&mut self, first: usize, home: Option<Home>, left_out: &LeftOut) {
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

    fn add_all(&mut self, others: Option<usize>, home: Option<Home>) {
        others.into_iter().for_each(|other| self.add(other, home));
    }

    /// 数不过来时只留离 `home` 最近的几段。对面多是长段时，一起数更省。
    fn keep_countable(
        &mut self,
        near: &mut Vec<u32>,
        home: Option<Home>,
        common: &mut Common,
        effort: &mut Effort,
    ) {
        let cost = |at: &u32| common.cost(*at as usize);
        let each: usize = near.iter().map(cost).sum();
        let together = common.sweep_cost();
        if let Some(home) = home
            && each.min(together) > effort.left
        {
            let away = |at: u32| (at as usize).abs_diff(home.at);
            near.sort_unstable_by_key(|&at| (away(at), at));
            let mut kept = 0;
            while kept < near.len() && effort.allows(kept) {
                effort.charge(cost(&near[kept]));
                kept += 1;
            }
            if let Some(&next) = near.get(kept) {
                self.add(next as usize, Some(home));
                near.truncate(kept);
            }
            return;
        }
        effort.charge(each.min(together));
        if together < each {
            common.sweep();
        }
    }

    /// 只留可能是真正去处的，和附近的几段，近的在前。太多时再少留。
    fn keep_closest(&mut self, list: &mut Vec<usize>, home: Option<Home>, length: usize) {
        let Some(Home { at, doubt, scale }) = home else {
            return;
        };
        let away = |other: usize| other.abs_diff(at);
        list.sort_unstable_by_key(|&other| (away(other), other));
        let close = list.partition_point(|&other| away(other) <= doubt + SWAP_REACH);
        let most = close.min((length * scale * OPTIONS_PER_CHAR).max(2 * SWAP_REACH));
        if let Some(&next) = list.get(most) {
            self.add(next, home);
            list.truncate(most);
        }
    }
}

/// 还能比多少，按一个机器字比一次算一。
pub(crate) struct Effort {
    left: usize,
    /// 每一段各算各的；不然是全部加在一起。
    each: bool,
}

impl Effort {
    fn begin(&mut self, item: &Item, home: Option<Home>) {
        if let Some(home) = home {
            self.left = item.key().len() * home.scale * NARROW_WORK_PER_CHAR;
        }
    }

    pub(crate) fn spend(&mut self, work: usize) {
        count_work(work);
        self.charge(work);
    }

    /// 干活的那一头自己记过数的，这里只扣。
    pub(crate) fn charge(&mut self, work: usize) {
        self.left = self.left.saturating_sub(work);
    }

    /// 已经比了 `done` 段，还能不能再比一段。各算各的时，附近的几段再长也要比。
    pub(crate) fn allows(&self, done: usize) -> bool {
        self.left > 0 || self.each && done < 2 * SWAP_REACH
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 到处一样的长段每八段并成一段，数不了几处次数就用完了：没看完的都要记下来，配上的都不算数。
    #[test]
    fn running_out_is_never_silent() {
        let clause = "本条所称的事项由主管部门按规定的程序办理登记和备案，".repeat(20);
        let (old, new) = (vec![clause.clone(); 96], vec![clause.repeat(8); 12]);
        let items = |texts: &[String]| -> Vec<Item<'static>> {
            let texts = texts.iter();
            texts.map(|text| Item::new(text.clone().leak())).collect()
        };
        let (old, new) = (items(&old), items(&new));
        let (old, new): (Vec<_>, Vec<_>) = (old.iter().collect(), new.iter().collect());
        let options = Gap::new(&old, &new, None, None).options(&mut 0);
        assert_eq!(options.skipped.1, (0..new.len()).collect::<Vec<_>>());
        assert!(!options.links.is_empty());
        assert!(options.doubtful.into_iter().eq(0..options.links.len()));
    }
}
