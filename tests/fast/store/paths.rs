//! 路径太长写不成备份时，说的是路径太长，不是盘满了，也不是库坏了。

use std::{fs, ops::ControlFlow, path::Path, sync::Arc};

use ai7_protocol::error::{ErrorKind, PackageRefused, ServiceError};
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    queue::DataDir,
    shelf::Shelf,
};

use super::Fixture;

fn back_up(shelf: &Shelf, to: &Path) -> Result<(), ServiceError> {
    let on = &mut |_| ControlFlow::Continue(());
    backup::write(shelf, Scope::Library, to, IfDamaged::Stop, on).map(drop)
}

fn assert_too_long(done: Result<(), ServiceError>) {
    let error = done.unwrap_err();
    let expected = ErrorKind::PackageRefused(PackageRefused::PathTooLong);
    assert_eq!(error.kind, expected, "{:?}", error.detail);
}

#[test]
fn a_name_too_long_for_the_backup_is_said_so() {
    let fixture = Fixture::new(&["秋夜"]);
    let to = ai7_tests::new_data_dir();
    fs::create_dir_all(&to).unwrap();
    assert_too_long(back_up(
        &fixture.shelf,
        &to.join(format!("{}.zip", "长".repeat(260))),
    ));
    assert_eq!(fs::read_dir(&to).unwrap().count(), 0, "没有留下半个文件");
    // 库是好的，换个名字就成。
    back_up(&fixture.shelf, &to.join("备份.zip")).unwrap();
}

/// 软件放得太深，库自己还打得开，备份用的临时文件却放不下。
#[test]
#[cfg(windows)]
fn a_data_folder_too_deep_to_back_up_is_said_so() {
    let to = ai7_tests::new_data_dir();
    fs::create_dir_all(&to).unwrap();
    let mut deep = ai7_tests::new_data_dir();
    let room = 215 - deep.as_os_str().len();
    deep.push("深".repeat(room));
    let shelf = Shelf::open(Arc::new(DataDir::lock(&deep).unwrap()), |_| Ok(()));
    shelf.library().opened().unwrap();
    assert_too_long(back_up(&shelf, &to.join("备份.zip")));
    assert_eq!(fs::read_dir(&to).unwrap().count(), 0);
    assert!(!deep.join("staging").exists());
    shelf.close(|_| Ok(())).unwrap();
}
