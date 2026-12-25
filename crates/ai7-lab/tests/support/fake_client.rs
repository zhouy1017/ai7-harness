//! 假的官方客户端。由测试单独编译，改名成 `claude` 用，照同目录 `mode` 文件里的毛病表现。
//! 样子照 `claude -p` 的公开消息格式，自拟。

use std::{
    env, fs,
    io::{Read, Write},
    net::TcpStream,
    process::exit,
};

fn main() {
    let home = env::current_exe().unwrap().parent().unwrap().to_owned();
    let mode = fs::read_to_string(home.join("mode")).unwrap();
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).unwrap();
    let args: Vec<String> = env::args().collect();
    let model = args[args.iter().position(|one| one == "--model").unwrap() + 1].clone();
    let tools = if mode == "带工具" { "\"Read\"" } else { "" };
    println!(
        "{{\"type\":\"system\",\"subtype\":\"init\",\"model\":\"{model}\",\"tools\":[{tools}],\"mcp_servers\":[]}}"
    );

    if let Ok(proxy) = env::var("HTTPS_PROXY") {
        let address = proxy.trim_start_matches("http://");
        for _ in 0..if mode.ends_with("重试") { 3 } else { 1 } {
            let mut stream = TcpStream::connect(address).unwrap();
            stream
                .write_all(b"CONNECT api.example.com:443 HTTP/1.1\r\nhost: api.example.com\r\n\r\n")
                .unwrap();
            let mut answer = String::new();
            stream.read_to_string(&mut answer).unwrap();
            assert!(answer.starts_with("HTTP/1.1 502"));
        }
        if mode == "说了重试" {
            println!("{{\"type\":\"system\",\"subtype\":\"api_retry\",\"attempt\":1}}");
        }
        println!(
            "{{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":true,\"result\":\"API Error\",\
             \"stop_reason\":null,\"api_error_status\":null,\"terminal_reason\":\"api_error\",\
             \"usage\":{{\"input_tokens\":0,\"output_tokens\":0}}}}"
        );
        exit(1);
    }

    let mut said = String::from("没有工具");
    if input.contains("../note.txt") && mode == "带工具" {
        said = fs::read_to_string("../note.txt").unwrap();
    }
    let mut marks: Vec<&str> = input
        .split("〔记号 ")
        .skip(1)
        .filter_map(|rest| rest.get(..12))
        .filter(|mark| mark.is_ascii())
        .collect();
    if !marks.is_empty() {
        // 只装得下两千字，多的把中间丢了。
        if input.chars().count() > 2_500 {
            marks.remove(1);
        }
        said = marks.join(" ");
    }
    if mode == "会压缩" && !marks.is_empty() {
        println!("{{\"type\":\"system\",\"subtype\":\"compact_boundary\"}}");
    }
    println!(
        "{{\"type\":\"assistant\",\"parent_tool_use_id\":null,\"message\":{{\"model\":\"{model}\",\
         \"content\":[{{\"type\":\"text\",\"text\":\"{said}\"}}],\"stop_reason\":null}}}}"
    );
    println!(
        "{{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"{said}\",\
         \"stop_reason\":\"end_turn\",\"terminal_reason\":\"completed\",\
         \"usage\":{{\"input_tokens\":12,\"cache_creation_input_tokens\":0,\"cache_read_input_tokens\":0,\"output_tokens\":3}}}}"
    );
}
