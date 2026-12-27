//! 泄底：同一句或者相邻两句里，既有这个人，又有这个结果。
//!
//! 先找结果词，再看这件事是谁的。句子里看得出说的是另一个人（“林晚的父亲去世后”）、没有真的发生
//! （“差点死去”）、只是在找在查（“周砚追查真凶”）的，降成提示；看不出的一律按这个人算。

use std::{collections::HashMap, ops::Range, sync::LazyLock};

use ai7_text::Lexicon;

use super::{
    Block, BlockWhy, Hint, HintWhy, Outcome, Passage, Person, Secret, Secrets,
    fold::{Letters, letters},
    limits::SPLIT_WORD_GAP,
    whose::{Mention, Owner, Scene, Who, overlap},
    words::*,
};

/// 查了什么，和查出来的。
#[derive(Default)]
pub(super) struct Found {
    pub(super) blocks: Vec<Block>,
    pub(super) hints: Vec<Hint>,
    /// 揭底以前稿件里就写明了，不算泄底的有几条。
    pub(super) told: usize,
    /// 没有给全人物和结果词，查不了的，第几条（从 1 数）。
    pub(super) unchecked: Vec<usize>,
}

pub(super) fn check(
    all: &[Passage],
    text: &Letters,
    people: &[Person],
    titles: &[&str],
    secrets: &Secrets,
) -> Found {
    let mut found = Found::default();
    // 书里所有的名称，分词时不切开。
    let everyone = secrets.list.iter().flat_map(|one| one.who).chain(people);
    let everyone: Vec<String> = everyone
        .flat_map(|one| one.names)
        .map(|name| letters(name))
        .collect();
    let words = text.words(&Lexicon::new(
        everyone.iter().filter(|name| name.chars().count() > 1),
    ));
    let titles = titled(all, text, titles);
    for (number, secret) in secrets.list.iter().enumerate() {
        let who: Vec<Vec<String>> = secret.who.iter().map(names).collect();
        let outcomes: Vec<String> = secret.words.iter().map(|word| letters(word)).collect();
        let outcomes: Vec<String> = outcomes
            .into_iter()
            .filter(|word| !word.is_empty())
            .collect();
        if who.is_empty() || who.iter().any(Vec::is_empty) || outcomes.is_empty() {
            found.unchecked.push(number + 1);
            continue;
        }
        if told_before(secret, secrets) {
            found.told += 1;
            continue;
        }
        let scene = Scene::new(all, text, &words, &titles, &who, &everyone);
        for hit in scene.outcomes(secret.outcome, &outcomes) {
            scene.judge(number, secret, secrets, &hit, &mut found);
        }
    }
    found
}

fn names(person: &Person) -> Vec<String> {
    let names = person.names.iter().map(|name| letters(name));
    names.filter(|name| !name.is_empty()).collect()
}

/// 揭底的那一章以前，稿件已经写明了同一件事。次序对不上的不算写明。
fn told_before(secret: &Secret, secrets: &Secrets) -> bool {
    let place = |chapter| secrets.chapters.iter().position(|one| *one == chapter);
    let Some(reveal) = place(secret.reveal.chapter) else {
        return false;
    };
    let mut told = secret.told_in.iter().filter_map(|&chapter| place(chapter));
    told.any(|told| told < reveal)
}

/// 书名出现的地方，和有没有书名号括着。
fn titled(all: &[Passage], text: &Letters, titles: &[&str]) -> Vec<(Range<usize>, bool)> {
    let titles = Lexicon::new(titles.iter().map(|title| letters(title)));
    let hits = text.find_across(&titles).into_iter();
    hits.map(|hit| {
        let around = text.around(all, &hit);
        let bracketed = matches!(around, (Some('《' | '〈'), Some('》' | '〉')));
        (hit, bracketed)
    })
    .collect()
}

