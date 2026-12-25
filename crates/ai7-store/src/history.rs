//! 来历写到了哪里，和哪些时刻有一份内容离开过这里。
//!
//! 来历由表上的触发器写。这里只管记“留副本的时刻”：以后清理来历时，靠它知道哪些版次别处可能见过。
//! 怎么清、什么时候记，见 `docs/0.9/srs/interfaces-and-data.md` 第 3.5 节。

use rusqlite::Connection;

/// 来历现在写到第几行。要和抄出去的内容取自同一个读事务。
pub fn last_seq(connection: &Connection) -> rusqlite::Result<i64> {
    connection.query_row(
        "SELECT coalesce(max(seq), 0) FROM record_history",
        [],
        |row| row.get(0),
    )
}

/// 记下：来历写到 `last_seq` 时，有一份内容离开了这里。
///
/// 原库和抄出去的那一份都要记，而且要在副本能用以前记。同一处记两次等于一次。
pub fn note_copy(connection: &Connection, last_seq: i64) -> rusqlite::Result<()> {
    connection
        .execute(
            "INSERT INTO copy_points (last_seq) VALUES (?1) ON CONFLICT DO NOTHING",
            [last_seq],
        )
        .map(drop)
}
