use std::sync::Arc;

use ai7_protocol::ops::versions::VersionSide;
use ai7_store::{queue::DataDir, shelf::Shelf};

use super::*;
use crate::books;

/// 每个查询都走索引。`json_each` 展开的是参数，不是表；数最后一条处置只看末尾一行。
#[test]
fn no_query_scans_a_whole_table() {
    let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir, |_| Ok(()));
    let manuscript = books::create(&shelf, "自拟", &[]).unwrap();
    let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
    let store = shelf.book(book);
    let reader = store.read().unwrap();
    let queries = [
        QUERIES,
        compare::QUERIES,
        removal::QUERIES,
        restore::QUERIES,
        returning::QUERIES,
        rewrite::QUERIES,
        settling::QUERIES,
    ];
    for sql in queries.concat() {
        let mut query = reader
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        let mut rows = query.raw_query();
        while let Some(row) = rows.next().unwrap() {
            let step: String = row.get(3).unwrap();
            let fine = !step.starts_with("SCAN") || step.starts_with("SCAN CONSTANT ROW");
            assert!(fine && !step.contains("AUTOMATIC"), "{step}\n{sql}");
        }
    }
}

/// 翻后面的页、点开别的章，用的是已经对好的那一份；稿件一改，或者换了要比的两边，就重新对。
#[test]
fn pages_of_a_comparison_share_one_reading() {
    let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir, |_| Ok(()));
    let texts = ["秋夜。".to_owned(), "春风。".to_owned()];
    let manuscript = books::create(&shelf, "自拟", &texts).unwrap();
    let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
    let store = shelf.book(book);
    let save = move |write: &mut Write<'_>| {
        let asked = SaveVersion {
            manuscript,
            base: version(write, None, Area::Versions)?,
            text: version(write, None, Area::Text)?,
            version: VersionId::random(),
            name: "甲".into(),
            note: None,
        };
        save_named(write, &asked).map(|()| VersionSide::Version {
            version: asked.version,
        })
    };
    let old = store.run(save).unwrap();
    let read = |old, new| {
        let reader = store.read().unwrap();
        compare::compared(&reader, manuscript, old, new).unwrap()
    };
    let now = VersionSide::Now;
    let first = read(old, now);
    assert!(Arc::ptr_eq(&first, &read(old, now)));
    assert!(!Arc::ptr_eq(&first, &read(now, old)));

    let first = read(old, now);
    let gone = paragraphs::all(&store.read().unwrap(), manuscript).unwrap()[1].id;
    store
        .run(move |write| {
            let change = paragraphs::ChangeParagraphs {
                manuscript,
                base: version(write, None, Area::Text)?,
                changes: vec![paragraphs::ParagraphChange::Remove(gone)],
            };
            paragraphs::change(write, &change)
        })
        .unwrap();
    assert!(!Arc::ptr_eq(&first, &read(old, now)));
}
