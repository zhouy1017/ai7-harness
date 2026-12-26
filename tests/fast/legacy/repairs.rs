//! 旧版导入的几处修补（T-222）：断了的链接、读不出的原件地址、预览不许诺空类、后来改过的旧库。

use std::fs;

use ai7_legacy_import::core::{import, preview};

use super::{
    import::{Shelved, files, old_folder},
    open,
    rework::{imported, link, note, tamper},
};

/// 挪到别处、原处留链接，再把挪走的藏起来（像盘没插）：停下说清是哪里；接回去能导全。
#[test]
fn a_broken_link_stops_the_import_and_nothing_is_missing_afterwards() {
    // 整个目录、库所在的目录、原件目录、原件目录深处。
    let places = [
        ("", "选中的文件夹"),
        ("store", "store"),
        ("objects", "objects"),
        ("objects/sha256", "objects/sha256"),
    ];
    for (place, named) in places {
        let folder = old_folder("0.8.2");
        let drive = ai7_tests::new_data_dir();
        let (moved, unplugged) = (drive.join("moved"), drive.join("unplugged"));
        let at = if place.is_empty() {
            folder.clone()
        } else {
            folder.join(place)
        };
        fs::rename(&at, &moved).unwrap();
        link(&at, &moved);
        fs::rename(&moved, &unplugged).unwrap();

        let new = Shelved::new();
        let empty = new.contents();
        for error in [
            import(&new.shelf, &folder).unwrap_err(),
            preview(&new.shelf, &folder).unwrap_err(),
        ] {
            assert_eq!(error.code, "LEGACY_BROKEN_LINK", "{place}: {error:?}");
            assert!(error.reason.contains(named), "{place}: {error:?}");
        }
        assert_eq!(new.contents(), empty, "{place}");
        assert!(!new.data.join("legacy").exists(), "{place}");

        fs::rename(&unplugged, &moved).unwrap();
        let report = import(&new.shelf, &folder).unwrap_or_else(|e| panic!("{place}: {e:?}"));
        let sources = report.category("source_versions", "core").unwrap();
        assert_eq!(sources.imported, sources.total, "{place}: {sources:?}");
        assert_eq!(new.books().len(), 4, "{place}");
    }
}

