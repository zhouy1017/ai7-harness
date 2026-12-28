//! 版本三类表：只用库里的表，存一版、改稿、恢复，逐字相同；没改的只存一份。
//! 版本里记着的标记跟着备份、恢复和合并走。

use ai7_manuscript::versions;
use ai7_protocol::{ids::VersionId, message::Area, ops::versions::SaveVersion};
use ai7_store::{backup::Scope, queue::version};

use super::Fixture;
use crate::restore::{Machine, book, manuscript};

const TEXTS: [&str; 4] = [
    "第一章\u{3000}秋夜",
    "在我的后园，\t可以看见墙外",
    "",
    "𠮷野家 e\u{301}",
];

/// 一章的稿件存一版。业务上的存法由稿件包写，这里只证明表装得下、取得回。
fn save(name: &str) -> String {
    format!(
        "INSERT OR IGNORE INTO paragraph_contents (hash, part, level, text, attrs)
             SELECT ai7_digest(part, level, text, attrs), part, level, text, attrs FROM paragraphs;
         CREATE TEMP TABLE now AS
             SELECT row_number() OVER (ORDER BY place, id) AS place, id,
                    ai7_digest(part, level, text, attrs) AS content FROM paragraphs;
         CREATE TEMP TABLE list AS
             SELECT ai7_digest(group_concat(id || hex(content), ',')) AS hash, count(*) AS size
             FROM (SELECT * FROM now ORDER BY place);
         INSERT OR IGNORE INTO chapter_lists (hash, paragraphs) SELECT hash, size FROM list;
         INSERT OR IGNORE INTO chapter_list_items (list, place, paragraph, content)
             SELECT hash, place, id, content FROM now, list;
         INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
             VALUES ('{name}', '稿', 'milestone', '{name}', 0, 4);
         INSERT INTO version_chapters (version, place, chapter, list)
             SELECT '{name}', 1, '章', hash FROM list;
         DROP TABLE now; DROP TABLE list;"
    )
}

fn restore(name: &str) -> String {
    format!(
        "DELETE FROM paragraphs;
         INSERT INTO paragraphs (id, manuscript, part, place, level, text, attrs)
             SELECT item.paragraph, '稿', content.part,
                    row_number() OVER (ORDER BY chapter.place, item.place),
                    content.level, content.text, content.attrs
             FROM version_chapters AS chapter
             JOIN chapter_list_items AS item ON item.list = chapter.list
             JOIN paragraph_contents AS content ON content.hash = item.content
             WHERE chapter.version = '{name}';"
    )
}

fn now(fixture: &Fixture) -> Vec<(String, String)> {
    let reader = fixture.book.read().unwrap();
    let mut query = reader
        .prepare("SELECT id, text FROM paragraphs ORDER BY place, id")
        .unwrap();
    let rows = query
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap();
    rows.map(Result::unwrap).collect()
}

#[test]
fn an_old_version_comes_back_word_for_word() {
    let fixture = Fixture::new(&TEXTS);
    let first = now(&fixture);
    let texts: Vec<_> = first.iter().map(|(_, text)| text.as_str()).collect();
    assert_eq!(texts, TEXTS);
    fixture.sql(&save("一稿")).unwrap();

    let count = "SELECT count(*) FROM paragraph_contents";
    let stored: i64 = fixture.one(count);
    let edited = fixture.paragraphs[1];
    fixture
        .sql(&format!(
            "UPDATE paragraphs SET text = '改过' WHERE id = '{edited}';
             DELETE FROM paragraphs WHERE text = '';"
        ))
        .unwrap();
    fixture.sql(&save("二稿")).unwrap();
    assert_eq!(fixture.one::<i64>(count), stored + 1, "只多存改过的那一段");

    // 两版多半在同一秒里存的，先后靠 seq。
    let order: String = fixture
        .one("SELECT group_concat(id) FROM (SELECT id FROM versions ORDER BY created_at, seq)");
    assert_eq!(order, "一稿,二稿");

    let second = now(&fixture);
    fixture.sql(&restore("一稿")).unwrap();
    assert_eq!(now(&fixture), first);
    fixture.sql(&restore("二稿")).unwrap();
    assert_eq!(now(&fixture), second);
}

/// 原件的一段太长，拆成两段导入；导出时要能并回原来那一段，拆在软回车上的也认得出来。
#[test]
fn a_paragraph_split_on_import_can_be_put_back_together() {
    let fixture = Fixture::new(&["前半句。", "后半句。"]);
    fixture.sql(&save("收到时")).unwrap();
    let [front, rear] = [0, 1].map(|at| fixture.paragraphs[at].to_string());
    fixture
        .sql(&format!(
            "INSERT INTO rounds (id, manuscript, number, content) VALUES ('次', '稿', 1, '收到时');
             INSERT INTO round_paragraphs (round, part, number, piece, starts_at, paragraph, content)
             SELECT '次', 'body', 7, 1 + (id = '{rear}'), 5 * (id = '{rear}'), id,
                    ai7_digest(part, level, text, attrs) FROM paragraphs;"
        ))
        .unwrap();
    let whole: String = fixture.one(
        "SELECT group_concat(starts_at || text || paragraph, '') FROM (
             SELECT starts_at, text, paragraph FROM round_paragraphs
             JOIN paragraph_contents ON hash = content
             WHERE round = '次' AND number = 7 ORDER BY piece)",
    );
    assert_eq!(whole, format!("0前半句。{front}5后半句。{rear}"));
}

/// 备份、整套恢复、合并都按列的先后整行抄。新加的一列要跟着走，没有记过的到了那边仍是没有记过。
#[test]
fn recorded_marks_travel_with_backups_and_merges() {
    let mut here = Machine::with_two_books();
    let there = here.copy();
    there.edit(
        0,
        "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote, body)
             VALUES ('标0', '稿0', 'note', '段0-2', 0, 1, '第', '那边的便签')",
    );
    let save = |name: &str| {
        let name = name.to_owned();
        let run = there.shelf().book(book(0)).run(move |write| {
            let asked = SaveVersion {
                manuscript: manuscript(0).parse().unwrap(),
                base: version(write, None, Area::Versions)?,
                text: version(write, None, Area::Text)?,
                version: VersionId::random(),
                name: name.clone(),
                note: None,
            };
            versions::save_named(write, &asked)
        });
        run.unwrap();
    };
    save("没有记过");
    there.edit(0, "UPDATE version_chapters SET marks = NULL");
    save("记过");
    let kept = |machine: &Machine| {
        let sql = "SELECT v.name || c.place || coalesce(c.marks, '空')
                   FROM version_chapters AS c JOIN versions AS v ON v.id = c.version
                   WHERE v.name IN ('记过', '没有记过') ORDER BY v.name DESC";
        machine.in_book(0, sql)
    };
    let wanted = kept(&there);
    assert_eq!(wanted.len(), 2);
    assert_eq!(wanted[1], "没有记过1空");
    assert!(wanted[0].contains("\"quote\":\"第\""), "{}", wanted[0]);

    // 恢复到另一台，合并进另一台，都一样。
    assert_eq!(kept(&there.copy()), wanted);
    here.edit(
        0,
        "UPDATE paragraphs SET text = '这边改的。' WHERE id = '段0-0'",
    );
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(kept(&here), wanted);
}
