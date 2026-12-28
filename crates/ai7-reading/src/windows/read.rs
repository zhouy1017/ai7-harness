//! 通读怎么分窗，应答怎么对章。

use std::{collections::BTreeMap, fmt};

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    position::Position,
};
use ai7_text::TextRange;

use super::{
    Chapter, Reading, ReadingMode, cut,
    effort::{self, Step},
    piece_chars, position,
    tuning::{
        CALIBRATION_SAMPLES, CLAUDE_CLIENT_TOKENS, CODEX_CLIENT_TOKENS, DIRECT_TOKENS,
        DOUBAO_256K_TOKENS, ENTRY_CHARS, GPT_DIRECT_TOKENS, OTHER_OUTPUT_PER_MILLE,
        OUTPUT_USABLE_PER_MILLE, SMALL_PER_MILLE, TOKENS_PER_MILLE, TOKENS_PER_MILLE_CEILING,
        TOKENS_PER_MILLE_FLOOR, WINDOW_GRAINS,
    },
};

/// 走哪条通道。有效长度照 04 号报告的表。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    Direct,
    ClaudeClient,
    CodexClient,
    Doubao256k,
    GptDirect,
}

impl Route {
    pub const fn effective_tokens(self) -> u32 {
        match self {
            Self::Direct => DIRECT_TOKENS,
            Self::ClaudeClient => CLAUDE_CLIENT_TOKENS,
            Self::CodexClient => CODEX_CLIENT_TOKENS,
            Self::Doubao256k => DOUBAO_256K_TOKENS,
            Self::GptDirect => GPT_DIRECT_TOKENS,
        }
    }
}

/// 一次请求装得下多少。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub route: Route,
    /// 所选模型的上下文。
    pub context_tokens: u32,
    /// 单次最大输出，整份从上下文里预留出来。
    pub max_output_tokens: u32,
    /// 固定说明、技能、简报、接力材料。
    pub fixed_tokens: u32,
}

/// 一字几 token。起算一字一 token，收到实际用量后校准。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Calibration {
    /// 最近几次的每字 token 数（千分之一计），按先后循环覆盖。
    recent: [u32; CALIBRATION_SAMPLES],
    seen: usize,
}

impl Calibration {
    /// 用一次请求实际的字数和输入 token 数校准。输入 token 数要含命中缓存的那部分，
    /// 不然算出来偏低。没有数的、过高过低的都不采用；采用最近几次里中间的那一个，
    /// 一次异常的用量带不动它。只改每字算几 token，token 的上限不动，所以窗口超不过有效长度。
    pub fn observe(&mut self, chars: u64, tokens: u64) {
        if chars == 0 || tokens == 0 {
            return;
        }
        let Ok(per_mille) = u32::try_from(tokens.saturating_mul(1000).div_ceil(chars)) else {
            return;
        };
        if !(TOKENS_PER_MILLE_FLOOR..=TOKENS_PER_MILLE_CEILING).contains(&per_mille) {
            return;
        }
        self.recent[self.seen % CALIBRATION_SAMPLES] = per_mille;
        self.seen += 1;
    }

    fn per_mille(&self) -> u32 {
        let mut held = self.recent;
        let held = &mut held[..self.seen.min(CALIBRATION_SAMPLES)];
        held.sort_unstable();
        // 两个中间值取大的，窗口偏小。
        held.get(held.len() / 2)
            .copied()
            .unwrap_or(TOKENS_PER_MILLE)
    }

    pub fn tokens(&self, chars: u64) -> u64 {
        chars.saturating_mul(self.per_mille().into()).div_ceil(1000)
    }
}

/// 一个窗口里的一章，或者一章的一截。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    pub chapter: Option<ChapterId>,
    pub own: Vec<Position>,
    pub chars: u32,
    /// 这一片盖满了现在的整章。不是的只能当这一章的一部分记，认 `own`。
    pub whole: bool,
    /// 这一次把这一章要读的分成几截：(第几截, 共几截)，从 1 数；只有一截的是空的。
    /// 只补缺的那几处时也从 1 数，不能拿来当存库的键。
    pub split: Option<(u32, u32)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Window {
    pub parts: Vec<Part>,
    /// 单单一句就装不下。照发会超，交给调用方处置。
    pub oversize: bool,
}

/// 固定部分和预留输出占完以后，连一章条目都装不下。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NoRoom;

impl fmt::Display for NoRoom {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(
            "READING_NO_ROOM：这个模型一次装不下固定内容和一章的条目。请换一个容量更大的模型。",
        )
    }
}

