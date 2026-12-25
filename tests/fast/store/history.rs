//! 来历、删除记号和停用的段号，由库自己记，业务代码忘不掉。

use ai7_protocol::error::{ErrorKind, StorageFailed};
use ai7_store::{
    history, not_written,
    queue::{Store, Write},
};
use ai7_text::{Half, Seam, TextRange};
use rusqlite::params;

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

/// 合并时取对方的后续，照 3.5 节的次序：改内容，补抄来历，把版次设成对方的。
/// `history_first` 是把前两步颠倒过来，也不许出错。
fn take(ours: &Fixture, theirs: &Fixture, id: &str, history_first: bool) {
    let reader = theirs.book.read().unwrap();
    let (text, rev): (String, Vec<u8>) = reader
        .query_row("SELECT text, rev FROM paragraphs", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    let (id, steps) = (id.to_owned(), steps(theirs, id));
    ours.book
        .run(move |write| {
            let content = || {
                write.execute(
                    "INSERT INTO paragraphs (id, manuscript, place, text) VALUES (?1, '稿', 0, ?2)
                     ON CONFLICT DO UPDATE SET text = excluded.text",
                    [&id, &text],
                )
            };
            let history = || -> rusqlite::Result<()> {
                for (prev, rev, gone) in &steps {
                    write.execute(
                        "INSERT INTO record_history (record, kind, prev, rev, gone, borrowed)
                         VALUES (?1, 'paragraph', ?2, ?3, ?4, 1) ON CONFLICT DO NOTHING",
                        params![id, prev, rev, gone],
                    )?;
                }
                Ok(())
            };
            if history_first {
                history().map_err(not_written)?;
                content().map_err(not_written)?;
            } else {
                content().map_err(not_written)?;
                history().map_err(not_written)?;
            }
            write
                .execute(
                    "UPDATE paragraphs SET rev = ?2 WHERE id = ?1",
                    params![id, rev],
                )
                .map_err(not_written)?;
            let last = history::last_seq(write).map_err(not_written)?;
            history::note_copy(write, last).map_err(not_written)
        })
        .unwrap();
}

/// 取了对方的后续以后，对方再改一次，仍是后续，不能当成两边都改过。
#[test]
fn what_follows_a_merge_is_still_a_successor() {
    for history_first in [false, true] {
        let theirs = Fixture::new(&["秋夜"]);
        let id = theirs.paragraphs[0].to_string();
        let ours = Fixture::new(&[]);
        let rev = |fixture: &Fixture| -> Vec<u8> { fixture.one("SELECT rev FROM paragraphs") };
        let knows = |fixture: &Fixture, rev: &[u8]| {
            steps(fixture, &id).iter().any(|(_, known, _)| known == rev)
        };
        // 对方先走一步，再走两步，每次都取过来。
        for texts in [&["甲"][..], &["乙", "丙"]] {
            for text in texts {
                theirs
                    .sql(&format!("UPDATE paragraphs SET text = '{text}'"))
                    .unwrap();
            }
            take(&ours, &theirs, &id, history_first);
            assert_eq!(rev(&ours), rev(&theirs));
        }
        theirs.sql("UPDATE paragraphs SET text = '丁'").unwrap();
        assert!(knows(&theirs, &rev(&ours)) && !knows(&ours, &rev(&theirs)));
        take(&ours, &theirs, &id, history_first);

        // 反过来也一样：接着在这边改，那边看得出是后续。
        ours.sql("UPDATE paragraphs SET text = '戊'").unwrap();
        assert!(knows(&ours, &rev(&theirs)) && !knows(&theirs, &rev(&ours)));
    }
}

/// 取了对方的删除也一样：记号上的版次设成对方的，对方再加回来仍是后续。
#[test]
fn a_deletion_taken_over_can_be_followed_too() {
    let theirs = Fixture::new(&["秋夜"]);
    let id = theirs.paragraphs[0].to_string();
    let ours = Fixture::new(&[]);
    take(&ours, &theirs, &id, false);
    let back = "INSERT INTO paragraphs (id, manuscript, place, text)
                SELECT id, manuscript, place, text FROM retired_paragraphs";
    theirs
        .sql(&format!(
            "DELETE FROM paragraphs; {back}; DELETE FROM paragraphs;"
        ))
        .unwrap();
    let buried = "SELECT rev FROM tombstones";
    let rev: Vec<u8> = theirs.one(buried);
    let (history, set) = (steps(&theirs, &id), rev.clone());
    ours.book
        .run(move |write| {
            write
                .execute("DELETE FROM paragraphs", [])
                .map_err(not_written)?;
            for (prev, rev, gone) in &history {
                write
                    .execute(
                        "INSERT INTO record_history (record, kind, prev, rev, gone, borrowed)
                         VALUES (?1, 'paragraph', ?2, ?3, ?4, 1) ON CONFLICT DO NOTHING",
                        params![id, prev, rev, gone],
                    )
                    .map_err(not_written)?;
            }
            write
                .execute("UPDATE tombstones SET rev = ?1", [&set])
                .map(drop)
                .map_err(not_written)
        })
        .unwrap();
    // 两边都从这个记号加回来，版次相同。
    for side in [&ours, &theirs] {
        assert_eq!(side.one::<Vec<u8>>(buried), rev);
        side.sql(back).unwrap();
    }
    let now = "SELECT rev FROM paragraphs";
    assert_eq!(ours.one::<Vec<u8>>(now), theirs.one::<Vec<u8>>(now));
}

/// 删掉导错的稿次要留记号，不然合并时对方的那一份会把它带回来。
#[test]
fn a_deleted_round_leaves_a_mark() {
    let fixture = Fixture::new(&["秋夜"]);
    fixture
        .sql(
            "INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
                 VALUES ('版', '稿', 'round', '', 2, 1);
             INSERT INTO sources (id, original, name) VALUES ('件', x'00', '自拟.docx');
             INSERT INTO rounds (id, manuscript, number, source, content)
                 VALUES ('次', '稿', 1, '件', '版');
             UPDATE rounds SET number = 2;",
        )
        .unwrap();
    let rev: Vec<u8> = fixture.one("SELECT rev FROM rounds");
    fixture.sql("DELETE FROM rounds").unwrap();
    let found = steps(&fixture, "次");
    assert_eq!(found.len(), 3, "加、改号、删");
    assert_eq!((&found[2].0, found[2].2), (&Some(rev), true));
    let mark: Vec<u8> = fixture.one("SELECT rev FROM tombstones WHERE record = '次'");
    assert_eq!(mark, found[2].1);
}

/// 旧库的接缝没有位置：可以留着看，不能撤销。
#[test]
fn a_seam_without_a_position_cannot_be_undone() {
    let fixture = Fixture::new(&[]);
    let seam = |source: &str| {
        fixture.sql(&format!(
            "INSERT INTO seams (id, manuscript, kind, source, kept_paragraph, other_paragraph)
             VALUES ('{source}', '稿', 'merge', '{source}', '甲', '乙')"
        ))
    };
    seam("edit").unwrap_err();
    seam("legacy").unwrap();
    fixture
        .sql("UPDATE seams SET undone_at = unixepoch()")
        .unwrap_err();
}

#[test]
fn append_only_tables_refuse_to_be_rewritten() {
    let fixture = Fixture::new(&["秋夜"]);
    fixture
        .sql(
            "INSERT INTO mark_decisions (id, mark, decision) VALUES ('一', '标记', '采纳');
             INSERT INTO mark_replies (id, mark, author, body) VALUES ('二', '标记', '编辑', '好')",
        )
        .unwrap();
    for sql in [
        "UPDATE record_history SET prev = NULL",
        "DELETE FROM record_history",
        "UPDATE mark_decisions SET decision = '不采纳'",
        "DELETE FROM mark_decisions",
        "UPDATE mark_replies SET body = ''",
        "DELETE FROM mark_replies",
    ] {
        let error = fixture.sql(sql).unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::NothingWritten),
            "{sql}"
        );
    }
}

