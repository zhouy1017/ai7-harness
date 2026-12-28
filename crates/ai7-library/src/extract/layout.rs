//! PDF 的版面：藏字和乱码页已经在前面分走，这里去页眉页脚、断横竖、拼行、分栏、接段、分脚注。
//! 只看字和坐标（页面坐标，y 向上）。

use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
    time::{Duration, Instant},
};

use super::{PageFail, Reason, Refused, Unread, Why, isolate, screen, tuning};

/// 页上的一个字。
#[derive(Debug, Clone)]
pub(super) struct Glyph {
    pub c: char,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub size: f32,
    /// 字转了几度（0、90、180、270，逆时针）。
    pub turn: u16,
}

pub(super) struct Page {
    pub number: u32,
    pub glyphs: Vec<Glyph>,
    pub remaining: Duration,
}

pub(super) struct Arranged {
    pub blocks: Vec<Block>,
    pub taken: Vec<Taken>,
    pub unread: Vec<Unread>,
}

pub(super) struct Stage<T> {
    pub page: u32,
    pub remaining: Duration,
    pub value: T,
}

impl<T: Send + 'static> Stage<T> {
    pub(super) fn run<U: Send + 'static>(
        self,
        work: impl FnOnce(T) -> U + Send + 'static,
    ) -> Result<Stage<U>, Unread> {
        let Self {
            page,
            remaining,
            value,
        } = self;
        let failed = |why| Unread { page, why };
        if remaining.is_zero() {
            return Err(failed(PageFail::Timeout));
        }
        let start = Instant::now();
        let value = isolate::run(Some(remaining), move || work(value)).map_err(|error| {
            failed(if error.reason == Reason::TooLarge {
                PageFail::Timeout
            } else {
                PageFail::Broken
            })
        })?;
        let remaining = remaining
            .checked_sub(start.elapsed())
            .ok_or_else(|| failed(PageFail::Timeout))?;
        Ok(Stage {
            page,
            remaining,
            value,
        })
    }
}

struct Failures {
    pages: Vec<Unread>,
    stuck: usize,
    limit: usize,
}

impl Failures {
    fn run<T: Send + 'static, U: Send + 'static>(
        &mut self,
        stage: Stage<T>,
        work: impl FnOnce(T) -> U + Send + 'static,
    ) -> Option<Stage<U>> {
        let result = if self.stuck > 0 && self.stuck >= self.limit {
            Err(Unread {
                page: stage.page,
                why: PageFail::Timeout,
            })
        } else {
            stage.run(work)
        };
        match result {
            Ok(page) => Some(page),
            Err(failed) => {
                self.stuck += usize::from(failed.why == PageFail::Timeout);
                self.pages.push(failed);
                None
            }
        }
    }
}

/// 从页上拿掉的字。
pub(super) struct Taken {
    pub why: Why,
    pub page: u32,
    pub text: String,
}

/// 排好的一段。`parts` 是落在各页的文字，接起来就是全段。
pub(super) struct Block {
    pub parts: Vec<(u32, String)>,
    pub footnote: bool,
}

/// 按行排好的一行，坐标换到“读的方向”上：`u` 沿着行往后，`v` 一行一行往后。
#[derive(Clone)]
struct Line {
    text: String,
    u0: f32,
    u1: f32,
    v: f32,
    size: f32,
    page: u32,
    block: usize,
    vertical: bool,
}

#[derive(Clone, Copy)]
struct Mark {
    c: char,
    u0: f32,
    u1: f32,
    v: f32,
    size: f32,
}

fn median(mut values: Vec<f32>) -> Option<f32> {
    if values.is_empty() {
        return None;
    }
    let middle = values.len() / 2;
    let (_, value, _) = values.select_nth_unstable_by(middle, f32::total_cmp);
    Some(*value)
}

fn blank(c: char) -> bool {
    c.is_whitespace()
}

/// 多数字是转着的（整页横放）就把整页转正；少数转着的字单独排在后面。
fn upright(glyphs: Vec<Glyph>) -> (Vec<Glyph>, Vec<Glyph>) {
    let mut counts = [0usize; 4];
    for glyph in &glyphs {
        counts[usize::from(glyph.turn / 90) % 4] += 1;
    }
    let main = (0..4).max_by_key(|&at| (counts[at], 4 - at)).unwrap_or(0) as u16 * 90;
    let turned = |mut g: Glyph| {
        let corner = |x: f32, y: f32| match main {
            90 => (y, -x),
            180 => (-x, -y),
            270 => (-y, x),
            _ => (x, y),
        };
        let (a, b) = (corner(g.x0, g.y0), corner(g.x1, g.y1));
        (g.x0, g.x1) = (a.0.min(b.0), a.0.max(b.0));
        (g.y0, g.y1) = (a.1.min(b.1), a.1.max(b.1));
        g
    };
    let (mut same, mut other) = (Vec::new(), Vec::new());
    for glyph in glyphs {
        if glyph.turn == main {
            same.push(turned(glyph));
        } else {
            other.push(glyph);
        }
    }
    (same, other)
}

