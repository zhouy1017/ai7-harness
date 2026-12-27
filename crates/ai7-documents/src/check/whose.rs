//! 一件事是谁的：结果词前后的人里，哪个是主语，哪个是宾语；没有写出来的，接着前面说。
//!
//! 身份词说的是谁在 `roles.rs`。没有写主语的，按谜底里的那个人算；写了主语、只是认不出的，不替它断定。

use std::{ops::Range, sync::LazyLock};

use ai7_text::Lexicon;

use super::{
    limits::{MODIFIER_CHARS, THING_CHARS},
    people::{Mark, Mention, Rest, Scene, Who, leading, longest, overlap},
    spoilers::{Hit, Sort},
    words::*,
};

/// 这件事是谁的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Owner {
    Target,
    /// 没有写明，接着前面说的就是他。
    Open,
    /// 写了是谁，认不出是不是他；或者前面提过几个人，分不清是哪一个。
    Unsure,
    Other,
}

/// 句子里这个结果说的是不是他。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Verdict {
    Certain,
    /// 说的可能是他；或者是他，但没有真的发生、换了说法。
    Unsure,
    /// 写明了是别人。
    Other,
    /// 只是写在一起，没有连起来。
    Apart,
}

/// 要问的是什么：谁死了、谁被弄死、谁动的手。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Deed {
    Dies,
    Killed,
    Kills,
}

