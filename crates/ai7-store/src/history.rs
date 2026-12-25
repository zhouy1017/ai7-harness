//! 来历写到了哪里，和哪些时刻有一份内容离开过这里。
//!
//! 来历由表上的触发器写。这里只管两件事：记下“留副本的时刻”；再靠它认出哪些版次别处不可能见过，清掉。
//! 什么时候记、哪些能清，见 `docs/0.9/srs/interfaces-and-data.md` 第 3.5 节。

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

/// 清一段来历：从 `after` 后面起看 `rows` 行，把别处不会用到的删掉。返回看到了哪一行；没有了，是空的。
///
/// 一次一小段，各放在一次写入里，不让别的写入久等。哪些能删由 `record_history` 的触发器守着，
/// 这里只是挑出它会答应的。
///
/// 备份抄好了、还没有 [`note_copy`] 以前不能清：抄出去的那一份停在哪一版，这时库里还不知道。
/// 所以清理要排在备份后面做，不能和它同时做。
pub fn clean(connection: &Connection, after: i64, rows: u32) -> rusqlite::Result<Option<i64>> {
    let last: Option<i64> = connection.query_row(
        "SELECT max(seq) FROM
             (SELECT seq FROM record_history WHERE seq > ?1 ORDER BY seq LIMIT ?2)",
        [after, rows.into()],
        |row| row.get(0),
    )?;
    if let Some(last) = last {
        connection.execute(CLEAN, [after, last])?;
    }
    Ok(last)
}

/// 条件和触发器 `record_history_stay` 的一样。
const CLEAN: &str = "DELETE FROM record_history AS old
     WHERE seq > ?1 AND seq <= ?2 AND borrowed = 0 AND content IS NULL AND EXISTS (
         SELECT 1 FROM record_history AS later
         WHERE later.record = old.record AND later.seq > old.seq AND later.borrowed = 0
             AND NOT EXISTS (
                 SELECT 1 FROM copy_points WHERE last_seq >= old.seq AND last_seq < later.seq
             )
     )";
