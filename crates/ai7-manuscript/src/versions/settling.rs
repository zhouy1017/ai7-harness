//! 正文整个换掉以后，每条标记该是什么样子（FR-MS-071）。
//!
//! 决定的记录一条也不动，只看它们现在还对不对得上稿面：
//!
//! - 接受过、改上去的字退掉了的，转回待处置；编辑改过再接受的、照批注自己动手改了的，另算一种；
//! - 拒绝过的仍是拒绝，没有受影响的不变；
//! - 位置跟着字走，找不到原文的标成位置待确认，不丢。
//!
//! 换成的那一版记着当时的标记的（[`MarkThen`]），位置和原文照记录，不去比字；上面几条只给没有记着的用。

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ParagraphId},
    ops::marks::MarkState,
};
use ai7_store::{parse, unreadable};
use rusqlite::Connection;
use serde_json::{Map, Value, json};

use super::{
    places::{Added, Applied, Places, Spot, Stretch, When},
    recorded::MarkThen,
    written::Where,
};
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
    /// 那里的字换过，位置跟着换。处置多半还是原来那样；换成的那一版里已经接受了的，回到已接受。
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
    /// 变完以后还接受着的，写进稿件的字在哪里。不知道的是空的。
    pub wrote: Option<Where>,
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

    /// 改前的原文，和 [`quote`](Self::quote) 不一样的才有：旧库把写进稿件的建议的原文改记成了改后的字，
    /// 见 `ai7_marks::before`。
    fn before(&self) -> Option<String> {
        let source = self.source();
        let before = source.get("legacy")?["before"].as_str()?;
        (before != self.quote()).then(|| before.to_owned())
    }

    /// 写进了稿件的是哪几个字，和 `recorded` 里读的是同一处：接受着的建议才有，转成了批注、字还在稿面上的也有。
    /// 早先的程序接受的没有记着，是空的。
    pub(super) fn words(&self) -> Option<String> {
        let accepted = self.text("state") == Some("accepted");
        if self.text("replacement").is_some() {
            if !accepted {
                return None;
            }
            if self.before().is_some() {
                return Some(self.quote().to_owned());
            }
        }
        Some(self.source().get("words")?.as_str()?.to_owned())
    }

    /// 这条标记的字写进了稿件。早先的程序接受的没有记着是哪几个，也算。
    pub(super) fn wrote(&self) -> bool {
        let accepted = self.text("state") == Some("accepted");
        accepted && self.text("replacement").is_some() || self.words().is_some()
    }

    /// 建议转成了批注，字还在稿面上：当作接受着的建议。不是这样的是空的。
    fn as_accepted(&self) -> Option<Value> {
        if self.text("replacement").is_some() {
            return None;
        }
        let words = self.words()?;
        let mut accepted = self.0.clone();
        accepted["replacement"] = json!(words);
        accepted["state"] = json!("accepted");
        Some(accepted)
    }

    /// 读不懂的来源当作没有写，标记照样跟着走。
    pub(super) fn source(&self) -> Map<String, Value> {
        let text = self.text("source").unwrap_or_default();
        serde_json::from_str(text).unwrap_or_default()
    }
}

/// 建议原来要改的那几个字。
pub(super) fn original(look: &Look<'_>) -> String {
    look.before().unwrap_or_else(|| look.quote().to_owned())
}

/// [`Look::as_accepted`] 认完以后换回批注：`now` 是批注现在的样子。字退掉了的重新打开，没有退掉的处置不变；
/// 拒绝过的仍是拒绝。
fn as_comment(now: &Value, mut then: Value) -> Value {
    then["replacement"] = Value::Null;
    if then["state"] == "accepted" || now["state"] == "rejected" {
        then["state"] = now["state"].clone();
    }
    then
}

