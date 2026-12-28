//! 没有通读完的，不能说“全书没有”。

use ai7_text::sentences;

use super::tuning::{CLAIM_DENIALS, CLAIM_EXCEPTIONS, CLAIM_REACH, CLAIM_SCOPES};

fn denies(after: &str) -> bool {
    let mut near: String = after.chars().take(CLAIM_REACH).collect();
    for word in CLAIM_EXCEPTIONS {
        near = near.replace(word, "□");
    }
    CLAIM_DENIALS.iter().any(|word| near.contains(word))
}

/// 列出 `text` 里对全书下“没有”断言的句子，要退回。通读完了的不列。
/// 只认词表里的说法，换了说法的认不出。
pub fn absence_claims(text: &str, read_through: bool) -> Vec<String> {
    if read_through {
        return Vec::new();
    }
    sentences(text)
        .into_iter()
        .filter_map(|range| range.slice(text).ok())
        .filter(|sentence| {
            CLAIM_SCOPES.iter().any(|scope| {
                sentence
                    .match_indices(scope)
                    .any(|(at, _)| denies(&sentence[at + scope.len()..]))
            })
        })
        .map(|sentence| sentence.trim().to_owned())
        .collect()
}
