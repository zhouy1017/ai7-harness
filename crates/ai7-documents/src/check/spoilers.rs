//! 对外稿只按同句共现拦交。相邻句和委婉说法只提示，不推断指代或语法关系。

use ai7_text::Lexicon;
use std::{collections::BTreeMap, ops::Range};

use super::{
    Block, BlockWhy, Hint, HintWhy, Outcome, Passage, Person, Secret, Secrets,
    fold::{Letters, letters},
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
    let titles = titled(all, text, titles);
    // 书名中包含的词不算，和人物重名的书只有加书名号时才排除整个名字。
    let visible = |hit: &Range<usize>| {
        !titles.iter().any(|(title, bracketed)| {
            title.start <= hit.start && hit.end <= title.end && (*bracketed || title != hit)
        })
    };
    let everyone = secrets.list.iter().flat_map(|one| one.who).chain(people);
    let all_names: Vec<_> = everyone.flat_map(|one| normalized(one.names)).collect();
    let names = Lexicon::new(&all_names);
    let single = std::cell::LazyCell::new(|| {
        text.single_words(&Lexicon::new(
            all_names.iter().filter(|name| name.chars().count() > 1),
        ))
    });
    let mut mentions = BTreeMap::new();
    for hit in text.find(&names).into_iter().filter(visible) {
        if hit.len() == 1 && !single[hit.start] {
            continue;
        }
        mentions
            .entry(text.sentence(hit.start))
            .or_insert_with(Vec::new)
            .push((text.slice(hit.clone()), hit));
    }
    for (number, secret) in secrets.list.iter().enumerate() {
        let who: Vec<_> = secret
            .who
            .iter()
            .map(|person| normalized(person.names))
            .collect();
        let mut words = normalized(secret.words);
        if who.is_empty() || who.iter().any(Vec::is_empty) || words.is_empty() {
            found.unchecked.push(number + 1);
            continue;
        }
        if told_before(secret, secrets) {
            found.told += 1;
            continue;
        }
        let hints = expand(secret.outcome, &mut words);
        let lexicon = Lexicon::new(
            words
                .iter()
                .map(String::as_str)
                .chain(hints.iter().copied()),
        );
        for hit in text.find(&lexicon).into_iter().filter(visible) {
            let here = text.sentence(hit.start);
            // 先找同句。两句的窗口只向一边扩，不能拼成三句。
            let together = |from, to| -> Option<Vec<Range<usize>>> {
                who.iter()
                    .map(|aliases| {
                        mentions
                            .range(from..=to)
                            .flat_map(|(_, names)| names)
                            .filter(|(name, pos)| {
                                aliases.contains(name)
                                    && (pos.end <= hit.start || pos.start >= hit.end)
                            })
                            .max_by_key(|(_, pos)| pos.len())
                            .map(|(_, pos)| pos.clone())
                    })
                    .collect()
            };
            let Some(mut at) = together(here, here)
                .or_else(|| together(here - 1, here))
                .or_else(|| together(here, here + 1))
            else {
                continue;
            };
            let word = text.slice(hit.clone());
            let certain = words.contains(&word)
                && (hit.len() > 1 || single[hit.start])
                && at
                    .iter()
                    .all(|pos| pos.len() > 1 && text.sentence(pos.start) == here);
            at.push(hit);
            at.sort_by_key(|range| range.start);
            let at = at
                .into_iter()
                .flat_map(|range| text.spots(all, range))
                .collect();
            if certain {
                found.blocks.push(Block {
                    why: BlockWhy::Spoiler { secret: number },
                    at,
                    says: format!(
                        "人物和“{word}”出现在同一句，可能说破后面的情节。请改写后再交稿。"
                    ),
                });
            } else {
                found.hints.push(Hint {
                    why: HintWhy::MaybeSpoiler { secret: number },
                    at,
                    old: None,
                    says: format!("这里提到人物，又写了“{word}”。请看看会不会让人猜到后面的情节。"),
                });
            }
        }
    }
    found
}

fn normalized(values: &[&str]) -> Vec<String> {
    values
        .iter()
        .map(|value| letters(value))
        .filter(|word| !word.is_empty())
        .collect()
}

// 仅当底账明写同类结果时才扩展。底账直接给出的词始终优先。
fn expand(outcome: Outcome, words: &mut Vec<String>) -> &'static [&'static str] {
    const DEATH: &[&str] = &[
        "死", "死了", "死去", "死亡", "去世", "逝世", "身亡", "丧生", "遇害", "遇难", "被杀",
        "病逝", "牺牲", "毙命",
    ];
    const KILLER: &[&str] = &["凶手", "真凶", "元凶", "杀人犯", "行凶者"];
    let (same, possible): (&[&str], &[&str]) = match outcome {
        Outcome::Happens => (DEATH, &["永远离开", "再也没有醒来", "咽下了最后一口气"]),
        Outcome::Is => (KILLER, &["幕后黑手", "下的毒"]),
    };
    if words.iter().any(|word| same.contains(&word.as_str())) {
        words.extend(same.iter().map(|word| word.to_string()));
        possible
    } else {
        &[]
    }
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
