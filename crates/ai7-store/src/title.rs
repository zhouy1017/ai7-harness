//! 按拼音排书名用的键。存在 `books.title_key`，由触发器跟着书名改。
//!
//! 逐字换：不是汉字的字换成“1 加它自己”（英文不分大小写），汉字换成“2 加带声调的拼音”。按字节比：
//!
//! - 数字、英文、书名号开头的排在汉字前面；
//! - 前面都一样时，短的在前；
//! - 同一个音的先按声调。整个键都一样的（“诗集”和“诗籍”）不在这里分，由查询再按书名原来的编码排。
//!
//! 多音字只取最常见的读音，不看上下文：“重庆”排在 zhong。查不到读音的生僻字排在所有汉字最后。

use pinyin::ToPinyin;
use rusqlite::{Connection, functions::FunctionFlags};

const OTHER: char = '\u{1}';
const HAN: char = '\u{2}';
/// 比任何拼音字母都大。
const NO_READING: char = '~';

pub fn title_key(title: &str) -> String {
    let mut key = String::with_capacity(title.len() * 3);
    for one in title.trim().chars() {
        match one.to_pinyin() {
            Some(reading) => {
                key.push(HAN);
                key.push_str(reading.with_tone_num_end());
            }
            None if is_han(one) => key.extend([HAN, NO_READING, one]),
            None => {
                key.push(OTHER);
                key.extend(one.to_lowercase());
            }
        }
    }
    key
}

fn is_han(one: char) -> bool {
    matches!(one, '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3ffff}')
}

/// 让这条连接认得 SQL 里的 `ai7_title_key(书名)`。
pub(crate) fn register(connection: &Connection) -> rusqlite::Result<()> {
    connection.create_scalar_function(
        "ai7_title_key",
        1,
        FunctionFlags::SQLITE_UTF8
            | FunctionFlags::SQLITE_DETERMINISTIC
            | FunctionFlags::SQLITE_INNOCUOUS,
        |values| Ok(title_key(values.get_raw(0).as_str()?)),
    )
}

#[cfg(test)]
mod tests {
    use super::title_key;

    #[test]
    fn titles_sort_by_sound_with_other_scripts_first() {
        let sorted = [
            "1984",
            "Zero",
            "阿Q正传",
            "安",
            "安徒生",
            "昂",
            "呐喊",
            "彷徨",
            "诗",
            "时",
            "𠮷\u{2a6d6}",
        ];
        let mut shuffled = sorted;
        shuffled.reverse();
        shuffled.sort_by_key(|title| title_key(title));
        assert_eq!(shuffled, sorted);
        assert_eq!(title_key("诗集"), title_key("诗籍"));
        assert_eq!(title_key("abc"), title_key("ABC"));
        assert_eq!(title_key(""), "");
    }
}
