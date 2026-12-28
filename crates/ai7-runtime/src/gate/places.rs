//! 稿件里的哪几处：段落永久编号加段内位置，按 UTF-16 码元数，左闭右开。

use std::collections::HashMap;

use ai7_protocol::{
    ids::ParagraphId,
    work::{
        keys::Digest,
        order::{GapWhy, Span, Spot},
    },
};

/// 稿件里的一段。
///
/// 收一串段落的地方，都要按稿件的先后给，中间不能少：一处从哪段到哪段，靠它才知道当中有哪些段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Para {
    pub id: ParagraphId,
    /// 有多长，按 UTF-16 码元数。
    pub len: u32,
    /// 文字的摘要，用 [`text_digest`](super::text_digest) 算。差一个字就是改过了。
    pub text: Digest,
}

/// 一段里的几截，按先后，互相不重叠也不挨着。
pub(super) type Ranges = Vec<(u32, u32)>;

/// 理顺：排好先后，重叠的、挨着的并起来。空的一截只在没有别的时候留下，那是一个空段。
pub(super) fn tidy(mut ranges: Ranges) -> Ranges {
    ranges.sort_unstable();
    let mut tidied: Ranges = Vec::with_capacity(ranges.len());
    for (start, end) in ranges {
        match tidied.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => tidied.push((start, end)),
        }
    }
    tidied
}

/// `from` 里去掉 `taken` 还剩哪几截。两边都要先理顺。
pub(super) fn minus(from: &[(u32, u32)], taken: &[(u32, u32)]) -> Ranges {
    let mut left = Vec::new();
    for &(start, end) in from {
        let mut at = start;
        for &(from, to) in taken {
            if from >= end {
                break;
            }
            if from > at {
                left.push((at, from));
            }
            at = at.max(to);
        }
        if at < end {
            left.push((at, end));
        }
    }
    left
}

pub(super) fn size(ranges: &[(u32, u32)]) -> u64 {
    ranges
        .iter()
        .map(|(start, end)| u64::from(end - start))
        .sum()
}

/// 把几处拆到每一段上：第几段的哪几截，按稿件先后，重叠的并起来。同样的范围，怎么切都拆成一样的。
///
/// 稿件里没有那一段、超出段末、头尾倒着的，指不准，不猜。
pub(super) fn expand(draft: &[Para], spans: &[Span]) -> Result<Vec<(usize, Ranges)>, GapWhy> {
    let at: HashMap<ParagraphId, usize> = (0..).zip(draft).map(|(at, one)| (one.id, at)).collect();
    let find = |spot: &Spot| {
        let at = at.get(&spot.paragraph).copied();
        at.filter(|&at| spot.offset <= draft[at].len)
            .ok_or(GapWhy::Unplaced {})
    };
    let mut found: Vec<Ranges> = vec![Vec::new(); draft.len()];
    for span in spans {
        let (first, last) = (find(&span.from)?, find(&span.to)?);
        if (first, span.from.offset) > (last, span.to.offset) {
            return Err(GapWhy::Unplaced {});
        }
        for at in first..=last {
            let para = &draft[at];
            let start = if at == first { span.from.offset } else { 0 };
            let end = if at == last { span.to.offset } else { para.len };
            // 只沾到边、一个字没有的不算读过那一段；本来就是空段的算。
            if start < end || para.len == 0 {
                found[at].push((start, end));
            }
        }
    }
    let found = found.into_iter().enumerate();
    Ok(found
        .filter(|(_, ranges)| !ranges.is_empty())
        .map(|(at, ranges)| (at, tidy(ranges)))
        .collect())
}

/// [`expand`] 的反面：前后接得上的几段连成一处。
pub(super) fn join(draft: &[Para], pieces: &[(usize, Ranges)]) -> Vec<Span> {
    let mut spans: Vec<Span> = Vec::new();
    // 上一截正好到第几段的末尾。
    let mut ended = None;
    for (at, ranges) in pieces {
        let Para { id, len, .. } = draft[*at];
        let spot = |offset| Spot {
            paragraph: id,
            offset,
        };
        for &(start, end) in ranges {
            match spans.last_mut() {
                Some(last) if start == 0 && *at > 0 && ended == Some(at - 1) => {
                    last.to = spot(end);
                }
                _ => spans.push(Span {
                    from: spot(start),
                    to: spot(end),
                }),
            }
            ended = (end == len).then_some(*at);
        }
    }
    spans
}
