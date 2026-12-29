//! 旧稿里的一处字在新稿的哪里；建议被怎样回应，标记和修订挂在哪里。

use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    rc::Rc,
};

use ai7_protocol::ids::{MarkId, ParagraphId};
use ai7_text::{Edit, Link, LinkKind, Pairing, QuoteMatch, TextRange, diff, find_quote, utf16_len};

use super::{
    Answer, At, By, Carried, CommentFate, Draft, Held, HeldId, Lost, OldParagraph, Place, Response,
    RevisionFate, Row, Span, Why, draft::Hunk,
};

/// 一组配上的段连起来的新旧文字和改动。
struct Joined {
    old: String,
    new: String,
    edits: Vec<Edit>,
}

pub(super) struct Carry<'a> {
    old: &'a [OldParagraph<'a>],
    pub draft: &'a Draft<'a>,
    pub(super) new: Vec<&'a str>,
    pairing: &'a Pairing<'a>,
    number: HashMap<ParagraphId, usize>,
    /// 旧稿第几段在哪一组配对里。
    link: Vec<usize>,
    /// 段号按旧稿顺序排列，只收新稿里还有段可对应的。
    surviving: Vec<usize>,
    /// 新稿第几段在哪一组认得清的配对里。
    from: Vec<Option<&'a Link>>,
    joined: RefCell<HashMap<usize, Rc<Joined>>>,
    /// 配不上任何旧段的新段。
    added: HashSet<usize>,
    /// 来历不明的新段有哪些原文。
    unplaced_texts: HashSet<&'a str>,
    /// 有没有说不清来历的新段：添出来的，或者待重定位的。
    strays: bool,
    /// 旧稿第几段像不像某个改过、添出来的新段，算过的记着。
    echoed: RefCell<HashMap<usize, bool>>,
    /// 改过、添出来的新段里有哪些相邻两字是它原段里没有的，在哪几段。
    changed: HashMap<(char, char), Vec<usize>>,
    /// 长出一截的那几组里，原来没有、现在有的两个字，各长出了多少。
    grown: HashMap<(char, char), u32>,
    /// 旧稿里几段一字不差、到了新稿不再都原样留在原处的那几段；还有建议改完的样子出现在
    /// 来历不明的新段里的那几段。
    doubled: HashSet<usize>,
    /// 旧稿同文的段即使都原样配上，互换先后也看不出来。
    repeated: HashSet<usize>,
    /// 旧稿第几段上有哪几条建议。
    proposed: HashMap<usize, Vec<&'a Row>>,
}

/// 旧稿一处字对着的新稿那一块。
struct Region {
    /// 旧稿连起来的文字里，碰到这一处的改动合起来占哪里。
    old: TextRange,
    /// 这一处本身。
    exact: TextRange,
    now: String,
    at: At,
    /// 在新稿连起来的文字里占哪里。
    found: TextRange,
    /// 哪一组配对。
    link: usize,
    joined: Rc<Joined>,
}

enum Spot {
    Gone,
    Unsure,
    Found(Box<Region>),
}

/// 相邻的两个字，不算标点空白。
fn bigrams(text: &str) -> impl Iterator<Item = (char, char)> {
    let mut letters = text.chars().filter(|one| one.is_alphanumeric());
    let mut previous = letters.next();
    std::iter::from_fn(move || {
        let next = letters.next()?;
        Some((previous.replace(next)?, next))
    })
}

/// 出现在这么多段里的两个字说明不了是哪一段，不算像。
const COMMON: usize = 256;

/// 不到这么多种两字组的短段，改几个字就面目全非，凭字认不出它挪到哪里去了。
const SHORT: usize = 12;

/// 改过、添出来的新段里（`besides` 以外的），和 `pairs` 共有两字组最多的一段有几个。
fn shared(
    changed: &HashMap<(char, char), Vec<usize>>,
    pairs: &HashSet<(char, char)>,
    besides: &[usize],
) -> usize {
    let mut found: HashMap<usize, usize> = HashMap::new();
    for pair in pairs {
        let list = changed.get(pair).filter(|list| list.len() <= COMMON);
        let all = list.into_iter().flatten();
        for &new in all.filter(|new| !besides.contains(new)) {
            *found.entry(new).or_insert(0) += 1;
        }
    }
    found.values().max().copied().unwrap_or(0)
}

/// 某个改过、添出来的新段像是从 `text` 来的：两成半以上的两字组相同，至少两个。
fn resembled(changed: &HashMap<(char, char), Vec<usize>>, text: &str) -> bool {
    let pairs: HashSet<(char, char)> = bigrams(text).collect();
    let needed = pairs.len().div_ceil(4).max(2).min(pairs.len());
    needed > 0 && shared(changed, &pairs, &[]) >= needed
}

fn cut(text: &str, range: TextRange) -> &str {
    range.slice(text).unwrap_or_default()
}

/// 换掉一段文字里的一处。
fn replaced(text: &str, range: TextRange, with: &str) -> String {
    let head = cut(text, TextRange::new(0, range.start));
    let tail = cut(text, TextRange::new(range.end, utf16_len(text)));
    format!("{head}{with}{tail}")
}

fn touches(one: At, two: At) -> bool {
    one.paragraph == two.paragraph
        && one.range.start <= two.range.end
        && two.range.start <= one.range.end
}

/// 在同段按起点扫一遍，保留已见的最远右端。与它相交的当前项必有争用，
/// 之前被它包含的项在遇到它时就已经记过。半开区间相接和空锚都不占同一个字。
fn overlapping<T: Copy + Eq + std::hash::Hash>(spans: impl Iterator<Item = (At, T)>) -> HashSet<T> {
    let mut spans: Vec<_> = spans
        .filter(|(at, _)| at.range.start < at.range.end)
        .collect();
    spans.sort_unstable_by_key(|(at, _)| (at.paragraph, at.range.start));
    let mut conflicts = HashSet::new();
    let mut furthest: Option<(At, T)> = None;
    for (at, id) in spans {
        if let Some((prior, other)) = furthest
            && prior.paragraph == at.paragraph
            && at.range.start < prior.range.end
        {
            conflicts.extend([id, other]);
            if at.range.end <= prior.range.end {
                continue;
            }
        }
        furthest = Some((at, id));
    }
    conflicts
}

/// 一处建议照整组文字拼出来是哪一边。两边都拼得通的两个都是。
#[derive(Clone)]
struct Parsed {
    kept: bool,
    done: bool,
    /// 只有一种拼法时，在新稿连起来的文字里占哪里。
    at: Option<TextRange>,
}

/// `new` 是不是 `old` 的各处（按先后、不重叠）各取原文或换上的字拼成的。拼不成返回空。
/// `whole` 是假的时候，`new` 后面可以还有字。
fn parse(old: &str, new: &str, sites: &[(TextRange, &str)], whole: bool) -> Option<Vec<Parsed>> {
    // 每一处的走法：(从哪里起, 哪一边, 到哪里)，都是 `new` 里的字节位置。
    let mut steps = Vec::with_capacity(sites.len());
    let mut literals = Vec::with_capacity(sites.len());
    let mut reached = BTreeSet::from([0_usize]);
    let mut before = 0;
    for &(range, inserted) in sites {
        let literal = cut(old, TextRange::new(before, range.start));
        let removed = cut(old, range);
        let mut here = Vec::new();
        for &from in &reached {
            if !new[from..].starts_with(literal) {
                continue;
            }
            let from = from + literal.len();
            for (done, words) in [(false, removed), (true, inserted)] {
                if new[from..].starts_with(words) {
                    here.push((from, done, from + words.len()));
                }
            }
        }
        reached = here.iter().map(|one| one.2).collect();
        if reached.is_empty() {
            return None;
        }
        steps.push(here);
        literals.push(literal.len());
        before = range.end;
    }
    let rest = cut(old, TextRange::new(before, utf16_len(old)));
    reached.retain(|&at| match whole {
        true => &new[at..] == rest,
        false => new[at..].starts_with(rest),
    });
    if reached.is_empty() {
        return None;
    }
    let units = |at: usize| utf16_len(&new[..at]);
    let mut out = Vec::with_capacity(sites.len());
    for (here, literal) in steps.into_iter().zip(literals).rev() {
        let mut one = Parsed {
            kept: false,
            done: false,
            at: None,
        };
        let mut back = BTreeSet::new();
        let mut places = BTreeSet::new();
        for (from, done, to) in here {
            if !reached.contains(&to) {
                continue;
            }
            one.done |= done;
            one.kept |= !done;
            places.insert((from, to));
            back.insert(from - literal);
        }
        if places.len() == 1 {
            one.at = places
                .first()
                .map(|&(from, to)| TextRange::new(units(from), units(to)));
        }
        reached = back;
        out.push(one);
    }
    out.reverse();
    Some(out)
}

