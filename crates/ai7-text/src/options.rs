//! 一处待配的新旧两边，列出所有够像的配法：一对一、一拆多、多并一。
//!
//! 平常全都列。大片段落都长得差不多时，配法多得比不完也放不下：先估出每一段可能在对面的哪几处（[`Course`]），
//! 每段只和那里面的比。那里面也比不完的，只比最近的几段，没比的一对对记下来，碰到它们的配法都不能算认准了。
//! 封顶按次数算，不按时间，结果和机器快慢无关。

use std::{mem, ops::Range};

use crate::{
    align::{Link, Unclear},
    course::{Course, Home},
    like::{Item, count_work, least_similar, mostly_from, same_in_order, similar_enough},
    nearby::{Common, Letters, Nearby, Numbers, Seen},
    pieces::Whole,
    quick::QuickMap,
    tuning::{
        MAX_REPEATS, MAX_WORK_PER_CHAR, NARROW_LOOKUPS_PER_CHAR, NARROW_WORK_PER_CHAR,
        OPTIONS_PER_CHAR, SWAP_REACH,
    },
};

/// 各种活抵得上几次比较，一个机器字比一次算一：查一处表、筛一眼一段、记下一种配法。
const LOOKUP: usize = 4;
const GLANCE: usize = 16;
const RECORD: usize = 250;

/// 比不完的一段，至少和最近的这么多段比：配上的不算认准，但说得出它和谁分不清。
pub(crate) const FEW: usize = 2 * SWAP_REACH;

/// 全都比以前，先隔这么多段比一段，照着估一共要比多少。
const SAMPLE: usize = 16;

