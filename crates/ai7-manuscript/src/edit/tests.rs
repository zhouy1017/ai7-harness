//! 只放要看包里面东西的。各种编辑、撤销和随机序列在 `tests/fast/edit/`，那里连着标记一起测。

use std::sync::Arc;

use ai7_protocol::ids::{BookId, ManuscriptId};
use ai7_store::{queue::DataDir, shelf::Shelf};

use super::QUERIES;
use crate::books::{self, BookInfo, NewBook};

/// 撤销和刷新在长稿上也要快：每个查询都走索引。全书查找和目录本来就要走一遍，走的也是排好先后的索引。
#[test]
fn no_query_scans_a_whole_table() {
    let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir, |_| Ok(()));
    let id = BookId::random();
    let new = NewBook {
        info: BookInfo {
            id,
            title: "自拟".into(),
            number: None,
            series: None,
            volume: None,
            stage: None,
        },
        manuscript: ManuscriptId::random(),
        paragraphs: &[],
        original: None,
    };
    books::create_with(&shelf, &new, |_| Ok(())).unwrap();
    let book = shelf.book(id);
    let reader = book.read().unwrap();
    for sql in QUERIES.concat() {
        let mut query = reader
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        for at in 1..=query.parameter_count() {
            query.raw_bind_parameter(at, 1).unwrap();
        }
        let mut rows = query.raw_query();
        while let Some(row) = rows.next().unwrap() {
            let step: String = row.get(3).unwrap();
            assert!(!step.starts_with("SCAN edit"), "{step}\n{sql}");
            assert!(!step.starts_with("SCAN paragraphs"), "{step}\n{sql}");
            assert!(!step.contains("AUTOMATIC"), "{step}\n{sql}");
            assert!(
                !step.contains("TEMP B-TREE") || sql.contains("LIMIT 1"),
                "{step}\n{sql}"
            );
        }
    }
}