/// 把稿件里的字依次改成这几样。
fn revise(fixture: &Fixture, texts: &[&str]) {
    for text in texts {
        let sql = format!("UPDATE paragraphs SET text = '{text}'");
        fixture.sql(&sql).unwrap();
    }
}

/// 一小段一小段清完。
fn clean(fixture: &Fixture, rows: u32) {
    let mut after = Some(0);
    while let Some(seq) = after {
        let next =
            move |write: &mut Write<'_>| history::clean(write, seq, rows).map_err(not_written);
        after = fixture.book.run(next).unwrap();
    }
}

fn note(fixture: &Fixture) {
    let last = fixture.one("SELECT max(seq) FROM record_history");
    let note = move |write: &mut Write<'_>| history::note_copy(write, last).map_err(not_written);
    fixture.book.run(note).unwrap();
}

/// 清来历只清副本里不会有的；硬删不该删的，库不答应。一次清几行，结果都一样。
#[test]
fn only_revisions_no_copy_can_hold_are_cleaned() {
    for rows in [1, 2, 1000] {
        let fixture = Fixture::new(&["秋夜"]);
        let id = fixture.paragraphs[0].to_string();
        revise(&fixture, &["甲", "乙"]);
        // 离开过的一份停在“乙”。
        note(&fixture);
        let away: Vec<u8> = fixture.one("SELECT rev FROM paragraphs");
        revise(&fixture, &["丙", "丁"]);
        fixture.sql("DELETE FROM paragraphs").unwrap();
        clean(&fixture, rows);

        let left = steps(&fixture, &id);
        let kept: Vec<_> = left.iter().map(|step| (step.1.clone(), step.2)).collect();
        let gone: Vec<u8> = fixture.one("SELECT rev FROM tombstones");
        assert_eq!(kept, [(away, false), (gone, true)], "一次 {rows} 行");
        clean(&fixture, rows);
        assert_eq!(steps(&fixture, &id).len(), 2, "再清一遍没有可清的");
        for seq in ["min", "max"] {
            let sql = format!(
                "DELETE FROM record_history WHERE seq = (SELECT {seq}(seq) FROM record_history)"
            );
            fixture.sql(&sql).unwrap_err();
        }
    }
}