/// 一处待配的新旧两边，和找配法要用的表。
pub(crate) struct Gap<'a> {
    old: &'a [&'a Item<'a>],
    new: &'a [&'a Item<'a>],
    /// 接起来的两截之间的分界，拆段并段不跨过它。
    old_break: Option<usize>,
    new_break: Option<usize>,
    /// 两边各有多少个字。
    old_chars: usize,
    new_chars: usize,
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
        let chars = |items: &[&Item]| items.iter().map(|item| item.key().len()).sum();
        Self {
            old_chars: chars(old),
            new_chars: chars(new),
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
        let all = 0..self.new.len();
        let lookups: usize = self
            .old
            .iter()
            .map(|item| self.nearby.lookups(item, &all))
            .sum();
        let mut effort = Effort {
            left: (self.old_chars + self.new_chars) * MAX_WORK_PER_CHAR + *spare,
            each: false,
        };
        effort.charge(lookups * LOOKUP);
        let all = self.list(None, &mut effort);
        *spare = effort.left.min(*spare);
        all.unwrap_or_else(|| {
            effort.each = true;
            let course = Course::new(self.old, self.new);
            self.list(Some(&course), &mut effort).unwrap_or_default()
        })
    }

    /// 不给 `course` 时全都比；看样子比不完，或者真的没比完，就返回 `None`。
    fn list(&self, course: Option<&Course>, effort: &mut Effort) -> Option<Options> {
        let (old, new) = (self.old, self.new);
        let mut options = Options::default();
        let mut missed = Missed {
            old: vec![false; old.len()],
            new: vec![false; new.len()],
            until: vec![0; new.len()],
        };
        self.twins(course, &mut options, effort)?;

        let mut common = Common::new(&self.letters, &self.new_letters);
        let mut seen = Seen::default();
        // 每个新段里可能装着哪些旧段。
        let mut inside = vec![Vec::new(); new.len()];
        let full = effort.left;
        for (done, at) in strides(old.len()).enumerate() {
            if course.is_none() && effort.hopeless(full, done, old.len()) {
                return None;
            }
            let item = old[at];
            common.set(self.old_letters.of(at));
            let own = item.key().len();
            let home = course.map(|course| &course.old[at]);
            effort.begin(own, home.map(|home| home.scale));
            let near = match home {
                None => self
                    .nearby
                    .near(item, std::slice::from_ref(&(0..new.len())), &mut seen),
                Some(home) => {
                    let most = own * home.scale * NARROW_LOOKUPS_PER_CHAR;
                    let (ranges, cut) = self.ranges(item, home, most);
                    if cut {
                        missed.old[at] = true;
                        for spot in &home.spots {
                            missed.mark(&spot.range);
                        }
                    }
                    self.nearby.near(item, &ranges, &mut seen)
                }
            };
            effort.spend(near.len() * GLANCE);
            // 一对一、拆段、并段都至少要短的那段有这么多字出自长的那段。
            let near = near.into_iter().map(|other| other as usize);
            let mut near: Vec<usize> = near
                .filter(|&other| {
                    let least = own.min(self.nearby.length(other));
                    mostly_from(self.nearby.most_shared(item, other), least)
                })
                .collect();
            // 数不过来时只留最近的几段。对面多是长段时，一起数更省。
            let each: usize = near.iter().map(|&other| common.cost(other)).sum();
            let together = common.sweep_cost();
            if let Some(home) = home
                && each.min(together) > effort.left
            {
                closest_first(&mut near, |other| home.away(other));
                missed.cut(at, &mut near, FEW);
                effort.charge(effort.left);
            } else {
                effort.charge(each.min(together));
                if together < each {
                    common.sweep();
                }
            }
            let (mut likely, mut pieces) = (Vec::new(), Vec::new());
            for other in near {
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

            if let Some(home) = home {
                let cost = |&other: &usize| own.div_ceil(64) * self.nearby.length(other) + RECORD;
                if likely.len() > own * home.scale * OPTIONS_PER_CHAR
                    || likely.iter().map(cost).sum::<usize>() > effort.left
                {
                    closest_first(&mut likely, |other| home.away(other));
                    missed.cut(at, &mut likely, FEW);
                }
                closest_first(&mut pieces, |other| home.away(other));
            }
            let first = options.links.len();
            let mut counter = None;
            for &other in &likely {
                if course.is_none() && effort.left == 0 {
                    return None;
                }
                let their = new[other].key().len();
                effort.spend(own.div_ceil(64) * their);
                let least = least_similar(own + their);
                if let Some(same) = same_in_order(&mut counter, item, new[other], least) {
                    let link = Link::new(at..at + 1, other..other + 1, same);
                    options.links.push(link);
                }
            }
            let mut whole = Whole::new(item, new, self.new_break, &mut common);
            let read = whole.divided(&pieces, effort, |many, same| {
                options.links.push(Link::new(at..at + 1, many, same));
            });
            missed.cut(at, &mut pieces, read);
            effort.spend((options.links.len() - first) * RECORD);
        }

        let mut common = Common::new(&self.letters, &self.old_letters);
        let scale = (self.old_chars + self.new_chars) / (2 * self.new_chars).max(1);
        let full = effort.left;
        for (done, at) in strides(new.len()).enumerate() {
            if course.is_none() && effort.hopeless(full, done, new.len()) {
                return None;
            }
            let item = new[at];
            common.set(self.new_letters.of(at));
            let mut inside = mem::take(&mut inside[at]);
            effort.begin(item.key().len(), course.map(|_| scale.max(1)));
            if let Some(course) = course {
                closest_first(&mut inside, |other| course.new[at].abs_diff(other));
            }
            let first = options.links.len();
            let mut whole = Whole::new(item, old, self.old_break, &mut common);
            let read = whole.divided(&inside, effort, |many, same| {
                options.links.push(Link::new(many, at..at + 1, same));
            });
            for &other in &inside[read..] {
                missed.old[other] = true;
                missed.new[at] = true;
            }
            effort.spend((options.links.len() - first) * RECORD);
        }
        if course.is_none() && effort.left == 0 {
            return None;
        }
        options.narrowed = course.is_some();
        missed.finish();
        options.doubt(&missed);
        Some(options)
    }

    /// 收窄以后在对面的哪几片里找。要查的次数超过 `most` 时只找最近的几段，第二项是有没有这样少找。
    fn ranges(&self, item: &Item, home: &Home, most: usize) -> (Vec<Range<usize>>, bool) {
        let ranges: Vec<_> = home.spots.iter().map(|spot| spot.range.clone()).collect();
        let lookups = ranges.iter().map(|range| self.nearby.lookups(item, range));
        if lookups.sum::<usize>() <= most {
            return (ranges, false);
        }
        let few = |at: usize| at.saturating_sub(FEW / 2)..self.new.len().min(at + FEW / 2 + 1);
        (home.spots.iter().map(|spot| few(spot.at)).collect(), true)
    }

    /// 只看文字和数字一字不差的，一对一。
    fn twins(
        &self,
        course: Option<&Course>,
        options: &mut Options,
        effort: &mut Effort,
    ) -> Option<()> {
        let mut same_key: QuickMap<&[char], Unclear> = QuickMap::default();
        for (number, item) in self.new.iter().enumerate() {
            same_key.entry(item.key()).or_default().1.push(number);
        }
        for (number, item) in self.old.iter().enumerate() {
            if let Some((olds, _)) = same_key.get_mut(item.key()) {
                olds.push(number);
            }
        }
        // 单种文字没超限，合起来仍可能有几千万种配法。先算总数，再分配第一条。
        let pairs = |(old, new): &Unclear| old.len() * new.len();
        if course.is_none() {
            let count: usize = same_key
                .values()
                .map(pairs)
                .filter(|&n| n <= MAX_REPEATS)
                .sum();
            if count * RECORD >= effort.left {
                effort.charge(effort.left);
                return None;
            }
        }
        // 整片逐字相同，按先后一一对应已经取到满分，不必展开重复段的所有组合。
        let identical = course.is_some()
            && self
                .old
                .iter()
                .map(|i| i.text)
                .eq(self.new.iter().map(|i| i.text));
        for (olds, news) in same_key.into_values() {
            if olds.is_empty() || olds.len() * news.len() > MAX_REPEATS {
                continue;
            }
            let first = options.links.len();
            // 有了附近段落的线索，先看窗口里还有多少。仍然太多才整组保留。
            let limit = (olds.len() + news.len()) * FEW;
            let mut too_many = false;
            'copies: for &at in &olds {
                let item = self.old[at];
                let found: &[usize] = if identical {
                    std::slice::from_ref(&at)
                } else {
                    &news
                };
                effort.spend(found.len() * RECORD);
                for &other in found {
                    let exact = item.text == self.new[other].text;
                    let close =
                        identical || course.is_none_or(|course| course.old[at].covers(other));
                    if close && (exact || !item.wordless) {
                        if course.is_some() && options.links.len() - first == limit {
                            too_many = true;
                            break 'copies;
                        }
                        let mut link = Link::new(at..at + 1, other..other + 1, item.key().len());
                        link.weight += u32::from(exact);
                        link.exact = exact;
                        options.links.push(link);
                    }
                }
            }
            if too_many {
                options.links.truncate(first);
                options.copies.push((olds, news));
            }
        }
        Some(())
    }
}

