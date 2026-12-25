//! 假客户端。不进正式程序，由测试单独编译，改名成 `claude`、`codex`、`agy` 来用。
//!
//! 照同目录 `script/` 里的吩咐输出，再把自己收到的一切如实写进 `seen/`。

use std::{
    env, fs,
    io::{self, Read, Write},
    process, thread,
    time::Duration,
};

fn main() {
    let home = env::current_exe().unwrap().parent().unwrap().to_owned();
    let script = home.join("script");
    let seen = home.join("seen");
    fs::create_dir_all(&seen).unwrap();

    let list = |items: Vec<String>| items.join("\0");
    fs::write(seen.join("args"), list(env::args().skip(1).collect())).unwrap();
    let environment = env::vars_os()
        .map(|(name, value)| format!("{}={}", name.display(), value.display()))
        .collect();
    fs::write(seen.join("env"), list(environment)).unwrap();
    let here = env::current_dir().unwrap();
    let files = fs::read_dir(&here).unwrap().count();
    fs::write(
        seen.join("directory"),
        format!("{files}\0{}", here.display()),
    )
    .unwrap();

    let then = fs::read_to_string(script.join("then")).unwrap();
    let mut output = io::stdout();
    let words = fs::read(script.join("output")).unwrap();
    if then == "先写后读" {
        output.write_all(&words).unwrap();
        output.flush().unwrap();
    }
    if then != "不读输入" {
        let mut input = Vec::new();
        io::stdin().read_to_end(&mut input).unwrap();
        fs::write(seen.join("stdin"), input).unwrap();
    }
    if then != "先写后读" {
        output.write_all(&words).unwrap();
        output.flush().unwrap();
    }
    match then.as_str() {
        "卡住" => thread::sleep(Duration::from_secs(60)),
        "崩溃" => process::abort(),
        _ => {}
    }
    process::exit(
        fs::read_to_string(script.join("code"))
            .unwrap()
            .parse()
            .unwrap(),
    );
}
