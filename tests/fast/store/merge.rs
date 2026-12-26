//! 合并时哪些列不算内容。整套合并在 `tests/fast/restore/`。

use ai7_store::backup::Scope;

use crate::restore::{BOOKS, Machine};

/// 两台电脑各自把书名改成了一样的，只有“第几稿”不同：那是数出来的，不拿它去问编辑。
#[test]
fn a_different_round_is_not_a_conflict() {
    let here = Machine::with_two_books();
    let there = here.copy();
    let name = |machine: &Machine, title: &str, round: u32| {
        machine.catalog(&format!(
            "UPDATE books SET title = '{title}', round = {round} WHERE id = '{}'",
            BOOKS[0]
        ));
    };
    name(&here, "秋夜（修订）", 1);
    // 多改一次，两边的版次才不同，才会去比内容。
    name(&there, "改到一半", 2);
    name(&there, "秋夜（修订）", 2);
    let package = there.backup(Scope::Library);
    let conflicts = here.preview(&package).conflicts(None).items;
    assert_eq!(conflicts, []);

    // 书名真的不同，还是要问。
    name(&there, "秋夜（另改）", 2);
    let package = there.backup(Scope::Library);
    assert_eq!(here.preview(&package).preview.conflicts, 1);
}
