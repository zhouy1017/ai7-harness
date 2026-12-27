//! 亲属辈分：同两个人的关系前后不同；几条关系连起来辈分对不上；长幼成环；同一个人有男有女。

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use ai7_protocol::work::archive::Attribute;

use super::{
    Reason, Rule, Tier,
    ledger::{Draft, Ledger},
    network::{Edge, find_loop},
    table::{Entry, Table},
    tuning::{MAX_KIN_STEPS, MAX_LOOPS},
    words::{corrects, has},
};

/// 一个亲属称呼：这个人是对方的什么人。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Term {
    /// 哪一种关系。“堂哥”和“哥哥”是一种，“叔叔”和“舅舅”不是。
    kind: &'static str,
    /// 比对方高几辈。
    up: i64,
    male: Option<bool>,
    /// 同辈里比对方大，还是小。
    elder: Option<bool>,
}

type Row = (
    &'static [&'static str],
    &'static str,
    i64,
    Option<bool>,
    Option<bool>,
);
const MALE: Option<bool> = Some(true);
const FEMALE: Option<bool> = Some(false);

/// 长的写在前面：先认“外祖父”再认“祖父”，先认“嫂”再认别的。
const TERMS: &[Row] = &[
    (&["外祖父", "外公", "姥爷"], "外祖父", 2, MALE, None),
    (&["外祖母", "外婆", "姥姥"], "外祖母", 2, FEMALE, None),
    (&["祖父", "爷爷"], "祖父", 2, MALE, None),
    (&["祖母", "奶奶"], "祖母", 2, FEMALE, None),
    (&["外孙女"], "外孙", -2, FEMALE, None),
    (&["外孙"], "外孙", -2, MALE, None),
    (&["孙女"], "孙", -2, FEMALE, None),
    (&["孙子", "孙儿"], "孙", -2, MALE, None),
    (&["岳父", "丈人"], "岳父", 1, MALE, None),
    (&["岳母", "丈母娘"], "岳母", 1, FEMALE, None),
    (&["公公"], "公公", 1, MALE, None),
    (&["婆婆"], "婆婆", 1, FEMALE, None),
    (&["姑父", "姑丈"], "姑父", 1, MALE, None),
    (&["姨父", "姨丈"], "姨父", 1, MALE, None),
    (&["伯母", "大妈"], "伯母", 1, FEMALE, None),
    (&["婶婶", "婶母", "婶子", "婶"], "婶", 1, FEMALE, None),
    (&["舅母", "舅妈"], "舅母", 1, FEMALE, None),
    (&["伯父", "伯伯", "大伯"], "伯", 1, MALE, None),
    (&["叔叔", "叔父", "小叔", "叔"], "叔", 1, MALE, None),
    (&["舅舅", "舅父", "舅"], "舅", 1, MALE, None),
    (&["姑姑", "姑母", "姑妈"], "姑", 1, FEMALE, None),
    (&["姨妈", "姨母", "阿姨", "姨"], "姨", 1, FEMALE, None),
    (&["女婿"], "女婿", -1, MALE, None),
    (&["儿媳妇", "儿媳"], "儿媳", -1, FEMALE, None),
    (&["外甥女"], "外甥", -1, FEMALE, None),
    (&["外甥"], "外甥", -1, MALE, None),
    (&["侄女"], "侄", -1, FEMALE, None),
    (&["侄子", "侄儿"], "侄", -1, MALE, None),
    (&["嫂子", "嫂嫂", "嫂"], "嫂", 0, FEMALE, None),
    (&["弟媳妇", "弟媳", "弟妹"], "弟媳", 0, FEMALE, None),
    (&["姐夫"], "姐夫", 0, MALE, None),
    (&["妹夫"], "妹夫", 0, MALE, None),
    (&["丈夫", "老公", "夫君"], "配偶", 0, MALE, None),
    (
        &["妻子", "老婆", "太太", "夫人", "妻"],
        "配偶",
        0,
        FEMALE,
        None,
    ),
    (&["爱人", "配偶"], "配偶", 0, None, None),
    (&["哥哥", "兄长", "哥", "兄"], "哥", 0, MALE, Some(true)),
    (&["姐姐", "姐"], "姐", 0, FEMALE, Some(true)),
    (&["弟弟", "弟"], "弟", 0, MALE, Some(false)),
    (&["妹妹", "妹"], "妹", 0, FEMALE, Some(false)),
    (
        &["父亲", "爸爸", "爹爹", "继父", "养父", "父", "爸", "爹"],
        "父",
        1,
        MALE,
        None,
    ),
    (
        &["母亲", "妈妈", "亲娘", "继母", "养母", "母", "妈", "娘"],
        "母",
        1,
        FEMALE,
        None,
    ),
    (
        &["儿子", "长子", "次子", "三子", "幼子", "独子", "养子"],
        "子",
        -1,
        MALE,
        None,
    ),
    (
        &[
            "女儿", "长女", "次女", "三女", "幼女", "独女", "养女", "闺女",
        ],
        "女",
        -1,
        FEMALE,
        None,
    ),
];