/// 写进稿件的是哪几个字，记在 `source.words`，和 `ai7_marks` 处置时写的是同一处。`None` 是去掉。来源读不懂的不动。
pub(super) fn say(look: &mut Value, words: Option<&str>) {
    let text = Look(look).text("source").unwrap_or_default();
    let Ok(mut source) = serde_json::from_str::<Map<String, Value>>(text) else {
        return;
    };
    let now = source.get("words").and_then(Value::as_str);
    if now == words || (words.is_some() && Look(look).words().as_deref() == words) {
        return;
    }
    match words {
        Some(words) => source.insert("words".into(), json!(words)),
        None => source.remove("words"),
    };
    look["source"] = json!(Value::Object(source).to_string());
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
#[derive(Debug, Clone)]
pub(super) struct Decided {
    pub applied: Option<String>,
    pub when: When,
    /// 改上去的字准知道是跟着那一段退掉了。空的不等于还在，只是还不知道。
    pub gone: bool,
}

/// 要恢复到的那一版。
pub(super) struct Target<'a> {
    /// 那一版记着的标记，照它办。
    pub recorded: HashMap<MarkId, MarkThen>,
    /// 现在有字写进了稿件的各条。
    pub written: HashMap<MarkId, &'a MarkThen>,
    /// 没有记着的，看处置在那一版以前还是以后。
    pub when: &'a dyn Fn(i64, i64) -> When,
    /// 这台没有处置记录的接受，算在那一版以前还是以后。
    pub unknown: When,
    /// 那一版记过标记。记过的一版里没有的标记，那时还没有，它写进去的字恢复过去一定不在了。
    pub whole: bool,
}

impl Target<'_> {
    /// 换过以后还接受着的一条，写进稿件的字在哪里：照那一版记着的；没有记的，看原来那一处有没有变。
    fn wrote(&self, mark: MarkId, then: &Value, places: &Places<'_>) -> Option<Where> {
        let then = Look(then);
        let now = self.written.get(&mark);
        let own = || now?.applied.clone().filter(|_| then.wrote());
        let words = then.words().or_else(own)?;
        // 那时还没有这一条，它写进去的字不会在那一版的稿面上。
        if self.whole && !self.recorded.contains_key(&mark) {
            return Some(Where::Gone);
        }
        let same = |one: &&MarkThen| one.applied.as_ref() == Some(&words);
        let there = self.recorded.get(&mark).filter(same);
        let there = there.and_then(|one| one.wrote.clone());
        there.or_else(|| {
            now.copied()
                .filter(same)?
                .wrote
                .as_ref()?
                .stays(&words, places)
        })
    }
}

/// 没有记着的标记，一条一条对着换过的稿面过。
pub(super) struct Settling<'a> {
    places: &'a Places<'a>,
    /// 从恢复返回。这时的“以后”是那次恢复以后，那以后改的字都留着，换成的样子里照样有。
    returning: bool,
    /// 退回待处置的放在了哪几处：先挑别处，同一处不放两条建议。
    comments: Vec<Spot>,
    suggestions: Vec<Spot>,
    /// 待处置、只加字的建议放在哪一处，和它现在在哪里。
    gaps: HashMap<Spot, Spot>,
}

impl<'a> Settling<'a> {
    pub(super) fn new(places: &'a Places<'a>) -> Self {
        Self {
            places,
            returning: false,
            comments: Vec::new(),
            suggestions: Vec::new(),
            gaps: HashMap::new(),
        }
    }

    pub(super) fn returning(places: &'a Places<'a>) -> Self {
        Self {
            returning: true,
            ..Self::new(places)
        }
    }

    /// 这条标记以后是什么样子，算哪一种。不用变的是空的。
    ///
    /// `decided` 是现在这个处置是什么时候定的，后定的在前，空的是没有处置过，或者说不清。恢复旧版时，稿面上是
    /// 哪几个字已经知道，头一个就是；返回时不知道，看稿面上有的是哪一次的。
    ///
    /// 建议转成了批注、字还在稿面上的，照接受着的建议去认，认完再换回批注。
    pub(super) fn settle(
        &mut self,
        now: &Value,
        decided: impl Fn(&Value) -> Result<Vec<Decided>, ServiceError>,
    ) -> Result<Option<(Value, Effect)>, ServiceError> {
        if let Some(accepted) = Look(now).as_accepted() {
            let decided = decided(&accepted)?;
            if !decided.is_empty() {
                let settled = self.settle_one(&accepted, &decided)?;
                return Ok(settled.map(|(then, effect)| (as_comment(now, then), effect)));
            }
        }
        self.settle_one(now, &decided(now)?)
    }

