//! 对照原稿和现稿，排出要做的事：一串记号，每个记号说明是照旧、删掉还是插入、是谁的。
//!
//! 一个字没动的段不进比对。动了的段按段配对，各比各的；只有拆段、并段才连着邻居一起比，
//! 所以每一处比对都不大。

use std::collections::{BTreeMap, HashMap, HashSet};

use ai7_text::{diff, utf16_len};

use super::units::Tok;

/// 编辑这一层。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Ed {
    Kept,
    Deleted,
    Inserted,
}

/// 建议这一层：第几个署名，加上还是去掉。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Sg {
    pub signer: usize,
    pub add: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum What {
    /// 原件的第几个记号。
    Orig(usize),
    New(Tok),
    /// 批注的起止记号，是一段现成的 XML。
    Marker(Marker),
    /// 挪到这里的一段：照原来那一段抄，里面的记号另算。
    Moved {
        source: usize,
        items: Vec<Item>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Marker {
    pub xml: String,
    /// 开头的记号要紧挨着后面的字，别的紧挨着前面的。
    pub opens: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Item {
    pub what: What,
    pub ed: Ed,
    pub sg: Option<Sg>,
    /// 现稿第几段的第几个字（按字数，不是码元）。删掉的没有。
    pub at: Option<(usize, usize)>,
    /// 段落标记：这一段现在的标题层级。
    pub level: Option<u32>,
}

impl Item {
    pub(super) fn new(what: What, ed: Ed) -> Self {
        Self {
            what,
            ed,
            sg: None,
            at: None,
            level: None,
        }
    }

    pub(super) fn kept(token: usize) -> Self {
        Self::new(What::Orig(token), Ed::Kept)
    }
}

/// 现稿这一边的一个记号。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Current {
    pub tok: Tok,
    pub at: (usize, usize),
    pub level: u32,
}

/// 记号写成一个字，好拿去逐字比对。锚点和整段各占一个私用区的字，同样的键同一个字。
fn encode(tok: &Tok, keys: &mut HashMap<String, char>) -> char {
    let mut private = |key: String| {
        let next = char::from_u32(0xF_0000 + keys.len() as u32).unwrap_or('\u{fffd}');
        *keys.entry(key).or_insert(next)
    };
    match tok {
        Tok::Char(one) => *one,
        Tok::Break => '\0',
        Tok::Anchor(key) => private(key.clone()),
        Tok::Moved(one) => private(format!("moved:{one}")),
    }
}

/// 一截改动，按记号数。
#[derive(Debug, Clone, Copy)]
struct Change {
    old: (usize, usize),
    new: (usize, usize),
}

fn changes(old: &[char], new: &[char]) -> Vec<Change> {
    let text = |all: &[char]| all.iter().collect::<String>();
    // 比对给的是 UTF-16 位置，换回第几个记号。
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

/// 两处改动之间只剩一个相同的字，并成一处（段落标记不并）。纯插入、纯删除挪到以段落标记收尾。
fn tidy(found: Vec<Change>, old: &[char], new: &[char]) -> Vec<Change> {
    let mut all: Vec<Change> = Vec::new();
    for change in found {
        if let Some(last) = all.last_mut()
            && change.old.0 == last.old.1 + 1
            && old[last.old.1] != '\0'
            && old[last.old.1] < '\u{f0000}'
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

/// 最长的公共锚点序列，返回配上的下标。
fn common(old: &[(usize, &str)], new: &[(usize, &str)]) -> Vec<(usize, usize)> {
    // 锚点在一处比对里很少，逐格算得起。
    let mut table = vec![vec![0_u32; new.len() + 1]; old.len() + 1];
    for one in (0..old.len()).rev() {
        for two in (0..new.len()).rev() {
            table[one][two] = match old[one].1 == new[two].1 {
                true => table[one + 1][two + 1] + 1,
                false => table[one + 1][two].max(table[one][two + 1]),
            };
        }
    }
    let (mut one, mut two, mut found) = (0, 0, Vec::new());
    while one < old.len() && two < new.len() {
        if old[one].1 == new[two].1 {
            found.push((old[one].0, new[two].0));
            (one, two) = (one + 1, two + 1);
        } else if table[one + 1][two] >= table[one][two + 1] {
            one += 1;
        } else {
            two += 1;
        }
    }
    found
}

/// 比出一串记号。`old` 是原件记号的下标和内容。`keeps` 说一个配不上的原锚点能不能删：
/// 编辑删不掉单个锚点，只有整段不在了它才跟着走。
pub(super) fn compare(
    old: &[(usize, Tok)],
    new: &[Current],
    deletable: impl Fn(usize) -> bool,
) -> Vec<Item> {
    let mut keys = HashMap::new();
    let before: Vec<char> = old.iter().map(|one| encode(&one.1, &mut keys)).collect();
    let after: Vec<char> = new.iter().map(|one| encode(&one.tok, &mut keys)).collect();
    fn anchors<'a>(all: impl Iterator<Item = (usize, &'a Tok)>) -> Vec<(usize, &'a str)> {
        all.filter_map(|(at, tok)| match tok {
            Tok::Anchor(key) => Some((at, &**key)),
            _ => None,
        })
        .collect()
    }
    let matched = common(
        &anchors(old.iter().map(|one| &one.1).enumerate()),
        &anchors(new.iter().map(|one| &one.tok).enumerate()),
    );

    let mut items = Vec::new();
    let keep = |one: usize, two: usize, items: &mut Vec<Item>| {
        let mut item = Item::kept(old[one].0);
        item.at = Some(new[two].at);
        item.level = (new[two].tok == Tok::Break).then_some(new[two].level);
        items.push(item);
    };
    let delete = |one: usize, items: &mut Vec<Item>| {
        let mut item = Item::kept(old[one].0);
        let anchor = matches!(old[one].1, Tok::Anchor(_));
        if !anchor || deletable(old[one].0) {
            item.ed = Ed::Deleted;
        }
        items.push(item);
    };
    let insert = |two: usize, items: &mut Vec<Item>| {
        let one = &new[two];
        let mut item = Item::new(What::New(one.tok.clone()), Ed::Inserted);
        item.at = Some(one.at);
        item.level = (one.tok == Tok::Break).then_some(one.level);
        items.push(item);
    };

    let (mut one, mut two) = (0, 0);
    let ends = matched.iter().copied().map(Some).chain([None]);
    for pair in ends {
        let (to_old, to_new) = pair.unwrap_or((old.len(), new.len()));
        let (left, right) = (&before[one..to_old], &after[two..to_new]);
        let found = tidy(changes(left, right), left, right);
        let (mut a, mut b) = (0, 0);
        for change in found {
            while a < change.old.0 {
                keep(one + a, two + b, &mut items);
                (a, b) = (a + 1, b + 1);
            }
            for at in change.old.0..change.old.1 {
                delete(one + at, &mut items);
            }
            for at in change.new.0..change.new.1 {
                insert(two + at, &mut items);
            }
            (a, b) = (change.old.1, change.new.1);
        }
        while a < left.len() && b < right.len() {
            keep(one + a, two + b, &mut items);
            (a, b) = (a + 1, b + 1);
        }
        if let Some((at_old, at_new)) = pair {
            keep(at_old, at_new, &mut items);
        }
        (one, two) = (to_old + 1, to_new + 1);
    }
    moves_at_boundaries(&mut items, old);
    items
}

/// 挪过来的一段得落在段与段之间，后面跟着它自己的段落标记。比对可能把删掉的原字排在它前面，
/// 或者拿原件的段落标记配了它的那个：让它挪回那些字之前，原件的标记记成删掉。
fn moves_at_boundaries(items: &mut Vec<Item>, old: &[(usize, Tok)]) {
    let breaks: HashSet<usize> = old
        .iter()
        .filter(|one| one.1 == Tok::Break)
        .map(|one| one.0)
        .collect();
    let mut at = 0;
    while at < items.len() {
        if !matches!(items[at].what, What::New(Tok::Moved(_))) {
            at += 1;
            continue;
        }
        if let Some(next) = items.get(at + 1)
            && matches!(next.what, What::Orig(one) if breaks.contains(&one))
        {
            let mut own = Item::new(What::New(Tok::Break), Ed::Inserted);
            (own.at, own.level) = (next.at, next.level);
            let original = &mut items[at + 1];
            (original.ed, original.at, original.level) = (Ed::Deleted, None, None);
            items.insert(at + 1, own);
        }
        let mut to = at;
        while to > 0
            && items[to - 1].ed == Ed::Deleted
            && matches!(items[to - 1].what, What::Orig(one) if !breaks.contains(&one))
        {
            to -= 1;
        }
        let end = (at + 2).min(items.len());
        items[to..end].rotate_right(end - at);
        at = end;
    }
}

/// 不记修订时删掉的段落标记是真的并段。紧跟在它后面的新分段要排到它前面，
/// 不然新分段会落到并起来的字前头。`mark` 说一个原件记号是不是段落标记。
pub(super) fn breaks_before_removed(items: &mut [Item], mark: impl Fn(usize) -> bool) {
    for at in 0..items.len() {
        let removed =
            items[at].ed == Ed::Deleted && matches!(items[at].what, What::Orig(one) if mark(one));
        if !removed {
            continue;
        }
        let new = items[at + 1..]
            .iter()
            .take_while(|item| matches!(item.what, What::New(_) | What::Marker(_)));
        let last = new
            .enumerate()
            .filter(|one| one.1.what == What::New(Tok::Break))
            .last();
        if let Some((nth, _)) = last {
            items[at..=at + 1 + nth].rotate_left(1);
        }
    }
}

/// 现稿第 `paragraph` 段第 `at` 个字起的那个记号在哪里。
fn from(items: &[Item], paragraph: usize, at: usize) -> Option<usize> {
    items
        .iter()
        .position(|item| item.at.is_some_and(|one| one.0 == paragraph && one.1 >= at))
}

/// 一条建议叠到记号上：`start..end` 是字数。
pub(super) fn suggest(
    items: &mut Vec<Item>,
    paragraph: usize,
    start: usize,
    end: usize,
    replacement: &str,
    signer: usize,
    anchor: &dyn Fn(usize) -> bool,
) -> bool {
    for item in items.iter_mut() {
        if let What::Moved { items: inner, .. } = &mut item.what
            && suggest(inner, paragraph, start, end, replacement, signer, anchor)
        {
            return true;
        }
    }
    let within = |item: &Item| {
        item.at
            .is_some_and(|one| one.0 == paragraph && one.1 >= start && one.1 < end)
    };
    let character = |item: &Item| match &item.what {
        // 建议换的是字：圈在里面的注号和图留着。
        What::Orig(token) => !anchor(*token),
        What::New(Tok::Char(_)) => true,
        What::New(_) | What::Marker(_) | What::Moved { .. } => false,
    };
    let place = match items.iter().rposition(within) {
        Some(last) => last + 1,
        None => match from(items, paragraph, start) {
            Some(first) => first,
            None => return false,
        },
    };
    for item in items.iter_mut() {
        if within(item) && character(item) {
            item.sg = Some(Sg { signer, add: false });
        }
    }
    let added = replacement.chars().map(|one| {
        let tok = Tok::Char(one);
        let mut item = Item::new(What::New(tok), Ed::Kept);
        item.sg = Some(Sg { signer, add: true });
        item
    });
    items.splice(place..place, added);
    true
}

/// 在一处位置前面放一个记号（批注的起止）。
pub(super) fn mark(items: &mut Vec<Item>, paragraph: usize, at: usize, marker: Marker) -> bool {
    for item in items.iter_mut() {
        if let What::Moved { items: inner, .. } = &mut item.what
            && mark(inner, paragraph, at, marker.clone())
        {
            return true;
        }
    }
    let place = if marker.opens {
        from(items, paragraph, at)
    } else {
        // 紧跟在范围里最后一个字后面，连同建议换上的字。
        let inside = |item: &Item| item.at.is_some_and(|one| one.0 == paragraph && one.1 < at);
        match items.iter().rposition(inside) {
            Some(last) => {
                let added = items[last + 1..].iter().take_while(|item| {
                    item.sg.is_some_and(|one| one.add)
                        || matches!(&item.what, What::Marker(one) if !one.opens)
                });
                Some(last + 1 + added.count())
            }
            None => from(items, paragraph, at),
        }
    };
    let Some(place) = place else {
        return false;
    };
    items.insert(place, Item::new(What::Marker(marker), Ed::Kept));
    true
}

/// 保持原来先后的段里，分量最重的那一串；别的算挪过。`keys` 是原稿里的第几段。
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
        units += utf16_len(one.encode_utf8(&mut [0; 4]));
    }
    text.chars().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_paragraphs_come_and_go_with_their_own_break() {
        let old: Vec<(usize, Tok)> = "甲。\0甲乙。\0"
            .chars()
            .map(|one| match one {
                '\0' => Tok::Break,
                one => Tok::Char(one),
            })
            .enumerate()
            .collect();
        let new: Vec<Current> = "甲。\0甲丙。\0甲乙。\0"
            .chars()
            .map(|one| Current {
                tok: match one {
                    '\0' => Tok::Break,
                    one => Tok::Char(one),
                },
                at: (0, 0),
                level: 0,
            })
            .collect();
        let inserted: Vec<_> = compare(&old, &new, |_| true)
            .into_iter()
            .filter(|item| item.ed != Ed::Kept)
            .map(|item| (item.ed, item.what))
            .collect();
        // 插进去的正好是一整段：几个字加它自己的段落标记。
        let expected: Vec<_> = [
            Tok::Char('甲'),
            Tok::Char('丙'),
            Tok::Char('。'),
            Tok::Break,
        ]
        .into_iter()
        .map(|tok| (Ed::Inserted, What::New(tok)))
        .collect();
        assert_eq!(inserted, expected);
    }

    #[test]
    fn the_longest_run_that_keeps_its_order_stays() {
        let keys = [(0, 1), (3, 1), (1, 1), (2, 1), (4, 1)];
        let mut chosen: Vec<_> = in_order(&keys).into_iter().collect();
        chosen.sort_unstable();
        assert_eq!(chosen, [0, 2, 3, 4]);
    }
}
