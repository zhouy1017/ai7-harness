//! 本书档案的计算部分：改动分级、旧结论去留、人物归并。样例全是自拟句子。

mod conclusions;
mod grading;
mod merging;
mod scale;

use ai7_archive::{Chapter, Paragraph};
use ai7_protocol::ids::{ChapterId, ParagraphId};

pub(crate) fn chapter_id(n: u32) -> ChapterId {
    format!("00000000-0000-0000-0000-{n:012}").parse().unwrap()
}

pub(crate) fn paragraph_id(n: u32) -> ParagraphId {
    format!("00000000-0000-0000-0001-{n:012}").parse().unwrap()
}

/// 一章。段号按 `章号 * 1000 + 第几段` 给。
pub(crate) fn chapter<'a>(number: u32, texts: &[&'a str]) -> Chapter<'a> {
    let paragraphs = texts
        .iter()
        .enumerate()
        .map(|(at, text)| Paragraph {
            id: paragraph_id(number * 1000 + at as u32),
            text,
        })
        .collect();
    Chapter {
        id: chapter_id(number),
        level: 1,
        paragraphs,
    }
}

/// 第一章 `old` 的返稿：段号照配对结果沿用，配不上的给新号。
pub(crate) fn returned<'a>(old: &[&'a str], new: &[&'a str]) -> Chapter<'a> {
    let pairing = ai7_text::pair(old, new);
    let mut back = chapter(1, new);
    for (at, one) in (0..).zip(&mut back.paragraphs) {
        let heir = (0..old.len()).find(|&place| pairing.heir(place) == Some(at));
        one.id = paragraph_id(heir.map_or(9000 + at, |place| 1000 + place) as u32);
    }
    back
}

/// 不含数字、否定词和名称的字。
const PLAIN: &str =
    "山河林泉云霞松竹梅兰桥舟灯窗帘席墙瓦砖石路径田园坡溪湖海岸礁滩沙草藤叶枝根花果穗谷麦豆瓜菜";
/// 和 [`PLAIN`] 没有一个字相同，换上去几个就计几个。
const OTHER: &str = "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳";

/// 十段各一百个字的一章，正好一千字。
pub(crate) fn thousand() -> Vec<String> {
    let plain: Vec<char> = PLAIN.chars().collect();
    (0..10)
        .map(|p| {
            (0..100)
                .map(|i| plain[(p * 7 + i * (p + 1) + i / 9) % plain.len()])
                .collect()
        })
        .collect()
}

/// 把第 `p` 段开头往后数第 `from` 个字起的 `count` 个字换掉。
pub(crate) fn rewrite(texts: &mut [String], p: usize, from: usize, count: usize) {
    let other: Vec<char> = OTHER.chars().collect();
    let mut chars: Vec<char> = texts[p].chars().collect();
    for i in 0..count {
        chars[from + i] = other[i % other.len()];
    }
    texts[p] = chars.into_iter().collect();
}

pub(crate) fn refs(texts: &[String]) -> Vec<&str> {
    texts.iter().map(String::as_str).collect()
}
