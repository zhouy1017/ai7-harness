//! 大库导入时界面一直看得到在动：抄库和写书中间问“还要不要做”的间隔就是进度最长停多久。

use std::{
    cell::Cell,
    time::{Duration, Instant},
};

use ai7_legacy_import::core::{import_watched, preview_watched};
use ai7_store::{queue::DataDir, shelf::Shelf};
use rusqlite::Connection;

use super::client::old_library;

/// 要求是进度至少每秒动一次。服务每 250 毫秒报一次，所以两次问之间最多再隔 750 毫秒。
/// 调试构建慢几倍，只挡住整段没有声音。
const LONGEST: Duration = Duration::from_millis(if cfg!(debug_assertions) { 2_000 } else { 750 });
/// 往一本书里添这么多自拟的段落，约 60 万字。
///
/// 一本书的段落一次插进去，中间插不上话（在 `ai7-manuscript` 里）：2026-12-25 在 Windows 上量到
/// 优化构建 5 万段时最长停约 1.2 秒。
const PARAGRAPHS: u32 = 20_000;

#[test]
fn a_large_book_is_never_silent_for_long() {
    let old = old_library("0.8.2");
    let db = Connection::open(old.join("store/ai7.sqlite")).unwrap();
    db.execute_batch(&format!(
        "PRAGMA foreign_keys = OFF;
         CREATE TEMP TABLE more AS
             WITH RECURSIVE n (x) AS (VALUES (1) UNION ALL SELECT x + 1 FROM n LIMIT {PARAGRAPHS})
             SELECT printf('00000000-0000-4000-8000-%012d', x) AS id, x FROM n;
         INSERT INTO manuscript_blocks (block_id, manuscript_id, created_revision_id)
             SELECT more.id, one.manuscript_id, one.created_revision_id
             FROM more, (SELECT * FROM manuscript_blocks LIMIT 1) one;
         INSERT INTO working_blocks
             (branch_id, block_id, order_key, kind, text, digest, grapheme_length)
             SELECT b.branch_id, more.id, 1000000000 + more.x, 'paragraph',
                    '自拟的一段话，写的是秋夜里的灯和窗外的雨声，没有别的意思。', printf('%064d', 0), 30
             FROM more, (SELECT branch_id FROM working_blocks w JOIN manuscript_blocks m USING (block_id)
                         WHERE m.manuscript_id = (SELECT manuscript_id FROM manuscript_blocks LIMIT 1)
                         LIMIT 1) b;"
    ))
    .unwrap();
    drop(db);

    let dir = std::sync::Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
    let shelf = Shelf::open(dir, |_| Ok(()));
    shelf.library().opened().unwrap();

    let last = Cell::new(Instant::now());
    let longest = Cell::new(Duration::ZERO);
    let alive = || {
        longest.set(longest.get().max(last.get().elapsed()));
        last.set(Instant::now());
        true
    };
    preview_watched(&shelf, &old, &alive).unwrap();
    alive();
    println!("预览最长停 {:?}", longest.get());
    assert!(longest.get() < LONGEST, "预览停了 {:?}", longest.get());

    longest.set(Duration::ZERO);
    last.set(Instant::now());
    let began = Instant::now();
    import_watched(&shelf, &old, &mut |_| true, &alive).unwrap();
    alive();
    println!("导入共 {:?}，最长停 {:?}", began.elapsed(), longest.get());
    assert!(longest.get() < LONGEST, "导入停了 {:?}", longest.get());
    shelf.close(|_| Ok(())).unwrap();
}
