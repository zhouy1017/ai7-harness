//! 细查怎么切块。规则照 01 号报告 3.1 节。

use std::collections::BTreeMap;

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    position::Position,
};
use ai7_text::{TextRange, fingerprint, sentences, utf16_len};

use super::{
    Chapter, Paragraph, Role, cut, piece_chars, position,
    tuning::{BLOCK_MAX, BLOCK_MIN, BLOCK_NEAR, BLOCK_TARGET, CONTEXT_AFTER, CONTEXT_BEFORE},
    whole,
};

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
    let mut blocks = Vec::new();
    for chapter in chapters {
        let groups = match reuse(chapter, old) {
            Some(groups) => groups,
            None => fresh(chapter, &units(chapter)),
        };
        blocks.extend(assemble(chapter, &groups));
    }
    blocks
}

/// 整章的片。超过上限的段才在句界切。
fn units(chapter: &Chapter<'_>) -> Vec<Unit> {
    let mut units = Vec::new();
    for (number, paragraph) in chapter.paragraphs.iter().enumerate() {
        for at in cut(paragraph.text, BLOCK_TARGET, BLOCK_MAX) {
            units.push(unit(number, paragraph, at));
        }
    }
    units
}

fn unit(number: usize, paragraph: &Paragraph<'_>, at: TextRange) -> Unit {
    Unit {
        paragraph: number,
        at,
        chars: piece_chars(paragraph.text, at),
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
fn reuse(chapter: &Chapter<'_>, old: &[Block]) -> Option<Vec<Vec<Unit>>> {
    let mut before: BTreeMap<ParagraphId, Vec<(usize, &Owned)>> = BTreeMap::new();
    for (number, block) in old.iter().enumerate() {
        if block.chapter == chapter.id {
            for owned in &block.own {
                before
                    .entry(owned.at.paragraph)
                    .or_default()
                    .push((number, owned));
            }
        }
    }
    let homes: Vec<Option<usize>> = chapter
        .paragraphs
        .iter()
        .map(|one| before.get(&one.id).map(|pieces| pieces[0].0))
        .collect();
    let stays = in_order(&homes);
    let first = stays.iter().position(|&stay| stay)?;
    let mut current = homes[first].expect("留下的都有旧块");
    let mut groups: Vec<(usize, Vec<Unit>)> = Vec::new();
    for (number, paragraph) in chapter.paragraphs.iter().enumerate() {
        let pieces = match stays[number] {
            true => carry(paragraph, &before[&paragraph.id]),
            // 新段、挪过位置的段，并进前一段所在的块。
            false => vec![(current, whole(paragraph.text))],
        };
        for (block, at) in pieces {
            current = current.max(block);
            let one = unit(number, paragraph, at);
            match groups.last_mut() {
                Some((open, group)) if *open == current => group.push(one),
                _ => groups.push((current, vec![one])),
            }
        }
    }
    let mut out = Vec::new();
    for (number, group) in groups {
        let same = same(chapter, &group, &old[number].own);
        // 没碰到的块原样留着；碰过而超过上限的才在块内再切。
        if same || total(&group) <= BLOCK_MAX {
            out.push(group);
        } else {
            let again: Vec<Unit> = group
                .iter()
                .flat_map(|one| resplit(chapter, *one))
                .collect();
            out.extend(fresh(chapter, &again));
        }
    }
    Some(out)
}

fn resplit(chapter: &Chapter<'_>, one: Unit) -> Vec<Unit> {
    let paragraph = &chapter.paragraphs[one.paragraph];
    if one.chars <= BLOCK_MAX {
        return vec![one];
    }
    let text = one.at.slice(paragraph.text).unwrap_or_default();
    cut(text, BLOCK_TARGET, BLOCK_MAX)
        .into_iter()
        .map(|at| {
            let at = TextRange::new(one.at.start + at.start, one.at.start + at.end);
            unit(one.paragraph, paragraph, at)
        })
        .collect()
}

fn same(chapter: &Chapter<'_>, group: &[Unit], old: &[Owned]) -> bool {
    group.len() == old.len()
        && group.iter().zip(old).all(|(one, was)| {
            let paragraph = &chapter.paragraphs[one.paragraph];
            paragraph.id == was.at.paragraph
                && one.at == TextRange::new(was.at.start, was.at.end)
                && print(paragraph.text, one.at) == was.piece_print
        })
}

fn print(text: &str, at: TextRange) -> u128 {
    fingerprint(at.slice(text).unwrap_or_default())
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
fn carry(paragraph: &Paragraph<'_>, pieces: &[(usize, &Owned)]) -> Vec<(usize, TextRange)> {
    let text = paragraph.text;
    if pieces.len() == 1 {
        return vec![(pieces[0].0, whole(text))];
    }
    let was = |piece: &Owned| TextRange::new(piece.at.start, piece.at.end);
    if pieces[0].1.paragraph_print == fingerprint(text) {
        return pieces
            .iter()
            .map(|&(block, one)| (block, was(one)))
            .collect();
    }
    // 切过的长段改了：从两头认出没改的片，中间的归改到的第一块。
    let now = utf16_len(text);
    let then = pieces.last().expect("至少两片").1.at.end;
    let fits = |at: TextRange, piece: &Owned| {
        at.slice(text)
            .is_ok_and(|words| fingerprint(words) == piece.piece_print)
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
fn assemble(chapter: &Chapter<'_>, groups: &[Vec<Unit>]) -> Vec<Block> {
    let all: Vec<Unit> = groups.iter().flatten().copied().collect();
    let mut start = 0;
    let mut blocks = Vec::new();
    for group in groups {
        let end = start + group.len();
        let own = group
            .iter()
            .map(|one| {
                let paragraph = &chapter.paragraphs[one.paragraph];
                Owned {
                    at: position(paragraph.id, one.at),
                    paragraph_print: fingerprint(paragraph.text),
                    piece_print: print(paragraph.text, one.at),
                }
            })
            .collect();
        let mut before = around(chapter, all[..start].iter().rev(), CONTEXT_BEFORE, true);
        before.reverse();
        blocks.push(Block {
            chapter: chapter.id,
            own,
            before,
            after: around(chapter, all[end..].iter(), CONTEXT_AFTER, false),
            chars: total(group),
        });
        start = end;
    }
    blocks
}

/// 从贴着本块的那一头起取只读文字，凑到约定字数为止。取整段；单段太长只取贴边的几句。
fn around<'a>(
    chapter: &Chapter<'_>,
    units: impl Iterator<Item = &'a Unit>,
    want: u32,
    backwards: bool,
) -> Vec<Position> {
    let mut taken = Vec::new();
    let mut held = 0;
    for one in units {
        if held >= want {
            break;
        }
        if one.chars == 0 {
            continue;
        }
        let paragraph = &chapter.paragraphs[one.paragraph];
        let mut at = one.at;
        if one.chars > want {
            let mut cuts = sentences(at.slice(paragraph.text).unwrap_or_default());
            if backwards {
                cuts.reverse();
            }
            let mut edge: Option<TextRange> = None;
            for cut in cuts {
                if held >= want {
                    break;
                }
                let cut = TextRange::new(one.at.start + cut.start, one.at.start + cut.end);
                held += piece_chars(paragraph.text, cut);
                edge = Some(match edge {
                    None => cut,
                    Some(edge) => TextRange::new(edge.start.min(cut.start), edge.end.max(cut.end)),
                });
            }
            at = edge.expect("有字就有句子");
        } else {
            held += one.chars;
        }
        taken.push(position(paragraph.id, at));
    }
    taken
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
