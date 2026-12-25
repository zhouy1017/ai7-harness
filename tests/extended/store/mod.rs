//! 存储的断点：每一步都真的杀一次，每一个同步前后都断一次电。代码和快集共用。

#[path = "../../fast/store/kill.rs"]
mod kill;
#[path = "../../fast/store/lossy.rs"]
mod lossy;

/// 迁移的每一步。`Applied` 是脚本执行完还没提交。
const MIGRATION: [&str; 6] = [
    "Copying",
    "CopyWritten",
    "CopyKept",
    "Applied",
    "Checked",
    "Committed",
];
/// 建书的每一步，加上内容写到一半。
const MAKING: [&str; 6] = [
    "filling",
    "Registered",
    "BookWritten",
    "OriginalPlaced",
    "BookPlaced",
    "Published",
];
/// 补投：对方做到一半；第一件对方已经提交、来源还没标记；全送完了。
const RELAY: [&str; 3] = ["applying 1", "applying 2", "delivered"];
/// 写队列：同一批第二个做到一半；已经提交、还没回话。
const QUEUE: [&str; 2] = ["second", "answering"];
/// 换全部：标记写稳、两件各自挪走和到位、标记拿掉。换一本只有一件。
const REPLACING: [(&str, &str); 10] = [
    ("all", "Marked"),
    ("all", "Out(0)"),
    ("all", "In(0)"),
    ("all", "Out(1)"),
    ("all", "In(1)"),
    ("all", "Done"),
    ("book", "Marked"),
    ("book", "Out(0)"),
    ("book", "In(0)"),
    ("book", "Done"),
];

#[test]
fn a_migration_can_be_killed_at_any_step() {
    MIGRATION.into_iter().for_each(kill::migration_killed);
}

#[test]
fn making_a_book_can_be_killed_at_any_step() {
    MAKING.into_iter().for_each(kill::making_killed);
}

#[test]
fn replacing_the_stores_can_be_killed_at_any_step() {
    for (what, at) in REPLACING {
        kill::replacing_killed(what, at);
    }
}

#[test]
fn a_relay_can_be_killed_at_any_step() {
    RELAY.into_iter().for_each(kill::relay_killed);
}

#[test]
fn a_batch_can_be_killed_at_any_step() {
    QUEUE.into_iter().for_each(kill::queue_killed);
}

#[test]
fn the_power_can_go_at_any_sync() {
    lossy::survives(60);
}
