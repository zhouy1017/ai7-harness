//! 看页面里面：状态、文字的位置、收到了哪些事件。只看，不替编辑操作。
//!
//! 接的是浏览器内核自带的调试口，由驱动在启动时用环境变量打开，只听本机，端口由系统定。
//! 安装包里没有为它留任何东西；不带这个变量打开，就没有这个口（见 `edit.rs` 的“原样打开”）。

use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    path::Path,
    time::Duration,
};

use serde_json::{Value, json};

use crate::desk::{Done, pause, text, wait};

pub struct Page {
    stream: TcpStream,
    next: u64,
}

impl Page {
    /// 端口写在浏览器数据目录里的一个文件里。
    pub fn open(browser: &Path) -> Done<Self> {
        let file = browser.join("EBWebView/DevToolsActivePort");
        let (address, path) = wait("页面的调试口", 30, || {
            let port = fs::read_to_string(&file).ok()?;
            let address = format!("127.0.0.1:{}", port.lines().next()?);
            let list = get(&address, "/json/list")?;
            let list: Value = serde_json::from_str(&list).ok()?;
            let page = list.as_array()?.iter().find(|one| one["type"] == "page")?;
            let url = page["webSocketDebuggerUrl"].as_str()?;
            let path = &url[url.find("/devtools")?..];
            Some((address, path.to_owned()))
        })?;
        let mut stream = TcpStream::connect(&address).map_err(text)?;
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
        let mut page = Self { stream, next: 0 };
        page.eval(LISTEN)?;
        Ok(page)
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

    // ---- 下面按这个页面的样子来看 ----

    pub fn status(&mut self) -> Done<String> {
        self.string("document.querySelector('[role=status]')?.textContent ?? ''")
    }

    pub fn wait_status(&mut self, wanted: &str, seconds: u64) -> Done {
        let mut last = String::new();
        wait("", seconds, || {
            last = self.status().ok()?;
            (last == wanted).then_some(())
        })
        .map_err(|_| format!("等了 {seconds} 秒，状态应当是“{wanted}”，一直是“{last}”"))
    }

    /// 停手并且存好了。
    pub fn wait_saved(&mut self) -> Done {
        // 停手 400 毫秒才开始存，太早看会看到上一次的“已保存”。
        pause(600);
        self.wait_status("已保存", 10)
    }

    /// 提示栏里的话。没有提示是空的。
    pub fn notice(&mut self) -> Done<String> {
        self.string("document.querySelector('[role=alert]:not([hidden]) p')?.textContent ?? ''")
    }

    pub fn wait_notice(&mut self, part: &str, seconds: u64) -> Done<String> {
        wait(&format!("提示“{part}”"), seconds, || {
            self.notice().ok().filter(|notice| notice.contains(part))
        })
    }

    pub fn paragraph(&mut self, index: usize) -> Done<String> {
        self.string(&format!("ai7Driver.paragraphs()[{index}].textContent"))
    }

    pub fn paragraphs(&mut self) -> Done<Vec<String>> {
        let all = self.eval("ai7Driver.paragraphs().map(one => one.textContent)")?;
        serde_json::from_value(all).map_err(text)
    }

    /// 光标在哪一段、第几个位置。两头不同就是选中了一段。
    pub fn selection(&mut self) -> Done<[(usize, usize); 2]> {
        let ends = self.eval("ai7Driver.selection()")?;
        serde_json::from_value(ends).map_err(|_| "光标不在稿件里".into())
    }

    /// 页面有没有键盘焦点，而且在稿件里。
    pub fn in_manuscript(&mut self) -> Done<bool> {
        let focused = "document.hasFocus() && !!document.activeElement?.closest('.ai7-editor')";
        Ok(self.eval(focused)? == true)
    }

    /// 从开始记到现在的事件，取走就清掉。
    pub fn events(&mut self) -> Done<Vec<Value>> {
        let taken = self.eval("ai7Driver.log.splice(0)")?;
        serde_json::from_value(taken).map_err(text)
    }

    pub fn string(&mut self, expression: &str) -> Done<String> {
        match self.eval(expression)? {
            Value::String(found) => Ok(found),
            other => Err(format!("应当得到文字，得到 {other}")),
        }
    }

    pub fn number(&mut self, expression: &str) -> Done<f64> {
        let found = self.eval(expression)?;
        found
            .as_f64()
            .ok_or_else(|| format!("应当得到数，得到 {found}"))
    }
}

fn get(address: &str, path: &str) -> Option<String> {
    let mut stream = TcpStream::connect(address).ok()?;
    let limit = Some(Duration::from_secs(5));
    stream.set_read_timeout(limit).ok()?;
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"
    )
    .ok()?;
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    Some(answer.split_once("\r\n\r\n")?.1.to_owned())
}