    fn settle_one(
        &mut self,
        now: &Value,
        decided: &[Decided],
    ) -> Result<Option<(Value, Effect)>, ServiceError> {
        let look = Look(now);
        let last = look.spot()?;
        if let Some(insertion) = Insertion::of(&look, decided) {
            return Ok(self.settle_added(now, last, &insertion));
        }
        let suggests = look.text("replacement").is_some();
        let taken = if suggests {
            &self.suggestions
        } else {
            &self.comments
        };
        let returning = self.returning;
        let undone = undone(self.places, &look, last, decided, taken, returning);
        // 换成的是它以前另一种接受过的样子，字也就是那一次的。
        let mut now_says = now.clone();
        if let Some(Undone::Other(words)) = &undone {
            say(&mut now_says, Some(words));
        }
        if let Some(Undone::Back(spot, quote, effect)) = undone {
            // 两条一样的建议只找得到一处的，后一条不硬放。
            let alone = suggests && !returning;
            let spot = spot.filter(|spot| !(alone && taken.contains(spot)));
            let mut then = now.clone();
            then["state"] = json!("open");
            say(&mut then, None);
            then["quote"] = json!(quote);
            match spot {
                Some(spot) => {
                    put(&mut then, spot, &quote);
                    if suggests {
                        self.suggestions.push(spot);
                    } else {
                        self.comments.push(spot);
                    }
                }
                None => then["placed"] = json!(0),
            }
            return Ok(Some((then, effect)));
        }
        // 只加字的没有原文可以核对，推不准的不放；早就认不得位置的，也等着编辑来放。
        let adds = !self.returning && waits_to_add(&look);
        let there = match self.places.around(last.paragraph) {
            _ if adds && !look.placed() => return Ok(None),
            Some(around) if adds => around.point(last),
            None if adds => Some(last),
            // 处置完的，原文被换掉是正常的，不去别处另找一样的字。
            Some(around) if look.placed() || !settled(&look) => {
                around.follow(last, look.placed(), look.quote())
            }
            _ => return Ok(changed(now, now_says)),
        };
        let there = there.filter(|there| !adds || self.vacant(*there, last));
        let mut then = now_says;
        match there {
            Some(spot) => put(&mut then, spot, look.quote()),
            None => then["placed"] = json!(0),
        }
        Ok(changed(now, then))
    }

    /// 照记录放好了的一条，占住它那一处。
    fn keep(&mut self, now: &Value, then: &Value) -> Result<(), ServiceError> {
        let look = Look(then);
        if look.placed() && waits_to_add(&look) {
            self.gaps.insert(look.spot()?, Look(now).spot()?);
        }
        Ok(())
    }

    /// 只加字的建议放不放得到这一处。两条原来不在一处的，挤到了一处，说不清谁先谁后，后来的不放。
    fn vacant(&mut self, there: Spot, last: Spot) -> bool {
        *self.gaps.entry(there).or_insert(last) == last
    }

    /// 接受过的只加字的建议。
    fn settle_added(
        &mut self,
        now: &Value,
        last: Spot,
        insertion: &Insertion<'_>,
    ) -> Option<(Value, Effect)> {
        let Some(around) = self.places.around(last.paragraph) else {
            return self.settle_moved_out(now, last, insertion);
        };
        let words = if self.returning {
            insertion.words(around, last)
        } else {
            insertion.tried[0].0
        };
        // 返回到的样子里可能是它用过的别的改法；恢复旧版碰巧有那几个字的，说明不了什么。
        let (when, others) = if self.returning {
            let others = insertion.tried.iter().map(|one| one.0);
            (When::Before, others.collect())
        } else {
            (insertion.when(words), Vec::new())
        };
        let look = Look(now);
        let mut added = around.added(last, look.placed(), words, &others, when);
        if when == When::Before && matches!(added, Added::Gone(_)) {
            added = self.carried_off(last, words).unwrap_or(added);
        }
        if insertion.gone && matches!(added, Added::Still(_)) {
            added = Added::Gone(None);
        }
        let mut then = now.clone();
        match added {
            Added::Still(Some(mut spot)) => {
                if look.quote().is_empty() {
                    spot.start = spot.end;
                }
                put(&mut then, spot, look.quote());
            }
            Added::Still(None) => then["placed"] = json!(0),
            Added::Gone(spot) => return Some(self.reopen_added(now, last, spot, insertion, words)),
        }
        changed(now, then)
    }

