//! 测试用：不开窗口的壳，供浏览器测试使唤（`web/tests/support/shell.ts`）。不进安装包。
//!
//! 除了没有窗口，用的就是正式的 [`Shell`]。标准输入输出上一行一条 JSON：
//!
//! - 收 `{"id":1,"command":"connect"}`，`{"id":2,"command":"send","frame":[…]}`，
//!   `{"id":3,"command":"grant","path":"…","access":"read"}`（编辑选好了这个文件）
//! - 发 `{"id":1,"error":null}`，`{"connection":1,"frame":[…]}`，
//!   `{"id":3,"error":null,"value":{"token":"…","path":"…","access":"read"}}`
//!
//! `headless_shell <日志文件> <服务程序> <给服务的参数...>`。标准输入关上就收尾退出。

use std::{env, io::Write, path::PathBuf, sync::Arc};

use ai7_desktop::{
    limits::Limits,
    shell::{Launch, Shell},
};
use ai7_protocol::message::FileAccess;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
struct Line {
    id: u32,
    #[serde(flatten)]
    command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "snake_case")]
enum Command {
    Connect,
    Send { frame: Vec<u8> },
    Grant { path: PathBuf, access: FileAccess },
}

#[tokio::main]
async fn main() {
    let mut args = env::args_os().skip(1);
    let launch = Launch {
        log: args.next().expect("要写日志文件").into(),
        program: args.next().expect("要写服务程序").into(),
        args: args.collect(),
    };
    let shell = Arc::new(Shell::new(launch, Limits::default()));

    let (lines, mut incoming) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            let line: Line = serde_json::from_str(&line).unwrap();
            if lines.send(line).is_err() {
                break;
            }
        }
    });
    while let Some(Line { id, command }) = incoming.recv().await {
        match command {
            Command::Send { frame } => say(json!({ "id": id, "error": shell.send(&frame).err() })),
            Command::Grant { path, access } => match shell.grant(&path, access) {
                Ok(grant) => say(json!({ "id": id, "error": null, "value": grant })),
                Err(error) => say(json!({ "id": id, "error": error })),
            },
            Command::Connect => {
                let shell = shell.clone();
                tokio::spawn(async move {
                    let to_page = move |frame| say(json!({ "connection": id, "frame": frame }));
                    let error = shell.connect(Arc::new(to_page)).await.err();
                    say(json!({ "id": id, "error": error }));
                });
            }
        }
    }
    shell.close().await;
}

fn say(line: serde_json::Value) {
    // 测试先走了就没有人听了。
    let _ = writeln!(std::io::stdout(), "{line}");
}