/// 句尾的亲属称呼。
fn ending(text: &str) -> Option<Term> {
    TERMS.iter().find_map(|&(words, kind, up, male, elder)| {
        words
            .iter()
            .any(|word| text.ends_with(word))
            .then_some(Term {
                kind,
                up,
                male,
                elder,
            })
    })
}

/// 一句亲属的话说的是谁是谁的什么人。
struct Relation {
    term: Term,
    /// “父亲是周老爷”：说的是对方是这个人的什么人。
    reversed: bool,
}

fn relation(said: &str) -> Option<Relation> {
    let trimmed = said.trim_end_matches(['之', '一']);
    if let Some(at) = trimmed.find(['是', '叫', '为', ':']) {
        // “是周敏的父亲”
        if at == 0 {
            return relation(&trimmed['是'.len_utf8()..]);
        }
        return ending(&trimmed[..at]).map(|term| Relation {
            term,
            reversed: true,
        });
    }
    ending(trimmed).map(|term| Relation {
        term,
        reversed: false,
    })
}

/// 一条已经知道两头是谁的关系：`person` 是 `other` 的 `term`。
#[derive(Clone, Copy)]
struct Tie {
    at: usize,
    person: usize,
    other: usize,
    term: Term,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut ties: Vec<Tie> = Vec::new();
    let mut told: Vec<Tie> = Vec::new();
    let mut sexes: BTreeMap<usize, Vec<(usize, bool)>> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        let person = entry.who[0];
        if fact.attribute == Attribute::Address && entry.narrated {
            if let Some(male) = called(entry) {
                sexes.entry(person).or_default().push((at, male));
            }
            continue;
        }
        if fact.attribute != Attribute::Kinship {
            continue;
        }
        let Some(Relation { term, reversed }) = relation(&entry.said) else {
            ledger.skip(Rule::Kin, Reason::Value, at);
            continue;
        };
        if let (Some(male), true, false) = (term.male, entry.narrated, reversed) {
            sexes.entry(person).or_default().push((at, male));
        }
        match entry.other {
            Some(other) if other != person => {
                let (person, other) = if reversed {
                    (other, person)
                } else {
                    (person, other)
                };
                let list = if entry.narrated { &mut ties } else { &mut told };
                list.push(Tie {
                    at,
                    person,
                    other,
                    term,
                });
            }
            _ => ledger.skip(Rule::Kin, Reason::NoOther, at),
        }
    }
    let settled = pairs(table, ledger, &ties, &told);
    let ties: Vec<Tie> = ties
        .into_iter()
        .filter(|tie| settled.contains(&tie.at))
        .collect();
    generations(table, ledger, &ties);
    seniority(table, ledger, &ties);
    for (person, facts) in &sexes {
        sex(table, ledger, *person, facts);
    }
}

/// 同两个人的关系，说法最多的那种作参照（一样多时取指纹最小的）。给出和参照合得上的那些，后面再连起来看。
fn pairs(table: &Table, ledger: &mut Ledger, ties: &[Tie], told: &[Tie]) -> BTreeSet<usize> {
    let mut groups: BTreeMap<(usize, usize), (Vec<Tie>, Vec<Tie>)> = BTreeMap::new();
    for tie in ties {
        groups
            .entry((tie.person, tie.other))
            .or_default()
            .0
            .push(*tie);
    }
    for tie in told {
        if let Some(group) = groups.get_mut(&(tie.person, tie.other)) {
            group.1.push(*tie);
        }
    }
    let mut settled = BTreeSet::new();
    for (narrated, told) in groups.values() {
        let mut kinds: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for tie in narrated {
            kinds.entry(tie.term.kind).or_default().push(tie.at);
        }
        let tag = |at: &usize| table.entries[*at].tag.as_str();
        let corrected = narrated.iter().rev().find(|tie| {
            let fact = table.entries[tie.at].fact();
            fact.is_some_and(|fact| corrects(&fact.value))
        });
        let most = kinds
            .iter()
            .max_by_key(|(_, all)| (all.len(), std::cmp::Reverse(all.iter().map(tag).min())));
        let Some((kind, agree)) = corrected
            .and_then(|tie| kinds.get_key_value(tie.term.kind))
            .or(most)
        else {
            continue;
        };
        settled.extend(agree.iter().copied());
        let side = ledger.side(agree.clone());
        for tie in narrated.iter().chain(told) {
            let superseded = corrected.is_some_and(|corrected| tie.at < corrected.at);
            if tie.term.kind == *kind || superseded {
                continue;
            }
            let note = format!(
                "同两个人的关系有两种说法：“{}”和“{}”。",
                table.entries[tie.at].name(),
                table.entries[agree[0]].name()
            );
            ledger.hang_one(Rule::Kin, tie.at, vec![agree[0]], side, note, &[]);
        }
    }
    settled
}