    /// 自己这一段没有变的：加上的字早就剪到了别的段。接受在换成的那一版以后，字现在稿面上有、换过以后全书都
    /// 没有了，就是这一次退掉的，转回待处置，还在原来加字的地方。别的都和换稿面不相干。
    fn settle_moved_out(
        &mut self,
        now: &Value,
        last: Spot,
        insertion: &Insertion<'_>,
    ) -> Option<(Value, Effect)> {
        let words = insertion.tried[0].0;
        let taken_back =
            !self.returning && insertion.when(words) != When::Before && self.places.vanished(words);
        if !(taken_back || insertion.gone) {
            return None;
        }
        let gap = Spot {
            start: last.end,
            ..last
        };
        let spot = Look(now).placed().then_some(gap);
        Some(self.reopen_added(now, last, spot, insertion, words))
    }

    /// 加上的 `words` 退掉了，转回待处置。`spot` 是当初加字的地方，放不准的是空的。
    fn reopen_added(
        &mut self,
        now: &Value,
        last: Spot,
        spot: Option<Spot>,
        insertion: &Insertion<'_>,
        words: &str,
    ) -> (Value, Effect) {
        let mut then = now.clone();
        then["state"] = json!("open");
        say(&mut then, None);
        then["quote"] = json!("");
        match spot.filter(|spot| !self.gaps.contains_key(spot)) {
            Some(spot) => {
                self.gaps.insert(spot, last);
                put(&mut then, spot, "");
            }
            None => then["placed"] = json!(0),
        }
        let own = insertion.replacement != words && !insertion.old;
        let effect = if own {
            Effect::Edited
        } else {
            Effect::Reopened
        };
        (then, effect)
    }

    /// 早就接受了的，改上去的字没有了，是因为拆过并过的段又换了地方：现在只有这一处，换过以后曾经和它是
    /// 一段的里头还有，仍算接受着。一个字的到处都有，说明不了什么。返回以外，不照这几个字去定位置。
    fn carried_off(&self, last: Spot, words: &str) -> Option<Added> {
        words.chars().nth(1)?;
        let near = || self.places.kin(last.paragraph);
        let (now, then) = near()
            .map(|one| one.counts(words))
            .fold((0, 0), |all, one| (all.0 + one.0, all.1 + one.1));
        (now < 2 && then > 0).then(|| {
            let only = near().find_map(|one| one.only(words));
            Added::Still(only.filter(|_| then == 1 && self.returning))
        })
    }
}

/// 待处置、只加字的建议。
fn waits_to_add(look: &Look<'_>) -> bool {
    let adds = look.text("replacement").is_some() && look.quote().is_empty();
    adds && look.text("state") == Some("open")
}

/// 处置完了的。拒绝的不算，它的原文还在稿件里。
fn settled(look: &Look<'_>) -> bool {
    matches!(look.text("state"), Some("accepted" | "resolved"))
}

/// 变了的样子，和算哪一种。
fn changed(now: &Value, then: Value) -> Option<(Value, Effect)> {
    if then == *now {
        return None;
    }
    let effect = if Look(now).placed() && then["placed"] == 0 {
        Effect::Unplaced
    } else {
        Effect::Moved
    };
    Some((then, effect))
}

/// 接受过的、只加字的建议。它没有原文，改上去的字要从位置去认。
struct Insertion<'a> {
    replacement: &'a str,
    /// 旧库带来的：原文记的是改上去的字，位置也盖着它们。
    old: bool,
    /// 用过的每一种字，后用的在前，和那是在换成的样子以前还是以后。
    tried: Vec<(&'a str, When)>,
    /// 见 [`Decided::gone`]。
    gone: bool,
}

