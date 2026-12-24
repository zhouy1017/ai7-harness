//! 分词、否定词、数字和“碰到关键词”。这份期望在两个平台上都要一字不差。

use ai7_text::{KeywordKind, Lexicon, TextRange, Version};

use super::{json, list, string};

fn cut(text: &str, ranges: &[TextRange]) -> String {
    let parts: Vec<_> = ranges
        .iter()
        .map(|range| range.slice(text).unwrap())
        .collect();
    parts.join("|")
}

#[test]
fn words_and_negations_are_fixed() {
    for case in list(&json("words.json")["words"]) {
        let text = string(&case["text"]);
        let lexicon = Lexicon::new(list(&case["names"]).iter().map(string));
        let words = lexicon.words(text);
        assert_eq!(cut(text, &words), string(&case["words"]), "{text}");
        let mut at = 0;
        for word in words {
            assert_eq!(word.start, at, "{text}");
            at = word.end;
        }
        let negations = cut(text, &lexicon.negations(text));
        assert_eq!(negations, string(&case["negations"]), "{text}");
    }
}

#[test]
fn numbers_are_fixed() {
    let lexicon = Lexicon::new([""; 0]);
    for case in list(&json("words.json")["numbers"]) {
        let text = string(&case["text"]);
        let numbers = cut(text, &lexicon.numbers(text));
        assert_eq!(numbers, string(&case["numbers"]), "{text}");
    }
}

#[test]
fn only_touched_keywords_count() {
    let mut wrong = Vec::new();
    for case in list(&json("words.json")["touched"]) {
        let (old, new) = (string(&case["old"]), string(&case["new"]));
        let names: Vec<_> = list(&case["names"]).iter().map(string).collect();
        let hits: Vec<_> = Lexicon::new(names)
            .touched(old, new)
            .into_iter()
            .map(|touch| {
                let (version, text) = match touch.version {
                    Version::Old => ("old", old),
                    Version::New => ("new", new),
                };
                let kind = match touch.kind {
                    KeywordKind::Name => "name",
                    KeywordKind::Number => "number",
                    KeywordKind::Negation => "negation",
                };
                format!("{version} {kind} {}", touch.range.slice(text).unwrap())
            })
            .collect();
        let expected: Vec<_> = list(&case["hits"]).iter().map(string).collect();
        if hits != expected {
            wrong.push(format!(
                "{} {old} {new}：期望 {expected:?}，得到 {hits:?}",
                case["name"]
            ));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn names_do_not_depend_on_the_order_they_were_given() {
    let text = "张三丰和张三说：“李四不在。”";
    let one = Lexicon::new(["张三", "张三丰", "李四"]);
    let two = Lexicon::new(["李四", "张三丰", "", "张三", "李四"]);
    assert_eq!(one.words(text), two.words(text));
    assert_eq!(cut(text, &one.names(text)), "张三|张三丰|张三|李四");
    assert_eq!(
        cut(text, &one.words(text)),
        "张三丰|和|张三|说|：|“|李四|不|在|。|”"
    );
}
