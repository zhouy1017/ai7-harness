//! 几条规则共用的认词。

/// 拿一种说法去看叙述里有没有合得上的时候，最多和这么多种不同的说法逐个看“是不是说得更细”，
/// 再多只看有没有一样的。一个人的一样事有这么多种说法，多半是归一坏了。
pub(super) const COMPARED: usize = 16;

pub(super) fn has(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.contains(word))
}

/// 书里自己说明先前的说法不对：“其实十九”“先前记错了”。
pub(super) fn corrects(text: &str) -> bool {
    has(
        text,
        &[
            "其实",
            "实为",
            "实则",
            "实际是",
            "更正",
            "记错",
            "误记",
            "弄错",
            "搞错",
            "说错",
            "写错",
            "算错",
            "应为",
            "应是",
            "并非",
        ],
    )
}
