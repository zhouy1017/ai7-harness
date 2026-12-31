//! 原稿的一处和现稿的一处逐字对照，排出一串事：每个字、每个锚点是照旧、删掉还是插入。
//!
//! 锚点先按身份配好了再进来，这里只对字。一个字没动的段不进比对，动了的段按段配对，
//! 只有拆段、并段才连着邻居一起比，所以每一处比对都不大。

use std::collections::{BTreeMap, HashMap, HashSet};

use ai7_text::{diff, utf16_len};

use super::veil::{Coded, Veil};

/// 编辑这一层。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Ed {
    Kept,
    Deleted,
    Inserted,
}

/// 建议这一层：第几个署名、第几条、加上还是去掉。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Sg {
    pub signer: u32,
    pub mark: u32,
    pub add: bool,
}

/// 现稿第几段的第几个字以前。
pub(super) type At = (usize, usize);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum What {
    /// 原件的第几个记号，在原处。
    Orig(u32),
    /// 同一个记号，搬到了这里。
    Copy(u32),
    New(char),
    /// 新的分段，是现稿第几段的末尾。
    Break(usize),
    /// 导入时切开的两截之间，什么也不写。
    Seam,
    /// 批注的起止，一段现成的 XML。
    Marker(String),
    /// 整段从别处搬来：现稿第几段。排好以前先占一格。
    Moved(usize),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Item {
    pub what: What,
    pub ed: Ed,
    pub sg: Option<Sg>,
    /// 现稿里在哪儿。删掉的没有。
    pub at: Option<At>,
    /// 新写的字该不该藏、怎么藏。
    pub veil: Veil,
    /// 新写的字是从原件的哪个 run 搬来的，格式照它的。认不出的没有。
    pub look: Option<u32>,
    /// 那里的哪一个字。作者插的、稿件里没有的字没有。
    pub from: Option<u32>,
    /// `from` 是单凭一个字一样认的。格式照它不会错，可说不上就是从那里搬来的。
    pub chance: bool,
}

impl Item {
    pub(super) fn new(what: What, ed: Ed) -> Self {
        Self {
            what,
            ed,
            sg: None,
            at: None,
            veil: None,
            look: None,
            from: None,
            chance: false,
        }
    }
}

/// 原稿这一边要比的一个：`letter` 是字，段落标记写成 `\0`，锚点和不许再配的没有。
/// `home` 是它那一段现在是现稿的第几段，没有了的是 0。
#[derive(Debug, Clone, Copy)]
pub(super) struct Old {
    pub tok: u32,
    pub letter: Option<char>,
    pub veil: Veil,
    pub home: usize,
}

/// 现稿这一边的一个。
#[derive(Debug, Clone, Copy)]
pub(super) struct New {
    pub what: Fresh,
    pub at: At,
    pub veil: Veil,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Fresh {
    Char(char),
    /// 原件的哪一个锚点。
    Anchor(u32),
    Break,
    Seam,
    Moved,
}

/// 整段搬来的写成 XML 里不会有的字，和谁都配不上。
const MOVED: char = '\u{2}';

impl Fresh {
    /// 拿去逐字比的写法。
    fn letter(self) -> Option<char> {
        match self {
            Self::Char(one) => Some(one),
            Self::Break => Some('\0'),
            Self::Moved => Some(MOVED),
            Self::Anchor(_) | Self::Seam => None,
        }
    }
}

/// 一截改动，按第几个数。
#[derive(Debug, Clone, Copy)]
struct Change {
    old: (usize, usize),
    new: (usize, usize),
}

fn changes(old: &[char], new: &[char]) -> Vec<Change> {
    if old == new {
        return Vec::new();
    }
    let text = |all: &[char]| all.iter().collect::<String>();
    // 比对给的是 UTF-16 位置，换回第几个字。
    let index = |all: &[char]| {
        let mut at = 0;
        let mut map = BTreeMap::from([(0, 0)]);
        for (nth, one) in all.iter().enumerate() {
            at += one.len_utf16() as u32;
            map.insert(at, nth + 1);
        }
        map
    };
    let (before, after) = (index(old), index(new));
    let find = |map: &BTreeMap<u32, usize>, at: u32| {
        map.range(..=at).next_back().map_or(0, |(_, &nth)| nth)
    };
    diff(&text(old), &text(new))
        .into_iter()
        .map(|edit| Change {
            old: (find(&before, edit.old.start), find(&before, edit.old.end)),
            new: (find(&after, edit.new.start), find(&after, edit.new.end)),
        })
        .collect()
}

/// 两处改动之间只剩一个相同的字，并成一处（跨着段的不并）。纯插入、纯删除挪到以段落标记收尾。
fn tidy(found: Vec<Change>, old: &[char], new: &[char]) -> Vec<Change> {
    let mut all: Vec<Change> = Vec::new();
    let breaks = |one: &Change| {
        let old = old[one.old.0..one.old.1].iter();
        let mut all = old.chain(&new[one.new.0..one.new.1]);
        all.any(|one| matches!(*one, '\0' | MOVED))
    };
    for change in found {
        if let Some(last) = all.last_mut()
            && change.old.0 == last.old.1 + 1
            && old[last.old.1] != '\0'
            && !breaks(last)
            && !breaks(&change)
        {
            last.old.1 = change.old.1;
            last.new.1 = change.new.1;
            continue;
        }
        all.push(change);
    }
    for nth in 0..all.len() {
        let change = all[nth];
        let floor = nth.checked_sub(1).map_or(0, |one| all[one].old.1);
        let ceiling = all.get(nth + 1).map_or(old.len(), |one| one.old.0);
        let inserted = change.old.0 == change.old.1;
        if !inserted && change.new.0 != change.new.1 {
            continue;
        }
        let (text, span) = match inserted {
            true => (new, change.new),
            false => (old, change.old),
        };
        let length = span.1 - span.0;
        let ends = |start: usize| text[start + length - 1] == '\0';
        if ends(span.0) {
            continue;
        }
        // 往左、往右能挪多远：挪出去的字和挪进来的字相同才行。
        let room = change.old.0 - floor;
        let left = (1..=room.min(span.0)).take_while(|&k| text[span.0 - k] == text[span.1 - k]);
        let right = (1..=ceiling - change.old.1).take_while(|&k| {
            span.1 + k <= text.len() && text[span.0 + k - 1] == text[span.1 + k - 1]
        });
        let mut shifts: Vec<isize> = left.map(|k| -(k as isize)).collect();
        shifts.extend(right.map(|k| k as isize));
        if let Some(shift) = shifts
            .into_iter()
            .find(|&shift| ends(span.0.wrapping_add_signed(shift)))
        {
            let moved = |one: usize| one.wrapping_add_signed(shift);
            all[nth] = Change {
                old: (moved(change.old.0), moved(change.old.1)),
                new: (moved(change.new.0), moved(change.new.1)),
            };
        }
    }
    all
}

/// 换了段的锚点抵得上几个没动的字：少于这些，多半是碰巧一样的字。
const VISITOR: u64 = 4;

/// 没挪的一段，现在的字全是它自己原来的：再短也不是碰巧，换了段的锚点再多也不顶它。
const SURE: u64 = 1_000_000;

/// 配上的里头先后没乱的。`all` 照现稿的先后。
fn orderly(all: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    let keys: Vec<(usize, u64)> = all.iter().map(|one| (one.0, 1)).collect();
    let stay = in_order(&keys);
    let mut nth = 0..;
    all.into_iter()
        .filter(|_| nth.next().is_some_and(|nth| stay.contains(&nth)))
        .collect()
}

/// 配上的一对对：原稿的第几个、现稿的第几个。
type Pairs = Vec<(usize, usize)>;

/// 两边配上的，按先后。`stakes` 是不动的桩子，别的字只在桩子之间比。
///
/// 后面给的是夹在两处改动中间、没动过的那一个字：修订并成一处写，它算删了又写上，可它是原来的哪一个字是知道的，
/// 圈着它的批注、它的格式都还照它认。
fn paired(old: &[Old], new: &[New], stakes: Pairs) -> (Pairs, Pairs) {
    let mut pairs: Pairs = Vec::new();
    let mut held: Pairs = Vec::new();
    let mut coded = Coded::default();
    let (mut one, mut two) = (0, 0);
    for (to_old, to_new) in stakes.into_iter().chain([(old.len(), new.len())]) {
        let left: Vec<(usize, char)> = (one..to_old)
            .filter_map(|at| Some((at, coded.letter(old[at].letter?, old[at].veil))))
            .collect();
        let right: Vec<(usize, char)> = (two..to_new)
            .filter_map(|at| Some((at, coded.letter(new[at].what.letter()?, new[at].veil))))
            .collect();
        let letters = |all: &[(usize, char)]| all.iter().map(|one| one.1).collect::<Vec<_>>();
        let (before, after) = (letters(&left), letters(&right));
        // 照改动走一遍，没动的一个对一个。
        let walk = |found: &[Change]| -> Pairs {
            let mut out = Vec::new();
            let (mut a, mut b) = (0, 0);
            for change in found {
                while a < change.old.0 {
                    out.push((left[a].0, right[b].0));
                    (a, b) = (a + 1, b + 1);
                }
                (a, b) = (change.old.1, change.new.1);
            }
            while a < left.len() && b < right.len() {
                out.push((left[a].0, right[b].0));
                (a, b) = (a + 1, b + 1);
            }
            out
        };
        let raw = changes(&before, &after);
        let apart = walk(&raw);
        let together = walk(&tidy(raw, &before, &after));
        // 并掉以后两边都没有着落的，才是夹在中间的那一个；改动挪过地方的，字已经另有一对了。
        let (olds, news): (HashSet<usize>, HashSet<usize>) = together.iter().copied().unzip();
        let lone = |one: &(usize, usize)| !olds.contains(&one.0) && !news.contains(&one.1);
        held.extend(apart.into_iter().filter(lone));
        pairs.extend(together);
        if to_old < old.len() {
            pairs.push((to_old, to_new));
        }
        (one, two) = (to_old + 1, to_new + 1);
    }
    (pairs, held)
}

/// 比出一串事。`same` 是整段没动的字，各是两边的第几个；`anchor` 说一个原件记号是全书第几个锚点。
pub(super) fn compare(
    old: &[Old],
    new: &[New],
    same: &[(usize, usize)],
    anchor: impl Fn(u32) -> Option<u32>,
) -> Vec<Item> {
    // 没动的段里的字，和两边都有、先后又没乱的锚点，是不动的桩子。
    let places: BTreeMap<u32, usize> = old
        .iter()
        .enumerate()
        .filter_map(|(nth, one)| Some((anchor(one.tok)?, nth)))
        .collect();
    let mut both: Vec<(usize, usize)> = new
        .iter()
        .enumerate()
        .filter_map(|(nth, one)| match one.what {
            Fresh::Anchor(id) => Some((*places.get(&id)?, nth)),
            _ => None,
        })
        .collect();
    // 一张图抄了几份的，原来那一段里的才是原来那一张。
    both.sort_by_key(|one| old[one.0].home != new[one.1].at.0);
    let mut taken = HashSet::new();
    both.retain(|one| taken.insert(one.0));
    both.extend(same);
    both.sort_by_key(|one| one.1);
    // 跟着拆出来的一小段搬到前头去的锚点，和一大片没动的字先后冲突：以字为准，它算挪动。
    let visits = |one: &(usize, usize)| {
        anchor(old[one.0].tok).is_some() && old[one.0].home != new[one.1].at.0
    };
    if both.iter().any(visits) {
        let settled = both.iter().copied().filter(|one| !visits(one)).collect();
        // 每一段有几个字、没有认准是自己的有几个。
        let mut unsure: HashMap<usize, usize> = HashMap::new();
        for one in new.iter().filter(|one| matches!(one.what, Fresh::Char(_))) {
            *unsure.entry(one.at.0).or_default() += 1;
        }
        for one in same {
            *unsure.entry(new[one.1].at.0).or_default() -= 1;
        }
        let weight = |one: usize| match unsure.get(&new[one].at.0) {
            Some(0) => SURE,
            _ => 1,
        };
        let mut all: Vec<(usize, usize, u64)> = paired(old, new, orderly(settled))
            .0
            .into_iter()
            .map(|one| (one.0, one.1, weight(one.1)))
            .collect();
        all.extend(
            both.iter()
                .filter(|one| visits(one))
                .map(|one| (one.0, one.1, VISITOR)),
        );
        all.sort_by_key(|one| one.1);
        let keys: Vec<(usize, u64)> = all.iter().map(|one| (one.0, one.2)).collect();
        let stay = in_order(&keys);
        let lost: HashSet<usize> = (0..all.len())
            .filter(|nth| !stay.contains(nth))
            .map(|nth| all[nth].0)
            .collect();
        both.retain(|one| !visits(one) || !lost.contains(&one.0));
    }
    let (pairs, held) = paired(old, new, orderly(both));
    let held: HashMap<usize, usize> = held.into_iter().map(|one| (one.1, one.0)).collect();

    let mut items = Vec::with_capacity(old.len().max(new.len()));
    let (mut one, mut two) = (0, 0);
    for (to_old, to_new) in pairs
        .into_iter()
        .map(Some)
        .chain([None])
        .map(|pair| pair.unwrap_or((old.len(), new.len())))
    {
        // 删掉的字排在它自己那一段里，不跑到前面新分出来的段里去。
        let mut gone = old[one..to_old].iter().peekable();
        let delete = |one: &Old| Item::new(What::Orig(one.tok), Ed::Deleted);
        for (nth, fresh) in (two..to_new).zip(&new[two..to_new]) {
            while let Some(one) = gone.next_if(|one| one.home <= fresh.at.0) {
                items.push(delete(one));
            }
            let what = match fresh.what {
                Fresh::Char(one) => What::New(one),
                // 先记是哪一个锚点，由调用方换成记号。
                Fresh::Anchor(id) => What::Copy(id),
                Fresh::Break => What::Break(fresh.at.0),
                Fresh::Seam => What::Seam,
                Fresh::Moved => What::Moved(fresh.at.0),
            };
            let mut item = Item::new(what, Ed::Inserted);
            item.at = Some(fresh.at);
            item.veil = fresh.veil;
            item.from = held.get(&nth).map(|at| old[*at].tok);
            items.push(item);
        }
        items.extend(gone.map(delete));
        if to_old < old.len() {
            let mut item = Item::new(What::Orig(old[to_old].tok), Ed::Kept);
            item.at = Some(new[to_new].at);
            items.push(item);
        }
        (one, two) = (to_old + 1, to_new + 1);
    }
    items
}

/// 保持原来先后的那些里，分量最重的一串；别的算挪过。`keys` 是原来排第几和分量。
pub(super) fn in_order(keys: &[(usize, u64)]) -> HashSet<usize> {
    let size = keys.iter().map(|one| one.0 + 1).max().unwrap_or(0);
    // 树状数组：以每个原位置结尾的最重一串（分量，最后一个是第几项）。
    let mut tree: Vec<(u64, usize)> = vec![(0, usize::MAX); size + 1];
    let mut back = vec![usize::MAX; keys.len()];
    let mut best = (0, usize::MAX);
    for (nth, &(key, weight)) in keys.iter().enumerate() {
        let mut found = (0, usize::MAX);
        let mut at = key;
        while at > 0 {
            if tree[at].0 > found.0 {
                found = tree[at];
            }
            at &= at - 1;
        }
        back[nth] = found.1;
        let here = (found.0 + weight, nth);
        if here.0 > best.0 {
            best = here;
        }
        let mut at = key + 1;
        while at <= size {
            if here.0 > tree[at].0 {
                tree[at] = here;
            }
            at += at.isolate_lowest_one();
        }
    }
    let mut chosen = HashSet::new();
    let mut at = best.1;
    while at != usize::MAX {
        chosen.insert(at);
        at = back[at];
    }
    chosen
}

/// UTF-16 位置换成第几个字。落在代理对中间的往后靠，超出的算段末。
pub(super) fn characters(text: &str, at: u32) -> usize {
    let mut units = 0;
    for (nth, one) in text.chars().enumerate() {
        if units >= at {
            return nth;
        }
        units += one.len_utf16() as u32;
    }
    text.chars().count()
}

/// 原来的几个位置（从小到大，UTF-16）在改过以后的文字里是哪里。和编辑改稿时挪锚点一个做法：
/// 加字不动停在那里的，夹在换掉的字里的靠到新字后面。
pub(super) fn carried(old: &str, new: &str, all: &[u32]) -> Vec<u32> {
    let edits = if old == new {
        Vec::new()
    } else {
        diff(old, new)
    };
    let mut nth = 0;
    let end = utf16_len(new);
    all.iter()
        .map(|&at| {
            while edits.get(nth).is_some_and(|edit| edit.old.end < at) {
                nth += 1;
            }
            let shifted = |edit: Option<&ai7_text::Edit>| {
                edit.map_or(at, |edit| at - edit.old.end + edit.new.end)
            };
            let moved = match edits.get(nth) {
                Some(edit) if at > edit.old.start && at < edit.old.end => edit.new.end,
                Some(edit) if at == edit.old.end && edit.old.start < edit.old.end => edit.new.end,
                _ => shifted(nth.checked_sub(1).map(|one| &edits[one])),
            };
            moved.min(end)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn old(text: &str) -> Vec<Old> {
        let all = text.chars().enumerate();
        all.map(|(at, one)| Old {
            tok: at as u32,
            letter: (one != '#').then_some(one),
            veil: None,
            home: 0,
        })
        .collect()
    }

    /// `#` 是锚点，照给的号；`\0` 是段落标记。
    fn new(text: &str, ids: &[u32]) -> Vec<New> {
        let mut ids = ids.iter();
        text.chars()
            .map(|one| New {
                what: match one {
                    '#' => Fresh::Anchor(*ids.next().unwrap()),
                    '\0' => Fresh::Break,
                    one => Fresh::Char(one),
                },
                at: (0, 0),
                veil: None,
            })
            .collect()
    }

    #[test]
    fn whole_paragraphs_come_and_go_with_their_own_break() {
        let inserted: Vec<_> = compare(
            &old("甲。\0甲乙。\0"),
            &new("甲。\0甲丙。\0甲乙。\0", &[]),
            &[],
            |_| None,
        )
        .into_iter()
        .filter(|item| item.ed != Ed::Kept)
        .map(|item| (item.ed, item.what))
        .collect();
        // 插进去的正好是一整段：几个字加它自己的段落标记。
        let expected: Vec<_> = [
            What::New('甲'),
            What::New('丙'),
            What::New('。'),
            What::Break(0),
        ]
        .into_iter()
        .map(|what| (Ed::Inserted, what))
        .collect();
        assert_eq!(inserted, expected);
    }

    #[test]
    fn an_anchor_is_followed_by_who_it_is() {
        // 两个公式长得一样，删掉的是前一个：留下的还是后一个，不顶替。
        let items = compare(&old("甲#乙#"), &new("甲乙#", &[3]), &[], |tok| {
            [1, 3].contains(&tok).then_some(tok)
        });
        let found: Vec<_> = items.iter().map(|one| (one.ed, one.what.clone())).collect();
        assert_eq!(found[1], (Ed::Deleted, What::Orig(1)));
        assert_eq!(found[3], (Ed::Kept, What::Orig(3)));
    }

    #[test]
    fn a_crowd_of_anchors_is_not_compared_two_by_two() {
        // 两两比要列四百亿对，内存先就没了。
        let count = 200_000;
        let crowd = "#".repeat(count);
        let ids: Vec<u32> = (1..=count as u32).collect();
        let items = compare(
            &old(&format!("前{crowd}后")),
            &new(&format!("前{crowd}後"), &ids),
            &[],
            |tok| (tok > 0 && tok <= count as u32).then_some(tok),
        );
        let kept = items.iter().filter(|one| one.ed == Ed::Kept).count();
        assert_eq!((kept, items.len()), (count + 1, count + 3));
    }

    #[test]
    fn the_longest_run_that_keeps_its_order_stays() {
        let keys = [(0, 1), (3, 1), (1, 1), (2, 1), (4, 1)];
        let mut chosen: Vec<_> = in_order(&keys).into_iter().collect();
        chosen.sort_unstable();
        assert_eq!(chosen, [0, 2, 3, 4]);
    }

    #[test]
    fn positions_move_the_way_the_editor_moves_them() {
        assert_eq!(carried("甲乙丙丁", "甲乙新丙丁", &[0, 2, 3]), [0, 2, 4]);
        assert_eq!(carried("甲乙丙丁", "甲丁", &[1, 2, 3, 4]), [1, 1, 1, 2]);
    }
}
