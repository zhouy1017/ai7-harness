//! 假客户端。不进正式程序，由测试单独编译，改名成 `claude`、`codex`、`agy` 来用。
//!
//! 照同目录 `script/` 里的吩咐输出，再把自己收到的一切如实写进 `seen/`。
//! 版本、帮助、登录状态这几句短话，各照 `script/short/<参数>/` 里的吩咐答。

use std::{
    env, fs,
    io::{self, Read, Write},
    path::Path,
    process::{self, Command},
    thread,
    time::Duration,
};

const GRANDCHILD: &str = "孙进程";

fn main() {
    let home = env::current_exe().unwrap().parent().unwrap().to_owned();
    let script = home.join("script");
    let seen = home.join("seen");
    let arguments: Vec<String> = env::args().skip(1).collect();
    if arguments == [GRANDCHILD] {
        thread::sleep(Duration::from_secs(60));
        return;
    }
    fs::create_dir_all(&seen).unwrap();

    let list = |items: Vec<String>| items.join("\0");
    let environment: Vec<String> = env::vars_os()
        .map(|(name, value)| format!("{}={}", name.display(), value.display()))
        .collect();
    // 真正调用时的参数比这多得多。
    if arguments.len() <= 2 {
        let asked = arguments.join(" ");
        let mut all = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(seen.join("asked"))
            .unwrap();
        writeln!(all, "{asked}").unwrap();
        fs::write(seen.join(format!("env {asked}")), list(environment)).unwrap();
        answer_shortly(&script.join("short").join(asked), &seen);
    }
    fs::write(seen.join("args"), list(arguments)).unwrap();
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
    then_what(&then, &seen);
    process::exit(number(&script.join("code")));
}

/// 没吩咐过怎么答的，当作不认得这条命令。
fn answer_shortly(script: &Path, seen: &Path) -> ! {
    if !script.exists() {
        process::exit(64);
    }
    let words = |name: &str| fs::read(script.join(name)).unwrap_or_default();
    io::stdout().write_all(&words("output")).unwrap();
    io::stderr().write_all(&words("aside")).unwrap();
    then_what(&String::from_utf8(words("then")).unwrap(), seen);
    process::exit(number(&script.join("code")));
}

fn then_what(then: &str, seen: &Path) {
    if then.contains(GRANDCHILD) {
        // 它接着占住同一个输出和同一个工作目录。
        let child = Command::new(env::current_exe().unwrap())
            .arg(GRANDCHILD)
            .spawn()
            .unwrap();
        let ids = format!("{} {}", process::id(), child.id());
        fs::write(seen.join("ids.part"), ids).unwrap();
        fs::rename(seen.join("ids.part"), seen.join("ids")).unwrap();
    }
    if then == "留下孙进程" {
        // 等测试拿住了它们再走。
        while !seen.join("held").exists() {
            thread::sleep(Duration::from_millis(5));
        }
    }
    if then.contains("卡住") {
        thread::sleep(Duration::from_secs(60));
    }
    if then == "崩溃" {
        process::abort();
    }
}

fn number(file: &Path) -> i32 {
    fs::read_to_string(file).unwrap().parse().unwrap()
}
