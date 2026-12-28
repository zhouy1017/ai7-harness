//! 稿件一版里各段的先后：区间的并、交、差照它算，也照它把位置说成“第几章第几段”。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    ops::Range,
};

use ai7_protocol::{
    ids::ParagraphId,
    work::order::{Span, Spot},
};

/// 一段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Block {
    pub paragraph: ParagraphId,
    /// 有几个字，按 UTF-16 码元数。
    pub len: u32,
    /// 在全书第几章，从 1 数。不在哪一章里的没有。
    pub chapter: Option<u32>,
}

/// 一版稿件的全部段落。只记先后和长短，没有文字。
#[derive(Debug, Clone, Default)]
pub struct Layout {
    rows: Vec<Row>,
    at: HashMap<ParagraphId, usize>,
}

#[derive(Debug, Clone, Copy)]
struct Row {
    block: Block,
    /// 前面一共有多长。每段多算一格，算作段尾的换行：上一段的末尾和这一段的开头挨着，空段也占地方。
    start: u64,
    /// 在这一章里第几段，从 1 数。
    number: u32,
}

impl Row {
    fn end(&self) -> u64 {
        self.start + u64::from(self.block.len) + 1
    }
}

impl Layout {
    /// 照稿件里的先后给。
    pub fn new(blocks: impl IntoIterator<Item = Block>) -> Self {
        let mut layout = Self::default();
        let mut counts: BTreeMap<Option<u32>, u32> = BTreeMap::new();
        for block in blocks {
            let number = counts.entry(block.chapter).or_default();
            *number += 1;
            layout.at.insert(block.paragraph, layout.rows.len());
            layout.rows.push(Row {
                block,
                start: layout.rows.last().map_or(0, Row::end),
                number: *number,
            });
        }
        layout
    }

    /// 这一处在不在这一版里：段落认得，没有超出段末，也不是倒着的。
    pub fn knows(&self, span: &Span) -> bool {
        self.range(span).is_some()
    }

    /// 空段也占一格。非空段上的单点没有可读的区间。
    pub(super) fn has_extent(&self, span: &Span) -> bool {
        self.range(span).is_some_and(|range| !range.is_empty())
    }

    /// 并起来，挨着的接成一片。不在这一版里的不算。
    pub fn union(&self, spans: &[Span]) -> Vec<Span> {
        self.spans(self.ranges(spans))
    }

    /// 两边都有的。
    pub fn common(&self, one: &[Span], other: &[Span]) -> Vec<Span> {
        self.minus(one, &self.minus(one, other))
    }

    /// `whole` 里去掉 `taken` 还剩哪些。
    pub fn minus(&self, whole: &[Span], taken: &[Span]) -> Vec<Span> {
        let taken = self.ranges(taken);
        let (mut left, mut next) = (Vec::new(), 0);
        for one in self.ranges(whole) {
            let mut start = one.start;
            while taken.get(next).is_some_and(|gone| gone.end <= start) {
                next += 1;
            }
            for gone in taken[next..].iter().take_while(|gone| gone.start < one.end) {
                if gone.start > start {
                    left.push(start..gone.start);
                }
                start = gone.end;
            }
            if start < one.end {
                left.push(start..one.end);
            }
        }
        self.spans(left)
    }

    pub fn overlap(&self, one: &[Span], other: &[Span]) -> bool {
        touching(&self.ranges(one), &self.ranges(other))
    }

    /// `inner` 是不是整个在 `outer` 里。有一处不在这一版里的不算。
    pub fn within(&self, inner: &[Span], outer: &[Span]) -> bool {
        // 求差会丢掉单点，先逐个查它落在哪里。段尾的点落在本段的换行格，
        // 不借用下一段的开头。空段本身占一格，照普通区间算。
        for span in inner {
            let Some(range) = self.range(span) else {
                return false;
            };
            if range.is_empty() {
                let row = self.rows[self.at[&span.from.paragraph]];
                let point = row.start + u64::from(span.from.offset);
                if !outer
                    .iter()
                    .filter_map(|one| self.range(one))
                    .any(|one| one.contains(&point))
                {
                    return false;
                }
            }
        }
        self.minus(inner, outer).is_empty()
    }

    /// 从头到尾，整本。
    pub fn whole(&self) -> Vec<Span> {
        let end = self.rows.last().map(Row::end);
        self.spans(end.map(|end| 0..end).into_iter().collect())
    }

