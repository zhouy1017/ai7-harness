//! 资料的全文索引：汉字一个一个登记，两个字的人名查得到；行删了、退回了，索引里也没有。

use ai7_store::migrate::{BOOK, LIBRARY};
use rusqlite::Connection;

use super::tables::open;

/// 索引用的写法：汉字和标点一个一个隔开，字母和数字整串不拆。取资料的一方也这样写。
fn written(text: &str) -> String {
    let mut words = String::new();
    let mut joined = false;
    for letter in text.chars() {
        let whole = letter.is_ascii_alphanumeric();
        if !(joined && whole) {
            words.push(' ');
        }
        words.push(letter);
        joined = whole;
    }
    words
}

fn add(id: &str, text: &str) -> String {
    let words = written(text);
    format!(
        "INSERT INTO materials (id, layer, use_state, title, kind) VALUES ('{id}', 'house', 'in_use', '自拟', 'text');
         INSERT INTO material_chunks (id, material, place, text, words, digest)
             VALUES ('{id}块', '{id}', 0, '{text}', '{words}', x'01');
         INSERT INTO material_translations (id, chunk, language, task, model, text, words)
             VALUES ('{id}译', '{id}块', 'zh', '任务', '模型', '{text}', '{words}');"
    )
}

/// 索引说有的，和回原文核对过的。
fn found(connection: &Connection, word: &str) -> [Vec<String>; 2] {
    ["", "AND instr(chunk.text, ?2) > 0"].map(|checked| {
        let sql = format!(
            "SELECT chunk.material FROM material_index
             JOIN material_chunks AS chunk ON chunk.seq = material_index.rowid
             WHERE material_index MATCH ?1 AND ?2 <> '' {checked} ORDER BY chunk.seq"
        );
        let phrase = format!("\"{}\"", written(word).trim());
        connection
            .prepare(&sql)
            .unwrap()
            .query_map([&*phrase, word], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    })
}

/// 索引和各块逐字对得上。库自己的完整性检查查不出“行删了、索引没删”，要另外问。
fn agrees(connection: &Connection) {
    for index in ["material_index", "translation_index"] {
        connection
            .execute_batch(&format!(
                "INSERT INTO {index} ({index}, rank) VALUES ('integrity-check', 1)"
            ))
            .unwrap_or_else(|error| panic!("{index}：{error}"));
    }
}

#[test]
fn a_name_of_two_characters_is_found() {
    let library = open(&LIBRARY);
    for (id, text) in [
        ("画家", "王冕画荷花，周进看榜。"),
        ("隔着逗号", "来的是王，冕礼也备好了。"),
        ("倒过来", "冕王不是人名"),
        ("数字", "周进 1987 年用 iPhone 拍的𠮷田"),
    ] {
        library.execute_batch(&add(id, text)).unwrap();
    }
    // 标点不登记，所以隔着逗号的也说有：要回原文核对。
    let [said, checked] = found(&library, "王冕");
    assert_eq!(said, ["画家", "隔着逗号"]);
    assert_eq!(checked, ["画家"]);
    for (word, whose) in [
        ("周进", vec!["画家", "数字"]),
        ("冕王", vec!["倒过来"]),
        ("画荷花", vec!["画家"]),
        ("荷", vec!["画家"]),
        ("1987", vec!["数字"]),
        ("iphone", vec![]),
        ("𠮷田", vec!["数字"]),
        ("进王", vec![]),
    ] {
        assert_eq!(found(&library, word)[1], whose, "{word}");
    }
    // 字母不分大小写，数字要整个对上。
    assert_eq!(found(&library, "iphone")[0], ["数字"]);
    assert!(found(&library, "198")[0].is_empty());
}

/// 加、删、退回、整个重来，索引一直和各块对得上。两种库一样。
#[test]
fn the_index_follows_the_material() {
    for format in [&LIBRARY, &BOOK] {
        let store = open(format);
        let add = |id: &str, text: &str| add(id, text).replace("'house'", "'book'");
        store.execute_batch(&add("甲", "王冕画荷花")).unwrap();
        store.execute_batch(&add("乙", "王冕不做官")).unwrap();
        agrees(&store);
        store
            .execute_batch(&format!("BEGIN; {} ROLLBACK;", add("丙", "王冕走了")))
            .unwrap();
        agrees(&store);
        assert_eq!(found(&store, "王冕")[0], ["甲", "乙"]);
        store
            .execute_batch("DELETE FROM materials WHERE id = '甲'")
            .unwrap();
        agrees(&store);
        assert_eq!(found(&store, "王冕")[0], ["乙"]);
        assert!(found(&store, "荷花")[0].is_empty());
        store
            .execute_batch(
                "INSERT INTO material_index (material_index) VALUES ('delete-all');
                 INSERT INTO material_index (material_index) VALUES ('rebuild');",
            )
            .unwrap();
        agrees(&store);
        assert_eq!(found(&store, "王冕")[0], ["乙"]);
    }
}