/// 每个字最近的邻居多在上下还是左右。
fn vertical_votes(glyphs: &[Glyph]) -> (usize, usize) {
    let marks: Vec<(f32, f32)> = glyphs
        .iter()
        .filter(|g| !blank(g.c))
        .map(|g| ((g.x0 + g.x1) / 2.0, (g.y0 + g.y1) / 2.0))
        .collect();
    let Some(size) = median(glyphs.iter().map(|g| g.size).collect()) else {
        return (0, 0);
    };
    let step = (size * 0.3).max(0.1);
    let nearest = |across: fn(&(f32, f32)) -> f32, along: fn(&(f32, f32)) -> f32| {
        let mut order: Vec<(i64, f32, usize)> = marks
            .iter()
            .enumerate()
            .map(|(at, m)| ((across(m) / step).round() as i64, along(m), at))
            .collect();
        order.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
        let mut near = vec![f32::INFINITY; marks.len()];
        for pair in order.windows(2) {
            if pair[0].0 == pair[1].0 {
                let gap = pair[1].1 - pair[0].1;
                if gap > size * 0.1 {
                    near[pair[0].2] = near[pair[0].2].min(gap);
                    near[pair[1].2] = near[pair[1].2].min(gap);
                }
            }
        }
        near
    };
    let sideways = nearest(|m| m.1, |m| m.0);
    let downward = nearest(|m| m.0, |m| m.1);
    let (mut down, mut across) = (0, 0);
    for (&h, &v) in sideways.iter().zip(&downward) {
        if v < h * 0.95 && v < size * 2.0 {
            down += 1;
        } else if h.is_finite() && h < size * 2.0 {
            across += 1;
        }
    }
    (down, across)
}

// ---- 页眉页脚 ----------------------------------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Side {
    Top,
    Bottom,
    Left,
    Right,
}

struct Band {
    side: Side,
    glyphs: Vec<usize>,
    at: f32,
    size: f32,
    key: String,
    length: usize,
    heading: bool,
    /// 注号开头的小字是脚注，不当页眉页脚。
    note: bool,
    /// 和里面那一行离得多远；里面没有别的行时是无穷大。
    gap: f32,
}

fn key(text: &str) -> String {
    let kept: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_ascii_digit() && !matches!(c, '０'..='９'))
        .collect();
    if kept.chars().all(|c| "ivxlcIVXLC".contains(c)) {
        return String::new();
    }
    kept
}

/// 去掉数字后相同或几乎相同。
fn alike(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let allowed = a.len().min(b.len()) / 8;
    if allowed == 0 || a.len().abs_diff(b.len()) > allowed {
        return false;
    }
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.iter().enumerate() {
        let mut before = row[0];
        row[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let here = (before + usize::from(x != y))
                .min(row[j] + 1)
                .min(row[j + 1] + 1);
            before = row[j + 1];
            row[j + 1] = here;
        }
    }
    row[b.len()] <= allowed
}

/// 沿一根轴把字分成一条一条，返回每条的字和中心位置，从小到大。
fn strips(glyphs: &[Glyph], along_x: bool) -> Vec<(f32, Vec<usize>)> {
    let center = |g: &Glyph| {
        if along_x {
            (g.x0 + g.x1) / 2.0
        } else {
            (g.y0 + g.y1) / 2.0
        }
    };
    let mut order: Vec<usize> = (0..glyphs.len())
        .filter(|&at| !blank(glyphs[at].c))
        .collect();
    order.sort_by(|&a, &b| center(&glyphs[a]).total_cmp(&center(&glyphs[b])));
    let mut out: Vec<(f32, Vec<usize>)> = Vec::new();
    for at in order {
        let here = center(&glyphs[at]);
        match out.last_mut() {
            Some((first, members)) if here - *first <= glyphs[at].size * tuning::SAME_LINE => {
                members.push(at);
            }
            _ => out.push((here, vec![at])),
        }
    }
    out
}

