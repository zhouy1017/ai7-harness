//! 两端对同一批位置算出同样的结果。`web/tests/text/position.spec.ts` 比的是同一个期望文件。

use std::fmt::Write;

use ai7_text::{PositionError, TextRange, clusters, utf16_len};

use super::{json, list, string};

fn samples() -> Vec<(String, String, Vec<TextRange>)> {
    let number = |value: &serde_json::Value| u32::try_from(value.as_u64().unwrap()).unwrap();
    list(&json("positions.json"))
        .iter()
        .map(|sample| {
            let ranges = list(&sample["ranges"])
                .iter()
                .map(|range| TextRange::new(number(&range[0]), number(&range[1])))
                .collect();
            let text = string(&sample["unit"]).repeat(number(&sample["repeat"]) as usize);
            (string(&sample["name"]).to_owned(), text, ranges)
        })
        .collect()
}

#[test]
fn both_ends_agree_byte_for_byte() {
    let mut output = String::new();
    for (name, text, ranges) in samples() {
        writeln!(output, "{name} {}", utf16_len(&text)).unwrap();
        for range in ranges {
            let result = match range.slice(&text) {
                Ok(part) => part
                    .encode_utf16()
                    .fold("ok".to_owned(), |line, unit| format!("{line} {unit:04x}")),
                Err(error) => error.code().to_owned(),
            };
            writeln!(output, "  {}..{} {result}", range.start, range.end).unwrap();
        }
    }
    let expected = ai7_tests::fixture("text").join("positions.expected.txt");
    assert_eq!(output, std::fs::read_to_string(expected).unwrap());
}

#[test]
fn growing_never_repairs_an_illegal_position() {
    for (name, text, ranges) in samples() {
        let whole: Vec<_> = clusters(&text).collect();
        let edge = |at: u32| at == 0 || whole.binary_search_by_key(&at, |one| one.end).is_ok();
        for range in ranges {
            match (range.slice(&text), range.expand(&text)) {
                (Err(before), Err(after)) => assert_eq!(before, after),
                (Ok(_), Ok(wide)) => {
                    assert!(edge(wide.start) && edge(wide.end), "{name} {range:?}");
                    assert_eq!(range.is_empty(), wide.is_empty());
                    assert!(wide.end >= range.end);
                    if edge(range.start) && edge(range.end) {
                        assert_eq!(wide, range);
                    }
                }
                other => panic!("{name} {range:?} {other:?}"),
            }
        }
    }
    let split = TextRange::new(0, 1).expand("𠮷");
    assert_eq!(split, Err(PositionError::SplitsSurrogate));
}