/// 谁比谁高几辈连起来算，后来的一条和前面连出来的对不上就出一条。
fn generations(table: &Table, ledger: &mut Ledger, ties: &[Tie]) {
    let mut near: BTreeMap<usize, Vec<(usize, usize)>> = BTreeMap::new();
    let mut roots: HashMap<usize, (usize, i64)> = HashMap::new();
    let mut extra: Vec<Tie> = Vec::new();
    for tie in ties {
        let (one, up) = root(&mut roots, tie.person);
        let (other, down) = root(&mut roots, tie.other);
        if one == other {
            // 等全部连好了，再看是和哪几条对不上。
            if up - down != tie.term.up {
                extra.push(*tie);
            }
            continue;
        }
        roots.insert(one, (other, tie.term.up + down - up));
        near.entry(tie.person)
            .or_default()
            .push((tie.other, tie.at));
        near.entry(tie.other)
            .or_default()
            .push((tie.person, tie.at));
    }
    let forest = Forest::new(&near);
    for tie in extra {
        let Some(path) = forest.path(tie.person, tie.other) else {
            ledger.skip(Rule::Kin, Reason::TooFar, tie.at);
            continue;
        };
        let names: Vec<String> = path
            .iter()
            .map(|&at| format!("“{}”", table.entries[at].name()))
            .collect();
        let note = format!(
            "“{}”和这几条连起来辈分对不上：{}。",
            table.entries[tie.at].name(),
            names.join("、")
        );
        ledger.hang_one(Rule::Kin, tie.at, path, None, note, &[]);
    }
}

/// 这个人归在谁名下，比他高几辈。
fn root(roots: &mut HashMap<usize, (usize, i64)>, person: usize) -> (usize, i64) {
    let mut steps = Vec::new();
    let (mut at, mut up) = (person, 0);
    while let Some(&(next, more)) = roots.get(&at) {
        steps.push((at, up));
        at = next;
        up += more;
    }
    // 走过的都直接归到最上面，下次一步就到。
    for (step, before) in steps {
        roots.insert(step, (at, up - before));
    }
    (at, up)
}

/// 连成的几棵树：每个人往上是谁、靠哪一条、在第几层。
struct Forest(HashMap<usize, (usize, usize, usize)>);

impl Forest {
    fn new(near: &BTreeMap<usize, Vec<(usize, usize)>>) -> Self {
        let mut above = HashMap::new();
        for &start in near.keys() {
            if above.contains_key(&start) {
                continue;
            }
            above.insert(start, (start, usize::MAX, 0));
            let mut waiting = VecDeque::from([(start, 0)]);
            while let Some((person, level)) = waiting.pop_front() {
                for &(next, tie) in &near[&person] {
                    above.entry(next).or_insert_with(|| {
                        waiting.push_back((next, level + 1));
                        (person, tie, level + 1)
                    });
                }
            }
        }
        Self(above)
    }

    /// 从一个人连到另一个人要经过哪几条关系。太远的不找了。
    fn path(&self, one: usize, other: usize) -> Option<Vec<usize>> {
        let (mut one, mut other) = (one, other);
        let mut found = Vec::new();
        while one != other {
            if found.len() == MAX_KIN_STEPS {
                return None;
            }
            // 哪个在下面就从哪个往上走一步。
            if self.0.get(&one)?.2 < self.0.get(&other)?.2 {
                (one, other) = (other, one);
            }
            let (next, tie, _) = self.0[&one];
            found.push(tie);
            one = next;
        }
        Some(found)
    }
}