/// 一页四边各两条（左右两边只在竖排时看）。
fn bands(
    glyphs: &[Glyph],
    vertical: bool,
    body_size: f32,
    pitches: &mut [Vec<f32>; 2],
) -> Vec<Band> {
    let mut out = Vec::new();
    for along_x in [false, true] {
        if along_x && !vertical {
            continue;
        }
        let strips = strips(glyphs, along_x);
        for pair in strips.windows(2) {
            pitches[usize::from(along_x)].push(pair[1].0 - pair[0].0);
        }
        let ends: [(Side, Box<dyn Iterator<Item = usize>>); 2] = if along_x {
            [
                (Side::Left, Box::new(0..strips.len())),
                (Side::Right, Box::new((0..strips.len()).rev())),
            ]
        } else {
            [
                (Side::Bottom, Box::new(0..strips.len())),
                (Side::Top, Box::new((0..strips.len()).rev())),
            ]
        };
        for (side, order) in ends {
            let order: Vec<usize> = order.take(3).collect();
            for (depth, &strip) in order.iter().take(2).enumerate() {
                let (at, members) = &strips[strip];
                let mut members = members.clone();
                members.sort_by(|&a, &b| {
                    if along_x {
                        glyphs[b].y1.total_cmp(&glyphs[a].y1)
                    } else {
                        glyphs[a].x0.total_cmp(&glyphs[b].x0)
                    }
                });
                let text: String = members.iter().map(|&g| glyphs[g].c).collect();
                out.push(Band {
                    side,
                    at: *at,
                    size: median(members.iter().map(|&g| glyphs[g].size).collect()).unwrap_or(0.0),
                    key: key(&text),
                    // 比正文大的是标题（“案例 1”“案例 2”这种去掉数字也相同），不当页眉页脚。
                    heading: median(members.iter().map(|&g| glyphs[g].size).collect())
                        .is_some_and(|size| size > body_size * (1.0 + tuning::HEAD_SIZE_DIFFERS)),
                    note: note_mark(&text)
                        && median(members.iter().map(|&g| glyphs[g].size).collect())
                            .is_some_and(|size| size < body_size * tuning::NOTE_SIZE),
                    length: members.len(),
                    gap: order
                        .get(depth + 1)
                        .map_or(f32::INFINITY, |&next| (strips[next].0 - at).abs()),
                    glyphs: members,
                });
            }
        }
    }
    out
}

struct Heads {
    bands: Vec<Vec<Band>>,
    groups: BTreeMap<(Side, u32), Vec<(usize, usize)>>,
    sides: [usize; 2],
    pitches: [f32; 2],
}

impl Heads {
    fn repeated(&self, band: &Band, parity: u32) -> bool {
        if band.length > tuning::HEAD_CHARACTERS || band.note || band.heading {
            return false;
        }
        let mut same: Vec<usize> = self.groups[&(band.side, parity)]
            .iter()
            .filter_map(|&(page, at)| {
                let other = &self.bands[page][at];
                ((other.at - band.at).abs() <= band.size.max(1.0) && alike(&other.key, &band.key))
                    .then_some(page)
            })
            .collect();
        same.dedup();
        same.len() >= tuning::HEAD_PAGES
            && same.len() as f32 >= self.sides[parity as usize] as f32 * tuning::HEAD_SHARE
    }

    /// 页眉页脚拿掉。紧靠正文的一行如与正文同字号，留给正文。
    fn strip(
        &self,
        page: usize,
        number: u32,
        glyphs: &mut Vec<Glyph>,
        body_size: f32,
    ) -> Vec<Taken> {
        let mut taken = Vec::new();
        let mut gone = vec![false; glyphs.len()];
        for side in [Side::Top, Side::Bottom, Side::Left, Side::Right] {
            let mine: Vec<&Band> = self.bands[page]
                .iter()
                .filter(|band| band.side == side)
                .collect();
            let pitch = self.pitches[usize::from(matches!(side, Side::Left | Side::Right))];
            // 从边上往里数，取最深的一条：它和外面的都重复，而且和正文分得开。
            let mut deepest = 0;
            for (depth, band) in mine.iter().enumerate() {
                let small = body_size - band.size > body_size * tuning::HEAD_SIZE_DIFFERS;
                if (depth > 0 && !small) || !self.repeated(band, number % 2) {
                    break;
                }
                if band.gap > pitch * tuning::HEAD_APART || small {
                    deepest = depth + 1;
                }
            }
            for band in &mine[..deepest] {
                if band.glyphs.iter().all(|&g| gone[g]) {
                    continue;
                }
                let text = band
                    .glyphs
                    .iter()
                    .filter(|&&g| !gone[g])
                    .map(|&g| glyphs[g].c)
                    .collect();
                for &g in &band.glyphs {
                    gone[g] = true;
                }
                taken.push(Taken {
                    why: if matches!(side, Side::Bottom) {
                        Why::RunningFoot
                    } else {
                        Why::RunningHead
                    },
                    page: number,
                    text,
                });
            }
        }
        let mut gone = gone.into_iter();
        glyphs.retain(|_| !gone.next().unwrap_or(false));
        taken
    }
}

// ---- 拼行、分栏 --------------------------------------------------------------------------------------------------

/// 中线差不到半个字的归一行；行从上到下（`v` 从小到大），行里按 `u`。
fn rows(mut marks: Vec<Mark>) -> Vec<Vec<Mark>> {
    marks.sort_by(|a, b| a.v.total_cmp(&b.v).then(a.u0.total_cmp(&b.u0)));
    let mut out: Vec<Vec<Mark>> = Vec::new();
    for mark in marks {
        match out.last_mut() {
            Some(row) if mark.v - row[0].v <= mark.size.max(row[0].size) * tuning::SAME_LINE => {
                row.push(mark);
            }
            _ => out.push(vec![mark]),
        }
    }
    for row in &mut out {
        row.sort_by(|a, b| a.u0.total_cmp(&b.u0));
    }
    out
}

