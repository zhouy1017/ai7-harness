//! 细查怎么切块。规则照 01 号报告 3.1 节。

use std::{cell::OnceCell, collections::BTreeMap};

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    position::Position,
};
use ai7_text::{TextRange, clusters, fingerprint, sentences, utf16_len};

use super::{
    Chapter, Role, contiguous, count, cut,
    effort::{self, Step},
    position, size,
    tuning::{
        BLOCK_MAX, BLOCK_MIN, BLOCK_NEAR, BLOCK_TARGET, CONTEXT_AFTER, CONTEXT_BEFORE, CONTEXT_HARD,
    },
    whole,
};

/// 长段每隔这么多字记一个位置，取一片时不用从段首数起。
const MARK_EVERY: usize = 64;

/// 一段里按 UTF-16 位置取文字。
struct Marks {
    /// (UTF-16 位置, 字节位置)。
    at: Vec<(u32, usize)>,
    units: u32,
}

impl Marks {
    fn new(text: &str) -> Self {
        let mut at = vec![(0, 0)];
        let mut units = 0;
        for (number, (byte, c)) in text.char_indices().enumerate() {
            if number > 0 && number % MARK_EVERY == 0 {
                at.push((units, byte));
            }
            units += c.len_utf16() as u32;
        }
        effort::note(Step::Walked, at.len() * MARK_EVERY);
        Self { at, units }
    }

    /// 位置超出段末、切开代理对的没有。
    fn byte(&self, text: &str, unit: u32) -> Option<usize> {
        if unit >= self.units {
            return (unit == self.units).then_some(text.len());
        }
        let (mut at, byte) = self.at[self.at.partition_point(|&(one, _)| one <= unit) - 1];
        for (offset, c) in text[byte..].char_indices() {
            effort::note(Step::Walked, 1);
            if at >= unit {
                return (at == unit).then_some(byte + offset);
            }
            at += c.len_utf16() as u32;
        }
        None
    }

    fn slice<'a>(&self, text: &'a str, range: TextRange) -> Option<&'a str> {
        text.get(self.byte(text, range.start)?..self.byte(text, range.end)?)
    }
}

/// 一章的文字，位置表和整段的内容标记各只算一次。
struct Texts<'c, 'a> {
    chapter: &'c Chapter<'a>,
    marks: Vec<OnceCell<Marks>>,
    prints: Vec<OnceCell<u128>>,
}

impl<'c, 'a> Texts<'c, 'a> {
    fn new(chapter: &'c Chapter<'a>) -> Self {
        let many = chapter.paragraphs.len();
        Self {
            chapter,
            marks: (0..many).map(|_| OnceCell::new()).collect(),
            prints: (0..many).map(|_| OnceCell::new()).collect(),
        }
    }

    fn marks(&self, number: usize) -> &Marks {
        self.marks[number].get_or_init(|| Marks::new(self.chapter.paragraphs[number].text))
    }

    /// 取不出来的给空的。
    fn slice(&self, number: usize, at: TextRange) -> &'a str {
        let text = self.chapter.paragraphs[number].text;
        let marks = self.marks(number);
        if at.start == 0 && at.end == marks.units {
            return text;
        }
        marks.slice(text, at).unwrap_or_default()
    }

    fn chars(&self, number: usize, at: TextRange) -> u32 {
        let piece = self.slice(number, at);
        if at.start == 0 {
            count(piece)
        } else {
            size(piece)
        }
    }

    /// 整段的内容标记。
    fn print(&self, number: usize) -> u128 {
        *self.prints[number].get_or_init(|| {
            effort::note(Step::Print, 1);
            fingerprint(self.chapter.paragraphs[number].text)
        })
    }
}

/// 一块自己负责的一片。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Owned {
    pub at: Position,
    /// 整段和这一片的内容标记，下一稿切块时看它变没变。
    pub paragraph_print: u128,
    pub piece_print: u128,
}

/// 一块。`own` 归它负责；`before`、`after` 只读，不在那里报问题，也不算已查。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    pub chapter: Option<ChapterId>,
    pub own: Vec<Owned>,
    pub before: Vec<Position>,
    pub after: Vec<Position>,
    /// 自己负责的字数。是 0 的（只有空段）不用发请求。
    pub chars: u32,
}

/// 一块交回的发现里，归它的是哪几条，丢了几条。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Claimed {
    /// 归这一块的，是传进来的第几条。
    pub kept: Vec<usize>,
    /// 定位在只读部分或者别处的，丢弃并计数。
    pub dropped: u32,
}

