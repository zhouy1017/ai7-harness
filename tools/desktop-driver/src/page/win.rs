//! 接浏览器内核自带的调试口。

use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    path::Path,
    time::Duration,
};

use serde_json::{Value, json};

use super::{LISTEN, http};
use crate::desk::{Done, text, wait};

pub struct Page {
    stream: TcpStream,
    next: u64,
}

/// 找到页面，升级成 WebSocket。
fn connect(address: &str) -> Done<TcpStream> {
    let list = http(address, "GET", "/json/list", "").ok_or("调试口没有回话")?;
    let list: Value = serde_json::from_str(&list).map_err(text)?;
    let url = list
        .as_array()
        .and_then(|all| all.iter().find(|one| one["type"] == "page"))
        .and_then(|page| page["webSocketDebuggerUrl"].as_str())
        .ok_or("还没有页面")?;
    let path = &url[url.find("/devtools").ok_or("页面的地址不对")?..];
    let mut stream = TcpStream::connect(address).map_err(text)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .map_err(text)?;
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: {address}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
    .map_err(text)?;
    let mut answer = Vec::new();
    while !answer.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        stream.read_exact(&mut byte).map_err(text)?;
        answer.push(byte[0]);
    }
    if !answer.starts_with(b"HTTP/1.1 101") {
        return Err("调试口不肯接".into());
    }
    Ok(stream)
}

impl Page {
    /// 端口写在浏览器数据目录里的一个文件里。
    pub fn open(browser: &Path) -> Done<Self> {
        let file = browser.join("EBWebView/DevToolsActivePort");
        // 机器忙时哪一步都可能头一回不成，整套在限期里重来。
        let mut refused = String::new();
        let stream = wait("", 30, || {
            let port = fs::read_to_string(&file).ok()?;
            let address = format!("127.0.0.1:{}", port.lines().next()?);
            connect(&address).map_err(|why| refused = why).ok()
        })
        .map_err(|_| format!("等了 30 秒，没接上页面的调试口：{refused}"))?;
        let mut page = Self { stream, next: 0 };
        // 早接上的，看到的还是空白页或者没画的页：观察员装进去，软件的页面一来就没了。
        wait("软件的页面", 30, || {
            let shown = "document.getElementById('app')?.childElementCount > 0";
            (page.eval(shown).ok()? == true).then_some(())
        })?;
        // 接上的那一刻页面可能正在换，换的途中算不了。
        wait("页面算得了东西", 10, || page.eval(LISTEN).ok())?;
        Ok(page)
    }

    /// 不用缓存，把页面从头再装一遍，观察员抢在页面前面进去。接上调试口时稿件往往已经出来了，
    /// 开头的事只有这样才看得到。
    pub fn load_again(&mut self) -> Done {
        let first = format!("addEventListener('DOMContentLoaded', () => {LISTEN})");
        self.call("Network.enable", json!({}))?;
        self.call("Network.setCacheDisabled", json!({ "cacheDisabled": true }))?;
        self.call("Page.enable", json!({}))?;
        self.call(
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": first }),
        )?;
        self.eval("delete window.ai7Driver")?;
        self.call("Page.reload", json!({}))?;
        wait("页面重新装好", 30, || {
            (self.eval("!!window.ai7Driver").ok()? == true).then_some(())
        })?;
        self.wait_status("已保存", 30)
    }

    /// 在页面里算一个表达式。
    pub fn eval(&mut self, expression: &str) -> Done<Value> {
        let answer = self.call(
            "Runtime.evaluate",
            json!({ "expression": expression, "awaitPromise": true, "returnByValue": true }),
        )?;
        if let Some(wrong) = answer.get("exceptionDetails") {
            return Err(format!("页面里出错：{wrong}"));
        }
        Ok(answer["result"]["value"].clone())
    }

    pub fn call(&mut self, method: &str, params: Value) -> Done<Value> {
        self.next += 1;
        let id = self.next;
        self.write(&json!({ "id": id, "method": method, "params": params }).to_string())?;
        loop {
            let answer: Value = serde_json::from_slice(&self.read()?).map_err(text)?;
            if answer["id"] == id {
                return match answer.get("error") {
                    Some(error) => Err(format!("{method}：{error}")),
                    None => Ok(answer["result"].clone()),
                };
            }
        }
    }

    /// WebSocket 的一帧。只有本机的短消息，够用就好。
    fn write(&mut self, message: &str) -> Done {
        let mut frame = vec![0x81];
        match message.len() {
            short @ 0..=125 => frame.push(0x80 | short as u8),
            middle @ 126..=0xffff => {
                frame.push(0x80 | 126);
                frame.extend((middle as u16).to_be_bytes());
            }
            long => {
                frame.push(0x80 | 127);
                frame.extend((long as u64).to_be_bytes());
            }
        }
        // 掩码是零，内容不变。
        frame.extend([0; 4]);
        frame.extend(message.as_bytes());
        self.stream.write_all(&frame).map_err(text)
    }

    fn read(&mut self) -> Done<Vec<u8>> {
        let mut message = Vec::new();
        loop {
            let mut head = [0; 2];
            self.stream.read_exact(&mut head).map_err(text)?;
            let length = match head[1] & 0x7f {
                126 => {
                    let mut size = [0; 2];
                    self.stream.read_exact(&mut size).map_err(text)?;
                    u16::from_be_bytes(size).into()
                }
                127 => {
                    let mut size = [0; 8];
                    self.stream.read_exact(&mut size).map_err(text)?;
                    u64::from_be_bytes(size)
                }
                short => short.into(),
            };
            let mut part = vec![0; length as usize];
            self.stream.read_exact(&mut part).map_err(text)?;
            // 只收文字和它的后续，别的（例如探活）不理。
            if matches!(head[0] & 0x0f, 0 | 1) {
                message.extend(part);
                if head[0] & 0x80 != 0 {
                    return Ok(message);
                }
            }
        }
    }
}
