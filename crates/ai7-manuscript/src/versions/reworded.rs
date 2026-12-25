//! 恢复退掉的一处接受，之后又改判了：那几个字照后来的处置，不照恢复以前。
//!
//! 做法是先把“恢复以前”那个样子里的这几处换好，再拿它去返回。这一段别的字照样退回去。

use std::collections::HashMap;

use ai7_protocol::{
    error::ServiceError,
    ids::{MarkId, ParagraphId},
    ops::manuscript::{Anchor, Anchored},
};
use ai7_text::{TextRange, utf16_len};

use super::places::Spot;
use crate::{paragraphs::Paragraph, record::corrupt};

/// 恢复以前的稿面上，有一处要换成别的字。
pub(super) struct Reworded {
    pub mark: MarkId,
    pub at: Spot,
    pub text: String,
    /// 夹在这几个字里面的注号和图，位置从这几个字的开头数。
    pub inside: Vec<Anchor>,
}

/// 每一段里要换的几处，按先后排，不重叠。
#[derive(Default)]
pub(super) struct Rewordings(HashMap<ParagraphId, Vec<Reworded>>);

impl Rewordings {
    pub(super) fn new(all: Vec<Reworded>) -> Self {
        let mut found: HashMap<ParagraphId, Vec<Reworded>> = HashMap::new();
        for one in all {
            found.entry(one.at.paragraph).or_default().push(one);
        }
        for some in found.values_mut() {
            some.sort_by_key(|one| (one.at.start, one.at.end));
            // 叠在一起的，换了前一处，后一处的字就不在了。
            let mut end = 0;
            some.retain(|one| {
                let apart = one.at.start >= end;
                if apart {
                    end = one.at.end;
                }
                apart
            });
        }
        Self(found)
    }

    /// 把恢复以前的样子里的这几处换掉。
    pub(super) fn apply(&self, before: &mut [Paragraph]) -> Result<(), ServiceError> {
        for one in before {
            for change in self.0.get(&one.id).into_iter().flatten().rev() {
                reword(one, change)?;
            }
        }
        Ok(())
    }

    /// 恢复以前的一处，换过以后在哪里。碰到换掉的字的是空的。
    pub(super) fn shifted(&self, spot: Spot) -> Option<Spot> {
        let mut shifted = spot;
        for one in self.0.get(&spot.paragraph).into_iter().flatten() {
            if one.at.end <= spot.start {
                let to = |at: u32| at + utf16_len(&one.text) - (one.at.end - one.at.start);
                shifted.start = to(shifted.start);
                shifted.end = to(shifted.end);
            } else if one.at.start < spot.end {
                return None;
            }
        }
        Some(shifted)
    }

    /// 这一条的字换过以后在哪里。它的字没有要换的是空的。
    pub(super) fn of(&self, mark: MarkId) -> Option<Spot> {
        self.0.values().find_map(|some| {
            // 前面换过的几处，一共长出来多少、缩回去多少。
            let (mut longer, mut shorter) = (0, 0);
            for one in some {
                let length = utf16_len(&one.text);
                if one.mark == mark {
                    let start = one.at.start + longer - shorter;
                    return Some(Spot {
                        start,
                        end: start + length,
                        ..one.at
                    });
                }
                longer += length;
                shorter += one.at.end - one.at.start;
            }
            None
        })
    }
}

/// 换掉一处的字，锚点跟着走。
fn reword(one: &mut Paragraph, change: &Reworded) -> Result<(), ServiceError> {
    let old = TextRange::new(change.at.start, change.at.end);
    let front = TextRange::new(0, old.start);
    let bytes = |range: TextRange| range.slice(&one.text).map(str::len).map_err(|_| corrupt());
    let (start, length) = (bytes(front)?, bytes(old)?);
    one.text.replace_range(start..start + length, &change.text);
    let mut anchors = one.anchors()?;
    if anchors.is_empty() {
        return Ok(());
    }
    let new_end = old.start + utf16_len(&change.text);
    // 和改稿一样：夹在里头的靠到后面，不丢。原来夹在哪两个字中间的，再放回那里。
    let to = |at: u32| match at {
        at if at <= old.start => at,
        at => at.max(old.end) - old.end + new_end,
    };
    for anchor in &mut anchors {
        let inside = change.inside.iter().find(|one| one.what == anchor.what);
        anchor.at = match inside {
            Some(inside) if old.start <= anchor.at && anchor.at <= old.end => old.start + inside.at,
            _ => to(anchor.at),
        };
        if let Anchored::Field { end } = &mut anchor.what {
            *end = to(*end);
        }
    }
    anchors.sort_by_key(|anchor| anchor.at);
    one.set_anchors(&anchors)
}