impl std::error::Error for NoRoom {}

/// 分窗时不再拆开的一块。
struct Unit {
    chapter: usize,
    own: Vec<Position>,
    chars: u64,
    /// 这一章全部的字数，不管这一次读多少。
    of: u64,
}

struct Budget {
    input: u64,
    output: u64,
    calibration: Calibration,
}

impl Budget {
    fn new(limits: Limits, calibration: Calibration) -> Result<Self, NoRoom> {
        let room = limits
            .context_tokens
            .saturating_sub(limits.max_output_tokens)
            .min(limits.route.effective_tokens());
        let input = u64::from(room.saturating_sub(limits.fixed_tokens));
        let output = u64::from(limits.max_output_tokens) * OUTPUT_USABLE_PER_MILLE / 1000;
        if input == 0 || output <= calibration.tokens(ENTRY_CHARS) {
            return Err(NoRoom);
        }
        Ok(Self {
            input,
            output,
            calibration,
        })
    }

    /// 装了多满（千分之几），超过 1000 就是装不下。
    fn load(&self, chars: u64, entries: u64) -> u64 {
        effort::note(Step::Load, 1);
        let input = self.calibration.tokens(chars);
        let written = entries * ENTRY_CHARS + chars * OTHER_OUTPUT_PER_MILLE / 1000;
        let output = self.calibration.tokens(written);
        (input * 1000)
            .div_ceil(self.input)
            .max((output * 1000).div_ceil(self.output))
    }

