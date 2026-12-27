//! 称谓身份：身份职务、籍贯出身、带排行的称呼。几种不同的说法里以最早那种作参照，其余各出一条。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::work::archive::Attribute;

use super::{
    Kept, Reason, Rule, Tier,
    ledger::{Draft, Ledger},
    table::{Entry, Table},
    time::Spans,
    words::{COMPARED, corrects, has},
};

/// 哪几条放在一起比：职务、籍贯、祖籍、家世，或者“几叔”“几哥”这一种称呼。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum About {
    Role,
    Native,
    Ancestral,
    Family,
    Called(String),
}

/// 说的是换了职务，或者冒充、化名：不是说不到一块儿。
const CHANGING: &[&str] = &[
    "曾", "原任", "前任", "原来", "从前", "以前", "过去", "早年", "当过", "做过", "干过", "退休",
    "离休", "卸任", "改行", "辞", "升", "调任", "调到", "调往", "转任", "提拔", "当上", "成了",
    "成为", "改任", "接任", "后来", "新任", "如今", "现在", "冒充", "假扮", "化名", "伪装", "扮作",
    "扮成", "自称", "冒名",
];
/// 多了这几个字就是另一种职务，不是说得更细。
const QUALIFIERS: &str = "副前代原准候助伪未";
const FAMILY: &[&str] = &["出身", "家庭", "世家", "门第", "子弟", "人家", "书香"];
const ANCESTRAL: &[&str] = &["祖籍", "原籍", "祖上"];
const RELATIVES: &[&str] = &[
    "哥", "兄", "弟", "姐", "妹", "叔", "伯", "姑", "姨", "舅", "婶", "爷", "奶", "嫂", "少爷",
    "小姐", "娃", "丫头",
];

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    type Said = (usize, String);
    let mut people: BTreeMap<(usize, About), (Vec<Said>, Vec<Said>)> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        let read = match fact.attribute {
            Attribute::Role if has(&fact.value, CHANGING) => continue,
            Attribute::Role => role(&entry.said).map(|said| (About::Role, said)),
            Attribute::Origin => origin(&entry.said),
            // 没有排行的称呼各叫各的，不对。
            Attribute::Address => match ranked(&entry.said) {
                Some((kind, said)) => Some((About::Called(kind), said)),
                None => continue,
            },
            _ => continue,
        };
        let Some((about, said)) = read else {
            ledger.skip(Rule::Identity, Reason::Value, at);
            continue;
        };
        let (narrated, told) = people.entry((entry.who[0], about)).or_default();
        if entry.narrated { narrated } else { told }.push((at, said));
    }
    for ((person, about), (narrated, told)) in &people {
        compare(table, ledger, *person, about, narrated, told);
    }
}

fn compare(
    table: &Table,
    ledger: &mut Ledger,
    person: usize,
    about: &About,
    narrated: &[(usize, String)],
    told: &[(usize, String)],
) {
    let entries = &table.entries;
    // 书里更正过的，以更正后的说法作参照。
    let corrected = narrated.iter().rev().find(|(at, _)| {
        let fact = entries[*at].fact();
        fact.is_some_and(|fact| corrects(&fact.value))
    });
    let Some((reference, said)) = corrected.or(narrated.first()) else {
        return;
    };
    let agree: Vec<usize> = narrated
        .iter()
        .filter(|(_, other)| same(about, said, other))
        .map(|one| one.0)
        .collect();
    let mut different: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    let superseded = |at: usize| corrected.is_some_and(|(corrected, _)| at < *corrected);
    for (at, other) in narrated {
        if !same(about, said, other) && !superseded(*at) {
            different.entry(other).or_default().push(*at);
        }
    }
    let times = Times::of(table, &agree);
    let side = ledger.side(agree.clone());
    for (other, all) in different {
        // 职务会变：写明是先后两段日子的不出。籍贯、排行不会变，不看时间。
        let found: Vec<(usize, Option<Kept>)> = match about {
            About::Role => all
                .iter()
                .filter_map(|&at| Some((at, Some(times.meets(&entries[at])?))))
                .collect(),
            _ => all.iter().map(|&at| (at, None)).collect(),
        };
        if found.is_empty() {
            continue;
        }
        let subject = |at: usize| entries[at].fact().map(|fact| fact.subject.as_str());
        let name = all
            .iter()
            .filter_map(|&at| subject(at))
            .min()
            .unwrap_or_default();
        ledger.hang(Draft {
            rule: Rule::Identity,
            tier: Tier::Narrated,
            // 人名、哪一类、这种说法。参照换了，还是这一条。
            key: format!("{name}|{about:?}|{other}"),
            person: Some(person),
            items: found.iter().map(|one| one.0).collect(),
            against: vec![*reference],
            side,
            note: format!(
                "同一个人有两种说法：“{other}”和“{said}”。后一种只是写在前面，不表示它对。"
            ),
            kept: found.iter().filter_map(|one| one.1).collect(),
        });
    }
    let known: BTreeSet<&str> = narrated.iter().map(|one| one.1.as_str()).collect();
    for (at, other) in told {
        let agrees = known.contains(other.as_str())
            || same(about, said, other)
            || known
                .iter()
                .take(COMPARED)
                .any(|said| same(about, said, other));
        if agrees || superseded(*at) {
            continue;
        }
        let kept = match about {
            About::Role => match times.meets(&entries[*at]) {
                Some(kept) => vec![kept],
                None => continue,
            },
            _ => Vec::new(),
        };
        let note = format!("叙述里写的是“{said}”，这里说的是“{other}”。");
        ledger.hang_one(Rule::Identity, *at, vec![*reference], side, note, &kept);
    }
}

