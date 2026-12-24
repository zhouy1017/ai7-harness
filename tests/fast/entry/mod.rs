//! 入口本身。

use std::{env, process::Command};

#[test]
fn lists_every_module_the_tasks_mention() {
    ai7_tests::assert_entry_has_all_modules("fast");
}

#[test]
fn refuses_to_start_without_a_task_id() {
    for id in [None, Some("")] {
        let mut command = Command::new(env::current_exe().unwrap());
        command.args(["--exact", "store::placeholder"]);
        match id {
            Some(id) => command.env("AI7_TASK_ID", id),
            None => command.env_remove("AI7_TASK_ID"),
        };
        let output = command.output().unwrap();
        assert!(!output.status.success());
        assert!(output.stdout.is_empty(), "拒绝启动时不该跑任何测试");
        assert!(String::from_utf8_lossy(&output.stderr).contains("AI7_TASK_ID"));
    }
}