/// 隔着走，几遍才走完。
fn strides(count: usize) -> impl Iterator<Item = usize> {
    (0..SAMPLE).flat_map(move |from| (from..count).step_by(SAMPLE))
}

/// 近的在前，一样近的照先后。
fn closest_first(list: &mut [usize], away: impl Fn(usize) -> usize) {
    list.sort_unstable_by_key(|&other| (away(other), other));
}

/// 列出来的配法，不排次序。
#[derive(Default)]
pub(crate) struct Options {
    pub(crate) links: Vec<Link>,
    /// 重复太多的同文段，整组记下，不展开为两两配法。
    pub(crate) copies: Vec<Unclear>,
    /// 只比了估的那几处，不是全都比。
    pub(crate) narrowed: bool,
    /// `links` 里靠不住的：碰到的旧段或新段还有该比的没有比，真正的去处可能就在那里面。
    pub(crate) doubtful: Vec<usize>,
}

impl Options {
    fn doubt(&mut self, missed: &Missed) {
        let doubtful = |link: &Link| {
            let (old, new) = link.ranges();
            missed.old[old].contains(&true) || missed.new[new].contains(&true)
        };
        let links = self.links.iter().enumerate();
        self.doubtful = links
            .filter(|one| doubtful(one.1))
            .map(|one| one.0)
            .collect();
    }
}