/// 参照那种说法各在什么时候说的。
struct Times {
    undated: bool,
    lines: BTreeMap<usize, Spans>,
}

impl Times {
    fn of(table: &Table, members: &[usize]) -> Self {
        let mut undated = false;
        let mut lines: BTreeMap<usize, Vec<_>> = BTreeMap::new();
        for &at in members {
            match table.entries[at].when {
                Some(when) => lines.entry(when.line).or_default().push(when.span),
                None => undated = true,
            }
        }
        let lines = lines
            .into_iter()
            .map(|(line, spans)| (line, Spans::new(spans)));
        Self {
            undated,
            lines: lines.collect(),
        }
    }

    /// 可能是同一段日子的，说明为什么还留着；写明了是先后两段日子的是 `None`。
    fn meets(&self, entry: &Entry) -> Option<Kept> {
        let Some(when) = entry.when else {
            return Some(Kept::NoTime);
        };
        match self.lines.get(&when.line) {
            Some(spans) if spans.touch(when.span) => Some(Kept::LooseTime),
            Some(_) if !self.undated && self.lines.len() == 1 => None,
            _ => Some(Kept::NoTime),
        }
    }
}

/// 两种说法说的是一回事：一样，或者一种说得更细。
fn same(about: &About, one: &str, other: &str) -> bool {
    match about {
        About::Called(_) => one == other,
        About::Role => {
            let parts = |text: &str| -> BTreeSet<String> {
                text.split(['、', '兼', '/'])
                    .filter(|part| !part.is_empty())
                    .map(str::to_owned)
                    .collect()
            };
            let (one, other) = (parts(one), parts(other));
            one.iter().any(|one| {
                other
                    .iter()
                    .any(|other| finer(one, other) || finer(other, one))
            })
        }
        _ => one.contains(other) || other.contains(one),
    }
}

/// “语文老师”是说得更细的“老师”，“副局长”不是“局长”。
fn finer(fine: &str, plain: &str) -> bool {
    fine.match_indices(plain)
        .any(|(at, _)| !fine[..at].ends_with(|c| QUALIFIERS.contains(c)))
}

fn role(said: &str) -> Option<String> {
    let mut text = said;
    for lead in [
        "其实", "担任", "是", "任", "当", "为", "做", "一名", "一位", "一个", "名",
    ] {
        text = text.strip_prefix(lead).unwrap_or(text);
    }
    (!text.is_empty()).then(|| text.to_owned())
}

fn origin(said: &str) -> Option<(About, String)> {
    let about = if has(said, FAMILY) {
        About::Family
    } else if has(said, ANCESTRAL) {
        About::Ancestral
    } else {
        About::Native
    };
    let mut text = said.to_owned();
    for word in [
        "祖籍",
        "原籍",
        "祖上",
        "籍贯",
        "出生于",
        "生于",
        "出身",
        "家庭",
        "其实",
        "是",
        "人",
    ] {
        text = text.replace(word, "");
    }
    (!text.is_empty()).then_some((about, text))
}

/// “二叔”是（叔，二）。“大叔”“小妹”常是客气话，不算排行。
fn ranked(said: &str) -> Option<(String, String)> {
    let chars: Vec<char> = said.chars().collect();
    let at = chars.iter().position(|c| "二三四五六七八九".contains(*c))?;
    let kind: String = chars[at + 1..].iter().collect();
    let plain = RELATIVES.contains(&kind.as_str());
    // “周家二姐”和“二姐”是一回事，“二表哥”不和“三哥”比。
    plain.then(|| (kind, chars[at].to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finer_is_not_different() {
        let same = |one: &str, other: &str| super::same(&About::Role, one, other);
        assert!(same("老师", "语文老师"));
        assert!(same("医生、教授", "教授"));
        assert!(!same("局长", "副局长"));
        assert!(!same("语文老师", "数学老师"));
        assert_eq!(ranked("周家二姐"), Some(("姐".into(), "二".into())));
        assert_eq!(ranked("大叔"), None);
        assert_eq!(ranked("二表哥"), None);
        assert_eq!(origin("祖籍绍兴"), Some((About::Ancestral, "绍兴".into())));
        assert_eq!(origin("苏州人"), Some((About::Native, "苏州".into())));
    }
}
