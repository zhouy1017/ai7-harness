//! 引文逐字查找和分句。

use aho_corasick::AhoCorasick;

use crate::{TextRange, grapheme, position::Units};

/// 引文在一段里找到了几处。只认逐字相符，不做任何宽松匹配。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QuoteMatch {
    /// 没有。空引文也算没有。
    Missing,
    Once(TextRange),
    /// 不止一处，按先后列出，可以互相重叠。是哪一处要靠别的依据，不能默认取第一处。
    Many(Vec<TextRange>),
}

/// 在一段文字里逐字查找引文。会切开一个完整的字的地方不算命中。
pub fn find_quote(text: &str, quote: &str) -> QuoteMatch {
    if quote.is_empty() || quote.len() > text.len() {
        return QuoteMatch::Missing;
    }
    let finder = AhoCorasick::new([quote]).expect("一条引文总能建成查找表");
    let mut hits: Vec<_> = finder
        .find_overlapping_iter(text)
        .map(|hit| hit.range())
        .collect();
    if hits.is_empty() {
        return QuoteMatch::Missing;
    }
    let mut whole = vec![false; text.len() + 1];
    let mut at = 0;
    whole[0] = true;
    for one in grapheme::clusters(text) {
        at += one.len();
        whole[at] = true;
    }
    hits.retain(|hit| whole[hit.start] && whole[hit.end]);
    let units = Units::new(text);
    let mut hits: Vec<_> = hits.into_iter().map(|hit| units.range(hit)).collect();
    match hits.len() {
        0 => QuoteMatch::Missing,
        1 => QuoteMatch::Once(hits.remove(0)),
        _ => QuoteMatch::Many(hits),
    }
}

/// 把一段文字分成句子，首尾相接，拼起来就是原文。第 N 句就是 `{{quote:段号:sN}}` 里的 N（从 1 数）。
///
/// - 句号、问号、叹号（全角、半角）和换行断句，连着的几个算一处；半角句点不断句，它分不清小数和缩写。
/// - 省略号单独出现不断句，后面紧跟收尾引号才断。
/// - 收尾的引号、括号和空白归前一句。
pub fn sentences(text: &str) -> Vec<TextRange> {
    let units = Units::new(text);
    let mut found = Vec::new();
    let (mut start, mut at) = (0, 0);
    let (mut ended, mut dots, mut closed) = (false, false, false);
    for one in grapheme::clusters(text) {
        let first = one.chars().next().unwrap_or_default();
        let ends = matches!(first, '。' | '！' | '？' | '!' | '?' | '\n' | '\r');
        let closes = matches!(
            first,
            '”' | '’' | '」' | '』' | '）' | ')' | '】' | '》' | '〉' | '"' | '\''
        );
        let dot = first == '…';
        // 收尾符号后面再来的断句符属于下一句，否则“！”？”会并到一起。
        let stays = closes || first.is_whitespace() || (!closed && (ends || dot));
        if ended && !stays {
            found.push(units.range(start..at));
            start = at;
            (ended, closed) = (false, false);
        }
        if ends || (dots && closes) {
            ended = true;
        }
        closed = ended && (closed || closes);
        dots = dot || (dots && closes);
        at += one.len();
    }
    if start < text.len() {
        found.push(units.range(start..text.len()));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(start: u32, end: u32) -> TextRange {
        TextRange::new(start, end)
    }

    #[test]
    fn quotes_are_found_verbatim_or_not_at_all() {
        let text = "𠮷田说：“不去。”她也说：“不去。”";
        assert_eq!(find_quote(text, "𠮷田"), QuoteMatch::Once(range(0, 3)));
        assert_eq!(
            find_quote(text, "“不去。”"),
            QuoteMatch::Many(vec![range(5, 10), range(14, 19)])
        );
        assert_eq!(find_quote(text, "“不去.”"), QuoteMatch::Missing);
        assert_eq!(find_quote(text, ""), QuoteMatch::Missing);
        assert_eq!(find_quote("", "不"), QuoteMatch::Missing);
        assert_eq!(
            find_quote("哈哈哈", "哈哈"),
            QuoteMatch::Many(vec![range(0, 2), range(1, 3)])
        );
    }

    #[test]
    fn half_a_character_is_not_a_hit() {
        assert_eq!(find_quote("cafe\u{301}", "cafe"), QuoteMatch::Missing);
        assert_eq!(find_quote("👨‍👩‍👧来了", "👩"), QuoteMatch::Missing);
        assert_eq!(
            find_quote("e\u{301}和e", "e"),
            QuoteMatch::Once(range(3, 4))
        );
    }

    #[test]
    fn sentences_cover_the_text() {
        let cut = |text: &str| -> Vec<String> {
            sentences(text)
                .into_iter()
                .map(|one| one.slice(text).unwrap().to_owned())
                .collect()
        };
        assert_eq!(cut(""), Vec::<String>::new());
        assert_eq!(cut("没有句号"), ["没有句号"]);
        assert_eq!(
            cut("　　“去吗？！”他问。她说……不去。圆周率3.14！ 完"),
            [
                "　　“去吗？！”",
                "他问。",
                "她说……不去。",
                "圆周率3.14！ ",
                "完"
            ]
        );
        assert_eq!(cut("“我……”他走了。"), ["“我……”", "他走了。"]);
        assert_eq!(cut("走。……\n来。\n"), ["走。……\n", "来。\n"]);
        assert_eq!(cut("好！\u{FE0F}去"), ["好！\u{FE0F}", "去"]);
    }
}
