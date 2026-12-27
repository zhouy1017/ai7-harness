//! 句子里提到了谁，每个人是以什么身份提到的，除了他们还说了些什么。
//!
//! 看的是词的先后和 `words.rs` 里的词表，不懂语法。

use std::ops::Range;

use ai7_text::Lexicon;

use super::{
    Passage,
    fold::Letters,
    limits::{ADJECTIVE_CHARS, JOINED_WITHIN, NOUN_PHRASE, PERSON_WORD},
    words::*,
};

/// 提到的一个人。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Mention {
    /// 连同紧跟着的称呼和身份：“林晚医生”“林晚这个善良的女人”“护士林晚”。
    pub(super) range: Range<usize>,
    /// 其中的名字。
    pub(super) name: Range<usize>,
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

/// 一个人前面带着什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Mark {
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
    /// “这个女孩”“这位老警察”：指回前面说过的人。
    Pointed,
    /// “那个女孩”：可能是前面说过的人，也可能是另一个。
    Far,
}

/// 打头的是“这个”还是“那个”。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pointer {
    None,
    This,
    That,
    One,
}

/// 一截文字里，去掉时间、地点、样子、原因，还剩下什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Rest {
    /// 什么也没有，或者只有做了什么。没有写是谁。
    Nothing,
    /// 一个人、一样活物、一样东西。
    Someone,
    /// 认不出。
    Unknown,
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
        roles: &[String],
    ) -> Self {
        let mut scene = Self {
            passages,
            text,
            words,
            titles,
            mentions: Vec::new(),
            people: who.len(),
        };
        scene.mentions = scene.merged(&scene.found(who, everyone), roles);
        scene
    }

    /// 名字、称呼、身份和代词出现的地方。
    fn found(&self, who: &[Vec<String>], everyone: &[String]) -> Vec<Mention> {
        let (text, words) = (self.text, self.words);
        let mut found: Vec<Mention> = Vec::new();
        let mut add = |range: Range<usize>, who| {
            found.push(Mention {
                name: range.clone(),
                range,
                who,
            });
        };
        let target = |name: &str| {
            who.iter()
                .position(|names| names.iter().any(|one| one == name))
        };
        for range in text.find(&Lexicon::new(everyone)) {
            let single = range.len() == 1;
            // 一个字的称呼要单独成词才算。
            if single && words[range.start] != range {
                continue;
            }
            let who = match target(&text.slice(range.clone())) {
                Some(person) => Who::Target {
                    person,
                    sure: !single,
                },
                None => Who::Named,
            };
            add(range, who);
        }
        for (table, who) in [
            (KIN, Who::Kin),
            (OTHERS, Who::Other),
            (CULPRIT, Who::Other),
            (SAME, Who::Same),
            (SPEAKERS, Who::Same),
        ] {
            for range in text.find(&Lexicon::new(table)) {
                let word = &words[range.start];
                // “人是他杀的”“那个人才是凶手”里的“他杀”“人才”分词时会连在一起。
                let end = &words[range.end - 1];
                let glued = text.slice(word.clone()) == "他杀" && range.start == word.start
                    || text.slice(end.clone()) == "人才" && range.end == end.start + 1;
                if !self.aligned(&range) && !glued || range.len() == 1 && *word != range && !glued {
                    continue;
                }
                // “过去的自己已经死了”是打比方。
                let past = text.slice(range.clone()) == "自己"
                    && range.start > 0
                    && text.chars[range.start - 1] == '的';
                add(range, if past { Who::Other } else { who.clone() });
            }
        }
        // 表里没有的职业、亲属和“守夜人”“歌者”：“女医生”“钟表匠”“舅姥爷”。
        let mut at = 0;
        while at < text.len() {
            let word = words[at].clone();
            if self.is_person(&word) {
                let kin = text.slice(word.clone()).ends_with(KIN_ENDS);
                add(word.clone(), if kin { Who::Kin } else { Who::Other });
            }
            at = word.end;
        }
        // 叠在一起的取长的；一样长的，书里的名称在前。
        found.sort_by_key(|one| (usize::MAX - one.range.len(), one.range.start));
        let mut kept = apart(found, text.len(), |one| &one.range);
        // “空无一人”“没有一个人”说的是没有人。
        let nobody = |range: &Range<usize>| {
            let lead = text.slice(range.start.saturating_sub(2)..range.start);
            text.slice(range.clone()).ends_with('人')
                && (lead.ends_with(['无', '没']) || lead == "没有")
        };
        kept.retain(|one| !self.in_title(&one.range) && !nobody(&one.range));
        kept.sort_by_key(|one| one.range.start);
        kept
    }

    /// 名字和紧挨着的称呼、身份说的是一个人，并成一处。`roles` 是谜底里的身份，不能并进去。
    fn merged(&self, found: &[Mention], roles: &[String]) -> Vec<Mention> {
        let named = |one: &Mention| matches!(one.who, Who::Target { .. } | Who::Named);
        let touching = |a: usize, b: usize| a == b && a > 0 && !self.text.parted(a - 1, a);
        let is =
            |table: &[&str], one: &Mention| table.contains(&self.slice(one.range.clone()).as_str());
        let title = |one: &Mention| {
            let word = self.slice(one.range.clone());
            matches!(one.who, Who::Other | Who::Kin)
                && !roles.contains(&word)
                && ![NOT_TITLES, CULPRIT, THE_DEAD]
                    .iter()
                    .any(|table| table.contains(&word.as_str()))
        };
        let mut merged: Vec<Mention> = Vec::new();
        let mut at = 0;
        while at < found.len() {
            let mut one = found[at].clone();
            at += 1;
            // “护士林晚”“丈夫周砚”。
            if title(&one)
                && let Some(next) = found.get(at)
                && named(next)
                && touching(one.range.end, next.range.start)
            {
                one = Mention {
                    range: one.range.start..next.range.end,
                    ..next.clone()
                };
                at += 1;
            }
            if named(&one) {
                // “一个叫林晚的女人”。
                let called = merged.last().map_or(0, |last| last.range.end)..one.range.start;
                let called = self.slice(called);
                let called = CALLED.iter().any(|word| called.ends_with(word));
                // “林晚医生”“林晚姐”“林晚夫妇”“林晚这个善良的女人”。
                let size = found[at..]
                    .iter()
                    .take_while(|next| next.range.start < one.range.end + NOUN_PHRASE)
                    .position(|next| {
                        let from = one.range.end;
                        if !title(next)
                            || self.text.clause(from - 1) != self.text.clause(next.range.start)
                        {
                            return false;
                        }
                        if from == next.range.start {
                            let listed = is(OTHERS, next) || is(CALLED_AFTER, next);
                            return touching(from, from) && (listed || is(WITH_FAMILY, next));
                        }
                        let link = self.slice(from..next.range.start);
                        let such = longest(SUCH, |word| link.starts_with(word));
                        such.is_some_and(|word| modifies(&link[word.len()..]))
                    });
                let size = size.or_else(|| {
                    let next = found.get(at).filter(|_| called)?;
                    (self.slice(one.range.end..next.range.start) == "的").then_some(0)
                });
                if let Some(size) = size {
                    at += size + 1;
                    one.range.end = found[at - 1].range.end;
                }
                // 称呼不在表里的：“周砚护士长”，“林晚一家”。
                let from = one.range.end;
                if let Some(word) = self.words.get(from).cloned()
                    && touching(from, word.start)
                {
                    let family = self.followed(from, WITH_FAMILY);
                    let family = family.map(|word| from + word.chars().count());
                    let family = family.filter(|&end| self.words[end - 1].end == end);
                    let person = word.len() == 3
                        && self.is_person(&word)
                        && !self.slice(word.clone()).ends_with(['人', '者']);
                    if let Some(end) = family.or(person.then_some(word.end)) {
                        one.range.end = end;
                        while found.get(at).is_some_and(|next| next.range.start < end) {
                            at += 1;
                        }
                    }
                }
            }
            merged.push(one);
        }
        merged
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

    pub(super) fn slice(&self, range: Range<usize>) -> String {
        self.text.slice(range.start.min(range.end)..range.end)
    }

    /// 两处中间的字，插在括号里的话不算：“周砚（退休警察）是凶手”。
    pub(super) fn between(&self, from: usize, to: usize) -> String {
        let depth = |at: usize| self.text.depth(at);
        let outside = depth(from.saturating_sub(1)).max(depth(to.min(self.text.len() - 1)));
        let inside = (from..to).filter(|&at| depth(at) <= outside);
        inside.map(|at| self.text.chars[at]).collect()
    }

    /// 整个落在这一截里的人。
    pub(super) fn within(&self, range: Range<usize>) -> &[Mention] {
        let from = |one: &Mention| one.range.start < range.start;
        let from = self.mentions.partition_point(from);
        let to = |one: &Mention| one.range.end <= range.end;
        let to = self.mentions.partition_point(to);
        &self.mentions[from.min(to)..to]
    }

    /// 同一个分句里排在前面的人，近的在先。外面说的事和括号里的人不相干。
    pub(super) fn before(&self, range: &Range<usize>) -> impl Iterator<Item = &Mention> {
        let clause = self.text.clause_range(range.start);
        let depth = self.text.depth(range.start);
        let inside = self.within(clause.start..range.start).iter().rev();
        inside.filter(move |one| self.text.depth(one.name.start) <= depth)
    }

    /// 同一个分句里排在后面的人。
    pub(super) fn after(&self, range: &Range<usize>) -> impl Iterator<Item = &Mention> {
        let clause = self.text.clause_range(range.start);
        self.within(range.end.min(clause.end)..clause.end).iter()
    }

    /// 紧挨在前面的那个词。
    pub(super) fn word_before(&self, at: usize) -> Option<Range<usize>> {
        let before = at.checked_sub(1)?;
        let same = self.text.clause(before) == self.text.clause(at.min(self.text.len() - 1));
        same.then(|| self.words[before].start..at)
    }

    pub(super) fn is_word(&self, table: &[&str], word: &Range<usize>) -> bool {
        table.contains(&self.slice(word.clone()).as_str())
    }

    /// 一截文字里的词，插在括号里的不算。
    fn tokens(&self, range: Range<usize>) -> Vec<Range<usize>> {
        let depth = |at: usize| self.text.depth(at.min(self.text.len() - 1));
        let outside = depth(range.start.saturating_sub(1)).max(depth(range.end));
        let mut found = Vec::new();
        let mut at = range.start;
        while at < range.end {
            let end = self.words[at].end.min(range.end);
            if depth(at) <= outside {
                found.push(at..end);
            }
            at = end;
        }
        found
    }

    /// 从 `one` 往前，连着它的修饰从哪里开始，打头的是“这个”还是“那个”。
    fn opening(&self, one: &Mention) -> (usize, Pointer) {
        let clause = self.text.clause_range(one.range.start);
        let floor = self.before(&one.range).next();
        let floor = floor.map_or(clause.start, |one| one.range.end);
        let mut at = one.range.start;
        while at > floor && one.range.start - at < NOUN_PHRASE {
            at = self.words[at - 1].start.max(floor);
            let text = self.slice(at..one.range.start);
            let tables = [
                (BACK, Pointer::This),
                (FAR, Pointer::That),
                (ONE, Pointer::One),
            ];
            for (table, pointer) in tables {
                let word = longest(table, |word| text.starts_with(word));
                // “这口井水的人”：“这”说的是井水。
                let theirs = |rest: &str| rest.starts_with(|c| MEASURES.contains(c));
                if word.is_some_and(|word| {
                    let rest = &text[word.len()..];
                    // “这/名记者”会切在当中。
                    let cut = at > floor && matches!(self.text.chars[at - 1], '这' | '那');
                    modifies(rest) && !theirs(rest) && !cut
                }) {
                    return (at, pointer);
                }
            }
            // “两个持刀的男人”。
            let number = text.chars().take_while(|c| NUMERALS.contains(*c)).count();
            let rest: String = text.chars().skip(number).collect();
            if number > 0
                && let Some(rest) = rest.strip_prefix(|c| MEASURES.contains(c))
                && modifies(rest)
            {
                return (at, Pointer::One);
            }
        }
        (one.range.start, Pointer::None)
    }

    /// 后面这个人是前面那个人的谁，说的是后面这个：“林晚的父亲”“周砚最好的朋友”“她曾经救过的士兵”。
    pub(super) fn heads(&self, first: &Mention, next: &Mention) -> bool {
        let link = self.between(first.range.end, next.range.start);
        // “追查凶手的周砚”。
        if !matches!(next.who, Who::Kin | Who::Other) && next.range == next.name {
            return link == "的";
        }
        if link.is_empty() {
            return next.who == Who::Kin;
        }
        // “林晚把最小的孩子送回家”。
        let apart = [TOGETHER, BY, LET, TO, FOR]
            .iter()
            .any(|table| self.is_word(table, &self.words[first.range.end]));
        if apart || link.contains(['了', '着', '是', '，']) || link.chars().count() > NOUN_PHRASE
        {
            return false;
        }
        // “留下八岁的女儿”是做了什么，“留下的孩子”才是在说孩子。
        let mut inside = self
            .tokens(first.range.end..next.range.start)
            .into_iter()
            .peekable();
        while let Some(word) = inside.next() {
            let done = word.len() > 1 && "下走开到见".contains(self.text.chars[word.end - 1]);
            if done
                && inside
                    .peek()
                    .is_some_and(|next| !self.is_word(&["的"], next))
            {
                return false;
            }
        }
        match link.rfind('的') {
            Some(at) => {
                let rest = &link[at + "的".len()..];
                let pointed = longest(&[BACK, FAR, ONE].concat(), |word| rest.starts_with(word));
                modifies(&rest[pointed.map_or(0, str::len)..])
            }
            None => false,
        }
    }

    /// 前面这个人在句子里是什么身份。
    pub(super) fn mark(&self, one: &Mention) -> Mark {
        let clause = self.text.clause_range(one.range.start);
        let (start, pointer) = self.opening(one);
        let previous = self.before(&one.range).next();
        // “被自己的丈夫”“和她的孩子”：带着什么，看打头的那个人。
        if let Some(first) = previous
            && self.heads(first, one)
        {
            let theirs = first.who == Who::Same;
            return match self.mark(first) {
                Mark::Pointed | Mark::Far | Mark::Described => Mark::Plain,
                // “林晚和周砚的孩子”是一个人，“林晚和她的孩子”是两个。
                Mark::Joined if !theirs => Mark::Plain,
                mark => mark,
            };
        }
        let person = matches!(one.who, Who::Other | Who::Kin);
        if person && self.slice(one.range.clone()) != "谁" {
            // “是一名护士”“作为警察”。“是父亲杀了他”里的父亲不是在说身份。
            if let Some(word) = self.word_before(start)
                && self.is_word(AS, &word)
                // “当第三个人死去”。
                && !(word.start == clause.start && self.slice(word.clone()) == "当")
                && (previous.is_some()
                    || one.range.end == clause.end
                    || self.slice(word) != "是")
            {
                return Mark::Described;
            }
        }
        let pointed = match pointer {
            Pointer::This if person => Mark::Pointed,
            Pointer::That if person => Mark::Far,
            _ => Mark::Plain,
        };
        let from = previous.map_or(clause.start, |one| one.range.end);
        let Some(word) = self.word_before(start) else {
            return pointed;
        };
        // “和周砚”“和另外六个人”。
        let joined = (1..=JOINED_WITHIN).contains(&(start - from.min(start)))
            && self.is_word(TOGETHER, &self.words[from]);
        if self.is_word(TOGETHER, &word) || joined {
            return Mark::Joined;
        }
        // “林晚给人毒死了”。
        if self.slice(word.clone()) == "给" && self.slice(one.range.clone()) == "人" {
            return Mark::By;
        }
        for (table, mark) in [(BY, Mark::By), (LET, Mark::Let), (TO, Mark::To)] {
            if self.is_word(table, &word) {
                return mark;
            }
        }
        if self.is_word(AT, &word) && self.followed(one.range.end, PLACES).is_some() {
            return Mark::For;
        }
        if from == start && previous.is_some() && self.text.parted(start - 1, start) {
            return Mark::Joined;
        }
        // 隔着修饰的：“为了救周砚”“被村里最老实的木匠”“把那个无辜的女孩”。
        let mut at = from;
        while at < start {
            let word = self.words[at].clone();
            let rest = self.slice(word.end.min(start)..start);
            if self.is_word(&["把", "将"], &word) {
                return Mark::To;
            }
            // “被一群喝红了眼的男人打死”。
            let whom = rest.ends_with('的') || rest.chars().count() <= JOINED_WITHIN;
            if self.is_word(BY, &word) && whom {
                return Mark::By;
            }
            let long = |word: &str| word.chars().count() > 1;
            if self.is_word(FOR, &word) || self.followed(at, FOR).is_some_and(long) {
                return Mark::For;
            }
            at = word.end.max(at + 1);
        }
        pointed
    }

    /// 前面有没有“一个、三名”：头一次说到的人。
    pub(super) fn is_new(&self, one: &Mention) -> bool {
        self.opening(one).1 == Pointer::One
    }

    /// 他只在“在……里”“因为……”中间提到：“在丈夫离家的第二年病逝”“因周砚的背叛自杀”。
    pub(super) fn aside(&self, one: &Mention, end: usize) -> bool {
        let clause = self.text.clause_range(one.range.start);
        let lead = self.tokens(clause.start..one.range.start);
        let link = one.range.end..end;
        let means = lead.iter().rev().take_while(|word| {
            let inside = |other: &&Mention| {
                overlap(&other.range, word) && matches!(self.mark(other), Mark::Plain)
            };
            !self
                .within(clause.clone())
                .iter()
                .any(|other| inside(&other))
        });
        let mut means = means.filter(|word| self.is_word(MEANS, word));
        if means.next().is_some() && self.rest(link.clone()) != Rest::Nothing {
            return true;
        }
        let opener = lead.iter().rposition(|word| self.is_word(OPENERS, word));
        opener.is_some() && self.closer(link).is_some()
    }

    /// 收住前面“在……”的那个词。这一截里自己又开头的不算：“林晚在医院里”。
    fn closer(&self, range: Range<usize>) -> Option<usize> {
        let tokens = self.tokens(range);
        let mut at = 0;
        while at < tokens.len() {
            if self.is_word(OPENERS, &tokens[at]) {
                let close = (at + 1..tokens.len()).find(|&at| self.closes(&tokens[at]));
                at = close? + 1;
                continue;
            }
            if self.closes(&tokens[at]) {
                return Some(tokens[at].end);
            }
            at += 1;
        }
        None
    }

    fn closes(&self, word: &Range<usize>) -> bool {
        let text = self.slice(word.clone());
        CLOSERS.contains(&text.as_str())
            || self.is_time(word)
            || word.len() > 1 && text.ends_with(['里', '中', '上', '下', '旁', '边'])
    }

    /// 说的是前面一件事以后的事，从哪里起：“林晚生下女儿后去世了”。
    pub(super) fn afterwards(&self, range: Range<usize>) -> Option<usize> {
        let tokens = self.tokens(range);
        let mut found = None;
        let mut at = 0;
        while at < tokens.len() {
            let word = self.slice(tokens[at].clone());
            if OPENERS.contains(&word.as_str()) {
                let close = (at + 1..tokens.len()).find(|&at| self.closes(&tokens[at]));
                at = close.unwrap_or(tokens.len()) + 1;
                continue;
            }
            let dated =
                at > 0 && self.slice(tokens[at - 1].clone()) == "的" && self.is_time(&tokens[at]);
            // “再来时”“归来后”。
            let when = tokens[at].len() > 1
                && word.ends_with(['时', '后'])
                && !self.is_padding(&tokens[at]);
            if AFTERWARDS.contains(&word.as_str()) || dated || when {
                found = Some(tokens[at].end);
            }
            at += 1;
        }
        found
    }

    fn is_time(&self, range: &Range<usize>) -> bool {
        let word = self.slice(range.clone());
        let part = |c: char| NUMERALS.contains(c) || TIME_UNITS.contains(c);
        // “三/年”切开了也是时间；“赵/天成”的“天”、“两个”的“个”不是。
        let next = self.text.chars.get(range.end);
        let previous = range.start.checked_sub(1).map(|at| self.text.chars[at]);
        let counted = match word.ends_with('个') {
            true => next.is_some_and(|c| "月小星礼世".contains(*c)),
            false => {
                range.len() > 1
                    || previous.is_some_and(|c| part(c) || "上下本当".contains(c))
                    || word.chars().all(|c| NUMERALS.contains(c))
            }
        };
        TIMES.contains(&word.as_str())
            || counted && word.chars().all(part)
            || word.starts_with(['那', '这', '当', '同', '某', '每'])
                && word.ends_with(['年', '月', '日', '天', '夜', '晚', '刻', '时'])
    }

    /// 说的是时间、地点、样子、原因，不是谁。
    fn is_padding(&self, word: &Range<usize>) -> bool {
        let text = self.slice(word.clone());
        let text = text.as_str();
        let tables = [CLOSERS, MANNERS, CAUSES, GLUE, REALLY];
        self.is_time(word)
            || tables.iter().any(|table| table.contains(&text))
                && text != "的"
                && !THIS.contains(&text)
            || word.len() > 1 && text.ends_with(ILLNESSES)
    }

    /// 这个词是不是在叫一个人。
    fn is_person(&self, word: &Range<usize>) -> bool {
        let last = self.text.chars[word.end - 1];
        let ends = word.len() > 1 && PERSON_ENDS.contains(last)
            || PERSON_WORD.contains(&word.len()) && "人者".contains(last)
            || word.len() == 3 && LONG_PERSON_ENDS.contains(last);
        ends && ![NOT_SOMEONE, NOT_PEOPLE]
            .iter()
            .any(|table| self.is_word(table, word))
            && !self.slice(word.clone()).contains(['了', '过'])
            && !self.is_padding(word)
    }

    /// 说的是做了什么。
    fn is_doing(&self, word: &Range<usize>) -> bool {
        let done = word.len() > 1 && "了着过完".contains(self.text.chars[word.end - 1]);
        done || [DOING, REPORTS]
            .iter()
            .any(|table| self.is_word(table, word))
    }

    /// 去掉时间、地点、样子、原因以后剩下的词。
    pub(super) fn left(&self, range: Range<usize>) -> Vec<Range<usize>> {
        let tokens = self.tokens(range);
        let mut left = Vec::new();
        let mut at = 0;
        while at < tokens.len() {
            let word = self.slice(tokens[at].clone());
            if PREPOSITIONS.contains(&word.as_str()) {
                // 到最后一个“里、中、后”为止。没有的，还有“被、把”，一直管到动词。
                let whole = [BY, LET, TO]
                    .iter()
                    .any(|table| table.contains(&word.as_str()));
                let close = (at + 1..tokens.len()).rfind(|&at| !whole && self.closes(&tokens[at]));
                at = close.unwrap_or(tokens.len()) + 1;
                continue;
            }
            // “毒/发”“中/枪”这样切开的。
            let phrase = self.slice(tokens[at].start..tokens[tokens.len() - 1].end);
            let phrase = longest(&[TIMES, MANNERS, CAUSES].concat(), |word| {
                phrase.starts_with(word)
            });
            let end = phrase.map_or(0, |word| tokens[at].start + word.chars().count());
            if let Some(size) = tokens[at..].iter().position(|word| word.end == end) {
                at += size + 1;
                continue;
            }
            // “那个夜晚”。
            let when = THIS.contains(&word.as_str())
                && tokens.get(at + 1).is_some_and(|next| self.is_time(next));
            // “回来的路上”。
            let place = tokens[at].len() > 1 && self.closes(&tokens[at]);
            if place && left.last().is_some_and(|word| self.is_word(&["的"], word)) {
                left.clear();
            }
            if !when && !place && !self.is_padding(&tokens[at]) {
                left.push(tokens[at].clone());
            }
            at += 1;
        }
        let particle = |word: &Range<usize>| self.is_word(&["的", "地", "得"], word);
        while left.last().is_some_and(particle) {
            left.pop();
        }
        while left.first().is_some_and(particle) {
            left.remove(0);
        }
        left
    }

    pub(super) fn rest(&self, range: Range<usize>) -> Rest {
        let left = self.left(range);
        if self.is_someone(&left) {
            return Rest::Someone;
        }
        // 动词前面的才是主语：“赵天成承认自己就是凶手”。
        let verb = left.iter().position(|word| self.is_doing(word));
        let left = &left[..verb.unwrap_or(left.len())];
        let Some(last) = left.last() else {
            return Rest::Nothing;
        };
        if verb.is_some() && self.is_someone(left) {
            return Rest::Someone;
        }
        // “那趟列车”“一封密信”“隔壁的王婶”。
        let first: Vec<char> = self.text.chars[left[0].start..last.end].to_vec();
        let number = first.iter().take_while(|c| NUMERALS.contains(**c)).count();
        let pointed = usize::from(matches!(first[0], '这' | '那' | '某' | '每'));
        let counted = first.get(number.max(pointed)).copied();
        let counted = number + pointed > 0 && counted.is_some_and(|c| MEASURES.contains(c));
        let short = last.end - left[0].start <= NOUN_PHRASE / 2;
        if counted || short && left.iter().any(|word| self.is_word(&["的"], word)) {
            return Rest::Someone;
        }
        Rest::Unknown
    }

    /// 这一截的最后是不是一个人：“为赵天成之死自责”。
    pub(super) fn ends_with_someone(&self, range: Range<usize>) -> bool {
        self.is_someone(&self.tokens(range))
    }

    /// 最后剩下的是不是一个人、一样活物。
    fn is_someone(&self, left: &[Range<usize>]) -> bool {
        let Some(last) = left.last() else {
            return false;
        };
        let previous = left.len().checked_sub(2).map(|at| &left[at]);
        let previous = previous.filter(|one| one.end == last.start);
        let end = self.text.chars[last.end - 1];
        if self.is_person(last)
            || LIVING_ENDS.contains(end)
            || last.len() == 1 && SPLIT_PERSON_ENDS.contains(end) && previous.is_some()
        {
            return true;
        }
        // “老陈”“阿炳”：一个词，或者拆成两个词。
        let from = left.iter().rposition(|word| {
            let next = left.iter().find(|other| other.start == word.end);
            word.end != last.end && next.is_none()
        });
        let run = &left[from.map_or(0, |at| at + 1)..];
        let name: Vec<char> = self.text.chars[run[0].start..last.end].to_vec();
        // “赵天成就死了”：“就”会和名字连成一个词。
        let glued = name.len() > 2 && last.len() > 1 && "就也却都竟才便又已".contains(end);
        let name = &name[..name.len() - usize::from(glued)];
        let single = |at: usize| {
            run.iter()
                .any(|word| word.len() == 1 && word.start == run[0].start + at)
        };
        for size in 2..=3.min(name.len()) {
            let at = name.len() - size;
            let called = &name[at..];
            let familiar = size == 2 && "老小阿".contains(called[0]);
            if familiar && (called[0] == '阿' || SURNAMES.contains(called[1])) {
                return true;
            }
            let plain = called[1..]
                .iter()
                .all(|c| !"了着过的地得是不没在有到来去上下".contains(*c));
            let split = SURNAMES.contains(called[0]) && single(at) && plain;
            let whole = run.len() == 1 && at == 0 && SURE_SURNAMES.contains(called[0]);
            if split || whole {
                return true;
            }
        }
        // “万玛才旦”：三个以上单个的字连着，多半是外文名。
        let singles = run.iter().rev().take_while(|word| word.len() == 1).count();
        let spoken = |word| self.is_doing(word) || self.is_word(THIS, word);
        singles >= 3 && !run.iter().any(spoken)
    }
}

