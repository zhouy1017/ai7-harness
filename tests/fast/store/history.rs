//! 来历、删除记号和停用的段号，由库自己记，业务代码忘不掉。

use ai7_protocol::error::{ErrorKind, StorageFailed};
use ai7_text::{Half, Seam, TextRange};

use super::{Fixture, one};

type Step = (Option<Vec<u8>>, Vec<u8>, bool);

fn steps(fixture: &Fixture, record: &str) -> Vec<Step> {
    let reader = fixture.book.read().unwrap();
    let mut query = reader
        .prepare("SELECT prev, rev, gone FROM record_history WHERE record = ?1 ORDER BY seq")
        .unwrap();
    let rows = query
        .query_map([record], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap();
    rows.map(Result::unwrap).collect()
}

#[test]
fn every_change_to_a_paragraph_points_back_at_the_one_before() {
    let fixture = Fixture::new(&["秋夜", "影的告别"]);
    let id = fixture.paragraphs[0].to_string();
    fixture
        .sql(&format!(
            "UPDATE paragraphs SET text = '冬夜' WHERE id = '{id}'"
        ))
        .unwrap();
    // 写成一样的，不算改。
    fixture
        .sql(&format!(
            "UPDATE paragraphs SET text = '冬夜' WHERE id = '{id}'"
        ))
        .unwrap();
    fixture
        .sql(&format!(
            "UPDATE paragraphs SET place = 9 WHERE id = '{id}'"
        ))
        .unwrap();

    let found = steps(&fixture, &id);
    assert_eq!(found.len(), 3, "加、改字、挪动各一次");
    assert_eq!(found[0].0, None);
    for pair in found.windows(2) {
        assert_eq!(pair[1].0.as_ref(), Some(&pair[0].1));
        assert_ne!(pair[1].1, pair[0].1);
    }
    let now: Vec<u8> = fixture.one(&format!("SELECT rev FROM paragraphs WHERE id = '{id}'"));
    assert_eq!(now, found[2].1);
    let other = steps(&fixture, &fixture.paragraphs[1].to_string());
    assert_eq!(other.len(), 1, "没碰的段没有新来历");
}

/// 并段停用一个段号，撤销时原样取回：同一个号，同样的内容、先后和样式。
#[test]
fn a_retired_paragraph_comes_back_as_it_was() {
    let fixture = Fixture::new(&["前半", "后半𠮷"]);
    let id = fixture.paragraphs[1].to_string();
    fixture
        .sql(&format!(
            "UPDATE paragraphs SET attrs = '{{\"style\":\"引文\"}}', level = 2 WHERE id = '{id}'"
        ))
        .unwrap();
    let row = "SELECT part || place || '/' || level || text || attrs FROM";
    let before: String = fixture.one(&format!("{row} paragraphs WHERE id = '{id}'"));

    fixture
        .sql(&format!("DELETE FROM paragraphs WHERE id = '{id}'"))
        .unwrap();
    let kept: String = fixture.one(&format!("{row} retired_paragraphs WHERE id = '{id}'"));
    assert_eq!(kept, before);
    let mark: String = fixture.one("SELECT record FROM tombstones");
    assert_eq!(mark, id);

    fixture
        .sql(&format!(
            "INSERT INTO paragraphs (id, manuscript, part, place, level, text, attrs, format)
             SELECT id, manuscript, part, place, level, text, attrs, format
             FROM retired_paragraphs WHERE id = '{id}'"
        ))
        .unwrap();
    let after: String = fixture.one(&format!("{row} paragraphs WHERE id = '{id}'"));
    assert_eq!(after, before);
    let left: i64 = fixture.one(
        "SELECT (SELECT count(*) FROM tombstones) + (SELECT count(*) FROM retired_paragraphs)",
    );
    assert_eq!(left, 0);
    let found = steps(&fixture, &id);
    let gone: Vec<_> = found.iter().map(|step| step.2).collect();
    assert_eq!(gone, [false, false, true, false], "删过又回来，来历里都在");
    assert_eq!(found[3].0.as_ref(), Some(&found[2].1));
}

/// 并段记下接缝，撤销时照原来的接缝拆开，两段都拿回自己的号和文字。
#[test]
fn a_merge_is_undone_along_its_own_seam() {
    let fixture = Fixture::new(&["前半𠮷", "后半"]);
    let [front, rear] = [0, 1].map(|at| fixture.paragraphs[at].to_string());
    let seam = Seam::merge("前半𠮷", "后半");
    assert_eq!(seam.kept, Half::Front);
    fixture
        .sql(&format!(
            "INSERT INTO seams (id, manuscript, kind, seam_at, kept, kept_paragraph, other_paragraph)
                 VALUES ('缝', '稿', 'merge', {}, 'front', '{front}', '{rear}');
             UPDATE paragraphs SET text = '前半𠮷后半' WHERE id = '{front}';
             DELETE FROM paragraphs WHERE id = '{rear}';",
            seam.at
        ))
        .unwrap();

    let at: u32 = fixture.one("SELECT seam_at FROM seams WHERE undone_at IS NULL");
    let whole: String = fixture.one("SELECT text FROM paragraphs");
    let kept = TextRange::new(0, at).slice(&whole).unwrap();
    fixture
        .sql(&format!(
            "UPDATE seams SET undone_at = unixepoch();
             UPDATE paragraphs SET text = '{kept}' WHERE id = '{front}';
             INSERT INTO paragraphs (id, manuscript, part, place, level, text, attrs, format)
                 SELECT id, manuscript, part, place, level, text, attrs, format
                 FROM retired_paragraphs WHERE id = '{rear}';"
        ))
        .unwrap();
    let now: String = fixture.one(
        "SELECT group_concat(id || text) FROM (SELECT id, text FROM paragraphs ORDER BY place)",
    );
    assert_eq!(now, format!("{front}前半𠮷,{rear}后半"));
}

/// 两台电脑从同一份库分头改：版次能分清谁新、是不是都改过。
#[test]
fn two_copies_can_tell_who_changed_what() {
    let ours = Fixture::new(&["秋夜"]);
    let id = ours.paragraphs[0].to_string();
    // 另一台电脑上的库：内容和来历从同一处起。
    let theirs = Fixture::new(&[]);
    theirs
        .sql(&format!(
            "INSERT INTO paragraphs (id, manuscript, place, text) VALUES ('{id}', '稿', 0, '秋夜')"
        ))
        .unwrap();
    let rev = |fixture: &Fixture| -> Vec<u8> { fixture.one("SELECT rev FROM paragraphs") };
    let knows = |fixture: &Fixture, rev: &[u8]| {
        steps(fixture, &id).iter().any(|(_, known, _)| known == rev)
    };
    assert_eq!(rev(&ours), rev(&theirs), "一样的来路，版次相同");

    ours.sql("UPDATE paragraphs SET text = '甲'").unwrap();
    assert!(knows(&ours, &rev(&theirs)) && !knows(&theirs, &rev(&ours)));
    theirs.sql("UPDATE paragraphs SET text = '乙'").unwrap();
    assert!(!knows(&ours, &rev(&theirs)) && !knows(&theirs, &rev(&ours)));
    // 各走各的路，最后碰巧一样，也看得出都改过。
    ours.sql("UPDATE paragraphs SET text = '乙'").unwrap();
    assert!(!knows(&ours, &rev(&theirs)));
}

#[test]
fn append_only_tables_refuse_to_be_rewritten() {
    let fixture = Fixture::new(&["秋夜"]);
    fixture
        .sql("INSERT INTO mark_decisions (id, mark, decision) VALUES ('一', '标记', '采纳')")
        .unwrap();
    for sql in [
        "UPDATE record_history SET prev = NULL",
        "DELETE FROM record_history",
        "UPDATE mark_decisions SET decision = '不采纳'",
        "DELETE FROM mark_decisions",
    ] {
        let error = fixture.sql(sql).unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::NothingWritten),
            "{sql}"
        );
    }
}

