use std::{env, fs, path::Path};

/// 页面能叫壳做的全部事情。另要在 `capabilities/main.json` 里逐条放行，不在这里的一律拒绝。
const COMMANDS: &[&str] = &[
    "connect",
    "send",
    "save_copy",
    "pick_file",
    "pick_save",
    "pick_folder",
    "answer_close",
];

fn main() {
    // 开发版的应用标识带上任务号，几个工作区才能同时运行。
    println!("cargo::rerun-if-env-changed=AI7_TASK_ID");
    let task = env::var("AI7_TASK_ID").unwrap_or_default();
    let name = if task.is_empty() { "local" } else { &task };
    println!("cargo::rustc-env=AI7_DEV_NAME={name}");

    // 页面编进程序里。重新构建过页面，壳也要跟着重编，否则窗口里还是旧的。
    println!("cargo::rerun-if-changed=../web/dist");

    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    let attributes = tauri_build::Attributes::new().app_manifest(manifest);
    if let Err(error) = tauri_build::try_build(attributes) {
        println!("cargo::error=壳编译不了，先运行 bash desktop/prepare.sh：{error:#}");
    }
    // 它顺手写下的编辑器提示文件，用不着，也不进仓库。
    let _ = fs::remove_dir_all(Path::new("gen"));
}