fn common_bytes(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> usize {
    a.zip(b)
        .take(12)
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum()
}

/// 两三字只能找候选。把这批一起拼出的相邻建议看成一个整体，在两稿向外
/// 各取至多十二个连续相同的字。两端必须对应，不能借用另一处原有的拼法。
fn same_local_site(joined: &Joined, old: TextRange, new: TextRange) -> bool {
    let head =
        |text: &str, at: TextRange| TextRange::new(0, at.start).slice(text).ok().map(str::len);
    let (Some(a), Some(b)) = (head(&joined.old, old), head(&joined.new, new)) else {
        return false;
    };
    let x = a + cut(&joined.old, old).len();
    let y = b + cut(&joined.new, new).len();
    let left = common_bytes(joined.old[..a].chars().rev(), joined.new[..b].chars().rev());
    let right = common_bytes(joined.old[x..].chars(), joined.new[y..].chars());
    if left == 0 && (a != 0 || b != 0)
        || right == 0 && (x != joined.old.len() || y != joined.new.len())
    {
        return false;
    }
    let source = &joined.old[a - left..x + right];
    let target = &joined.new[b - left..y + right];
    if joined.old.find(source) != joined.old.rfind(source)
        || joined.new.find(target) != joined.new.rfind(target)
        || source != target && joined.old.contains(target)
    {
        return false;
    }
    // 差异只用来排除冲突。重复字可在窗口内滑动，但不能把原处两端
    // 指向的区间换成另一处同文。左右边界分别跟随内侧的字。
    let l = utf16_len(&joined.old[a - left..a]);
    let r = utf16_len(&joined.old[x..x + right]);
    let aligned = |from: u32, to: u32, start: bool| {
        let i = joined.edits.partition_point(|e| {
            e.old.end < from || e.old.end == from && (start || e.old.start < from)
        });
        if joined.edits.get(i).is_some_and(|e| e.old.start < from) {
            return false;
        }
        match joined.edits[..i].last() {
            Some(e) => from - e.old.end + e.new.end == to,
            None => from == to,
        }
    };
    // 没有外侧文字时上面已核实两稿都在段界。边界上新增的字本身
    // 属于当前建议，不能再拿它的长度移动边界。
    (l == 0 || aligned(old.start - l, new.start - l, true))
        && (r == 0 || aligned(old.end + r, new.end + r, false))
}

/// 局部拼法只查附近。整段还有另一处能用导出时的完整前后文拼出
/// 没改或照改，即使离得很远，也不能只认近处。这里仅作反证。
fn rival_insertion(row: &Row, new: &str, at: TextRange) -> bool {
    let before = &row.before[row
        .before
        .char_indices()
        .rev()
        .nth(11)
        .map_or(0, |(i, _)| i)..];
    let after = &row.after[..row
        .after
        .char_indices()
        .nth(12)
        .map_or(row.after.len(), |(i, _)| i)];
    ["", row.inserted.as_deref().unwrap_or_default()]
        .into_iter()
        .any(|word| {
            let window = format!("{before}{word}{after}");
            let Some(start) = new.find(&window) else {
                return false;
            };
            let from = utf16_len(&new[..start]) + utf16_len(before);
            if new.rfind(&window) != Some(start) {
                return true;
            }
            // 段首补字后，原后文自然紧跟在补字后面；段末同理。
            if word.is_empty()
                && (before.is_empty() && at.start == 0 && from == at.end
                    || after.is_empty() && at.end == utf16_len(new) && from == at.start)
            {
                return false;
            }
            at != TextRange::new(from, from + utf16_len(word))
        })
}

/// 挨得这么近（UTF-16 码元）的几处建议算一片。
const CLUSTER: u32 = 4;

/// 整组拼不成时，一小片连同两头的几个字单独拼：同一段别处另改了字，不该连累这里。
/// 两头先各取三个字，拼不成再少取；到了段首段末的，要正好在段首段末。几处拼得成的并起来看。
fn parse_near(old: &str, new: &str, sites: &[(TextRange, &str)]) -> Option<Vec<Parsed>> {
    let (first, last) = (sites[0].0.start, sites[sites.len() - 1].0.end);
    let head = cut(old, TextRange::new(0, first));
    let tail = cut(old, TextRange::new(last, utf16_len(old)));
    let (heads, tails) = (head.chars().count(), tail.chars().count());
    // 新稿比旧稿长短了多少，这一片就可能前后错开多少。
    let slack = old.len().abs_diff(new.len()) + 24;
    let middle = head.len();
    for (before, after) in [(3, 3), (2, 2), (3, 2), (2, 3)] {
        // 某一头不够这么多字的，就要正好在段首、段末。
        let (at_start, at_end) = (heads < before, tails < after);
        let from = head.char_indices().rev().nth(before - 1);
        let from = from.map_or(0, |one| one.0);
        let to = tail
            .char_indices()
            .nth(after)
            .map_or(tail.len(), |one| one.0);
        let window = &old[from..old.len() - tail.len() + to];
        let skipped = utf16_len(&old[..from]);
        let inside: Vec<(TextRange, &str)> = sites
            .iter()
            .map(|&(range, words)| {
                let range = TextRange::new(range.start - skipped, range.end - skipped);
                (range, words)
            })
            .collect();
        let expected = middle - (head.len() - from);
        let low = expected.saturating_sub(slack);
        let high = (expected + slack).min(new.len());
        let mut out: Option<Vec<Parsed>> = None;
        for start in low..=high {
            if !new.is_char_boundary(start) || at_start && start != 0 {
                continue;
            }
            let Some(found) = parse(window, &new[start..], &inside, at_end) else {
                continue;
            };
            let shift = utf16_len(&new[..start]);
            let found = found.into_iter().map(|one| Parsed {
                at: one
                    .at
                    .map(|at| TextRange::new(at.start + shift, at.end + shift)),
                ..one
            });
            match &mut out {
                None => out = Some(found.collect()),
                Some(all) => {
                    for (all, one) in all.iter_mut().zip(found) {
                        all.kept |= one.kept;
                        all.done |= one.done;
                        if all.at != one.at {
                            all.at = None;
                        }
                    }
                }
            }
        }
        if out.is_some() {
            return out;
        }
    }
    None
}

/// 添字的建议，添的字原文旁边本来就有，作者又在紧跟着的地方动过手：分不出看到的是添的还是原有的。
fn blurred(region: &Region, removed: &str, inserted: &str) -> bool {
    if removed.is_empty() || !inserted.contains(removed) {
        return false;
    }
    let joined = &region.joined;
    let reach = utf16_len(inserted);
    let from = region.exact.start.saturating_sub(reach);
    let to = (region.exact.end + reach).min(utf16_len(&joined.old));
    let beside = TextRange::new(from, to).expand(&joined.old);
    beside.is_ok_and(|one| cut(&joined.old, one).contains(inserted))
        && joined
            .edits
            .iter()
            .any(|edit| edit.old.start <= to && from <= edit.old.end)
}

/// 新稿这个位置上，有没有“前面几个字＋`words`＋后面几个字”这样的写法。前后各看 `context` 个字；
/// 到了段首、段末不够数的，新稿里也要正好在段首、段末。
fn spelled(region: &Region, words: &str, context: usize) -> bool {
    let joined = &region.joined;
    let head = cut(&joined.old, TextRange::new(0, region.exact.start));
    let length = utf16_len(&joined.old);
    let tail = cut(&joined.old, TextRange::new(region.exact.end, length));
    let start = head.char_indices().rev().nth(context - 1).map(|one| one.0);
    let end = tail.char_indices().nth(context).map(|one| one.0);
    let (at_start, at_end) = (
        head.chars().count() < context,
        tail.chars().count() < context,
    );
    let head = &head[start.unwrap_or(0)..];
    let tail = &tail[..end.unwrap_or(tail.len())];
    if head.is_empty() && tail.is_empty() {
        return false;
    }
    let wanted = format!("{head}{words}{tail}");
    let slack = utf16_len(words) + utf16_len(cut(&joined.old, region.exact)) + 2;
    let mut at = 0;
    for (from, one) in joined.new.char_indices() {
        // `from` 是拼法的开头时，中间那几个字从哪里起。
        let middle = at + utf16_len(head);
        if middle > region.found.end + slack {
            break;
        }
        if middle + slack >= region.found.start
            && joined.new[from..].starts_with(&wanted)
            && (!at_start || from == 0)
            && (!at_end || from + wanted.len() == joined.new.len())
        {
            return true;
        }
        at += u32::try_from(one.len_utf16()).unwrap_or(1);
    }
    false
}

/// 哪几段旧稿的建议，改完的样子在新稿里另有来历：
///
/// - 一个来历不明的新段正好等于这一段按建议改完的样子；
/// - 配上的那一份原样没动，紧挨着一个来历不明的新段，里面有建议换上的字。
///
/// 这时原样那一份可能是后来又写的，改过的原段是那一个。
fn copied(
    old: &[OldParagraph<'_>],
    ledger: &[Row],
    (links, by_old): (&[Link], &[usize]),
    new: &[&str],
    number: &HashMap<ParagraphId, usize>,
    from: &[Option<&Link>],
    strays: &HashSet<&str>,
) -> Vec<usize> {
    let stray = |new: usize| {
        let link = from[new];
        link.is_none_or(|link| link.old.is_empty())
    };
    if strays.is_empty() {
        return Vec::new();
    }
    let mut suggested: HashMap<usize, Vec<(TextRange, &str)>> = HashMap::new();
    for row in ledger.iter().filter(|row| row.mark.is_some()) {
        let Some(&at) = number.get(&row.paragraph) else {
            continue;
        };
        if row.reply.is_some() || row.removed.is_none() && row.inserted.is_none() {
            continue;
        }
        if let Some(range) = quoted(old[at].text, row) {
            let words = row.inserted.as_deref().unwrap_or_default();
            suggested.entry(at).or_default().push((range, words));
        }
    }
    let mut out = Vec::new();
    for (at, mut all) in suggested {
        let text = old[at].text;
        let mut done = all
            .iter()
            .any(|&(range, words)| strays.contains(replaced(text, range, words).as_str()));
        all.sort_by_key(|one| (one.0.start, one.0.end));
        all.dedup();
        let mut every = text.to_string();
        let mut before = u32::MAX;
        for &(range, words) in all.iter().rev() {
            if range.end <= before {
                every = replaced(&every, range, words);
                before = range.start;
            }
        }
        done |= every != text && strays.contains(every.as_str());
        if let Some(link) = links.get(by_old[at])
            && link.kind == LinkKind::Same
            && link.old == [at]
            && let [mine] = link.new[..]
        {
            done |= [mine.checked_sub(1), Some(mine + 1)]
                .into_iter()
                .flatten()
                .filter(|&near| near < new.len() && stray(near))
                .any(|near| {
                    all.iter().any(|&(_, words)| {
                        words.chars().nth(1).is_some() && new[near].contains(words)
                    })
                });
        }
        if done {
            out.push(at);
        }
    }
    out
}

/// 账上的一条建议在旧稿里是哪几个字。说不清是哪一处的空着。
fn quoted(text: &str, row: &Row) -> Option<TextRange> {
    let removed = row.removed.as_deref().unwrap_or_default();
    let whole = format!("{}{removed}{}", row.before, row.after);
    if whole.is_empty() {
        return text.is_empty().then(|| TextRange::new(0, 0));
    }
    // 前后文连同原字正好是整段时只可能有一处，无须再为这段建查找表。
    let start = if whole == text {
        utf16_len(&row.before)
    } else {
        match find_quote(text, &whole) {
            QuoteMatch::Once(found) => found.start + utf16_len(&row.before),
            _ => match find_quote(text, removed) {
                QuoteMatch::Once(found) => found.start,
                _ => return None,
            },
        }
    };
    // 纯插字没有可回退的原字。只有段落端点才允许缺少该侧的导出依据。
    if removed.is_empty()
        && (row.before.is_empty() && start != 0 || row.after.is_empty() && start != utf16_len(text))
    {
        return None;
    }
    Some(TextRange::new(start, start + utf16_len(removed)))
}

/// 按配对分组，每组按原文位置列出建议和它在回应清单里的序号。
type Sites = BTreeMap<usize, Vec<(TextRange, usize)>>;

impl<'a> Carry<'a> {
    pub fn new(
        old: &'a [OldParagraph<'a>],
        draft: &'a Draft<'a>,
        pairing: &'a Pairing<'a>,
    ) -> Self {
        let mut number = HashMap::with_capacity(old.len());
        for (at, one) in old.iter().enumerate() {
            number.entry(one.id).or_insert(at);
        }
        let new = draft.texts();
        let mut from = vec![None; new.len()];
        let mut link = vec![usize::MAX; old.len()];
        for (at, one) in pairing.links().iter().enumerate() {
            if one.kind != LinkKind::Unclear {
                for &paragraph in &one.new {
                    from[paragraph] = Some(one);
                }
            }
            for &paragraph in &one.old {
                if let Some(place) = link.get_mut(paragraph) {
                    *place = at;
                }
            }
        }
        let surviving = link
            .iter()
            .enumerate()
            .filter_map(|(old, &at)| {
                let matched = pairing.links().get(at)?;
                (!matched.new.is_empty()).then_some(old)
            })
            .collect();
        let added: HashSet<usize> = pairing
            .links()
            .iter()
            .filter(|one| one.kind == LinkKind::Added)
            .flat_map(|one| one.new.iter().copied())
            .collect();
        let added_chars = added
            .iter()
            .map(|&at| new[at].chars().count())
            .sum::<usize>();
        let mut changed: HashMap<(char, char), Vec<usize>> =
            HashMap::with_capacity(added_chars.min(new.len()));
        let mut origin = Vec::new();
        let mut grown: HashMap<(char, char), u32> = HashMap::new();
        for one in pairing.links() {
            if one.kind == LinkKind::Same || one.new.is_empty() {
                continue;
            }
            // 认得清原段的改过的段，原段里本来就有的两个字不说明它像别的哪一段。
            origin.clear();
            if one.kind != LinkKind::Unclear {
                origin.extend(one.old.iter().flat_map(|&at| bigrams(old[at].text)));
                origin.sort_unstable();
            }
            let growth = if one.old.is_empty() {
                0
            } else {
                let was: u32 = one.old.iter().map(|&at| utf16_len(old[at].text)).sum();
                let now: u32 = one.new.iter().map(|&at| utf16_len(new[at])).sum();
                now.saturating_sub(was)
            };
            for &at in &one.new {
                for pair in bigrams(new[at]).filter(|pair| origin.binary_search(pair).is_err()) {
                    let list = changed.entry(pair).or_default();
                    if list.last() != Some(&at) {
                        list.push(at);
                    }
                    if growth > 0 {
                        let most = grown.entry(pair).or_default();
                        *most = growth.max(*most);
                    }
                }
            }
        }
        // 大部分段只出现一次，只给重复段分配列表。
        let mut first = HashMap::with_capacity(old.len());
        let mut alike: HashMap<&str, Vec<usize>> = HashMap::new();
        for (at, one) in old.iter().enumerate() {
            if let Some(previous) = first.insert(one.text, at) {
                alike
                    .entry(one.text)
                    .or_insert_with(|| vec![previous])
                    .push(at);
            }
        }
        let steady = |at: &usize| {
            let one = link.get(*at).and_then(|&at| pairing.links().get(at));
            one.is_some_and(|one| one.kind == LinkKind::Same && !one.moved)
        };
        let repeated = alike.values().flatten().copied().collect();
        let mut doubled: HashSet<usize> = alike
            .into_iter()
            .filter(|(text, all)| !all.iter().all(steady) || resembled(&changed, text))
            .flat_map(|(_, all)| all)
            .collect();
        let unplaced_texts = pairing
            .links()
            .iter()
            .filter(|one| matches!(one.kind, LinkKind::Added | LinkKind::Unclear))
            .flat_map(|one| one.new.iter().map(|&at| new[at]))
            .collect();
        doubled.extend(copied(
            old,
            draft.ledger,
            (pairing.links(), &link),
            &new,
            &number,
            &from,
            &unplaced_texts,
        ));
        let strays = pairing
            .links()
            .iter()
            .any(|one| matches!(one.kind, LinkKind::Added | LinkKind::Unclear));
        let mut proposed: HashMap<usize, Vec<&Row>> = HashMap::new();
        for row in draft.ledger {
            if row.mark.is_some()
                && row.reply.is_none()
                && row.inserted.is_some()
                && let Some(&at) = number.get(&row.paragraph)
            {
                proposed.entry(at).or_default().push(row);
            }
        }
        Self {
            proposed,
            old,
            draft,
            new,
            added,
            unplaced_texts,
            strays,
            echoed: RefCell::default(),
            changed,
            grown,
            doubled,
            repeated,
            pairing,
            number,
            link,
            surviving,
            from,
            joined: RefCell::default(),
        }
    }

    fn link_of(&self, old: usize) -> Option<(usize, &Link)> {
        let at = *self.link.get(old)?;
        Some((at, self.pairing.links().get(at)?))
    }

    /// 新稿的这一段配不上任何旧段。
    pub fn unplaced(&self, new: usize) -> bool {
        self.added.contains(&new)
    }

    /// 旧稿的这一段配到了新稿的这一段。
    pub fn follows(&self, old: ParagraphId, new: usize) -> bool {
        let link = self.number.get(&old).and_then(|&at| self.link_of(at));
        link.is_some_and(|(_, link)| link.kind != LinkKind::Unclear && link.new.contains(&new))
    }

    /// 配到了这一段，而且旧稿那一段在新稿里没有另一份像它的。
    pub fn follows_surely(&self, old: ParagraphId, new: usize) -> bool {
        self.follows(old, new)
            && !self.number.get(&old).is_some_and(|&old| {
                !self.pairing.confirmed(old) && (self.repeated.contains(&old) || self.twin(old))
            })
    }

    /// 旧稿的这一段照建议改完是什么样。重叠的建议取靠后的那一条。
    fn accepted(&self, old: usize) -> Option<String> {
        let text = self.old[old].text;
        let rows = self.proposed.get(&old)?;
        let mut all: Vec<(TextRange, &str)> = rows
            .iter()
            .filter_map(|row| Some((quoted(text, row)?, row.inserted.as_deref()?)))
            .collect();
        all.sort_by_key(|one| (one.0.start, one.0.end));
        let mut out = text.to_string();
        let mut before = u32::MAX;
        for &(range, words) in all.iter().rev() {
            if range.end <= before {
                out = replaced(&out, range, words);
                before = range.start;
            }
        }
        (out != text).then_some(out)
    }

    /// 配对说这一段没了，原处没有冒出认不出来历的新段，别处也找不到像它的字，才说删了。
    /// 短段改得多的，配对当作删一段、添一段，那是改写，不是删。
    fn deleted(&self, old: usize) -> bool {
        if self.new.is_empty() || self.pairing.confirmed(old) {
            return true;
        }
        let mut pairs: HashSet<(char, char)> = bigrams(self.old[old].text).collect();
        if pairs.len() < SHORT && self.strays {
            return false;
        }
        // 照建议改过再挪走、并走的，原来的字剩不下几个：改完的样子也拿去找。
        let done = self.accepted(old);
        let mut size = utf16_len(self.old[old].text);
        if let Some(done) = &done {
            pairs.extend(bigrams(done));
            size = size.min(utf16_len(done).max(2));
        }
        let split = self.surviving.partition_point(|&one| one < old);
        let paired = |one: &usize| self.link_of(*one);
        let before = self.surviving[..split].last().and_then(paired);
        let after = self.surviving.get(split).and_then(paired);
        // 前邻后面、后邻前面两个空当分开看：邻段换过次序时，它们不是同一处。
        let stray = |new: &usize| {
            let link = self.from[*new];
            link.is_none_or(|link| link.old.is_empty())
        };
        // 也可能并进了前后改过的那一段：短段看有没有相同的两字，长段看那一段是不是长出了一截。
        let merged = |link: &Link| {
            let length = |all: &[usize], text: &dyn Fn(usize) -> u32| -> u32 {
                all.iter().map(|&one| text(one)).sum()
            };
            let was = length(&link.old, &|one| utf16_len(self.old[one].text));
            let now = length(&link.new, &|one| utf16_len(self.new[one]));
            let shares = |&new: &usize| bigrams(self.new[new]).any(|pair| pairs.contains(&pair));
            link.kind != LinkKind::Same
                && (now >= was + size.div_ceil(2)
                    || pairs.len() < SHORT && link.new.iter().any(shares))
        };
        let either = before.into_iter().chain(after);
        if either.map(|(_, link)| link).any(merged) {
            return false;
        }
        // 前后邻段可能挪走过：全书哪一段长出了一截、多出来和这一段相同的两个字，也说不准。
        let need = size.div_ceil(2);
        if pairs
            .iter()
            .any(|pair| self.grown.get(pair).is_some_and(|&most| most >= need))
        {
            return false;
        }
        let from = before.map_or(0, |(_, link)| link.new[link.new.len() - 1] + 1);
        let to = after.map_or(self.new.len(), |(_, link)| link.new[0]);
        let mut behind = (from..self.new.len()).take_while(stray);
        let mut ahead = (0..to).rev().take_while(stray);
        if behind.next().is_some() || ahead.next().is_some() {
            return false;
        }
        let shared = shared(&self.changed, &pairs, &[]);
        !(shared >= 2 && shared * 7 >= pairs.len())
    }

    /// 这一处的字可能跑到别处去了，看原位置下不了结论。只管两种建议：只删的和包着原文添字的。
    fn astray(&self, region: &Region, removed: &str, inserted: &str) -> bool {
        let additive = !removed.is_empty() && inserted.contains(removed);
        if !inserted.is_empty() && !additive {
            return false;
        }
        // 段首、段末的字拆出去成了单独一段。
        if self.strayed_beside(region) {
            return true;
        }
        let long = removed.chars().nth(1).is_some();
        inserted.is_empty()
            && long
            && (self.added_holds(removed)
                // 作者自己在来历不明的一段里删过这几个字。
                || self.draft.hunks.iter().any(|hunk| {
                    !hunk.ours
                        && hunk.removed.contains(removed)
                        && hunk.at.is_some_and(|at| self.unplaced(at.paragraph))
                }))
    }

    /// 这一处在那组配对的头上或尾上，新稿里紧挨着的那一段来历不明。
    fn strayed_beside(&self, region: &Region) -> bool {
        let link = &self.pairing.links()[region.link];
        let stray = |new: usize| {
            let link = self.from.get(new).copied().flatten();
            new < self.new.len() && link.is_none_or(|link| link.old.is_empty())
        };
        let first = link.new.first().and_then(|&new| new.checked_sub(1));
        let edge = region.exact.start == 0 || region.exact.end == utf16_len(&region.joined.old);
        edge && (first.is_some_and(stray) || link.new.last().is_some_and(|&new| stray(new + 1)))
    }

    /// 这一段在旧稿或新稿里还有一模一样或很像的一份，现在是哪一份说不清。
    fn twin(&self, old: usize) -> bool {
        if self.pairing.confirmed(old) {
            return false;
        }
        if self.doubled.contains(&old) {
            return true;
        }
        let text = self.old[old].text;
        let Some((_, link)) = self.link_of(old).filter(|_| !text.is_empty()) else {
            return false;
        };
        *self.echoed.borrow_mut().entry(old).or_insert_with(|| {
            if link
                .new
                .iter()
                .any(|&at| self.unplaced_texts.contains(self.new[at]))
            {
                return true;
            }
            let pairs: HashSet<(char, char)> = bigrams(text).collect();
            if link.kind != LinkKind::Same {
                // 配到的是改过的一份：别处还有几乎一样的另一份，原段可能是那一个。
                let needed = (pairs.len() * 2).div_ceil(3).max(2);
                // 配到的这一份里原文一字不差，像是后来抄的，别处像它的就要算数。
                let copied = link.new.iter().any(|&new| self.new[new].contains(text));
                let needed = match copied {
                    true => pairs.len().div_ceil(3).max(2),
                    false => needed,
                };
                return pairs.len() >= 2 && shared(&self.changed, &pairs, &link.new) >= needed;
            }
            // 前后两段都原样、没挪、仍然挨着它：还在原处。
            if !link.moved && self.between(old, link.new[0]) {
                return false;
            }
            // 原样配上的这一份可能是后来又写的，改过的原段在别处。
            resembled(&self.changed, text)
                // 几个字的短段改一个字就没有相同的两字了。
                || pairs.len() <= 2 && link.moved && self.strays
                || pairs.is_empty() && self.added.iter().any(|&new| self.new[new].contains(text))
        })
    }

    /// 旧稿前后两段都原样没挪，在新稿里还是紧挨着 `new` 的前后两段。全书头一段、末一段
    /// 另一边要正好也是新稿的头尾。
    fn between(&self, old: usize, new: usize) -> bool {
        let still = |old: usize, new: usize| {
            self.link_of(old).is_some_and(|(_, link)| {
                link.kind == LinkKind::Same && !link.moved && link.new == [new]
            })
        };
        let before = match old.checked_sub(1) {
            Some(one) => new > 0 && still(one, new - 1),
            None => new == 0,
        };
        let after = match old + 1 < self.old.len() {
            true => still(old + 1, new + 1),
            false => new + 1 == self.new.len(),
        };
        before && after
    }

    /// 添出来的新段里有没有这几个字。
    fn added_holds(&self, words: &str) -> bool {
        let holds = |at: &usize| self.added.contains(at) && self.new[*at].contains(words);
        let rarest = bigrams(words)
            .map(|pair| self.changed.get(&pair).map_or(&[][..], |list| list))
            .min_by_key(|list| list.len());
        match rarest {
            Some(list) => list.iter().any(holds),
            None => self.added.iter().any(holds),
        }
    }

    fn joined(&self, at: usize, link: &Link) -> Rc<Joined> {
        let mut kept = self.joined.borrow_mut();
        let found = kept.entry(at).or_insert_with(|| {
            let old: String = link.old.iter().map(|&one| self.old[one].text).collect();
            let new: String = link.new.iter().map(|&one| self.new[one]).collect();
            let edits = if old == new {
                Vec::new()
            } else {
                diff(&old, &new)
            };
            Rc::new(Joined { old, new, edits })
        });
        found.clone()
    }

    /// 新稿连起来的文字里的一处，在哪一段。跨段的没有。
    fn within(&self, link: &Link, range: TextRange) -> Option<At> {
        let mut start = 0;
        for &paragraph in &link.new {
            let end = start + utf16_len(self.new[paragraph]);
            if start <= range.start && range.end <= end {
                let range = TextRange::new(range.start - start, range.end - start);
                return Some(At { paragraph, range });
            }
            start = end;
        }
        None
    }

    fn region(&self, old: usize, range: TextRange) -> Spot {
        let Some((number, link)) = self.link_of(old).filter(|_| !self.twin(old)) else {
            return Spot::Unsure;
        };
        match link.kind {
            LinkKind::Removed if self.deleted(old) => return Spot::Gone,
            LinkKind::Removed => return Spot::Unsure,
            LinkKind::Unclear | LinkKind::Added => return Spot::Unsure,
            _ => {}
        }
        let joined = self.joined(number, link);
        let ahead: u32 = link
            .old
            .iter()
            .take_while(|&&one| one != old)
            .map(|&one| utf16_len(self.old[one].text))
            .sum();
        let exact = TextRange::new(range.start + ahead, range.end + ahead);
        let (mut start, mut end) = (exact.start, exact.end);
        let (mut before, mut inside) = (0_i64, 0_i64);
        let length = |one: TextRange| i64::from(one.end) - i64::from(one.start);
        for edit in &joined.edits {
            let grew = length(edit.new) - length(edit.old);
            if edit.old.end < exact.start {
                before += grew;
            } else if edit.old.start <= exact.end {
                start = start.min(edit.old.start);
                end = end.max(edit.old.end);
                inside += grew;
            }
        }
        let moved = |at: u32, by: i64| u32::try_from(i64::from(at) + by).unwrap_or(0);
        let found = TextRange::new(moved(start, before), moved(end, before + inside));
        let Some(at) = self.within(link, found) else {
            return Spot::Unsure;
        };
        Spot::Found(Box::new(Region {
            old: TextRange::new(start, end),
            exact,
            now: cut(&joined.new, found).to_string(),
            at,
            found,
            link: number,
            joined,
        }))
    }

    /// 引文原样还在、而且说得清是哪一处时的新位置。
    fn still(&self, old: usize, range: TextRange) -> Option<At> {
        if self.twin(old) {
            return None;
        }
        let (paragraph, range) = self.pairing.locate(old, range).ok()??;
        Some(At { paragraph, range })
    }

    /// 一处旧字带到新稿，连带现在的字。
    fn place(&self, span: &Span, anchor: Option<At>) -> (Place, Option<String>) {
        let lost = (Place::Relocate { near: None }, None);
        let Some(&old) = self.number.get(&span.paragraph) else {
            return lost;
        };
        if span.range.slice(self.old[old].text).ok() != Some(&span.quote) {
            return lost;
        }
        // 段落有多份时，须有独立对回的批注锚点恰好圈住引文，且与段落配对给的位置一致。
        // 锚点本身不能替代段落配对。
        if !self.pairing.confirmed(old) && (self.repeated.contains(&old) || self.twin(old)) {
            if let Some(at) = anchor
                && !span.quote.is_empty()
                && self.pairing.locate(old, span.range).ok().flatten()
                    == Some((at.paragraph, at.range))
                && at.range.slice(self.new[at.paragraph]).ok() == Some(&span.quote)
            {
                return (Place::Kept(at), Some(span.quote.clone()));
            }
            return lost;
        }
        // 单段改写后连引文字面都不在，locate 不可能给出原样位置。
        // 仍走 region 计算改写范围；拆并段和有多个候选的段保留原定位流程。
        let absent = self.link_of(old).is_some_and(|(_, link)| {
            link.kind == LinkKind::Edited
                && link.new.len() == 1
                && !self.new[link.new[0]].contains(&span.quote)
        });
        if !absent && let Some(at) = self.still(old, span.range) {
            return (Place::Kept(at), Some(span.quote.clone()));
        }
        match self.region(old, span.range) {
            Spot::Gone => (Place::Gone, None),
            Spot::Unsure => lost,
            // 字没有变，却说不清是哪一处：不自己挑。
            Spot::Found(region) if region.now == span.quote => lost,
            Spot::Found(region) => {
                let near = Some(region.at);
                (Place::Relocate { near }, Some(region.now))
            }
        }
    }

    /// 账上的一条建议在它那一组配对连起来的旧文字里占哪里。
    fn site(&self, row: &Row) -> Option<(usize, TextRange)> {
        let &old = self.number.get(&row.paragraph)?;
        let range = quoted(self.old[old].text, row)?;
        let (number, link) = self.link_of(old)?;
        let ahead: u32 = link
            .old
            .iter()
            .take_while(|&&one| one != old)
            .map(|&one| utf16_len(self.old[one].text))
            .sum();
        let range = TextRange::new(range.start + ahead, range.end + ahead);
        Some((number, range))
    }

    fn sites(&self, suggestions: &[(MarkId, Vec<&Row>)]) -> Sites {
        let mut groups = Sites::new();
        for (at, (_, rows)) in suggestions.iter().enumerate() {
            if let Some((number, range)) = self.site(rows[rows.len() - 1]) {
                groups.entry(number).or_default().push((range, at));
            }
        }
        for sites in groups.values_mut() {
            sites.sort_by_key(|(range, at)| (range.start, range.end, *at));
        }
        groups
    }

    /// 只照改、没改别的字时，每一处点了哪一边：整组文字和“各处或原样或照改”的拼法逐字对。
    /// 不靠逐字比对去猜边界，换上的字和旁边的字一样也认得。
    fn parsed(&self, suggestions: &[(MarkId, Vec<&Row>)], groups: &Sites) -> Vec<Option<Parsed>> {
        let mut out = vec![None; suggestions.len()];
        for (&number, sites) in groups {
            let link = &self.pairing.links()[number];
            if link.new.is_empty() || link.kind == LinkKind::Unclear {
                continue;
            }
            if sites.windows(2).any(|two| two[1].0.start < two[0].0.end) {
                continue;
            }
            let joined = self.joined(number, link);
            let each: Vec<(TextRange, &str)> = sites
                .iter()
                .map(|&(range, at)| {
                    let row = suggestions[at].1[suggestions[at].1.len() - 1];
                    (range, row.inserted.as_deref().unwrap_or_default())
                })
                .collect();
            if let Some(found) = parse(&joined.old, &joined.new, &each, true) {
                for (&(_, at), one) in sites.iter().zip(found) {
                    out[at] = Some(one);
                }
                continue;
            }
            let mut disputed = HashSet::new();
            let mut record = |start: usize, found: Vec<Parsed>| {
                let batch = &sites[start..start + found.len()];
                let valid = !batch.iter().any(|(r, _)| r.start == r.end)
                    || match (found[0].at, found[found.len() - 1].at) {
                        (Some(first), Some(last)) if first.start <= last.end => same_local_site(
                            &joined,
                            TextRange::new(batch[0].0.start, batch[batch.len() - 1].0.end),
                            TextRange::new(first.start, last.end),
                        ),
                        _ => false,
                    };
                for (&(range, i), one) in batch.iter().zip(found) {
                    if range.start == range.end && !valid {
                        disputed.insert(i);
                    }
                    out[i] = Some(one);
                }
            };
            let mut start = 0;
            while start < each.len() {
                let mut end = start + 1;
                while end < each.len() && each[end].0.start <= each[end - 1].0.end + CLUSTER {
                    end += 1;
                }
                // 单独的一处仍照下面的逐字比对看：它认得出几处一样的字删了哪一处说不清。
                // 只加字的建议单独一处也拼：没有原字可认，逐字比对分不清添的和旁边的。
                let added = cut(&joined.old, each[start].0).is_empty();
                if end - start > 1 || added {
                    if let Some(found) = parse_near(&joined.old, &joined.new, &each[start..end]) {
                        record(start, found);
                    } else {
                        // 旁边那一处被作者另改了：加字的这一处两头原样的，单独拼。
                        for nth in start..end {
                            if cut(&joined.old, each[nth].0).is_empty()
                                && let Some(found) =
                                    parse_near(&joined.old, &joined.new, &each[nth..=nth])
                            {
                                record(nth, found);
                            }
                        }
                    }
                }
                start = end;
            }
            // 先保留所有争用关系，再撤销证据不足的位置。不能因为一个候选
            // 定位失败，就把同一批新字交给与它重叠的另一个候选。
            disputed.extend(overlapping(sites.iter().filter_map(|&(_, i)| {
                let range = out[i].as_ref()?.at?;
                Some((self.within(link, range)?, i))
            })));
            for &(range, i) in sites {
                if range.start == range.end
                    && let Some(one) = &mut out[i]
                    && let Some(at) = one.at
                    && let Some(row) = suggestions[i].1.last()
                    && (disputed.contains(&i) || rival_insertion(row, &joined.new, at))
                {
                    // 保留有歧义的拼法，不能退回单一批注再认一次。
                    one.at = None;
                }
            }
        }
        out
    }

    /// 现在这一处左右冒出了紧挨着的另一条建议换上的字：看到的可能是它的，不是这一条的。
    fn borrowed(&self, region: &Region, neighbours: &[&str]) -> bool {
        let reach = utf16_len(&region.now) + 2;
        neighbours.iter().any(|words| {
            let long = words.chars().nth(1).is_some();
            let reach = reach + utf16_len(words);
            let near = |text: &str, range: TextRange| {
                let from = range.start.saturating_sub(reach);
                let to = (range.end + reach).min(utf16_len(text));
                let beside = TextRange::new(from, to).expand(text);
                beside.is_ok_and(|one| cut(text, one).contains(words))
            };
            match long {
                true => {
                    region.now.contains(words)
                        || near(&region.joined.new, region.found)
                            && !near(&region.joined.old, region.exact)
                }
                // 一个字的到处都是：现在那几个字正好是它才算。
                false => region.now == *words,
            }
        })
    }

    /// 同段的完整批注范围还要与旧稿插入点独立吻合。先反向去掉圈内文字，
    /// 整段还原，或逐字差异恰好是这处插入且两边唯一拼回，才可认领。
    fn insertion(&self, row: &Row, region: &Region, at: At, neighbours: &[&str]) -> Option<Answer> {
        let proposal = row.inserted.as_deref()?;
        let link = &self.pairing.links()[region.link];
        if proposal.is_empty()
            || link.old.len() != 1
            || link.new.as_slice() != [at.paragraph]
            || region.joined.old.is_empty()
            || !self.follows_surely(row.paragraph, at.paragraph)
        {
            return None;
        }
        let old = &region.joined.old;
        let new = &region.joined.new;
        let now = at.range.slice(new).ok()?;
        if !now.is_empty() && neighbours.iter().any(|word| now.contains(word)) {
            return None;
        }
        let exact = at.range.start == region.exact.start && replaced(new, at.range, "") == *old;
        if !exact {
            if region.old != region.exact || region.at != at {
                return None;
            }
            // 旁边也改了字时，两边各取仍然连续相同的部分。不能跨过
            // 不同的字再找相似片段，段首段尾则须仍是同一边界。
            let head = cut(new, TextRange::new(0, at.range.start));
            let tail = &new[head.len() + now.len()..];
            let left = common_bytes(row.before.chars().rev(), head.chars().rev());
            let right = common_bytes(row.after.chars(), tail.chars());
            if left == 0 && !(row.before.is_empty() && head.is_empty())
                || right == 0 && !(row.after.is_empty() && tail.is_empty())
            {
                return None;
            }
            let before = &head[head.len() - left..];
            let after = &tail[..right];
            let unique =
                |text: &str, words: &str| matches!(find_quote(text, words), QuoteMatch::Once(_));
            let original = format!("{before}{after}");
            if !unique(old, &original)
                || !unique(new, &format!("{before}{now}{after}"))
                || !now.is_empty() && new.contains(&original)
                || now != proposal && new.contains(&format!("{before}{proposal}{after}"))
            {
                return None;
            }
        }
        if now.is_empty() {
            Some(Answer::Kept)
        } else if now == proposal {
            Some(Answer::Done)
        } else if now.contains(proposal) {
            None
        } else {
            Some(Answer::Other {
                was: String::new(),
                suggested: proposal.to_owned(),
                now: now.to_owned(),
            })
        }
    }

    /// 没有原样修订的一条建议，看新稿那个位置的字。`neighbours` 是挨着它的建议换上的字。
    fn answer(
        &self,
        row: &Row,
        parsed: Option<&Parsed>,
        neighbours: &[&str],
        anchor: Option<At>,
    ) -> (Answer, Option<At>) {
        let unsure = (Answer::Unsure, None);
        let Some(&old) = self.number.get(&row.paragraph) else {
            return unsure;
        };
        let text = self.old[old].text;
        let Some(range) = quoted(text, row) else {
            return unsure;
        };
        let removed = row.removed.as_deref().unwrap_or_default();
        let inserted = row.inserted.as_deref().unwrap_or_default();
        if removed.is_empty() && (text.is_empty() || parsed.is_some_and(|p| p.at.is_none())) {
            return unsure;
        }
        let region = match self.region(old, range) {
            Spot::Gone => return (Answer::Gone, None),
            Spot::Unsure => return unsure,
            Spot::Found(region) => region,
        };
        // 段首、段末加的字拆出去成了单独一段。
        if removed.is_empty()
            && (self.strayed_beside(&region)
                || inserted.chars().nth(1).is_some() && self.added_holds(inserted))
        {
            return unsure;
        }
        if removed != inserted && self.astray(&region, removed, inserted) {
            return unsure;
        }
        if removed.is_empty()
            && parsed.is_none()
            && let Some(at) = anchor
            && let Some(answer) = self.insertion(row, &region, at, neighbours)
        {
            return (answer, Some(at));
        }
        if let Some(parsed) = parsed
            && removed != inserted
        {
            let link = &self.pairing.links()[region.link];
            let at = parsed.at.and_then(|at| self.within(link, at));
            let at = Some(at.unwrap_or(region.at));
            return match (parsed.kept, parsed.done) {
                (true, false) => (Answer::Kept, at),
                (false, true) => (Answer::Done, at),
                _ => unsure,
            };
        }
        // 只加字的建议没有原字可认，拼不出是哪一边的不猜。
        if removed.is_empty() {
            return unsure;
        }
        let joined = &region.joined;
        let done = replaced(&joined.old, region.exact, inserted);
        let head = utf16_len(cut(&joined.old, TextRange::new(0, region.old.start)));
        let tail = utf16_len(&joined.old) - region.old.end;
        // 整段正好等于照改后的样子，或者那一块正好等于。
        let block = TextRange::new(head, utf16_len(&done).saturating_sub(tail));
        let near = |words: &str, context: usize| spelled(&region, words, context);
        // 走到这里的都有别的改动。添字的建议这时“照改了”“没有改”都可能是看错。
        let blur = blurred(&region, removed, inserted);
        if removed != inserted {
            // 那一块等于照改后的样子，还要前后紧挨着的字也在：比对可能只取到改动的一角。
            if joined.new == done || region.now == cut(&done, block) && near(inserted, 2) {
                return match blur {
                    true => unsure,
                    false => (Answer::Done, Some(region.at)),
                };
            }
        }
        // 逐字比对只取一种切法。照改后的拼法在这里也成立的，不能说没有改、另改。
        if removed != inserted && near(inserted, 4) {
            return match blur || near(removed, 4) {
                true => unsure,
                false => (Answer::Done, Some(region.at)),
            };
        }
        // 紧挨着打了别的字，引文本身没动，也是没有改；建议本身是在原文上添字的不算。
        let beside = !removed.is_empty()
            && !inserted.contains(removed)
            && joined.edits.iter().all(|edit| {
                let outside =
                    edit.old.end < region.exact.start || edit.old.start > region.exact.end;
                let at_an_end = edit.old.is_empty()
                    && (edit.old.start == region.exact.start || edit.old.start == region.exact.end);
                outside || at_an_end && !cut(&joined.new, edit.new).contains(inserted)
            });
        if (region.now == removed || beside)
            && let Some(at) = self.still(old, range)
        {
            // 两边只看一个字时照改后的写法也在（换上的字包着原文），或者这里冒出了旧稿里没有的
            // 整个建议：说不清。
            let grown = !removed.is_empty()
                && inserted.contains(removed)
                && removed != inserted
                && cut(
                    &joined.new,
                    TextRange::new(region.found.start, utf16_len(&joined.new)),
                )
                .starts_with(inserted)
                && !cut(
                    &joined.old,
                    TextRange::new(region.exact.start, utf16_len(&joined.old)),
                )
                .starts_with(inserted);
            return match blur
                || grown
                || removed != inserted && near(inserted, 1)
                || self.borrowed(&region, neighbours)
            {
                true => unsure,
                false => (Answer::Kept, Some(at)),
            };
        }
        if region.now == cut(&joined.old, region.old) {
            return unsure;
        }
        // 建议的字还在旁边（多打了别的字），或者跟着拆段到了别的新段：说不成是另改。
        let elsewhere = |words: &str| {
            !words.is_empty() && (region.now.contains(words) || self.added_holds(words))
        };
        if elsewhere(inserted) || elsewhere(removed) {
            return unsure;
        }
        // 整个的建议或原文还在现在那几个字的左右，多半是比对切错了地方。
        let around = |words: &str| {
            let reach = utf16_len(words) + utf16_len(&region.now) + 2;
            let from = region.found.start.saturating_sub(reach);
            let to = (region.found.end + reach).min(utf16_len(&region.joined.new));
            let beside = TextRange::new(from, to).expand(&region.joined.new);
            words.chars().nth(1).is_some()
                && beside.is_ok_and(|one| cut(&region.joined.new, one).contains(words))
        };
        if region.now == inserted
            || region.now == removed
            || near(inserted, 1)
            || around(inserted)
            // 要删的几个字还在左右，说不成另改。
            || inserted.is_empty() && around(removed)
        {
            return unsure;
        }
        // 整个的建议或原文是新冒出来的，或者在紧挨着的那一段里：多半是切错了地方。
        let link = &self.pairing.links()[region.link];
        let beside = [
            link.new.first().and_then(|&new| new.checked_sub(1)),
            link.new.last().map(|&new| new + 1),
        ];
        let turned_up = |words: &str| {
            words.chars().nth(1).is_some()
                && (joined.new.contains(words) && !joined.old.contains(words)
                    || region.now.is_empty()
                        && beside
                            .into_iter()
                            .flatten()
                            .any(|new| self.new.get(new).is_some_and(|text| text.contains(words))))
        };
        if turned_up(inserted) || turned_up(removed) || self.borrowed(&region, neighbours) {
            return unsure;
        }
        let other = Answer::Other {
            was: removed.to_string(),
            suggested: inserted.to_string(),
            now: region.now,
        };
        (other, Some(region.at))
    }

    /// 每条建议挨着的别的建议换上的字。
    fn neighbours(suggestions: &[(MarkId, Vec<&'a Row>)], groups: &Sites) -> Vec<Vec<&'a str>> {
        let mut out = vec![Vec::new(); suggestions.len()];
        let words = |at: usize| {
            let row: &'a Row = suggestions[at].1[suggestions[at].1.len() - 1];
            row.inserted.as_deref().unwrap_or_default()
        };
        for sites in groups.values() {
            for two in sites.windows(2) {
                let ((one, a), (other, b)) = (two[0], two[1]);
                if other.start <= one.end + CLUSTER {
                    for (mine, theirs) in [(a, b), (b, a)] {
                        if !words(theirs).is_empty() {
                            out[mine].push(words(theirs));
                        }
                    }
                }
            }
        }
        out
    }

    /// 账上的建议，一条标记一项。
    fn suggestions(&self) -> Vec<(MarkId, Vec<&'a Row>)> {
        let mut places = HashMap::new();
        let mut all: Vec<(MarkId, Vec<&Row>)> = Vec::new();
        for row in self.draft.ledger {
            let Some(mark) = row.mark else { continue };
            if row.reply.is_some() || row.removed.is_none() && row.inserted.is_none() {
                continue;
            }
            let at = *places.entry(mark).or_insert_with(|| {
                all.push((mark, Vec::new()));
                all.len() - 1
            });
            all[at].1.push(row);
        }
        all
    }

    /// 我们的修订各是哪一条建议的。按配上的段、再按前后文挑，两边都只有对方一个的才认。
    fn assign(&self, suggestions: &[(MarkId, Vec<&Row>)]) -> Assigned {
        let mut by_words: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
        for (at, (_, rows)) in suggestions.iter().enumerate() {
            for row in rows {
                let key = (
                    row.removed.as_deref().unwrap_or_default(),
                    row.inserted.as_deref().unwrap_or_default(),
                );
                let list = by_words.entry(key).or_default();
                if list.last() != Some(&at) {
                    list.push(at);
                }
            }
        }
        let hunks = &self.draft.hunks;
        let fits = |hunk: &Hunk, suggestion: usize, context: bool| {
            let Some(at) = hunk.at else { return false };
            suggestions[suggestion].1.iter().any(|row| {
                self.follows(row.paragraph, at.paragraph) && (!context || self.context(row, at))
            })
        };
        let mut mark = vec![None; hunks.len()];
        let mut taken = vec![false; suggestions.len()];
        let all: Vec<&[usize]> = hunks
            .iter()
            .map(|hunk| {
                let key = (hunk.removed.as_str(), hunk.inserted.as_str());
                let found = by_words.get(&key).filter(|_| hunk.suggested);
                found.map_or(&[][..], |one| one)
            })
            .collect();
        // 作者在建议换上的字上改过的，是哪一条排新稿时就认定了。
        for (at, hunk) in hunks.iter().enumerate() {
            let Some((wanted, _)) = &hunk.modified else {
                continue;
            };
            if let Some(one) = suggestions.iter().position(|one| one.0 == *wanted) {
                mark[at] = Some(one);
                taken[one] = true;
            }
        }
        // 账上只有一条这样改的、稿子里也只有一处的，段落说不清也认得。
        for round in 0..3 {
            let mut candidates: Vec<Vec<usize>> = vec![Vec::new(); hunks.len()];
            let mut claims = vec![0; suggestions.len()];
            for (at, hunk) in hunks.iter().enumerate() {
                if mark[at].is_some() {
                    continue;
                }
                for &one in all[at] {
                    let fit = match round {
                        0 => fits(hunk, one, false),
                        1 => fits(hunk, one, true),
                        // 一字不差的两段里，段落说不清就不认。
                        _ => {
                            // 这一段明摆着是另一段旧文字的，也不认。
                            let other = hunk.at.is_some_and(|at| {
                                let link = self.from[at.paragraph];
                                link.is_some_and(|one| !one.old.is_empty())
                                    && !fits(hunk, one, false)
                            });
                            let rows = suggestions[one].1.iter();
                            let mut old = rows.filter_map(|row| self.number.get(&row.paragraph));
                            all[at].len() == 1
                                && !other
                                && !old.any(|old| self.doubled.contains(old))
                        }
                    };
                    if fit {
                        candidates[at].push(one);
                        claims[one] += 1;
                    }
                }
            }
            for (at, found) in candidates.iter().enumerate() {
                if let [one] = found[..]
                    && claims[one] == 1
                    && !taken[one]
                {
                    mark[at] = Some(one);
                    taken[one] = true;
                }
            }
        }
        // 分不清的几条建议都说不准。
        let mut doubtful = vec![false; suggestions.len()];
        for (at, found) in all.iter().enumerate() {
            if mark[at].is_none() {
                for &one in found.iter().filter(|&&one| !taken[one]) {
                    doubtful[one] = true;
                }
            }
        }
        // 换过署名的：字还挂着，却没有别的证据说是哪一条没处理。
        for hunk in hunks.iter().filter(|hunk| hunk.renamed || hunk.echo) {
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            for &one in by_words.get(&key).into_iter().flatten() {
                doubtful[one] = true;
            }
        }
        // 原样的修订还在、位置却对不上的：那几条建议不能说成别的。
        for hunk in hunks.iter().filter(|hunk| hunk.stray) {
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            for &one in by_words.get(&key).into_iter().flatten() {
                // 采纳了正是旧稿的样子，那是编辑直接改的字，和建议无关。
                if !taken[one] && !hunk.at.is_some_and(|at| self.already(at)) {
                    doubtful[one] = true;
                }
            }
        }
        // 分不出是哪一条的一处，也可能是另一条又删又加的只剩了一半。
        for (at, hunk) in hunks.iter().enumerate() {
            let (gone, added) = (hunk.removed.as_str(), hunk.inserted.as_str());
            if !hunk.suggested || mark[at].is_some() || !gone.is_empty() && !added.is_empty() {
                continue;
            }
            for ((_, rows), doubt) in suggestions.iter().zip(&mut doubtful) {
                *doubt |= rows.iter().any(|row| {
                    row.removed.as_deref() == Some(gone) && added.is_empty()
                        || row.inserted.as_deref() == Some(added) && gone.is_empty()
                });
            }
        }
        // 只点了一半的，不能说成别的。
        let half: HashSet<MarkId> = hunks.iter().flat_map(|hunk| &hunk.half).copied().collect();
        for ((mark, _), doubt) in suggestions.iter().zip(&mut doubtful) {
            *doubt |= half.contains(mark);
        }
        Assigned { mark, doubtful }
    }

    /// 说不出来历的一处正是某条建议里的字、又在它那一段附近：那条建议只剩了这一截，也说不准。
    fn doubt_pieces(&self, suggestions: &[(MarkId, Vec<&Row>)], assigned: &mut Assigned) {
        let direct = self.direct();
        for hunk in &self.draft.hunks {
            let Some(at) = hunk.at else { continue };
            let (gone, added) = (hunk.removed.as_str(), hunk.inserted.as_str());
            if !self.strange(hunk, &direct) {
                continue;
            }
            for ((_, rows), doubt) in suggestions.iter().zip(&mut assigned.doubtful) {
                let row = rows[rows.len() - 1];
                let part = |one: &str, all: &Option<String>| {
                    one.chars().nth(1).is_some() && all.as_deref().is_some_and(|x| x.contains(one))
                };
                let near = at.paragraph.saturating_sub(1)..at.paragraph.saturating_add(2);
                // 整整一半的，前后文都变了、段也认不出时也算。
                let half = |one: &str, other: &str, all: &Option<String>| {
                    other.is_empty() && one.chars().nth(1).is_some() && all.as_deref() == Some(one)
                };
                *doubt |= half(gone, added, &row.removed)
                    || half(added, gone, &row.inserted)
                    || (part(gone, &row.removed) || part(added, &row.inserted))
                        && near.into_iter().any(|new| self.follows(row.paragraph, new));
            }
        }
    }

    /// 账上记的前后文在新稿这个位置上还在。
    fn context(&self, row: &Row, at: At) -> bool {
        let text = self.new[at.paragraph];
        let head = cut(text, TextRange::new(0, at.range.start));
        let tail = cut(text, TextRange::new(at.range.end, utf16_len(text)));
        head.ends_with(&row.before) && tail.starts_with(&row.after)
    }

    /// 署名是我们的、账上没有的一处：采纳了正是旧稿的样子，就是编辑直接改的字。
    fn already(&self, at: At) -> bool {
        let text = self.new[at.paragraph];
        let length = utf16_len(text);
        let around = TextRange::new(
            at.range.start.saturating_sub(12),
            at.range.end.saturating_add(12).min(length),
        );
        let Ok(around) = around.expand(text) else {
            return false;
        };
        let around = cut(text, around);
        let link = self.from[at.paragraph];
        link.is_some_and(|link| {
            let old: String = link.old.iter().map(|&one| self.old[one].text).collect();
            old.contains(around)
        })
    }

    /// 已对回的批注锚在哪里。
    fn anchored(&self, comments: &[CommentFate]) -> HashMap<MarkId, At> {
        let mut out = HashMap::new();
        for (fate, at) in comments.iter().zip(&self.draft.anchors) {
            if let (
                CommentFate::Own {
                    mark, reply: None, ..
                },
                Some(at),
            ) = (fate, at)
            {
                out.insert(*mark, *at);
            }
        }
        out
    }

    fn insertion_bounds(
        &self,
        suggestions: &[(MarkId, Vec<&Row>)],
        groups: &Sites,
        comments: &[CommentFate],
        digest: fn(&str) -> Vec<u8>,
        parsed: &[Option<Parsed>],
    ) -> (Vec<Option<At>>, HashSet<MarkId>) {
        if !suggestions.iter().any(|(_, rows)| {
            rows.last()
                .is_some_and(|r| r.removed.as_deref().unwrap_or_default().is_empty())
        }) {
            return (vec![None; suggestions.len()], HashSet::new());
        }
        // 只用独立认出的原批注，不能拿段落位置证明自身。再次核对末次导出账，
        // 避免同一标记早先的批注替后来换过的建议作证。
        let mut bounds = HashMap::new();
        let mut occupied = Vec::new();
        let mut shared = HashSet::new();
        for (i, fate) in comments.iter().enumerate() {
            let CommentFate::Own {
                mark,
                reply: None,
                by,
            } = fate
            else {
                continue;
            };
            let Some(at) = self.draft.anchors[i] else {
                continue;
            };
            occupied.push((at, *mark));
            if self.draft.bounded[i] && matches!(by, By::IdAndText | By::CodeAndText) {
                bounds.insert(*mark, (i, at));
            }
        }
        let mut conflicts = overlapping(occupied.into_iter());
        // 同点拼法必须与每条可信批注一致。共用端点不支持另写的正向认定，
        // 但不能丢掉反证，否则一条的圈字可能被判给另一条。
        for (&number, sites) in groups {
            let link = &self.pairing.links()[number];
            for group in sites.chunk_by(|a, b| a.0 == b.0) {
                if group[0].0.start != group[0].0.end {
                    continue;
                }
                if group.iter().any(|&(_, i)| {
                    let mark = suggestions[i].0;
                    conflicts.contains(&mark)
                        || bounds.get(&mark).is_some_and(|&(_, at)| {
                            parsed[i].as_ref().is_some_and(|p| {
                                p.at.and_then(|r| self.within(link, r)) != Some(at)
                            })
                        })
                }) {
                    conflicts.extend(group.iter().map(|&(_, i)| suggestions[i].0));
                }
            }
        }
        // 两条建议在原稿共用一个端点，不能将旁边那一条的改字当作本条另写。
        for sites in groups.values() {
            for pair in sites.windows(2) {
                if pair[0].0.end >= pair[1].0.start {
                    shared.extend(pair.iter().map(|&(_, i)| suggestions[i].0));
                }
            }
        }
        let mut revisions = HashMap::<usize, Vec<&Hunk>>::new();
        for hunk in &self.draft.hunks {
            if let Some(at) = hunk.at {
                revisions.entry(at.paragraph).or_default().push(hunk);
            }
        }
        let proof = |mark: &MarkId, row: &Row| {
            if !row.removed.as_deref().unwrap_or_default().is_empty() || shared.contains(mark) {
                return None;
            }
            let &(i, at) = bounds.get(mark)?;
            let sent = row.comment.as_ref()?;
            let comment = &self.draft.document.comments[i];
            if digest(&comment.text) != sent.written.digest
                || !(sent.written.same_id(comment)
                    || super::comments::code(&comment.text) == Some(sent.code.as_str()))
            {
                return None;
            }
            for hunk in revisions.get(&at.paragraph).into_iter().flatten() {
                let place = hunk.at?;
                if touches(place, at)
                    && (hunk.ours
                        || hunk.renamed
                        || hunk.suggested
                        || hunk.echo
                        || !hunk.removed.is_empty()
                        || place != at
                        || cut(self.new[at.paragraph], at.range) != hunk.inserted
                        || hunk.revisions.iter().any(|&r| {
                            self.draft.pending_revisions().binary_search(&r).is_ok()
                                || self.draft.document.revisions[r]
                                    .author
                                    .as_deref()
                                    .is_none_or(str::is_empty)
                        }))
                {
                    return None;
                }
            }
            Some(at)
        };
        let proofs = suggestions
            .iter()
            .map(|(mark, rows)| proof(mark, rows.last()?))
            .collect();
        (proofs, conflicts)
    }

    pub fn settle(
        &self,
        held: &[Held],
        comments: &[CommentFate],
        digest: fn(&str) -> Vec<u8>,
    ) -> (Vec<Response>, Vec<RevisionFate>, Vec<Carried>) {
        let suggestions = self.suggestions();
        let mut assigned = self.assign(&suggestions);
        self.doubt_pieces(&suggestions, &mut assigned);
        let mut waiting: HashMap<usize, At> = HashMap::new();
        for (hunk, one) in self.draft.hunks.iter().zip(&assigned.mark) {
            if let (Some(one), true, Some(at)) = (one, hunk.pending, hunk.at) {
                waiting.insert(*one, at);
            }
        }
        let groups = self.sites(&suggestions);
        let parsed = self.parsed(&suggestions, &groups);
        let neighbours = Self::neighbours(&suggestions, &groups);
        let anchored = self.anchored(comments);
        let unknown = self.unknown(!suggestions.is_empty());
        let hunks = &self.draft.hunks;
        let modified: HashMap<MarkId, (&str, At)> = hunks
            .iter()
            .filter_map(|hunk| {
                let (mark, now) = hunk.modified.as_ref()?;
                Some((*mark, (now.as_str(), hunk.at?)))
            })
            .collect();
        let dropped: HashSet<MarkId> = hunks
            .iter()
            .flat_map(|hunk| &hunk.dropped)
            .copied()
            .collect();
        let (proofs, conflicts) =
            self.insertion_bounds(&suggestions, &groups, comments, digest, &parsed);
        let mut responses: Vec<Response> = suggestions
            .iter()
            .enumerate()
            .map(|(at, (mark, rows))| {
                if let Some(&(now, place)) = modified.get(mark) {
                    let row = rows[rows.len() - 1];
                    let text = |one: &Option<String>| one.clone().unwrap_or_default();
                    return Response {
                        mark: *mark,
                        answer: Answer::Other {
                            was: text(&row.removed),
                            suggested: text(&row.inserted),
                            now: now.to_string(),
                        },
                        at: Some(place),
                    };
                }
                let (answer, at) = match waiting.get(&at) {
                    Some(&at) => (Answer::Pending, Some(at)),
                    // 作者连它一起删了：段没了的说原处已删，别的说不准，不说照改。
                    None if dropped.contains(mark) => {
                        let row = rows[rows.len() - 1];
                        match self.answer(row, None, &neighbours[at], None) {
                            (Answer::Gone, _) => (Answer::Gone, None),
                            _ => (Answer::Unsure, None),
                        }
                    }
                    None if conflicts.contains(mark)
                        && rows.last().is_some_and(|r| {
                            r.removed.as_deref().unwrap_or_default().is_empty()
                        }) =>
                    {
                        (Answer::Unsure, None)
                    }
                    None if assigned.doubtful[at] => (Answer::Unsure, None),
                    // 导出过几次的，看最后记的那一行。
                    None => {
                        let row = rows[rows.len() - 1];
                        self.answer(row, parsed[at].as_ref(), &neighbours[at], proofs[at])
                    }
                };
                // 碰着署着我们的名、又说不出来历的修订：不说已照改、另改；字没采纳的，
                // 也不说没有改。
                let strange = at.is_some_and(|at| {
                    let near = unknown.get(&at.paragraph);
                    near.is_some_and(|all| {
                        all.iter().any(|&(one, held_back)| {
                            touches(at, one)
                                && (matches!(answer, Answer::Done | Answer::Other { .. })
                                    || held_back && answer == Answer::Kept)
                        })
                    })
                });
                // 我们的批注认出来锚在另一段：看的不是那一处。
                let elsewhere = answer != Answer::Pending
                    && at.is_some_and(|at| {
                        let anchor = anchored.get(mark);
                        anchor.is_some_and(|one| one.paragraph != at.paragraph)
                    });
                let (answer, at) = match strange || elsewhere {
                    true => (Answer::Unsure, None),
                    false => (answer, at),
                };
                Response {
                    mark: *mark,
                    answer,
                    at,
                }
            })
            .collect();

        // 各自局部拼得通也可能用到同一段新字。只有一份证据时，
        // 撤下与其他回应重合的纯插字判断，保留独立的未处理修订。
        let claims = responses
            .iter()
            .enumerate()
            .filter_map(|(i, r)| Some((r.at?, i)));
        for index in overlapping(claims) {
            let response = &mut responses[index];
            if matches!(response.answer, Answer::Done | Answer::Other { .. })
                && suggestions[index]
                    .1
                    .last()
                    .is_some_and(|row| row.removed.as_deref().unwrap_or_default().is_empty())
            {
                response.answer = Answer::Unsure;
                response.at = None;
            }
        }

        // 原样的修订还在的标记，它那一段就没有删。
        let mut alive: HashMap<MarkId, At> = HashMap::new();
        for response in &responses {
            if let (Answer::Pending, Some(at)) = (&response.answer, response.at) {
                alive.insert(response.mark, at);
            }
        }
        let replaced_by: HashMap<MarkId, usize> = suggestions
            .iter()
            .enumerate()
            .map(|(at, one)| (one.0, at))
            .collect();
        let mut carried = Vec::with_capacity(held.len());
        for one in held {
            let anchor = match one.id {
                HeldId::Mark(mark) => anchored.get(&mark).copied(),
                HeldId::Agreement(_) => None,
            };
            let (mut place, _) = self.place(&one.at, anchor);
            // 标记自己的修订还挂着、批注认出来了，它们在哪一段，标记就该在哪一段。
            if let HeldId::Mark(mark) = one.id
                && let Place::Kept(at) = place
                && let Some(&near) = alive.get(&mark).or_else(|| anchored.get(&mark))
                && (near.paragraph != at.paragraph
                    || near.range.start != near.range.end
                        && (at.range.start < near.range.start || at.range.end > near.range.end))
            {
                place = Place::Relocate { near: Some(near) };
            }
            // 回应说这一处已经换掉了的，别处凑出来的同样几个字不是它。
            if let HeldId::Mark(mark) = one.id
                && let Place::Kept(_) = place
                && let Some(&nth) = replaced_by.get(&mark)
                && let response = &responses[nth]
                && matches!(response.answer, Answer::Done | Answer::Other { .. })
                && suggestions[nth].1.iter().all(|row| {
                    let inserted = row.inserted.as_deref().unwrap_or_default();
                    !inserted.contains(&one.at.quote)
                })
            {
                place = Place::Relocate { near: response.at };
            }
            if let HeldId::Mark(mark) = one.id
                && place == Place::Gone
                && let Some(&near) = alive.get(&mark)
            {
                place = Place::Relocate { near: Some(near) };
            }
            let mut lost = Vec::new();
            for (basis, span) in one.basis.iter().enumerate() {
                let (place, now) = self.place(span, None);
                if !matches!(place, Place::Kept(_)) {
                    lost.push(Lost { basis, place, now });
                }
            }
            carried.push(Carried {
                id: one.id,
                place,
                lost,
            });
        }

        // 每一段上有哪些标记。
        let mut marked: HashMap<usize, Vec<(At, MarkId)>> = HashMap::new();
        for one in &carried {
            let HeldId::Mark(mark) = one.id else { continue };
            let at = match one.place {
                Place::Kept(at) | Place::Relocate { near: Some(at) } => at,
                _ => continue,
            };
            marked.entry(at.paragraph).or_default().push((at, mark));
        }
        let revisions = self.revisions(&suggestions, &assigned, &marked);
        (responses, revisions, carried)
    }

    /// 账上的编辑直接改的字。
    fn direct(&self) -> HashSet<(&'a str, &'a str)> {
        let rows = self.draft.ledger.iter().filter(|row| row.mark.is_none());
        rows.map(|row| {
            (
                row.removed.as_deref().unwrap_or_default(),
                row.inserted.as_deref().unwrap_or_default(),
            )
        })
        .collect()
    }

    /// 署着我们的名、却不是哪一条建议、也不是编辑直接改的字。
    fn strange(&self, hunk: &Hunk, direct: &HashSet<(&str, &str)>) -> bool {
        hunk.ours
            && !hunk.suggested
            && hunk.modified.is_none()
            && hunk.dropped.is_empty()
            && hunk.half.is_empty()
            && !hunk.direct
            && !direct.contains(&(hunk.removed.as_str(), hunk.inserted.as_str()))
            && (hunk.held_back || !hunk.at.is_some_and(|at| self.already(at)))
    }

    /// 那样的几处各在新稿哪里、字采纳了没有。没有建议就不用找。
    fn unknown(&self, wanted: bool) -> HashMap<usize, Vec<(At, bool)>> {
        let mut found: HashMap<usize, Vec<(At, bool)>> = HashMap::new();
        let direct = self.direct();
        for hunk in self.draft.hunks.iter().filter(|_| wanted) {
            if let Some(at) = hunk.at
                && self.strange(hunk, &direct)
            {
                let all = found.entry(at.paragraph).or_default();
                all.push((at, hunk.held_back));
            }
        }
        found
    }

    fn revisions(
        &self,
        suggestions: &[(MarkId, Vec<&Row>)],
        assigned: &Assigned,
        marked: &HashMap<usize, Vec<(At, MarkId)>>,
    ) -> Vec<RevisionFate> {
        let document = self.draft.document;
        let mut hunks: Vec<Vec<usize>> = vec![Vec::new(); document.revisions.len()];
        for (at, hunk) in self.draft.hunks.iter().enumerate() {
            for &revision in &hunk.revisions {
                hunks[revision].push(at);
            }
        }
        let direct = self.direct();
        let one = |revision: usize| {
            let mine = &hunks[revision];
            let at = mine.iter().find_map(|&at| self.draft.hunks[at].at);
            if mine.iter().any(|&at| self.draft.hunks[at].renamed) {
                let why = Why::LooksOurs;
                return RevisionFate::Unsettled { why, at };
            }
            let name = document.revisions[revision].author.as_ref();
            if !name.is_some_and(|name| self.draft.signers.contains(name))
                && !mine.iter().any(|&at| self.draft.hunks[at].confirmed)
            {
                let mut marks = Vec::new();
                for at in mine.iter().filter_map(|&at| self.draft.hunks[at].at) {
                    for &(place, mark) in marked.get(&at.paragraph).into_iter().flatten() {
                        if touches(at, place) && !marks.contains(&mark) {
                            marks.push(mark);
                        }
                    }
                }
                return RevisionFate::Author { marks, at };
            }
            // 合成一处的几条建议都报出来；里面有一截说不清的，整处列为待对回。
            let mut marks: Vec<MarkId> = Vec::new();
            let mut why = None;
            for &nth in mine {
                let hunk = &self.draft.hunks[nth];
                let found = match (assigned.mark[nth], &hunk.half[..]) {
                    (Some(found), _) => Some(suggestions[found].0),
                    (None, &[half]) => Some(half),
                    (None, [_, ..]) => {
                        why = Some(Why::Ambiguous);
                        None
                    }
                    (None, []) => {
                        marks.extend(hunk.dropped.iter().copied());
                        if hunk.suggested {
                            why = Some(Why::Ambiguous);
                        } else if self.strange(hunk, &direct) {
                            why = why.or(Some(Why::LooksOurs));
                        }
                        None
                    }
                };
                if let Some(mark) = found
                    && !marks.contains(&mark)
                {
                    marks.push(mark);
                }
            }
            let Some(why) = why else {
                return RevisionFate::Own { marks };
            };
            RevisionFate::Unsettled { why, at }
        };
        (0..document.revisions.len()).map(one).collect()
    }
}

struct Assigned {
    /// 第几处修订是第几条建议的。
    mark: Vec<Option<usize>>,
    doubtful: Vec<bool>,
}