/// 版心里的一条空白：返回它的两边。
fn gutter(rows: &[Vec<Mark>]) -> Option<(f32, f32)> {
    let size = median(rows.iter().flatten().map(|m| m.size).collect())?;
    let inked = || rows.iter().flatten().filter(|m| !blank(m.c));
    let from = inked().map(|m| m.u0).fold(f32::INFINITY, f32::min);
    let to = inked().map(|m| m.u1).fold(f32::NEG_INFINITY, f32::max);
    if rows.len() < tuning::COLUMN_ROWS || (to - from).is_nan() || to - from <= size {
        return None;
    }
    let bins = (((to - from) / (size / 4.0)) as usize + 1).min(2_000);
    let width = (to - from) / bins as f32;
    let mut covered = vec![0usize; bins];
    let mut last = vec![usize::MAX; bins];
    for (number, row) in rows.iter().enumerate() {
        for mark in row.iter().filter(|m| !blank(m.c)) {
            let first = (((mark.u0 - from) / width).floor().max(0.0) as usize).min(bins - 1);
            let end = (((mark.u1 - from) / width).ceil().max(0.0) as usize).clamp(first + 1, bins);
            for bin in first..end {
                if last[bin] != number {
                    last[bin] = number;
                    covered[bin] += 1;
                }
            }
        }
    }
    let most = (rows.len() as f32 * (1.0 - tuning::GUTTER_ROWS)) as usize;
    let mut levels: Vec<usize> = covered.iter().copied().filter(|&c| c <= most).collect();
    levels.sort_unstable();
    levels.dedup();
    for level in levels.into_iter().take(8) {
        let mut runs: Vec<(usize, usize)> = Vec::new();
        let mut start = None;
        let open = covered.iter().map(|&c| c <= level).chain([false]);
        for (bin, open) in open.enumerate() {
            match (open, start) {
                (true, None) => start = Some(bin),
                (false, Some(first)) => {
                    if first > 0 && bin < bins {
                        runs.push((first, bin));
                    }
                    start = None;
                }
                _ => {}
            }
        }
        runs.sort_by_key(|r| std::cmp::Reverse(r.1 - r.0));
        for (first, end) in runs.into_iter().take(4) {
            // 格子有宽度，按字的真边再量一遍。
            let middle = from + (first + end) as f32 / 2.0 * width;
            let mut crossing = 0;
            let (mut left, mut right, mut starts) = (Vec::new(), Vec::new(), Vec::new());
            let (mut a, mut b) = (from, to);
            for row in rows {
                let low = from + first as f32 * width;
                let high = from + end as f32 * width;
                if row
                    .iter()
                    .any(|m| !blank(m.c) && m.u0 < high - width && m.u1 > low + width)
                {
                    crossing += 1;
                    continue;
                }
                let side = |below: bool| {
                    let mine = row
                        .iter()
                        .filter(move |m| !blank(m.c) && ((m.u0 + m.u1) / 2.0 < middle) == below);
                    let u0 = mine.clone().map(|m| m.u0).fold(f32::INFINITY, f32::min);
                    let u1 = mine.map(|m| m.u1).fold(f32::NEG_INFINITY, f32::max);
                    (u0 <= u1).then_some((u0, u1))
                };
                if let Some((u0, u1)) = side(true) {
                    left.push(u1 - u0);
                    a = a.max(u1);
                }
                if let Some((u0, u1)) = side(false) {
                    right.push(u1 - u0);
                    starts.push(u0);
                    b = b.min(u0);
                }
            }
            let Some(edge) = median(starts.clone()) else {
                continue;
            };
            let aligned = starts
                .iter()
                .filter(|&&s| (s - edge).abs() <= size * tuning::COLUMN_ALIGN)
                .count();
            if b - a >= size * tuning::GUTTER_WIDTH
                && crossing <= most
                && left.len() >= tuning::COLUMN_ROWS
                && right.len() >= tuning::COLUMN_ROWS
                && median(left).is_some_and(|w| w >= size * tuning::COLUMN_WIDTH)
                && median(right).is_some_and(|w| w >= size * tuning::COLUMN_WIDTH)
                && aligned * 2 > starts.len()
            {
                return Some((a, b));
            }
        }
    }
    None
}

/// 别的页量出来的分栏空白，这一页也适用：两边都有字，没有一个字压着它。
fn parted(rows: &[Vec<Mark>], a: f32, b: f32) -> bool {
    let inked = || rows.iter().flatten().filter(|m| !blank(m.c));
    inked().all(|m| m.u1 <= a + 0.01 || m.u0 >= b - 0.01)
        && inked().any(|m| m.u1 <= a + 0.01)
        && inked().any(|m| m.u0 >= b - 0.01)
}