impl<'a> Insertion<'a> {
    fn of(look: &Look<'a>, decided: &'a [Decided]) -> Option<Self> {
        let latest = decided.first()?;
        let replacement = look.text("replacement")?;
        if look.text("state") != Some("accepted") {
            return None;
        }
        let quote = look.quote();
        let old = !quote.is_empty() && look.before().is_some_and(|before| before.is_empty());
        let tried: Vec<_> = if old {
            vec![(quote, latest.when)]
        } else {
            let words = |one: &'a Decided| one.applied.as_deref().unwrap_or(replacement);
            decided.iter().map(|one| (words(one), one.when)).collect()
        };
        let adds = (old || quote.is_empty()) && tried.iter().all(|(words, _)| !words.is_empty());
        adds.then_some(Self {
            replacement,
            old,
            tried,
            gone: latest.gone,
        })
    }

    /// 稿面上是哪一种：先看位置前面，再看附近。
    fn words(&self, around: &Stretch, last: Spot) -> &'a str {
        let all = || self.tried.iter().map(|one| one.0);
        all()
            .find(|words| around.ends_with(last, words))
            .or_else(|| all().find(|words| around.had(words)))
            .unwrap_or(self.tried[0].0)
    }

    /// 接受在换成的样子以前还是以后。用同样的字接受过几次、有前有后的，说不清。
    fn when(&self, words: &str) -> When {
        let mut all = self.tried.iter().filter(|one| one.0 == words);
        let first = all.next().map_or(When::SameSecond, |one| one.1);
        if all.all(|one| one.1 == first) {
            first
        } else {
            When::SameSecond
        }
    }
}

/// 那一版记着的一条：位置、原文、冲突、改上去的字照记录。处置照稿面定：
///
/// - 那时还没有接受、现在接受了的，字已经退掉，转回待处置；照批注自己动手改过的也一样；
/// - 那时接受了、现在不是的，字又在稿面上，算已接受，免得同一处改两遍。后来转成了批注的也一样，转回来还是接受着的；
/// - 其余不变，拒绝过的仍是拒绝。
///
/// `written` 是现在改上去的字。
pub(super) fn as_recorded(
    now: &Value,
    was: &MarkThen,
    written: Option<&str>,
) -> Option<(Value, Effect)> {
    let look = Look(now);
    let mut then = now.clone();
    then["paragraph"] = json!(was.position.paragraph.to_string());
    then["range_start"] = json!(was.position.start);
    then["range_end"] = json!(was.position.end);
    then["placed"] = json!(u8::from(was.placed));
    then["quote"] = json!(was.quote);
    let mut source = look.source();
    let conflict = was.conflict.map(|with| json!(with.to_string()));
    if source.get("conflict") != conflict.as_ref() {
        match conflict {
            Some(with) => source.insert("conflict".into(), with),
            None => source.remove("conflict"),
        };
        then["source"] = json!(Value::Object(source).to_string());
    }
    // 那一版的稿面上有没有它改上去的字。
    let there = was.applied.is_some();
    let by_hand = was.state == MarkState::Open && was.placed && !look.placed();
    let replacement = look.text("replacement");
    let turned = match look.text("state") {
        Some("accepted") if !there && (replacement.is_some() || written.is_some()) => {
            let own = replacement.is_some_and(|words| written.is_some_and(|own| own != words));
            Some((
                "open",
                if own {
                    Effect::Edited
                } else {
                    Effect::Reopened
                },
            ))
        }
        Some(state) if there && state != "accepted" => {
            // 那时已经转成批注、编辑又重新打开了的，字虽然在，处置还照编辑的。
            let accepted = replacement.is_some() || was.state == MarkState::Accepted;
            accepted.then_some(("accepted", Effect::Moved))
        }
        Some("accepted" | "resolved") if replacement.is_none() && !there && by_hand => {
            Some(("open", Effect::Edited))
        }
        _ => None,
    };
    if let Some((state, _)) = turned {
        then["state"] = json!(state);
    }
    say(&mut then, was.applied.as_deref());
    match turned {
        Some((_, effect)) => Some((then, effect)),
        None => changed(now, then),
    }
}

/// 处置时改过的字怎么了。
enum Undone {
    /// 退掉了：原来的字现在在哪里，原文是什么，算哪一种。
    Back(Option<Spot>, String, Effect),
    /// 没有退掉，换成了它以前接受时用的另外几个字。
    Other(String),
}