/// 装进页面的观察员。事件在最外层听，不拦截、不改动。
const LISTEN: &str = r"(() => {
  if (window.ai7Driver) return;
  const log = [];
  let composing = false;
  const paragraphs = () => [...document.querySelectorAll('.ai7-editor p')];
  const kinds = ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input',
    'keydown', 'focus', 'blur'];
  for (const kind of kinds) {
    window.addEventListener(kind, (event) => {
      if (kind === 'compositionstart') composing = true;
      if (kind === 'compositionend') composing = false;
      log.push({ kind, data: event.data ?? event.key ?? null, type: event.inputType ?? null,
        real: event.isTrusted, composing: event.isComposing ?? null, at: performance.now(),
        status: document.querySelector('[role=status]')?.textContent });
    }, true);
  }
  new MutationObserver(() => {
    const status = document.querySelector('[role=status]')?.textContent;
    if (status !== log.findLast((one) => one.kind === 'status')?.status) {
      log.push({ kind: 'status', status, at: performance.now() });
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
  const textAt = (paragraph, offset) => {
    const walk = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (offset < node.length) return [node, offset];
      offset -= node.length;
    }
  };
  // 第几段第几个字在页面里的位置（字的左半边）。
  const place = (index, offset) => {
    const paragraph = paragraphs()[index];
    paragraph.scrollIntoView({ block: 'center' });
    const [node, at] = textAt(paragraph, offset);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    const box = range.getClientRects()[0];
    return [box.left + box.width * 0.2, box.top + box.height / 2];
  };
  const button = (label) => {
    const found = [...document.querySelectorAll('button')].find((one) => one.textContent === label);
    if (!found) return null;
    const box = found.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2];
  };
  const end = (node, offset) => {
    const paragraph = (node.nodeType === 1 ? node : node.parentElement).closest('.ai7-editor p');
    const range = document.createRange();
    range.setStart(paragraph, 0);
    range.setEnd(node, offset);
    return [paragraphs().indexOf(paragraph), range.toString().length];
  };
  const selection = () => {
    const now = getSelection();
    if (!now.anchorNode) return null;
    return [end(now.anchorNode, now.anchorOffset), end(now.focusNode, now.focusOffset)];
  };
  // 正在读的那一行：屏幕上三分之一高的地方是哪一段的第几个字。
  const reading = () => {
    const paragraph = document.elementFromPoint(innerWidth / 2, innerHeight / 3)?.closest('p')
      ?? paragraphs().find((one) => one.getBoundingClientRect().bottom > innerHeight / 3);
    const box = paragraph.getBoundingClientRect();
    const at = document.caretPositionFromPoint(box.left + 30, innerHeight / 3);
    const [index, offset] = end(at.offsetNode, at.offset);
    return { index, offset, top: lineTop(index, offset) };
  };
  const lineTop = (index, offset) => {
    const [node, at] = textAt(paragraphs()[index], offset);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    return range.getBoundingClientRect().top;
  };
  const lineMoved = ({ index, offset, top }) => lineTop(index, offset) - top;
  window.ai7Driver = { reading, lineMoved, composing: () => composing, log, paragraphs, place, button, selection };
})()";