/// 结果词的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Sort {
    /// 说了这件事。主语就是他。
    Happened,
    /// 被别人弄死，死的是宾语。
    Killed,
    /// 紧跟着这个人才算。
    Attached,
    /// 换了说法，拿不准。
    Maybe,
    /// 他是谁。
    Role,
    /// 同上，说的是死了的、失踪了的那个人。对不上的不提示：悬疑书里到处是“死者”。
    Victim,
    /// 他动的手。不带宾语也算的，和要说清是谁弄死谁的。
    Attacked,
    Slew,
    /// 说的不是这件事。
    Not,
}

pub(super) struct Hit {
    pub(super) range: Range<usize>,
    pub(super) sort: Sort,
}

static DEATH: LazyLock<Table> = LazyLock::new(|| {
    Table::new(&[
        (NOT_DIED, Sort::Not),
        (DIED, Sort::Happened),
        (KILLED, Sort::Killed),
        (THE_DEAD, Sort::Victim),
        (REMAINS, Sort::Attached),
        (MAYBE_DIED, Sort::Maybe),
    ])
});
static GUILT: LazyLock<Table> = LazyLock::new(|| {
    Table::new(&[
        (NOT_DIED, Sort::Not),
        (CULPRIT, Sort::Role),
        (KILLED, Sort::Slew),
        (ATTACKED, Sort::Attacked),
    ])
});

struct Table {
    words: Lexicon,
    sorts: HashMap<&'static str, Sort>,
}