/// 没有变的是空的。
fn undone(
    places: &Places<'_>,
    look: &Look<'_>,
    last: Spot,
    decided: &[Decided],
    taken: &[Spot],
    returning: bool,
) -> Option<Undone> {
    let latest = decided.first()?;
    let quote = look.quote();
    match (look.text("state")?, look.text("replacement")) {
        ("accepted", Some(replacement)) => {
            // 退回以后换一种改法再接受过的，从恢复返回以后稿面上可能还是头一种。看稿面上是哪一种。
            let shown = |one: &&Decided| {
                let text = one.applied.as_deref().unwrap_or(replacement);
                places.kin(last.paragraph).any(|near| near.had(text))
            };
            let shown = returning.then(|| decided.iter().find(shown)).flatten();
            let chosen = shown.unwrap_or(latest);
            let own = chosen.applied.as_deref();
            let before = look.before();
            let (quote, text) = match &before {
                Some(before) => (before.as_str(), quote),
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
            // 换成的是它以前另一种接受过的样子，仍是接受着。那以后才这样接受过的，碰巧有这几个字，不算；回来的是
            // 原文、那几个字本来就是原文里的，也不算。
            let whole = || {
                let mut near = places.kin(last.paragraph);
                near.any(|one| one.has(quote) && !one.had(quote))
            };
            let other = |one: &&Decided| {
                if one.when == When::After && !returning {
                    return false;
                }
                let other = one.applied.as_deref().unwrap_or(replacement);
                let mut near = places.kin(last.paragraph);
                other != text
                    && near.any(|one| one.has(other) && !one.had(other))
                    && !(quote.contains(other) && whole())
            };
            if let Some(other) = decided.iter().find(other) {
                let words = other.applied.as_deref().unwrap_or(replacement);
                return Some(Undone::Other(words.to_owned()));
            }
            let mut near = places.kin(last.paragraph);
            let spot = match near.find_map(|around| around.taken_back(&applied, taken)) {
                Some(spot) => spot,
                // 附近看不出来，字却是这一次从全书里退掉的：剪到了别的段，见 `settle_moved_out`。
                None if latest.gone
                    || !returning
                        && latest.when != When::Before
                        && !text.is_empty()
                        && places.vanished(text) =>
                {
                    Some(last).filter(|last| places.reads(*last, quote))
                }
                None => return None,
            };
            let effect = if own.is_some_and(|own| own != replacement) {
                Effect::Edited
            } else {
                Effect::Reopened
            };
            Some(Undone::Back(spot, quote.to_owned(), effect))
        }
        ("accepted" | "resolved", None) if latest.when != When::Before => {
            let spot = places.around(last.paragraph)?.retyped(quote, last, taken)?;
            Some(Undone::Back(Some(spot), quote.to_owned(), Effect::Edited))
        }
        _ => None,
    }
}

/// 一条条标记：在哪一段，是什么样子。
pub(super) type Marks = Vec<(MarkId, ParagraphId, Value)>;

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
) -> Result<Marks, ServiceError> {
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
                gone: false,
            })
        })
        .map_err(unreadable)?;
    rows.collect::<Result<_, _>>().map_err(unreadable)
}

/// 稿面上的 `words` 排到头一个，别的几次用的字跟在后面。处置记录里没有这样用过的（接受是跟着旧版恢复过来
/// 的，在别的电脑上做的；或者改法后来改写过），也当作接受过一次，时间照 `unknown`。
fn known_first(now: &Value, words: &str, mut decided: Vec<Decided>, unknown: When) -> Vec<Decided> {
    let look = Look(now);
    // 旧库带来的，稿面上是哪几个字写在原文里，不看处置用的字。
    if !decided.is_empty() && look.before().is_some() {
        return decided;
    }
    let replacement = look.text("replacement");
    let same = |one: &Decided| one.applied.as_deref().or(replacement) == Some(words);
    // 用同样的字接受过几次的，仍照先后。
    decided.sort_by_key(|one| !same(one));
    if !decided.first().is_some_and(same) {
        let applied = Some(words.to_owned());
        let one = Decided {
            applied,
            when: unknown,
            gone: false,
        };
        decided.insert(0, one);
    }
    decided
}

