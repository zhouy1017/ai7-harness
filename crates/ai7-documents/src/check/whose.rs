//! 一件事是谁的：句子里提到了谁，哪个是主语，哪个身份说的是谁。
//!
//! 看的是词的先后和 `words.rs` 里的词表，不懂语法。看不出是别人的，一律按谜底里的那个人算。

use std::{ops::Range, sync::LazyLock};

use ai7_text::Lexicon;

use super::{
    Passage,
    fold::Letters,
    limits::{JOINED_WITHIN, MODIFIER_CHARS, NEARLY_WITHIN, PERSON_WORD, THING_CHARS},
    spoilers::{Hit, Sort},
    words::*,
};

/// 提到的一个人。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Mention {
    pub(super) range: Range<usize>,
    pub(super) who: Who,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Who {
    /// 谜底里的人，第几个。只有一个字的称呼认不准，另记。
    Target { person: usize, sure: bool },
    /// 指回前面说过的人。
    Same,
    /// 书里别的人。
    Named,
    /// 亲属和有来往的人。
    Kin,
    /// 按身份、职业和泛指叫的人。
    Other,
}

/// 这件事是谁的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Owner {
    Target,
    /// 看不出是别人。
    Open,
    Other,
}

/// 一篇文字，配上一条谜底里的人。
pub(super) struct Scene<'a> {
    pub(super) passages: &'a [Passage<'a>],
    pub(super) text: &'a Letters,
    /// 每个字所在的词。
    pub(super) words: &'a [Range<usize>],
    titles: &'a [(Range<usize>, bool)],
    pub(super) mentions: Vec<Mention>,
    /// 这条谜底说了几个人。
    pub(super) people: usize,
}