/// 按栏分块：跨过空白的行单独成块，它上下的两栏各自先左后右。
fn columns(
    marks: Vec<Mark>,
    depth: usize,
    hint: Option<(f32, f32)>,
    out: &mut Vec<Vec<Vec<Mark>>>,
) {
    let rows = rows(marks);
    let found = (depth < 3).then(|| gutter(&rows)).flatten();
    let found = found.or_else(|| hint.filter(|&(a, b)| parted(&rows, a, b)));
    let Some((a, b)) = found else {
        if !rows.is_empty() {
            out.push(rows);
        }
        return;
    };
    let middle = (a + b) / 2.0;
    let (mut left, mut right, mut across) = (Vec::new(), Vec::new(), Vec::new());
    for row in rows {
        let crosses = row
            .iter()
            .any(|m| !blank(m.c) && m.u0 < b - 0.01 && m.u1 > a + 0.01);
        if crosses {
            columns(std::mem::take(&mut left), depth + 1, None, out);
            columns(std::mem::take(&mut right), depth + 1, None, out);
            across.push(row);
        } else {
            if !across.is_empty() {
                out.push(std::mem::take(&mut across));
            }
            for mark in row {
                if (mark.u0 + mark.u1) / 2.0 < middle {
                    left.push(mark);
                } else {
                    right.push(mark);
                }
            }
        }
    }
    columns(left, depth + 1, None, out);
    columns(right, depth + 1, None, out);
    if !across.is_empty() {
        out.push(across);
    }
}

/// 一行的字拼成文字；画了两遍的字只留一个。
fn line(
    row: &[Mark],
    page: u32,
    block: usize,
    vertical: bool,
    taken: &mut Vec<Taken>,
) -> Option<Line> {
    let mut text = String::new();
    let mut kept: Vec<Mark> = Vec::new();
    let mut spaced = false;
    for &mark in row {
        if blank(mark.c) {
            spaced = true;
            continue;
        }
        let near = mark.size * tuning::OVERPRINT;
        if kept
            .iter()
            .rev()
            .take_while(|k| mark.u0 - k.u0 <= near)
            .any(|k| k.c == mark.c && (k.v - mark.v).abs() <= near)
        {
            taken.push(Taken {
                why: Why::Overprint,
                page,
                text: mark.c.to_string(),
            });
            continue;
        }
        if let Some(before) = kept.last() {
            let apart = mark.u0 - before.u1 > mark.size * tuning::WORD_GAP;
            if spaced || (apart && !screen::wide(before.c) && !screen::wide(mark.c)) {
                text.push(' ');
            }
        }
        spaced = false;
        text.push(mark.c);
        kept.push(mark);
    }
    let size = median(kept.iter().map(|k| k.size).collect())?;
    Some(Line {
        text,
        u0: kept.iter().map(|k| k.u0).fold(f32::INFINITY, f32::min),
        u1: kept.iter().map(|k| k.u1).fold(f32::NEG_INFINITY, f32::max),
        v: median(kept.iter().map(|k| k.v).collect())?,
        size,
        page,
        block,
        vertical,
    })
}

fn mark(glyph: &Glyph, vertical: bool) -> Mark {
    let (u0, u1, v) = if vertical {
        (-glyph.y1, -glyph.y0, -(glyph.x0 + glyph.x1) / 2.0)
    } else {
        (glyph.x0, glyph.x1, -(glyph.y0 + glyph.y1) / 2.0)
    };
    Mark {
        c: glyph.c,
        u0,
        u1,
        v,
        size: glyph.size,
    }
}

// ---- 接段、脚注 --------------------------------------------------------------------------------------------------

/// 注号开头。
fn note_mark(text: &str) -> bool {
    let mut chars = text.chars();
    match chars.next() {
        Some('①'..='⓿' | '❶'..='➓' | '*' | '†' | '‡' | '※') => true,
        Some('[' | '〔' | '［' | '(' | '（' | '【') => chars
            .next()
            .is_some_and(|c| c.is_ascii_digit() || matches!(c, '注' | '０'..='９')),
        Some('注') => chars
            .next()
            .is_some_and(|c| c.is_ascii_digit() || matches!(c, '：' | ':' | '①'..='⓿')),
        Some(c) if c.is_ascii_digit() => {
            let rest = text.trim_start_matches(|c: char| c.is_ascii_digit());
            rest.starts_with(['.', ' ', '、', ')', '）'])
                && !rest[1..].starts_with(|c: char| c.is_ascii_digit())
        }
        _ => false,
    }
}

/// 一栏（或整页）末尾的几行小字，从注号那行起是脚注。返回第一行脚注的下标。
fn notes_from(lines: &[Line], body_size: f32, lowest: f32) -> usize {
    let mut small = lines.len();
    while small > 0
        && lines[small - 1].size < body_size * tuning::NOTE_SIZE
        && lines[small - 1].v >= lowest
    {
        small -= 1;
    }
    (small..lines.len())
        .find(|&at| note_mark(&lines[at].text))
        .unwrap_or(lines.len())
}