impl Table {
    fn new(tables: &[(&[&'static str], Sort)]) -> Self {
        let mut sorts = HashMap::new();
        for (words, sort) in tables {
            for word in *words {
                sorts.entry(*word).or_insert(*sort);
            }
        }
        Self {
            words: Lexicon::new(sorts.keys()),
            sorts,
        }
    }
}

impl Scene<'_> {
    /// 结果词出现的地方。叠在一起的取长的。
    fn outcomes(&self, outcome: Outcome, words: &[String]) -> Vec<Hit> {
        let table = match outcome {
            Outcome::Happens => &*DEATH,
            Outcome::Is => &*GUILT,
        };
        let known = |word: &String| {
            let sort = table.sorts.get(word.as_str());
            sort.is_some_and(|sort| !matches!(sort, Sort::Not | Sort::Maybe))
        };
        let mut found: Vec<Hit> = Vec::new();
        // 给的是常见的结果，它的各种说法都认；给的是别的，只认给的那几个。
        if words.iter().any(known) {
            for range in self.text.find(&table.words) {
                let word = self.text.slice(range.clone());
                let sort = table.sorts[word.as_str()];
                // “失踪案”“遇害事件”。
                let sort = match sort {
                    Sort::Happened if self.followed(range.end, A_KIND).is_some() => Sort::Attached,
                    Sort::Happened if self.text.chars.get(range.end) == Some(&'者') => {
                        Sort::Victim
                    }
                    Sort::Killed | Sort::Slew | Sort::Attacked
                        if self.followed(range.end, A_KIND).is_some() =>
                    {
                        Sort::Not
                    }
                    _ => sort,
                };
                if sort != Sort::Not || self.aligned(&range) {
                    found.push(Hit { range, sort });
                }
            }
            if outcome == Outcome::Happens {
                found.extend(self.split_words());
            }
        }
        for mut range in self.text.find(&Lexicon::new(words)) {
            let word = self.text.slice(range.clone());
            if table.sorts.contains_key(word.as_str()) {
                continue;
            }
            // 一个字的结果词落在更长的词里，多半是别的意思：“疯”和“疯长”。
            let inside = range.len() == 1 && self.words[range.start].len() > 1;
            let sort = match outcome {
                _ if inside => Sort::Maybe,
                Outcome::Happens if self.followed(range.end, A_KIND).is_some() => Sort::Attached,
                Outcome::Happens if let Some(person) = self.followed(range.end, A_PERSON) => {
                    range.end += person.chars().count();
                    Sort::Victim
                }
                Outcome::Happens => Sort::Happened,
                Outcome::Is => Sort::Role,
            };
            found.push(Hit { range, sort });
        }
        found.sort_by_key(|hit| {
            // “合谋杀害”是“杀害”，不是“谋杀”。
            let bitten = !self.aligned(&hit.range);
            let not = hit.sort != Sort::Not;
            (usize::MAX - hit.range.len(), bitten, not, hit.range.start)
        });
        let mut kept: Vec<Hit> = Vec::new();
        for hit in found {
            if !kept.iter().any(|other| overlap(&other.range, &hit.range)) {
                kept.push(hit);
            }
        }
        kept.retain(|hit| hit.sort != Sort::Not && !self.in_title(&hit.range));
        kept.sort_by_key(|hit| hit.range.start);
        kept
    }

    /// “咽下了最后一口气”“停止了呼吸”。
    fn split_words(&self) -> Vec<Hit> {
        let chars = &self.text.chars;
        let mut found = Vec::new();
        for (head, tail) in SPLIT {
            let (head, tail): (Vec<char>, Vec<char>) =
                (head.chars().collect(), tail.chars().collect());
            for start in 0..chars.len() {
                if !chars[start..].starts_with(&head) {
                    continue;
                }
                let from = start + head.len();
                let ends = (from..chars.len()).take(SPLIT_WORD_GAP + 1);
                let mut ends = ends.take_while(|&at| at == from || FILLERS.contains(chars[at - 1]));
                let Some(at) = ends.find(|&at| at > from && chars[at..].starts_with(&tail)) else {
                    continue;
                };
                let range = start..at + tail.len();
                let whole = self.words[range.start].start == range.start
                    && self.words[range.end - 1].end == range.end;
                if whole && !self.text.parted(range.start, range.end - 1) {
                    found.push(Hit {
                        range,
                        sort: Sort::Happened,
                    });
                }
            }
        }
        found
    }

    fn judge(
        &self,
        number: usize,
        secret: &Secret,
        secrets: &Secrets,
        hit: &Hit,
        found: &mut Found,
    ) {
        let here = self.text.sentence(hit.range.start);
        // 每个人离结果词最近的那一处。先看同一句，再看相邻的一句。
        let nearest = |sentences: &[usize]| -> Option<Vec<&Mention>> {
            (0..self.people)
                .map(|person| {
                    self.mentions
                        .iter()
                        .filter(
                            |one| matches!(one.who, Who::Target { person: p, .. } if p == person),
                        )
                        .filter(|one| sentences.contains(&self.text.sentence(one.range.start)))
                        .min_by_key(|one| {
                            let gap = |a: usize, b: usize| a.saturating_sub(b);
                            gap(hit.range.start, one.range.end)
                                + gap(one.range.start, hit.range.end)
                        })
                })
                .collect()
        };
        let same = nearest(&[here]);
        let together = same.is_some();
        let near = || {
            let before = here
                .checked_sub(1)
                .and_then(|before| nearest(&[before, here]));
            before.or_else(|| nearest(&[here, here + 1]))
        };
        let Some(who) = same.or_else(near) else {
            return;
        };
        let owner = self.verdict(hit);
        if hit.sort == Sort::Victim && !matches!(owner, Some(Owner::Target | Owner::Open)) {
            return;
        }
        let single = who
            .iter()
            .any(|one| matches!(one.who, Who::Target { sure: false, .. }));
        let certain = matches!(owner, Some(Owner::Target | Owner::Open)) && !single;
        // 相邻两句里，另一句说的明摆着是别人的事，和这个人没有关系。
        if !certain && !together {
            return;
        }
        let name = self.text.slice(who[0].range.clone());
        let word = self.text.slice(hit.range.clone());
        let mut at: Vec<_> = who
            .iter()
            .map(|one| one.range.clone())
            .chain([hit.range.clone()])
            .collect();
        at.sort_by_key(|range| range.start);
        let at: Vec<_> = at
            .into_iter()
            .flat_map(|range| self.text.spots(self.passages, range))
            .collect();
        if certain {
            let chapter = secrets
                .chapters
                .iter()
                .position(|one| *one == secret.reveal.chapter);
            let when = chapter.map_or_else(
                || "书里后面才揭开的事".to_owned(),
                |at| format!("书里到第 {} 章才揭开的事", at + 1),
            );
            found.blocks.push(Block {
                why: BlockWhy::Spoiler { secret: number },
                at,
                says: format!(
                    "这里把{when}说破了：“{name}”和“{word}”连在一起。对外的文字不能写。说的要是别人，请写明是谁。"
                ),
            });
        } else {
            found.hints.push(Hint {
                why: HintWhy::MaybeSpoiler { secret: number },
                at,
                old: None,
                says: format!("“{name}”和“{word}”在同一句里，看看会不会让人猜到后面的情节。"),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use ai7_protocol::{ids::ChapterId, work::archive::Reveal};

    use super::*;

    /// 一起交进去查，中间隔着不相干的两段。回哪几句拦下了。
    fn stopped(texts: &[String], outcome: Outcome, word: &str) -> Vec<bool> {
        let chapter = ChapterId::random();
        let reveal = Reveal {
            secret: String::new(),
            chapter,
            at: None,
        };
        let secrets = Secrets {
            list: &[Secret {
                reveal: &reveal,
                who: &[Person { names: &["林晚"] }],
                outcome,
                words: &[word],
                told_in: &[],
            }],
            chapters: &[chapter],
        };
        let apart = |text| [text, "雪落了一夜。", "天亮了。"].map(Passage::text);
        let passages: Vec<Passage> = texts.iter().flat_map(|text| apart(text)).collect();
        let found = super::check(&passages, &Letters::new(&passages), &[], &[], &secrets);
        let mut stopped = vec![false; texts.len()];
        for block in found.blocks {
            stopped[block.at[0].passage / 3] = true;
        }
        stopped
    }

    /// 表里的每一个词都真的管用，没有被别的词盖住。
    #[test]
    fn every_word_in_the_tables_does_its_job() {
        let mut wrong = Vec::new();
        let mut each = |table: &[&str], outcome, right: bool, sentence: fn(&str) -> String| {
            let word = match outcome {
                Outcome::Happens => "死",
                Outcome::Is => "凶手",
            };
            let texts: Vec<String> = table.iter().map(|one| sentence(one)).collect();
            let found = stopped(&texts, outcome, word);
            let pairs = texts.into_iter().zip(found);
            wrong.extend(pairs.filter(|one| one.1 != right).map(|one| one.0));
        };
        let (dies, is) = (Outcome::Happens, Outcome::Is);
        each(DIED, dies, true, |word| format!("听说林晚{word}。"));
        each(KILLED, dies, true, |word| format!("有人{word}林晚。"));
        each(REMAINS, dies, true, |word| format!("林晚的{word}。"));
        each(THE_DEAD, dies, true, |word| format!("{word}正是林晚。"));
        each(MAYBE_DIED, dies, false, |word| format!("林晚{word}。"));
        each(NOT_DIED, dies, false, |word| format!("林晚{word}。"));
        each(KIN, dies, false, |word| format!("林晚的{word}死了。"));
        each(OTHERS, dies, false, |word| format!("林晚说，{word}死了。"));
        each(THE_DEAD, dies, false, |word| format!("林晚见到了{word}。"));
        each(CULPRIT, is, true, |word| format!("{word}就是林晚。"));
        each(ATTACKED, is, true, |word| format!("是林晚{word}。"));
        each(KILLED, is, true, |word| format!("林晚{word}她。"));
        each(SOUGHT, is, false, |word| format!("林晚是在{word}凶手。"));
        assert!(wrong.is_empty(), "{} 条不对：{wrong:?}", wrong.len());
    }
}
