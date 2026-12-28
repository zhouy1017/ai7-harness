//! 从本社库读字表，和简报两种类型之间的来回。

use std::sync::Arc;

use ai7_protocol::{
    message::Area,
    work::standard::{Level, SetBy},
};
use ai7_rules::{
    briefs::Brief,
    tables,
    word_lists::{self, ListVersion, SaveWordList, WordList},
};
use ai7_store::{
    queue::{DataDir, version},
    shelf::Shelf,
};

use super::*;

fn save(shelf: &Shelf, id: &str, builtin: Option<&str>, enabled: bool, entries: Vec<Entry>) {
    let list = WordList {
        id: id.to_owned(),
        kind: tables::HOUSE_WORDS.to_owned(),
        name: "自拟".to_owned(),
        builtin: builtin.map(str::to_owned),
        enabled,
    };
    let versions = if entries.is_empty() {
        Vec::new()
    } else {
        vec![ListVersion {
            id: format!("{id}-1"),
            name: "第 1 版".to_owned(),
            source: Default::default(),
            at: None,
            entries,
        }]
    };
    shelf
        .library()
        .run(move |write| {
            let base = version(write, None, Area::Rules)?;
            word_lists::save(
                write,
                &SaveWordList {
                    base,
                    list: list.clone(),
                    versions: versions.clone(),
                },
            )
        })
        .unwrap();
}

#[test]
fn a_disabled_list_is_not_checked_with_and_the_built_in_one_can_be_switched_off() {
    let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir, |_| Ok(()));
    let loaded = || {
        let mut library = shelf.library().read().unwrap();
        let tables = tables::load(&mut library).unwrap();
        tables.into_iter().map(|one| one.id).collect::<Vec<_>>()
    };
    assert_eq!(loaded(), [tables::BUILTIN_CHARACTERS]);
    save(&shelf, "开着", None, true, vec![entry("盯住", &[])]);
    save(&shelf, "停了", None, false, vec![entry("也盯", &[])]);
    assert_eq!(loaded(), ["开着", tables::BUILTIN_CHARACTERS]);
    save(
        &shelf,
        "自带",
        Some(tables::BUILTIN_CHARACTERS),
        false,
        Vec::new(),
    );
    assert_eq!(loaded(), ["开着"]);
    assert_eq!(tables::builtin_characters().entries.len(), 8105);
}

#[test]
fn only_the_table_whose_licence_is_known_ships_with_the_program() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../assets/wordlists");
    let found = fs::read_dir(&dir).unwrap();
    let mut names: Vec<_> = found
        .map(|one| one.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["LICENSE-Unicode.txt", "README.md", "tgh-2013.json"]);
    // 另外三张为什么没有放，说明里逐张写着。
    let readme = fs::read_to_string(dir.join("README.md")).unwrap();
    for table in ["附表 1", "GF 1001-2001", "《现代汉语常用词表（第 2 版）》"] {
        let row = readme
            .lines()
            .find(|one| one.starts_with('|') && one.contains(table));
        assert!(row.is_some_and(|one| one.contains("没有")), "{table}");
    }
}

#[test]
fn a_brief_goes_to_work_and_back_without_losing_what_came_from_the_old_library() {
    let mut kept = Brief {
        period: Some("民国初年".to_owned()),
        recorded_at: Some(7),
        ..Brief::default()
    };
    kept.more.insert("规范程度".to_owned(), "原貌保留".into());
    kept.more
        .insert("people".to_owned(), serde_json::json!([{ "name": "自拟" }]));
    let mut work = kept.to_work();
    assert_eq!(work.story_period.as_deref(), Some("民国初年"));
    let old = work.standard.as_ref().expect("编辑在旧版里选过");
    assert_eq!(
        (old.book.level, old.book.set_by),
        (Level::Original, SetBy::Editor)
    );
    work.written_period = Some("一九二〇年代".to_owned());
    work.standard = Some(standard(Level::Light));
    let back = kept.with_work(&work);
    assert_eq!(back.more["people"], kept.more["people"]);
    assert_eq!(back.to_work(), work);
}