/// 标记对着换过的稿面过一遍，要变的列出来。`target` 空的只挪位置，不动处置。`leaving` 是马上要删掉的，
/// 不看它们，也不让它们占地方。
pub(super) fn settle_all(
    connection: &Connection,
    manuscript: ManuscriptId,
    places: &Places<'_>,
    target: Option<&Target<'_>>,
    leaving: &HashSet<MarkId>,
) -> Result<Vec<Settled>, ServiceError> {
    let recorded = |mark: &MarkId| target.and_then(|target| target.recorded.get(mark));
    // 恢复旧版要全部看过：照记录放回去的，字没有变的段里也可能挤到一处；接受以后把字剪到别处的，自己那一段
    // 也可能没有变。
    let every = target.is_some();
    let wanted = |mark, paragraph| !leaving.contains(&mark) && (every || places.near(paragraph));
    let mut all = marks(connection, manuscript, wanted)?;
    // 说得准的先放：照记录的，再是一直待处置、跟着字走的，最后是接受过又退回来的。
    all.sort_by_key(|(mark, _, now)| {
        let accepted = Look(now).text("state") == Some("accepted") || Look(now).words().is_some();
        (recorded(mark).is_none(), accepted)
    });
    let mut settling = Settling::new(places);
    let mut found = Vec::new();
    for (mark, paragraph, now) in all {
        let written = target.and_then(|target| target.written.get(&mark));
        let words = written.and_then(|one| one.applied.as_deref());
        let settled = if let Some(was) = recorded(&mark) {
            let settled = as_recorded(&now, was, words);
            settling.keep(&now, settled.as_ref().map_or(&now, |(then, _)| then))?;
            settled
        } else {
            settling.settle(&now, |now| match (Look(now).text("state"), target) {
                (None | Some("open"), _) | (_, None) => Ok(Vec::new()),
                (Some(state), Some(target)) => {
                    let decided = decided(connection, mark, state, target.when)?;
                    let Some(words) = words else {
                        return Ok(decided);
                    };
                    let mut decided = known_first(now, words, decided, target.unknown);
                    // 早就被编辑删掉、改掉了的，和这一次恢复不相干。不知道在哪里的，那一版里也一定没有。
                    let there = written.and_then(|one| one.wrote.as_ref());
                    if let Some(last) = decided.first_mut() {
                        last.gone = target.whole && there != Some(&Where::Gone);
                    }
                    Ok(decided)
                }
            })?
        };
        let then = settled.as_ref().map_or(&now, |(then, _)| then);
        let wrote = target.and_then(|target| target.wrote(mark, then, places));
        let settled = settled.or_else(|| {
            // 字换过，标记碰巧还是原来那样，也记下来：返回的时候才放得回一样的位置。写进稿件的字不在自己那一段
            // 里的，看它们在的那一段；换了一处的也记。
            let here = written.and_then(|one| one.wrote.as_ref());
            let homes = [here, wrote.as_ref()].into_iter().flatten();
            let mut homes = homes.flat_map(Where::paragraphs).chain([&paragraph]);
            let changed = |id: &ParagraphId| places.around(*id).is_some_and(|one| one.changed());
            let changed = target.is_some() && (here != wrote.as_ref() || homes.any(changed));
            changed.then(|| (now.clone(), Effect::Moved))
        });
        if let Some((then, effect)) = settled {
            found.push(Settled {
                mark,
                paragraph,
                now,
                then: Some(then),
                effect,
                wrote,
            });
        }
    }
    Ok(found)
}

const SEAMS: &str = "SELECT kept_paragraph, other_paragraph FROM seams WHERE manuscript = ?1";

/// 拆过、并过的：哪两段曾经是一段。一次读完整张表，不值得为它建索引，所以不在 `QUERIES` 里。
pub(super) fn places<'a>(
    connection: &Connection,
    manuscript: ManuscriptId,
    now: &[Paragraph],
    then: &'a [Paragraph],
) -> Result<Places<'a>, ServiceError> {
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
