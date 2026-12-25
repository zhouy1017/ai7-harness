use std::sync::Arc;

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