/// 每行属于哪条左边界；单双页、横竖分开量。
fn margins(lines: &[Line], size: f32) -> Vec<(f32, Option<f32>)> {
    let mut order: Vec<usize> = (0..lines.len()).collect();
    let group = |at: usize| (lines[at].vertical, lines[at].page % 2);
    order.sort_by(|&a, &b| {
        group(a)
            .cmp(&group(b))
            .then(lines[a].u0.total_cmp(&lines[b].u0))
    });
    // （横竖和单双, 左边界, 行数）
    let mut found: Vec<((bool, u32), f32, usize)> = Vec::new();
    let mut of = vec![0; lines.len()];
    for at in order {
        let line = &lines[at];
        match found.last_mut() {
            Some((g, left, count))
                if *g == group(at) && line.u0 - *left <= size * tuning::MARGIN_GROUP =>
            {
                *count += 1;
            }
            _ => found.push((group(at), line.u0, 1)),
        }
        of[at] = found.len() - 1;
    }
    // 这一侧的行太少时，借靠得近、行多的那条左边界。按位置查，
    // 避免整份资料的每个孤立行都重扫一遍所有边界。
    let mut dense: [[Vec<(f32, usize)>; 2]; 2] = Default::default();
    for (at, &((vertical, parity), left, count)) in found.iter().enumerate() {
        if count >= 3 {
            dense[usize::from(vertical)][parity as usize].push((left, at));
        }
    }
    for at in 0..lines.len() {
        let (mine, left, count) = found[of[at]];
        if count < 3
            && let Some(near) = dense[usize::from(mine.0)].iter().find_map(|side| {
                let index =
                    side.partition_point(|&(at, _)| at < left - size * tuning::MARGIN_GROUP);
                side.get(index)
                    .filter(|&&(at, _)| at <= left)
                    .map(|&(_, index)| index)
            })
        {
            of[at] = near;
        }
    }
    // 右边界按块量：三行以上的块自己最右的字。通栏的块不能把栏里的行都比成没排满。
    let mut blocks: HashMap<usize, (usize, f32)> = HashMap::new();
    for line in lines {
        let one = blocks.entry(line.block).or_insert((0, f32::NEG_INFINITY));
        one.0 += 1;
        one.1 = one.1.max(line.u1);
    }
    let mut edges: Vec<Vec<f32>> = vec![Vec::new(); found.len()];
    for (at, line) in lines.iter().enumerate() {
        if blocks[&line.block].0 >= 3 {
            edges[of[at]].push(blocks[&line.block].1);
        }
    }
    for one in &mut edges {
        one.sort_by(f32::total_cmp);
        one.dedup();
    }
    lines
        .iter()
        .enumerate()
        .map(|(at, line)| {
            let (count, own) = blocks[&line.block];
            let right = if count >= 3 {
                Some(own)
            } else {
                // 只有一两行的块（换页后的半句）借同一左边界的大块；没有够宽的大块时，两行的块照自己的。
                let edges = &edges[of[at]];
                edges
                    .get(edges.partition_point(|&e| e < own - size))
                    .copied()
                    .or_else(|| (count == 2).then_some(own))
            };
            (found[of[at]].1, right)
        })
        .collect()
}

fn first_width(line: &Line) -> f32 {
    let word = line
        .text
        .chars()
        .take_while(|&c| !screen::wide(c) && !c.is_whitespace())
        .count();
    line.size * if word == 0 { 1.0 } else { word as f32 * 0.5 }
}

/// 把 `next` 接在 `text` 后面。
fn join(text: &mut String, next: &str, last_page: u32, taken: &mut Vec<Taken>) -> String {
    let mut tail = text.chars().rev();
    let (last, before) = (tail.next(), tail.next());
    let first = next.chars().next();
    let (Some(last), Some(first)) = (last, first) else {
        return next.to_owned();
    };
    if last == '-' && before.is_some_and(char::is_lowercase) && first.is_lowercase() {
        text.pop();
        taken.push(Taken {
            why: Why::LineHyphen,
            page: last_page,
            text: "-".to_owned(),
        });
    } else if !screen::wide(last) && !screen::wide(first) {
        text.push(' ');
    }
    next.to_owned()
}

/// 整份排版。
struct Oriented {
    glyphs: Vec<Glyph>,
    aside: Vec<Glyph>,
    votes: (usize, usize),
    vertical: bool,
}

struct Framed {
    oriented: Oriented,
    bands: Vec<Band>,
    pitches: [Vec<f32>; 2],
}

struct PageLines {
    lines: Vec<Line>,
    notes: Vec<bool>,
    taken: Vec<Taken>,
    blocks: usize,
}