/// 名字和身份中间的这几个字，是不是在说这个身份：“善良的”“老”“年轻”。
pub(super) fn modifies(text: &str) -> bool {
    let size = text.chars().count();
    text.is_empty()
        || text.ends_with('的') && size <= NOUN_PHRASE && !text.contains(['了', '着'])
        || size <= ADJECTIVE_CHARS
            && !text.contains(['了', '着', '是', '在', '后', '时', '前', '的'])
}

/// 叠在一起的，只留排在前面的。`size` 是全篇的字数。
pub(super) fn apart<T>(found: Vec<T>, size: usize, range: fn(&T) -> &Range<usize>) -> Vec<T> {
    let mut taken = vec![false; size];
    let free = |one: &T| {
        let place = &mut taken[range(one).clone()];
        let free = !place.contains(&true);
        if free {
            place.fill(true);
        }
        free
    };
    let mut found = found;
    found.retain(free);
    found
}

pub(super) fn overlap(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.start < b.end && b.start < a.end
}

pub(super) fn longest(table: &[&'static str], fits: impl Fn(&str) -> bool) -> Option<&'static str> {
    let fits = table.iter().copied().filter(|word| fits(word));
    fits.max_by_key(|word| word.len())
}

/// 开头连着几个表里的词，一共多少字节。
pub(super) fn leading(table: &[&'static str], text: &str) -> usize {
    let mut size = 0;
    while let Some(word) = longest(table, |word| text[size..].starts_with(word)) {
        size += word.len();
    }
    size
}
