//! 备份的慢用例：每一步都真的杀一次，包里每个字节都改一次。代码和快集共用。

#[path = "../../fast/backup/kill.rs"]
mod kill;

use std::{fs, ops::ControlFlow, sync::Arc};

use ai7_protocol::error::ErrorKind;
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    queue::DataDir,
    shelf::Shelf,
};

#[test]
fn killed_at_every_step() {
    for at in [
        "Snapshot",
        "Copied { done: 1, total: 2 }",
        "Packed { done: 0, total: 2 }",
        "Packed { done: 2, total: 2 }",
        "Checked { done: 0, total: 2 }",
        "Checked { done: 2, total: 2 }",
    ] {
        kill::killed(at);
    }
}

#[test]
fn every_changed_byte_fails_the_check() {
    let dir = ai7_tests::new_data_dir();
    let shelf = Shelf::open(Arc::new(DataDir::lock(&dir.join("data")).unwrap()), |_| {
        Ok(())
    });
    let package = dir.join("包");
    let go = &mut |_| ControlFlow::Continue(());
    backup::write(&shelf, Scope::Library, &package, IfDamaged::Stop, go).unwrap();
    let good = fs::read(&package).unwrap();
    for at in 0..good.len() {
        let mut bad = good.clone();
        bad[at] ^= 1;
        fs::write(&package, bad).unwrap();
        let error = backup::verify(&package, go).expect_err(&format!("改了第 {at} 个字节"));
        assert!(
            matches!(error.kind, ErrorKind::StorageFailed(_)),
            "{error:?}"
        );
    }
}