fn arrange_page(
    number: u32,
    page: Oriented,
    hint: Option<(f32, f32)>,
    body_size: f32,
    mut taken: Vec<Taken>,
) -> PageLines {
    let vertical = page.vertical;
    let mut blocks = Vec::new();
    columns(
        page.glyphs.iter().map(|g| mark(g, vertical)).collect(),
        0,
        hint,
        &mut blocks,
    );
    // 页上少数转着的字：按自己的方向排在后面。
    for turn in [90, 180, 270] {
        let turned = page
            .aside
            .iter()
            .filter(|g| g.turn == turn)
            .cloned()
            .collect();
        let (turned, _) = upright(turned);
        if !turned.is_empty() {
            blocks.push(rows(turned.iter().map(|g| mark(g, false)).collect()));
        }
    }
    let made: Vec<Vec<Line>> = blocks
        .iter()
        .enumerate()
        .map(|(block, rows)| {
            rows.iter()
                .filter_map(|row| line(row, number, block, vertical, &mut taken))
                .collect()
        })
        .collect();
    let (top, bottom) = made
        .iter()
        .flatten()
        .fold((f32::INFINITY, f32::NEG_INFINITY), |(a, b), l| {
            (a.min(l.v), b.max(l.v))
        });
    let mut stats = PageLines {
        lines: Vec::new(),
        notes: Vec::new(),
        taken,
        blocks: made.len(),
    };
    for one in made {
        let from = notes_from(&one, body_size, top + (bottom - top) * 0.5);
        stats.notes.extend((0..one.len()).map(|at| at >= from));
        stats.lines.extend(one);
    }
    stats
}

pub(super) fn arrange(pages: Vec<Page>, stuck_limit: usize) -> Result<Arranged, Refused> {
    let mut failures = Failures {
        pages: Vec::new(),
        stuck: 0,
        limit: stuck_limit,
    };
    let mut oriented: Vec<_> = pages
        .into_iter()
        .filter_map(|page| {
            let stage = Stage {
                page: page.number,
                remaining: page.remaining,
                value: page.glyphs,
            };
            failures.run(stage, |glyphs| {
                let (glyphs, aside) = upright(glyphs);
                let votes = vertical_votes(&glyphs);
                Oriented {
                    glyphs,
                    aside,
                    votes,
                    vertical: false,
                }
            })
        })
        .collect();
    let document = oriented.iter().fold((0, 0), |(down, across), p| {
        (down + p.value.votes.0, across + p.value.votes.1)
    });
    for one in &mut oriented {
        let (down, across) = one.value.votes;
        one.value.vertical = if down + across >= 6 {
            down > across
        } else {
            document.0 > document.1
        };
    }
    let body_size = median(
        oriented
            .iter()
            .flat_map(|p| {
                p.value
                    .glyphs
                    .iter()
                    .chain(
                        p.value
                            .aside
                            .iter()
                            .filter(|g| p.value.vertical && g.turn != 180),
                    )
                    .map(|g| g.size)
            })
            .collect(),
    )
    .unwrap_or(0.0);
    let framed: Vec<_> = oriented
        .into_iter()
        .filter_map(|page| {
            failures.run(page, move |mut oriented| {
                if oriented.vertical {
                    // 竖排页里横放的西文和数字跟着本列走。
                    oriented
                        .glyphs
                        .extend(oriented.aside.extract_if(.., |g| g.turn != 180));
                }
                let mut pitches = [Vec::new(), Vec::new()];
                let bands = bands(&oriented.glyphs, oriented.vertical, body_size, &mut pitches);
                Framed {
                    oriented,
                    bands,
                    pitches,
                }
            })
        })
        .collect();
    let mut heads = Heads {
        bands: Vec::new(),
        groups: BTreeMap::new(),
        sides: [0; 2],
        pitches: [0.0; 2],
    };
    let mut all_pitches = [Vec::new(), Vec::new()];
    let pages: Vec<_> = framed
        .into_iter()
        .enumerate()
        .map(|(page, stage)| {
            let parity = stage.page % 2;
            let Framed {
                oriented,
                bands,
                pitches,
            } = stage.value;
            heads.sides[parity as usize] += 1;
            for (at, band) in bands.iter().enumerate() {
                if band.length <= tuning::HEAD_CHARACTERS && !band.note && !band.heading {
                    heads
                        .groups
                        .entry((band.side, parity))
                        .or_default()
                        .push((page, at));
                }
            }
            heads.bands.push(bands);
            for (all, pitches) in all_pitches.iter_mut().zip(pitches) {
                all.extend(pitches);
            }
            Stage {
                page: stage.page,
                remaining: stage.remaining,
                value: oriented,
            }
        })
        .collect();
    heads.pitches = all_pitches.map(|one| median(one).unwrap_or(0.0));
    let heads = Arc::new(heads);
    let pages: Vec<_> = pages
        .into_iter()
        .enumerate()
        .filter_map(|(page, stage)| {
            let (heads, number) = (Arc::clone(&heads), stage.page);
            failures.run(stage, move |mut oriented| {
                let taken = heads.strip(page, number, &mut oriented.glyphs, body_size);
                let marks = oriented
                    .glyphs
                    .iter()
                    .map(|g| mark(g, oriented.vertical))
                    .collect();
                let hint = gutter(&rows(marks));
                (oriented, taken, hint)
            })
        })
        .collect();
    drop(heads);
    // 末页两栏都只剩一两行时，可以借用同侧别页的分栏空白。
    let mut first = [None; 2];
    let mut same_side = [[None; 2]; 2];
    for page in &pages {
        let (oriented, _, hint) = &page.value;
        if let Some(hint) = hint {
            let axis = usize::from(oriented.vertical);
            first[axis].get_or_insert(*hint);
            same_side[axis][page.page as usize % 2].get_or_insert(*hint);
        }
    }
    let mut lines = Vec::new();
    let mut notes = Vec::new();
    let mut taken = Vec::new();
    let mut block = 0;
    let mut remaining = Duration::ZERO;
    for page in pages {
        let number = page.page;
        let axis = usize::from(page.value.0.vertical);
        let hint = same_side[axis][number as usize % 2].or(first[axis]);
        if let Some(done) = failures.run(page, move |(oriented, taken, _)| {
            arrange_page(number, oriented, hint, body_size, taken)
        }) {
            let mut result = done.value;
            for line in &mut result.lines {
                line.block += block;
            }
            block += result.blocks;
            lines.extend(result.lines);
            notes.extend(result.notes);
            taken.extend(result.taken);
            remaining = remaining.saturating_add(done.remaining);
        }
    }
    // 接段需要跨页的信息，计入已排好各页剩下的时间。
    let (blocks, taken) = if lines.is_empty() {
        (Vec::new(), taken)
    } else {
        isolate::run(Some(remaining), move || {
            join_lines(lines, notes, taken, body_size)
        })?
    };
    Ok(Arranged {
        blocks,
        taken,
        unread: failures.pages,
    })
}