/// 清前清后，和一份旧副本比，谁新谁旧、是不是都改过，说法不变。
#[test]
fn cleaning_does_not_change_what_a_merge_decides() {
    let ours = Fixture::new(&["秋夜"]);
    let id = ours.paragraphs[0].to_string();
    revise(&ours, &["甲", "乙"]);
    note(&ours);
    let old = Fixture::new(&[]);
    take(&old, &ours, &id, false);
    let rev = |fixture: &Fixture| -> Vec<u8> { fixture.one("SELECT rev FROM paragraphs") };
    let knows = |fixture: &Fixture, rev: &[u8]| {
        steps(fixture, &id).iter().any(|(_, known, _)| known == rev)
    };
    revise(&ours, &["丙", "丁"]);
    let followed = |ours: &Fixture, old: &Fixture| (knows(ours, &rev(old)), knows(old, &rev(ours)));
    for change_there in [false, true] {
        if change_there {
            revise(&old, &["戊"]);
        }
        let before = followed(&ours, &old);
        clean(&ours, 1000);
        clean(&old, 1000);
        assert_eq!(followed(&ours, &old), before);
        assert_eq!(before, (!change_there, false));
    }
}

/// 抄来的、存着内容的，以及合并时选了自己的、后面只跟着抄来的行的，都不清。
#[test]
fn borrowed_rows_and_kept_wording_are_never_cleaned() {
    let fixture = Fixture::new(&["秋夜"]);
    let id = fixture.paragraphs[0].to_string();
    fixture
        .sql(&format!(
            "INSERT INTO record_history (record, kind, rev, borrowed) VALUES
                 ('{id}', 'paragraph', x'01', 1), ('{id}', 'paragraph', x'02', 1);
             INSERT INTO rules (id, layer, kind, text) VALUES ('规', 'book', 'style', '用“的”');
             UPDATE rules SET text = '用“地”';"
        ))
        .unwrap();
    let now: Vec<u8> = fixture.one("SELECT rev FROM paragraphs");
    clean(&fixture, 1000);
    let left = steps(&fixture, &id);
    assert_eq!(left.len(), 3);
    assert_eq!(left[0].1, now, "编辑留下的仍是自己的这一版");
    assert_eq!(steps(&fixture, "规").len(), 2);
    for refused in ["borrowed = 1", "content IS NOT NULL", "borrowed = 0"] {
        let sql = format!("DELETE FROM record_history WHERE {refused}");
        fixture.sql(&sql).unwrap_err();
    }
    // 这边又改了：自己的那一行可以清，抄来的仍留着。
    revise(&fixture, &["甲"]);
    clean(&fixture, 1000);
    let left = steps(&fixture, &id);
    assert_eq!(left.len(), 3);
    assert!(left.iter().all(|step| step.1 != now));
}

