//! 接测试壳里带着的驱动，说的是 WebDriver 的话。只用它看页面，键盘鼠标都走系统的。

use std::net::TcpListener;

use serde_json::{Value, json};

use super::{LISTEN, http};
use crate::desk::{Done, text, wait};

pub struct Page {
    address: String,
    session: String,
}

/// 请系统给一个没人用的端口，马上让出来给测试壳。
pub fn free_port() -> Done<u16> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(text)?;
    Ok(listener.local_addr().map_err(text)?.port())
}

impl Page {
    pub fn open(port: u16) -> Done<Self> {
        let address = format!("127.0.0.1:{port}");
        let session = wait("测试壳里的驱动", 30, || {
            let answer = http(&address, "POST", "/session", r#"{"capabilities":{}}"#)?;
            let answer: Value = serde_json::from_str(&answer).ok()?;
            Some(answer["value"]["sessionId"].as_str()?.to_owned())
        })?;
        let mut page = Self { address, session };
        // 会话在页面装好之前就能建，要等到有东西可看。
        wait("页面", 30, || {
            let shown = page
                .eval("!!document.querySelector('[role=status]')")
                .ok()?;
            (shown == true).then_some(())
        })?;
        page.eval(LISTEN)?;
        Ok(page)
    }

    /// 在页面里算一个表达式。得到的是承诺，就等它兑现。
    pub fn eval(&mut self, expression: &str) -> Done<Value> {
        let path = format!("/session/{}/execute/sync", self.session);
        let body = json!({ "script": format!("return (\n{expression}\n)"), "args": [] });
        let answer = http(&self.address, "POST", &path, &body.to_string())
            .ok_or("测试壳里的驱动没有回话")?;
        result(&answer)
    }
}

fn result(answer: &str) -> Done<Value> {
    let mut answer: Value = serde_json::from_str(answer).map_err(text)?;
    if let Some(wrong) = answer["value"]["error"].as_str() {
        return Err(format!(
            "页面里出错：{wrong}：{}",
            answer["value"]["message"]
        ));
    }
    Ok(answer["value"].take())
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Read, Write},
        thread,
    };

    use super::*;

    #[test]
    fn a_page_error_is_an_error() {
        assert_eq!(result(r#"{"value":[1,2]}"#), Ok(json!([1, 2])));
        assert_eq!(result(r#"{"value":null}"#), Ok(Value::Null));
        let wrong = r#"{"value":{"error":"javascript error","message":"x"}}"#;
        assert!(result(wrong).unwrap_err().contains("javascript error"));
    }

    #[test]
    fn chinese_survives_the_trip() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = Vec::new();
            while !asked.ends_with("已保存".as_bytes()) {
                let mut part = [0; 64];
                let read = stream.read(&mut part).unwrap();
                asked.extend(&part[..read]);
            }
            stream
                .write_all("HTTP/1.1 200 OK\r\n\r\n好𠮷".as_bytes())
                .unwrap();
        });
        let answer = http(&address, "POST", "/", "已保存");
        assert_eq!(answer.as_deref(), Some("好𠮷"));
        server.join().unwrap();
    }
}
