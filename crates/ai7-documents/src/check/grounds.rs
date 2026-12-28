//! 逐句对依据：依据号存不存在，句子里的人名、数字和日期在所引的依据里有没有，再并上模型的回答。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::work::terms::Tag;
use ai7_text::{Lexicon, TextRange, sentences};

use super::{
    Basis, Hint, HintWhy, ItemKind, Passage, PassageKind, Person, SentenceAt, Sources, Spot,
    figures::{Figure, figures},
    fold::{count, letters, same_length},
};

/// 一篇里要对依据的句子，和它的位置。交给模型对照时照这个编号发，答案照这个编号收。
///
/// 标题和引文块不在里面：标题不讲事实，引文块由引文核对管。没有字的不算句子。
pub fn factual_sentences(passages: &[Passage]) -> Vec<(SentenceAt, TextRange)> {
    let mut found = Vec::new();
    for (passage, one) in passages.iter().enumerate() {
        if one.kind != PassageKind::Text {
            continue;
        }
        for (sentence, range) in sentences(one.text).into_iter().enumerate() {
            if count(range.slice(one.text).unwrap_or_default()) > 0 {
                found.push((SentenceAt { passage, sentence }, range));
            }
        }
    }
    found
}

/// 查了多少句，结果怎样。
#[derive(Default)]
pub(super) struct Found {
    pub(super) checked: usize,
    /// 没有依据：没写依据号、号对不上、人名数字对不上，或者模型说不支持。
    pub(super) without: usize,
    /// 只有一部分依据。
    pub(super) partly: usize,
    /// 写明是评价的，没有要依据。
    pub(super) opinions: usize,
    /// 模型没有答，或者答的认不出。
    pub(super) unanswered: usize,
    pub(super) hints: Vec<Hint>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Verdict {
    Supported,
    Partly,
    Unsupported,
}

/// 只认这三种写法。“基本支持”“支持（见第三段）”这些都当没答。
fn verdict(said: &str) -> Option<Verdict> {
    match said.trim() {
        "支持" => Some(Verdict::Supported),
        "部分" => Some(Verdict::Partly),
        "不支持" => Some(Verdict::Unsupported),
        _ => None,
    }
}

pub(super) fn check(all: &[Passage], people: &[Person], sources: &Sources) -> Found {
    let mut names: BTreeMap<String, BTreeSet<usize>> = BTreeMap::new();
    for (at, person) in people.iter().enumerate() {
        for name in person.names.iter().filter(|name| count(name) > 1) {
            names.entry(letters(name)).or_default().insert(at);
        }
    }
    let written = people.iter().flat_map(|one| one.names);
    let written = written.map(|name| same_length(name));
    let lexicon = Lexicon::new(written.filter(|name| count(name) > 1));
    let known = Known { lexicon, names };

    let mut claims: BTreeMap<SentenceAt, Vec<&Basis>> = BTreeMap::new();
    for claim in sources.claims {
        claims.entry(claim.at).or_default().push(&claim.basis);
    }
    let mut answers: BTreeMap<SentenceAt, Vec<Option<Verdict>>> = BTreeMap::new();
    for answer in sources.answers.unwrap_or_default() {
        let said = verdict(answer.said);
        answers.entry(answer.at).or_default().push(said);
    }

    let mut found = Found::default();
    for (at, range) in factual_sentences(all) {
        let bases = claims.remove(&at).unwrap_or_default();
        let ids: BTreeSet<&str> = bases
            .iter()
            .flat_map(|basis| match basis {
                Basis::Grounds(ids) => *ids,
                Basis::Opinion => &[],
            })
            .copied()
            .collect();
        if ids.is_empty() && bases.iter().any(|basis| matches!(basis, Basis::Opinion)) {
            found.opinions += 1;
            continue;
        }
        found.checked += 1;
        let spot = Spot::new(all, at.passage, range);
        let mut hint = |why, says: String| {
            found.hints.push(Hint {
                why,
                at: vec![spot.clone()],
                old: None,
                says,
            });
        };
        if ids.is_empty() {
            found.without += 1;
            hint(HintWhy::NoGround, "这一句没有写明依据。".to_owned());
            continue;
        }
        let cited: Vec<_> = sources
            .grounds
            .iter()
            .filter(|ground| ids.contains(ground.id))
            .collect();
        let gone = ids.iter().any(|id| cited.iter().all(|one| one.id != *id));
        if gone {
            let says = "这一句写的依据找不到，可能是编出来的。";
            hint(HintWhy::UnknownGround, says.to_owned());
        }
        let texts: Vec<&str> = cited.iter().map(|ground| ground.text).collect();
        let missing = known.missing(&spot.words, &texts);
        for (kind, words) in &missing {
            let says = format!("所引的依据里没有{}“{words}”。", kind.name());
            hint(HintWhy::NotInGround, says);
        }
        // 程序查出来不对的，不听模型的。
        let mut failed = gone || !missing.is_empty();
        let derived = cited
            .iter()
            .all(|ground| ground.tags.has(Tag::DerivedSummary));
        let mut partly = !failed && derived;
        if partly {
            let says = "这一句只依据整理过的材料，没有回到原文，算只有一部分依据。";
            hint(HintWhy::OnlyDerived, says.to_owned());
        }
        if sources.answers.is_some() {
            // 同一句答了几次又不一样，也当没答。
            let said = answers.get(&at).map(Vec::as_slice).unwrap_or_default();
            let same = said.windows(2).all(|two| two[0] == two[1]);
            match said.first().copied().flatten().filter(|_| same) {
                Some(Verdict::Supported) => {}
                Some(Verdict::Partly) => {
                    partly = !failed;
                    hint(
                        HintWhy::PartlySupported,
                        "对照下来，依据只撑得住这一句的一部分。".to_owned(),
                    );
                }
                Some(Verdict::Unsupported) => {
                    failed = true;
                    hint(
                        HintWhy::NotSupported,
                        "对照下来，依据撑不住这一句。".to_owned(),
                    );
                }
                None => {
                    found.unanswered += 1;
                    let says = "这一句的意思和依据对不对得上，没有得到回答，等于没有查。";
                    hint(HintWhy::NotAnswered, says.to_owned());
                }
            }
        }
        found.without += usize::from(failed);
        found.partly += usize::from(partly && !failed);
    }
    found
}

/// 人物表里的名称。
struct Known {
    lexicon: Lexicon,
    /// 一个称呼可能是几个人的。
    names: BTreeMap<String, BTreeSet<usize>>,
}

impl Known {
    /// 句子里有、所引的依据里没有的人名、数字和日期。换了别名、换了数字的写法都算有。
    fn missing(&self, sentence: &str, grounds: &[&str]) -> Vec<(ItemKind, String)> {
        let folded = same_length(sentence);
        let grounds: Vec<String> = grounds.iter().map(|text| same_length(text)).collect();
        let there: BTreeSet<usize> = grounds
            .iter()
            .flat_map(|text| self.people(text))
            .flat_map(|(_, who)| who)
            .collect();
        let written = |range: TextRange| range.slice(sentence).unwrap_or_default().to_owned();
        let mut found = Vec::new();
        for (range, who) in self.people(&folded) {
            if who.is_disjoint(&there) {
                found.push((ItemKind::Person, written(range)));
            }
        }
        let there: Vec<Figure> = grounds
            .iter()
            .flat_map(|text| figures(&self.lexicon, text))
            .collect();
        for figure in figures(&self.lexicon, &folded) {
            if !figure.is_plain_one() && !there.iter().any(|one| figure.is_in(one)) {
                found.push((figure.kind(), written(figure.range)));
            }
        }
        found.sort();
        found.dedup();
        found
    }

    /// 文字里提到的人。叠在一起的称呼取长的。
    fn people(&self, text: &str) -> Vec<(TextRange, BTreeSet<usize>)> {
        let mut hits = self.lexicon.names(text);
        hits.sort_by_key(|hit| (hit.start as i64 - hit.end as i64, hit.start));
        let mut kept: Vec<TextRange> = Vec::new();
        for hit in hits {
            if !kept
                .iter()
                .any(|one| one.start < hit.end && hit.start < one.end)
            {
                kept.push(hit);
            }
        }
        kept.sort();
        let who = |range: &TextRange| {
            let name = letters(range.slice(text).unwrap_or_default());
            self.names.get(&name).cloned().unwrap_or_default()
        };
        kept.iter().map(|range| (*range, who(range))).collect()
    }
}