/// 规则每改一次成一个新版，旧版的内容要读得到。本社库和书库里的规则表是同一个样子。
#[test]
fn each_edition_of_a_rule_keeps_its_wording() {
    let fixture = Fixture::new(&[]);
    fixture
        .sql(
            "INSERT INTO rules (id, layer, kind, text, topic, scope, applies_when)
             VALUES ('规', 'book', 'style', '用“的”', '助词', '正文', '叙述')",
        )
        .unwrap();
    fixture
        .sql("UPDATE rules SET text = '用“地”', applies_when = '状语' WHERE id = '规'")
        .unwrap();
    let words: String = fixture.one(
        "SELECT group_concat((content ->> 'text') || (content ->> 'applies_when'), '/')
         FROM (SELECT content FROM record_history WHERE record = '规' ORDER BY seq)",
    );
    assert_eq!(words, "用“的”叙述/用“地”状语");

    let columns = "SELECT group_concat(name || type) FROM pragma_table_info('rules')";
    let library: String = one(fixture.shelf.library(), columns);
    assert_eq!(fixture.one::<String>(columns), library);
}

/// 还在建的书不算有过；建好了才有来历。
#[test]
fn a_book_has_a_history_from_the_day_it_is_ready() {
    let fixture = Fixture::new(&[]);
    let kinds: String = one(
        fixture.shelf.library(),
        "SELECT group_concat(kind || (prev IS NULL)) FROM record_history",
    );
    assert_eq!(kinds, "book1");
}
