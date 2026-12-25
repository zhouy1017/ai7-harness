//! 写连接的落盘设置。排队、分批和检查点由 T-100 补。

use ai7_store::queue::DataDir;

/// 从写入用的同一条连接读回。没有做断电实测，这里只证明设置生效。
#[test]
fn the_writer_asks_for_a_full_flush() {
    let dir = DataDir::lock(&ai7_tests::new_data_dir()).unwrap();
    // 第二次是关掉以后重新打开：这几项不存在库里，每条连接都要重设。
    for _ in 0..2 {
        let mut writer = dir.open_writer().unwrap();
        for (setting, expected) in [
            ("synchronous", 2),
            ("fullfsync", 1),
            ("checkpoint_fullfsync", 1),
        ] {
            let found: i64 = writer
                .transaction(|write| {
                    let read = write.query_row(&format!("PRAGMA {setting}"), [], |row| row.get(0));
                    Ok(read.unwrap())
                })
                .unwrap();
            assert_eq!(found, expected, "{setting}");
        }
    }
}