impl Block {
    /// 认出这一块的办法：它负责的第一片。
    pub fn key(&self) -> Option<Position> {
        self.own.first().map(|one| one.at)
    }

    /// 发现归它起点所在的块，跨块的引文归起点那一块。`found` 是这一块请求里交回的各处。
    pub fn claim(&self, found: &[Position]) -> Claimed {
        let mut claimed = Claimed::default();
        for (number, one) in found.iter().enumerate() {
            let mine = self.own.iter().any(|piece| {
                piece.at.paragraph == one.paragraph
                    && (piece.at.start..piece.at.end).contains(&one.start)
            });
            if mine {
                claimed.kept.push(number);
            } else {
                claimed.dropped += 1;
            }
        }
        claimed
    }
}

/// 一章里的一片，还没有分到块。
#[derive(Debug, Clone, Copy)]
struct Unit {
    paragraph: usize,
    at: TextRange,
    chars: u32,
}

/// 切块。`old` 是上一稿的块表：有它就按永久段号沿用旧边界，没碰到的块一个字不变。
pub fn chunk(chapters: &[Chapter<'_>], old: &[Block]) -> Vec<Block> {
    let old = Old::new(chapters, old);
    let mut blocks = Vec::new();
    for chapter in chapters {
        let texts = Texts::new(chapter);
        let groups = match reuse(&texts, &old) {
            Some(groups) => groups,
            None => fresh(chapter, &units(&texts)),
        };
        blocks.extend(assemble(&texts, &groups));
    }
    blocks
}

/// 旧块表，不管给的先后，按现在稿件的先后排好。只按永久段号找，不看旧块记的是哪一章。
struct Old<'o> {
    blocks: Vec<&'o Block>,
    /// 每一段在旧表里的各片：(第几块, 那一片)，按在段里的先后。
    pieces: BTreeMap<ParagraphId, Vec<(usize, &'o Owned)>>,
}

impl<'o> Old<'o> {
    fn new(chapters: &[Chapter<'_>], old: &'o [Block]) -> Self {
        let order: BTreeMap<ParagraphId, usize> = chapters
            .iter()
            .flat_map(|chapter| &chapter.paragraphs)
            .enumerate()
            .map(|(number, one)| (one.id, number))
            .collect();
        // 一串排在哪，看它中间那一片在现在的稿子里的位置：挪走一两段带不动它。
        let mut runs = runs(old);
        runs.sort_by_cached_key(|run| {
            let mut at: Vec<(usize, u32)> = run
                .iter()
                .flat_map(|block| &block.own)
                .filter_map(|one| Some((*order.get(&one.at.paragraph)?, one.at.start)))
                .collect();
            at.sort_unstable();
            at.get(at.len() / 2).copied()
        });
        let blocks: Vec<&Block> = runs.into_iter().flatten().collect();
        let mut pieces: BTreeMap<ParagraphId, Vec<(usize, &Owned)>> = BTreeMap::new();
        for (number, block) in blocks.iter().enumerate() {
            for owned in &block.own {
                pieces
                    .entry(owned.at.paragraph)
                    .or_default()
                    .push((number, owned));
            }
        }
        for one in pieces.values_mut() {
            one.sort_by_key(|&(_, owned)| owned.at.start);
        }
        Self { blocks, pieces }
    }
}

/// 旧块记着自己后面紧接着什么（只读后文的头一处），照它连回原来的先后：之后哪一段挪了、
/// 删了都不影响。换了章、缺了块的地方接不上，分成几串。
fn runs(old: &[Block]) -> Vec<Vec<&Block>> {
    // 每一段的各片在哪一块：(起点, 第几块)。
    let mut held: BTreeMap<ParagraphId, Vec<(u32, usize)>> = BTreeMap::new();
    for (number, block) in old.iter().enumerate() {
        for one in &block.own {
            held.entry(one.at.paragraph)
                .or_default()
                .push((one.at.start, number));
        }
    }
    for one in held.values_mut() {
        one.sort_unstable();
    }
    // 每一块后面接的是哪一块：(后一块, 前面的几块)。
    let mut joins: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (number, block) in old.iter().enumerate() {
        let Some(after) = block.after.first() else {
            continue;
        };
        let found = held.get(&after.paragraph).and_then(|pieces| {
            pieces
                .iter()
                .rev()
                .find(|&&(start, _)| start <= after.start)
        });
        if let Some(&(_, next)) = found
            && next != number
        {
            joins.entry(next).or_default().push(number);
        }
    }
    let mut next = vec![None; old.len()];
    let mut followed = vec![false; old.len()];
    for (last, mut before) in joins {
        // 只读后文跳过没有字的块：几块指着同一块时，没有字的那些排在中间。
        before.sort_by_key(|&one| old[one].chars == 0);
        before.push(last);
        for pair in before.windows(2) {
            next[pair[0]] = Some(pair[1]);
            followed[pair[1]] = true;
        }
    }
    let mut taken = vec![false; old.len()];
    let mut runs = Vec::new();
    // 先从没有前一块的起头；剩下的只会出在对不上的旧表里，一块也不能丢。
    let heads = (0..old.len()).filter(|&one| !followed[one]);
    for head in heads.chain(0..old.len()) {
        let mut run = Vec::new();
        let mut at = Some(head);
        while let Some(number) = at.filter(|&number| !taken[number]) {
            taken[number] = true;
            run.push(&old[number]);
            at = next[number];
        }
        if !run.is_empty() {
            runs.push(run);
        }
    }
    runs
}

/// 整章的片。超过上限的段才在句界切。
fn units(texts: &Texts<'_, '_>) -> Vec<Unit> {
    let mut units = Vec::new();
    for (number, paragraph) in texts.chapter.paragraphs.iter().enumerate() {
        for at in cut(paragraph.text, BLOCK_TARGET, BLOCK_MAX) {
            units.push(unit(texts, number, at));
        }
    }
    units
}

fn unit(texts: &Texts<'_, '_>, number: usize, at: TextRange) -> Unit {
    Unit {
        paragraph: number,
        at,
        chars: texts.chars(number, at),
    }
}

/// 从章首起按整段累加。
fn fresh(chapter: &Chapter<'_>, units: &[Unit]) -> Vec<Vec<Unit>> {
    // 场景分隔之后、小标题之前。
    let scene = |end: usize| {
        end < units.len()
            && units[end].paragraph != units[end - 1].paragraph
            && (chapter.paragraphs[units[end - 1].paragraph].role == Role::Divider
                || chapter.paragraphs[units[end].paragraph].role == Role::Heading)
    };
    let mut groups: Vec<Vec<Unit>> = Vec::new();
    let mut start = 0;
    while start < units.len() {
        let mut held = 0;
        // (到哪里为止, 字数)
        let mut ends = Vec::new();
        for (number, one) in units.iter().enumerate().skip(start) {
            held += one.chars;
            if number > start && held > BLOCK_MAX {
                break;
            }
            ends.push((number + 1, held));
        }
        let off = |chars: u32| chars.abs_diff(BLOCK_TARGET);
        // 一样近的取靠后的。
        let nearest = |scenes: bool| {
            ends.iter()
                .rev()
                .filter(|&&(end, chars)| !scenes || (off(chars) <= BLOCK_NEAR && scene(end)))
                .min_by_key(|&&(_, chars)| off(chars))
                .map(|&(end, _)| end)
        };
        let end = nearest(true)
            .or_else(|| nearest(false))
            .expect("至少有一片");
        groups.push(units[start..end].to_vec());
        start = end;
    }
    while groups.len() > 1 && total(groups.last().expect("有两块以上")) < BLOCK_MIN {
        let tail = groups.pop().expect("有两块以上");
        groups.last_mut().expect("还有一块").extend(tail);
    }
    groups
}

fn total(group: &[Unit]) -> u32 {
    group.iter().map(|one| one.chars).sum()
}

/// 照旧块表分。这一章没有一段在旧表里的，返回空。
fn reuse(texts: &Texts<'_, '_>, old: &Old<'_>) -> Option<Vec<Vec<Unit>>> {
    let chapter = texts.chapter;
    let homes: Vec<Option<usize>> = chapter
        .paragraphs
        .iter()
        .map(|one| old.pieces.get(&one.id).map(|pieces| pieces[0].0))
        .collect();
    let stays = in_order(&homes);
    let first = stays.iter().position(|&stay| stay)?;
    let mut current = homes[first].expect("留下的都有旧块");
    let mut groups: Vec<(usize, Vec<Unit>)> = Vec::new();
    for (number, paragraph) in chapter.paragraphs.iter().enumerate() {
        let pieces = match stays[number] {
            true => carry(texts, number, &old.pieces[&paragraph.id]),
            // 新段、挪过位置的段，并进前一段所在的块。
            false => vec![(current, whole(paragraph.text))],
        };
        for (block, at) in pieces {
            current = current.max(block);
            let one = unit(texts, number, at);
            match groups.last_mut() {
                Some((open, group)) if *open == current => group.push(one),
                _ => groups.push((current, vec![one])),
            }
        }
    }
    let mut out = Vec::new();
    for (number, group) in groups {
        let same = same(texts, &group, &old.blocks[number].own);
        // 没碰到的块原样留着；碰过而超过上限的才在块内再切。
        if same || total(&group) <= BLOCK_MAX {
            out.push(group);
        } else {
            let again: Vec<Unit> = group.iter().flat_map(|one| resplit(texts, *one)).collect();
            out.extend(fresh(chapter, &again));
        }
    }
    Some(out)
}

fn resplit(texts: &Texts<'_, '_>, one: Unit) -> Vec<Unit> {
    if one.chars <= BLOCK_MAX {
        return vec![one];
    }
    cut(texts.slice(one.paragraph, one.at), BLOCK_TARGET, BLOCK_MAX)
        .into_iter()
        .map(|at| {
            let at = TextRange::new(one.at.start + at.start, one.at.start + at.end);
            unit(texts, one.paragraph, at)
        })
        .collect()
}

fn same(texts: &Texts<'_, '_>, group: &[Unit], old: &[Owned]) -> bool {
    group.len() == old.len()
        && group.iter().zip(old).all(|(one, was)| {
            texts.chapter.paragraphs[one.paragraph].id == was.at.paragraph
                && one.at == TextRange::new(was.at.start, was.at.end)
                && fingerprint(texts.slice(one.paragraph, one.at)) == was.piece_print
        })
}

/// 旧块号不往回走的最长一串。挪过位置的段不在里面，免得把后面的段一起带走。
fn in_order(homes: &[Option<usize>]) -> Vec<bool> {
    // tails[n] 是长 n+1 的串里结尾块号最小的那一个。
    let mut tails: Vec<(usize, usize)> = Vec::new();
    let mut back = vec![None; homes.len()];
    for (number, home) in homes.iter().enumerate() {
        let Some(home) = *home else { continue };
        let length = tails.partition_point(|&(block, _)| block <= home);
        back[number] = length.checked_sub(1).map(|at| tails[at].1);
        if length == tails.len() {
            tails.push((home, number));
        } else {
            tails[length] = (home, number);
        }
    }
    let mut stays = vec![false; homes.len()];
    let mut at = tails.last().map(|&(_, number)| number);
    while let Some(number) = at {
        stays[number] = true;
        at = back[number];
    }
    stays
}

/// 一段在旧表里的各片换到现在的文字上：(旧块号, 现在的区间)，首尾相接盖满整段。
/// 旧表缺了片、盖不满这一段的，整段当改过，超长了重切。
fn carry(
    texts: &Texts<'_, '_>,
    number: usize,
    pieces: &[(usize, &Owned)],
) -> Vec<(usize, TextRange)> {
    let text = texts.chapter.paragraphs[number].text;
    let joined = pieces[0].1.at.start == 0
        && pieces
            .windows(2)
            .all(|pair| pair[0].1.at.end == pair[1].1.at.start);
    if pieces.len() == 1 || !joined {
        return vec![(pieces[0].0, whole(text))];
    }
    let was = |piece: &Owned| TextRange::new(piece.at.start, piece.at.end);
    let then = pieces.last().expect("至少两片").1.at.end;
    let now = utf16_len(text);
    if pieces[0].1.paragraph_print == texts.print(number) {
        // 文字没改，片却到不了段尾：后面缺了。
        return if then == now {
            pieces
                .iter()
                .map(|&(block, one)| (block, was(one)))
                .collect()
        } else {
            vec![(pieces[0].0, whole(text))]
        };
    }
    // 切过的长段改了：从两头认出没改的片，中间的归改到的第一块。
    let fits = |at: TextRange, piece: &Owned| {
        at.end <= now && fingerprint(texts.slice(number, at)) == piece.piece_print
    };
    let mut front = Vec::new();
    let mut from = 0;
    for &(block, piece) in pieces {
        if !fits(was(piece), piece) {
            break;
        }
        front.push((block, was(piece)));
        from = piece.at.end;
    }
    let mut back = Vec::new();
    let mut to = now;
    for &(block, piece) in pieces[front.len()..].iter().rev() {
        let (Some(start), Some(end)) = (
            (piece.at.start + now).checked_sub(then),
            (piece.at.end + now).checked_sub(then),
        ) else {
            break;
        };
        let at = TextRange::new(start, end);
        if start < from || !fits(at, piece) {
            break;
        }
        back.push((block, at));
        to = start;
    }
    back.reverse();
    let changed = front.len()..pieces.len() - back.len();
    if from < to {
        if !changed.is_empty() {
            front.push((pieces[changed.start].0, TextRange::new(from, to)));
        } else if let Some(last) = front.last_mut() {
            last.1.end = to;
        } else if let Some(first) = back.first_mut() {
            first.1.start = from;
        }
    }
    front.extend(back);
    if front.is_empty() {
        front.push((pieces[0].0, whole(text)));
    }
    front
}

/// 分好的各组写成块，配上只读的前后文。
fn assemble(texts: &Texts<'_, '_>, groups: &[Vec<Unit>]) -> Vec<Block> {
    let chapter = texts.chapter;
    let all: Vec<Unit> = groups.iter().flatten().copied().collect();
    let mut start = 0;
    let mut blocks = Vec::new();
    for group in groups {
        let end = start + group.len();
        let own = group
            .iter()
            .map(|one| Owned {
                at: position(chapter.paragraphs[one.paragraph].id, one.at),
                paragraph_print: texts.print(one.paragraph),
                piece_print: fingerprint(texts.slice(one.paragraph, one.at)),
            })
            .collect();
        let mut before = around(texts, all[..start].iter().rev(), CONTEXT_BEFORE, true);
        before.reverse();
        blocks.push(Block {
            chapter: chapter.id,
            own,
            before,
            after: around(texts, all[end..].iter(), CONTEXT_AFTER, false),
            chars: total(group),
        });
        start = end;
    }
    blocks
}

/// 从贴着本块的那一头起取只读文字，凑到约定字数为止。取整段；单段太长只取贴边的几句，
/// 一句就超过硬上限的只取贴边的那一截。
fn around<'u>(
    texts: &Texts<'_, '_>,
    units: impl Iterator<Item = &'u Unit>,
    want: u32,
    backwards: bool,
) -> Vec<Position> {
    let most = want * CONTEXT_HARD;
    let mut taken = Vec::new();
    let mut held = 0;
    for one in units {
        if held >= want {
            break;
        }
        if one.chars == 0 {
            continue;
        }
        let mut at = one.at;
        if one.chars > want {
            let mut cuts = sentences(texts.slice(one.paragraph, at));
            if backwards {
                cuts.reverse();
            }
            let mut edge: Option<TextRange> = None;
            for cut in cuts {
                if held >= want {
                    break;
                }
                let mut cut = TextRange::new(one.at.start + cut.start, one.at.start + cut.end);
                if held + texts.chars(one.paragraph, cut) > most {
                    let words = texts.slice(one.paragraph, cut);
                    let end = clip(words, most - held, backwards);
                    cut = TextRange::new(cut.start + end.start, cut.start + end.end);
                }
                held += texts.chars(one.paragraph, cut);
                edge = Some(match edge {
                    None => cut,
                    Some(edge) => TextRange::new(edge.start.min(cut.start), edge.end.max(cut.end)),
                });
            }
            at = edge.expect("有字就有句子");
        } else {
            held += one.chars;
        }
        taken.push(position(texts.chapter.paragraphs[one.paragraph].id, at));
    }
    taken
}

/// 一句里靠头或靠尾、不超过 `most` 字的一截，不切开一个完整的字。
fn clip(text: &str, most: u32, tail: bool) -> TextRange {
    let mut all: Vec<(TextRange, &str)> = contiguous(text, clusters(text)).collect();
    if tail {
        all.reverse();
    }
    let edge = if tail { utf16_len(text) } else { 0 };
    let mut at = TextRange::new(edge, edge);
    let mut held = 0;
    for (one, words) in all {
        held += size(words);
        if held > most {
            break;
        }
        at = TextRange::new(at.start.min(one.start), at.end.max(one.end));
    }
    at
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_longest_run_of_old_block_numbers_stays() {
        let homes = [Some(0), Some(2), Some(0), None, Some(1), Some(1), Some(2)];
        assert_eq!(
            in_order(&homes),
            [true, false, true, false, true, true, true]
        );
        assert_eq!(in_order(&[None, None]), [false, false]);
    }
}
