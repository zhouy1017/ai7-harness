//! 入口本身。

#[test]
fn lists_every_module_the_tasks_mention() {
    ai7_tests::assert_entry_has_all_modules("extended");
}