impl Scene<'_> {
    pub(super) fn verdict(&self, hit: &Hit) -> Verdict {
        let role = matches!(hit.sort, Sort::Role | Sort::Victim);
        let unreal = !role
            && (hit.sort == Sort::Maybe || self.denied(&hit.range) || self.unreal(&hit.range));
        // “一座死去的火山，一个沉默的女人：林晚”。
        if hit.sort == Sort::Happened
            && self.describes_a_thing(&hit.range)
            && self.attached(&hit.range).is_none()
        {
            return Verdict::Apart;
        }
        // “林晚写过一篇小说，叫《死于雪夜》”。
        let work = self.text.work(hit.range.start);
        let inside = |one: &Mention| {
            matches!(one.who, Who::Target { .. }) && self.text.work(one.name.start) == work
        };
        let sentence = self.text.sentence(hit.range.start);
        let near = self.within(self.text.sentences(sentence, sentence));
        if work.is_some() && !near.iter().any(inside) {
            return Verdict::Apart;
        }
        if !unreal && let Some(sure) = self.identified(&hit.range, role) {
            return match sure {
                true => Verdict::Certain,
                false => Verdict::Unsure,
            };
        }
        match self.whose(hit) {
            None => Verdict::Apart,
            Some(Owner::Other) => Verdict::Other,
            Some(Owner::Target | Owner::Open) if !unreal => Verdict::Certain,
            Some(_) => Verdict::Unsure,
        }
    }

    /// 这件事是谁的。没有说到谁的，回空。
    fn whose(&self, hit: &Hit) -> Option<Owner> {
        match hit.sort {
            Sort::Happened | Sort::Maybe => self.happened(&hit.range),
            Sort::Killed => self.killed(&hit.range),
            Sort::Attached => self.attached(&hit.range).or_else(|| self.body(&hit.range)),
            Sort::Role | Sort::Victim => self.role(&hit.range),
            Sort::Attacked => self.kills(&hit.range, true),
            Sort::Slew => self.kills(&hit.range, false),
            Sort::Not => None,
        }
    }

    fn happened(&self, hit: &Range<usize>) -> Option<Owner> {
        let follows = self.text.chars.get(hit.end);
        let itself = hit.len() == 1
            && self.text.chars[hit.start] == '死'
            && follows.is_some_and(|c| DEATH_ITSELF.contains(*c))
            && self.text.sentence(hit.start) == self.text.sentence(hit.end);
        // “林晚死也不肯”不是说她死了，“林晚的死都怪周砚”是。
        let stubborn = itself
            && follows.is_some_and(|c| "也都不".contains(*c))
            && !matches!(
                self.text.chars.get(hit.start.wrapping_sub(1)),
                Some('的' | '之')
            );
        // “死的不是林晚”。
        let rest = self.slice(hit.end..self.text.clause_range(hit.start).end);
        let other = rest
            .strip_prefix('的')
            .is_some_and(|rest| rest[leading(REALLY, rest)..].starts_with("不是"));
        if other || stubborn || itself && self.attached(hit).is_none() {
            return None;
        }
        // “有人用枕头闷死了林晚”。
        if KILLED_OR_DIED.contains(&self.slice(hit.clone()).as_str())
            && let Some(object) = self.object(hit, Deed::Killed)
        {
            return Some(object);
        }
        let owner = self.owner(hit, Deed::Dies);
        // “如果明天就会死去，你最想见谁”：没有说是谁。
        let nobody = owner == Owner::Open && self.supposed(hit.start);
        (!nobody).then_some(owner)
    }

    pub(super) fn who(mention: &Mention) -> Owner {
        match mention.who {
            Who::Target { .. } => Owner::Target,
            Who::Same => Owner::Open,
            Who::Named | Who::Kin | Who::Other => Owner::Other,
        }
    }

    /// 后面跟着一个分句专门点出是谁：“有人死了，那人正是林晚”“真凶露面了。就是周砚”。
    /// 点出来了、但前面说的不止一个人的，回否。
    fn identified(&self, hit: &Range<usize>, role: bool) -> Option<bool> {
        let sentence = self.text.sentence(hit.start);
        let mut at = self.text.clause_range(hit.start).end;
        // “老人临死前见的最后一个人，正是林晚”“凶手的下一个目标，正是周砚”：点出的是另一个人。
        let rest = self.slice(hit.end..at);
        let verb = rest[leading(REALLY, &rest)..].trim_start_matches(['并', '不']);
        let equals = IS.iter().any(|word| verb.starts_with(word));
        let another = rest.contains('的')
            && !equals
            && identity(&rest).is_none()
            && (role
                || self.before(hit).next().is_some()
                || self.ends_with_someone(self.text.clause_range(hit.start).start..hit.start));
        // “所有人都死了，包括林晚”。“所有人都看着他死去，包括林晚”不算。
        let everyone = self.before(hit).next().is_some_and(|one| {
            let link = self.slice(one.range.end..hit.start);
            one.who == Who::Other
                && link
                    .trim_start_matches('们')
                    .chars()
                    .all(|c| "都全部也已经".contains(c))
        });
        while at < self.text.len() {
            let clause = self.text.clause_range(at);
            let next = self.text.sentence(at) == sentence + 1;
            if !next && self.text.sentence(at) != sentence {
                return None;
            }
            at = clause.end;
            let target = |one: &&Mention| matches!(one.who, Who::Target { .. });
            let mut inside = self.within(clause.clone()).iter();
            if let Some(one) = inside.clone().find(target) {
                let lead = self.slice(clause.start..one.range.start);
                let tail = self.slice(one.range.end..clause.end);
                let alike = everyone && ALIKE.contains(&tail.as_str());
                // “沈青不是凶手，周砚才是”。
                let also = role
                    && lead[leading(REALLY, &lead)..].is_empty()
                    && tail.strip_suffix('是').is_some_and(|adverbs| {
                        !adverbs.is_empty() && leading(REALLY, adverbs) == adverbs.len()
                    });
                if alike || also {
                    return Some(true);
                }
            }
            let inside_any = inside.clone().next().is_some();
            // “凶手摘下手套。灯光亮起，是周砚。”隔了一截的拿不准。
            let far =
                next && self.text.sentence(clause.start - 1) == self.text.sentence(clause.start);
            let named = inside
                .rfind(|one| one.range.end == clause.end)
                .filter(target);
            if let Some(one) = named {
                let lead = self.slice(clause.start..one.range.start);
                let pointing = [REALLY, SAME, BACK, FAR, AMONG].concat();
                let lead = &lead[leading(&pointing, &lead)..];
                // “他的名字叫周砚”。
                let called = longest(IDENTITY, |word| lead.starts_with(word));
                let lead = &lead[called.map_or(0, str::len)..];
                // “正是报案的周砚”。
                let is = longest(&[IS, FORMAL_IS].concat(), |word| lead.starts_with(word));
                if is.is_some_and(|word| lead.len() == word.len() || lead.ends_with('的'))
                    || CALLED.contains(&lead)
                    || everyone && INCLUDING.contains(&lead)
                {
                    return Some(!another && !far);
                }
                // “谁是凶手？周砚！”“凶手的身份终于揭晓：周砚。”
                let ends = clause.end == self.text.len()
                    || self.text.sentence(clause.end) != self.text.sentence(clause.start);
                let (before, asks) = self.text.around(self.passages, &one.range);
                if one.range == clause
                    && (ends || matches!(before, Some('：' | ':')))
                    && self.text.same_passage(hit.start, clause.start)
                    && !matches!(asks, Some('？' | '?'))
                {
                    return (!another && !far).then_some(true);
                }
            }
            if self.introduces(&clause) || next && inside_any {
                return None;
            }
        }
        None
    }

    /// “凶手逍遥法外，只有一个老警察不肯放弃，他叫周砚”：中间新出来一个人，后面点的是他的名字。
    fn introduces(&self, clause: &Range<usize>) -> bool {
        let mut inside = self.within(clause.clone()).iter();
        let first = inside.next();
        first.is_some_and(|one| {
            let lead = self.slice(clause.start..one.range.start);
            one.range.end < clause.end
                && SOMEONE.iter().any(|word| lead.contains(word))
                && !inside.any(|one| one.who == Who::Same)
        })
    }

    /// 前面紧挨着“没、没有、未”，否定的就是它。“不得不死”“死没死”不算。
    fn denied(&self, hit: &Range<usize>) -> bool {
        const MODALS: &str = "会能该要想肯必曾是被有真就算过并尚从";
        let chars = &self.text.chars;
        let clause = self.text.clause_range(hit.start);
        let skip = |mut at: usize| {
            while at > clause.start && MODALS.contains(chars[at - 1]) {
                at -= 1;
            }
            at
        };
        let text = self.slice(clause.clone());
        // 是不是否定词由 `ai7-text` 认：“莫非”“无非”不是。
        let negations = NAMELESS.negations(&text);
        let is_negation = |at: usize| {
            let unit: u32 = chars[clause.start..at]
                .iter()
                .map(|c| c.len_utf16() as u32)
                .sum();
            "不没未".contains(chars[at])
                && negations
                    .iter()
                    .any(|one| one.start <= unit && unit < one.end)
        };
        // “人不是周砚杀的”。
        let agent = self
            .before(hit)
            .next()
            .filter(|one| one.range.end == hit.start && self.slice(hit.clone()).ends_with('的'));
        let at = skip(agent.map_or(hit.start, |one| one.range.start));
        let Some(first) = at
            .checked_sub(1)
            .filter(|&at| at >= clause.start && is_negation(at))
        else {
            return false;
        };
        // “是不是死了”“会不会死”是在问。
        if first > clause.start && chars.get(first + 1) == Some(&chars[first - 1]) {
            return false;
        }
        let mut before = skip(first);
        while before > clause.start && matches!(chars[before - 1], '得' | '可') {
            before = skip(before - 1);
        }
        let twice = before > clause.start && is_negation(before - 1);
        let asked = ["难道", "岂", "莫非"];
        let lead = self.slice(clause.start..first);
        !twice && !self.supposed(first) && !asked.iter().any(|word| lead.contains(word))
    }

    /// 同一句前面有没有“如果、要不是”。
    fn supposed(&self, at: usize) -> bool {
        let sentence = self.text.sentence(at);
        let from = (0..at).rfind(|&before| self.text.sentence(before) != sentence);
        let lead = self.slice(from.map_or(0, |before| before + 1)..at);
        UNLIKE.iter().any(|word| lead.contains(word))
    }

    /// “试图自杀”“害怕自己会死在这里”：没有真的发生。中间隔着别的事的不算：“试图逃走时遇害”。
    fn unreal(&self, hit: &Range<usize>) -> bool {
        let clause = self.text.clause_range(hit.start);
        // “在戏里死了三回”“死过一次的人”。
        let rest = self.slice(hit.end..clause.end);
        let count = rest.trim_start_matches(['了', '过']);
        let times = count.trim_start_matches(|c| NUMERALS.contains(c));
        if times.len() < count.len() && times.starts_with(['次', '回', '遍']) {
            return true;
        }
        let mut at = hit.start;
        while at > clause.start {
            let from = self.words[at - 1].start.max(clause.start);
            let link = self.slice(from..hit.start);
            // “想起了”里的“想”不算。
            let whole = |word: &str| {
                link.strip_prefix(word).is_some_and(|rest| {
                    word != "想" || !rest.starts_with(['起', '到', '着', '念', '象'])
                }) && self.aligned(&(from..from + word.chars().count()))
            };
            if let Some(word) = longest(UNREAL, whole) {
                let after = from + word.chars().count();
                let lead = self.slice(clause.start..from);
                let forgot = lead.ends_with(['没', '不', '未']) || lead.ends_with("没有");
                let link = self.slice(after..hit.start);
                let bare = leading(UNREAL_LINKS, &link) == link.len();
                let apart = self.afterwards(after..hit.start).is_some();
                return !forgot && (bare || !apart && self.left(after..hit.start).is_empty());
            }
            at = from;
        }
        false
    }

    /// “失踪的怀表”：说的是后面那样东西。
    fn describes_a_thing(&self, hit: &Range<usize>) -> bool {
        let clause = self.text.clause_range(hit.start);
        let rest = self.slice(hit.end..clause.end);
        let Some(rest) = rest.strip_prefix('的') else {
            return false;
        };
        let rest = &rest[leading(&[THIS, ONE].concat(), rest)..];
        let at = clause.end - rest.chars().count();
        let person = self
            .after(hit)
            .any(|one| one.range.start <= at && at < one.range.end);
        let open = rest.is_empty()
            || rest.starts_with('不')
            || rest
                .chars()
                .all(|c| NUMERALS.contains(c) || TIME_UNITS.contains(c))
            || leading(REALLY, rest) + leading(IS, rest) > 0;
        !person && !open && !EVENTS.iter().any(|word| rest.contains(word))
    }

    /// “在大火中死亡”“在前线牺牲”说的是他死了；“每天面对死亡”“作出牺牲”不是。
    pub(super) fn takes_place(&self, hit: &Range<usize>) -> bool {
        let clause = self.text.clause_range(hit.start);
        let one = self.before(hit).next();
        let from = one.map_or(clause.start, |one| one.range.end);
        let lead = self.slice(clause.start..hit.start);
        let governed = lead.ends_with('的')
            || self.word_before(hit.start).is_some_and(|word| {
                let word = self.slice(word);
                PREPOSITIONS.contains(&word.as_str()) || IS.contains(&word.as_str())
            });
        // “死亡的正是林晚”。
        let rest = self.slice(hit.end..clause.end);
        if lead.is_empty() && cleft(&rest) {
            return true;
        }
        !lead.is_empty()
            && !governed
            && self.ends_there(hit)
            && self.rest(from..hit.start) == Rest::Nothing
            && !(from..hit.start).any(|at| {
                let word = self.words[at].clone();
                word.len() == 1 && "着了过没不用以把对向给和与跟".contains(self.text.chars[at])
            })
    }

    /// 后面没有别的东西：“牺牲了自己的青春”说的不是死。
    fn ends_there(&self, hit: &Range<usize>) -> bool {
        let clause = self.text.clause_range(hit.start);
        let rest = self.slice(hit.end..clause.end);
        let rest = rest.strip_prefix('了').unwrap_or(&rest);
        rest.is_empty()
            || rest.starts_with(['于', '在', '后', '前', '时', '的', '之', '以', '那', '当'])
    }

    /// 紧跟着谁：“林晚的葬礼”“林晚已经死亡”。
    fn attached(&self, hit: &Range<usize>) -> Option<Owner> {
        let mention = self.before(hit).next()?;
        let mut link = self.between(mention.range.end, hit.start);
        while let Some(word) = longest(GLUE, |word| link.ends_with(word)) {
            link.truncate(link.len() - word.len());
        }
        // “因失血过多死亡”。
        let clause = self.text.clause_range(hit.start);
        let caused = link.starts_with('因') && !link.starts_with("因为") && hit.end == clause.end;
        // “林晚最后的归宿是死亡”。
        let fate = longest(OWN, |word| link.contains(word)).is_some() && {
            let verb = &link[leading(&[OWN, &["的"]].concat(), &link)..];
            IS.contains(&&verb[leading(REALLY, verb)..])
        };
        if !link.is_empty() && !caused && !fate {
            return None;
        }
        (self.slice(hit.clone()) != "牺牲" || self.ends_there(hit)).then(|| Self::who(mention))
    }

    /// “那具尸体是林晚”。“发现尸体的是林晚”不算。
    fn body(&self, hit: &Range<usize>) -> Option<Owner> {
        let clause = self.text.clause_range(hit.start);
        let body = BODY.contains(&self.slice(hit.clone()).as_str());
        let modified = self.text.chars.get(hit.end) == Some(&'的');
        (body && !modified && hit.end < clause.end)
            .then(|| self.named_after(hit, &clause))
            .flatten()
    }

    /// 正好收在这一截末尾的人。
    pub(super) fn ending(&self, range: &Range<usize>) -> Option<&Mention> {
        let last = self.within(range.clone()).last();
        last.filter(|one| one.range.end == range.end)
    }

    /// 这个分句整个是在说前面刚提到的那个人是谁：“林晚，小镇上唯一的女医生，死在了雪夜里”。
    pub(super) fn apposed(&self, clause: &Range<usize>) -> bool {
        let last = self.ending(clause);
        let Some(last) = last.filter(|one| matches!(one.who, Who::Other | Who::Kin)) else {
            return false;
        };
        let text = self.slice(clause.start..last.range.start);
        let pointed = longest(&[THIS, ONE].concat(), |word| text.starts_with(word));
        let short = clause.len() <= MODIFIER_CHARS;
        let described = text
            .rfind('的')
            .is_some_and(|at| text[at..].chars().count() <= MODIFIER_CHARS);
        let noun = short || described || pointed.is_some();
        // “那个总是笑着的姑娘”“那个失去了一切的女人”。
        let one = pointed.is_some() && described && self.before(&last.range).next().is_none();
        let is = (clause.start..last.range.start)
            .any(|at| self.words[at] == (at..at + 1) && self.text.chars[at] == '是');
        if !noun || is || text.contains('了') && !one {
            return false;
        }
        // 前面整个是一个人；中间可以再隔着“三十五岁”。
        let sentence = self.text.sentence(clause.start);
        let mut at = clause.start;
        while at > 0 && self.text.sentence(at - 1) == sentence {
            let earlier = self.text.clause_range(at - 1);
            at = earlier.start;
            if let Some(one) = self.ending(&earlier) {
                let lead = self.slice(earlier.start..one.range.start);
                return lead.is_empty()
                    || lead.ends_with('的')
                    || self.rest(earlier.start..one.range.start) == Rest::Nothing
                    || self.apposed(&earlier);
            }
            if self.rest(earlier) != Rest::Nothing {
                return false;
            }
        }
        false
    }

    /// 一个分句的主语：排在最前面的人。“林晚的父亲”是父亲。
    pub(super) fn subject(&self, clause: Range<usize>) -> Option<Owner> {
        if self.apposed(&clause) {
            return None;
        }
        let mut inside = self.within(clause.clone()).iter().peekable();
        let mut first = loop {
            let one = inside.next()?;
            match self.mark(one) {
                Mark::For | Mark::By | Mark::Let | Mark::To | Mark::Described => {}
                Mark::Pointed => return Some(Owner::Open),
                Mark::Far => return Some(Owner::Unsure),
                Mark::Plain | Mark::Joined if self.aside(one, clause.end) => {}
                Mark::Plain | Mark::Joined => break one,
            }
        };
        while let Some(next) = inside.next_if(|next| self.heads(first, next)) {
            first = next;
        }
        // “林晚的原型赵玉兰”。
        let rest = first.range.end..clause.end;
        let text = self.slice(rest.clone());
        let another = text.starts_with('的')
            && !text.contains(['了', '着', '过'])
            && inside.next().is_none()
            && self.rest(rest) == Rest::Someone;
        Some(if another {
            Owner::Other
        } else {
            Self::who(first)
        })
    }

    /// 这件事是谁的。
    pub(super) fn owner(&self, hit: &Range<usize>, deed: Deed) -> Owner {
        if let Some(object) = self.object(hit, deed) {
            return object;
        }
        let clause = self.text.clause_range(hit.start);
        // “包括林晚在内的七名乘客全部遇难”。
        let mut counted = self
            .before(hit)
            .filter(|one| self.followed(one.range.end, &["在内"]).is_some());
        if counted.any(|one| Self::who(one) == Owner::Target) {
            return Owner::Target;
        }
        let nearest = self.before(hit).next().map(|one| one.range.end);
        // “林晚为赵天成之死自责不已”。
        let from = nearest.unwrap_or(clause.start);
        if deed == Deed::Dies
            && from + 1 < hit.start
            && matches!(self.text.chars[hit.start - 1], '之' | '的')
            && self.ends_with_someone(from..hit.start - 1)
        {
            return Owner::Other;
        }
        for one in self.before(hit) {
            let link = self.between(one.range.end, hit.start);
            let owned = matches!(link.as_str(), "之" | "的");
            // 离结果词最近的人后面，还写了些什么。
            let last = nearest.unwrap_or(hit.start)..hit.start;
            let after = self.afterwards(last.clone());
            match self.mark(one) {
                Mark::Joined if Self::who(one) == Owner::Other => continue,
                Mark::For if !owned => continue,
                Mark::By if deed != Deed::Kills && !owned => continue,
                Mark::Let if deed == Deed::Killed && !owned => continue,
                Mark::To if deed == Deed::Kills => continue,
                Mark::Described => continue,
                _ if !owned && self.aside(one, hit.start) => continue,
                // “林晚听说老神父去世了”“林晚养的蚕死了”。
                _ if self.rest(after.unwrap_or(last.start)..hit.start) == Rest::Someone => {
                    return Owner::Other;
                }
                Mark::Pointed => return Owner::Open,
                Mark::Far => return Owner::Unsure,
                _ if nearest == Some(one.range.end) && self.of_something(one, hit) => {
                    return Owner::Other;
                }
                // “林晚生下女儿后去世了”。“林晚的丈夫三年前去世”说的是丈夫。
                _ if after.is_some()
                    && self
                        .before(&one.range)
                        .next()
                        .is_some_and(|first| !self.heads(first, one))
                    && let Some(subject) = self.subject(clause.start..one.range.start) =>
                {
                    return subject;
                }
                _ => return self.referred(one, hit, deed),
            }
        }
        // “在林晚怀里死去的是沈青”“冻死的不只是庄稼”。
        if cleft(&self.slice(hit.end..clause.end)) {
            let last = self
                .after(hit)
                .last()
                .filter(|one| one.range.end == clause.end);
            return last.map_or(Owner::Other, Self::who);
        }
        // “首富赵天成死了，嫌疑最大的是林晚”：写了是谁，只是不认得。
        let written = self.rest(clause.start..hit.start);
        if written == Rest::Someone {
            return Owner::Other;
        }
        // 这个分句没有主语，接着前面的分句说。
        let sentence = self.text.sentence(hit.start);
        let mut at = clause.start;
        let mut vague = false;
        while at > 0 && self.text.sentence(at - 1) == sentence {
            let earlier = self.text.clause_range(at - 1);
            at = earlier.start;
            if let Some(owner) = self.subject(earlier.clone()) {
                if written == Rest::Unknown && owner != Owner::Other {
                    return Owner::Unsure;
                }
                return self
                    .told_of(&earlier)
                    .map_or(owner, |inner| match (owner, inner) {
                        (_, Owner::Target) => Owner::Target,
                        (Owner::Other, Owner::Other) => Owner::Other,
                        (Owner::Target | Owner::Open, Owner::Open) => owner,
                        _ => Owner::Unsure,
                    });
            }
            vague |= self.rest(earlier.clone()) != Rest::Nothing && !self.apposed(&earlier);
        }
        if written == Rest::Unknown {
            return Owner::Unsure;
        }
        // “去世前，父亲把信交给林晚”。
        let rest = self.slice(hit.end..clause.end);
        let when = rest.starts_with(['前', '后', '时', '之', '以', '那']);
        if nearest.is_none()
            && when
            && self.after(hit).next().is_none()
            && clause.end < self.text.len()
            && self.text.sentence(clause.end) == sentence
        {
            let next = self.text.clause_range(clause.end);
            return self.subject(next).unwrap_or(Owner::Open);
        }
        // “志主姓裴，战死于潼关，与主人公裴照同姓”：前面没有提过他，说的是谁认不出。
        match vague && !self.told(hit.start) {
            true => Owner::Unsure,
            false => Owner::Open,
        }
    }

    /// “周砚说林晚病了，没多久就死了”“林晚担心病人撑不过今晚，会死在路上”：说到、想到的那个人是谁。
    fn told_of(&self, clause: &Range<usize>) -> Option<Owner> {
        let verb = (clause.start..clause.end).rfind(|&at| {
            let word = &self.words[at];
            let text = self.slice(word.clone());
            word.start == at
                && (REPORTS.contains(&text.as_str()) || UNREAL.contains(&text.as_str()))
        })?;
        let from = self.words[verb].end;
        let one = self.within(from..clause.end).first()?;
        (one.range.end < clause.end).then(|| self.subject(from..clause.end))?
    }

    /// 这句话是谁说的：“林晚说：‘他死了。’”“‘他死了。’林晚说。”
    fn speaks(&self, one: &Mention) -> Option<&Mention> {
        let quote = self.text.quote(one.range.start)?;
        let says = |range: Range<usize>| {
            range
                .clone()
                .any(|at| self.words[at].start == at && self.is_word(REPORTS, &self.words[at]))
        };
        let sentence = self.text.sentence(quote.start);
        let from = self.text.sentences(sentence, sentence).start;
        let mut before = self.within(from..quote.start).iter().rev();
        let before = before.find(|one| says(one.range.end..quote.start));
        before.or_else(|| {
            let clause =
                (quote.end < self.text.len()).then(|| self.text.clause_range(quote.end))?;
            let after = self.within(quote.end..clause.end).first()?;
            (after.range.start == quote.end && says(after.range.end..clause.end)).then_some(after)
        })
    }

    /// 这一句前面，或者上一句，提没提过他。
    fn told(&self, at: usize) -> bool {
        let sentence = self.text.sentence(at);
        let from = self.text.sentences(sentence - 1, sentence).start;
        let mut inside = self.within(from..at).iter();
        inside.any(|one| Self::who(one) == Owner::Target)
    }

    /// “沈青的钱包失踪了”：说的是他的一样东西。
    fn of_something(&self, one: &Mention, hit: &Range<usize>) -> bool {
        let link = self.between(one.range.end, hit.start);
        let Some(link) = link.strip_prefix('的') else {
            return false;
        };
        let word = self.slice(self.words.get(one.range.end + 1).cloned().unwrap_or(0..0));
        let about = [OWN, GLUE, EVENTS]
            .iter()
            .any(|table| longest(table, |own| link.starts_with(own)).is_some());
        (1..=THING_CHARS).contains(&link.chars().count()) && !about && !word.ends_with(['然', '地'])
    }

    /// 代词指的是谁。
    ///
    /// 同一句前面提过这个人，就可能是他；只提过别人，多半是别人，上一句提过他的拿不准。
    /// 前面谁也没有提，后面才出现这个人的名字（“他死在林晚面前”“他死后，林晚回了家”），指的是别人。
    pub(super) fn referred(&self, one: &Mention, hit: &Range<usize>, deed: Deed) -> Owner {
        let word = self.slice(one.range.clone());
        if SPEAKERS.contains(&word.as_str()) {
            return self.speaker(one, word.starts_with('我'), hit, deed);
        }
        if word == "自己" && one.who == Who::Same {
            return self.oneself(one, hit);
        }
        if one.who == Who::Same && THAT_ONE.contains(&word.as_str()) {
            return Owner::Unsure;
        }
        if !PRONOUNS.contains(&word.as_str()) {
            return match self.mark(one) {
                Mark::Pointed => Owner::Open,
                Mark::Far => Owner::Unsure,
                // “救上来的时候，人已经死了”：没有说是另外一个，可能就是上一句的他。
                _ if one.who == Who::Other && self.told(one.range.start) && !self.is_new(one) => {
                    Owner::Unsure
                }
                _ => Self::who(one),
            };
        }
        // “‘他死了。’林晚说。”
        if self
            .speaks(one)
            .is_some_and(|by| Self::who(by) == Owner::Target)
        {
            return Owner::Unsure;
        }
        let sentence = self.text.sentence(one.range.start);
        let (mut others, mut speakers) = (false, false);
        let from = self.text.sentences(sentence, sentence).start;
        for earlier in self.within(from..one.range.start).iter().rev() {
            // “林晚答应了他临死前的请求”：“他”是另一个人。
            let object = self.text.clause(earlier.range.start) == self.text.clause(one.range.start)
                && "了着过".contains(self.text.chars[one.range.start - 1]);
            match Self::who(earlier) {
                // “这位护士再也没有回来，她死在了路上”。
                Owner::Other if self.mark(earlier) == Mark::Pointed => {}
                Owner::Target if object => others = true,
                Owner::Target => return Owner::Open,
                Owner::Other => match self.stands_by(earlier, one, hit) {
                    Some(true) => speakers = true,
                    Some(false) => {}
                    None => others = true,
                },
                Owner::Open | Owner::Unsure => {}
            }
        }
        match (self.told(one.range.start), others, speakers) {
            (true, true, _) => return Owner::Unsure,
            (true, false, _) => return Owner::Open,
            (false, true, _) | (false, _, true) => return Owner::Other,
            (false, false, false) => {}
        }
        let clause = self.text.clause_range(hit.start);
        let mut later = self
            .within(one.range.end.min(clause.end)..clause.end)
            .iter();
        let later = later.any(|other| Self::who(other) == Owner::Target);
        let when = self.slice(hit.end..clause.end);
        let when = when.starts_with(['前', '后', '时', '的', '之', '以', '那']);
        if later || when {
            Owner::Other
        } else {
            Owner::Open
        }
    }

    /// 代词前面的这个人，代词指的不是他：“沈青说，她死了”“周砚赶到时，她已经死了”，回是；
    /// “凶手就是他”里的凶手不算另一个人，回否。分不清的回空。
    fn stands_by(&self, other: &Mention, pronoun: &Mention, hit: &Range<usize>) -> Option<bool> {
        let word = self.slice(other.range.clone());
        let word = word.as_str();
        if overlap(&other.range, hit) || CULPRIT.contains(&word) || THE_DEAD.contains(&word) {
            return Some(false);
        }
        let mut at = other.range.end;
        while at < pronoun.range.start {
            let word = self.words[at].clone();
            if REPORTS.contains(&self.slice(word.clone()).as_str()) {
                return Some(true);
            }
            at = word.end;
        }
        let clause = self.text.clause_range(other.range.start);
        let earlier = clause.end <= pronoun.range.start
            && self.afterwards(other.range.end..clause.end) == Some(clause.end);
        earlier.then_some(true)
    }

    /// “我、你”是谁。活人说死，说的是假设。“你就是凶手”出自他的口，说的就不是他。
    fn speaker(&self, one: &Mention, me: bool, hit: &Range<usize>, deed: Deed) -> Owner {
        let sentence = self.text.sentence(one.range.start);
        let first = |sentence: usize| {
            let mut inside = self.within(self.text.sentences(sentence, sentence)).iter();
            inside.find(|other| other.who != Who::Same && !overlap(&other.range, hit))
        };
        let first = first(sentence).or_else(|| first(sentence + 1));
        let him = first.is_some_and(|first| Self::who(first) == Owner::Target);
        // “周砚，你就是凶手”：单独叫一声名字的，叫的就是“你”。
        let called = |first: &Mention| self.text.clause_range(first.range.start) == first.range;
        if !me && first.is_some_and(called) {
            return if him { Owner::Open } else { Owner::Other };
        }
        if deed != Deed::Kills {
            return Owner::Other;
        }
        if him == me { Owner::Open } else { Owner::Other }
    }

    /// “自己”是这个分句、或者前面最近一个分句的主语。
    fn oneself(&self, one: &Mention, hit: &Range<usize>) -> Owner {
        let mut clause = self.text.clause_range(one.range.start);
        // “凶手竟然是自己”：“凶手”不是主语。
        let from = match clause.contains(&hit.start) && hit.end <= one.range.start {
            true => hit.end,
            false => clause.start,
        };
        // “人是自己杀的”：“人”是死了的那个。
        let whom = self.slice(from..one.range.start).ends_with('是')
            && self.slice(hit.clone()).ends_with('的');
        let mut subject = match whom {
            true => None,
            false => self.subject(from..one.range.start),
        };
        // “赵天成承认自己就是凶手”：是谁认不出。
        let mut vague = !whom && self.rest(from..one.range.start) != Rest::Nothing;
        while subject.is_none()
            && clause.start > 0
            && self.text.sentence(clause.start - 1) == self.text.sentence(one.range.start)
        {
            clause = self.text.clause_range(clause.start - 1);
            subject = self.subject(clause.clone());
            vague |= subject.is_none() && self.rest(clause.clone()) != Rest::Nothing;
        }
        match subject {
            Some(Owner::Target) => Owner::Open,
            Some(owner) => owner,
            None if vague => Owner::Unsure,
            None => Owner::Open,
        }
    }

    /// 后面跟着的那个人：“死了丈夫”“去世多年的母亲”“杀死了周砚”“死在林晚怀里的周砚”。
    pub(super) fn object(&self, hit: &Range<usize>, deed: Deed) -> Option<Owner> {
        let clause = self.text.clause_range(hit.start);
        let word = self.slice(hit.clone());
        if deed != Deed::Kills {
            let rest: Vec<char> = self.text.chars[hit.end..clause.end].to_vec();
            let done = rest.iter().take_while(|c| "了过掉".contains(**c)).count();
            let done = if word.ends_with(['了', '过']) {
                done.max(1) - 1
            } else {
                done
            };
            let counted = &rest[done..];
            let number = counted.iter().take_while(|c| NUMERALS.contains(**c));
            let number = number.count();
            let after = &counted[number..];
            let text: String = counted.iter().collect();
            if longest(MANY, |word| text.starts_with(word)).is_some() {
                return Some(Owner::Other);
            }
            // “死了三个人”“死了大半”；“死了三年”“死了两个月”不是。
            let finished = word.ends_with('了') || done > 0;
            let time = |c: Option<&char>| {
                c.is_some_and(|c| "年月天日周岁小时星礼分秒夜世载次回遍".contains(*c))
            };
            let people = number > 0 && after.first().is_some_and(|c| "个名位口条人".contains(*c));
            let part = finished
                && !word.ends_with(['在', '于'])
                && (number > 0 || text.starts_with("大半"));
            let long = time(after.first())
                || matches!(after.first(), Some('个' | '多')) && time(after.get(1));
            if (people || part) && !long && !(part && after.is_empty() && !text.contains('半')) {
                return Some(Owner::Other);
            }
        }
        let next = self.after(hit).next()?;
        let link = self.slice(hit.end..next.range.start);
        let direct = matches!(link.as_str(), "" | "了" | "过" | "掉" | "掉了");
        let lost = matches!(next.who, Who::Kin | Who::Other);
        // “每年都要淹死人”。
        let anyone = word.chars().count() == 2
            && word.ends_with('死')
            && self.slice(next.range.clone()) == "人";
        let finished = next.who == Who::Kin || !link.is_empty() || word.ends_with('了') || anyone;
        match deed {
            // “沈青杀的就是林晚”。
            Deed::Killed if direct && link.is_empty() && word.ends_with('的') => {
                return Some(self.equated(next, clause.end));
            }
            // “追踪失踪少女整整十年”。
            Deed::Dies if link.is_empty() && lost && hit.len() > 1 => {
                return Some(
                    self.one_of(hit, next)
                        .unwrap_or_else(|| self.equated(next, clause.end)),
                );
            }
            Deed::Killed if direct => return Some(Self::who(self.relative(hit, next))),
            Deed::Dies if direct && lost && finished && !word.ends_with(['在', '于']) => {
                return Some(Self::who(next));
            }
            _ => {}
        }
        if deed == Deed::Kills {
            return None;
        }
        let modifies = link.ends_with('的')
            && link.chars().count() <= MODIFIER_CHARS
            && !link.starts_with(['在', '于', '得', '后', '前', '时', '因']);
        if modifies {
            return Some(
                self.one_of(hit, next)
                    .unwrap_or_else(|| self.equated(next, clause.end)),
            );
        }
        if self.before(hit).next().is_none() {
            // “死在自己最信任的人手里”说的是在哪里。
            let headed = |one: &&Mention| {
                self.text.chars[one.range.start - 1] == '的'
                    && self.followed(one.range.end, PLACES).is_none()
            };
            return self.after(hit).filter(headed).last().map(Self::who);
        }
        None
    }

    /// “林晚是第三个死去的人”：说的还是前面那个人。
    fn one_of(&self, hit: &Range<usize>, head: &Mention) -> Option<Owner> {
        let clause = self.text.clause_range(hit.start);
        let one = self.before(hit).next()?;
        let link = self.between(one.range.end, hit.start);
        let verb = &link[leading(REALLY, &link)..];
        let is = longest(IS, |word| verb.starts_with(word)).is_some();
        (is && head.range.end == clause.end && head.who == Who::Other)
            .then(|| self.referred(one, hit, Deed::Dies))
    }

    /// “死去的人就是林晚”：后面点出了是谁，就是那个人。
    fn equated(&self, one: &Mention, end: usize) -> Owner {
        let rest = self.slice(one.range.end..end);
        let adverbs = leading(REALLY, &rest);
        match self.ending(&(one.range.end..end)) {
            Some(last) if IS.iter().any(|word| rest[adverbs..].starts_with(word)) => {
                Self::who(last)
            }
            _ => Self::who(one),
        }
    }

    /// “沈青杀害了林晚的父亲”：杀的是父亲。没有主语也没有“了”的“杀害林晚的父亲”，也可能是父亲杀了她，不算。
    fn relative<'b>(&'b self, hit: &Range<usize>, one: &'b Mention) -> &'b Mention {
        let mut one = one;
        if hit.end == one.range.start && self.before(hit).next().is_none() {
            return one;
        }
        while let Some(next) = self.after(&one.range).next()
            && (next.who == Who::Kin || one.who == Who::Same)
            && self.heads(one, next)
        {
            one = next;
        }
        one
    }

    /// 被弄死的是谁。
    fn killed(&self, hit: &Range<usize>) -> Option<Owner> {
        if let Some(object) = self.object(hit, Deed::Killed) {
            return Some(object);
        }
        let clause = self.text.clause_range(hit.start);
        let rest = self.slice(hit.end..clause.end);
        // “林晚被指控杀死了赵天成”。
        let whom = rest.trim_start_matches(['了', '过', '掉']);
        let from = clause.end - whom.chars().count();
        if !whom.starts_with(['的', '在', '于', '后', '前', '时'])
            && self.rest(from..clause.end) == Rest::Someone
        {
            return Some(Owner::Other);
        }
        // “沈青杀的是林晚”。
        let named = self.after(hit).last();
        if self.slice(hit.clone()).ends_with('的')
            && IS
                .iter()
                .any(|word| rest[leading(REALLY, &rest)..].starts_with(word))
        {
            return named
                .filter(|one| one.range.end == clause.end)
                .map(Self::who);
        }
        // “林晚是周砚杀的”“林晚是周砚害死的”：死的在“是”前面。
        if matches!(rest.as_str(), "" | "的")
            && (rest == "的" || self.slice(hit.clone()).ends_with('的'))
            && let Some(agent) = self.before(hit).next()
            && self.slice(clause.start..agent.range.start).ends_with('是')
        {
            return self.subject(clause.start..agent.range.start);
        }
        // “被人毒死”“被周砚毒死”。
        let lead = self.slice(clause.start..hit.start);
        let by = |word| self.is_word(BY, word) || self.is_word(LET, word);
        let passive = BY.iter().any(|word| lead.ends_with(word))
            || self.words[clause.start..hit.start].iter().any(by)
            || self.before(hit).any(|one| self.mark(one) == Mark::By);
        let to = self.before(hit).find(|one| self.mark(one) == Mark::To);
        match to {
            Some(one) => Some(Self::who(one)),
            // “林晚谋杀”“一起谋杀”：没有说死的是谁。“枪决于一九五一年”说的是他。
            None if !passive && self.text.chars.get(hit.end) != Some(&'于') => None,
            None => Some(self.owner(hit, Deed::Killed)),
        }
    }

    /// 动手的是谁。
    fn kills(&self, hit: &Range<usize>, alone: bool) -> Option<Owner> {
        let by = |word: Range<usize>| BY.contains(&self.slice(word).as_str());
        let clause = self.text.clause_range(hit.start);
        let marked = self
            .before(hit)
            .any(|one| matches!(self.mark(one), Mark::By | Mark::Let | Mark::To));
        // “让周砚给害死了”里的“给”不带人；“周砚给害死了”没有说是谁动的手。
        let given = self.slice(clause.start..hit.start).ends_with('给');
        let start = hit.start - usize::from(given);
        // “被杀害”：没有说是谁动的手。
        if self.word_before(hit.start).is_some_and(by) || given && !marked || self.sought(start) {
            return None;
        }
        // “杀害林晚的凶手”“杀害那名年轻厨娘的那个人”说的是一个身份。
        let about = |one: &Mention| {
            let link = self.slice(hit.end..one.range.start);
            let mut link = link.as_str();
            while let Some(word) = longest(&[THIS, ONE].concat(), |word| link.ends_with(word)) {
                link = &link[..link.len() - word.len()];
            }
            link.find('的')
                .is_some_and(|at| at + "的".len() == link.len())
        };
        let culprit = self.after(hit).find(|one| {
            let word = self.slice(one.range.clone());
            (matches!(word.as_str(), "人" | "那个人" | "这个人")
                || CULPRIT.contains(&word.as_str()))
                && about(one)
        });
        if let Some(culprit) = culprit {
            return self.role(&(hit.start..culprit.range.end));
        }
        // “周砚要杀沈青”：还没有动手。
        if self.slice(hit.clone()) == "杀" {
            return None;
        }
        let rest = self.slice(hit.end..clause.end);
        let done = rest.trim_start_matches(['了', '过', '掉']);
        let object = self
            .after(hit)
            .next()
            .filter(|one| one.range.start == clause.end - done.chars().count())
            .map(|one| self.relative(hit, one));
        let end = object.map_or(hit.end, |one| one.range.end);
        if let Some(rest) = self.slice(end..clause.end).strip_prefix('的') {
            // “周砚杀死的，正是沈青”。
            if object.is_none() && self.before(hit).next().is_some() {
                return Some(self.owner(hit, Deed::Kills));
            }
            // “下毒的那位正是周砚”。
            let that = rest[..leading(THIS, rest)].chars().count();
            return self.role(&(hit.start..end + 1 + that));
        }
        // “杀害了那名厨娘”：说了杀的是谁。
        let someone = longest(&[THIS, ONE].concat(), |word| done.starts_with(word)).is_some();
        let people = self.object(hit, Deed::Killed).is_some();
        let acted = someone || people || marked;
        (alone || acted).then(|| self.owner(hit, Deed::Kills))
    }
}

/// “死在雪地里的就是林晚”：结果词后面是不是“……的就是”。
fn cleft(rest: &str) -> bool {
    let is = |(at, _): (usize, &str)| {
        let rest = &rest[at + "的".len()..];
        let rest = &rest[leading(REALLY, rest)..];
        IS.iter().any(|word| rest.starts_with(word))
    };
    !rest.starts_with(['前', '后', '时', '之', '以']) && rest.match_indices('的').any(is)
}

/// “凶手的真实身份是周砚”：开头是不是“的真实身份”，占几个字节。
pub(super) fn identity(rest: &str) -> Option<usize> {
    let about = rest.strip_prefix('的').unwrap_or(rest);
    let word = longest(IDENTITY, |word| about.starts_with(word))?;
    Some(rest.len() - about.len() + word.len())
}

/// 不带书里名称的词典，只用来认否定词。
static NAMELESS: LazyLock<Lexicon> = LazyLock::new(|| Lexicon::new([""; 0]));