/// 一条原件地址坏了：别的原件照样带过来，原件放在链接后面时也一样。
#[test]
fn an_unreadable_address_costs_only_its_own_original() {
    let long = format!("'sha256/{}'", "x".repeat(300));
    // 地址，和原件目录是不是在链接后面：链接后面的文件要先从库里问出地址才抄得到。
    let cases = [
        // 不是合法的文字。
        ("CAST(x'ff' AS TEXT)", false),
        // 链接后面的几例：产品按地址排序读，坏地址要排在所有正常地址前面，才看得出后面的受没受连累。
        ("CAST(x'21ff' AS TEXT)", true),
        // 指着一个目录。
        ("'sha256'", true),
        // 不能用的文件名。
        ("'sha256/a*b?'", false),
        ("CAST(x'610062' AS TEXT)", false),
        (long.as_str(), false),
    ];
    for (address, linked) in cases {
        let folder = old_folder("0.8.2");
        let db = open(&folder);
        let (digest, used): (String, u32) = db
            .query_row(
                "SELECT object_digest, (SELECT count(*) FROM source_versions s
                         WHERE s.object_digest = c.object_digest)
                     FROM content_objects c
                     WHERE object_digest IN (SELECT object_digest FROM source_versions)
                     ORDER BY rowid LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        drop(db);
        tamper(
            &folder,
            &format!(
                "UPDATE content_objects SET relative_key = {address}
                     WHERE object_digest = '{digest}'"
            ),
        );
        if linked {
            let first: String = open(&folder)
                .query_row(
                    "SELECT object_digest FROM content_objects ORDER BY relative_key LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(first, digest, "{address}");
            let moved = ai7_tests::new_data_dir().join("moved");
            fs::rename(folder.join("objects"), &moved).unwrap();
            link(&folder.join("objects"), &moved);
        }
        let new = Shelved::new();
        let report =
            import(&new.shelf, &folder).unwrap_or_else(|e| panic!("{address} {linked}: {e:?}"));
        let sources = report.category("source_versions", "core").unwrap();
        assert_eq!(
            (sources.imported, sources.unmapped.values().sum::<u64>()),
            (sources.total - u64::from(used), u64::from(used)),
            "{address} {linked}: {sources:?}"
        );
        assert_eq!(new.books().len(), 4);
    }
}

#[test]
fn the_preview_lists_only_what_will_actually_come() {
    let builtin = "(SELECT table_id FROM standard_tables WHERE origin = 'preinstalled')";
    let unedited =
        format!("DELETE FROM standard_table_versions WHERE ordinal > 1 AND table_id IN {builtin}");
    let enabled = "UPDATE standard_tables SET enabled = 1";
    let edited = format!(
        "INSERT INTO standard_table_versions SELECT 'edited-version', table_id, 2,
             {rest} FROM standard_table_versions WHERE table_id IN {builtin} LIMIT 1",
        rest = columns_after_ordinal()
    );
    // 改动，和自带字表会不会带。
    let cases = [
        (String::new(), true),
        (format!("{unedited}; {enabled}"), false),
        (unedited.clone(), true),
        (format!("{unedited}; {enabled}; {edited}"), true),
    ];
    let new = Shelved::new();
    for (change, carried) in cases {
        let folder = old_folder("0.8.2");
        if !change.is_empty() {
            tamper(&folder, &change);
        }
        let shown = preview(&new.shelf, &folder).unwrap();
        let coming = |table: &str| shown.coming.iter().any(|line| line.table == table);
        let builtin_coming = shown
            .coming
            .iter()
            .any(|line| line.table == "standard_tables" && line.what.contains("启停"));
        let why = |table: &str| {
            shown
                .staying
                .iter()
                .filter(|line| line.table == table)
                .map(|line| line.what.as_str())
                .collect::<Vec<_>>()
        };
        assert_eq!(builtin_coming, carried, "{change}");
        assert_eq!(
            why("standard_tables")
                .iter()
                .any(|what| what.contains("没改过也没停用")),
            !carried,
            "{change}"
        );
        assert!(!coming("word_revision_sources"));
        assert!(why("word_revision_sources")[0].contains("只在原件里"));
        // 要读正文才知道的照旧列。
        assert!(coming("manuscript_entry_positions"));
    }
}

/// `standard_table_versions` 里序号后面的那些列名。
fn columns_after_ordinal() -> String {
    let db = open(&old_folder("0.8.2"));
    let names: Vec<String> = db
        .prepare("SELECT name FROM pragma_table_info('standard_table_versions') WHERE cid > 2")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    names.join(", ")
}

/// 新库已经有别的书，这次只多一本空书：不列“稿件 0 部”“标记 0 条”。
#[test]
fn the_preview_has_no_line_that_counts_nothing() {
    let folder = old_folder("0.8.2");
    let (new, _) = imported(&folder);
    let db = open(&folder);
    let names: Vec<String> = db
        .prepare("SELECT name FROM pragma_table_info('books')")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    drop(db);
    let values: Vec<&str> = names
        .iter()
        .map(|name| match name.as_str() {
            "book_id" => "'cccccccc-0000-4000-8000-000000000003'",
            "internal_number" => "NULL",
            "stable_identity" => "'x-3'",
            name => name,
        })
        .collect();
    tamper(
        &folder,
        &format!(
            "INSERT INTO books ({}) SELECT {} FROM books LIMIT 1",
            names.join(", "),
            values.join(", ")
        ),
    );
    let shown = preview(&new.shelf, &folder).unwrap();
    assert_eq!((shown.books, shown.manuscripts, shown.marks), (1, 0, 0));
    assert!(
        shown.coming.iter().all(|line| line.count != Some(0)),
        "{:?}",
        shown.coming
    );
    assert!(shown.coming.iter().any(|line| line.table == "books"));
}

/// 旧版后来只改了文字，条数没变：说一声，新库不动。
#[test]
fn text_changed_in_the_old_library_since_the_last_import_is_told() {
    const SAID: &str = "旧版后来的改动不会带过来";
    let folder = old_folder("0.8.2");
    let (new, first) = imported(&folder);
    assert_eq!(note(&first, SAID), 0);
    assert_eq!(note(&import(&new.shelf, &folder).unwrap(), SAID), 0);
    let contents = new.contents();
    tamper(&folder, "UPDATE working_blocks SET text = text || '改'");
    let before = files(&folder);
    let again = import(&new.shelf, &folder).unwrap();
    assert_eq!(note(&again, SAID), 1);
    assert_eq!(again.categories, first.categories);
    assert_eq!(new.contents(), contents);
    assert_eq!(files(&folder), before);
}