/// 甲是乙的哥哥、乙是丙的哥哥、丙又是甲的哥哥。
fn seniority(table: &Table, ledger: &mut Ledger, ties: &[Tie]) {
    let mut near: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let ordered: Vec<(usize, usize, usize)> = ties
        .iter()
        .filter(|tie| !ledger.is_hung(Rule::Kin, tie.at))
        .filter_map(|tie| match tie.term.elder? {
            true => Some((tie.person, tie.other, tie.at)),
            false => Some((tie.other, tie.person, tie.at)),
        })
        .collect();
    for (nth, &(elder, younger, _)) in ordered.iter().enumerate() {
        near.entry(elder).or_default().push(nth);
        near.entry(younger).or_default().push(nth);
    }
    let mut seen: HashMap<usize, usize> = HashMap::new();
    for &start in near.keys() {
        if seen.contains_key(&start) {
            continue;
        }
        seen.insert(start, 0);
        let mut waiting = VecDeque::from([start]);
        let mut used = BTreeSet::new();
        let mut count = 1;
        while let Some(person) = waiting.pop_front() {
            for &nth in &near[&person] {
                used.insert(nth);
                let (elder, younger, _) = ordered[nth];
                for next in [elder, younger] {
                    seen.entry(next).or_insert_with(|| {
                        waiting.push_back(next);
                        count += 1;
                        count - 1
                    });
                }
            }
        }
        // 大的出生早：至多比小的早到差一天。
        let mut edges: Vec<Edge<usize>> = used
            .iter()
            .map(|&nth| {
                let (elder, younger, at) = ordered[nth];
                Edge {
                    from: seen[&younger],
                    to: seen[&elder],
                    weight: -1,
                    why: at,
                }
            })
            .collect();
        let mut rounds = 0;
        while let Some(mut found) = find_loop(count, &edges) {
            if rounds == MAX_LOOPS {
                ledger.unfinished.insert(Rule::Kin);
                break;
            }
            rounds += 1;
            found.sort_by_key(|&at| &table.entries[at].tag);
            let Some(item) = found.pop() else {
                break;
            };
            edges.retain(|edge| edge.why != item);
            let names: Vec<String> = found
                .iter()
                .map(|&at| format!("“{}”", table.entries[at].name()))
                .collect();
            let note = format!(
                "“{}”和这几条连起来，长幼转了一圈：{}。",
                table.entries[item].name(),
                names.join("、")
            );
            ledger.hang_one(Rule::Kin, item, found, None, note, &[]);
        }
    }
}

/// 叙述里管他叫什么，听得出是男是女。
fn called(entry: &Entry) -> Option<bool> {
    let said = entry.said.as_str();
    // “先生”“同志”男女都叫；“老板娘”“姑爷”以最后几个字为准。
    let male = ["大爷", "老爷", "少爷", "公子", "大叔", "姑爷", "爷爷"];
    let female = [
        "小姐",
        "女士",
        "姑娘",
        "大娘",
        "大婶",
        "大嫂",
        "老板娘",
        "丫头",
    ];
    let ends = |words: &[&str]| words.iter().any(|word| said.ends_with(word));
    if ends(&female) {
        Some(false)
    } else if ends(&male) {
        Some(true)
    } else {
        ending(said)?.male
    }
}

/// 说男说女都有的，整个人出一条，少的那一边挂出来。
fn sex(table: &Table, ledger: &mut Ledger, person: usize, facts: &[(usize, bool)]) {
    let of = |male: bool| -> Vec<usize> {
        facts
            .iter()
            .filter(|one| one.1 == male)
            .map(|one| one.0)
            .collect()
    };
    let tag = |all: &[usize]| all.iter().map(|&at| &table.entries[at].tag).min().cloned();
    let disguised = |at: &usize| {
        table.entries[*at]
            .fact()
            .is_some_and(|fact| has(&fact.value, &["扮", "装"]))
    };
    let (men, women) = (of(true), of(false));
    if men.is_empty() || women.is_empty() || men.iter().chain(&women).any(disguised) {
        return;
    }
    let fewer = (men.len(), tag(&men)) < (women.len(), tag(&women));
    let (items, against) = if fewer { (men, women) } else { (women, men) };
    let subject = |at: usize| table.entries[at].fact().map(|fact| fact.subject.as_str());
    let name = facts
        .iter()
        .filter_map(|one| subject(one.0))
        .min()
        .unwrap_or_default();
    let note = format!(
        "同一个人有男有女：“{}”和“{}”。",
        table.entries[items[0]].name(),
        table.entries[against[0]].name()
    );
    let side = ledger.side(against.clone());
    ledger.hang(Draft {
        rule: Rule::Kin,
        tier: Tier::Narrated,
        key: format!("{name}|男女"),
        person: Some(person),
        items,
        against: vec![against[0]],
        side,
        note,
        kept: BTreeSet::new(),
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_is_what_to_whom() {
        let kind =
            |text: &str| relation(text).map(|one| (one.term.kind, one.term.up, one.reversed));
        for (text, kind_of, up, reversed) in [
            ("周敏的父亲", "父", 1, false),
            ("是周敏的父亲", "父", 1, false),
            ("父亲", "父", 1, false),
            ("父亲是周老爷", "父", 1, true),
            ("周敏的外祖父", "外祖父", 2, false),
            ("周敏的堂哥", "哥", 0, false),
            ("周敏的儿媳妇", "儿媳", -1, false),
            ("周敏的次子", "子", -1, false),
            ("周敏的大伯", "伯", 1, false),
        ] {
            assert_eq!(kind(text), Some((kind_of, up, reversed)), "{text}");
        }
        assert_eq!(kind("邻居"), None);
        assert_eq!(kind("周敏的媳妇"), None, "分不清是妻子还是儿媳");
    }
}
