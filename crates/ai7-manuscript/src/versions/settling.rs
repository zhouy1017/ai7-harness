//! 正文整个换掉以后，每条标记该是什么样子（FR-MS-071）。
//!
//! 决定的记录一条也不动，只看它们现在还对不对得上稿面：
//!
//! - 接受过、改上去的字退掉了的，转回待处置；编辑改过再接受的、照批注自己动手改了的，另算一种；
//! - 拒绝过的仍是拒绝，没有受影响的不变；
//! - 位置跟着字走，找不到原文的标成位置待确认，不丢。

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ParagraphId},
};
use ai7_store::{parse, unreadable};
use rusqlite::Connection;
use serde_json::{Map, Value, json};

use super::places::{Applied, Places, Spot, When};
use crate::{
    edit::MarkStep,
    paragraphs::Paragraph,
    record::{corrupt, json as from_json},
};

/// 这一次把一条标记怎么了。库里存的就是这些名字，见 `restore_marks` 表。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Effect {
    /// 接受过，字退回了，转回待处置。
    Reopened,
    /// 编辑自己改的字退掉了，转回待处置。
    Edited,
    /// 找不到原文，位置待确认。
    Unplaced,
    /// 处置还是原来那样，只是那里的字换过，位置跟着字走。
    Moved,
    /// 从恢复返回时还原。
    Back,
}

impl Effect {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Reopened => "reopened",
            Self::Edited => "edited",
            Self::Unplaced => "unplaced",
            Self::Moved => "moved",
            Self::Back => "back",
        }
    }
}

/// 一条要跟着变的标记。
#[derive(Debug, Clone)]
pub(super) struct Settled {
    pub mark: MarkId,
    pub paragraph: ParagraphId,
    pub now: Value,
    /// 要变成的样子。空的是删掉。
    pub then: Option<Value>,
    pub effect: Effect,
}

impl Settled {
    /// 交给 `ai7_marks::put_back`：它把标记放回 `before` 的样子。
    pub(super) fn step(self) -> MarkStep {
        MarkStep {
            mark: self.mark,
            paragraph: self.paragraph,
            before: self.then,
            after: Some(self.now),
        }
    }

    /// 变完以后等着编辑重新确认位置。处置过的不算，没经过复审的本来就不列出来。
    pub(super) fn needs_placing(&self) -> bool {
        self.then.as_ref().is_some_and(|then| {
            let look = Look(then);
            !look.placed()
                && Look(&self.now).placed()
                && look.text("state") == Some("open")
                && !look.source().contains_key("unreviewed")
        })
    }
}

/// 标记的样子，和 `ai7_marks::snapshot` 是同一种写法，先后也一样。
pub(super) struct Look<'a>(pub &'a Value);

impl<'a> Look<'a> {
    pub(super) fn text(&self, key: &str) -> Option<&'a str> {
        self.0[key].as_str()
    }

    pub(super) fn placed(&self) -> bool {
        self.0["placed"] == 1
    }

    pub(super) fn quote(&self) -> &'a str {
        self.text("quote").unwrap_or_default()
    }

    pub(super) fn spot(&self) -> Result<Spot, ServiceError> {
        let number = |key: &str| self.0[key].as_u64().and_then(|at| u32::try_from(at).ok());
        Ok(Spot {
            paragraph: parse(self.text("paragraph").ok_or_else(corrupt)?)?,
            start: number("range_start").ok_or_else(corrupt)?,
            end: number("range_end").ok_or_else(corrupt)?,
        })
    }

    /// 读不懂的来源当作没有写，标记照样跟着走。
    pub(super) fn source(&self) -> Map<String, Value> {
        let text = self.text("source").unwrap_or_default();
        serde_json::from_str(text).unwrap_or_default()
    }
}

/// 放到新的一处，原文是 `quote`。冲突说的是“这处字被另一条改掉了”，字回来了就不算了。
pub(super) fn put(look: &mut Value, spot: Spot, quote: &str) {
    look["paragraph"] = json!(spot.paragraph.to_string());
    look["range_start"] = json!(spot.start);
    look["range_end"] = json!(spot.end);
    look["placed"] = json!(1);
    look["quote"] = json!(quote);
    let mut source = Look(look).source();
    if source.remove("conflict").is_some() {
        look["source"] = json!(Value::Object(source).to_string());
    }
}

/// 一次处置，和它在要换成的样子以前还是以后。
pub(super) struct Decided {
    pub applied: Option<String>,
    pub when: When,
}