    /// 单独一章的一截最多多少字。
    fn most(&self) -> u32 {
        let (mut low, mut high) = (0, u64::from(u32::MAX));
        while low < high {
            let middle = (low + high).div_ceil(2);
            if self.load(middle, 1) <= 1000 {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        u32::try_from(low).unwrap_or(u32::MAX)
    }
}

/// 分窗。装得下就整本一个窗口；装不下用最少的窗口，优先断在卷部、其次章界，按总量均分。
pub fn plan(
    chapters: &[Chapter<'_>],
    limits: Limits,
    calibration: Calibration,
) -> Result<Vec<Window>, NoRoom> {
    arrange(
        chapters,
        &vec![Some(&[][..]); chapters.len()],
        limits,
        calibration,
    )
}

/// 只分清单里要整章读的章；点了哪几处的只分那几处。按改动更新的章不发正文，不在这里。
pub fn plan_reading(
    chapters: &[Chapter<'_>],
    reading: &[Reading],
    limits: Limits,
    calibration: Calibration,
) -> Result<Vec<Window>, NoRoom> {
    let mut wanted: BTreeMap<Option<ChapterId>, Vec<Position>> = BTreeMap::new();
    let mut whole = BTreeMap::new();
    for one in reading {
        if one.mode == ReadingMode::Full {
            let at = wanted.entry(one.chapter).or_default();
            at.extend_from_slice(&one.own);
            *whole.entry(one.chapter).or_insert(false) |= one.own.is_empty();
        }
    }
    let only: Vec<Option<&[Position]>> = chapters
        .iter()
        .map(|chapter| {
            let at = wanted.get(&chapter.id)?;
            Some(if whole[&chapter.id] {
                &[][..]
            } else {
                at.as_slice()
            })
        })
        .collect();
    arrange(chapters, &only, limits, calibration)
}

/// `only` 和 `chapters` 一一对应：空的这一章不读；里面没有位置是整章。
fn arrange(
    chapters: &[Chapter<'_>],
    only: &[Option<&[Position]>],
    limits: Limits,
    calibration: Calibration,
) -> Result<Vec<Window>, NoRoom> {
    let budget = Budget::new(limits, calibration)?;
    let units = units(chapters, only, budget.most());
    if units.is_empty() {
        return Ok(Vec::new());
    }
    let cuts = partition(chapters, &units, &budget);
    let mut windows: Vec<Window> = Vec::new();
    let mut start = 0;
    for end in cuts {
        // (第几章, 全章字数, 这一片)
        let mut parts: Vec<(usize, u64, Part)> = Vec::new();
        for unit in &units[start..end] {
            let chars = u32::try_from(unit.chars).unwrap_or(u32::MAX);
            match parts.last_mut() {
                Some((chapter, _, part)) if *chapter == unit.chapter => {
                    part.own.extend_from_slice(&unit.own);
                    part.chars += chars;
                }
                _ => parts.push((
                    unit.chapter,
                    unit.of,
                    Part {
                        chapter: chapters[unit.chapter].id,
                        own: unit.own.clone(),
                        chars,
                        whole: false,
                        split: None,
                    },
                )),
            }
        }
        for (_, of, part) in &mut parts {
            part.whole = u64::from(part.chars) == *of;
        }
        let chars = parts.iter().map(|(.., part)| u64::from(part.chars)).sum();
        windows.push(Window {
            oversize: budget.load(chars, parts.len() as u64) > 1000,
            parts: parts.into_iter().map(|(.., part)| part).collect(),
        });
        start = end;
    }
    number_splits(&mut windows);
    Ok(windows)
}

/// 整章装得下的是一块，装不下的按段拆，段也装不下的按句；零碎的段并起来。
fn units(chapters: &[Chapter<'_>], only: &[Option<&[Position]>], most: u32) -> Vec<Unit> {
    let mut units = Vec::new();
    for (number, (chapter, only)) in chapters.iter().zip(only).enumerate() {
        let Some(only) = only else { continue };
        let pieces = pieces(chapter, only, most);
        let whole: u64 = pieces.iter().map(|&(_, chars)| chars).sum();
        // 一个字也没有的章不向模型要条目。
        if whole == 0 {
            continue;
        }
        let of = if only.is_empty() {
            whole
        } else {
            let all = self::pieces(chapter, &[], most);
            all.iter().map(|&(_, chars)| chars).sum()
        };
        if whole <= u64::from(most) {
            units.push(Unit {
                chapter: number,
                own: pieces.into_iter().map(|(at, _)| at).collect(),
                chars: whole,
                of,
            });
            continue;
        }
        let grain = u64::from(most / WINDOW_GRAINS);
        let first = units.len();
        for (at, chars) in pieces {
            match units[first..].last_mut() {
                Some(open) if open.chars + chars <= grain => {
                    open.own.push(at);
                    open.chars += chars;
                }
                _ => units.push(Unit {
                    chapter: number,
                    own: vec![at],
                    chars,
                    of,
                }),
            }
        }
    }
    units
}

/// 一章要读的各片和字数。超过一窗的段在句界切开。
fn pieces(chapter: &Chapter<'_>, only: &[Position], most: u32) -> Vec<(Position, u64)> {
    let mut wanted: BTreeMap<ParagraphId, Vec<TextRange>> = BTreeMap::new();
    for at in only {
        wanted
            .entry(at.paragraph)
            .or_default()
            .push(TextRange::new(at.start, at.end));
    }
    // 清单里重叠、相接的几处并起来，同一个字不发两遍。
    for ranges in wanted.values_mut() {
        ranges.sort_by_key(|one| (one.start, one.end));
        ranges.dedup_by(|next, held| {
            let joins = next.start <= held.end;
            if joins {
                held.end = held.end.max(next.end);
            }
            joins
        });
    }
    let mut found = Vec::new();
    for paragraph in &chapter.paragraphs {
        let ranges = wanted.get(&paragraph.id);
        if !only.is_empty() && ranges.is_none() {
            continue;
        }
        for piece in cut(paragraph.text, most, most) {
            let clipped: Vec<TextRange> = match ranges {
                None => vec![piece],
                Some(ranges) => ranges
                    .iter()
                    .map(|one| TextRange::new(one.start.max(piece.start), one.end.min(piece.end)))
                    .filter(|one| one.start < one.end)
                    .collect(),
            };
            for at in clipped {
                let chars = u64::from(piece_chars(paragraph.text, at));
                found.push((position(paragraph.id, at), chars));
            }
        }
    }
    found
}

/// 比大小从前往后：窗口数、很小的窗口数、章内断开几处、不在卷部处断开几处、各窗口装量的平方和。
type Cost = (u64, u64, u64, u64, u64);

/// 返回每个窗口到第几块为止。
fn partition(chapters: &[Chapter<'_>], units: &[Unit], budget: &Budget) -> Vec<usize> {
    // 先按能装就装数出最少几个窗口。`entries` 是窗口里有几章，一路记着，不回头数。
    let (mut fewest, mut chars, mut entries) = (0, 0, 0);
    let mut chapters_all = 0;
    for (number, unit) in units.iter().enumerate() {
        let new = number == 0 || units[number - 1].chapter != unit.chapter;
        chapters_all += u64::from(new);
        let held = entries + u64::from(new);
        if number == 0 || budget.load(chars + unit.chars, held) > 1000 {
            fewest += 1;
            chars = 0;
            entries = 1;
        } else {
            entries = held;
        }
        chars += unit.chars;
    }
    let all: u64 = units.iter().map(|unit| unit.chars).sum();
    let floor = budget.load(all, chapters_all) / fewest * SMALL_PER_MILLE / 1000;

    let mut best: Vec<(Cost, usize)> = vec![((0, 0, 0, 0, 0), 0)];
    for end in 1..=units.len() {
        let mut found: Option<(Cost, usize)> = None;
        let (mut chars, mut chapters_in) = (0, 1);
        for start in (0..end).rev() {
            chars += units[start].chars;
            if start + 1 < end && units[start].chapter != units[start + 1].chapter {
                chapters_in += 1;
            }
            let load = budget.load(chars, chapters_in);
            // 单单一块就超的也得有个去处。
            if load > 1000 && start + 1 < end {
                break;
            }
            let (mut intra, mut inside) = (0, 0);
            if start > 0 {
                let (left, right) = (units[start - 1].chapter, units[start].chapter);
                intra = u64::from(left == right);
                inside = u64::from(chapters[left].volume == chapters[right].volume);
            }
            let before = best[start].0;
            let cost = (
                before.0 + 1,
                before.1 + u64::from(load < floor),
                before.2 + intra,
                before.3 + inside,
                before.4 + load * load,
            );
            if found.is_none_or(|(least, _)| cost < least) {
                found = Some((cost, start));
            }
        }
        best.push(found.expect("至少能只装最后一块"));
    }
    let mut cuts = Vec::new();
    let mut end = units.len();
    while end > 0 {
        cuts.push(end);
        end = best[end].1;
    }
    cuts.reverse();
    cuts
}

fn number_splits(windows: &mut [Window]) {
    let mut all: Vec<&mut Part> = windows
        .iter_mut()
        .flat_map(|window| &mut window.parts)
        .collect();
    for group in all.chunk_by_mut(|left, right| left.chapter == right.chapter) {
        let many = group.len() as u32;
        if many > 1 {
            for (number, part) in group.iter_mut().enumerate() {
                part.split = Some((number as u32 + 1, many));
            }
        }
    }
}

/// 应答是怎么结束的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ending {
    /// 有可信的结束状态，正常写完。
    Complete,
    /// 有可信的结束状态，写明写到了上限。
    HitLimit,
    /// 断线、没有结束状态、异常退出。
    Unknown,
    /// 回执完整成功，只是整份解析不出来。`asked_again` 是这一次已经是原样重问的那一次。
    Garbled { asked_again: bool },
}

/// 接下来怎么办。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Next {
    /// 这一窗到此为止，缺的记缺口。
    Stop,
    /// 从下一章界重开，只补这几章。
    Reopen(Window),
    /// 写到上限而一章也没有收完：这一窗要分小了再发。
    Smaller,
    /// 结果不明，挂起，不补。
    Suspend,
    /// 原样重问一次。再解析不出来才记缺口。
    AskAgain,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tally {
    /// 条目收完整、可以留下的，是窗口里的第几章。
    pub kept: Vec<usize>,
    /// 缺条目的。
    pub missing: Vec<usize>,
    pub next: Next,
}

/// 每一章要有一份条目。`received` 是解析出完整条目的各章。
pub fn account(window: &Window, received: &[Option<ChapterId>], ending: Ending) -> Tally {
    let (mut kept, mut missing): (Vec<usize>, Vec<usize>) =
        (0..window.parts.len()).partition(|&at| received.contains(&window.parts[at].chapter));
    let next = match ending {
        Ending::Unknown => {
            // 不凭已收到的部分去补，也不存。
            kept.clear();
            missing = (0..window.parts.len()).collect();
            Next::Suspend
        }
        Ending::Garbled { asked_again } => {
            kept.clear();
            missing = (0..window.parts.len()).collect();
            if asked_again {
                Next::Stop
            } else {
                Next::AskAgain
            }
        }
        Ending::Complete => Next::Stop,
        Ending::HitLimit if missing.is_empty() => Next::Stop,
        Ending::HitLimit if kept.is_empty() => Next::Smaller,
        Ending::HitLimit => Next::Reopen(Window {
            parts: missing.iter().map(|&at| window.parts[at].clone()).collect(),
            oversize: window.oversize,
        }),
    };
    Tally {
        kept,
        missing,
        next,
    }
}