    /// 这几处所在的那几章，每一章都补全。不在哪一章里的照原样。
    pub fn chapters(&self, spans: &[Span]) -> Vec<Span> {
        let mut all = self.ranges(spans);
        let rows = |one: &Range<u64>| self.row_at(one.start)..=self.row_at(one.end - 1);
        let touched = all.iter().flat_map(rows);
        let touched: BTreeSet<_> = touched
            .filter_map(|at| self.rows[at].block.chapter)
            .collect();
        let inside = self.rows.iter().filter(|row| {
            let chapter = row.block.chapter;
            chapter.is_some_and(|number| touched.contains(&number))
        });
        all.extend(inside.map(|row| row.start..row.end()));
        self.spans(merged(all))
    }

    /// 说成“第 3 章第 2 段到第 16 段”。
    pub fn say(&self, span: &Span) -> String {
        let Some(range) = self.range(span) else {
            return "这一版稿件里找不到的一处".to_owned();
        };
        let (first, last) = if range.is_empty() {
            let row = self.at[&span.from.paragraph];
            (self.rows[row], self.rows[row])
        } else {
            let row = |at| self.rows[self.row_at(at)];
            (row(range.start), row(range.end - 1))
        };
        let chapter = |row: Row| match row.block.chapter {
            Some(number) => format!("第 {number} 章"),
            None => "章外".to_owned(),
        };
        let from = format!("{}第 {} 段", chapter(first), first.number);
        if first.start == last.start {
            from
        } else if first.block.chapter == last.block.chapter {
            format!("{from}到第 {} 段", last.number)
        } else {
            format!("{from}到{}第 {} 段", chapter(last), last.number)
        }
    }

    /// 整整一段。不在这一版里的没有。
    pub fn paragraph(&self, paragraph: ParagraphId) -> Option<Span> {
        let len = self.rows[*self.at.get(&paragraph)?].block.len;
        let spot = |offset| Spot { paragraph, offset };
        Some(Span {
            from: spot(0),
            to: spot(len),
        })
    }

    /// 换成从头数的一段。从一段的末尾起，就是从下一段的开头起；到一段的末尾止，连段尾的换行一起算。
    fn range(&self, span: &Span) -> Option<Range<u64>> {
        let spot = |spot: Spot| {
            let row = self.rows[*self.at.get(&spot.paragraph)?];
            (spot.offset <= row.block.len).then_some((row, spot.offset))
        };
        let ((first, from), (last, to)) = (spot(span.from)?, spot(span.to)?);
        let start = if from == first.block.len && from > 0 {
            first.end()
        } else {
            first.start + u64::from(from)
        };
        let end = if to == last.block.len {
            last.end()
        } else {
            last.start + u64::from(to)
        };
        (start <= end).then_some(start..end)
    }

    /// 排好、并好、不重叠的几段。
    pub(super) fn ranges(&self, spans: &[Span]) -> Vec<Range<u64>> {
        merged(spans.iter().filter_map(|span| self.range(span)).collect())
    }

    fn row_at(&self, at: u64) -> usize {
        self.rows.partition_point(|row| row.start <= at) - 1
    }

    fn spans(&self, ranges: Vec<Range<u64>>) -> Vec<Span> {
        let spot = |row: Row, at: u64| Spot {
            paragraph: row.block.paragraph,
            offset: ((at - row.start) as u32).min(row.block.len),
        };
        ranges
            .into_iter()
            .map(|one| Span {
                from: spot(self.rows[self.row_at(one.start)], one.start),
                to: spot(self.rows[self.row_at(one.end - 1)], one.end),
            })
            .collect()
    }
}

/// 两列排好的，有没有碰着的。
pub(super) fn touching(mut one: &[Range<u64>], mut other: &[Range<u64>]) -> bool {
    while let ([mine, rest @ ..], [theirs, others @ ..]) = (one, other) {
        if mine.end <= theirs.start {
            one = rest;
        } else if theirs.end <= mine.start {
            other = others;
        } else {
            return true;
        }
    }
    false
}

/// 排好，挨着的、重叠的并成一段。空的不要。
fn merged(mut ranges: Vec<Range<u64>>) -> Vec<Range<u64>> {
    ranges.retain(|one| !one.is_empty());
    ranges.sort_by_key(|one| (one.start, one.end));
    let mut merged: Vec<Range<u64>> = Vec::with_capacity(ranges.len());
    for one in ranges {
        match merged.last_mut() {
            Some(last) if one.start <= last.end => last.end = last.end.max(one.end),
            _ => merged.push(one),
        }
    }
    merged
}
