//! 拆开写的字母合上：`e` 加声调符号合成 `é`。只合拉丁字母带常见符号的，拼音和西文名字够用；
//! 别的写法照原样留着，一个字不丢。

/// 组合符号，和带上它以后有现成字的字母（两两一对：原字母、合成字）。
const PAIRS: &[(char, &str)] = &[
    // 抑扬
    ('\u{300}', "aàeèiìoòuùAÀEÈIÌOÒUÙnǹNǸüǜÜǛ"),
    // 锐音
    (
        '\u{301}',
        "aáeéiíoóuúyýcćnńsśzźAÁEÉIÍOÓUÚYÝCĆNŃSŚZŹmḿMḾüǘÜǗgǵGǴlĺLĹrŕRŔ",
    ),
    // 长音
    ('\u{304}', "aāeēiīoōuūAĀEĒIĪOŌUŪüǖÜǕ"),
    // 钩
    (
        '\u{30c}',
        "aǎeěiǐoǒuǔcčsšzžrřnňAǍEĚIǏOǑUǓCČSŠZŽRŘNŇüǚÜǙdďDĎtťTŤ",
    ),
    // 扬抑
    ('\u{302}', "aâeêiîoôuûAÂEÊIÎOÔUÛcĉgĝhĥjĵsŝ"),
    // 波浪
    ('\u{303}', "aãnñoõAÃNÑOÕ"),
    // 两点
    ('\u{308}', "aäeëiïoöuüyÿAÄEËIÏOÖUÜ"),
    // 短音
    ('\u{306}', "aăgğuŭAĂGĞUŬ"),
    // 圈
    ('\u{30a}', "aåuůAÅUŮ"),
    // 软音符
    ('\u{327}', "cçsşCÇSŞ"),
];

pub(crate) fn composed(base: char, mark: char) -> Option<char> {
    let (_, pairs) = PAIRS.iter().find(|(one, _)| *one == mark)?;
    let mut pairs = pairs.chars();
    while let (Some(from), Some(to)) = (pairs.next(), pairs.next()) {
        if from == base {
            return Some(to);
        }
    }
    None
}

/// 合上以后的文字，和有没有合过。
pub(super) fn compose(text: &str) -> (String, bool) {
    let mut out = String::with_capacity(text.len());
    let mut joined = false;
    for one in text.chars() {
        if ('\u{300}'..='\u{36f}').contains(&one)
            && let Some(both) = out.chars().next_back().and_then(|base| composed(base, one))
        {
            out.pop();
            out.push(both);
            joined = true;
            continue;
        }
        out.push(one);
    }
    (out, joined)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_with_marks_become_one() {
        assert_eq!(compose("e\u{301}"), ("é".to_string(), true));
        assert_eq!(compose("u\u{308}\u{30c}"), ("ǚ".to_string(), true));
        assert_eq!(compose("甲\u{301}é"), ("甲\u{301}é".to_string(), false));
        for (mark, pairs) in PAIRS {
            assert_eq!(pairs.chars().count() % 2, 0, "{mark:?}");
        }
    }
}