/// 给别的段腾位置不算改了这一段；编辑自己挪的仍然算。
#[test]
fn making_room_is_not_a_change_but_a_move_is() {
    let fixture = Fixture::new(&["秋夜", "影的告别"]);
    let id = fixture.paragraphs[1].to_string();
    let rev =
        || -> Vec<u8> { fixture.one(&format!("SELECT rev FROM paragraphs WHERE id = '{id}'")) };
    let before = rev();
    let shift = "UPDATE paragraphs SET place = place + 65536, shifts = shifts + 1";
    fixture.sql(shift).unwrap();
    assert_eq!((steps(&fixture, &id).len(), rev()), (1, before));
    // 腾位置的同时改了字，照样算。
    fixture
        .sql(&format!("{shift}, text = '求乞者' WHERE id = '{id}'"))
        .unwrap();
    fixture
        .sql(&format!(
            "UPDATE paragraphs SET place = 1 WHERE id = '{id}'"
        ))
        .unwrap();
    assert_eq!(steps(&fixture, &id).len(), 3);
    // 停用的段也能让，不留来历。
    fixture
        .sql(&format!(
            "DELETE FROM paragraphs WHERE id = '{id}';
             UPDATE retired_paragraphs SET place = place + 65536;"
        ))
        .unwrap();
    assert_eq!(steps(&fixture, &id).len(), 4);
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

/// 一条记录的来历：每步是不是删掉，再加上现在有没有删除记号。
fn trail(library: &Store, record: &str) -> String {
    one(
        library,
        &format!(
            "SELECT coalesce(group_concat(gone, ''), '') || '/' ||
                 (SELECT count(*) FROM tombstones WHERE record = '{record}')
             FROM (SELECT gone FROM record_history WHERE record = '{record}' ORDER BY seq)"
        ),
    )
}

/// 书删掉只是换个状态，合并时也要看得出删过；恢复了就接着往下记。
#[test]
fn a_book_moved_out_of_the_catalog_counts_as_deleted() {
    let fixture = Fixture::new(&[]);
    let (library, id) = (fixture.shelf.library(), fixture.id.to_string());
    let set = |sql: &'static str| {
        library
            .run(move |write| write.execute_batch(sql).map_err(not_written))
            .unwrap();
    };
    set("UPDATE books SET touched_at = 9");
    assert_eq!(trail(library, &id), "0/0", "打开一下不算改过");
    set("UPDATE books SET number = '自编一号'");
    set("UPDATE books SET state = 'removed'");
    assert_eq!(trail(library, &id), "001/1");
    set("UPDATE books SET state = 'ready'");
    assert_eq!(trail(library, &id), "0010/0");
    let broken: i64 = one(
        library,
        "SELECT count(*) FROM record_history AS one WHERE prev IS NOT
             (SELECT rev FROM record_history WHERE record = one.record AND seq < one.seq
              ORDER BY seq DESC LIMIT 1)",
    );
    assert_eq!(broken, 0, "一步接一步");
    set("UPDATE books SET state = 'removed'");
    set("DELETE FROM books");
    assert_eq!(trail(library, &id), "00101/1", "已经删过，真删时不再记一次");
}

/// 只留本机的设置不参加合并，从备份里拿掉它也不能留下删除记号。
#[test]
fn a_setting_kept_on_this_computer_leaves_no_trace() {
    let fixture = Fixture::new(&[]);
    let library = fixture.shelf.library();
    library
        .run(|write| {
            write
                .execute_batch(
                    "INSERT INTO settings (id, value, local) VALUES ('界面', '1', 1), ('模型', '1', 0);
                     UPDATE settings SET value = '2';
                     DELETE FROM settings;",
                )
                .map_err(not_written)
        })
        .unwrap();
    assert_eq!(trail(library, "界面"), "/0");
    assert_eq!(trail(library, "模型"), "001/1");
}