/// 这条标记以后是什么样子，算哪一种。不用变的是空的。
///
/// `decided` 是现在这个处置是什么时候定的，后定的在前，空的是没有处置过，或者说不清。
pub(super) fn settle(
    places: &Places,
    now: &Value,
    decided: &[Decided],
    taken: &mut Vec<Spot>,
) -> Result<Option<(Value, Effect)>, ServiceError> {
    let look = Look(now);
    let last = look.spot()?;
    if let Some((spot, quote, effect)) = undone(places, &look, last, decided, taken) {
        let mut then = now.clone();
        then["state"] = json!("open");
        then["quote"] = json!(quote);
        match spot {
            Some(spot) => {
                put(&mut then, spot, &quote);
                taken.push(spot);
            }
            None => then["placed"] = json!(0),
        }
        return Ok(Some((then, effect)));
    }
    let Some(around) = places.around(last.paragraph) else {
        return Ok(None);
    };
    // 处置完的，原文被换掉是正常的，不去别处另找一样的字。
    let settled = matches!(look.text("state"), Some("accepted" | "resolved"));
    if settled && !look.placed() {
        return Ok(None);
    }
    let mut then = now.clone();
    match around.follow(last, look.placed(), look.quote()) {
        Some(spot) => put(&mut then, spot, look.quote()),
        None => then["placed"] = json!(0),
    }
    if then == *now {
        return Ok(None);
    }
    let effect = if look.placed() && then["placed"] == 0 {
        Effect::Unplaced
    } else {
        Effect::Moved
    };
    Ok(Some((then, effect)))
}

/// 处置时改过的字是不是退掉了：原来的字现在在哪里，原文是什么，算哪一种。
fn undone(
    places: &Places,
    look: &Look<'_>,
    last: Spot,
    decided: &[Decided],
    taken: &[Spot],
) -> Option<(Option<Spot>, String, Effect)> {
    let latest = decided.first()?;
    let quote = look.quote();
    match (look.text("state")?, look.text("replacement")) {
        ("accepted", Some(replacement)) => {
            // 退回以后换一种改法再接受过的，从恢复返回以后稿面上可能还是头一种。看稿面上是哪一种。
            let shown = |one: &&Decided| {
                let text = one.applied.as_deref().unwrap_or(replacement);
                places.kin(last.paragraph).any(|near| near.had(text))
            };
            let chosen = decided.iter().find(shown).unwrap_or(latest);
            let own = chosen.applied.as_deref();
            let source = look.source();
            // 旧库把写进稿件的建议的原文改记成了改后的字，见 `ai7_marks::before`。
            let before = source
                .get("legacy")
                .and_then(|legacy| legacy["before"].as_str());
            let (quote, text) = match before.filter(|before| *before != quote) {
                Some(before) => (before, quote),
                None => (quote, own.unwrap_or(replacement)),
            };
            // 早就接受了的，换成的样子里本该有这几个字。一个也没有，那一版多半是在退回它的时候存的。
            let (now, then) = match text {
                "" => (0, 0),
                _ => places
                    .kin(last.paragraph)
                    .map(|one| one.counts(text))
                    .fold((0, 0), |all, one| (all.0 + one.0, all.1 + one.1)),
            };
            let gone = then == 0;
            let applied = Applied {
                quote,
                text,
                last,
                when: if gone && !text.is_empty() {
                    When::After
                } else {
                    chosen.when
                },
                gone,
                // 一个字的到处都有，说明不了什么。
                elsewhere: now == 1 && then > 0 && text.chars().nth(1).is_some(),
            };
            // 换成的是它以前另一种接受过的样子，仍是接受着。
            let other = |one: &Decided| {
                let other = one.applied.as_deref().unwrap_or(replacement);
                let mut near = places.kin(last.paragraph);
                other != text && near.any(|one| one.has(other) && !one.had(other))
            };
            if decided.iter().any(other) {
                return None;
            }
            let mut near = places.kin(last.paragraph);
            let spot = near.find_map(|around| around.taken_back(&applied, taken))?;
            let effect = if own.is_some_and(|own| own != replacement) {
                Effect::Edited
            } else {
                Effect::Reopened
            };
            Some((spot, quote.to_owned(), effect))
        }
        ("accepted" | "resolved", None) if latest.when != When::Before => {
            let spot = places.around(last.paragraph)?.retyped(quote, last, taken)?;
            Some((Some(spot), quote.to_owned(), Effect::Edited))
        }
        _ => None,
    }
}