/// 估的那几处里该比又没有比的，一对对都记在两边头上：抢了别人位置的，只看它自己是看不出来的。
struct Missed {
    old: Vec<bool>,
    new: Vec<bool>,
    /// 从每一处起没查完的范围，最远到哪里。
    until: Vec<usize>,
}

impl Missed {
    // 大量相同的段往往漏看同一大片。只记起止，最后一次扫完。
    fn mark(&mut self, range: &Range<usize>) {
        count_work(1);
        self.until[range.start] = self.until[range.start].max(range.end);
    }

    fn finish(&mut self) {
        let mut end = 0;
        count_work(self.new.len());
        for (at, &until) in self.until.iter().enumerate() {
            end = end.max(until);
            self.new[at] |= at < end;
        }
    }

    /// 旧稿第 `at` 段只和前 `kept` 段比，后面的不比了。
    fn cut(&mut self, at: usize, list: &mut Vec<usize>, kept: usize) {
        for other in list.drain(kept.min(list.len())..) {
            self.old[at] = true;
            self.new[other] = true;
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
    fn begin(&mut self, length: usize, scale: Option<usize>) {
        if let Some(scale) = scale {
            self.left = length * scale * NARROW_WORK_PER_CHAR;
        }
    }

    /// 全都比的时候：走完头一遍，照用掉的估，或者已经用完了，都不用再比下去。`full` 是开始时有多少。
    fn hopeless(&self, full: usize, done: usize, all: usize) -> bool {
        let sampled = done == all.div_ceil(SAMPLE);
        self.left == 0 || sampled && (full - self.left).saturating_mul(all) > full * done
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
        self.left > 0 || self.each && done < FEW
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::like::WORK;

    /// 每一种都刚好够格逐一比，但全部展开得存 16 万条。试比时先查预算，收窄后也不能再全存。
    #[test]
    fn repeated_single_letters_do_not_expand_before_the_limit() {
        let letters = ["甲", "乙", "丙", "丁"].map(Item::new);
        let items: Vec<_> = letters
            .iter()
            .flat_map(|one| std::iter::repeat_n(one, 200))
            .collect();
        let gap = Gap::new(&items, &items, None, None);
        let budget = 2 * items.len() * MAX_WORK_PER_CHAR;
        let mut effort = Effort {
            left: budget,
            each: false,
        };
        WORK.set(0);
        assert!(gap.list(None, &mut effort).is_none());
        let tried = WORK.get();
        let options = gap.options(&mut 0);
        assert!(options.narrowed);
        assert!(
            tried <= budget && options.links.len() <= items.len() * FEW,
            "试比 {tried}，预算 {budget}，收窄后仍存了 {} 条",
            options.links.len()
        );
        assert_eq!(options.links.len(), items.len());
        let mut shuffled = items.clone();
        shuffled.rotate_left(200);
        let mixed = Gap::new(&items, &shuffled, None, None).options(&mut 0);
        assert!(mixed.links.len() <= items.len() * 2 * FEW);
        assert_eq!(mixed.copies.len(), letters.len());
        for (old, new) in mixed.copies {
            assert_eq!((old.len(), new.len()), (200, 200));
            assert!(
                old.iter()
                    .zip(new)
                    .all(|(&a, b)| items[a].text == shuffled[b].text)
            );
        }
    }

    #[test]
    fn overlapping_windows_are_marked_in_one_pass() {
        let mut missed = Missed {
            old: Vec::new(),
            new: vec![false; 1_000],
            until: vec![0; 1_000],
        };
        WORK.set(0);
        for at in 0..500 {
            missed.mark(&(at..at + 400));
        }
        missed.mark(&(970..990));
        missed.finish();
        assert!(WORK.get() <= 1_501);
        assert!(
            missed
                .new
                .iter()
                .enumerate()
                .all(|(at, &flag)| flag == (at < 899 || (970..990).contains(&at)))
        );
    }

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
        assert!(options.narrowed);
        let result = crate::align::align(&old, &new, None, None, &mut 0);
        assert!(result.narrowed.0.into_iter().eq(0..old.len()));
        assert!(result.narrowed.1.into_iter().eq(0..new.len()));
        assert!(!options.links.is_empty());
        assert!(options.doubtful.into_iter().eq(0..options.links.len()));
    }
}