fn join_lines(
    lines: Vec<Line>,
    notes: Vec<bool>,
    mut taken: Vec<Taken>,
    body_size: f32,
) -> (Vec<Block>, Vec<Taken>) {
    let pitch = median(
        lines
            .windows(2)
            .filter(|w| w[0].block == w[1].block && w[1].v > w[0].v)
            .map(|w| w[1].v - w[0].v)
            .collect(),
    )
    .unwrap_or(f32::INFINITY);
    let margins = margins(&lines, body_size.max(1.0));

    // 接段。脚注不打断正文的接续，等那一段写完再放。
    let mut out: Vec<Block> = Vec::new();
    let mut open: Option<(Block, usize)> = None;
    let mut waiting: Vec<Block> = Vec::new();
    let mut note_line: Option<usize> = None;
    for (at, one) in lines.iter().enumerate() {
        if notes[at] {
            let continues =
                note_line.is_some_and(|b| lines[b].page == one.page) && !note_mark(&one.text);
            match waiting.last_mut() {
                Some(note) if continues => {
                    if let Some((page, text)) = note.parts.last_mut() {
                        let next = join(text, &one.text, *page, &mut taken);
                        text.push_str(&next);
                    }
                }
                _ => waiting.push(Block {
                    parts: vec![(one.page, one.text.clone())],
                    footnote: true,
                }),
            }
            note_line = Some(at);
            continue;
        }
        let joins = open.as_ref().is_some_and(|&(_, before)| {
            let last = &lines[before];
            let right = margins[before].1;
            let left = margins[at].0;
            let size = last.size.max(one.size);
            (last.size - one.size).abs() <= size * tuning::SIZE_BREAK
                && last.vertical == one.vertical
                && last.u1 - last.u0 >= size * tuning::COLUMN_WIDTH
                && right.is_some_and(|right| {
                    right - last.u1
                        <= (size * tuning::FULL_SLACK).max(first_width(one) + size * 0.6)
                })
                && one.u0 - left <= size * tuning::INDENT
                && !note_mark(&one.text)
                && one.page - last.page <= 1
                && (last.block != one.block
                    || (one.v > last.v && one.v - last.v <= pitch * tuning::PARAGRAPH_GAP))
        });
        match &mut open {
            Some((block, before)) if joins => {
                let last_page = lines[*before].page;
                if let Some((page, text)) = block.parts.last_mut() {
                    let next = join(text, &one.text, last_page, &mut taken);
                    if *page == one.page {
                        text.push_str(&next);
                    } else {
                        block.parts.push((one.page, next));
                    }
                }
                *before = at;
            }
            _ => {
                if let Some((done, before)) = open.take() {
                    out.push(done);
                    // 脚注跟在引它的那一页正文后面。
                    let page = lines[before].page;
                    let ready = waiting
                        .iter()
                        .take_while(|n| n.parts.first().is_some_and(|p| p.0 <= page))
                        .count();
                    out.extend(waiting.drain(..ready));
                }
                open = Some((
                    Block {
                        parts: vec![(one.page, one.text.clone())],
                        footnote: false,
                    },
                    at,
                ));
            }
        }
    }
    out.extend(open.map(|(block, _)| block));
    out.extend(waiting);
    (out, taken)
}