const MARKS: &str = "SELECT id, paragraph, json_object(
         'kind', kind, 'paragraph', paragraph, 'range_start', range_start, 'range_end', range_end,
         'placed', placed, 'quote', quote, 'replacement', replacement, 'body', body,
         'state', state, 'finding', finding, 'round', round, 'source', source,
         'created_at', created_at, 'format', format)
     FROM marks WHERE manuscript = ?1 ORDER BY paragraph, range_start, id";

/// 这部稿件的标记里 `wanted` 要的那些，现在的样子。
///
/// 只读不写。预览拿不到写入，用不了 `ai7_marks::snapshot`，所以照它的写法在这里成批读；
/// 记进账里的仍是 `snapshot` 给的。
pub(super) fn marks(
    connection: &Connection,
    manuscript: ManuscriptId,
    wanted: impl Fn(MarkId, ParagraphId) -> bool,
) -> Result<Vec<(MarkId, ParagraphId, Value)>, ServiceError> {
    let mut query = connection.prepare_cached(MARKS).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    let mut found = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        let (mark, paragraph) = (parse(&text(0)?)?, parse(&text(1)?)?);
        if wanted(mark, paragraph) {
            found.push((mark, paragraph, from_json(&text(2)?)?));
        }
    }
    Ok(found)
}

const DECIDED: &str = "SELECT applied, at, seq FROM mark_decisions
     WHERE mark = ?1 AND decision = ?2 ORDER BY seq DESC";

/// 现在这个处置是哪一次定的，以前也这样定过的跟在后面。`when` 拿它的时间和次序去比。
///
/// 撤销会把处置退回去，却不删记录，所以认的是和现在的状态相同的最后一次，不是最后一次。
pub(super) fn decided(
    connection: &Connection,
    mark: MarkId,
    state: &str,
    when: impl Fn(i64, i64) -> When,
) -> Result<Vec<Decided>, ServiceError> {
    let mut query = connection.prepare_cached(DECIDED).map_err(unreadable)?;
    let rows = query
        .query_map([&mark.to_string(), state], |row| {
            Ok(Decided {
                applied: row.get(0)?,
                when: when(row.get(1)?, row.get(2)?),
            })
        })
        .map_err(unreadable)?;
    rows.collect::<Result<_, _>>().map_err(unreadable)
}

/// 全部标记对着换过的稿面过一遍，要变的列出来。`when` 空的只挪位置，不动处置。
pub(super) fn settle_all(
    connection: &Connection,
    manuscript: ManuscriptId,
    places: &Places,
    when: Option<&dyn Fn(i64, i64) -> When>,
) -> Result<Vec<Settled>, ServiceError> {
    let near = |_, paragraph| places.near(paragraph);
    let mut taken = Vec::new();
    let mut found = Vec::new();
    for (mark, paragraph, now) in marks(connection, manuscript, near)? {
        let decided = match (Look(&now).text("state"), when) {
            (None | Some("open"), _) | (_, None) => Vec::new(),
            (Some(state), Some(when)) => decided(connection, mark, state, when)?,
        };
        let settled = settle(places, &now, &decided, &mut taken)?.or_else(|| {
            // 字换过，标记碰巧还是原来那样，也记下来：返回的时候才放得回一样的位置。
            let changed = || places.around(paragraph).is_some_and(|one| one.changed());
            (when.is_some() && changed()).then(|| (now.clone(), Effect::Moved))
        });
        if let Some((then, effect)) = settled {
            found.push(Settled {
                mark,
                paragraph,
                now,
                then: Some(then),
                effect,
            });
        }
    }
    Ok(found)
}

const SEAMS: &str = "SELECT kept_paragraph, other_paragraph FROM seams WHERE manuscript = ?1";

/// 拆过、并过的：哪两段曾经是一段。一次读完整张表，不值得为它建索引，所以不在 `QUERIES` 里。
pub(super) fn places(
    connection: &Connection,
    manuscript: ManuscriptId,
    now: &[Paragraph],
    then: &[Paragraph],
) -> Result<Places, ServiceError> {
    let mut query = connection.prepare_cached(SEAMS).map_err(unreadable)?;
    let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
    let mut seams = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
        seams.push((parse(&text(0)?)?, parse(&text(1)?)?));
    }
    Ok(Places::new(now, then, &seams))
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[MARKS, DECIDED];