impl<'a> Scene<'a> {
    pub(super) fn new(
        passages: &'a [Passage<'a>],
        text: &'a Letters,
        words: &'a [Range<usize>],
        titles: &'a [(Range<usize>, bool)],
        who: &[Vec<String>],
        everyone: &[String],
    ) -> Self {
        let mut scene = Self {
            passages,
            text,
            words,
            titles,
            mentions: Vec::new(),
            people: who.len(),
        };
        let mut found: Vec<Mention> = Vec::new();
        let target = |name: &str| {
            who.iter()
                .position(|names| names.iter().any(|one| one == name))
        };
        for range in text.find(&Lexicon::new(everyone)) {
            let name = text.slice(range.clone());
            let single = range.len() == 1;
            // 一个字的称呼要单独成词才算。
            if single && words[range.start] != range {
                continue;
            }
            let who = match target(&name) {
                Some(person) => Who::Target {
                    person,
                    sure: !single,
                },
                None => Who::Named,
            };
            found.push(Mention { range, who });
        }
        for (table, who) in [
            (KIN, Who::Kin),
            (OTHERS, Who::Other),
            (CULPRIT, Who::Other),
            (SAME, Who::Same),
            (SPEAKERS, Who::Same),
        ] {
            for range in text.find(&Lexicon::new(table)) {
                if !scene.aligned(&range) || range.len() == 1 && words[range.start] != range {
                    continue;
                }
                // “过去的自己已经死了”是打比方。
                let past = text.slice(range.clone()) == "自己"
                    && range.start > 0
                    && text.chars[range.start - 1] == '的';
                let who = if past { Who::Other } else { who.clone() };
                found.push(Mention { range, who });
            }
        }
        for word in words
            .iter()
            .filter(|word| PERSON_WORD.contains(&word.len()))
        {
            let slice = text.slice(word.clone());
            if slice.ends_with(['人', '者']) && !NOT_PEOPLE.contains(&slice.as_str()) {
                found.push(Mention {
                    range: word.clone(),
                    who: Who::Other,
                });
            }
        }
        // 叠在一起的取长的；一样长的，书里的名称在前。
        found.sort_by_key(|one| (usize::MAX - one.range.len(), one.range.start));
        let mut kept: Vec<Mention> = Vec::new();
        for one in found {
            if !kept.iter().any(|other| overlap(&other.range, &one.range)) {
                kept.push(one);
            }
        }
        // “空无一人”“没有一个人”说的是没有人。
        let nobody = |range: &Range<usize>| {
            let lead = text.slice(range.start.saturating_sub(2)..range.start);
            text.slice(range.clone()).ends_with('人')
                && (lead.ends_with(['无', '没']) || lead == "没有")
        };
        kept.retain(|one| !scene.in_title(&one.range) && !nobody(&one.range));
        kept.sort_by_key(|one| one.range.start);
        scene.mentions = kept;
        scene
    }

    /// 书名自己不算。没有书名号、又正好和书名一样的分不出，照算。
    pub(super) fn in_title(&self, range: &Range<usize>) -> bool {
        self.titles.iter().any(|(title, bracketed)| {
            title.start <= range.start
                && range.end <= title.end
                && (*bracketed || title.len() > range.len())
        })
    }

    /// 没有哪个词和它咬着，各占对方一半：“医生死了”里的“生死”就是咬着的。
    pub(super) fn aligned(&self, range: &Range<usize>) -> bool {
        let (first, last) = (&self.words[range.start], &self.words[range.end - 1]);
        first == last || first.start == range.start && last.end == range.end
    }

    /// 紧跟在后面的是不是表里的词。
    pub(super) fn followed(&self, at: usize, table: &[&'static str]) -> Option<&'static str> {
        let clause = self.text.clause_range(at.checked_sub(1)?);
        let rest = self.slice(at..clause.end);
        longest(table, |word| rest.starts_with(word))
    }

    /// 这件事是谁的；换了说法、没有真的发生、只是在找在查的，回空。
    pub(super) fn verdict(&self, hit: &Hit) -> Option<Owner> {
        if !matches!(hit.sort, Sort::Role | Sort::Victim)
            && (self.denied(&hit.range) || self.nearly(&hit.range))
        {
            return None;
        }
        // “一座死去的火山，一个沉默的女人：林晚”。
        if hit.sort == Sort::Happened
            && self.describes_a_thing(&hit.range)
            && self.attached(&hit.range).is_none()
        {
            return None;
        }
        if self.identified(&hit.range, matches!(hit.sort, Sort::Role | Sort::Victim)) {
            return Some(Owner::Target);
        }
        match hit.sort {
            Sort::Happened => {
                let follows = self.text.chars.get(hit.range.end);
                let itself = hit.range.len() == 1
                    && self.text.chars[hit.range.start] == '死'
                    && follows.is_some_and(|c| DEATH_ITSELF.contains(*c))
                    && self.text.sentence(hit.range.start) == self.text.sentence(hit.range.end);
                // “林晚死也不肯”不是说她死了，“林晚的死都怪周砚”是。
                let stubborn = itself
                    && follows.is_some_and(|c| "也都不".contains(*c))
                    && !matches!(
                        self.text.chars.get(hit.range.start.wrapping_sub(1)),
                        Some('的' | '之')
                    );
                // “死的不是林晚”。
                let rest = self.slice(hit.range.end..self.text.clause_range(hit.range.start).end);
                let other = rest
                    .strip_prefix('的')
                    .is_some_and(|rest| rest[leading(REALLY, rest)..].starts_with("不是"));
                if other || stubborn || itself && self.attached(&hit.range).is_none() {
                    return None;
                }
                let owner = self.owner(&hit.range, Deed::Dies);
                // “如果明天就会死去，你最想见谁”：没有说是谁。
                let nobody = owner == Owner::Open && self.supposed(hit.range.start);
                (!nobody).then_some(owner)
            }
            Sort::Killed => self.killed(&hit.range),
            Sort::Attached => self.attached(&hit.range),
            Sort::Role | Sort::Victim => self.role(&hit.range),
            Sort::Attacked => self.kills(&hit.range, true),
            Sort::Slew => self.kills(&hit.range, false),
            Sort::Maybe | Sort::Not => None,
        }
    }

    pub(super) fn slice(&self, range: Range<usize>) -> String {
        self.text.slice(range.start.min(range.end)..range.end)
    }

    fn same_clause(&self, one: usize, other: usize) -> bool {
        self.text.clause(one) == self.text.clause(other)
    }

    /// 紧挨在前面的那个词。
    fn word_before(&self, at: usize) -> Option<Range<usize>> {
        let before = at.checked_sub(1)?;
        self.same_clause(before, at.min(self.text.len() - 1))
            .then(|| self.words[before].start..at)
    }

    /// 同一个分句里排在前面、后面的人，近的在先。
    fn before(&self, range: &Range<usize>) -> impl Iterator<Item = &Mention> {
        let clause = self.text.clause_range(range.start);
        let within =
            move |one: &&Mention| clause.start <= one.range.start && one.range.end <= range.start;
        self.mentions.iter().rev().filter(within)
    }

    fn after(&self, range: &Range<usize>) -> impl Iterator<Item = &Mention> {
        let clause = self.text.clause_range(range.start);
        let within =
            move |one: &&Mention| range.end <= one.range.start && one.range.end <= clause.end;
        self.mentions.iter().filter(within)
    }

    fn who(mention: &Mention) -> Owner {
        match mention.who {
            Who::Target { .. } => Owner::Target,
            Who::Same => Owner::Open,
            Who::Named | Who::Kin | Who::Other => Owner::Other,
        }
    }

    /// 后面跟着一个分句专门点出是谁：“有人死了，那人正是林晚”“真凶露面了。就是周砚”。
    fn identified(&self, hit: &Range<usize>, role: bool) -> bool {
        let sentence = self.text.sentence(hit.start);
        let mut at = self.text.clause_range(hit.start).end;
        // “老人临死前见的最后一个人，正是林晚”“凶手的下一个目标，正是周砚”：点出的是另一个人。
        let rest = self.slice(hit.end..at);
        let verb = rest[leading(REALLY, &rest)..].trim_start_matches(['并', '不']);
        let equals = IS.iter().any(|word| verb.starts_with(word));
        if rest.contains('的')
            && !equals
            && identity(&rest).is_none()
            && (role || self.before(hit).next().is_some())
        {
            return false;
        }
        // “所有人都死了，包括林晚”。“所有人都看着他死去，包括林晚”不算。
        let everyone = self.before(hit).next().is_some_and(|one| {
            let link = self.slice(one.range.end..hit.start);
            one.who == Who::Other && link.chars().all(|c| "都全部也已经".contains(c))
        });
        while at < self.text.len() {
            let clause = self.text.clause_range(at);
            let next = self.text.sentence(at) == sentence + 1;
            if !next && self.text.sentence(at) != sentence {
                return false;
            }
            at = clause.end;
            let named = self
                .mentions
                .iter()
                .find(|one| one.range.end == clause.end && matches!(one.who, Who::Target { .. }));
            if let Some(one) = named {
                let lead = self.slice(clause.start..one.range.start);
                let lead = &lead[leading(&[REALLY, SAME].concat(), &lead)..];
                // “他的名字叫周砚”。
                let named = longest(IDENTITY, |word| lead.starts_with(word));
                let lead = &lead[named.map_or(0, str::len)..];
                // “正是报案的周砚”。
                let is = longest(IS, |word| lead.starts_with(word));
                if is.is_some_and(|word| lead.len() == word.len() || lead.ends_with('的'))
                    || CALLED.contains(&lead)
                    || everyone && INCLUDING.contains(&lead)
                {
                    return true;
                }
                // “谁是凶手？周砚！”“凶手的身份终于揭晓：周砚。”
                let ends = clause.end == self.text.len()
                    || self.text.sentence(clause.end) != self.text.sentence(clause.start);
                let asks = self.text.around(self.passages, &one.range).1;
                if one.range == clause
                    && ends
                    && self.text.same_passage(hit.start, clause.start)
                    && !matches!(asks, Some('？' | '?'))
                {
                    return true;
                }
            }
            // 下一句只看开头的一截。
            if next || self.introduces(&clause) {
                return false;
            }
        }
        false
    }

    /// “凶手逍遥法外，只有一个老警察不肯放弃，他叫周砚”：中间新出来一个人，后面点的是他的名字。
    fn introduces(&self, clause: &Range<usize>) -> bool {
        let inside =
            |one: &&Mention| clause.start <= one.range.start && one.range.end <= clause.end;
        let mut inside = self.mentions.iter().filter(inside);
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
        let at = skip(hit.start);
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

    fn nearly(&self, hit: &Range<usize>) -> bool {
        let clause = self.text.clause_range(hit.start);
        let from = clause.start.max(hit.start.saturating_sub(NEARLY_WITHIN));
        let lead = self.slice(from..hit.start);
        NEARLY.iter().any(|word| lead.contains(word))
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
        let person = self.after(hit).any(|one| one.range.start == at);
        let open = rest.is_empty()
            || rest.starts_with('不')
            || leading(REALLY, rest) + leading(IS, rest) > 0;
        !person && !open && !EVENTS.iter().any(|word| rest.contains(word))
    }

    /// 紧跟着谁：“林晚的葬礼”“林晚已经死亡”。
    fn attached(&self, hit: &Range<usize>) -> Option<Owner> {
        let mention = self.before(hit).next()?;
        let mut link = self.slice(mention.range.end..hit.start);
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
        // “牺牲了自己的青春”说的不是死。
        let rest = self.slice(hit.end..clause.end);
        let rest = rest.strip_prefix('了').unwrap_or(&rest);
        let open = rest.is_empty()
            || rest.starts_with(['于', '在', '后', '前', '时', '的', '之', '以', '那', '当']);
        (self.slice(hit.clone()) != "牺牲" || open).then(|| Self::who(mention))
    }

    /// 前面这个人在句子里是什么身份。
    fn mark(&self, mention: &Mention) -> Mark {
        let clause = self.text.clause_range(mention.range.start);
        let start = mention.range.start;
        let Some(word) = self.word_before(start) else {
            return Mark::Plain;
        };
        let is = |table: &[&str], word: &Range<usize>| {
            table.contains(&self.slice(word.clone()).as_str())
        };
        if mention.who == Who::Other && self.slice(mention.range.clone()) != "谁" {
            // “是一名护士”“这个女孩”。
            let mut word = word.clone();
            if is(ONE, &word)
                && let Some(more) = self.word_before(word.start)
            {
                word = more;
            }
            if is(AS, &word) {
                return Mark::Described;
            }
            if is(BACK, &word) {
                return Mark::Pointed;
            }
        }
        // “和周砚”“和另外六个人”。
        let previous = self.before(&mention.range).next();
        let link = previous.map_or(clause.start, |one| one.range.end)..start;
        let joined =
            (1..=JOINED_WITHIN).contains(&link.len()) && is(TOGETHER, &self.words[link.start]);
        if is(TOGETHER, &word) || joined {
            return Mark::Joined;
        }
        if is(BY, &word) {
            return Mark::By;
        }
        if is(LET, &word) {
            return Mark::Let;
        }
        if is(TO, &word) {
            return Mark::To;
        }
        if is(AT, &word) && self.followed(mention.range.end, PLACES).is_some() {
            return Mark::For;
        }
        if previous.is_some_and(|one| one.range.end == start && self.text.parted(start - 1, start))
        {
            return Mark::Joined;
        }
        // “为了救周砚”：目的是后面这个人，主语在前面。
        let mut at = previous.map_or(clause.start, |one| one.range.end);
        while at < start {
            let word = self.words[at].clone();
            // “把那个无辜的女孩”。
            if is(&["把"], &word) {
                return Mark::To;
            }
            let long = |word: &str| word.chars().count() > 1;
            if is(FOR, &word) || self.followed(at, FOR).is_some_and(long) {
                return Mark::For;
            }
            at = word.end.max(at + 1);
        }
        Mark::Plain
    }

    /// 一个分句的主语：排在最前面的人。“林晚的父亲”是父亲。
    fn subject(&self, clause: Range<usize>) -> Option<Owner> {
        // “周砚，这个最不起眼的老警察，才是凶手”：中间这一截说的还是前面那个人。
        let text = self.slice(clause.clone());
        if longest(THIS, |word| text.starts_with(word)).is_some()
            && self
                .mentions
                .iter()
                .any(|one| one.range.end == clause.end && one.who == Who::Other)
        {
            return None;
        }
        let mut inside = self
            .mentions
            .iter()
            .filter(|one| clause.start <= one.range.start && one.range.end <= clause.end)
            .peekable();
        let mut first = loop {
            let one = inside.next()?;
            match self.mark(one) {
                Mark::For | Mark::By | Mark::Let | Mark::To | Mark::Described => {}
                Mark::Pointed => return Some(Owner::Open),
                Mark::Plain | Mark::Joined => break one,
            }
        };
        while let Some(next) = inside.next_if(|next| self.belongs(first, next)) {
            first = next;
        }
        Some(Self::who(first))
    }

    /// 后面这个人是前面这个人的谁：“林晚的父亲”“林晚父亲”；或者就是同一个人：“警察周砚”。
    fn belongs(&self, first: &Mention, next: &Mention) -> bool {
        let link = self.slice(first.range.end..next.range.start);
        let title = matches!(first.who, Who::Kin | Who::Other)
            && matches!(next.who, Who::Target { .. } | Who::Named)
            && !self.text.parted(first.range.start, next.range.start);
        link == "的" || link.is_empty() && (next.who == Who::Kin || title)
    }

    /// 这件事是谁的。
    fn owner(&self, hit: &Range<usize>, deed: Deed) -> Owner {
        if let Some(object) = self.object(hit, deed) {
            return object;
        }
        let clause = self.text.clause_range(hit.start);
        let mut before = self.before(hit).peekable();
        let alone = before.peek().is_none();
        while let Some(one) = before.next() {
            let link = self.slice(one.range.end..hit.start);
            let owned = matches!(link.as_str(), "之" | "的");
            let mark = self.mark(one);
            // “林晚医生”就是林晚。
            if one.who == Who::Other
                && let Some(next) = before.peek()
                && next.range.end == one.range.start
                && !self.text.parted(one.range.start - 1, one.range.start)
            {
                continue;
            }
            match mark {
                Mark::Joined if Self::who(one) == Owner::Other => continue,
                Mark::For if !owned => continue,
                Mark::By if deed != Deed::Kills && !owned => continue,
                Mark::Let if deed == Deed::Killed && !owned => continue,
                Mark::To if deed == Deed::Kills => continue,
                // “林晚和她的孩子都死了”。
                _ if self.with_theirs(one) => {
                    before.next();
                    continue;
                }
                Mark::Described => continue,
                Mark::Pointed => return Owner::Open,
                _ if self.of_something(one, hit) => return Owner::Other,
                // “林晚生下女儿后去世了”。
                _ if link.starts_with('后') && !link.starts_with("后来") => {
                    let subject = self.subject(clause.start..one.range.start);
                    return subject.unwrap_or_else(|| Self::who(one));
                }
                _ => return self.referred(one, hit, deed),
            }
        }
        // “黛玉之死”：“之”前面是没有列出来的人。
        if deed == Deed::Dies
            && hit.start > clause.start + 1
            && self.text.chars[hit.start - 1] == '之'
        {
            return Owner::Other;
        }
        // “在林晚怀里死去的是沈青”“冻死的不只是庄稼”。
        if cleft(&self.slice(hit.end..clause.end)) {
            let last = self
                .after(hit)
                .last()
                .filter(|one| one.range.end == clause.end);
            return last.map_or(Owner::Other, Self::who);
        }
        // 这个分句没有主语，接着前面的分句说。
        let sentence = self.text.sentence(hit.start);
        let mut at = clause.start;
        while at > 0 && self.text.sentence(at - 1) == sentence {
            let earlier = self.text.clause_range(at - 1);
            at = earlier.start;
            if let Some(owner) = self.subject(earlier) {
                return owner;
            }
        }
        // “去世前，父亲把信交给林晚”。
        let rest = self.slice(hit.end..clause.end);
        let when = rest.starts_with(['前', '后', '时', '之', '以', '那']);
        if alone
            && when
            && self.after(hit).next().is_none()
            && clause.end < self.text.len()
            && self.text.sentence(clause.end) == sentence
        {
            let next = self.text.clause_range(clause.end);
            return self.subject(next).unwrap_or(Owner::Open);
        }
        Owner::Open
    }

    /// “沈青的钱包失踪了”：说的是他的一样东西。
    fn of_something(&self, one: &Mention, hit: &Range<usize>) -> bool {
        let link = self.slice(one.range.end..hit.start);
        let Some(link) = link.strip_prefix('的') else {
            return false;
        };
        let word = self.slice(self.words.get(one.range.end + 1).cloned().unwrap_or(0..0));
        let about = [OWN, GLUE, EVENTS]
            .iter()
            .any(|table| longest(table, |own| link.starts_with(own)).is_some());
        (1..=THING_CHARS).contains(&link.chars().count()) && !about && !word.ends_with(['然', '地'])
    }

    /// 代词指的是谁。前面提过这个人，就可能是他；前面只提过别人，或者后面才出现这个人的名字
    /// （“他死在林晚面前”“他死后，林晚回了家”），指的就是别人。
    fn referred(&self, one: &Mention, hit: &Range<usize>, deed: Deed) -> Owner {
        let word = self.slice(one.range.clone());
        if SPEAKERS.contains(&word.as_str()) {
            return self.speaker(one, word.starts_with('我'), hit, deed);
        }
        if word == "自己" && one.who == Who::Same {
            return self.oneself(one, hit);
        }
        if !PRONOUNS.contains(&word.as_str()) {
            return Self::who(one);
        }
        let sentence = self.text.sentence(hit.start);
        let mut others = false;
        for earlier in self
            .mentions
            .iter()
            .rev()
            .filter(|other| other.range.end <= one.range.start)
        {
            if self.text.sentence(earlier.range.start) != sentence {
                break;
            }
            match Self::who(earlier) {
                Owner::Target => return Owner::Open,
                Owner::Other => others = true,
                Owner::Open => {}
            }
        }
        let clause = self.text.clause_range(hit.start);
        let later = self.mentions.iter().any(|other| {
            one.range.end <= other.range.start
                && other.range.end <= clause.end
                && Self::who(other) == Owner::Target
        });
        let when = self.slice(hit.end..clause.end);
        let when = when.starts_with(['前', '后', '时', '的', '之', '以', '那']);
        if others || later || when {
            Owner::Other
        } else {
            Owner::Open
        }
    }

    /// “我、你”是谁。活人说死，说的是假设。“你就是凶手”出自他的口，说的就不是他。
    fn speaker(&self, one: &Mention, me: bool, hit: &Range<usize>, deed: Deed) -> Owner {
        if deed != Deed::Kills {
            return Owner::Other;
        }
        let sentence = self.text.sentence(one.range.start);
        let first = |sentence: usize| {
            self.mentions.iter().find(|other| {
                other.who != Who::Same
                    && !overlap(&other.range, hit)
                    && self.text.sentence(other.range.start) == sentence
            })
        };
        let first = first(sentence).or_else(|| first(sentence + 1));
        let him = first.is_some_and(|first| Self::who(first) == Owner::Target);
        // “周砚，你就是凶手”：单独叫一声名字的，叫的就是“你”。
        let called = |first: &Mention| self.text.clause_range(first.range.start) == first.range;
        if !me && first.is_some_and(called) {
            return if him { Owner::Open } else { Owner::Other };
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
        let mut subject = self.subject(from..one.range.start);
        while subject.is_none()
            && clause.start > 0
            && self.text.sentence(clause.start - 1) == self.text.sentence(one.range.start)
        {
            clause = self.text.clause_range(clause.start - 1);
            subject = self.subject(clause.clone());
        }
        match subject {
            Some(Owner::Other) => Owner::Other,
            _ => Owner::Open,
        }
    }

    /// “和她的孩子”：连着孩子前面那个人一起说。
    fn with_theirs(&self, one: &Mention) -> bool {
        let owner = self.before(&one.range).next();
        owner.is_some_and(|owner| {
            PRONOUNS.contains(&self.slice(owner.range.clone()).as_str())
                && self.slice(owner.range.end..one.range.start) == "的"
                && self.mark(owner) == Mark::Joined
        })
    }

    /// 后面跟着的那个人：“死了丈夫”“去世多年的母亲”“杀死了周砚”“死在林晚怀里的周砚”。
    fn object(&self, hit: &Range<usize>, deed: Deed) -> Option<Owner> {
        let clause = self.text.clause_range(hit.start);
        if deed != Deed::Kills {
            let rest: Vec<char> = self.text.chars[hit.end..clause.end].to_vec();
            let done = rest.iter().take_while(|c| "了过掉".contains(**c)).count();
            let done = if self.slice(hit.clone()).ends_with(['了', '过']) {
                done.max(1) - 1
            } else {
                done
            };
            let counted = &rest[done..];
            let number = counted
                .iter()
                .take_while(|c| "0123456789一二两三四五六七八九十百千几数多".contains(**c));
            let number = number.count();
            let after = &counted[number..];
            let text: String = counted.iter().collect();
            if longest(MANY, |word| text.starts_with(word)).is_some() {
                return Some(Owner::Other);
            }
            let people = number > 0 && after.first().is_some_and(|c| "个名位口条人".contains(*c));
            let time = after.get(1).is_some_and(|c| "月小世星礼".contains(*c));
            if people && !time {
                return Some(Owner::Other);
            }
        }
        let next = self.after(hit).next()?;
        let link = self.slice(hit.end..next.range.start);
        let direct = matches!(link.as_str(), "" | "了" | "过" | "掉" | "掉了");
        let lost = matches!(next.who, Who::Kin | Who::Other);
        let finished =
            next.who == Who::Kin || !link.is_empty() || self.slice(hit.clone()).ends_with('了');
        match deed {
            Deed::Killed if direct => return Some(Self::who(self.relative(hit, next))),
            Deed::Dies if direct && lost && finished => return Some(Self::who(next)),
            _ => {}
        }
        if deed == Deed::Kills {
            return None;
        }
        let modifies = link.ends_with('的')
            && link.chars().count() <= MODIFIER_CHARS
            && !link.starts_with(['在', '于', '得', '后', '前', '时', '因']);
        if modifies {
            return Some(self.equated(next, clause.end));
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

    /// “死去的人就是林晚”：后面点出了是谁，就是那个人。
    fn equated(&self, one: &Mention, end: usize) -> Owner {
        let rest = self.slice(one.range.end..end);
        let adverbs = leading(REALLY, &rest);
        let named = self.mentions.iter().rfind(|last| last.range.end == end);
        match named {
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
            && next.who == Who::Kin
            && self.belongs(one, next)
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
        // “被人毒死”“被周砚毒死”。
        let clause = self.text.clause_range(hit.start);
        let passive = self.words[clause.start..hit.start].iter();
        let passive = { passive }.any(|word| {
            [BY, LET]
                .concat()
                .contains(&self.slice(word.clone()).as_str())
        }) || longest(BY, |word| {
            self.slice(clause.start..hit.start).ends_with(word)
        })
        .is_some();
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
            (word == "人" || CULPRIT.contains(&word.as_str())) && about(one)
        });
        if let Some(culprit) = culprit {
            return self.role(&(hit.start..culprit.range.end));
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

    /// 前面是不是“寻找、追查、面对”。
    fn sought(&self, at: usize) -> bool {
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
                    // “认定为凶手”的“为”不是“为了”。
                    word != "被"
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
        let mut lead = self.slice(clause.clone());
        if longest(THIS, |word| lead.starts_with(word)).is_some() {
            return None;
        }
        let one = self.mentions.iter().rfind(|one| one.range.end == start)?;
        // “周砚就是那个戴面具的人，也就是凶手”：前一个分句说的已经是他是谁。
        let first = self
            .mentions
            .iter()
            .find(|one| one.range.start >= clause.start)?;
        let verb = self.slice(first.range.end..one.range.start);
        let verb = &verb[leading(REALLY, &verb)..];
        if IS.iter().any(|word| verb.starts_with(word)) {
            return None;
        }
        lead = self.slice(clause.start..one.range.start);
        while let Some(word) = longest(&[THIS, ONE].concat(), |word| lead.ends_with(word)) {
            lead.truncate(lead.len() - word.len());
        }
        (lead.ends_with('的') && lead.len() > "的".len()).then(|| Some(Self::who(one)))
    }

    /// 句子里有没有把谁和这个身份连起来。只是同在一句里不算：悬疑书的简介里，侦探和凶手总在一句里。
    fn role(&self, hit: &Range<usize>) -> Option<Owner> {
        let clause = self.text.clause_range(hit.start);
        // “凶手的儿子”“凶手留下的线索”说的是别的；“周砚是凶手的真相”说的还是这件事。
        let run = (hit.end..clause.end).find(|&at| self.text.parted(at - 1, at));
        let rest = self.slice(hit.end..run.unwrap_or(clause.end));
        let itself = rest
            .split_once('的')
            .is_none_or(|(_, about)| THE_FACT.iter().any(|fact| about.starts_with(fact)));
        if self.same_person(hit) {
            return Some(Owner::Target);
        }
        itself
            .then(|| self.linked_before(hit, &clause))
            .flatten()
            .or_else(|| self.named_after(hit, &clause))
            .or_else(|| itself.then(|| self.linked_earlier(hit, &clause)).flatten())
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
            && self.mentions.iter().any(|one| {
                matches!(one.who, Who::Target { .. })
                    && (one.range.end < hit.start && joined(one.range.end, hit.start)
                        || hit.end < one.range.start && joined(hit.end, one.range.start))
            })
    }

    /// “周砚就是真凶”“周砚这个凶手”“周砚是杀害林晚的凶手”。
    fn linked_before(&self, hit: &Range<usize>, clause: &Range<usize>) -> Option<Owner> {
        let nearest = self.before(hit).next()?;
        // “认定周砚为凶手”。“为凶手辩护”后面还有话。
        if hit.end == clause.end && self.slice(nearest.range.end..hit.start) == "为" {
            return Some(Self::who(nearest));
        }
        if self.sought(hit.start) {
            return None;
        }
        // 连着身份的不一定是最近的那个。“林晚的生父”里，林晚不是生父。
        let linked = self.before(hit).find(|one| {
            let link = self.slice(one.range.end..hit.start);
            // “周砚的真实身份是杀人犯”。
            let from = identity(&link).map_or(0, |word| "的".len() + word.len());
            let verb = &link[from + leading(REALLY, &link[from..])..];
            verb.is_empty() && from == 0 && !link.starts_with('的') || is_a(verb)
        })?;
        Some(self.referred(linked, hit, Deed::Kills))
    }

    /// “凶手就是周砚”“凶手，正是那个温和的周砚”“幕后黑手周砚”“凶手的真实身份是周砚”。
    fn named_after(&self, hit: &Range<usize>, clause: &Range<usize>) -> Option<Owner> {
        let sentence = self.text.sentence(hit.start);
        let mut from = hit.end;
        let mut end = clause.end;
        if from == end && end < self.text.len() && self.text.sentence(end) == sentence {
            end = self.text.clause_range(end).end;
        }
        let mut rest = self.slice(from..end);
        if let Some(word) = identity(&rest) {
            rest.drain(.."的".len() + word.len());
            from += 1 + word.chars().count();
        }
        let adverbs = leading(REALLY, &rest);
        let is = |table| longest(table, |word| rest[adverbs..].starts_with(word));
        let copula = is(IS).or(is(CALLED));
        from += rest[..adverbs + copula.map_or(0, str::len)].chars().count();
        let inside = |one: &&Mention| from <= one.range.start && one.range.end <= end;
        let first = self.mentions.iter().find(inside)?;
        let last = self.mentions.iter().rfind(inside)?;
        if copula.is_some() {
            // “凶手是周砚最信任的人”说的不是周砚。
            let tail = self.slice(last.range.end..end);
            let fact = tail.strip_prefix('的').unwrap_or(&tail);
            let named = !tail.contains('的') || THE_FACT.iter().any(|word| fact.starts_with(word));
            return named.then(|| self.referred(last, hit, Deed::Kills));
        }
        // 隔着逗号的，要自成一截：“凶手，周砚，终于露面”。
        let alone = from < clause.end || self.text.clause_range(first.range.start) == first.range;
        let name = matches!(first.who, Who::Target { .. } | Who::Named);
        let touching = first.range.start == from && !rest.starts_with('的');
        (touching && name && alone).then(|| Self::who(first))
    }

    /// 这个分句里没有写是谁，接着前面说：“周砚藏了二十年，原来就是凶手”“周砚，那个藏了二十年的凶手”。
    fn linked_earlier(&self, hit: &Range<usize>, clause: &Range<usize>) -> Option<Owner> {
        let lead = self.slice(clause.start..hit.start);
        let own = |one: &Mention| self.slice(one.range.end..hit.start) == "的";
        let nobody = self.before(hit).all(own);
        let is = is_a(&lead[leading(REALLY, &lead)..]);
        if self.sought(hit.start) || !nobody && !is && !lead.starts_with(['那', '这']) {
            return None;
        }
        // “夜里是杀人犯”。“署名是凶手”不算。
        let when = longest(IS, |word| lead.ends_with(word))
            .and_then(|word| lead.strip_suffix(word))
            .is_some_and(|lead| lead.ends_with(WHEN));
        if is || nobody && when {
            let topic = self.topic(clause.start);
            return topic.unwrap_or_else(|| Some(self.owner(hit, Deed::Kills)));
        }
        let apposed = hit.end == clause.end
            && lead.contains(['这', '那', '的'])
            && self.text.sentence(clause.start.checked_sub(1)?) == self.text.sentence(hit.start);
        let last = self
            .mentions
            .iter()
            .rfind(|one| one.range.end == clause.start);
        last.filter(|_| apposed).map(Self::who)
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

/// “是”和身份中间只能是说这个身份的：“是杀害她的凶手”“是本案唯一凶手”算，“是他唯一一次想要放过凶手”不算。
fn is_a(verb: &str) -> bool {
    longest(IS, |word| verb.starts_with(word)).is_some_and(|word| {
        let mut about = &verb[word.len()..];
        while !about.ends_with('的') && about.chars().count() > MODIFIER_CHARS {
            match longest(&[REALLY, THIS, ONE].concat(), |word| about.ends_with(word)) {
                Some(word) => about = &about[..about.len() - word.len()],
                None => return false,
            }
        }
        true
    })
}

/// “凶手的真实身份是周砚”：结果词后面跟着的是不是“的真实身份”。
fn identity(rest: &str) -> Option<&'static str> {
    let rest = rest.strip_prefix('的')?;
    longest(IDENTITY, |word| rest.starts_with(word))
}

/// 不带书里名称的词典，只用来认否定词。
static NAMELESS: LazyLock<Lexicon> = LazyLock::new(|| Lexicon::new([""; 0]));

/// 要问的是什么：谁死了、谁被弄死、谁动的手。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Deed {
    Dies,
    Killed,
    Kills,
}

/// 一个人前面带着什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mark {
    Plain,
    /// 和前面的人并列。
    Joined,
    /// 为了他、替他。
    For,
    /// 被他。
    By,
    /// 让他。
    Let,
    /// 把他。
    To,
    /// “是一名护士”：说的是前面那个人。
    Described,
    /// “这个女孩”：指回前面说过的人。
    Pointed,
}

pub(super) fn overlap(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.start < b.end && b.start < a.end
}

pub(super) fn longest(table: &[&'static str], fits: impl Fn(&str) -> bool) -> Option<&'static str> {
    let fits = table.iter().copied().filter(|word| fits(word));
    fits.max_by_key(|word| word.len())
}

/// 开头连着几个表里的词，一共多少字节。
fn leading(table: &[&'static str], text: &str) -> usize {
    let mut size = 0;
    while let Some(word) = longest(table, |word| text[size..].starts_with(word)) {
        size += word.len();
    }
    size
}
