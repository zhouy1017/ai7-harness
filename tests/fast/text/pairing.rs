//! 新旧两稿配对：挪章、重复句、合拆再撤销。

use ai7_text::{LinkKind, Pairing, QuoteMatch, find_quote, pair};
use serde_json::Value;

use super::{json, list, string};

fn show(pairing: &Pairing) -> Vec<String> {
    let numbers = |all: &[usize]| {
        all.iter()
            .map(usize::to_string)
            .collect::<Vec<_>>()
            .join(",")
    };
    pairing
        .links()
        .iter()
        .map(|link| {
            let kind = match link.kind {
                LinkKind::Same => "same",
                LinkKind::Edited => "edited",
                LinkKind::Split => "split",
                LinkKind::Merged => "merged",
                LinkKind::Unclear => "unclear",
                LinkKind::Removed => "removed",
                LinkKind::Added => "added",
            };
            let moved = if link.moved { " moved" } else { "" };
            format!(
                "{kind} {}>{}{moved}",
                numbers(&link.old),
                numbers(&link.new)
            )
        })
        .collect()
}

#[test]
fn samples_pair_as_written() {
    let mut wrong = Vec::new();
    for case in list(&json("pairing.json")) {
        let texts = |key: &str| list(&case[key]).iter().map(string).collect::<Vec<_>>();
        let (old, new) = (texts("old"), texts("new"));
        let pairing = pair(&old, &new);
        let expected: Vec<_> = list(&case["links"]).iter().map(string).collect();
        let found = show(&pairing);
        if found != expected {
            wrong.push(format!(
                "{}\n  期望 {expected:?}\n  得到 {found:?}",
                case["name"]
            ));
        }
        for mark in case["marks"].as_array().into_iter().flatten() {
            let (at, quote) = (
                mark["old"].as_u64().unwrap() as usize,
                string(&mark["quote"]),
            );
            let QuoteMatch::Once(range) = find_quote(old[at], quote) else {
                panic!("{}：{quote} 要恰好出现一次", case["name"]);
            };
            let found = pairing
                .locate(at, range)
                .unwrap()
                .map(|(number, range)| format!("{number} {}", range.slice(new[number]).unwrap()));
            let expected = match &mark["to"] {
                Value::Null => None,
                to => Some(string(to).to_owned()),
            };
            if found != expected {
                wrong.push(format!(
                    "{} {quote}：期望 {expected:?}，得到 {found:?}",
                    case["name"]
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// 固定的伪随机数，每次、每台机器都一样。
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize % sides
    }
}

/// 随意增删改挪拆并之后：每段恰好出现一次，一个新段最多接一个号，两次算的一样，给出的新位置文字一字不差。
#[test]
fn random_changes_never_misplace_text() {
    let words = [
        "渡口", "周伯", "𠮷田", "雨", "不", "走了", "缆绳", "天亮", "e\u{301}", "说",
    ];
    let mut dice = Dice(20_261_224);
    let mut located = 0;
    for _ in 0..400 {
        let line = |dice: &mut Dice| -> String {
            let count = dice.roll(12);
            let mut text: String = (0..count).map(|_| words[dice.roll(words.len())]).collect();
            if count > 0 {
                text += "。";
            }
            text
        };
        let old: Vec<String> = (0..dice.roll(12)).map(|_| line(&mut dice)).collect();
        let mut new = old.clone();
        for _ in 0..dice.roll(5) {
            let at = dice.roll(new.len() + 1);
            match dice.roll(5) {
                0 => new.insert(at, line(&mut dice)),
                1 if at < new.len() => {
                    new.remove(at);
                }
                2 if at < new.len() => {
                    let moved = new.remove(at);
                    let to = dice.roll(new.len() + 1);
                    new.insert(to, moved);
                }
                3 if at + 1 < new.len() => {
                    let rear = new.remove(at + 1);
                    new[at] += &rear;
                }
                4 if at < new.len() => new[at].insert(0, '他'),
                _ => {}
            }
        }
        let old: Vec<&str> = old.iter().map(String::as_str).collect();
        let new: Vec<&str> = new.iter().map(String::as_str).collect();
        let pairing = pair(&old, &new);
        assert_eq!(show(&pairing), show(&pair(&old, &new)));
        let mut olds: Vec<_> = pairing.links().iter().flat_map(|link| &link.old).collect();
        let mut news: Vec<_> = pairing.links().iter().flat_map(|link| &link.new).collect();
        olds.sort_unstable();
        news.sort_unstable();
        assert!(
            olds.into_iter().copied().eq(0..old.len()),
            "{old:?} {new:?}"
        );
        assert!(
            news.into_iter().copied().eq(0..new.len()),
            "{old:?} {new:?}"
        );
        let mut heirs: Vec<_> = (0..old.len()).filter_map(|at| pairing.heir(at)).collect();
        let count = heirs.len();
        heirs.sort_unstable();
        heirs.dedup();
        assert_eq!(heirs.len(), count, "一个新段接了两个号");
        for (at, text) in old.iter().enumerate() {
            for range in ai7_text::clusters(text) {
                if let Some((number, found)) = pairing.locate(at, range).unwrap() {
                    assert_eq!(found.slice(new[number]), range.slice(text));
                    located += 1;
                }
            }
        }
    }
    assert!(located > 1000, "只搬成了 {located} 处");
}

/// 整本书每段都改过，也要在可接受的时间里配完；超长段同样。
#[test]
fn a_whole_book_and_a_huge_paragraph_finish() {
    let old: Vec<String> = (0..300)
        .map(|n| {
            format!(
                "第{n}天他沿着第{}条河走到了{}号渡口，等船的人都认得他。",
                n * 7,
                n * 13
            )
        })
        .collect();
    let new: Vec<String> = old.iter().map(|text| text.replace('，', ",又")).collect();
    let old: Vec<&str> = old.iter().map(String::as_str).collect();
    let new: Vec<&str> = new.iter().map(String::as_str).collect();
    let pairing = pair(&old, &new);
    let straight = (0..old.len())
        .filter(|&at| pairing.heir(at) == Some(at))
        .count();
    let wrong = (0..old.len())
        .filter(|&at| pairing.heir(at).is_some_and(|new| new != at))
        .count();
    assert_eq!((straight, wrong), (old.len(), 0));

    let long = "天色𠮷暗下来，他没有说话。".repeat(8000);
    let changed = long.replacen("他没有", "他始终没有", 3000);
    let (old, new) = ([long.as_str()], [changed.as_str()]);
    assert_eq!(show(&pair(&old, &new)), ["edited 0>0"]);
}
