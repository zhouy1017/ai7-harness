//! 一个身份（凶手、卧底、某人的生父）说的是谁。
//!
//! 只是同在一句里不算：悬疑书的简介里，侦探和凶手总在一句里。要用“是、就是、为、成了”连着，或者紧挨着。

use std::ops::Range;

use super::{
    limits::MODIFIER_CHARS,
    people::{Mention, Scene, Who, leading, longest, modifies},
    whose::{Deed, Owner, identity},
    words::*,
};

impl Scene<'_> {
    /// 前面是不是“寻找、追查、面对”。
    pub(super) fn sought(&self, at: usize) -> bool {
        let clause = self.text.clause_range(at.min(self.text.len() - 1));
        let mut lead = self.slice(clause.start..at);
        const PADDING: &[&str] = &[
            "了",
            "出",
            "到",
            "着",
            "真正的",
            "那个",
            "这个",
            "这名",
            "那名",
        ];
        let mut found = false;
        while let Some(word) = longest(PADDING, |word| lead.ends_with(word)) {
            found |= SOUGHT.iter().any(|word| lead.ends_with(word));
            lead.truncate(lead.len() - word.len());
        }
        found
            || SOUGHT.iter().any(|word| lead.ends_with(word))
            || [TOGETHER, BY, TO, FOR].iter().any(|table| {
                let before = clause.start + lead.chars().count();
                self.word_before(before).is_some_and(|word| {
                    let word = self.slice(word);
                    // “认定为凶手”的“为”不是“为了”，“周砚为真凶”的也不是。
                    !FORMAL_IS.contains(&word.as_str())
                        && word != "被"
                        && table.contains(&word.as_str())
                        && !IS.iter().any(|is| lead.ends_with(is))
                })
            })
    }

    /// 前一个分句整个是一个称呼：“周砚最尊敬的师父，竟然是凶手”“周砚对面坐着的，正是凶手”。
    /// 外层回空，说明不是这种写法；里层回空，说明没有写出是谁。
    fn topic(&self, start: usize) -> Option<Option<Owner>> {
        let last = start
            .checked_sub(1)
            .filter(|&at| self.text.sentence(at) == self.text.sentence(start))?;
        if self.text.chars[last] == '的' {
            return Some(None);
        }
        let clause = self.text.clause_range(last);
        // “周砚，镇上最受人尊敬的老警察，竟是真凶”：中间这一截说的还是前面那个人。
        if self.apposed(&clause) {
            return self.topic(clause.start);
        }
        let mut lead = self.slice(clause.clone());
        if longest(THIS, |word| lead.starts_with(word)).is_some() {
            return None;
        }
        let one = self.ending(&clause)?;
        // “周砚就是那个戴面具的人，也就是凶手”：前一个分句说的已经是他是谁。
        let first = self.within(clause.clone()).first()?;
        let verb = self.slice(first.range.end..one.range.start);
        let verb = &verb[leading(REALLY, &verb)..];
        if IS.iter().any(|word| verb.starts_with(word)) {
            return None;
        }
        lead = self.slice(clause.start..one.range.start);
        while let Some(word) = longest(&[THIS, ONE].concat(), |word| lead.ends_with(word)) {
            lead.truncate(lead.len() - word.len());
        }
        // “周砚面前的这个人，就是凶手”。
        let who = match one.who {
            Who::Same => Owner::Other,
            _ => Self::who(one),
        };
        (lead.ends_with('的') && lead.len() > "的".len()).then_some(Some(who))
    }

    /// 句子里有没有把谁和这个身份连起来。
    pub(super) fn role(&self, hit: &Range<usize>) -> Option<Owner> {
        let clause = self.text.clause_range(hit.start);
        if self.same_person(hit) {
            return Some(Owner::Target);
        }
        if let Some(owner) = self.under_cover(hit, &clause) {
            return Some(owner);
        }
        // “凶手的儿子”“凶手留下的线索”说的是别的；“周砚是凶手的真相”说的还是这件事。
        let run = (hit.end..clause.end).find(|&at| self.text.parted(at - 1, at));
        let rest = self.slice(hit.end..run.unwrap_or(clause.end));
        let itself = rest
            .split_once('的')
            .is_none_or(|(_, about)| THE_FACT.iter().any(|fact| about.starts_with(fact)));
        itself
            .then(|| self.linked_before(hit, &clause, &rest))
            .flatten()
            .or_else(|| self.named_after(hit, &clause))
            .or_else(|| itself.then(|| self.linked_earlier(hit, &clause)).flatten())
    }

    /// “沈青的卧底身份”“沈青以卧底身份潜入”“身为卧底的沈青”。
    fn under_cover(&self, hit: &Range<usize>, clause: &Range<usize>) -> Option<Owner> {
        let rest = self.slice(hit.end..clause.end);
        let lead = self.slice(clause.start..hit.start);
        let bare = rest.strip_prefix('的').unwrap_or(&rest);
        let cover = longest(COVER, |word| bare.starts_with(word)).is_some();
        // “林晚的生父身份成谜”里，林晚不是生父。
        if cover && self.people == 1 && !KIN.contains(&self.slice(hit.clone()).as_str()) {
            if lead.ends_with('以') {
                return Some(self.owner(hit, Deed::Kills));
            }
            let one = self.before(hit).next()?;
            if rest != bare || self.slice(one.range.end..hit.start) != "的" {
                return None;
            }
            return Some(self.referred(one, hit, Deed::Kills));
        }
        let is = longest(&[AS, IS, WAS].concat(), |word| lead.ends_with(word))?;
        let one = self
            .after(hit)
            .next()
            .filter(|one| rest.starts_with('的') && one.range.start == hit.end + 1)?;
        // “周砚就是凶手的邻居”说的是邻居；“周砚是真凶的那个人”少见，不管。
        let alone = lead[..lead.len() - is.len()].is_empty()
            || leading(REALLY, &lead) + is.len() >= lead.len();
        (alone && matches!(one.who, Who::Target { .. } | Who::Named)).then(|| Self::who(one))
    }

    /// “周砚和凶手是同一个人”。
    fn same_person(&self, hit: &Range<usize>) -> bool {
        let clause = self.text.clause_range(hit.start);
        let mut end = clause.end;
        while end < self.text.len() && self.text.sentence(end) == self.text.sentence(hit.start) {
            end = self.text.clause_range(end).end;
        }
        let rest = self.slice(hit.end..end);
        let joined = |from: usize, to: usize| TOGETHER.contains(&self.slice(from..to).as_str());
        longest(ONE_PERSON, |word| rest.contains(word)).is_some()
            && self.within(clause).iter().any(|one| {
                matches!(one.who, Who::Target { .. })
                    && (one.range.end < hit.start && joined(one.range.end, hit.start)
                        || hit.end < one.range.start && joined(hit.end, one.range.start))
            })
    }

    /// “周砚就是真凶”“周砚这个凶手”“周砚是杀害林晚的凶手”。`rest` 是身份后面还有的字。
    fn linked_before(
        &self,
        hit: &Range<usize>,
        clause: &Range<usize>,
        rest: &str,
    ) -> Option<Owner> {
        let nearest = self.before(hit).next()?;
        if self.sought(hit.start) {
            return None;
        }
        // “周砚为凶手辩护”后面还有话，不是说他是凶手。
        let closed = rest.is_empty() || rest.starts_with('的') || hit.end == clause.end;
        // 连着身份的不一定是最近的那个。“林晚的生父”里，林晚不是生父。
        let mut linked = self.before(hit).filter(|one| {
            // “沈青早年当过卧底”。
            let when = self.copula(one.range.end..hit.start, &[IS, WAS]);
            let link = self.between(when.unwrap_or(one.range.end), hit.start);
            // “周砚（当年的凶手）改名换姓”。
            if self.text.depth(hit.start) > self.text.depth(one.name.start)
                && self.text.depth(one.range.end) == self.text.depth(hit.start)
                && self.slice(one.range.end..hit.start).ends_with('的')
                && modifies(&self.slice(one.range.end..hit.start))
                && rest.is_empty()
            {
                return true;
            }
            // “周砚的真实身份是杀人犯”。
            let from = identity(&link).unwrap_or(0);
            let verb = &link[from + leading(REALLY, &link[from..])..];
            let formal = closed
                && from == 0
                && longest(FORMAL_IS, |word| {
                    verb.strip_prefix(word).is_some_and(|about| {
                        about.is_empty()
                            || about.ends_with('的')
                            || one.range == nearest.range
                            || about.chars().count() <= MODIFIER_CHARS
                    })
                })
                .is_some();
            verb.is_empty() && from == 0 && !link.starts_with('的') || is_a(verb) || formal
        });
        let linked = linked.next()?;
        // “警方怀疑周砚是凶手”“周砚差点成了杀人犯”。
        let lead = self.slice(clause.start..linked.range.start);
        let link = &self.words[linked.range.end..hit.start];
        if [UNREAL, DOUBTED].iter().any(|table| {
            table.iter().any(|word| lead.ends_with(word))
                || link.iter().any(|word| self.is_word(table, word))
        }) {
            return Some(Owner::Unsure);
        }
        Some(self.referred(linked, hit, Deed::Kills))
    }

    /// 这一截里“是”从哪里开始，它前面只说了什么时候、怎样：“早年当过”“最后被证实是”。
    fn copula(&self, range: Range<usize>, tables: &[&[&'static str]]) -> Option<usize> {
        let tables = tables.concat();
        range.clone().rfind(|&at| {
            let link = self.slice(range.start..at);
            let verb = self.slice(at..range.end);
            let verb = &verb[leading(REALLY, &verb)..];
            self.words[at].start == at
                && at > range.start
                && tables.iter().any(|word| verb.starts_with(word))
                && !link.starts_with('的')
                && !link.contains(['被', '把', '让', '误', '怎', '哪', '岂'])
                && self.left(range.start..at).is_empty()
        })
    }

    /// “凶手就是周砚”“凶手，正是那个温和的周砚”“幕后黑手周砚”“凶手的真实身份是周砚”。
    pub(super) fn named_after(&self, hit: &Range<usize>, clause: &Range<usize>) -> Option<Owner> {
        let sentence = self.text.sentence(hit.start);
        let mut from = hit.end;
        let mut end = clause.end;
        if from == end && end < self.text.len() && self.text.sentence(end) == sentence {
            end = self.text.clause_range(end).end;
        }
        let mut rest = self.slice(from..end);
        if let Some(size) = identity(&rest) {
            from += rest.drain(..size).count();
        }
        // “凶手最后被证实是周砚”。
        if from < clause.end
            && let Some(at) = self.copula(from..clause.end, &[IS, CALLED])
        {
            from = at;
            rest = self.slice(from..end);
        }
        let adverbs = leading(REALLY, &rest);
        let is = |table| longest(table, |word| rest[adverbs..].starts_with(word));
        let formal = is(FORMAL_IS);
        let copula = is(IS).or(is(CALLED)).or(formal);
        from += rest[..adverbs + copula.map_or(0, str::len)].chars().count();
        let inside = self.within(from.min(end)..end);
        let (first, last) = (inside.first()?, inside.last()?);
        if copula.is_some() {
            // “凶手是周砚最信任的人”说的不是周砚；“凶手为周砚准备了一个谜题”没有说是谁。
            let tail = self.slice(last.range.end..end);
            // “周砚和凶手是两个人”。
            if last.who == Who::Same && self.slice(last.range.clone()).starts_with(['两', '二']) {
                return None;
            }
            let fact = tail.strip_prefix('的').unwrap_or(&tail);
            let named = tail.is_empty()
                || formal.is_none()
                    && (!tail.contains('的') || THE_FACT.iter().any(|word| fact.starts_with(word)));
            return named.then(|| self.referred(last, hit, Deed::Kills));
        }
        // 隔着逗号的，要自成一截：“凶手，周砚，终于露面”。
        let alone = from < clause.end || self.text.clause_range(first.range.start) == first.range;
        let name = matches!(first.who, Who::Target { .. } | Who::Named);
        let touching = first.range.start == from && !rest.starts_with('的');
        // “这个凶手周砚追了二十年”。
        let tail = self.slice(first.range.end..end);
        let tail = &tail[leading(REALLY, &tail)..];
        let chased = SOUGHT.iter().any(|word| tail.starts_with(word));
        (touching && name && alone && !chased).then(|| Self::who(first))
    }

    /// 这个分句里没有写是谁，接着前面说：“周砚藏了二十年，原来就是凶手”“周砚，那个藏了二十年的凶手”。
    fn linked_earlier(&self, hit: &Range<usize>, clause: &Range<usize>) -> Option<Owner> {
        let lead = self.slice(clause.start..hit.start);
        let own = |one: &Mention| self.slice(one.range.end..hit.start) == "的";
        let nobody = self.before(hit).all(own);
        let verb = &lead[leading(REALLY, &lead)..];
        let is = is_a(verb) || FORMAL_IS.contains(&verb);
        if self.sought(hit.start) || !nobody && !is && !lead.starts_with(['那', '这']) {
            return None;
        }
        // “夜里是杀人犯”。“署名是凶手”不算。
        let when = longest(IS, |word| lead.ends_with(word))
            .and_then(|word| lead.strip_suffix(word))
            .is_some_and(|lead| lead.ends_with(WHEN));
        if is || nobody && when {
            let topic = self.topic(clause.start);
            return topic
                .unwrap_or_else(|| Some(self.owner(&(clause.start..hit.end), Deed::Kills)));
        }
        // “周砚，那个藏了二十年的凶手”“周砚，凶手。”“周砚的真实身份：凶手。”
        let last = clause.start.checked_sub(1)?;
        let sentence = self.text.sentence(hit.start);
        if hit.end < clause.end || self.text.sentence(last) != sentence {
            return None;
        }
        let earlier = self.text.clause_range(last);
        let one = self.within(earlier.clone()).last()?;
        let about = self.slice(one.range.end..clause.start);
        let whole = one.range.start == earlier.start
            && (about.is_empty() || identity(&about) == Some(about.len()));
        let ends = hit.end == self.text.sentences(sentence, sentence).end;
        let alone = ends && (lead.is_empty() || ONE.contains(&lead.as_str()));
        let apposed = about.is_empty() && lead.contains(['这', '那', '的']);
        (alone && whole || apposed).then(|| Self::who(one))
    }
}

/// “是”和身份中间只能是说这个身份的：“是杀害她的凶手”“是本案唯一凶手”算，“是他唯一一次想要放过凶手”不算。
fn is_a(verb: &str) -> bool {
    longest(&[IS, WAS].concat(), |word| verb.starts_with(word)).is_some_and(|word| {
        // “这起案件的第三名受害者”。
        let mut about =
            verb[word.len()..].trim_end_matches(|c| NUMERALS.contains(c) || MEASURES.contains(c));
        while !about.ends_with('的') && about.chars().count() > MODIFIER_CHARS {
            match longest(&[REALLY, THIS, ONE].concat(), |word| about.ends_with(word)) {
                Some(word) => about = &about[..about.len() - word.len()],
                None => return false,
            }
        }
        true
    })
}
